/**
 * Is the server there, while a queued write has no reply?
 *
 * 3 Dec, India live, on the iPad: "Uploading 0 of 5 — keep this screen open"
 * for twenty minutes, then all five landed in three. The screen could not say
 * whether the connection was gone, the backend was slow, or iOS had paused
 * the app, so nobody knew whether to change wifi, wait, or wake the iPad.
 *
 * So while a write has had no reply for PROBE_AFTER_MS, the phone asks the
 * backend's public `ping` — no credential, a GET, its own short deadline, no
 * hedge, one at a time — and says which it is:
 *
 *   offline       the ping failed too, or the browser says it is offline
 *   server-slow   the ping answered: the server is there and working on it
 *
 * The probe never aborts or repeats the write. It only describes it.
 *
 * Also kept here: whether the page was hidden during a write (iOS suspends a
 * hidden PWA, and a request it was waiting on comes back late or dead), and
 * the one-off "paused" notice that follows.
 */

/** No reply for this long: start asking whether the server is there. */
export const PROBE_AFTER_MS = 12_000
/** Ask again this often while still waiting. */
export const PROBE_EVERY_MS = 15_000
/** The probe's own deadline. `ping` answers in about two seconds. */
export const PROBE_TIMEOUT_MS = 8_000
/** A write whose wall clock ran this far past its own timer was asleep, not slow. */
export const PAUSE_SLACK_MS = 10_000

export type Reach = 'unknown' | 'ok' | 'offline' | 'server-slow'

export interface CurrentWrite {
  draftId: string
  identifier: string
  listingId: string | null
  startedAt: number
}

export interface UploadStatus {
  /** The queued write in flight, if any. */
  current: CurrentWrite | null
  /** What the last probe said. Kept after the write ends, until the next one says otherwise. */
  reach: Reach
  /** When the last probe answered. */
  probedAt: number | null
  /** Show once: the app was paused while hidden and is sending again. */
  paused: boolean
}

/**
 * What a ping got back: `ok` (the backend's JSON said so), `reached` (some
 * reply came back, but not that JSON — an Apps Script error or busy page: the
 * server is there, just not well), or `none` (nothing came back in time).
 */
export type PingResult = 'ok' | 'reached' | 'none'

export interface ReachDeps {
  /** Ask the backend's `ping`, giving up after `timeoutMs`. */
  ping: (timeoutMs: number) => Promise<PingResult>
  online: () => boolean
  now: () => number
}

const BASE = import.meta.env.VITE_APPS_SCRIPT_URL as string | undefined

/**
 * GET ?action=ping. Not through `call`: no credential, no hedge, no POST,
 * no retry — just "did anything come back".
 */
export async function pingBackend(timeoutMs: number = PROBE_TIMEOUT_MS, base = BASE): Promise<PingResult> {
  if (!base) return 'none'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(`${base}?action=ping`, { method: 'GET', redirect: 'follow', signal: controller.signal })
  } catch {
    clearTimeout(timer)
    return 'none'
  }
  // Something came back, so the server was reached, whatever it says.
  try {
    const body = (await res.json()) as { ok?: unknown }
    return body?.ok === true ? 'ok' : 'reached'
  } catch {
    return 'reached'
  } finally {
    clearTimeout(timer)
  }
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

const defaults: ReachDeps = {
  ping: (ms) => pingBackend(ms),
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  now: () => Date.now(),
}

let deps: ReachDeps = defaults
let state: UploadStatus = { current: null, reach: 'unknown', probedAt: null, paused: false }
let probing: Promise<Reach> | null = null
let probeTimer: ReturnType<typeof setTimeout> | null = null
let watchId = 0
/** Bumped each time the page is hidden, so a write can tell it was. */
let hiddenEpoch = 0
const listeners = new Set<() => void>()
const backListeners = new Set<() => void>()

function set(patch: Partial<UploadStatus>): void {
  state = { ...state, ...patch }
  for (const l of [...listeners]) {
    try {
      l()
    } catch {
      /* a screen failing must not stop the sender */
    }
  }
}

