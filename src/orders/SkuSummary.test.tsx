// @vitest-environment happy-dom
/**
 * The per-SKU summary under an opened listing, and the orders behind a SKU
 * (Brien, 9 Dec). Invented data only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ListingOrders, SkuOrders } from '../lib/api'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ skuOrders: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, skuOrders: ctl.skuOrders } }
})

import SkuSummary, { copyablePhone, usernameText } from './SkuSummary'
import { skuRow, skuTotals } from './skuSummary'

const WIN = {
  from_date: '2026-12-09',
  from_time: '00:00',
  to_date: '2026-12-09',
  to_time: '23:59',
}
const tally = (o: number, s: number, sv: number, c = 0, u = 0, r = 0) => ({
  ordered_units: o,
  ordered_value: sv,
  sold_units: s,
  sold_value: sv,
  cancelled_units: c,
  cancelled_value: 0,
  unpaid_units: u,
  unpaid_value: 0,
  refunded_units: r,
  refunded_value: 0,
  at_risk_units: 0,
  at_risk_value: 0,
  held_units: 0,
  held_value: 0,
  unknown_units: 0,
  unknown_value: 0,
})
const DETAIL: ListingOrders = {
  listing_id: 'L1',
  from: '',
  to: '',
  order_count: 5,
  total_units: 4,
  total_revenue: 52.5,
  variations: [
    {
      seller_sku: 'A1',
      variation: 'A1 Speckled mug',
      units: 3,
      unsold_units: 3,
      revenue: 32.5,
      price: '10',
      key: 'S1',
      ...tally(6, 3, 32.5, 2, 1, 1),
      sold_prices: [
        [10, 2],
        [12.5, 1],
      ],
      unit_cost: 2,
      unit_cost_currency: 'USD',
    },
    {
      seller_sku: 'A2',
      variation: 'A2 Cup',
      units: 1,
      unsold_units: 0,
      revenue: 20,
      price: '20',
      key: 'S2',
      ...tally(1, 1, 20),
      sold_prices: [[20, 1]],
      unit_cost: null,
      unit_cost_currency: '',
    },
  ],
}
const ORDERS = (buyers: 'shown' | 'admins only'): SkuOrders => ({
  listing_id: 'L1',
  key: 'S1',
  buyers,
  orders: [
    {
      order_id: '580000000000000101',
      created_at_sgt: '2026-12-09 20:47',
      created_epoch: 2,
      qty: 2,
      value: 20,
      status: 'AWAITING_SHIPMENT',
      outcomes: { sold: 2 },
      ...(buyers === 'shown'
        ? {
            buyer: {
              name: 'Test Buyer One',
              username: 'test_buyer_1',
              phone: '(+65)9000-0001',
            },
          }
        : {}),
    },
    {
      order_id: '580000000000000103',
      created_at_sgt: '2026-12-09 20:40',
      created_epoch: 1,
      qty: 1,
      value: 10,
      status: 'CANCELLED',
      outcomes: { cancelled: 1 },
      ...(buyers === 'shown' ? { buyer: { name: '', username: '', phone: '' } } : {}),
    },
  ],
})

let root: Root | null = null
let el: HTMLElement
/** The width the layout is chosen for: a phone (cards) or an iPad (table). */
let width = 834
function setWidth(w: number) {
  width = w
  window.matchMedia = ((q: string) => {
    const min = Number(/min-width:\s*(\d+)px/.exec(q)?.[1] ?? 0)
    return { matches: width >= min, media: q, addEventListener() {}, removeEventListener() {} }
  }) as unknown as typeof window.matchMedia
}
async function render(w = 834) {
  setWidth(w)
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<SkuSummary detail={DETAIL} win={WIN} />))
}
async function tap(b: Element) {
  await act(async () => {
    ;(b as HTMLElement).click()
    await new Promise((r) => setTimeout(r, 0))
  })
}
const table = () => el.querySelector('[data-sku-table]')!
const cards = () => el.querySelector('[data-sku-cards]')!

