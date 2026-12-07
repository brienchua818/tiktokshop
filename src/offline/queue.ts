import type { Draft, DraftStatus } from '../types'

/**
 * The offline queue.
 *
 * This is the single biggest improvement over the app being replaced, which
 * loses whatever was unsaved when factory Wi-Fi drops. Here the local queue is
 * the source of truth for unpushed work: a SKU is written to IndexedDB the
 * moment it is created, survives the app being closed, and pushes itself when
 * the connection returns.
 *
 * Exactly-once is the hard part. A push that times out may still have
 * succeeded on TikTok's side, so every item carries an `idempotency_key` that
 * TikTok honours — a retry with the same key returns the original product
 * rather than creating a second one.
 */

const DB_NAME = 'tikshop'
const DB_VERSION = 1
const STORE = 'drafts'
const PHOTOS = 'photos'

/** Attempts before an item stops retrying on its own and waits for a person. */
export const MAX_AUTO_ATTEMPTS = 5

/**
 * The `retryAfter` of an item that will never retry on its own.
 *
 * A rejection TikTok will repeat — a title too short, a missing attribute —
 * is parked the moment it arrives rather than retried five times, because
 * every attempt costs the shop's daily listing allowance and none of them can
 * succeed. Parked means WAITING FOR A PERSON, so anything carrying this must
 * show up in `needsAttention`.
 */
export const PARKED = Number.MAX_SAFE_INTEGER

export interface QueuedDraft extends Draft {
  /** How many push attempts have been made. */
  attempts: number
  /** Epoch ms before which this item should not be retried. */
  retryAfter: number
  /**
   * When this row's push started, so a stale in-flight marker can be told from
   * a live one without knowing when the reader happens to be running.
   */
  uploading_at?: number | null
  /** True once TikTok has confirmed the product. */
  settled: boolean
  /**
   * When the push succeeded, ISO. Absent on drafts pushed before this existed.
   *
   * Exists so the screen can tell "the backend has not heard about this yet"
   * from "the backend knows about it and says it is gone". Both look identical
   * from a draft alone — the difference is whether the backend's read happened
   * after the push, which needs a time on both sides.
   */
  pushed_at?: string
  /**
   * What buyers see when it is shorter than what was typed: the backend
   * shortened the name (TikTok refused the longer one and it retried at 50,
   * or the name was past the shop's limit). Set from the push reply's
   * `name_truncated`, so a clip is never silent even for a draft sent from
   * the queue long after it was typed (review, 6 Dec).
   */
  name_shortened_to?: string | null
}

/**
 * One connection for the whole app, opened on first use (29 Nov audit).
 *
 * Every read and write used to open the database and close it again. The
 * runner reads the queue every two seconds and the header once a second, so a
 * three-hour stream was some thirty thousand opens on the phone's main thread
 * — battery and jank while someone types, for nothing. The connection is now
 * kept, and forgotten whenever it can no longer be trusted: the browser closes
 * it, another tab upgrades the database, it fails to open, or a read on it
 * outlives its deadline (`forgetConnection`, called by the runner and the
 * push). That last one is the WebKit IndexedDB stall the deadlines exist for;
 * the next read then opens a fresh connection exactly as before.
 */
let connection: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (connection) return connection
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'draft_id' })
        store.createIndex('by_listing', 'listing_id')
        store.createIndex('by_status', 'status')
      }
      if (!db.objectStoreNames.contains(PHOTOS)) {
        // Photos live in their own store so reading the queue does not pull
        // every image into memory with it.
        db.createObjectStore(PHOTOS)
      }
    }
    request.onsuccess = () => {
      const db = request.result
      // Another tab (a newer build) wants to upgrade: step aside, or it waits
      // on this tab for ever. The next call here opens again.
      db.onversionchange = () => {
        db.close()
        if (connection === opening) connection = null
      }
      db.onclose = () => {
        if (connection === opening) connection = null
      }
      resolve(db)
    }
    request.onerror = () => {
      if (connection === opening) connection = null
      reject(request.error ?? new Error('Could not open the local database.'))
    }
  })
  connection = opening
  return opening
}

/**
 * Stop using the kept connection; the next call opens a new one.
 *
 * For a read that never answered: the connection it ran on may be the stalled
 * one, and keeping it would stall every read after it.
 */
export function forgetConnection(): void {
  const held = connection
  connection = null
  void held?.then((db) => db.close()).catch(() => {})
}

