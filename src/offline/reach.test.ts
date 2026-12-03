// @vitest-environment happy-dom
/**
 * The reachability probe (3 Dec, India): while a queued write has no reply,
 * is the server there at all? It describes the write; it never touches it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  beginWrite, noteOnline, notePaused, offlineDuring, onReachBack, pingBackend, probe, probeIfOffline, PROBE_AFTER_MS,
  PROBE_EVERY_MS, PROBE_TIMEOUT_MS, resetReachForTests, uploadStatus, wasPaused, watchVisibility, type PingResult,
} from './reach'

let pings = 0
let pingOk = true
let online = true
let clock = 0
const ping = vi.fn(async (): Promise<PingResult> => {
  pings++
  return pingOk ? 'ok' : 'none'
})

beforeEach(() => {
  vi.useFakeTimers()
  pings = 0
  pingOk = true
  online = true
  clock = 1_000_000
  ping.mockClear()
  resetReachForTests({ ping, online: () => online, now: () => clock })
})
afterEach(() => {
  resetReachForTests()
  vi.useRealTimers()
})

const advance = async (ms: number) => {
  clock += ms
  await vi.advanceTimersByTimeAsync(ms)
}

describe('probe classification', () => {
  it('a reply while the write is still out: the server is there and slow', async () => {
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    await advance(PROBE_AFTER_MS)
    expect(pings).toBe(1)
    expect(uploadStatus().reach).toBe('server-slow')
    w.end(false)
  })

  it('no reply to the ping either: offline', async () => {
    pingOk = false
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    await advance(PROBE_AFTER_MS)
    expect(uploadStatus().reach).toBe('offline')
    w.end(false)
  })

  it('the browser says offline: offline, without sending anything', async () => {
    online = false
    expect(await probe()).toBe('offline')
    expect(pings).toBe(0)
  })

  it('a ping that throws is offline, never an exception', async () => {
    ping.mockImplementationOnce(async () => {
      throw new Error('boom')
    })
    expect(await probe()).toBe('offline')
  })
})

describe('probe timing', () => {
  it('waits 12 s for a reply, then asks every 15 s while still waiting, and stops at the reply', async () => {
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    await advance(PROBE_AFTER_MS - 1)
    expect(pings).toBe(0)
    await advance(1)
    expect(pings).toBe(1)
    await advance(PROBE_EVERY_MS)
    expect(pings).toBe(2)
    await advance(PROBE_EVERY_MS)
    expect(pings).toBe(3)
    w.end(true)
    await advance(PROBE_EVERY_MS * 3)
    expect(pings).toBe(3)
    // The reply settles it.
    expect(uploadStatus()).toMatchObject({ current: null, reach: 'ok' })
  })

  it('a write answered within 12 s is never probed', async () => {
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    await advance(3_000)
    w.end(true)
    await advance(60_000)
    expect(pings).toBe(0)
  })

  it('at most one probe in flight: a second caller shares the first', async () => {
    let release: (ok: boolean) => void = () => {}
    ping.mockImplementationOnce(() => new Promise<PingResult>((r) => { pings++; release = (ok) => r(ok ? 'ok' : 'none') }))
    const a = probe()
    const b = probe()
    expect(a).toBe(b)
    expect(pings).toBe(1)
    release(true)
    expect(await a).toBe('ok')
  })

  it('shows which write is out, and when it started', () => {
    beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    expect(uploadStatus().current).toEqual({ draftId: 'd1', identifier: 'A8', listingId: 'L1', startedAt: clock })
  })
})

describe('coming back', () => {
  it('tells the runner when the server answers again after being offline', async () => {
    const back = vi.fn()
    onReachBack(back)
    pingOk = false
    await probe()
    expect(back).not.toHaveBeenCalled()
    pingOk = true
    await probe()
    expect(back).toHaveBeenCalledTimes(1)
    // Not again for an answer that was never in doubt.
    await probe()
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('while offline, the heartbeat asks again every 15 s, not every beat', async () => {
    pingOk = false
    await probe()
    expect(pings).toBe(1)
    probeIfOffline()
    await advance(0)
    expect(pings).toBe(1)
    clock += PROBE_EVERY_MS
    probeIfOffline()
    await advance(0)
    expect(pings).toBe(2)
  })

  it('not offline: the heartbeat sends nothing', async () => {
    probeIfOffline()
    await advance(0)
    expect(pings).toBe(0)
  })

  it('the browser saying online clears "offline" until a reply says more', async () => {
    pingOk = false
    await probe()
    noteOnline()
    expect(uploadStatus().reach).toBe('unknown')
  })
})

const setVisibility = (v: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('a paused app', () => {
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  })

  it('a timeout whose send waited far past its timer was asleep; one on time was not', () => {
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    expect(wasPaused(w, { code: 'TIMEOUT', waitedMs: 125_000 }, 120_000)).toBe(false)
    expect(wasPaused(w, { code: 'TIMEOUT', waitedMs: 135_000 }, 120_000)).toBe(true)
  })

  it('only the timed-out send is measured: two sends of a slow server are not a pause', () => {
    // call() can send twice (a credential-less reply, then again). The second
    // timing out on time is a timeout, whatever the first took.
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    clock += 200_000
    expect(wasPaused(w, { code: 'TIMEOUT', waitedMs: 120_050 }, 120_000)).toBe(false)
  })

  it('a timeout that fired on time while the page was hidden is a timeout (desktop tabs keep running)', () => {
    const stop = watchVisibility()
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    setVisibility('hidden')
    setVisibility('visible')
    expect(w.wasHidden()).toBe(true)
    expect(wasPaused(w, { code: 'TIMEOUT', waitedMs: 120_010 }, 120_000)).toBe(false)
    stop()
  })

  it('a connection that died while the page was hidden was paused', () => {
    const stop = watchVisibility()
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    expect(wasPaused(w, {}, 120_000)).toBe(false)
    setVisibility('hidden')
    setVisibility('visible')
    expect(wasPaused(w, {}, 120_000)).toBe(true)
    // A coded refusal is an answer, never a pause.
    expect(wasPaused(w, { code: 'LISTING_BUSY' }, 120_000)).toBe(false)
    stop()
  })

  it('the paused notice is shown once: the next write clears it', () => {
    notePaused()
    expect(uploadStatus().paused).toBe(true)
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    expect(uploadStatus().paused).toBe(false)
    w.end(false)
    expect(uploadStatus().paused).toBe(false)
  })
})

describe('a probe the iPad cut off', () => {
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  })

  it('a ping that fails because the page was hidden meanwhile is not "offline"', async () => {
    const stop = watchVisibility()
    let fail: () => void = () => {}
    ping.mockImplementationOnce(() => new Promise<PingResult>((r) => { pings++; fail = () => r('none') }))
    const answer = probe()
    setVisibility('hidden')
    setVisibility('visible')
    fail()
    expect(await answer).toBe('unknown')
    expect(uploadStatus().reach).toBe('unknown')
    stop()
  })

  it('no probe is sent while the page is hidden', async () => {
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await advance(PROBE_AFTER_MS + PROBE_EVERY_MS)
    expect(pings).toBe(0)
    expect(uploadStatus().reach).toBe('unknown')
    w.end(false)
  })

  it('"offline" from a probe before this write does not count as this write\'s', async () => {
    pingOk = false
    await probe()
    clock += 1
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    expect(offlineDuring(w)).toBe(false)
    await advance(PROBE_AFTER_MS)
    expect(offlineDuring(w)).toBe(true)
    w.end(false)
  })
})

describe('pingBackend', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is a credential-free GET of ?action=ping', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, build: 'x', time: 't' })))
    vi.stubGlobal('fetch', fetchMock)
    expect(await pingBackend(PROBE_TIMEOUT_MS, 'https://script.example/exec')).toBe('ok')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://script.example/exec?action=ping')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
  })

  it('gives up after its own short deadline', async () => {
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
    })))
    const answer = pingBackend(PROBE_TIMEOUT_MS, 'https://script.example/exec')
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS)
    expect(await answer).toBe('none')
  })

  it('a page instead of data still means the server was reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>')))
    expect(await pingBackend(PROBE_TIMEOUT_MS, 'https://script.example/exec')).toBe('reached')
  })

  it('a fetch that rejects reached nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed') }))
    expect(await pingBackend(PROBE_TIMEOUT_MS, 'https://script.example/exec')).toBe('none')
  })

  it('"reached" while a write is out reads as server-slow, not offline', async () => {
    ping.mockImplementationOnce(async () => { pings++; return 'reached' })
    const w = beginWrite({ draftId: 'd1', identifier: 'A8', listingId: 'L1' })
    await advance(PROBE_AFTER_MS)
    expect(uploadStatus().reach).toBe('server-slow')
    w.end(false)
  })
})
