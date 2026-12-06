// @vitest-environment happy-dom
/**
 * The Orders screen in Studio follows the design canvas (Orders.dc.html,
 * 29 Nov), and Classic is left as it was. Every Classic control stays
 * reachable in Studio: range, Sync, Select all, the per-listing ticks, the
 * drill-down and Export.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ListingTotals } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({
  exportOrders: vi.fn(),
  listingOrders: vi.fn(),
  syncOrders: vi.fn(),
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  const L = (over: Partial<ListingTotals>): ListingTotals => ({
    listing_id: 'L1', product_name: '(B) HOUZE | SAFRA Choa Chu Kang', order_count: 40, units: 42, unsold_units: 0,
    revenue: 1866.2, latest_order_sgt: '', ...over,
  })
  return {
    ...real,
    api: {
      ...real.api,
      orderSummary: vi.fn(async () => ({
        from: '', to: '', total_orders: 50, total_units: 59, total_revenue: 2394.55,
        listings: [
          L({ cost_total: { amount: 612.4, currency: 'SGD', costed_units: 42, units: 42 } }),
          L({ listing_id: 'L2', product_name: '(A) HOUZE | SAFRA Choa Chu Kang', units: 17, revenue: 528.35 }),
          L({ listing_id: 'L3', product_name: 'Mixed', units: 10, revenue: 100, cost_total: { amount: 50, currency: 'mixed', costed_units: 7, units: 10 } }),
          L({ listing_id: 'L4', product_name: 'Dollars', units: 5, revenue: 80, cost_total: { amount: 12.5, currency: 'USD', costed_units: 5, units: 5 } }),
          L({ listing_id: 'L5', product_name: 'Zero', units: 3, revenue: 30, cost_total: { amount: 0, currency: 'SGD', costed_units: 0, units: 3 } }),
        ],
      })),
      exportOrders: ctl.exportOrders,
      listingOrders: ctl.listingOrders,
      syncOrders: ctl.syncOrders,
    },
  }
})

import Orders, { costNote } from './Orders'
import { setSkin } from '../lib/skin'

let root: Root | null = null
async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<Orders shop={{ shop_id: 'HZ', brand: 'HOUZE' } as never} />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return el
}
const button = (el: HTMLElement, re: RegExp) =>
  [...el.querySelectorAll('button')].find((b) => re.test(b.textContent ?? ''))

describe('Orders in Studio', () => {
  beforeEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    ctl.exportOrders.mockReset()
    ctl.exportOrders.mockResolvedValue({
      url: 'u', name: 'HOUZE - Purchase order.xlsx', listings: 2, units: 59, revenue: 2394.55, photos_placed: 25, photos_missing: 0,
    })
    ctl.listingOrders.mockResolvedValue({
      listing_id: 'L1', from: '', to: '', order_count: 1, total_units: 1, total_revenue: 10,
      variations: [{ seller_sku: 'A1', variation: 'A1 bowl', units: 1, unsold_units: 0, revenue: 10, price: '10' }],
    })
    setSkin('studio')
  })
  afterEach(() => setSkin('classic'))

  it('eyebrow, title, range, Sync and three tiles', async () => {
    const el = await render()
    expect(el.textContent).toContain('Orders · HOUZE')
    // The default window is the whole of today.
    expect(el.querySelector('h1')!.textContent).toBe('Today')
    expect(button(el, /^Sync$/)).toBeTruthy()
    expect(el.textContent).toMatch(/00:00–\d\d:\d\d SGT/)
    const tiles = el.querySelector('.grid-cols-3')!
    expect(tiles.textContent).toContain('Orders50')
    expect(tiles.textContent).toContain('Units59')
    // Sales in whole dollars sized to fit (Brien, 7 Dec: "$29.…" was cut off); exact in title + screen reader.
    expect(tiles.textContent).toContain('$2,395')
    expect(tiles.querySelector('[title="$2,394.55"]')).not.toBeNull()
    expect(tiles.textContent).toContain('$2,394.55')
    expect(el.textContent).toMatch(/Synced from TikTok \d\d:\d\d SGT · up to date/)
  })

  it('"Tonight" for the last-six-hours preset', async () => {
    const el = await render()
    await act(async () => button(el, /Today/)!.click())
    await act(async () => button(el, /^Last 6 hours \(to now\)$/)!.click())
    expect(el.querySelector('h1')!.textContent).toBe('Tonight')
    expect(el.textContent).toContain('Last 6 hours · to now')
    // Typing a time by hand is no longer the preset.
    const time = document.querySelector('input[type="time"]') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(time, '01:00')
      time.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(el.querySelector('h1')!.textContent).not.toBe('Tonight')
  })

  it('each listing card says what its sold units cost', async () => {
    const el = await render()
    const card = (name: string) =>
      [...el.querySelectorAll('li')].find((li) => li.textContent?.includes(name))!.textContent ?? ''
    expect(card('(B) HOUZE')).toContain('42 units · $1,866.20 · cost S$612.40')
    expect(card('(A) HOUZE')).toContain('17 units · $528.35 · no costs typed')
    expect(card('Mixed')).toContain('cost S$50.00 · some USD · 3 without cost')
    expect(card('Dollars')).toContain('cost US$12.50')
    expect(card('Zero')).toContain('no costs typed')
  })

  it('ticks, Select all and the drill-down still work', async () => {
    const el = await render()
    const tick = el.querySelector('[aria-label="Export (B) HOUZE | SAFRA Choa Chu Kang"]') as HTMLButtonElement
    expect(tick.className).toContain('min-h-11')
    await act(async () => tick.click())
    expect(tick.getAttribute('aria-checked')).toBe('true')
    expect(el.textContent).toContain('1 of 5 selected')
    await act(async () => button(el, /^Select all$/)!.click())
    expect(el.textContent).toContain('5 of 5 selected')
    await act(async () => button(el, /\(B\) HOUZE/)!.click())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(el.textContent).toContain('A1 bowl')
  })

  it('after an export, the saved card with listings, units, money and photos', async () => {
    const el = await render()
    await act(async () => button(el, /^Export all 5 listings$/)!.click())
    expect(ctl.exportOrders).toHaveBeenCalledTimes(1)
    expect(el.textContent).toContain('Purchase order saved to the shared drive')
    expect(el.textContent).toContain('2 listings · 59 units · $2,394.55 · 25 photos')
    expect(el.querySelector('a[href="u"]')!.textContent).toBe('Open the Excel file')
  })

  it('Classic is unchanged: no eyebrow, the one-line totals', async () => {
    setSkin('classic')
    const el = await render()
    expect(el.textContent).not.toContain('Orders · HOUZE')
    expect(el.querySelector('h1')).toBeNull()
    expect(el.textContent).toContain('$2394.55')
  })
})

describe('costNote', () => {
  const base = { listing_id: 'L', product_name: 'x', order_count: 1, units: 4, unsold_units: 0, revenue: 1, latest_order_sgt: '' }
  it('nothing when nothing sold', () => {
    expect(costNote({ ...base, units: 0 })).toEqual([])
  })
  it('older backend without cost_total: no costs typed', () => {
    expect(costNote(base).map((p) => p.text)).toEqual(['no costs typed'])
  })
  it('thousands are grouped', () => {
    const n = costNote({ ...base, cost_total: { amount: 1234.5, currency: 'SGD', costed_units: 4, units: 4 } })
    expect(n.map((p) => p.text)).toEqual(['cost S$1,234.50'])
  })
})
