import type { Reach } from './reach'

/**
 * A small record of push attempts on this device, kept so the next stall can
 * be explained from facts instead of guessed at (3 Dec: twenty minutes with
 * nothing landing, and nothing to say whether it was the wifi, the server or
 * iOS pausing the app).
 *
 * The newest PUSH_LOG_MAX attempts in localStorage. Failures are also sent to
 * the backend Log — once a later request has got through, since a failure
 * cannot be reported over the connection that just failed.
 */

export type PushOutcome = 'ok' | 'timeout' | 'offline' | 'paused' | 'error'

export interface PushLogEntry {
  /** When the attempt ended, epoch ms. */
  t: number
  action: string
  identifier: string
  /** How long the attempt took, wall clock. */
  ms: number
  outcome: PushOutcome
  /** What the reachability probe last said. */
  probe: Reach
  online: boolean
  visibility: string
  /** The error, short. Failures only. */
  error?: string
}

export const PUSH_LOG_KEY = 'tikshop.pushlog'
const SENT_KEY = 'tikshop.pushlog.sent'
export const PUSH_LOG_MAX = 50
/** At most this many entries go to the backend in one report. */
export const CLIENT_LOG_BATCH = 20
/** And no more than one report this often. */
export const CLIENT_LOG_EVERY_MS = 60_000

export function readPushLog(): PushLogEntry[] {
  try {
    const raw = localStorage.getItem(PUSH_LOG_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list) ? (list as PushLogEntry[]) : []
  } catch {
    return []
  }
}

/** Add one attempt, keeping only the newest PUSH_LOG_MAX. Never throws. */
export function recordPush(entry: PushLogEntry): void {
  try {
    const next = [...readPushLog(), { ...entry, ...(entry.error ? { error: entry.error.slice(0, 160) } : {}) }]
    localStorage.setItem(PUSH_LOG_KEY, JSON.stringify(next.slice(-PUSH_LOG_MAX)))
  } catch {
    /* storage full or blocked: the log is a convenience, never a reason to fail */
  }
}

function sentUpTo(): number {
  try {
    return Number(localStorage.getItem(SENT_KEY) ?? 0) || 0
  } catch {
    return 0
  }
}

/** Failures not yet reported, newest CLIENT_LOG_BATCH. */
export function unsentFailures(log: readonly PushLogEntry[] = readPushLog()): PushLogEntry[] {
  const since = sentUpTo()
  return log.filter((e) => e.outcome !== 'ok' && e.t > since).slice(-CLIENT_LOG_BATCH)
}

let lastReport = -Infinity
let reporting = false

/**
 * Send unreported failures to the backend Log. Called after a request has
 * succeeded. Fire and forget: never throws, never waits on the caller.
 */
export async function reportFailures(
  send: (entries: PushLogEntry[]) => Promise<unknown>,
  now: number = Date.now(),
): Promise<boolean> {
  if (reporting || now - lastReport < CLIENT_LOG_EVERY_MS) return false
  const batch = unsentFailures()
  if (!batch.length) return false
  reporting = true
  lastReport = now
  try {
    // Short error text only: the report has to fit a GET if the POST is
    // downgraded at Google's redirect (6000-character query limit).
    const slim = batch.map((e) => (e.error ? { ...e, error: String(e.error).slice(0, 60) } : e))
    const reply = (await send(slim)) as { logged?: unknown; limited?: unknown } | null | undefined
    // Turned away by the backend's own rate limit (another device on the same
    // account, or this one after a reload): not logged, so not sent. Kept for
    // the next report.
    if (reply && (reply.limited === true || reply.logged === 0)) return false
    try {
      localStorage.setItem(SENT_KEY, String(Math.max(...batch.map((e) => e.t))))
    } catch {
      /* sent again next time: the backend rate-limits */
    }
    return true
  } catch {
    return false
  } finally {
    reporting = false
  }
}

export function resetPushLogForTests(): void {
  lastReport = -Infinity
  reporting = false
  try {
    localStorage.removeItem(PUSH_LOG_KEY)
    localStorage.removeItem(SENT_KEY)
  } catch {
    /* ignore */
  }
}
