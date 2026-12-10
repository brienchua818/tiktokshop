/**
 * Client for the Apps Script backend.
 *
 * The backend is a Google Apps Script web app, not a normal JSON API, and it
 * has three quirks that every call has to account for. They are handled once,
 * here, rather than at each call site.
 *
 * **1. The HTTP status is always 200.**
 * Apps Script's `ContentService` cannot set a status code, so the real one is
 * carried in the body as `_status`. Branching on `response.ok` would treat
 * "sign in first" and "TikTok refused this listing" as successes.
 *
 * **2. A POST must be a "simple request", or CORS blocks it.**
 * Apps Script does not answer the `OPTIONS` preflight that a
 * `Content-Type: application/json` POST triggers, so the browser refuses the
 * request before it is sent. Sending `text/plain` avoids the preflight
 * entirely, and the router parses the body as JSON regardless of what the
 * header claims.
 *
 * **3. Every call answers with a 302 to `script.googleusercontent.com`.**
 * `fetch` follows it, and a 302 turns a POST into a GET — which is exactly
 * what the echo URL expects. Verified end to end against the live deployment
 * before this was written.
 *
 * Everything is a POST, including reads. Not for correctness — the router
 * takes parameters from the query string or the body — but so the Google ID
 * token travels in the body rather than in a URL, and therefore stays out of
 * browser history, referrers and Google's own request logs.
 */

const BASE = import.meta.env.VITE_APPS_SCRIPT_URL as string | undefined

export class ScriptError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Machine-readable code, where the backend sends one. */
    readonly code?: string | number,
    readonly payload?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ScriptError'
  }

  /**
   * A TIMEOUT only: wall-clock ms the timed-out send actually waited (the last
   * send, when `call` made two). Far past its deadline means the timer could
   * not run on time — iOS had the app suspended — rather than a slow server.
   */
  waitedMs?: number

  /**
   * What to show a person: the message, then the code in brackets.
   *
   * The code is the handle for diagnosis — TS-EXP-13 is one line of the
   * backend and nothing else — so it belongs on the screen where it will be
   * photographed. LISTING_FULL and LISTING_BUSY are flow signals the app
   * already acts on, not faults, so they are not shown.
   */
  get display(): string {
    const c = this.code === undefined || this.code === null ? '' : String(this.code)
    if (!c || c === 'LISTING_FULL' || c === 'LISTING_BUSY') return this.message
    return `${this.message} [${c}]`
  }

  /** The session has expired or was never established. */
  get isAuthError(): boolean {
    return this.status === 401
  }

  /**
   * The credential this device holds is genuinely dead, so signing out is right.
   *
   * Not the same question as `isAuthError`, and conflating the two is what
   * signed people out mid-stream. A 401 has several causes and only some of
   * them mean the person must sign in again:
   *
   *   SESSION_EXPIRED / SESSION_INVALID / TOKEN_REJECTED   really dead
   *   NO_EMAIL / EMAIL_UNVERIFIED                          the account cannot be used
   *   NO_TOKEN                                             the request lost its body
   *   GOOGLE_UNREACHABLE                                   Google is down, not them
   *   BACKEND_NOT_CONFIGURED / CLIENT_ID_MISMATCH          a deployment fault
   *
   * A timeout or a dropped connection is not a 401 at all and must never
   * discard a credential: the session is fine, the request was not.
   */
  get isCredentialDead(): boolean {
    if (this.status !== 401) return false
    const dead = ['SESSION_EXPIRED', 'SESSION_INVALID', 'TOKEN_REJECTED', 'NO_EMAIL', 'EMAIL_UNVERIFIED', 'NO_CREDENTIAL_ON_DEVICE']
    return dead.includes(String(this.code ?? ''))
  }

  /** Signed in, but not yet approved to act — a different thing from not signed in. */
  get isPending(): boolean {
    return this.status === 403
  }

  /** Retrying unchanged is the right response. */
  get isRetryable(): boolean {
    /**
     * The backend can say so outright, and on a push it has to.
     *
     * Every exception during a push used to come back 422, so a transient
     * Drive outage was indistinguishable from "TikTok refused this title" and
     * both were parked for ever. The backend now marks the unanticipated ones
     * (TS-UNC-00 — the runtime raised it, nobody decided it) with
     * `retryable: true`, and this honours that above the status code.
     */
    if (this.payload && typeof this.payload.retryable === 'boolean') {
      return this.payload.retryable
    }
    return this.status === 0 || this.code === 'LISTING_BUSY' || this.status >= 500
  }

  /** The stream has outgrown this listing and needs a continuation. */
  get isListingFull(): boolean {
    return this.code === 'LISTING_FULL'
  }

  /**
   * The request may have been carried out, but the answer never arrived.
   *
   * A rejection from TikTok is a decision — it definitely did not happen. But
   * a lost connection, a redirect the browser mishandled, or a page where JSON
   * was expected all leave the same question open: the write may well have
   * landed and only the reply was dropped. A push in that state must not be
   * reported as failed until someone has looked.
   */
  get isOutcomeUnknown(): boolean {
    return (
      this.status === 0 ||
      this.code === 'NOT_JSON' ||
      this.code === 'REDIRECT_METHOD' ||
      this.status === 502 ||
      this.status === 504
    )
  }
}

