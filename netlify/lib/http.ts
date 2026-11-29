import { currentUser, type SessionPayload } from './session'
import { verifyIdToken } from './google-auth'

/**
 * Shared HTTP helpers for the functions.
 *
 * Two rules enforced here rather than remembered in each handler:
 * every endpoint requires a session, and no internal error text ever reaches
 * the browser.
 */

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })
}

export function badRequest(message: string): Response {
  return json({ error: message }, 400)
}

export function unauthorised(): Response {
  return json({ error: 'Not signed in.' }, 401)
}

/**
 * An error whose message was written to be read by the person who hit it.
 *
 * Everything else is masked, and should be. But the blanket mask was also
 * swallowing the messages this app writes on purpose — "the photo may be
 * unreadable" became "Something went wrong", which sends the reader looking
 * in the wrong place. Marking the deliberate ones keeps the default closed
 * while letting the useful ones through.
 */
export class PublicError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message)
    this.name = 'PublicError'
  }
}

/**
 * Describe an upstream API failure without quoting it.
 *
 * An HTTP status and an error type from a provider are diagnosis, not
 * disclosure: 401 means the key, 429 means the rate limit, 400 means the
 * request. Neither carries a credential or anything about the account, and
 * without them a misconfigured key is indistinguishable from an unreadable
 * photo — which cost an afternoon of guessing.
 */
function upstreamSummary(error: unknown): string | null {
  const e = error as
    | { status?: unknown; error?: { error?: { type?: unknown; message?: unknown } } }
    | null
  const status = typeof e?.status === 'number' ? e.status : null
  if (status === null) return null

  const type = e?.error?.error?.type
  const kind = typeof type === 'string' ? type : 'error'
  const detail = typeof e?.error?.error?.message === 'string' ? e.error.error.message : ''

  // A 4xx that is not about credentials is about the request WE built, and the
  // provider's message says exactly what is wrong with it. That text describes
  // our own payload — it carries no key and nothing about the account — and
  // withholding it means the person in the factory reports "HTTP 400" and I
  // guess from here. Quoted for those two statuses only, and capped.
  if ((status === 400 || status === 422) && detail) {
    return `The AI service refused the request (HTTP ${status}): ${detail.slice(0, 300)}`
  }

  switch (status) {
    case 401:
    case 403:
      return 'The AI service rejected our credentials (HTTP ' + status + '). The API key on this deployment is missing, wrong, or out of credit. Tell Brien.'
    case 429:
      return 'The AI service is rate limiting us right now. Wait a few seconds and try again, or type the name.'
    case 529:
      return 'The AI service is overloaded. Try again in a moment, or type the name.'
    default:
      return `The AI service refused the request (HTTP ${status}: ${kind}). Tell Brien.`
  }
}

/**
 * Log the real error, return a safe one.
 *
 * Handlers that talk to TikTok pass `detail` through deliberately, because
 * TikTok's rejection text is exactly what the operator needs to see. Anything
 * else — a database error, a missing env var — is logged and replaced.
 */
export function serverError(error: unknown, safeMessage = 'Something went wrong.'): Response {
  console.error('[tikshop]', error)

  if (error instanceof PublicError) {
    return json({ error: error.message }, error.status)
  }

  const upstream = upstreamSummary(error)
  if (upstream) return json({ error: upstream }, 502)

  return json({ error: safeMessage }, 500)
}

export interface Authed {
  user: SessionPayload
}

/**
 * Wrap a handler so it only runs for a signed-in company account.
 *
 * This is the single gate. Forgetting it on one endpoint is how the previous
 * app's backend ended up open, so it is applied by default rather than
 * remembered per file.
 */
export function withAuth(
  handler: (request: Request, ctx: Authed) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request: Request) => {
    // currentUser() is INSIDE the try. It can throw — a missing SESSION_SECRET
    // makes it throw — and an escaped throw is handled by the platform, which
    // returns the full stack trace and server file paths to the caller. That
    // is information disclosure, and it is precisely the class of mistake this
    // app exists to stop making.
    try {
      const user = currentUser(request)
      if (!user) return unauthorised()
      return await handler(request, { user })
    } catch (error) {
      return serverError(error)
    }
  }
}