/**
 * Start a transaction on the kept connection and hand it to `run` in the same
 * tick, so nothing awaits between the two (a transaction left idle across an
 * await commits itself on some browsers). A connection the browser has closed
 * under us throws here; it is forgotten and the call tried once on a new one.
 */
async function withTx<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  run: (transaction: IDBTransaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const db = await openDb()
    let transaction: IDBTransaction
    try {
      transaction = db.transaction(stores, mode)
    } catch (e) {
      if (connection) forgetConnection()
      if (attempt > 0) throw e
      continue
    }
    return run(transaction)
  }
}

/** Resolves when the transaction commits, rejects if it fails or is aborted. */
function committed(transaction: IDBTransaction, message = 'Local database write failed.'): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    const fail = () => reject(transaction.error ?? new Error(message))
    transaction.onerror = fail
    transaction.onabort = fail
  })
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return withTx(
    storeName,
    mode,
    (transaction) =>
      new Promise<T>((resolve, reject) => {
        const request = run(transaction.objectStore(storeName))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('Local database write failed.'))
      }),
  )
}

/**
 * Be told when this tab has written to the queue (29 Nov audit).
 *
 * The header's "N waiting" polled the whole queue once a second because
 * IndexedDB has no change events. Every write goes through this file, so it
 * can say so itself; the header now reads when something changed, not on a
 * clock. Called after the write commits, never throws.
 */
const writeListeners = new Set<() => void>()
export function onDraftsWritten(listener: () => void): () => void {
  writeListeners.add(listener)
  return () => {
    writeListeners.delete(listener)
  }
}
function written(): void {
  for (const listener of [...writeListeners]) {
    try {
      listener()
    } catch {
      /* a screen's refresh failing must not fail a write */
    }
  }
}

/**
 * The key of a draft's small preview, beside its full photo in the photos
 * store. See `getThumb`.
 */
export function thumbKey(draftId: string): string {
  return `${draftId}:thumb`
}

/**
 * Save a new draft and its photo, both or neither.
 *
 * One transaction over both stores, photo first. They were two, draft first,
 * and the sender reads the queue every two seconds: in the gap it could pick
 * the draft up, find no photo, and spend one of the five attempts on "the
 * photo for this SKU is missing". One SKU at a time that gap was rare; a Bulk
 * Add of sixty photos (India, 2-8 Dec) opens sixty of them back to back. Now
 * nothing can read the draft before its photo is there, and a write that
 * fails leaves neither behind. What is stored is exactly what it was.
 */
export async function enqueue(
  draft: Draft,
  photo: Blob | null,
  /**
   * A small copy for the queue's thumbnail, when the caller has one (Bulk Add
   * makes one anyway). Stored in the same write, so a draft never has one
   * without the other.
   */
  thumb: Blob | null = null,
): Promise<QueuedDraft> {
  const queued: QueuedDraft = { ...draft, attempts: 0, retryAfter: 0, settled: false }
  await withTx([PHOTOS, STORE], 'readwrite', (transaction) => {
    if (photo) transaction.objectStore(PHOTOS).put(photo, draft.draft_id)
    if (thumb) transaction.objectStore(PHOTOS).put(thumb, thumbKey(draft.draft_id))
    transaction.objectStore(STORE).put(queued)
    return committed(transaction)
  })
  written()
  void keepStorage()
  return queued
}

/**
 * Ask the browser not to clear this app's storage when the phone runs low.
 *
 * The queue is the only copy of a SKU until it reaches TikTok, and a burst of
 * sixty photos is the largest thing this app ever holds. Without this, Safari
 * and Chrome may evict "best-effort" storage under pressure — the drafts and
 * their photos with it. Asked once, on the first save (or at start-up): a
 * browser that has no such API, or says no, changes nothing, because the queue
 * still works exactly as before.
 */
let persistAsked: Promise<boolean> | null = null
export function keepStorage(): Promise<boolean> {
  if (!persistAsked) {
    persistAsked = (async () => {
      try {
        const storage = typeof navigator === 'undefined' ? undefined : navigator.storage
        if (!storage?.persist) return false
        if (storage.persisted && (await storage.persisted())) return true
        return await storage.persist()
      } catch {
        return false
      }
    })()
  }
  return persistAsked
}

/** For tests: forget that the browser was asked. */
export function resetKeepStorageForTests(): void {
  persistAsked = null
}