/**
 * The Google ID token.
 *
 * Held in memory, and mirrored to sessionStorage so a page reload does not
 * force a fresh sign-in prompt. Deliberately NOT localStorage: the token is a
 * bearer credential with about an hour's life, and it has no business
 * outliving the tab it was issued to.
 */
let idToken: string | null = null

const TOKEN_KEY = 'tikshop.id_token'

/**
 * Moves on every time a credential is thrown away — a sign-out, or a dead
 * session being dropped. A reply that was asked for under an older value was
 * asked for by somebody who is no longer here, and must not sign them back in.
 */
let epoch = 0
export function credentialEpoch(): number {
  return epoch
}

export function setIdToken(token: string | null): void {
  if (!token) epoch++
  idToken = token
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token)
    else sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    // Private mode, or storage disabled. The in-memory copy still works for
    // this tab, which is the case that matters.
  }
}

export function getIdToken(): string | null {
  if (idToken) return idToken
  try {
    idToken = sessionStorage.getItem(TOKEN_KEY)
  } catch {
    idToken = null
  }
  return idToken
}

/** Seconds until the token expires, or 0 if it is gone or unreadable. */
export function tokenSecondsLeft(token = getIdToken()): number {
  if (!token) return 0
  try {
    // A JWT's middle segment is base64url-encoded JSON. Read `exp` rather than
    // waiting for a 401: re-prompting a second before a push is far better
    // than losing the push and re-prompting after.
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')))
    const exp = Number(payload.exp)
    if (!Number.isFinite(exp)) return 0
    return Math.max(0, Math.floor(exp - Date.now() / 1000))
  } catch {
    return 0
  }
}

/** True when the token is gone, or close enough to expiry to be worth renewing. */
export function tokenNeedsRenewal(marginSeconds = 300): boolean {
  return tokenSecondsLeft() < marginSeconds
}

/**
 * The backend's own session, issued at whoami and good for a working day.
 *
 * The Google token above lives an hour; this is what stops a phone being sent
 * back to the sign-in screen mid-stream when Google's silent renewal does not
 * fire (two phones, 7 Sep). localStorage rather than sessionStorage on
 * purpose: the phone is installed to the home screen and reopened many times
 * in a day, and each reopen is a new tab as far as sessionStorage is
 * concerned. The token names one account and expires; it cannot mint another.
 */
const SESSION_KEY = 'tikshop.session'
let sessionToken: string | null = null

export function setSessionToken(token: string | null): void {
  if (!token) epoch++
  sessionToken = token
  try {
    if (token) localStorage.setItem(SESSION_KEY, token)
    else localStorage.removeItem(SESSION_KEY)
  } catch {
    // Storage unavailable: the in-memory copy still covers this visit.
  }
}

export function getSessionToken(): string | null {
  if (sessionToken) return sessionToken
  try {
    sessionToken = localStorage.getItem(SESSION_KEY)
  } catch {
    sessionToken = null
  }
  return sessionToken
}

/** Milliseconds until a backend session expires, 0 if absent, unreadable or past. */
export function sessionMsLeft(token = getSessionToken(), now = Date.now()): number {
  if (!token) return 0
  try {
    const body = token.split('.')[0]!
    const payload = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')))
    const exp = Number(payload.x)
    if (!Number.isFinite(exp)) return 0
    return Math.max(0, exp - now)
  } catch {
    return 0
  }
}

/** True while the backend session is good for at least `marginMs` more. */
export function hasLiveSession(marginMs = 60_000): boolean {
  return sessionMsLeft() > marginMs
}

/** True when there is any credential that could still work: a live session or a Google token. */
export function hasCredential(): boolean {
  return hasLiveSession() || Boolean(getIdToken())
}

