import { api, ApiError, LANDED_READ } from '../lib/api'
import {
  credentialEpoch,
  credentialsToSend,
  getIdToken,
  getSessionToken,
  hasCredential,
  setIdToken,
  setSessionToken,
} from '../lib/script-api'
import { toBase64 } from '../lib/bytes'
import { landed } from '../live-listing/reconcile'
import {
  afterAttempt,
  allDrafts,
  backfillListingId,
  forgetConnection,
  getDraft,
  getPhoto,
  MAX_AUTO_ATTEMPTS,
  rememberContinuation,
  updateDraft,
  updateUnsettledDrafts,
  waitingOnSameListing,
  type QueuedDraft,
} from './queue'
import { beginWrite, notePaused, offlineDuring, uploadStatus, wasPaused, type WriteWatch } from './reach'
import { recordPush, reportFailures, type PushOutcome } from './pushlog'

/**
 * Pushing one SKU, moved out of the listing screen unchanged.
 *
 * It lived inside DraftQueue.tsx, so only that screen could push — and only
 * while it was on screen and its React effect had not been torn down. The
 * background runner (runner.ts) now calls it, wherever the person is in the
 * app. The rules inside it are exactly what they were.
 */

/**
 * Marks a draft parked because its listing is full, as opposed to one parked
 * because TikTok refused it.
 *
 * A string marker rather than a status field because the two are the same
 * queue state — out of automatic attempts, waiting for a person — differing
 * only in what the person should do about it.
 */
export const LISTING_FULL_MARKER = '[listing-full]'

/**
 * How long a step on the phone itself may take before the push gives up on it.
 *
 * The network call has a deadline; reading the photo from IndexedDB and
 * encoding it did not. If one of those never settles — a
 * WebKit IndexedDB or image-decode stall after the app comes back from the
 * background — the push never finished and the queue waited on it for good.
 * Thirty seconds is far beyond a normal photo (well under a second) and short
 * enough not to cost a stream. Nothing has been sent at this point, so a
 * retry is safe.
 */
export const PREP_DEADLINE_MS = 30_000

/** The deadline in force. A field rather than the constant so a test can shorten it. */
export const prepTiming = { deadlineMs: PREP_DEADLINE_MS }

/**
 * How long a push that reached nobody waits before it goes again.
 *
 * A connection that failed outright, or a device with nobody signed in, is no
 * verdict on the SKU, so it costs none of the five automatic attempts —
 * otherwise a few minutes of factory Wi-Fi with no uplink parks every SKU in
 * the queue, each needing its own Retry tap mid-broadcast. Ten seconds keeps
 * the phone from re-encoding every photo on every heartbeat while it waits.
 */
export const UNREACHED_RETRY_MS = 10_000

/**
 * How long a push the backend refused for a deployment or sign-in fault that
 * is not a dead credential waits — a misconfigured backend or Google being
 * unreachable. Every push would fail the same way, so not every ten seconds.
 */
export const AUTH_FAULT_RETRY_MS = 60_000
/** The refusals that mean that. Anything else about sign-in is retried as soon as an outage is. */
const AUTH_FAULTS = new Set(['BACKEND_NOT_CONFIGURED', 'CLIENT_ID_MISMATCH', 'GOOGLE_UNREACHABLE'])