export function getPhoto(draftId: string): Promise<Blob | undefined> {
  return tx<Blob | undefined>(PHOTOS, 'readonly', (store) => store.get(draftId))
}

/**
 * The photo to draw in a 48 px queue row: the small copy if there is one,
 * else the full photo (29 Nov audit).
 *
 * The row decoded the full 1600 px upload — about 10 MB of bitmap each — and
 * a Bulk Add puts sixty of them in the list at once. One read, both keys, so
 * a draft saved before thumbnails existed still shows its photo.
 */
export function getThumb(draftId: string): Promise<Blob | undefined> {
  return withTx(PHOTOS, 'readonly', (transaction) => {
    const store = transaction.objectStore(PHOTOS)
    return new Promise<Blob | undefined>((resolve, reject) => {
      const small = store.get(thumbKey(draftId))
      small.onerror = () => reject(small.error ?? new Error('Could not read the photo.'))
      small.onsuccess = () => {
        if (small.result) return resolve(small.result as Blob)
        const full = store.get(draftId)
        full.onerror = () => reject(full.error ?? new Error('Could not read the photo.'))
        full.onsuccess = () => resolve(full.result as Blob | undefined)
      }
    })
  })
}

/**
 * Every draft, oldest first.
 *
 * IndexedDB returns rows in key order, and the key is a random UUID — so
 * without this the list is in an order nobody chose (B5, B1, B2, B6, B3 on
 * a real stream). Sorted here rather than at each call site so no screen can
 * forget to.
 */
export async function allDrafts(): Promise<QueuedDraft[]> {
  const rows = await tx<QueuedDraft[]>(STORE, 'readonly', (store) => store.getAll())
  return rows.sort((a, b) => a.created_at.localeCompare(b.created_at))
}

/**
 * How long an upload can be marked in-flight before it certainly is not.
 *
 * The push deadline is 120 seconds (api.ts, `timeoutMs: 120_000`), after which
 * the client aborts and writes an outcome. So a row still marked 'uploading'
 * well past that has no request behind it, whatever else is true.
 */
export const STALE_UPLOAD_MS = 150_000

/**
 * An upload that no longer has anything watching it.
 *
 * `status: 'uploading'` is written by the one function that performs a push,
 * and every path that clears it lives inside that same promise. So if the app
 * is closed, reloaded, or killed by iOS during the push window, the row stays
 * 'uploading' in IndexedDB with no writer left alive, and nothing picks it up
 * again: `dueForPush` and `nextBatch` both skip 'uploading' on purpose, so a
 * reconnect cannot double-push something already in flight.
 *
 * Telling those two apart is the whole problem, and the first version of this
 * got it wrong in the most dangerous direction. It reasoned "a row still
 * uploading when the app BOOTS cannot be in flight" — true — and was then
 * wired to a function that runs on a one-second interval and after every queue
 * change. So it did not revive orphans; it stripped the in-flight marker off
 * pushes that were still flying, one second in, and handed them straight back
 * to `dueForPush`. That turns the queue's only concurrency guard into a
 * duplicate-product machine.
 *
 * So the test is no longer WHEN this runs, but what the row itself says. A
 * push stamps `uploading_at` as it starts; a row is revivable only once that
 * stamp is older than the push can possibly still be running. Safe to call on
 * a timer, from another tab, or at startup, because it no longer depends on
 * the caller to be careful.
 *
 * A row with no stamp at all was written by a build that predates it, which
 * means a previous session — genuinely orphaned, and revivable.
 *
 * `pageStart`, when given, frees at once any row stamped before this page
 * loaded (29 Nov audit). An app iOS killed mid-push came back to a listing
 * frozen for up to 150 s, "39 waiting" and nothing moving, with Retry doing
 * nothing because the row was 'uploading', not failed. A stamp older than the
 * page has no request from this page behind it. Only the sender passes it, and
 * only while it holds the one-sender lock (runner.ts): then no other tab can
 * be mid-push either, since a tab holds that lock for the whole of its pass.
 * Going again early is safe — the same idempotency key dedupes on the backend.
 */
export function revivable(
  drafts: readonly QueuedDraft[],
  now: number = Date.now(),
  pageStart?: number,
): QueuedDraft[] {
  return drafts.filter((d) => {
    if (d.settled || d.status !== 'uploading') return false
    const since = Number(d.uploading_at ?? 0)
    if (!since) return true
    if (pageStart !== undefined && since < pageStart) return true
    return now - since > STALE_UPLOAD_MS
  })
}