/** Identity established from a Google ID token, rather than a session cookie. */
export interface IdentifiedUser {
  email: string
  name: string
}

/**
 * How long an allowlist answer is trusted before it is checked again.
 *
 * Short enough that revoking someone takes effect within a livestream, long
 * enough that a burst of pushes does not make a round trip each time. Cached
 * per Lambda instance, so it is at worst a few minutes stale on one warm
 * instance.
 */
const APPROVAL_TTL_MS = 5 * 60_000
const approvals = new Map<string, { approved: boolean; checked: number }>()

function appsScriptUrl(): string | undefined {
  // VITE_ prefixed so the frontend build sees it too; read under both names so
  // renaming one does not silently break the other.
  return process.env.APPS_SCRIPT_URL || process.env.VITE_APPS_SCRIPT_URL
}

/**
 * Is this person allowed to act, according to the Apps Script allowlist?
 *
 * The allowlist lives in the Sheet and is the single authority on who may do
 * anything — so these functions ask it rather than keeping a second copy that
 * could drift.
 *
 * It matters here specifically because these are the AI endpoints. A valid
 * Google ID token proves only that someone has a Google account, and every
 * one of these calls costs real money: without this check, anyone who found
 * the URL could run up the model bill.
 */
async function isApproved(idToken: string, email: string): Promise<boolean> {
  const cached = approvals.get(email)
  if (cached && Date.now() - cached.checked < APPROVAL_TTL_MS) return cached.approved

  const base = appsScriptUrl()
  if (!base) {
    // Fails CLOSED, for the same reason the audience check does: a backend
    // that cannot check permission must not assume it.
    console.error('[tikshop] APPS_SCRIPT_URL is unset; cannot check the allowlist')
    return false
  }

  try {
    const response = await fetch(`${base}?action=whoami`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ id_token: idToken }),
      redirect: 'follow',
    })
    const payload = (await response.json()) as { approved?: boolean; _status?: number; code?: string }
    const approved = payload._status === undefined && payload.approved === true
    // Only a definite answer is remembered (29 Nov audit). Apps Script also
    // answers with a _status when it could not reach Google's tokeninfo
    // (GOOGLE_UNREACHABLE) or a Sheet read timed out — a bad second, not a
    // verdict. Caching those as "not approved" refused AI name and Voice for
    // five minutes on that warm instance. A plain reply (approved true or
    // false) or an explicit approval refusal is a verdict; anything else is
    // asked again next time.
    const definite =
      payload._status === undefined || payload.code === 'AWAITING_APPROVAL' || payload.code === 'ACCOUNT_BLOCKED'
    if (definite) approvals.set(email, { approved, checked: Date.now() })
    return approved
  } catch (error) {
    console.error('[tikshop] allowlist check failed', error)
    return false
  }
}

/**
 * Who an app session belongs to, asked of the backend that signed it.
 *
 * The Google ID token these functions verify lives one hour, and Safari on
 * iPhone often refuses the silent renewal, so AI name and Voice stopped an
 * hour into every stream (Brien, 29 Nov: "AI name not working"). The app also
 * holds the backend's own session — HMAC-signed by Apps Script, good for
 * fourteen hours — so when the Google token cannot be renewed the app sends
 * that instead, and this asks Apps Script's whoami who it is and whether they
 * are approved. The signing secret never leaves Apps Script. A good answer is
 * kept for a while per token, so a stream pays for this once, not per tap.
 */
const SESSION_CHECK_TTL_MS = 30 * 60_000
const sessions = new Map<string, { user: IdentifiedUser; approved: boolean; checked: number }>()