export function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} s. It will try again.`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * Record a failed attempt, unless another attempt has settled the SKU since.
 *
 * A push the sender's watchdog gave up on can still be running, and be sent
 * again beside it. If the second lands first, the first one's failure must
 * not turn a SKU that is live back into a failed one.
 */
async function recordFailure(draft: QueuedDraft, patch: Partial<QueuedDraft>): Promise<void> {
  const now = await getDraft(draft.draft_id)
  if (!now || now.settled) return
  await updateDraft(draft.draft_id, patch)
}

/** Still working on it: keeps `revivable` from taking a live push for a dead one. */
function stillUploading(draft: QueuedDraft): Promise<unknown> {
  return updateDraft(draft.draft_id, { uploading_at: Date.now() })
}

/** The push request's own deadline: `timeoutMs` of api.pushDraft. */
export const PUSH_TIMEOUT_MS = 120_000

/**
 * Push one draft, recording the outcome either way.
 *
 * Marking it `uploading` first is what makes the attempt visible to
 * `nextBatch`, so a reconnect firing mid-push cannot pick the same SKU up a
 * second time — nor start a second push on the same stream, which would be a
 * read-modify-write race whose consequence is a deleted variation.
 */
export async function pushOne(draft: QueuedDraft): Promise<void> {
  // Watched while it runs: after 12 s without a reply the phone asks whether
  // the server is there at all (reach.ts), for the screen and for what a
  // failure below means. The watch never touches the request itself.
  const watch = beginWrite({ draftId: draft.draft_id, identifier: draft.identifier, listingId: draft.listing_id })
  let ok = false
  try {
    ok = await pushWatched(draft, watch)
  } finally {
    watch.end(ok)
  }
}

function online(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

function visibility(watch: WriteWatch): string {
  const now = typeof document === 'undefined' ? 'visible' : document.visibilityState
  // Hidden at some point during the attempt, though visible again now.
  return now === 'visible' && watch.wasHidden() ? 'hidden-during' : now
}

function log(draft: QueuedDraft, watch: WriteWatch, outcome: PushOutcome, error?: string): void {
  recordPush({
    t: Date.now(),
    action: 'pushSku',
    identifier: draft.identifier,
    ms: watch.elapsed(),
    outcome,
    probe: uploadStatus().reach,
    online: online(),
    visibility: visibility(watch),
    ...(error ? { error } : {}),
  })
}

/** True when the push went through (or was found to have). */
async function pushWatched(draft: QueuedDraft, watch: WriteWatch): Promise<boolean> {
  // Stamped as the push starts, so `revivable` can tell this row from one whose
  // app died mid-flight without having to know when it is being asked.
  await updateDraft(draft.draft_id, { status: 'uploading', uploading_at: Date.now() })
  // Which credential this push carries, so a refusal of it cannot sign out one
  // the person has signed in with since.
  const carried = credentialEpoch()
  // And the credentials themselves, as sent: a renewal or a sign-in replaces
  // them without moving the epoch.
  let sent: { session: string | null; token: string | null } | null = null

  try {
    // Nobody signed in: say so now, before the photo is read and encoded for
    // a request that cannot be sent.
    if (!hasCredential()) throw new ApiError(401, 'Sign in with Google to continue.', 'NO_CREDENTIAL_ON_DEVICE')

    // The photo lives in IndexedDB beside the draft and is encoded here, at
    // push time. One call carries the SKU and its photo together, so there is
    // no half-finished state to reconcile when the connection drops between
    // an upload and a push — which on factory Wi-Fi is exactly when it drops.
    const photo = await withDeadline(getPhoto(draft.draft_id), prepTiming.deadlineMs, 'Reading the photo from this phone')
      // The connection is kept now (queue.ts); one that stalled must not be
      // the one the next read waits on.
      .catch((e: unknown) => {
        forgetConnection()
        throw e
      })
    if (!photo) throw new Error('The photo for this SKU is missing from this device.')
    const photoBase64 = await withDeadline(toBase64(photo), prepTiming.deadlineMs, 'Preparing the photo')

    // No small copy any more (Brien, 29 Nov: "i only want to have 1, save
    // space"). The phone made a 400 px JPEG for the purchase-order export and
    // the backend filed it beside the photo — two files in Drive per SKU. The
    // export now asks Drive for a resized copy of the one photo instead
    // (prefetchPhotos_ in Export.gs), so only the photo is sent.

    // Stamped again at each long step — here, before the 120 s request, and
    // before the check of what landed — so no live step outlasts the 150 s
    // after which `revivable` would call the push dead.
    await stillUploading(draft)
    sent = credentialsToSend()
    const result = await api.pushDraft({
      shop_id: draft.shop_id,
      // Omitted for the first SKU of a stream, which creates the listing.
      ...(draft.listing_id ? { listing_id: draft.listing_id } : {}),
      ...(draft.continues_from ? { continues_from: draft.continues_from } : {}),
      identifier: draft.identifier,
      title: draft.title,
      variant_name: draft.variant_name,
      price: draft.price,
      ...(draft.cost ? { cost: draft.cost, cost_currency: draft.cost_currency || 'SGD' } : {}),
      stock: draft.stock,
      weight_kg: draft.weight_kg,
      photo_base64: photoBase64,
      photo_mime: photo.type || 'image/jpeg',
      idempotency_key: draft.idempotency_key,
    })

    // A success with no listing id is not a success. Marking a draft Live
    // without one loses the only handle we have on the product — and for the
    // first SKU of a stream it would also lose the id every later SKU needs to
    // append to, silently splitting the run across separate listings.
    if (!result?.listing_id) {
      throw new Error('TikTok accepted the SKU but returned no listing ID.')
    }

    await updateDraft(
      draft.draft_id,
      afterAttempt(draft, {
        ok: true,
        tiktokProductId: result.product_id,
        listingId: result.listing_id,
        // The backend shortened the name (a refusal retried at 50, or past
        // the shop's limit): kept on the draft so its row says so.
        nameShortenedTo: result.name_truncated && result.variant_name ? result.variant_name : null,
      }),
    )

    log(draft, watch, 'ok')
    // A request just got through: the moment to report earlier trouble.
    void reportFailures((entries) => api.clientLog(entries)).catch(() => false)

    // The stream now has a listing. Stamp it onto the siblings still waiting,
    // so the next one adds a variation instead of creating a second product.
    if (result.mode === 'listing_created') {
      // A continuation's id, kept past its drafts, so the banner on the full
      // listing joins it rather than making another (29 Nov audit).
      if (draft.continues_from) rememberContinuation(draft.continues_from, result.listing_id)
      for (const sibling of backfillListingId(await allDrafts(), draft.stream_id, result.listing_id)) {
        await updateDraft(sibling.draft_id, { listing_id: sibling.listing_id })
      }
    }
    return true
  } catch (error: unknown) {
    const api_error = error instanceof ApiError ? error : null
    const message = error instanceof Error ? error.message : String(error)

    /**
     * Why a request got no answer, when it got none (status 0: a timeout or
     * no connection). Asleep — the timeout's timer ran far past its deadline,
     * or the connection died while the page was hidden, so iOS had the app
     * suspended — or offline, by the browser or by a probe made during this
     * attempt (not one left over from before it). Neither is a verdict on the
     * SKU, so neither costs one of its five attempts.
     */
    const noAnswer = api_error !== null && api_error.status === 0 && sent !== null
    const paused = noAnswer && wasPaused(watch, api_error, PUSH_TIMEOUT_MS)
    const offline = noAnswer && !paused && (!online() || offlineDuring(watch))
    const outcome: PushOutcome = paused
      ? 'paused'
      : offline
        ? 'offline'
        : api_error?.code === 'TIMEOUT'
          ? 'timeout'
          : api_error?.status === 0 && api_error.code === undefined
            ? 'offline'
            : 'error'
    log(draft, watch, outcome, message)
    if (paused) notePaused()

    // Losing the race for the listing's lease is not this SKU's fault, so it
    // goes back to the queue without consuming an attempt.
    if (api_error?.code === 'LISTING_BUSY') {
      await recordFailure(
        draft,
        afterAttempt(draft, {
          ok: false,
          error: api_error.message,
          retryable: true,
          contended: true,
        }),
      )
      return false
    }

    // The stream has outgrown one product (its cap: 150 tried, or what TikTok
    // refused above — the backend learns it), so this is expected on a long run rather than a fault — but
    // creating a second listing is visible in the seller's shop, so it waits
    // for a person to accept it.
    if (api_error?.isListingFull) {
      const parked: Partial<QueuedDraft> = {
        status: 'failed',
        error: `${LISTING_FULL_MARKER} ${api_error.message}`,
        attempts: MAX_AUTO_ATTEMPTS,
        retryAfter: Number.MAX_SAFE_INTEGER,
      }
      await recordFailure(draft, parked)
      // And every draft behind it on the same listing, in one write. Each
      // would otherwise make its own full backend push only to be told the
      // same thing — forty of them when a Bulk Add crosses 100 (India, 2-8
      // Dec). They end in the state their own push would have left, so the
      // banner counts them and "Start continuation listing" moves them all.
      // Best effort: if this write fails, each is parked by its own push.
      try {
        const siblings = waitingOnSameListing(await allDrafts(), draft)
        await updateUnsettledDrafts(
          siblings.map((d) => d.draft_id),
          parked,
        )
      } catch {
        /* the slow path still ends in the same place */
      }
      return false
    }

    // Signed out, or a session the backend no longer takes. Nothing reached
    // TikTok and it is not this SKU's doing: it was parked as a rejection, so
    // signing out mid-stream left every waiting SKU needing its own Retry. It
    // waits, says why, and goes once someone is signed in.
    if (api_error?.isAuthError) {
      const local = api_error.code === 'NO_CREDENTIAL_ON_DEVICE'
      // A credential the backend calls dead is dropped, as at app start. The
      // next try then stops here on the phone instead of re-sending the photo
      // every ten seconds, and the app shell sends the person to sign in.
      // Only what this push sent and the phone still holds: one renewed or
      // signed in since is good, whatever the old one's refusal says.
      if (api_error.isCredentialDead && !local && sent && credentialEpoch() === carried) {
        if (sent.token && getIdToken() === sent.token) setIdToken(null)
        if (sent.session && getSessionToken() === sent.session) setSessionToken(null)
      }
      await recordFailure(draft, {
        status: 'failed',
        error: api_error.message,
        retryAfter: Date.now() + (AUTH_FAULTS.has(String(api_error.code)) ? AUTH_FAULT_RETRY_MS : UNREACHED_RETRY_MS),
        settled: false,
      })
      return false
    }

    /**
     * Ask TikTok before declaring a failure whose outcome is unknown.
     *
     * A lost reply is not a failed write. The push may have reached Apps
     * Script, uploaded the photo, edited the product and only lost the
     * response on the way home — which is precisely what happened on a real
     * SKU: the listing showed four variations while the app showed the fourth
     * as failed. Reporting that as a failure sends someone to Seller Center to
     * find out, which is the errand this whole screen exists to remove.
     *
     * Cheap, and only on the unknown-outcome path: a rejection from TikTok is
     * a decision and needs no second opinion.
     */
    // Not while offline: the check cannot get through either, and waiting
    // for it only holds the listing's queue. The resend's idempotency key
    // answers the same question when the connection is back. One short read
    // otherwise (LANDED_READ, 20 s): it was two hedged 40 s ones.
    if (api_error?.isOutcomeUnknown && draft.listing_id && !offline) {
      try {
        await stillUploading(draft)
        const live = await api.listingState(draft.listing_id, LANDED_READ)
        // "Recorded by the backend", not "shown by TikTok": a variation just
        // added is under review and absent from TikTok's read for minutes.
        // Asking the second question is exactly how B9 read as failed while
        // the backend had it as pushed since 12:14:17.
        if (landed(live, draft.identifier, draft.idempotency_key)) {
          await updateDraft(draft.draft_id, {
            status: 'pushed',
            error: null,
            settled: true,
            listing_id: draft.listing_id,
          })
          return true
        }
      } catch {
        // The check itself failed. Falls through and is reported as before —
        // an unanswered question is still better recorded than guessed at.
      }
    }

    // A connection failure is retryable; a rejection from TikTok is not, and
    // retrying it would burn part of the shop's daily listing allowance.
    const retryable = api_error ? api_error.isRetryable : true
    const next = afterAttempt(draft, {
      ok: false,
      error: message,
      retryable,
    })
    // The connection failed outright ("No connection", no code — a timeout is
    // coded and still counts, unless the probe found no server either or the
    // app was asleep). Any copy that did reach the backend is caught by the
    // idempotency key, so going again costs nothing.
    const unreached = (api_error?.status === 0 && api_error.code === undefined) || paused || offline
    // Except the record that a stream's first SKU has tried to create the
    // listing: `nextBatch` keeps a creator with attempts > 0 at the head, so
    // a draft joining the stream later cannot create a second product while
    // this one's create may already be on TikTok (29 Nov audit).
    const kept = draft.listing_id === null && api_error?.isOutcomeUnknown ? Math.max(1, draft.attempts) : draft.attempts
    await recordFailure(
      draft,
      unreached ? { ...next, attempts: kept, retryAfter: Date.now() + UNREACHED_RETRY_MS } : next,
    )
    return false
  }
}