/**
 * How long a call may take before the phone gives up on it.
 *
 * Without this a stalled request held "Checking…" for two minutes and the
 * screen with it (7 Sep). Reads get 25 s; writes are given per action by the
 * caller, because a push uploads a photo and an export builds a workbook with
 * one. On a write, timing out is "outcome unknown", not failure: the request
 * may well have completed, and the queue asks before assuming.
 */
export const READ_TIMEOUT_MS = 25_000

/**
 * Actions that change something, so a timeout on one leaves the outcome
 * unknown rather than merely unanswered.
 *
 * Mirrors WRITE_ACTIONS in apps-script/Api.gs. Kept as a set here rather than
 * inferred from the timeout, because a long deadline means "this is slow", not
 * "this writes": the orders summary takes 60 seconds and changes nothing.
 */
/**
 * Actions that can legitimately run for minutes.
 *
 * Only these can plausibly hit the six-minute execution limit. Everything else
 * that produces no reply threw, and saying so points at the right thing.
 */
const LONG_ACTIONS = new Set(['syncOrders', 'exportOrders', 'exportListing', 'ordersSummary', 'queueFactoryExports', 'runNextExportJob'])

const WRITE_ACTIONS = new Set([
  // Exactly the backend's own WRITE_ACTIONS (apps-script/Api.gs), which is the
  // list this one claimed to mirror and did not. setStock, reserveIdentifier
  // and restoreVariation were missing, so a timed-out stock change told the
  // operator "Nothing was changed, so it is safe to try again" — an invitation
  // to add the same ten units twice.
  'addListing',
  'saveSku',
  'pushSku',
  'setRole',
  'setStock',
  // Read, compare, write, re-read: a timeout leaves it unknown whether the
  // price changed, exactly as for stock.
  'setPrice',
  // A cost correction: read, compare with what the phone showed, write. Ours
  // only (never TikTok), and absolute, but still a write and still locked.
  'setCost',
  'hideListing',
  // Several at once (9 Dec).
  'hideListings',
  'reserveIdentifier',
  'removeVariation',
  'restoreVariation',
  // The word pad's shared words: ops merged under the lock (WordPad.gs). Its
  // ops are intents, so one that already ran is ignored on a resend.
  'wordPadEdit',
  // Not backend writes, but they change things outside the Sheet (a synced
  // order, a file in Drive) and take minutes, so a timeout on one is an
  // unknown outcome for the same reason.
  'syncOrders',
  'exportOrders',
  'exportListing',
  // The per-factory export queue (9 Dec). Not backend WRITE_ACTIONS (the
  // queue locks itself, briefly), but each one changes the queue or makes a
  // file, so a timeout is "may have landed" and none is replayed as a GET.
  'queueFactoryExports',
  'runNextExportJob',
  'retryExportJobs',
  // Factory trips (9 Dec): backend WRITE_ACTIONS. A lost reply on a trip
  // switch or a Change factory may have landed; the screen reloads and asks.
  'saveFactory',
  'saveTrip',
  'activateTrip',
  'changeListingFactory',
  'lockListings',
  'migrateFactoryTrips',
  'rebuildFactoriesView',
  'resolveSheetLetter',
])

export interface CallOptions {
  /** Sent in the body alongside the token. */
  body?: Record<string, unknown>
  /** Skip the token — only `ping`, which is the health check. */
  anonymous?: boolean
  /** Give up after this long. Defaults to READ_TIMEOUT_MS. */
  timeoutMs?: number
}

/**
 * Call one backend action.
 *
 * `action` goes in the query string because the router reads it from there;
 * everything else goes in the body.
 */
/**
 * The credentials a call sent right now would carry.
 *
 * One definition, used by `call` and by anything that needs to know whether
 * two requests carried the same identity — two requests seconds apart can
 * differ, because the session is dropped from a request in its last minute.
 */
export function credentialsToSend(): { session: string | null; token: string | null } {
  return { session: hasLiveSession() ? getSessionToken() : null, token: getIdToken() }
}

