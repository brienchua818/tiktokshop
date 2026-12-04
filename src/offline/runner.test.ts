// @vitest-environment happy-dom
/**
 * The sender's own guarantees, against a queue held in memory.
 *
 * The stream tests (runner.stream.test.tsx) drive the real screen; these pin
 * the rules the sender has to keep whatever drives it.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  drainQueue, isDraining, kickQueue, onQueueChange, screenKeeper, startQueueRunner, stillMoving, type RunnerDeps,
} from './runner'
import { afterAttempt, backingOff, MAX_AUTO_ATTEMPTS, PARKED, type QueuedDraft } from './queue'
import { probe, resetReachForTests, setUploadStatusForTests } from './reach'

function draft(i: number, over: Partial<QueuedDraft> = {}): QueuedDraft {
  return {
    draft_id: `d${i}`, listing_id: 'L1', stream_id: 'L1', continues_from: null, shop_id: 'HZ',
    identifier: `A${i}`, title: 't', variant_name: null, price: '1', stock: 1, weight_kg: '1',
    dimensions: null, include_dims_in_title: false, image_preview: null, tiktok_image_uri: null,
    tiktok_attribute_image_uri: null, status: 'queued', error: null, idempotency_key: `k${i}`,
    created_at: `2026-10-17T03:00:${String(i).padStart(2, '0')}Z`, attempts: 0, retryAfter: 0, settled: false,
    ...over,
  }
}

/** A queue in memory, pushed by a fake that records concurrency. */
function world(rows: QueuedDraft[], pushMs = 5) {
  const store = new Map(rows.map((d) => [d.draft_id, d]))
  const state = { inflight: 0, peak: 0, pushed: [] as string[], online: true, now: Date.now(), fail: new Set<string>(), throwOn: new Set<string>(), skips: 0 }
  const deps: RunnerDeps = {
    skip: async (now) => {
      state.skips++
      const due = backingOff([...store.values()], now)
      for (const d of due) store.set(d.draft_id, { ...d, retryAfter: 0 })
      return due.length
    },
    drafts: async () => [...store.values()].map((d) => ({ ...d })),
    revive: async () => 0,
    online: () => state.online,
    now: () => state.now,
    push: async (d) => {
      if (state.throwOn.has(d.identifier)) { state.throwOn.delete(d.identifier); throw new Error('IndexedDB write failed') }
      store.set(d.draft_id, { ...store.get(d.draft_id)!, status: 'uploading', uploading_at: state.now })
      state.inflight++
      state.peak = Math.max(state.peak, state.inflight)
      await new Promise((r) => setTimeout(r, pushMs))
      state.inflight--
      const cur = store.get(d.draft_id)!
      if (state.fail.has(d.identifier)) {
        state.fail.delete(d.identifier)
        store.set(d.draft_id, afterAttempt(cur, { ok: false, error: 'Load failed', retryable: true }, state.now))
        return
      }
      state.pushed.push(d.identifier)
      store.set(d.draft_id, afterAttempt(cur, { ok: true, tiktokProductId: 'L1', listingId: 'L1' }, state.now))
    },
  }
  return { store, state, deps }
}

const idle = async () => { for (let i = 0; i < 400 && isDraining(); i++) await new Promise((r) => setTimeout(r, 5)) }
afterEach(async () => { await idle(); vi.useRealTimers() })