/** Put every genuinely orphaned upload back in the queue. Safe to call often. */
export async function reviveOrphanedUploads(now: number = Date.now(), pageStart?: number): Promise<number> {
  const orphans = revivable(await allDrafts(), now, pageStart)
  for (const d of orphans) {
    // The fifth dead attempt leaves it waiting for a person, and saying so:
    // 'queued' with five attempts was neither due nor stuck, so it sat under
    // "N waiting" for good with no Retry button.
    const spent = d.attempts + 1 >= MAX_AUTO_ATTEMPTS
    await updateDraft(d.draft_id, {
      status: (spent ? 'failed' : 'queued') satisfies DraftStatus,
      /**
       * The dead attempt still counts.
       *
       * It did not, and that was the second half of the same mistake: a draft
       * whose push kills the app every time would be revived, killed, revived
       * for ever, never reaching MAX_AUTO_ATTEMPTS and so never reaching a
       * person. An attempt that took the app down with it is exactly the kind
       * that should count against the five.
       */
      attempts: d.attempts + 1,
      retryAfter: 0,
      uploading_at: null,
      error: spent ? 'The app closed during this upload too many times.' : null,
    })
  }
  return orphans.length
}

/** One draft as it stands now. */
export async function getDraft(draftId: string): Promise<QueuedDraft | undefined> {
  return tx<QueuedDraft | undefined>(STORE, 'readonly', (store) => store.get(draftId))
}

export async function updateDraft(
  draftId: string,
  patch: Partial<QueuedDraft>,
): Promise<QueuedDraft | undefined> {
  // Read and write in one transaction (29 Nov audit): it was two, each on its
  // own connection, for every stamp a push makes.
  const merged = await withTx(STORE, 'readwrite', (transaction) => {
    const store = transaction.objectStore(STORE)
    let result: QueuedDraft | undefined
    const request = store.get(draftId)
    request.onsuccess = () => {
      const existing = request.result as QueuedDraft | undefined
      if (!existing) return
      result = { ...existing, ...patch }
      store.put(result)
    }
    return committed(transaction).then(() => result)
  })
  if (merged) written()
  return merged
}

/**
 * How much unpushed work this device is holding.
 *
 * Asked before a reset, because a reset that silently discards a SKU somebody
 * spoke on air is worse than any problem it could fix.
 */
export async function unpushedCount(): Promise<number> {
  const all = await allDrafts()
  return all.filter((d) => d.status !== 'pushed').length
}

/**
 * Throw away this device's local state and start again from the backend.
 *
 * A last resort, not a routine. Drafts are now handed to the backend as soon
 * as it has the record, so a phone should not accumulate anything to clear —
 * this exists for the case where one has anyway, and the alternative is
 * reinstalling the app on a factory floor.
 *
 * It refuses while anything is unpushed. Those drafts are the only copy: the
 * backend has never seen them, and clearing them loses the SKU.
 */
export async function resetDevice(): Promise<{ cleared: number }> {
  const unpushed = await unpushedCount()
  if (unpushed > 0) {
    throw new Error(
      `${unpushed} SKU${unpushed === 1 ? '' : 's'} on this phone ${unpushed === 1 ? 'has' : 'have'} not reached ` +
        'TikTok yet. Let them finish first \u2014 clearing now is the only copy gone.',
    )
  }
  const all = await allDrafts()
  await withTx([STORE, PHOTOS], 'readwrite', (transaction) => {
    transaction.objectStore(STORE).clear()
    transaction.objectStore(PHOTOS).clear()
    return committed(transaction, 'Could not clear the local database.')
  })
  written()
  return { cleared: all.length }
}

/**
 * Apply one patch to several drafts in a single write, skipping any that has
 * settled or gone since it was read.
 *
 * For parking a whole stream at once (push.ts, listing full): forty drafts as
 * forty `updateDraft`s is eighty transactions, and a SKU that another attempt
 * has put live meanwhile must not be turned back into a parked one.
 */
export async function updateUnsettledDrafts(
  draftIds: readonly string[],
  patch: Partial<QueuedDraft>,
): Promise<number> {
  if (!draftIds.length) return 0
  const changed = await withTx(STORE, 'readwrite', (transaction) => {
    const store = transaction.objectStore(STORE)
    let count = 0
    for (const id of draftIds) {
      const request = store.get(id)
      request.onsuccess = () => {
        const existing = request.result as QueuedDraft | undefined
        if (!existing || existing.settled || existing.status === 'pushed') return
        store.put({ ...existing, ...patch })
        count++
      }
    }
    return committed(transaction).then(() => count)
  })
  if (changed) written()
  return changed
}