beforeEach(() => {
  document.body.innerHTML = ''
  ctl.skuOrders.mockReset()
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

describe('the per-SKU table (iPad and up)', () => {
  it('the seven figures, from skuRow, with header help', async () => {
    await render()
    const heads = [...table().querySelectorAll('thead th')].map((th) => th.textContent)
    expect(heads).toEqual(['SKU', 'Cost S$', 'Total', 'Cxl | Ret', 'Net', 'Price', 'Revenue S$', 'Profit S$*', 'Orders'])
    for (const th of [...table().querySelectorAll('thead th[scope="col"]')])
      expect(th.getAttribute('title')).toBeTruthy()
    const a1 = skuRow(DETAIL.variations[0]!)
    const cells = [...table().querySelectorAll('[data-sku-row="S1"] td')].map((td) => td.textContent)
    expect(cells.slice(1, 8)).toEqual([
      '2.60',
      '6',
      '1 | 1',
      '3+1 pending',
      '10.83',
      '32.50',
      a1.profit!.toLocaleString('en-SG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    ])
    const a2 = [...table().querySelectorAll('[data-sku-row="S2"] td')].map((td) => td.textContent)
    expect(a2[1]).toBe('no cost')
    expect(a2[7]).toBe('no cost')
  })

  it('a totals line: sums, the net units’ cost, and the SKU left out of profit', async () => {
    await render()
    const t = skuTotals(DETAIL.variations.map(skuRow))
    const cells = [...table().querySelectorAll('tfoot [data-sku-totals] td')].map((td) => td.textContent)
    expect(cells[0]).toBe('Total5 orders')
    expect(cells.slice(1, 7)).toEqual(['7.80total cost1 no cost', '7', '1 | 1', '4+1 pending', '13.13', '52.50'])
    expect(cells[7]).toContain('1 no cost')
    expect(t.uncosted).toBe(1)
    expect(el.textContent).toContain('profit leaves out 1 SKU with no cost')
  })

  it('the Total line’s cost says on screen that it is the total cost, not a unit cost (no hover on a touch screen)', async () => {
    await render()
    const cell = table().querySelector('tfoot [data-total-cost]')!
    expect(cell.textContent).toContain('total cost')
    expect(cell.getAttribute('title')).toBeNull()
  })

  it('profit says on screen, not only in a tooltip, that it is before freight and delivery', async () => {
    await render()
    expect(el.querySelector('[data-freight-note]')!.textContent).toMatch(/^\* Profit is before freight and delivery/)
    expect(el.querySelector('[data-freight-note]')!.closest('details')).toBeNull()
  })

  it('a legend that explains every column', async () => {
    await render()
    const legend = el.querySelector('[data-sku-legend]')!
    for (const w of [
      'Cost (S$)',
      'Total sold',
      'Cancelled | Returned',
      'Net sold',
      'Price / unit',
      'Revenue (S$)',
      'Profit* (S$)',
      'admins only',
    ])
      expect(legend.textContent).toContain(w)
  })
})

describe('the per-SKU cards (phones)', () => {
  it('a card per SKU with the seven figures label over value, and a totals card', async () => {
    await render(393)
    expect(el.querySelector('[data-sku-table]')).toBeNull()
    const c = cards().querySelector('[data-sku-row="S1"]')!
    const pairs = [...c.querySelectorAll('dl > div')].map(
      (d) => `${d.querySelector('dt')!.textContent}=${d.querySelector('dd')!.textContent}`,
    )
    expect(pairs.slice(0, 6)).toEqual([
      'Cost=2.60',
      'Total=6',
      'Cxl | Ret=1 | 1',
      'Net=3 +1',
      'Price=10.83',
      'Revenue=32.50',
    ])
    expect(pairs[6]).toMatch(/^Profit\*=/)
    expect(cards().querySelector('[data-sku-totals]')!.textContent).toContain('Total · 5 orders')
    const tot = [...cards().querySelectorAll('[data-sku-totals] dl > div')].map(
      (d) => `${d.querySelector('dt')!.textContent}=${d.querySelector('dd')!.textContent}`,
    )
    expect(tot[0]).toBe('Total cost=7.801 no cost')
    expect(cards().textContent).toContain('All money in S$ (SGD)')
    expect(el.querySelector('[data-freight-note]')).not.toBeNull()
  })
})

describe('the orders behind a SKU', () => {
  it('nothing is fetched until a SKU is opened; then once, for that SKU and the window', async () => {
    ctl.skuOrders.mockResolvedValue(ORDERS('admins only'))
    await render()
    expect(ctl.skuOrders).not.toHaveBeenCalled()
    await tap(table().querySelector('[data-sku-row="S1"] button')!)
    expect(ctl.skuOrders).toHaveBeenCalledTimes(1)
    expect(ctl.skuOrders).toHaveBeenCalledWith('L1', 'S1', WIN)
    expect(el.querySelector('[data-sku-cards]')).toBeNull()
    expect(el.querySelectorAll('[data-sku-orders]').length).toBe(1)
    expect(table().querySelector('[data-sku-row="S1"] button')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('not an admin: order ID with Copy, time, qty and status; no buyer, and says why', async () => {
    ctl.skuOrders.mockResolvedValue(ORDERS('admins only'))
    await render()
    await tap(table().querySelector('[data-sku-row="S1"] button')!)
    const panel = table().querySelector('[data-sku-orders]')!
    expect(panel.textContent).toContain('580000000000000101')
    expect(panel.textContent).toContain('2026-12-09 20:47')
    expect(panel.querySelector('[data-order] p')!.textContent).toBe('580000000000000101')
    expect(panel.textContent).toContain('20:47 · Qty 2 · 2 sold')
    expect(panel.textContent).toContain('1 cancelledCANCELLED')
    expect(panel.textContent).toContain('shown to admins only')
    expect(panel.querySelector('[data-buyer]')).toBeNull()
    expect(panel.querySelector('button[aria-label="Copy order ID 580000000000000101"]')).not.toBeNull()
    expect(panel.querySelector('button[aria-label^="Copy phone"]')).toBeNull()
  })

  it('an admin: name, @username and phone as TikTok returned them, Copy for the phone, "hidden by TikTok" when blank', async () => {
    ctl.skuOrders.mockResolvedValue(ORDERS('shown'))
    await render(320)
    await tap(cards().querySelector('[data-sku-row="S1"] button')!)
    const lines = [...cards().querySelectorAll('[data-order]')]
    expect(lines[0]!.querySelector('[data-buyer]')!.textContent).toBe('Test Buyer One@test_buyer_1(+65)9000-0001')
    expect(lines[0]!.querySelector('button[aria-label="Copy phone (+65)9000-0001"]')!.textContent).toBe('Copy phone')
    expect(lines[0]!.querySelector('button[aria-label="Copy order ID 580000000000000101"]')!.textContent).toBe('Copy ID')
    expect(lines[1]!.querySelector('[data-buyer]')!.textContent).toBe(
      'hidden by TikTokusername hidden by TikTokphone hidden by TikTok',
    )
    expect(lines[1]!.querySelector('button[aria-label^="Copy phone"]')).toBeNull()
    // The outcome is never cut to "1 refu…" at 320: its line wraps.
    for (const m of cards().querySelectorAll('[data-order-meta]')) expect(m.className).not.toContain('truncate')
    expect(lines[1]!.querySelector('[data-outcome]')!.textContent).toBe('1 cancelled')
  })

  it('a masked phone has no Copy; a username TikTok did not send says so, not "hidden"', async () => {
    const d = ORDERS('shown')
    d.orders[0]!.buyer = { name: 'T***e', username: null, phone: '(+65)9***01' }
    ctl.skuOrders.mockResolvedValue(d)
    await render(393)
    await tap(cards().querySelector('[data-sku-row="S1"] button')!)
    const line = cards().querySelector('[data-order]')!
    expect(line.querySelector('[data-buyer]')!.textContent).toBe('T***eusername not sent by TikTok(+65)9***01')
    expect(line.querySelector('button[aria-label^="Copy phone"]')).toBeNull()
    expect(line.querySelector('button[aria-label^="Copy order ID"]')).not.toBeNull()
    expect(copyablePhone('(+65)9123-4567')).toBe(true)
    expect(copyablePhone('')).toBe(false)
    expect(usernameText('')).toBe('username hidden by TikTok')
    expect(usernameText(null)).toBe('username not sent by TikTok')
    expect(usernameText('abc')).toBe('@abc')
  })

  it('closing the SKU drops the buyer details from the page; nothing is written to storage', async () => {
    ctl.skuOrders.mockResolvedValue(ORDERS('shown'))
    localStorage.clear()
    sessionStorage.clear()
    await render()
    const open = table().querySelector('[data-sku-row="S1"] button')!
    await tap(open)
    expect(el.textContent).toContain('Test Buyer One')
    await tap(open)
    expect(el.textContent).not.toContain('Test Buyer One')
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
    expect(stored).not.toContain('Test Buyer One')
  })

  it('a failed read shows the error and the code, not a blank panel', async () => {
    const { ApiError } = await import('../lib/api')
    ctl.skuOrders.mockRejectedValue(new ApiError(500, 'TikTok refused [TS-ORD-45]', 'TS-ORD-45'))
    await render()
    await tap(table().querySelector('[data-sku-row="S1"] button')!)
    expect(table().textContent).toContain('TS-ORD-45')
  })
})
