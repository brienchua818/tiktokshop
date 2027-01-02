// @vitest-environment happy-dom
/**
 * The rates store (owner decision, 19 Dec 2026: the Profit Calculator sheet's
 * Settings tab is the master). Every test drives the real store with a stub
 * fetch that answers from the URL it was actually given.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RATES, RATES, costToSgd, targetPrice, unitCosts } from './calc'
import { STORE_KEY, getRatesState, parseRates, refreshRates, resetRatesForTest, startRates, stopRates, REFRESH_MS } from './rates'

const BASE = 'https://script.google.com/macros/s/AAA/exec'
const answer = (over: Record<string, number> = {}, source = 'sheet') => ({
  rates: { ...DEFAULT_RATES, ...over },
  asOf: '2026-12-19T09:30:00.000Z',
  source,
  warnings: source === 'sheet' ? [] : ['fx: 130 is outside 0.5 to 3'],
})

/** A fetch that answers `rates` only when asked for it by GET with no credential. */
function backend(reply: () => unknown) {
  const seen: string[] = []
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url))
    seen.push(u.searchParams.get('action') ?? '')
    const body =
      u.searchParams.get('action') === 'rates' && (init?.method ?? 'GET') === 'GET' && !u.searchParams.get('session_token')
        ? reply()
        : { _status: 401, error: 'Sign in', code: 'NO_TOKEN' }
    return new Response(JSON.stringify(body), { status: 200 })
  })
  return { impl: impl as unknown as typeof fetch, seen }
}

beforeEach(() => {
  vi.stubEnv('VITE_APPS_SCRIPT_URL', BASE)
  localStorage.clear()
  resetRatesForTest()
})
afterEach(() => {
  resetRatesForTest()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('rates store', () => {
  it('puts the sheet’s rates in force: US$10 at 1.32 is S$13.20, and the 35% price follows', async () => {
    const before = targetPrice(unitCosts({ cost: 100, currency: 'USD', cbm: 0.1, kg: 5, delivery: 'jnt' })!.total, false)
    const { impl, seen } = backend(() => answer({ fx: 1.32 }))
    expect(await refreshRates(impl)).toBe(true)
    expect(seen).toEqual(['rates'])
    expect(RATES.fx).toBe(1.32)
    expect(costToSgd(10, 'USD')).toBeCloseTo(13.2, 10)
    const after = targetPrice(unitCosts({ cost: 100, currency: 'USD', cbm: 0.1, kg: 5, delivery: 'jnt' })!.total, false)
    expect(after).toBeGreaterThan(before!)
    expect(getRatesState()).toMatchObject({ source: 'sheet', asOf: '2026-12-19T09:30:00.000Z' })
  })

  it('keeps the last good answer on this phone, and starts from it next time', async () => {
    const { impl } = backend(() => answer({ cnyPerSgd: 5.1 }))
    await refreshRates(impl)
    expect(JSON.parse(localStorage.getItem(STORE_KEY)!).rates.cnyPerSgd).toBe(5.1)
    resetRatesForTest()
    expect(RATES.cnyPerSgd).toBe(5.15)
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    startRates(offline)
    expect(RATES.cnyPerSgd).toBe(5.1)
    expect(getRatesState().source).toBe('stored')
    await Promise.resolve()
    expect(RATES.cnyPerSgd).toBe(5.1)
  })

  it('a failed or refused fetch never clears the rates in force', async () => {
    await refreshRates(backend(() => answer({ gst: 0.1 })).impl)
    expect(await refreshRates(backend(() => ({ _status: 500, error: 'boom' })).impl)).toBe(false)
    expect(await refreshRates(backend(() => 'not json at all').impl)).toBe(false)
    expect(RATES.gst).toBe(0.1)
  })

  it('without stored rates or a backend, the built-in figures stand', () => {
    vi.stubEnv('VITE_APPS_SCRIPT_URL', '')
    const { impl, seen } = backend(() => answer())
    startRates(impl)
    expect(seen).toEqual([])
    expect(getRatesState().source).toBe('builtin')
    expect({ ...RATES }).toEqual({ ...DEFAULT_RATES })
  })

  it('asks again every ten minutes', async () => {
    vi.useFakeTimers()
    let fx = 1.3
    const { impl, seen } = backend(() => answer({ fx }))
    startRates(impl)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.length).toBe(1)
    fx = 1.33
    await vi.advanceTimersByTimeAsync(REFRESH_MS)
    expect(seen.length).toBe(2)
    expect(RATES.fx).toBe(1.33)
    stopRates()
  })

  it('a stored copy that is junk is ignored; a key that is not a number keeps its default', () => {
    localStorage.setItem(STORE_KEY, '{not json')
    startRates(backend(() => ({ _status: 500 })).impl)
    expect(getRatesState().source).toBe('builtin')
    const p = parseRates({ rates: { fx: 'x', gst: 0.08 }, source: 'cache', asOf: null, warnings: ['gst held over'] })!
    expect(p.rates.fx).toBe(1.3)
    expect(p.rates.gst).toBe(0.08)
    expect(p.source).toBe('cache')
    expect(parseRates({ rates: {} })).toBeNull()
  })
})