describe('the sender', () => {
  it('pushes every due SKU, oldest first, one at a time per listing', async () => {
    const w = world(Array.from({ length: 12 }, (_, i) => draft(i + 1)))
    await drainQueue(w.deps)
    expect(w.state.pushed).toEqual(Array.from({ length: 12 }, (_, i) => `A${i + 1}`))
    expect(w.state.peak).toBe(1)
  })

  it('a kick during a pass never starts a second push; the pass picks up what was added', async () => {
    const w = world([draft(1), draft(2)], 20)
    const pass = drainQueue(w.deps)
    await new Promise((r) => setTimeout(r, 5))
    w.store.set('d3', draft(3))                       // saved mid-push
    for (let i = 0; i < 5; i++) await drainQueue(w.deps)  // kicks while busy
    await pass
    await idle()
    expect(w.state.pushed).toEqual(['A1', 'A2', 'A3'])
    expect(w.state.peak).toBe(1)
  })

  it('is never left marked busy, even when a push throws', async () => {
    const w = world([draft(1), draft(2)])
    w.state.throwOn.add('A1')
    await expect(drainQueue(w.deps)).rejects.toThrow('IndexedDB write failed')
    expect(isDraining()).toBe(false)
    await drainQueue(w.deps)                          // the next pass still runs
    expect(w.state.pushed).toEqual(['A1', 'A2'])
  })

  it('two listings are pushed side by side in turn, never two on one listing', async () => {
    const rows = [1, 2, 3].map((i) => draft(i)).concat([4, 5].map((i) => draft(i, { listing_id: 'L2', stream_id: 'L2' })))
    const w = world(rows)
    await drainQueue(w.deps)
    expect(w.state.pushed.sort()).toEqual(['A1', 'A2', 'A3', 'A4', 'A5'])
    expect(w.state.peak).toBe(1)
  })

  it('a SKU for a listing that is not on screen is pushed too, continuation drafts included', async () => {
    const w = world([draft(1, { listing_id: null, stream_id: 'cont-1', continues_from: 'L1' })])
    await drainQueue(w.deps)
    expect(w.state.pushed).toEqual(['A1'])
  })

  it('does nothing while offline, and nothing parked or out of attempts is touched', async () => {
    const w = world([draft(1), draft(2, { status: 'failed', retryAfter: Number.MAX_SAFE_INTEGER, attempts: 1 }), draft(3, { status: 'failed', attempts: 5 })])
    w.state.online = false
    await drainQueue(w.deps)
    expect(w.state.pushed).toEqual([])
    w.state.online = true
    await drainQueue(w.deps)
    expect(w.state.pushed).toEqual(['A1'])
  })

  it('tells the screens when it has pushed, and stays quiet when it has not', async () => {
    const w = world([draft(1)])
    const heard = vi.fn()
    const stop = onQueueChange(heard)
    await drainQueue(w.deps)
    const after = heard.mock.calls.length
    expect(after).toBeGreaterThan(0)
    await drainQueue(w.deps)                          // nothing due
    expect(heard.mock.calls.length).toBe(after)       // no refresh storm
    stop()
  })
})

describe('the heartbeat', () => {
  it('sends a retry when its wait runs out, with nobody touching the phone', async () => {
    const w = world([draft(1)], 1)
    w.state.fail.add('A1')
    const stop = startQueueRunner(w.deps)
    await new Promise((r) => setTimeout(r, 50))
    expect(w.state.pushed).toEqual([])               // first attempt failed, retry due in 5 s
    w.state.now += 5_500                               // the wait runs out
    await new Promise((r) => setTimeout(r, 2_300))    // within one heartbeat
    stop()
    expect(w.state.pushed).toEqual(['A1'])
  }, 10_000)

  it('starts again when the connection comes back', async () => {
    const w = world([draft(1)], 1)
    w.state.online = false
    const stop = startQueueRunner(w.deps)
    await new Promise((r) => setTimeout(r, 20))
    expect(w.state.pushed).toEqual([])
    w.state.online = true
    window.dispatchEvent(new Event('online'))
    await new Promise((r) => setTimeout(r, 50))
    stop()
    expect(w.state.pushed).toEqual(['A1'])
  })

  it('kickQueue never throws, whatever the pass does', async () => {
    const w = world([draft(1)])
    w.state.throwOn.add('A1')
    expect(() => kickQueue(w.deps)).not.toThrow()
    await idle()
    expect(isDraining()).toBe(false)
  })
})

describe('a push that never finishes', () => {
  it('holds the sender no longer than the watchdog; other listings carry on', async () => {
    const w = world([draft(1), draft(2, { listing_id: 'L2', stream_id: 'L2' })], 1)
    const realPush = w.deps.push
    w.deps.push = (d) => (d.identifier === 'A1' ? new Promise<void>(() => {}) : realPush(d))
    w.deps.watchdogMs = 50
    await drainQueue(w.deps)
    expect(isDraining()).toBe(false)
    expect(w.state.pushed).toEqual(['A2'])
  })
})

