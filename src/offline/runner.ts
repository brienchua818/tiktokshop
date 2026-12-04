import {
  allDrafts, forgetConnection, isStuck, nextBatch, reviveOrphanedUploads, skipBackoff, type QueuedDraft,
} from './queue'
import { PREP_DEADLINE_MS, pushOne, withDeadline } from './push'
import { noteOnline, onReachBack, probeIfOffline, uploadStatus, watchVisibility } from './reach'

/**
 * The queue's one sender: a single loop for the whole app, not a screen effect.
 *
 * Brien, 17 Oct: "it keeps showing it as queued, and shows 'X waiting' on the
 * top right, but nothing happens ... usually after we list 8-10 variations."
 * The Log tab showed why it looked like a phone fault: the stuck variations
 * never reached the backend at all — BRI21–28 on 13 Oct arrived nineteen hours
 * later, the next time somebody opened that listing.
 *
 * The sender lived in a React effect on the listing screen, guarded by a
 * `working` flag. Saving the next SKU while a push was in flight — which is
 * what a live stream IS — changed the screen's draft list, React tore the
 * effect down mid-push, and the step that cleared `working` was skipped. Every
 * later run saw `working` still true and returned. Only leaving the listing
 * and coming back reset it. Two more holes sat beside it: nothing woke the
 * queue when a retry's wait ran out, and drafts for any listing not on screen
 * — continuation drafts included — were never pushed by anything.
 *
 * So the sender owns nothing a re-render can take away:
 *
 *   ONE LOOP. A module-level flag, cleared in `finally`, so it is cleared
 *   however a pass ends. A kick that arrives mid-pass is remembered and the
 *   pass goes round again, rather than being dropped.
 *
 *   FRESH READS. Each round reads the queue from IndexedDB, not from a screen's
 *   props, so a SKU saved a moment ago is seen and nothing pushed twice.
 *
 *   ONE PUSH PER STREAM, STILL. `nextBatch` decides, exactly as before: adding
 *   a variation is a read-modify-write of the whole product, and two at once
 *   deletes one. Pushes run one at a time, and across tabs only one tab sends
 *   (Web Locks, where the browser has them).
 *
 *   A HEARTBEAT. Every two seconds, and on reconnect, focus and return from the
 *   background, it looks again. A retry whose wait has run out is sent on time
 *   without anyone touching the phone, and a push orphaned by iOS suspending
 *   the app is picked up once `reviveOrphanedUploads` says it is safe — never
 *   sooner, because a push that may already have landed must not be re-sent
 *   blind (it carries its idempotency key regardless).
 */

export interface RunnerDeps {
  /** Overrides PUSH_WATCHDOG_MS; for tests. */
  watchdogMs?: number
  /** Overrides READ_DEADLINE_MS; for tests. */
  readDeadlineMs?: number
  drafts: () => Promise<QueuedDraft[]>
  push: (draft: QueuedDraft) => Promise<void>
  /** `pageStart` only while this tab holds the one-sender lock: see `revivable`. */
  revive: (now: number, pageStart?: number) => Promise<number>
  online: () => boolean
  now: () => number
  /** When this page loaded, epoch ms. Overridable for tests. */
  pageStart?: () => number
  /**
   * Make every draft waiting out a retry delay due now. Used when the
   * connection comes back, the app returns from being paused, or a person
   * taps Retry now. Defaults to `skipBackoff`.
   */
  skip?: (now: number) => Promise<number>
}

/**
 * When this module loaded: the fallback for a browser with no
 * performance.timeOrigin. Never "now" — every push this page makes is stamped
 * after this, and none of those may be taken for an orphan.
 */
const LOADED_AT = Date.now()

const defaults: RunnerDeps = {
  drafts: allDrafts,
  push: pushOne,
  revive: reviveOrphanedUploads,
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  now: () => Date.now(),
  pageStart: () => (typeof performance !== 'undefined' && performance.timeOrigin ? performance.timeOrigin : LOADED_AT),
  skip: (now) => skipBackoff(now),
}

