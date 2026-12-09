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
  // The window's totals as the backend sends them; null plays an older
  // backend that sends none.
  totals: null as Record<string, number> | null,
}))
const TOTALS = {
  ordered_units: 69, ordered_value: 2800,
  sold_units: 59, sold_value: 2394.55,
  cancelled_units: 6, cancelled_value: 250, unpaid_units: 1, unpaid_value: 40,
  refunded_units: 2, refunded_value: 100,
  at_risk_units: 2, at_risk_value: 55.45,
  held_units: 0, held_value: 0, unknown_units: 0, unknown_value: 0,
}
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
        ...(ctl.totals ? { totals: ctl.totals } : {}),
        listings: [
          L({ ordered_value: 2010, cost_total: { amount: 612.4, currency: 'SGD', costed_units: 42, units: 42 } }),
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
    ctl.totals = TOTALS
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
    // Net sales: the real amount, never "$2.4k". Too narrow to measure here
    // (no layout), so whole dollars, the exact figure in the title and for a
    // screen reader.
    // Whole dollars are cut, never rounded up past the exact figure; the faint
    // "¢" says a tap shows the rest.
    expect(tiles.textContent).toContain('Net sales¢$2,394')
    expect(tiles.querySelector('[data-cents-cue]')!.getAttribute('aria-hidden')).toBe('true')
    expect(tiles.textContent).not.toContain('k')
    expect(tiles.querySelector('[title="$2,394.55"]')).not.toBeNull()
    expect(tiles.textContent).toContain('$2,394.55')
    expect(el.textContent).toMatch(/Synced from TikTok \d\d:\d\d SGT · up to date/)
  })

  it('every tile is a size container, its figure fitted by character count in a fixed-height box', async () => {
    const el = await render()
    const tiles = [...el.querySelector('.grid-cols-3')!.children] as HTMLElement[]
    expect(tiles).toHaveLength(3)
    for (const t of tiles) {
      expect(t.className).toContain('fit-tile')
      const box = t.querySelector('.fit-box') as HTMLElement
      // The same box in all three, so a shrunk figure does not change the row's height.
      expect(box.className).toContain('h-[26px]')
      expect(box.className).toContain('min-[400px]:h-[32px]')
      const fig = box.querySelector('.fit-figure') as HTMLElement
      const shown = fig.querySelector('[aria-hidden="true"]')?.textContent ?? fig.textContent!
      expect(fig.style.getPropertyValue('--fit-chars')).toBe(String(shown.length))
      // Never cut off with an ellipsis: it shrinks instead.
      expect(fig.className).not.toContain('truncate')
    }
  })

  it('a tap on Net sales shows the cents, and a second tap whole dollars again', async () => {
    const el = await render()
    const sales = el.querySelector('[data-sales-tile]') as HTMLButtonElement
    expect(sales.tagName).toBe('BUTTON')
    expect(sales.getAttribute('aria-pressed')).toBe('false')
    const shown = () => sales.querySelector('.fit-figure [aria-hidden="true"]')!.textContent
    expect(shown()).toBe('$2,394')
    await act(async () => sales.click())
    expect(sales.getAttribute('aria-pressed')).toBe('true')
    expect(shown()).toBe('$2,394.55')
    // The cents in Geist Mono, whose full stop does not read as a comma.
    expect(sales.querySelector('.fit-cents')!.textContent).toBe('.55')
    // The cue is gone once the cents show.
    expect(sales.querySelector('[data-cents-cue]')).toBeNull()
    const fig = sales.querySelector('.fit-figure') as HTMLElement
    expect(fig.style.getPropertyValue('--fit-chars')).toBe('9')
    await act(async () => sales.click())
    expect(shown()).toBe('$2,394')
    expect(sales.querySelector('[data-cents-cue]')).not.toBeNull()
  })

  it('gross to net under the tiles, ending at the Net sales figure', async () => {
    const el = await render()
    const card = el.querySelector('section[aria-label="Gross to net sales"]') as HTMLElement
    expect(card).not.toBeNull()
    const row = (k: string) =>
      [...card.querySelectorAll(`[data-row="${k}"] dt, [data-row="${k}"] dd`)].map((n) => n.textContent).join(' | ')
    expect(row('gross')).toBe('Gross sales | 69 units | $2,800.00')
    expect(row('cancelled')).toBe('Cancelled7.5% | 5 units | \u2212$210.00')
    expect(row('unpaid')).toBe('Awaiting payment1.4% | 1 unit | \u2212$40.00')
    expect(row('refunded')).toBe('Refunded3.6% | 2 units | \u2212$100.00')
    expect(row('at_risk')).toBe('Returning2% | 2 units | \u2212$55.45')
    expect(row('net')).toBe('Net sales85.5% | 59 units | $2,394.55')
    // Lines with nothing in them stay out.
    expect(card.querySelector('[data-row="held"]')).toBeNull()
    expect(card.querySelector('[data-row="residual"]')).toBeNull()
    expect(card.textContent).toContain('Awaiting payment and returning are not in net until settled.')
    // One name per bucket on the screen: the listing cards' words.
    expect(el.textContent).not.toMatch(/Not paid yet|Return pending|Status unknown/)
    // A percentage never breaks across lines.
    for (const p of card.querySelectorAll('dt > span')) expect(p.className).toContain('whitespace-nowrap')
    // The tile says the same net.
    expect(el.querySelector('[data-sales-tile]')!.getAttribute('title')).toBe('$2,394.55')
  })

  it('an older backend with no totals: no breakdown, the tiles as before', async () => {
    ctl.totals = null
    const el = await render()
    expect(el.querySelector('section[aria-label="Gross to net sales"]')).toBeNull()
    expect(el.querySelector('.grid-cols-3')!.textContent).toContain('Net sales¢$2,394')
  })

  it('a listing card names its gross only when some of it did not stay sold', async () => {
    const el = await render()
    const card = (name: string) =>
      [...el.querySelectorAll('li')].find((li) => li.textContent?.includes(name))!.textContent ?? ''
    expect(card('(B) HOUZE')).toContain('40 orders · gross $2,010.00')
    expect(card('(A) HOUZE')).not.toContain('gross')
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

  it('Classic keeps its own look: no eyebrow, no tiles, the one-line totals (Orders.classic.test)', async () => {
    setSkin('classic')
    const el = await render()
    expect(el.textContent).not.toContain('Orders · HOUZE')
    expect(el.querySelector('h1')).toBeNull()
    expect(el.querySelector('.grid-cols-3')).toBeNull()
    expect(el.querySelector('[data-net-total]')!.textContent).toBe('$2,394.55')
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
  it('CNY alone is CN¥, never S$ (9 Dec)', () => {
    const n = costNote({ ...base, cost_total: { amount: 52, currency: 'CNY', amounts: { CNY: 52 }, costed_units: 4, units: 4 } })
    expect(n.map((p) => p.text)).toEqual(['cost CN¥52.00'])
  })
  it('mixed SGD, USD and CNY: every part, in order, never added', () => {
    const n = costNote({
      ...base,
      cost_total: { amount: 10, currency: 'mixed', amounts: { CNY: 52, SGD: 10, USD: 3 }, costed_units: 3, units: 4 },
    })
    expect(n.map((p) => p.text)).toEqual(['cost S$10.00 + US$3.00 + CN¥52.00', '1 without cost'])
  })
  it('mixed from an older backend (no parts): the SGD part and "some USD", as before', () => {
    const n = costNote({ ...base, cost_total: { amount: 4, currency: 'mixed', costed_units: 4, units: 4 } })
    expect(n.map((p) => p.text)).toEqual(['cost S$4.00', 'some USD'])
  })
  it('thousands are grouped', () => {
    const n = costNote({ ...base, cost_total: { amount: 1234.5, currency: 'SGD', costed_units: 4, units: 4 } })
    expect(n.map((p) => p.text)).toEqual(['cost S$1,234.50'])
  })
})