describe('a read of the queue that never answers', () => {
  it('fails the pass instead of holding the sender; the next pass reads again and pushes', async () => {
    const w = world([draft(1), draft(2)], 1)
    const realDrafts = w.deps.drafts
    let first = true
    w.deps.drafts = () => (first ? ((first = false), new Promise<QueuedDraft[]>(() => {})) : realDrafts())
    w.deps.readDeadlineMs = 50
    await expect(drainQueue(w.deps)).rejects.toThrow(/Reading the queue/)
    expect(isDraining()).toBe(false)
    await drainQueue(w.deps)
    expect(w.state.pushed).toEqual(['A1', 'A2'])
  })

  it('a check for stalled uploads that never answers is skipped, and the pass carries on', async () => {
    const w = world([draft(1)], 1)
    w.deps.revive = () => new Promise<number>(() => {})
    w.deps.readDeadlineMs = 50
    await drainQueue(w.deps)
    expect(isDraining()).toBe(false)
    expect(w.state.pushed).toEqual(['A1'])
  })
})

describe('signing out', () => {
  it('ends the pass after the push in flight; the rest wait for the next person, untouched', async () => {
    const w = world([draft(1), draft(2), draft(3)], 20)
    const stop = startQueueRunner(w.deps)
    await new Promise((r) => setTimeout(r, 5))       // A1 in flight
    stop()                                            // what signing out does
    await idle()
    expect(w.state.pushed).toEqual(['A1'])
    expect([...w.store.values()].map((d) => `${d.identifier}:${d.status}:${d.attempts}`)).toEqual(['A1:pushed:1', 'A2:queued:0', 'A3:queued:0'])
    const again = startQueueRunner(w.deps)           // the next person signs in
    await new Promise((r) => setTimeout(r, 100))
    again()
    await idle()
    expect(w.state.pushed).toEqual(['A1', 'A2', 'A3'])
  })
})

describe('with Web Locks', () => {
  it('a kick while this tab is sending is remembered, not dropped', async () => {
    let held = false
    const locks = {
      request: async (_n: string, _o: unknown, cb: (l: unknown) => unknown) => {
        if (held) return cb(null)
        held = true
        try { return await cb({}) } finally { held = false }
      },
    }
    const nav = navigator as unknown as { locks?: unknown }
    const had = Object.getOwnPropertyDescriptor(nav, 'locks')
    Object.defineProperty(nav, 'locks', { value: locks, configurable: true })
    try {
      const w = world([draft(1)], 5)
      const realDrafts = w.deps.drafts
      let reads = 0
      w.deps.drafts = async () => {
        const rows = await realDrafts()
        // A2 is saved just after the read that finds the queue empty — the
        // last moment before the pass would end. Its kick gets no lock.
        if (++reads === 2) {
          w.store.set('d2', draft(2))
          kickQueue(w.deps)
        }
        return rows
      }
      kickQueue(w.deps)
      await new Promise((r) => setTimeout(r, 50))
      await idle()
      expect(w.state.pushed).toEqual(['A1', 'A2'])
    } finally {
      if (had) Object.defineProperty(nav, 'locks', had)
      else delete nav.locks
    }
  })
})