export async function call<T>(action: string, options: CallOptions = {}): Promise<T> {
  if (!BASE) {
    throw new ScriptError(
      0,
      'The app is not pointed at a backend yet (VITE_APPS_SCRIPT_URL is unset). This is a deployment problem, not something you can fix here.',
    )
  }

  // Credential order: the backend's own session while it is live, then the
  // Google token (which the backend turns into a new session at whoami).
  // Sending both when both exist costs nothing and lets the backend fall back
  // if the session was invalidated (secret rotated) while the Google token is
  // still good.
  const carried = options.anonymous ? null : credentialsToSend()
  const session = carried ? carried.session : null
  const token = carried ? carried.token ?? undefined : undefined
  if (!options.anonymous && !token && !session) {
    throw new ScriptError(401, 'Sign in with Google to continue.', 'NO_CREDENTIAL_ON_DEVICE')
  }
  /** Whether this call carried an identity, which decides what a 401 means. */
  const sentCredential = Boolean(session || token)

  // Narrowed once, then passed down. The check above cannot narrow a
  // module-level binding for a different function, and re-checking it in each
  // helper invites the two to disagree.
  const base: string = BASE
  const payload = {
    ...options.body,
    ...(session ? { session_token: session } : {}),
    ...(token ? { id_token: token } : {}),
  }
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS

  const posted = await send(base, action, payload, 'POST', timeoutMs)
  if (posted.json) {
    /**
     * A 401 saying no credential arrived, when we know one was sent.
     *
     * Brien's Orders screen, 7 Sep: "Sign in with Google to continue.
     * [NO_TOKEN]" over a summary that had loaded and a sync that had
     * succeeded. He was signed in the whole time.
     *
     * NO_TOKEN is only reachable in the backend when the request carried
     * neither a session token nor a Google token. This client refuses to send
     * a request without one, and puts it in the POST body. So the body did not
     * arrive: the same redirect quirk handled below, in the case where the
     * browser downgrades the POST to a GET instead of failing it. The body
     * goes with the method, and the credential with the body.
     *
     * The retry below already exists for that quirk; it was simply unreachable
     * here, because a JSON reply returns before it and a 401 IS valid JSON. So
     * the one situation the fallback was built for was the one it never saw.
     *
     * Retried once, with the credential in the query where a dropped body
     * cannot take it. A URL-borne token is the cost, and it is the same cost
     * the read fallback below has always paid; it is confined to a recovery
     * that only happens after a request has already failed this way.
     */
    if (sentCredential && credentialMissing(posted.json)) {
      /**
       * Retried once. As a GET when the payload fits in a URL, as a POST when
       * it does not.
       *
       * The credential must NOT be lifted into the query to "protect" it. It
       * was, for a few hours on 16 Sep, and that was a regression: the
       * credential and the arguments travel in the same body, so a transport
       * that drops the body drops both. Putting the credential in the URL only
       * makes a body-less request AUTHENTICATE — and then run with every
       * argument undefined.
       *
       * That is strictly worse than failing. The reply stops being NO_TOKEN,
       * so this branch never runs and the GET retry below — the thing that
       * actually recovered the call — becomes unreachable for every action.
       * `removeVariation` answered "Unknown listing: undefined", which is the
       * exact 15 Sep error the `params.x || body.x` rule was written to
       * eliminate. Worse, `listings` answered an EMPTY LIST with HTTP 200: the
       * stream's own listing invisible, and the next push creating a second
       * product for the same factory run.
       *
       * So the recovery is a fresh request carrying the body again, and
       * `pushSku` — too big for a URL, which is why it was the one action with
       * no recovery at all — now gets the same retry as a POST.
       */
      const asGet = fitsInAUrl(base, action, payload)
      const retried = await send(base, action, payload, asGet ? 'GET' : 'POST', timeoutMs)
      if (retried.json && !credentialMissing(retried.json)) return unwrap<T>(retried.json)
      if (!retried.json) throw pageInsteadOfData(retried, action)

      /**
       * Say what happened, rather than telling somebody who is signed in to
       * sign in. That was the message Brien photographed, and acting on it
       * would have discarded a session that was working.
       */
      throw new ScriptError(
        401,
        `The "${action}" request reached the backend without its sign-in, on both attempts. ` +
          'Your session is still good, so try again.',
        'CREDENTIAL_LOST_IN_TRANSIT',
        posted.json,
      )
    }
    return unwrap<T>(posted.json)
  }

  // The POST came back as an HTML page rather than data.
  //
  // Every Apps Script response is delivered by a 302 to
  // script.googleusercontent.com, and that host answers GET only. Browsers are
  // supposed to turn a POST into a GET when following a 302, and most do — but
  // when one preserves the method instead, the second leg is a POST to a
  // GET-only endpoint and comes back 405 with an error page. It is the browser
  // that decides, so this cannot be fixed on the server.
  //
  // Every action that only reads accepts its arguments from the query string,
  // so the same call can simply be made again as a GET. That is not a
  // workaround for a bug in this code — it is the request the redirect was
  // going to turn into anyway.
  /**
   * A READ is replayed. A write never is.
   *
   * Both cases that land here are cases where the execution ALREADY RAN.
   * Apps Script runs doPost and THEN issues the 302 to the GET-only content
   * host, so a 405 on the second leg is a write that already landed; and a 404
   * there means the execution produced no reply, which `pageInsteadOfData`
   * itself describes as "It may have done part of the work, so check before
   * repeating it" — while this code went ahead and repeated it.
   *
   * `setStock` is where that lands as a wrong number, because it is a DELTA
   * applied by read-modify-write: the replay reads the already-updated
   * quantity and adds the same ten units again. TikTok ends up at 25 where the
   * operator asked for 15, the Sheet is written to match, and buyers can order
   * stock that does not exist. There is no ETag, no version field and no
   * idempotency key on that endpoint to catch it.
   *
   * A read is safe to repeat by definition, and repeating one is the whole
   * reason `route_` accepts its arguments from the query.
   */
  if (!WRITE_ACTIONS.has(action) && fitsInAUrl(base, action, payload)) {
    const got = await send(base, action, payload, 'GET', timeoutMs)
    if (got.json) return unwrap<T>(got.json)
    throw pageInsteadOfData(got, action)
  }

  throw pageInsteadOfData(posted, action)
}