export async function removeDraft(draftId: string): Promise<void> {
  // The draft, its photo and its small copy, in one write.
  await withTx([STORE, PHOTOS], 'readwrite', (transaction) => {
    transaction.objectStore(STORE).delete(draftId)
    transaction.objectStore(PHOTOS).delete(draftId)
    transaction.objectStore(PHOTOS).delete(thumbKey(draftId))
    return committed(transaction)
  })
  written()
}

/**
 * Which queued items are due for a push attempt, in creation order.
 *
 * Pure, so the rules that decide exactly-once behaviour can be tested without
 * a browser or a network.
 *
 * The rules:
 *   - a settled item is never pushed again, whatever its status says;
 *   - an item already uploading is not picked up twice, which is what would
 *     otherwise happen when a reconnect fires while a push is in flight;
 *   - a failed item retries until MAX_AUTO_ATTEMPTS, then waits for a person,
 *     because silently retrying a genuinely invalid SKU forever just burns the
 *     shop's daily listing allowance;
 *   - nothing is retried before its backoff has elapsed;
 *   - a piece listed live goes before a Bulk Add backlog (29 Nov audit);
 *   - otherwise oldest first, so SKUs reach TikTok in the order they were
 *     created and the A1, A2, A3 sequence is preserved.
 *
 * Live first because a Bulk Add of forty queues on the same listing, one push
 * at a time, and a piece captured on camera two minutes in was 31st in line:
 * "A47, go buy it now" reached TikTok five or ten minutes after the host said
 * it. The order of identifiers on TikTok does not matter; the one on air does.
 * Still one push per stream, and a stream with no listing yet keeps strict
 * creation order (`nextBatch`), because its first draft creates the product.
 */
export function dueForPush(drafts: readonly QueuedDraft[], now: number = Date.now()): QueuedDraft[] {
  return drafts
    .filter((d) => {
      if (d.settled || d.status === 'pushed') return false
      if (d.status === 'uploading') return false
      if (d.attempts >= MAX_AUTO_ATTEMPTS) return false
      if (d.retryAfter > now) return false
      return d.status === 'queued' || d.status === 'failed'
    })
    .slice()
    .sort((a, b) => Number(Boolean(a.bulk)) - Number(Boolean(b.bulk)) || a.created_at.localeCompare(b.created_at))
}

/**
 * The drafts to push right now: at most one per stream.
 *
 * A stream is one TikTok product, and adding a variation to it is a
 * read-modify-write of its whole SKU list. Two of those in flight at once is a
 * lost update whose consequence is a *deleted* variation, not just an
 * overwritten one. The server holds a lease that refuses the second push, but
 * relying on that alone would mean every parallel attempt burning a round trip
 * and a retry, so the client does not start them in the first place.
 *
 * It also settles a problem the lease cannot: before a stream's listing exists,
 * there is no listing id to take a lease on. Two drafts pushing then would each
 * create a product, and the factory run would be split across two listings for
 * no reason. One at a time per stream makes that unreachable — the first draft
 * creates the product, and its id is back-filled onto the rest.
 *
 * A stream with a push already in flight yields nothing, which is what makes
 * this safe to call on every reconnect.
 *
 * And a stream whose listing does not exist yet yields only its first draft,
 * and only once that draft is due (29 Nov audit). "One at a time" was not
 * enough: the creator's push timing out on weak 4G — after it had landed —
 * left it backed off for five seconds, the next draft was due, it too had no
 * listing id, and it created a SECOND continuation product. Nothing else in a
 * listing-less stream may go until the creator has back-filled the id, however
 * long its backoff, and if it stops for a person, so does the stream (it shows
 * under the listing it continues, with Retry).
 */