/** A Wake Lock API that records what it was asked, and can refuse. */
function fakeLocker(opts: { refuse?: boolean } = {}) {
  const state = { requests: 0, active: 0, sentinels: [] as Array<{ released: boolean; release: () => Promise<void>; fire: () => void }> }
  const locker = {
    request: vi.fn(async (_type: 'screen') => {
      state.requests++
      if (opts.refuse) throw new DOMException('Battery low', 'NotAllowedError')
      let onRelease: (() => void) | null = null
      const s = {
        released: false,
        release: async () => {
          if (s.released) return
          s.released = true
          state.active--
          onRelease?.()
        },
        addEventListener: (_t: 'release', l: () => void) => { onRelease = l },
        // What the browser does by itself when the app is hidden.
        fire: () => { void s.release() },
      }
      state.active++
      state.sentinels.push(s)
      return s
    }),
  }
  return { locker, state }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('keeping the screen on while a burst uploads (India, 2-8 Dec)', () => {
  it('counts as moving what is queued, uploading or waiting out a retry, not what waits for a person', () => {
    expect(stillMoving([
      draft(1), draft(2, { status: 'uploading' }), draft(3, { status: 'failed', attempts: 1, retryAfter: 1 }),
      draft(4, { status: 'pushed', settled: true }),
      draft(5, { status: 'failed', attempts: MAX_AUTO_ATTEMPTS }),
      draft(6, { status: 'failed', attempts: 1, retryAfter: PARKED }),
    ])).toBe(3)
  })

  it('holds one lock while there is work and lets go when the queue empties', async () => {
    const { locker, state } = fakeLocker()
    const k = screenKeeper(() => locker)
    k.want(true)
    k.want(true)
    await tick()
    expect([state.requests, state.active, k.held()]).toEqual([1, 1, true])
    k.want(false)
    await tick()
    expect([state.active, k.held()]).toEqual([0, false])
  })

  it('takes it again on return, after the browser dropped it on hiding', async () => {
    const { locker, state } = fakeLocker()
    const k = screenKeeper(() => locker)
    k.want(true)
    await tick()
    state.sentinels[0]!.fire()
    expect(k.held()).toBe(false)
    k.resume()
    await tick()
    expect([state.requests, state.active, k.held()]).toEqual([2, 1, true])
  })

  it('lets go of a lock granted after the queue had already emptied', async () => {
    const { locker, state } = fakeLocker()
    const k = screenKeeper(() => locker)
    k.want(true)
    k.want(false)                                     // before the browser answered
    await tick()
    expect([state.active, k.held()]).toEqual([0, false])
  })

  it('without the API, or refused, does nothing and throws nothing', async () => {
    const none = screenKeeper(() => undefined)
    expect(() => { none.want(true); none.resume(); none.stop() }).not.toThrow()
    const { locker, state } = fakeLocker({ refuse: true })
    const k = screenKeeper(() => locker)
    k.want(true)
    await tick()
    expect([state.requests, k.held()]).toEqual([1, false])
    const broken = screenKeeper(() => { throw new Error('policy') })
    expect(() => broken.want(true)).not.toThrow()
  })

  it('the runner holds it through a burst, whoever kicked the pass, and lets go after the last push', async () => {
    const { locker, state } = fakeLocker()
    const w = world(Array.from({ length: 6 }, (_, i) => draft(i + 1)), 5)
    const held: boolean[] = []
    const keeper = screenKeeper(() => locker)
    const stop = startQueueRunner({ ...w.deps, push: async (d) => { held.push(keeper.held()); await w.deps.push(d) } }, keeper)
    await idle()
    // A pass started by a screen, with its own deps, still reports to it.
    w.store.set('d7', draft(7))
    await drainQueue({ ...w.deps, push: async (d) => { held.push(keeper.held()); await w.deps.push(d) } })
    await tick()
    expect(w.state.pushed).toHaveLength(7)
    // Granted while the first push set out, held for the rest of the burst.
    expect(held.slice(1, 6).every(Boolean)).toBe(true)
    // Let go between the bursts, asked for again by the screen-kicked pass.
    expect(state.requests).toBe(2)
    expect([state.active, keeper.held()]).toEqual([0, false])
    stop()
  })

  it('lets go while the phone is offline, and takes it again when the signal is back', async () => {
    const { locker } = fakeLocker()
    const w = world([draft(1, { status: 'failed', attempts: 1, retryAfter: Date.now() + 60_000 })])
    const keeper = screenKeeper(() => locker)
    const stop = startQueueRunner(w.deps, keeper)
    await idle()
    await tick()
    expect(keeper.held()).toBe(true)
    w.state.online = false
    await drainQueue(w.deps)
    await tick()
    expect(keeper.held()).toBe(false)                  // nothing can move offline
    w.state.online = true
    await drainQueue(w.deps)
    await tick()
    expect(keeper.held()).toBe(true)
    stop()
  })

  it('lets go when the runner stops (sign-out)', async () => {
    const { locker, state } = fakeLocker()
    const w = world([draft(1, { status: 'failed', attempts: 1, retryAfter: Date.now() + 60_000 })])
    const keeper = screenKeeper(() => locker)
    const stop = startQueueRunner(w.deps, keeper)
    await idle()
    await tick()
    expect(keeper.held()).toBe(true)                   // a retry is still to come
    stop()
    await tick()
    expect([state.active, keeper.held()]).toEqual([0, false])
  })
})

describe('reopening after the app was killed mid-push (29 Nov audit)', () => {
  it('the pass that holds the sender lock frees uploads stamped before this page loaded', async () => {
    const w = world([draft(1)])
    const seen: (number | undefined)[] = []
    w.deps.pageStart = () => 12_345
    w.deps.revive = async (_now, pageStart) => {
      seen.push(pageStart)
      return 0
    }
    await drainQueue(w.deps, true)
    await drainQueue(w.deps)
    // Without the lock another tab may be mid-push: the 150 s rule stands.
    expect(seen).toEqual([12_345, undefined])
  })

  it('kickQueue passes it only when the Web Lock was granted', async () => {
    const w = world([])
    const seen: (number | undefined)[] = []
    w.deps.pageStart = () => 7
    w.deps.revive = async (_now, pageStart) => {
      seen.push(pageStart)
      return 0
    }
    const locks = { request: vi.fn((_n: string, _o: unknown, fn: (lock: unknown) => unknown) => Promise.resolve(fn({}))) }
    vi.stubGlobal('navigator', { ...navigator, locks })
    try {
      kickQueue(w.deps)
      await idle()
      await new Promise((r) => setTimeout(r, 0))
    } finally {
      vi.unstubAllGlobals()
    }
    expect(seen).toEqual([7])
  })
})

describe('waking up (3 Dec, India)', () => {
  const backing = () => draft(1, { status: 'failed', attempts: 2, retryAfter: Date.now() + 30_000, error: 'no reply' })
  const setVisibility = (v: 'visible' | 'hidden') =>
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
  const settle = () => new Promise((r) => setTimeout(r, 60))

  afterEach(() => {
    resetReachForTests()
    setVisibility('visible')
  })

  it('the connection coming back sends what was waiting out a retry, now', async () => {
    resetReachForTests()
    const w = world([backing()], 1)
    const stop = startQueueRunner(w.deps)
    await settle()
    expect(w.state.pushed).toEqual([])                 // still inside its wait
    window.dispatchEvent(new Event('online'))
    await settle()
    stop()
    expect(w.state.pushed).toEqual(['A1'])
  })

  it('back on screen after iOS paused the app: sends at once, without waiting out the delay', async () => {
    resetReachForTests()
    const w = world([backing()], 1)
    const stop = startQueueRunner(w.deps)
    await settle()
    setUploadStatusForTests({ paused: true })
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    stop()
    expect(w.state.pushed).toEqual(['A1'])
  })

  it('back on screen with nothing wrong: looks again, but a retry still waits its turn', async () => {
    resetReachForTests()
    const w = world([backing(), draft(2, { listing_id: 'L2', stream_id: 'L2' })], 1)
    const stop = startQueueRunner(w.deps)
    await settle()
    expect(w.state.pushed).toEqual(['A2'])
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    stop()
    expect(w.state.skips).toBe(0)
    expect(w.state.pushed).toEqual(['A2'])
  })

  it('a page restored by iOS (pageshow) re-takes the screen lock and pushes', async () => {
    resetReachForTests()
    let resumed = 0
    const keeper = { want: () => {}, resume: () => { resumed++ }, stop: () => {}, held: () => false }
    const w = world([], 1)
    const stop = startQueueRunner(w.deps, keeper)
    await settle()
    w.store.set('d1', draft(1))
    window.dispatchEvent(new Event('pageshow'))
    await settle()
    stop()
    expect(resumed).toBe(1)
    expect(w.state.pushed).toEqual(['A1'])
  })

  it('the server answering again after "offline" sends what was waiting', async () => {
    let up = false
    resetReachForTests({ ping: async () => (up ? 'ok' : 'none') })
    const w = world([backing()], 1)
    const stop = startQueueRunner(w.deps)
    await settle()
    await probe()                                      // nobody there
    await settle()
    expect(w.state.pushed).toEqual([])
    up = true
    await probe()                                      // back
    await settle()
    stop()
    expect(w.state.pushed).toEqual(['A1'])
  })
})