export async function whoIsSession(
  token: string,
  fetcher: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<{ user: IdentifiedUser; approved: boolean } | null> {
  const cached = sessions.get(token)
  if (cached && now - cached.checked < SESSION_CHECK_TTL_MS) return cached
  const base = appsScriptUrl()
  if (!base) {
    console.error('[tikshop] APPS_SCRIPT_URL is unset; cannot check a session')
    return null
  }
  try {
    const response = await fetcher(`${base}?action=whoami`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ session_token: token }),
      redirect: 'follow',
    })
    const payload = (await response.json()) as { email?: string; name?: string; approved?: boolean; _status?: number }
    if (payload._status !== undefined || !payload.email) return null
    const entry = {
      user: { email: String(payload.email).toLowerCase(), name: String(payload.name || '') },
      approved: payload.approved === true,
      checked: now,
    }
    // Only a recognised session is kept; a refusal is asked again next time.
    sessions.set(token, entry)
    if (sessions.size > 500) sessions.delete(sessions.keys().next().value as string)
    return entry
  } catch (error) {
    console.error('[tikshop] session check failed', error)
    return null
  }
}

/**
 * Authenticate with a Google ID token, and require an approved account.
 *
 * The Apps Script backend is the app's identity authority. These functions are
 * the AI calls, which live here only because the model API keys do — so they
 * verify the token themselves and then defer to the allowlist for permission.
 *
 * The token arrives in the body rather than a header, for the same reason the
 * Apps Script client puts it there: a header would trigger a CORS preflight,
 * and the two clients should not diverge over something so easy to forget.
 */
export function withIdToken(
  handler: (
    request: Request,
    ctx: { user: IdentifiedUser },
    body: Record<string, unknown>,
  ) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request: Request) => {
    // Everything inside the try, including reading the body: an escaped throw
    // is handled by the platform, which returns the stack trace and server
    // paths to the caller.
    try {
      let body: Record<string, unknown> = {}
      try {
        const text = await request.text()
        if (text) body = JSON.parse(text) as Record<string, unknown>
      } catch {
        return json({ error: 'Expected a JSON body.' }, 400)
      }

      const idToken = body.id_token as string | undefined
      const sessionToken = body.session_token as string | undefined
      let user = idToken ? await verifyIdToken(idToken) : null
      let approved: boolean
      if (user && idToken) {
        approved = await isApproved(idToken, user.email)
        if (!approved && sessionToken) {
          // The allowlist check on the Google token failed, possibly for a
          // transient reason (29 Nov audit). The app session the phone also
          // sent is its own credential, checked by the same backend, so it
          // gets its turn before the person is told they are not approved.
          const who = await whoIsSession(sessionToken)
          if (who?.approved) {
            user = who.user
            approved = true
          }
        }
      } else if (sessionToken) {
        // The Google token was stale or absent: the app's own session stands in.
        const who = await whoIsSession(sessionToken)
        if (!who) return unauthorised()
        user = who.user
        approved = who.approved
      } else {
        return unauthorised()
      }

      if (!approved) {
        // Deliberately explicit: someone waiting for approval should know that
        // is what is happening, not see a generic refusal.
        return json(
          {
            error: `${user.email} is not approved to use this app yet. Ask Brien to approve the account.`,
          },
          403,
        )
      }

      return await handler(request, { user }, body)
    } catch (error) {
      return serverError(error)
    }
  }
}

/** Require a specific HTTP method. */
export function methodNotAllowed(allowed: string): Response {
  return json({ error: `Method not allowed. Use ${allowed}.` }, 405, { allow: allowed })
}

/** Read a required query parameter. */
export function requireParam(request: Request, name: string): string {
  const value = new URL(request.url).searchParams.get(name)
  if (!value) throw new HttpError(`Missing required parameter: ${name}`, 400)
  return value
}

/** An error carrying the status to return. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

/** Convert a thrown HttpError into its response; rethrow anything else. */
export function toResponse(error: unknown): Response {
  if (error instanceof HttpError) return json({ error: error.message }, error.status)
  throw error
}