/** How often the runner looks for due work when nothing has prompted it. */
export const HEARTBEAT_MS = 2_000
/**
 * The longest one push may hold the sender before it moves on.
 *
 * A push is bounded inside — a 120 s network deadline, a 20 s check of what
 * landed, 30 s for each step on the phone — so this should never fire. It
 * exists because "should never" is how the queue stopped last time. Past
 * every legitimate path, the sender stops waiting and carries on with other
 * listings. The row is freed by `reviveOrphanedUploads` once its last stamp
 * is stale and sent again on a later pass, under the same idempotency key so
 * it cannot land twice; if the abandoned push wakes up and fails after that
 * retry has gone through, its failure is not written over the result.
 */
export const PUSH_WATCHDOG_MS = 300_000

/**
 * The longest the sender waits for its own read of the queue.
 *
 * The same WebKit IndexedDB stall the photo read is guarded against can hit
 * these reads, and they run every two seconds, so one is often in flight when
 * the phone switches to TikTok. A read that never answered held the sender —
 * and its Web Lock — until the app was killed. Now it is a failed pass, and
 * the next heartbeat reads again on a fresh connection.
 */
export const READ_DEADLINE_MS = PREP_DEADLINE_MS

/** Rounds per pass before yielding; a backstop against a loop that cannot end. */
const MAX_ROUNDS = 1_000

let running = false
let again = false
/**
 * Bumped when the runner is stopped — which is signing out, since the app
 * shell runs it only for a signed-in person. A pass in flight ends after its
 * current push, as it did when leaving the listing screen ended it.
 *
 * Not "is there a credential": a session that lapses mid-stream must not stop
 * the sender without a word. The push says why it cannot go (push.ts) and the
 * app shell sends the person to sign in.
 */
let generation = 0
const listeners = new Set<() => void>()

/** Be told when the runner has changed the queue (a push finished, an orphan revived). */
export function onQueueChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* a screen's refresh failing must not stop the sender */
    }
  }
}

/**
 * Keeping the screen on while the queue has work.
 *
 * A Bulk Add of sixty photos takes minutes to send, one at a time, and a phone
 * left on the table locks itself after thirty seconds. iOS then suspends the
 * app and the sender stops mid-burst — the drafts are safe, but they sit until
 * somebody wakes the phone, which mid-stream is nobody (India, 2-8 Dec). A
 * screen wake lock is what a video player holds for the same reason.
 *
 * Held while any draft is still moving — queued, uploading, or waiting out a
 * retry — and let go once none is. Not for a draft stopped for a person: that
 * needs a tap, not a lit screen. The browser drops the lock by itself when the
 * app is hidden, so it is asked for again on return. Where there is no Wake
 * Lock API (older Safari, some Android browsers) or it refuses — low battery,
 * a permissions policy — the queue behaves exactly as before.
 */
interface ScreenLock {
  released?: boolean
  release: () => Promise<void>
  addEventListener?: (type: 'release', listener: () => void) => void
}
interface ScreenLocker {
  request: (type: 'screen') => Promise<ScreenLock>
}

export interface ScreenKeeper {
  /** Is there work in the queue? Holds or lets go to match. */
  want: (busy: boolean) => void
  /** The app is visible again: re-take a lock the browser dropped. */
  resume: () => void
  /** Let go for good (sign-out). */
  stop: () => void
  /** For tests and the indicator. */
  held: () => boolean
}

function browserLocker(): ScreenLocker | undefined {
  if (typeof navigator === 'undefined') return undefined
  return (navigator as Navigator & { wakeLock?: ScreenLocker }).wakeLock
}

function pageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