/** For useSyncExternalStore. */
export function uploadStatus(): UploadStatus {
  return state
}
export function onUploadStatus(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Told when the server answers again after being called offline. */
export function onReachBack(listener: () => void): () => void {
  backListeners.add(listener)
  return () => {
    backListeners.delete(listener)
  }
}

/**
 * Ask once. At most one probe in flight: a second caller shares the first's
 * answer. Never throws.
 */
export function probe(): Promise<Reach> {
  if (probing) return probing
  // A hidden page is asleep on iOS: a ping now would die with it and read as
  // "offline". Ask again once it is back.
  if (pageHidden()) return Promise.resolve(state.reach)
  const was = state.reach
  const epoch = hiddenEpoch
  const run = async (): Promise<Reach> => {
    let got: PingResult = 'none'
    if (deps.online()) {
      try {
        got = await deps.ping(PROBE_TIMEOUT_MS)
      } catch {
        got = 'none'
      }
    }
    // No answer, but the page was hidden meanwhile: iOS cut the ping off (or
    // its timer fired late on waking). That says nothing about the network,
    // so it is thrown away rather than shown as "Try other wifi".
    if (got === 'none' && (epoch !== hiddenEpoch || pageHidden())) return state.reach
    const ok = got !== 'none'
    // A write that ended meanwhile: the reply answered the question better.
    const reach: Reach = ok ? (state.current ? 'server-slow' : 'ok') : 'offline'
    set({ reach, probedAt: deps.now() })
    if (ok && was === 'offline') {
      for (const l of [...backListeners]) {
        try {
          l()
        } catch {
          /* ignore */
        }
      }
    }
    return reach
  }
  probing = run().finally(() => {
    probing = null
  })
  return probing
}

function clearProbeTimer(): void {
  if (probeTimer) clearTimeout(probeTimer)
  probeTimer = null
}

export interface WriteWatch {
  /** When the write began (the clock of `uploadStatus().probedAt`). */
  startedAt: number
  /** The page was hidden at some point during the write. */
  wasHidden: () => boolean
  /** Wall-clock ms since the write began. */
  elapsed: () => number
  end: (ok: boolean) => void
}

/**
 * A queued write has started. Probes after PROBE_AFTER_MS without a reply,
 * then every PROBE_EVERY_MS until `end`.
 */
export function beginWrite(info: Omit<CurrentWrite, 'startedAt'>): WriteWatch {
  const id = ++watchId
  const startedAt = deps.now()
  const hiddenAtStart = hiddenEpoch
  const startedHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  clearProbeTimer()
  // The paused notice is shown once: until the next write starts.
  set({ current: { ...info, startedAt }, paused: false })
  const schedule = (ms: number) => {
    probeTimer = setTimeout(() => {
      probeTimer = null
      if (id !== watchId) return
      void probe().then(() => {
        if (id === watchId && state.current) schedule(PROBE_EVERY_MS)
      })
    }, ms)
  }
  schedule(PROBE_AFTER_MS)
  return {
    startedAt,
    wasHidden: () => startedHidden || hiddenEpoch !== hiddenAtStart,
    elapsed: () => deps.now() - startedAt,
    end: (ok) => {
      if (id !== watchId) return
      clearProbeTimer()
      // A reply is the best answer there is.
      set(ok ? { current: null, reach: 'ok', paused: false } : { current: null })
    },
  }
}

/**
 * Was this no-answer failure the app being asleep rather than the server
 * being slow? Only with evidence of a suspension:
 *
 *   a TIMEOUT whose send waited well past its own timer (`waitedMs`, the last
 *   send only) — JS does not run timers while iOS has the app suspended;
 *   a connection that died (no code) while the page was hidden.
 *
 * A timeout that fired on time is a timeout, hidden or not: a backgrounded
 * desktop tab keeps running, and a SKU the server keeps hanging on must
 * still use up its attempts.
 */
export function wasPaused(
  watch: WriteWatch,
  failure: { code?: unknown; waitedMs?: number },
  timerMs: number,
): boolean {
  if (failure.code === 'TIMEOUT') return failure.waitedMs !== undefined && failure.waitedMs > timerMs + PAUSE_SLACK_MS
  if (failure.code === undefined) return watch.wasHidden()
  return false
}

/** The last probe said offline, and it asked during this write. */
export function offlineDuring(watch: WriteWatch): boolean {
  return state.reach === 'offline' && state.probedAt !== null && state.probedAt >= watch.startedAt
}

/** Show "the iPad paused the app" once. */
export function notePaused(): void {
  set({ paused: true })
}
export function dismissPaused(): void {
  if (state.paused) set({ paused: false })
}

/** Call from the heartbeat: while offline with work waiting, ask again every PROBE_EVERY_MS. */
export function probeIfOffline(): void {
  if (state.reach !== 'offline' || state.current || probing) return
  if (state.probedAt !== null && deps.now() - state.probedAt < PROBE_EVERY_MS) return
  void probe()
}

/** The browser says the connection is back: call it unknown until a reply says more. */
export function noteOnline(): void {
  if (state.reach === 'offline') set({ reach: 'unknown' })
}

/** Count the page being hidden. Installed once by the runner. */
export function watchVisibility(): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
  const onVis = () => {
    if (document.visibilityState === 'hidden') hiddenEpoch++
  }
  const onHide = () => {
    hiddenEpoch++
  }
  document.addEventListener('visibilitychange', onVis)
  window.addEventListener('pagehide', onHide)
  return () => {
    document.removeEventListener('visibilitychange', onVis)
    window.removeEventListener('pagehide', onHide)
  }
}

/** Tests: swap the clock, the ping and the online flag; reset everything. */
export function resetReachForTests(over: Partial<ReachDeps> = {}): void {
  clearProbeTimer()
  deps = { ...defaults, ...over }
  state = { current: null, reach: 'unknown', probedAt: null, paused: false }
  probing = null
  watchId++
  hiddenEpoch = 0
  listeners.clear()
  backListeners.clear()
}

/** Tests: set the state directly. */
export function setUploadStatusForTests(patch: Partial<UploadStatus>): void {
  set(patch)
}