/** One request, and whether it came back as JSON. */
interface Attempt {
  status: number
  url: string
  text: string
  json: Record<string, unknown> | null
}

/**
 * The one place a deadline turns into words.
 *
 * Two sentences, because a read and a write leave different questions open.
 * "It may still have gone through, so check before repeating it" is sound
 * advice about a push and meaningless about fetching a summary: a read changes
 * nothing, so there is nothing to check and repeating it is free. Telling
 * somebody to go and check after a slow read sends them looking for something
 * that was never at stake.
 *
 * A function rather than two literals because there were already two throw
 * sites with the same wording, and the first attempt at this fixed one of
 * them. Two copies of a sentence is one copy too many.
 */
function timedOut(action: string, timeoutMs: number, sentAt?: number): ScriptError {
  const seconds = Math.round(timeoutMs / 1000)
  const error = new ScriptError(
    0,
    WRITE_ACTIONS.has(action)
      ? `"${action}" gave no reply after ${seconds}s. It may still have gone through, so check before repeating it.`
      : `"${action}" gave no reply after ${seconds}s. Nothing was changed, so it is safe to try again.`,
    'TIMEOUT',
  )
  if (sentAt !== undefined) error.waitedMs = Date.now() - sentAt
  return error
}

async function send(
  base: string,
  action: string,
  payload: Record<string, unknown>,
  method: 'GET' | 'POST',
  timeoutMs: number,
): Promise<Attempt> {
  const controller = new AbortController()
  const sentAt = Date.now()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const url =
    method === 'GET'
      ? `${base}?${new URLSearchParams({ action, ...stringify(payload) }).toString()}`
      : `${base}?action=${encodeURIComponent(action)}`

  let response: Response
  try {
    response = await fetch(url, {
      method,
      // text/plain keeps this a "simple request" so no CORS preflight is
      // triggered — Apps Script would not answer one. The router parses the
      // body as JSON regardless of the declared type.
      ...(method === 'POST'
        ? {
            headers: { 'content-type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload),
          }
        : {}),
      // Explicit rather than relied upon: the 302 to script.googleusercontent.com
      // is how every Apps Script response is delivered.
      redirect: 'follow',
      signal: controller.signal,
    })
  } catch (cause) {
    clearTimeout(timer)
    // A request we gave up on is not a request that failed: it may have run to
    // completion on the backend. Status 0 keeps it "outcome unknown" and
    // retryable; the code lets the screen say what actually happened.
    if (controller.signal.aborted) {
      throw timedOut(action, timeoutMs, sentAt)
    }
    // "No signal" and "the server said no" are different problems: the first
    // is what the offline queue exists to absorb and must not read as an error.
    throw new ScriptError(0, `No connection: ${(cause as Error).message}`)
  }

  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    clearTimeout(timer)
    if (controller.signal.aborted) {
      // Names the action, because a photographed banner is the only diagnosis
      // anybody gets mid-broadcast, and "no reply after 25s" on its own does
      // not say which of a dozen calls gave up.
      throw timedOut(action, timeoutMs, sentAt)
    }
    throw new ScriptError(0, `No connection: ${(cause as Error).message}`)
  }
  clearTimeout(timer)
  let json: Record<string, unknown> | null = null
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    json = null
  }
  return { status: response.status, url: response.url, text, json }
}