export function screenKeeper(locker: () => ScreenLocker | undefined = browserLocker): ScreenKeeper {
  let wanted = false
  let lock: ScreenLock | null = null
  let asking = false

  const letGo = () => {
    const l = lock
    lock = null
    if (l && !l.released) void l.release().catch(() => {})
  }

  const take = () => {
    if (!wanted || lock || asking || !pageVisible()) return
    let api: ScreenLocker | undefined
    try {
      api = locker()
    } catch {
      return
    }
    if (!api?.request) return
    asking = true
    let pending: Promise<ScreenLock>
    try {
      pending = api.request('screen')
    } catch {
      asking = false
      return
    }
    void pending
      .then((l) => {
        asking = false
        // The queue emptied while the browser was answering.
        if (!wanted) {
          void l.release().catch(() => {})
          return
        }
        lock = l
        l.addEventListener?.('release', () => {
          if (lock === l) lock = null
        })
      })
      .catch(() => {
        asking = false
      })
  }

  return {
    want(busy) {
      wanted = busy
      if (busy) take()
      else letGo()
    },
    resume() {
      if (lock?.released) lock = null
      take()
    },
    stop() {
      wanted = false
      letGo()
    },
    held: () => lock !== null,
  }
}

/** Drafts still on their way: not settled, not stopped for a person. */
export function stillMoving(drafts: readonly QueuedDraft[]): number {
  return drafts.filter((d) => !d.settled && d.status !== 'pushed' && !isStuck(d)).length
}

/**
 * Told what each pass read, whoever started the pass. Module-level, like the
 * pass itself: a pass kicked by a screen runs with the default deps and must
 * still keep the screen on.
 */
let observer: ((all: readonly QueuedDraft[]) => void) | null = null

/** True while a pass is pushing. For tests and the indicator. */
export function isDraining(): boolean {
  return running
}

/**
 * Push everything that is due, one at a time per stream, until nothing is.
 * Returns how many pushes were made. Safe to call at any moment, from
 * anywhere, any number of times: a call during a pass makes the pass go round
 * again instead of starting a second one.
 */
export async function drainQueue(
  deps: RunnerDeps = defaults,
  /**
   * True when this pass holds the 'tikshop-queue-sender' Web Lock, so no
   * other tab can be pushing. Only then may a row stamped before this page
   * loaded be taken back at once, instead of after 150 s (29 Nov audit).
   */
  exclusive = false,
): Promise<number> {
  if (running) {
    again = true
    return 0
  }
  running = true
  let pushed = 0
  let revived = 0
  // Streams whose push outran the watchdog. Left alone for the rest of this
  // pass, so one stuck listing cannot be picked straight back up in a tight
  // loop; the next pass, a heartbeat later, tries it again.
  const abandoned = new Set<string>()
  const readMs = deps.readDeadlineMs ?? READ_DEADLINE_MS
  const started = generation
  const live = () => deps.online() && generation === started
  try {
    do {
      again = false
      if (!live()) {
        // Offline (or signed out): nothing will move until the signal is
        // back, so the screen is let go rather than held lit on the factory
        // floor. The next pass that can read the queue takes it again
        // (review, 29 Nov).
        if (!deps.online()) observer?.([])
        break
      }
      const pageStart = exclusive ? deps.pageStart?.() : undefined
      revived += await withDeadline(deps.revive(deps.now(), pageStart), readMs, 'Checking for stalled uploads').catch(() => {
        // The database connection is kept between reads now (queue.ts): a
        // read that never answered may have stalled on it, so the next one
        // opens a fresh connection, as every read used to.
        forgetConnection()
        return 0
      })
      for (let round = 0; round < MAX_ROUNDS && live(); round++) {
        const all = await withDeadline(deps.drafts(), readMs, 'Reading the queue').catch((e: unknown) => {
          forgetConnection()
          throw e
        })
        observer?.(all)
        const batch = nextBatch(all.filter((d) => !abandoned.has(d.stream_id)), deps.now())
        if (!batch.length) break
        for (const draft of batch) {
          // Signing out mid-pass ends it after the push in flight.
          if (!live()) break
          const settled = await settleWithin(deps.push(draft), deps.watchdogMs ?? PUSH_WATCHDOG_MS)
          if (settled) pushed++
          else abandoned.add(draft.stream_id)
          notify()
        }
      }
    } while (again && live())
  } finally {
    // Cleared however the pass ended — a throw included. This is the line the
    // old loop could skip, and skipping it is what stopped the queue for good.
    running = false
    again = false
    if (pushed || revived) notify()
  }
  return pushed
}

