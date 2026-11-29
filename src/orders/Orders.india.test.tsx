// @vitest-environment happy-dom
/**
 * Orders for an India evening stream, in Classic (the default style).
 *
 * 29 Nov audit: Classic showed bare Singapore times, "Last night" ended at
 * Singapore midnight (21:29 IST), the rolling six-hour window was Studio's
 * only, and "Today" opened during a stream stopped reading at 21:30 IST when
 * the Singapore day ended. On a fake clock, with the network stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { OrderSummary } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({
  orderSummary: vi.fn(),
  listingOrders: vi.fn(),
  syncOrders: vi.fn(),
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      orderSummary: ctl.orderSummary,
      listingOrders: ctl.listingOrders,
      syncOrders: ctl.syncOrders,
    },
  }
})

import Orders from './Orders'
import { setSkin } from '../lib/skin'

function summary(): OrderSummary {
  return {
    from: '', to: '', total_orders: 3, total_units: 3, total_revenue: 30,
    listings: [
      { listing_id: 'L1', product_name: 'First', units: 3, order_count: 3, unsold_units: 0, revenue: 30, latest_order_sgt: '' },
    ],
  }
}

let root: Root | null = null
let el: HTMLElement
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env
const realTz = env.TZ

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
async function mount() {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<Orders shop={{ shop_id: 'HZ', brand: 'HOUZE' } as never} />))
  await advance(0)
}
function button(match: (text: string) => boolean): HTMLButtonElement {
  const b = [...document.querySelectorAll('button')].find((x) => match(x.textContent?.trim() ?? ''))
  if (!b) throw new Error('no such button')
  return b
}
async function click(b: HTMLElement) {
  await act(async () => b.click())
  await advance(0)
}
const lastWindow = () => ctl.orderSummary.mock.calls.at(-1)![1]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  document.body.innerHTML = ''
  setSkin('classic')
  ctl.orderSummary.mockReset()
  ctl.listingOrders.mockReset()
  ctl.syncOrders.mockReset()
  ctl.orderSummary.mockImplementation(async () => summary())
  ctl.syncOrders.mockImplementation(async () => ({ orders: 0, items: 0, from: '', to: '' }))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.useRealTimers()
  env.TZ = realTz
})

describe('Orders, Classic, for a stream from India', () => {
  it('says the times are Singapore time, and how far the phone is behind', async () => {
    env.TZ = 'Asia/Kolkata'
    vi.setSystemTime(new Date('2026-12-03T15:00:00.000Z')) // 20:30 IST, 23:00 SGT
    await mount()
    expect(el.textContent).toContain('Times are Singapore time (your phone is 2h 30m behind (India))')
    expect(el.textContent).toMatch(/→ \d+ \w+ 23:59 SGT/)
    expect(el.textContent).toMatch(/read \d\d:\d\d.* SGT/)
    await click(button((t) => t.includes('→')))
    expect(el.textContent).toContain('Singapore time (SGT)')
  })

  it('has the rolling six hours, and "Last night" runs to 06:00 this morning', async () => {
    vi.setSystemTime(new Date('2026-12-04T03:00:00.000Z')) // 11:00 SGT on 4 Dec
    await mount()
    await click(button((t) => t.includes('→')))
    await click(button((t) => t === 'Last night 6pm–6am'))
    await advance(500)
    expect(lastWindow()).toEqual({ from_date: '2026-12-03', from_time: '18:00', to_date: '2026-12-04', to_time: '06:00' })
    await click(button((t) => t === 'Last 6 hours (to now)'))
    await advance(500)
    expect(lastWindow()).toEqual({ from_date: '2026-12-04', from_time: '05:00', to_date: '2026-12-04', to_time: '23:59' })
  })

  it('"Today" left open across Singapore midnight carries on reading', async () => {
    vi.setSystemTime(new Date('2026-12-03T15:58:30.000Z')) // 23:58:30 SGT, 21:28 IST
    await mount()
    expect(lastWindow()).toMatchObject({ from_date: '2026-12-03', to_date: '2026-12-03', to_time: '23:59' })
    // Past midnight the window rolls to the end of the new day and is read.
    await advance(2 * 60_000)
    await advance(500)
    expect(lastWindow()).toEqual({ from_date: '2026-12-03', from_time: '00:00', to_date: '2026-12-04', to_time: '23:59' })
    const reads = ctl.orderSummary.mock.calls.length
    // And it keeps polling, rather than freezing at 21:30 IST.
    await advance(60_000)
    expect(ctl.orderSummary.mock.calls.length).toBeGreaterThan(reads)
  })

  it('a window that has already ended does not roll', async () => {
    vi.setSystemTime(new Date('2026-12-03T15:58:30.000Z'))
    await mount()
    await click(button((t) => t.includes('→')))
    await click(button((t) => t === 'Yesterday'))
    await advance(500)
    const before = ctl.orderSummary.mock.calls.length
    await advance(3 * 60_000)
    expect(ctl.orderSummary.mock.calls.length).toBe(before)
    expect(lastWindow()).toMatchObject({ from_date: '2026-12-02', to_date: '2026-12-02' })
  })
})