export function nextBatch(drafts: readonly QueuedDraft[], now: number = Date.now()): QueuedDraft[] {
  const inFlight = new Set(
    drafts.filter((d) => d.status === 'uploading').map((d) => d.stream_id),
  )

  // The oldest unfinished draft of each stream, due or not: for a stream with
  // no listing yet, the one that creates it.
  // A draft that has already tried to create the listing is the head even if
  // an older draft joins the stream later: the joiner going first would
  // create a second product while the creator waits out a timeout that may
  // have landed (review, 29 Nov audit).
  const heads = new Map<string, QueuedDraft>()
  const ordered = [...drafts].sort((a, b) => a.created_at.localeCompare(b.created_at))
  for (const d of ordered) {
    if (d.settled || d.status === 'pushed') continue
    if (d.listing_id === null && d.attempts > 0 && !heads.has(d.stream_id)) heads.set(d.stream_id, d)
  }
  for (const d of ordered) {
    if (d.settled || d.status === 'pushed') continue
    if (!heads.has(d.stream_id)) heads.set(d.stream_id, d)
  }

  const chosen = new Map<string, QueuedDraft>()
  for (const draft of dueForPush(drafts, now)) {
    if (inFlight.has(draft.stream_id)) continue
    const head = heads.get(draft.stream_id)
    if (head && head.listing_id === null && head.draft_id !== draft.draft_id) continue
    // dueForPush is already in push order, so the first one seen per stream is
    // the one that should go.
    if (!chosen.has(draft.stream_id)) chosen.set(draft.stream_id, draft)
  }
  return [...chosen.values()]
}

/**
 * Stamp a newly created listing id onto every other draft of the same stream.
 *
 * Called once, after the first draft of a stream creates the product. Without
 * it the next draft would create a second product instead of adding to the
 * first. Drafts already settled are left alone — their work is done, and
 * rewriting history on them would only confuse the queue view.
 */
export function backfillListingId(
  drafts: readonly QueuedDraft[],
  streamId: string,
  listingId: string,
): QueuedDraft[] {
  return drafts
    .filter((d) => d.stream_id === streamId && d.listing_id === null && !d.settled)
    .map((d) => ({ ...d, listing_id: listingId }))
}

/**
 * The continuation listing this phone created for a full one, remembered
 * (29 Nov audit).
 *
 * "Start continuation listing" always made a new product. A piece captured on
 * the full listing after its continuation existed was parked full again, the
 * banner came back, and the next tap made a third product with the same title
 * — three or four on one stream. The banner now joins the continuation that
 * exists. Its drafts are the first place to look, but the screen hands pushed
 * drafts over to the backend and deletes them, so the id is also kept here
 * when the continuation's first push creates it (push.ts).
 */
const CONTINUATION_KEY = 'tikshop.continuation.'

/**
 * push.ts's LISTING_FULL_MARKER, spelled out again here so the queue need not
 * import the pusher (which imports the queue). Keep the two the same.
 */
export const FULL_MARKER = '[listing-full]'

export function rememberContinuation(fullListingId: string, continuationId: string): void {
  try {
    localStorage.setItem(CONTINUATION_KEY + fullListingId, continuationId)
  } catch {
    /* private mode: the drafts on the phone still say it */
  }
}

export function rememberedContinuation(fullListingId: string): string | null {
  try {
    return localStorage.getItem(CONTINUATION_KEY + fullListingId)
  } catch {
    return null
  }
}

/**
 * Where drafts parked on a full listing should go: the continuation that
 * already exists, else a new one.
 *
 * In order: one whose listing exists (its drafts on this phone say so, or this
 * phone remembers creating it); then one still being created, whose stream
 * they join so its first draft creates one product for all of them; then a new
 * stream. A continuation whose own drafts were parked full is full itself, so
 * it is passed over and this listing gets a fresh one.
 */