/**
 * Wait for `work`, but no longer than `ms`. True if it finished, false if the
 * wait ran out. A throw from `work` still throws.
 */
function settleWithin(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const give = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  return Promise.race([work.then(() => true), give]).finally(() => clearTimeout(timer))
}

/** Ask for a pass soon. Never throws, never waits. */
export function kickQueue(deps: RunnerDeps = defaults): void {
  const pass = (exclusive = false) => drainQueue(deps, exclusive).catch(() => 0)
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (locks?.request) {
    // One sending tab per phone. `ifAvailable`: if another tab holds it, that
    // tab is already sending and this one has nothing to add.
    void locks
      .request('tikshop-queue-sender', { ifAvailable: true }, (lock) => {
        if (lock) return pass(true)
        // Held. If this tab holds it, the pass must go round again for what
        // prompted this kick; if another tab does, there is nothing to add.
        if (running) again = true
        return 0
      })
      .catch(() => 0)
    return
  }
  void pass()
}

/**
 * Send now what is waiting out a retry delay, then push. For the connection
 * coming back, the app waking from a pause, and "Retry now". Safe because
 * every queued write carries its idempotency key. Never throws.
 */
export function wakeQueue(deps: RunnerDeps = defaults): void {
  const skip = deps.skip ?? ((now: number) => skipBackoff(now))
  void skip(deps.now())
    .catch(() => 0)
    .then(() => kickQueue(deps))
}

/** The "Retry now" button: skip the wait and send. */
export function retryNow(): void {
  wakeQueue(defaults)
}

/**
 * Start the heartbeat and the wake-up listeners. Returns a stop function.
 * Started once by the app shell for a signed-in person, so it is never torn
 * down by a screen changing.
 */
export function startQueueRunner(
  deps: RunnerDeps = defaults,
  keeper: ScreenKeeper = screenKeeper(),
): () => void {
  const kick = () => kickQueue(deps)
  const wake = () => wakeQueue(deps)
  let moving = 0
  /**
   * Back on screen (visibilitychange, and pageshow for a page restored from
   * iOS's back-forward cache): re-take the wake lock and push at once. If the
   * last write was cut off by the app being paused, or the server could not
   * be reached, what it left waiting goes now rather than after its delay.
   */
  const onVisible = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      keeper.resume()
      const s = uploadStatus()
      if (s.paused || s.reach === 'offline') wake()
      else kick()
    }
  }
  const onOnline = () => {
    noteOnline()
    wake()
  }
  const beat = () => {
    kick()
    // Offline with work waiting: ask every 15 s whether the server is back,
    // so the queue moves the moment it is (onReachBack below).
    if (moving > 0) probeIfOffline()
  }
  const watch = (all: readonly QueuedDraft[]) => {
    moving = stillMoving(all)
    try {
      keeper.want(moving > 0)
    } catch {
      /* the screen staying on must never stop the sender */
    }
  }
  observer = watch
  kick()
  const timer = setInterval(beat, HEARTBEAT_MS)
  const offBack = onReachBack(wake)
  const offHidden = watchVisibility()
  window.addEventListener('online', onOnline)
  window.addEventListener('focus', kick)
  window.addEventListener('pageshow', onVisible)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    generation++
    clearInterval(timer)
    offBack()
    offHidden()
    window.removeEventListener('online', onOnline)
    window.removeEventListener('focus', kick)
    window.removeEventListener('pageshow', onVisible)
    document.removeEventListener('visibilitychange', onVisible)
    if (observer === watch) observer = null
    keeper.stop()
  }
}