/** Query strings are not a place to put a photo. */
function fitsInAUrl(base: string, action: string, payload: Record<string, unknown>): boolean {
  const query = new URLSearchParams({ action, ...stringify(payload) }).toString()
  // Apps Script stops well before a browser does; 6000 leaves room and still
  // covers every read, whose largest field is the ID token at roughly 1 KB.
  return base.length + query.length < 6000
}

/** URLSearchParams wants strings, and an object would arrive as [object Object]. */
function stringify(payload: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue
    out[key] = typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
  return out
}

/**
 * The error for a response that was not data.
 *
 * The HTTP status and the host that answered are the whole diagnosis, and the
 * message used to carry neither — so a deployment that is not shared with
 * "Anyone" and a redirect the browser mishandled produced identical text.
 */
function pageInsteadOfData(attempt: Attempt, action: string): ScriptError {
  const host = (() => {
    try {
      return new URL(attempt.url).host
    } catch {
      return 'the backend'
    }
  })()

  if (attempt.status === 405) {
    return new ScriptError(
      502,
      `This browser sent the request in a way Apps Script will not answer (405 from ${host}). ` +
        'Reading works but saving will not. Try Chrome, and tell Brien.',
      'REDIRECT_METHOD',
    )
  }
  /**
   * A 404 from the content host is not a sharing problem, and saying it was
   * sent Brien to check a deployment that was fine.
   *
   * Apps Script answers by redirecting to a one-time reply on
   * script.googleusercontent.com. A 404 there means the reply is not
   * there — the execution produced none. Overwhelmingly that is the six-minute
   * execution limit on a long job (an order sync or an export), or a crash.
   * The deployment itself cannot be the cause: an unshared or missing one is
   * refused at script.google.com with 401/403, before any content URL exists.
   *
   * Verified on 15 Sep: `ping` answered 200 anonymously in two seconds while
   * this message was telling him the deployment was probably not published.
   */
  if (attempt.status === 404 && /googleusercontent/.test(host)) {
    /**
     * "No reply" is a crash OR a timeout, and only one of those is likely.
     *
     * This message named the six-minute limit as the cause and told the reader
     * to look for "a long sync or export". Brien got it on a pushSku — which
     * does a handful of TikTok calls and a Drive write, and has no business
     * taking six minutes. So the message sent him hunting for a slow job when
     * the likely answer was an exception partway through.
     *
     * A short action that produced no reply almost certainly threw. A long one
     * probably ran out of time. The message now says which case this is, by
     * the action's own deadline, rather than asserting the same cause for both.
     */
    const long = LONG_ACTIONS.has(action)
    return new ScriptError(
      502,
      `The backend started "${action}" and produced no reply. ` +
        (long
          ? 'On a job this long that usually means it ran past Apps Script\u2019s six-minute limit. '
          : 'An action this short does not normally time out, so it most likely hit an error partway through. ') +
        'It may have done part of the work, so check before repeating it \u2014 ' +
        'the Execution log for this run says exactly how far it got.',
      'NOT_JSON',
    )
  }

  return new ScriptError(
    502,
    `The backend returned a page instead of data (HTTP ${attempt.status} from ${host}). ` +
      'The Apps Script deployment may not be published to "Anyone", or may be out of date. ' +
      'Check its Execution log.',
    'NOT_JSON',
  )
}

/** Quirk: the real status is in the body, not the HTTP response. */
/**
 * A refusal that means the credential never reached the backend.
 *
 * Distinct from "your session has ended", which is the same HTTP status and a
 * completely different situation: one is retryable and invisible, the other
 * needs the person to sign in. Only the backend's own code can tell them
 * apart, which is why every refusal carries one.
 */
function credentialMissing(payload: Record<string, unknown>): boolean {
  return Number(payload._status ?? 200) === 401 && String(payload.code ?? '') === 'NO_TOKEN'
}

function unwrap<T>(payload: Record<string, unknown>): T {
  const status = Number(payload._status ?? 200)
  if (status >= 400) {
    throw new ScriptError(
      status,
      (payload.error as string) ?? `Request failed (${status}).`,
      payload.code as string | number | undefined,
      payload,
    )
  }
  return payload as T
}


/** Health check. The only action that needs no identity. */
export function ping(): Promise<{ ok: boolean; time: string }> {
  return call('ping', { anonymous: true })
}