export function continuationTarget(
  drafts: readonly QueuedDraft[],
  fullListingId: string,
  remembered: string | null = rememberedContinuation(fullListingId),
  fresh: () => string = () => crypto.randomUUID(),
): { stream_id: string; listing_id: string | null } {
  const isFull = (d: QueuedDraft) => isStuck(d) && Boolean(d.error?.includes(FULL_MARKER))
  const ours = drafts.filter((d) => d.continues_from === fullListingId)
  const fullOnes = new Set(ours.filter(isFull).map((d) => d.listing_id ?? d.stream_id))
  const open = ours.filter((d) => !fullOnes.has(d.listing_id ?? d.stream_id))
  const created = open.filter((d) => d.listing_id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  if (created?.listing_id) return { stream_id: created.stream_id, listing_id: created.listing_id }
  if (remembered && !fullOnes.has(remembered)) return { stream_id: remembered, listing_id: remembered }
  const pending = open.find((d) => d.listing_id === null && !d.settled)
  if (pending) return { stream_id: pending.stream_id, listing_id: null }
  return { stream_id: fresh(), listing_id: null }
}

/**
 * Put a stalled SKU back in the queue, by hand.
 *
 * Resetting `attempts` is the point: automatic retries stop at
 * MAX_AUTO_ATTEMPTS so a genuinely invalid SKU cannot burn the shop's daily
 * listing allowance forever, and without a reset the button would appear to do
 * nothing. Clearing `settled` and the error matters too — a settled item is
 * never pushed again whatever its status says, and a stale error under a
 * retrying row reads as a fresh failure.
 *
 * The idempotency key is deliberately NOT regenerated. If the previous attempt
 * actually reached TikTok and only the reply was lost, the same key makes this
 * a no-op that returns the original product rather than a duplicate.
 */
export async function retryDraft(draftId: string): Promise<void> {
  await updateDraft(draftId, {
    status: 'queued' satisfies DraftStatus,
    error: null,
    attempts: 0,
    retryAfter: 0,
    settled: false,
  })
}

/** Items a person needs to look at: out of automatic attempts. */
/**
 * Is this draft done moving on its own?
 *
 * THE one rule, because it had three call sites and only one of them was
 * updated. `needsAttention` learned that a parked draft counts; the row badge
 * and the Retry button did not, so the screen showed a red banner saying
 * "2 SKUs could not be listed and stopped retrying" above two rows badged
 * **Retrying** with no Retry button on either. Brien photographed exactly that.
 *
 * Both ways a draft stops: it used up its automatic attempts, or it was parked
 * on the first one because the rejection will repeat.
 */
export function isStuck(draft: QueuedDraft): boolean {
  if (draft.settled || draft.status !== 'failed') return false
  return draft.attempts >= MAX_AUTO_ATTEMPTS || draft.retryAfter === PARKED
}

/**
 * The other drafts a full listing will refuse too: same stream, same listing,
 * still due to be pushed.
 *
 * When one push comes back LISTING_FULL every later draft of that stream will,
 * one backend push each — forty of them for a Bulk Add that crosses the listing's
 * limit. Parking them all at once spares those pushes and lands them in the
 * exact state each would have reached alone, so "Start continuation listing"
 * moves them together, as it always moved everything parked full.
 *
 * Same listing as well as same stream, because the screen shows a listing's
 * drafts by `listing_id`: a draft parked here must appear under the banner
 * whose button moves it. Left alone: drafts already in flight (one per stream,
 * so only an orphan the reviver will hand back) and drafts already stopped for
 * a reason of their own — that reason is what a person needs to read, and
 * Retry still sends them, to be parked full by their own push if so.
 */
export function waitingOnSameListing(
  drafts: readonly QueuedDraft[],
  full: QueuedDraft,
): QueuedDraft[] {
  return drafts.filter(
    (d) =>
      d.draft_id !== full.draft_id &&
      d.stream_id === full.stream_id &&
      d.listing_id === full.listing_id &&
      !d.settled &&
      // Never tried: it cannot be on TikTok already. A failed one may have
      // landed with its answer lost (a timeout on the 100th), so it goes
      // through its own push, which dedupes it or parks it full itself
      // (review, 29 Nov).
      d.status === 'queued' &&
      d.attempts === 0 &&
      !isStuck(d),
  )
}

export function needsAttention(drafts: readonly QueuedDraft[]): QueuedDraft[] {
  /**
   * Two ways an item stops moving, and both need a person.
   *
   * It only tested the attempt count. A non-retryable rejection is parked on
   * its FIRST attempt — `afterAttempt` sets retryAfter to PARKED and leaves
   * attempts at 1 — so it failed both tests at once: `dueForPush` skipped it
   * because its backoff never elapses, and this skipped it because one attempt
   * is not five. The row sat in the queue as "failed" with nothing ever
   * picking it up and nothing ever asking anybody to look at it.
   *
   * That is the worst state in the whole queue: work that is neither done nor
   * moving nor visible, on a screen somebody is relying on mid-broadcast.
   */
  return drafts.filter(isStuck)
}

/** Unpushed work, for the "3 SKUs waiting to upload" indicator. */
export function pendingCount(drafts: readonly QueuedDraft[]): number {
  return drafts.filter((d) => !d.settled && d.status !== 'pushed').length
}

/**
 * Backoff for a failed push: 5, 15, then 30 s at most.
 *
 * It was 5, 15, 45, 135 s (capped at five minutes). On 3 Dec, India live, a
 * listing's queue sat for twenty minutes: each failed push held the listing
 * for its 120 s deadline, then a landed-check, then a wait that grew to over
 * two minutes, with the SKUs behind it queued the whole time. A queued write
 * is safe to send again — it carries its idempotency key — so the wait only
 * spaces attempts out; it is not what keeps them safe.
 *
 * Kept from being too short by the attempts themselves: a timed-out push is
 * already two minutes, and a failure that reached nobody (no connection, the
 * probe says offline, the app was paused) costs none of the five attempts.
 */
export const MAX_RETRY_DELAY_MS = 30_000
export function retryDelayMs(attempts: number): number {
  return Math.min(5000 * 3 ** Math.max(0, attempts - 1), MAX_RETRY_DELAY_MS)
}

/**
 * Drafts waiting out a retry delay that could go now: failed, still within
 * their automatic attempts, not parked, and not yet due.
 */
export function backingOff(drafts: readonly QueuedDraft[], now: number = Date.now()): QueuedDraft[] {
  return drafts.filter(
    (d) => !d.settled && d.status === 'failed' && !isStuck(d) && d.retryAfter > now && d.retryAfter !== PARKED,
  )
}

/**
 * Send those now instead of after their wait ("Retry now", or the connection
 * coming back). Safe: each carries its idempotency key, so one that did land
 * is answered by the backend with the original rather than listed twice. Not
 * an attempt reset — a SKU TikTok keeps refusing still stops at five.
 */
export async function skipBackoff(now: number = Date.now(), only?: ReadonlySet<string>): Promise<number> {
  const due = backingOff(await allDrafts(), now).filter((d) => !only || only.has(d.draft_id))
  for (const d of due) {
    // Read again inside the write: a push may have settled it meanwhile.
    const cur = await getDraft(d.draft_id)
    if (!cur || cur.settled || cur.status !== 'failed' || isStuck(cur)) continue
    await updateDraft(d.draft_id, { retryAfter: 0 })
  }
  return due.length
}

/**
 * How long to wait after losing a race for the listing's lease.
 *
 * Short, because the holder is mid-push and will be done in a second or two,
 * and jittered so two devices that collided do not collide again on the
 * rebound.
 */
export function contendedDelayMs(random: () => number = Math.random): number {
  return 750 + Math.floor(random() * 1250)
}

/** Next state after an attempt. Kept pure for the same reason as dueForPush. */
export function afterAttempt(
  draft: QueuedDraft,
  outcome:
    | { ok: true; tiktokProductId: string; listingId?: string; nameShortenedTo?: string | null }
    | { ok: false; error: string; retryable: boolean; contended?: boolean },
  now: number = Date.now(),
  random: () => number = Math.random,
): QueuedDraft {
  if (outcome.ok) {
    return {
      ...draft,
      status: 'pushed' satisfies DraftStatus,
      settled: true,
      pushed_at: new Date(now).toISOString(),
      error: null,
      tiktok_image_uri: draft.tiktok_image_uri,
      // A create returns the listing id the rest of the stream appends to, so
      // it is recorded here as well as back-filled onto the stream's siblings.
      listing_id: outcome.listingId ?? draft.listing_id,
      attempts: draft.attempts + 1,
      retryAfter: 0,
      ...(outcome.nameShortenedTo ? { name_shortened_to: outcome.nameShortenedTo } : {}),
    }
  }

  // Contention is not a failure of this SKU, so it must not consume one of its
  // five automatic attempts. Five quick collisions on a busy stream would
  // otherwise park a perfectly good SKU and make someone push it by hand
  // mid-broadcast — the exact opposite of what the queue is for.
  if (outcome.contended) {
    return {
      ...draft,
      status: 'queued' satisfies DraftStatus,
      error: null,
      attempts: draft.attempts,
      retryAfter: now + contendedDelayMs(random),
      settled: false,
    }
  }

  const attempts = draft.attempts + 1
  return {
    ...draft,
    status: 'failed' satisfies DraftStatus,
    // TikTok's own wording, not a generic message. A vague error is what makes
    // the current app frustrating when a listing is refused.
    error: outcome.error,
    attempts,
    // A non-retryable rejection is parked immediately rather than retried:
    // it will fail identically and each attempt costs daily allowance.
    retryAfter: outcome.retryable ? now + retryDelayMs(attempts) : PARKED,
    settled: false,
  }
}
