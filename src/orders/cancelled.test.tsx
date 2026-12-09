// @vitest-environment happy-dom
/**
 * Cancelled made easy to spot (Brien, 10 Dec): the listing card names the
 * SKUs behind "8 cancelled", cut to "+N more" on a phone; in the per-SKU
 * table the rows with anything cancelled or returned come first with their
 * "Cxl | Ret" as a pill, the Total row stays, and a one-line summary sits
 * above. Invented data only.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ListingOrders, ListingTotals, VariationTotals } from '../lib/api'
import { cancelledWhere } from './tally'
import { lostFirst, skuRow } from './skuSummary'
import SkuSummary from './SkuSummary'
import { UnsoldNote } from './Orders'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SKUS: [string, number][] = [
  ['E38', 2],
  ['E64', 2],
  ['E69', 2],
  ['E94', 1],
  ['E96', 1],
]

describe('cancelledWhere', () => {
  it('names each SKU, ×n when more than one, in the order given', () => {
    expect(cancelledWhere(SKUS)).toBe('E38 ×2, E64 ×2, E69 ×2, E94, E96')
  })
  it('stops at `max` with "+N more"', () => {
    expect(cancelledWhere(SKUS, 3)).toBe('E38 ×2, E64 ×2, E69 ×2, +2 more')
    expect(cancelledWhere(SKUS, 5)).toBe('E38 ×2, E64 ×2, E69 ×2, E94, E96')
  })
  it('says nothing when the backend did not say', () => {
    expect(cancelledWhere(undefined)).toBe('')
    expect(cancelledWhere([])).toBe('')
    expect(cancelledWhere([['E1', 0]])).toBe('')
  })
})

let root: Root | null = null
let el: HTMLElement
async function mount(node: React.ReactNode) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(node))
}
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const listing = (o: Partial<ListingTotals>): ListingTotals => ({
  listing_id: 'L1', product_name: '(E) Test listing', order_count: 40, units: 50, unsold_units: 8,
  revenue: 500, latest_order_sgt: '', ...o,
})

describe('the listing card: "8 cancelled (where)"', () => {
  it('a pill with the cancelled count, the short list for phones and the long one from md', async () => {
    await mount(<UnsoldNote l={listing({ cancelled_skus: SKUS })} />)
    const pill = el.querySelector('[data-cancelled]')!
    expect(pill.className).toContain('bg-warn-tint')
    const [phone, wide] = [...pill.querySelectorAll('span')]
    expect(phone!.className).toContain('md:hidden')
    expect(phone!.textContent).toBe(' (E38 ×2, E64 ×2, E69 ×2, +2 more)')
    expect(wide!.className).toContain('hidden md:inline')
    expect(wide!.textContent).toBe(' (E38 ×2, E64 ×2, E69 ×2, E94, E96)')
    expect(pill.textContent!.startsWith('8 cancelled (')).toBe(true)
  })

  it('awaiting payment is said apart, never as cancelled', async () => {
    await mount(<UnsoldNote l={listing({ unsold_units: 9, unpaid_units: 1, cancelled_skus: SKUS })} />)
    expect(el.querySelector('[data-cancelled]')!.textContent!.startsWith('8 cancelled (')).toBe(true)
    expect(el.textContent).toContain(' · 1 awaiting payment')
  })

  it('an older backend (no SKUs): "8 cancelled" as before, no brackets', async () => {
    await mount(<UnsoldNote l={listing({})} />)
    expect(el.querySelector('[data-cancelled]')!.textContent).toBe('8 cancelled')
  })
})

const t = (ordered: number, sold: number, cancelled = 0, refunded = 0) => ({
  ordered_units: ordered, ordered_value: sold * 10, sold_units: sold, sold_value: sold * 10,
  cancelled_units: cancelled, cancelled_value: 0, unpaid_units: 0, unpaid_value: 0,
  refunded_units: refunded, refunded_value: 0, at_risk_units: 0, at_risk_value: 0,
  held_units: 0, held_value: 0, unknown_units: 0, unknown_value: 0,
})
const v = (sku: string, o: number, s: number, c = 0, r = 0): VariationTotals => ({
  seller_sku: sku, variation: `${sku} Bowl`, units: s, unsold_units: c, revenue: s * 10, price: '10', key: sku,
  ...t(o, s, c, r), sold_prices: [[10, s]], unit_cost: 2, unit_cost_currency: 'USD',
})
const DETAIL: ListingOrders = {
  listing_id: 'L1', from: '', to: '', order_count: 9, total_units: 9, total_revenue: 90,
  variations: [v('E1', 3, 3), v('E2', 3, 1, 2), v('E3', 2, 2), v('E4', 2, 1, 0, 1), v('E5', 2, 2)],
}
const WIN = { from_date: '2026-12-09', from_time: '00:00', to_date: '2026-12-09', to_time: '23:59' }
function setWidth(w: number) {
  window.matchMedia = ((q: string) => {
    const min = Number(/min-width:\s*(\d+)px/.exec(q)?.[1] ?? 0)
    return { matches: w >= min, media: q, addEventListener() {}, removeEventListener() {} }
  }) as unknown as typeof window.matchMedia
}

describe('lostFirst', () => {
  it('cancelled or returned rows first, each group in the order it came', () => {
    expect(lostFirst(DETAIL.variations.map(skuRow)).map((r) => r.sku)).toEqual(['E2', 'E4', 'E1', 'E3', 'E5'])
  })
})

describe.each([
  ['iPad table', 834, '[data-sku-table] tbody [data-sku-row]'],
  ['phone cards', 393, '[data-sku-cards] > [data-sku-row]'],
])('the per-SKU %s', (_name, width, rowSel) => {
  it('lost rows float to the top with a pill (amber cancelled, red returned); the Total stays; a summary line on top', async () => {
    setWidth(width)
    await mount(<SkuSummary detail={DETAIL} win={WIN} />)
    expect([...el.querySelectorAll(rowSel)].map((r) => r.getAttribute('data-sku-row'))).toEqual(['E2', 'E4', 'E1', 'E3', 'E5'])
    const pill = (k: string) => el.querySelector(`[data-sku-row="${k}"] [data-lost]`)
    expect(pill('E2')!.textContent).toBe('2 | 0')
    expect(pill('E2')!.className).toContain('bg-warn-tint')
    expect(pill('E4')!.textContent).toBe('0 | 1')
    expect(pill('E4')!.className).toContain('bg-bad-tint')
    expect(pill('E1')).toBeNull()
    expect(el.querySelector('[data-sku-totals]')).not.toBeNull()
    const top = el.querySelector('[data-sku-topline]')!
    expect(top.textContent).toBe('12 ordered · 9 orders · 2 cancelled · 1 returned · 9 net · S$90.00')
    expect(el.querySelector('[data-sku-summary]')!.firstElementChild).toBe(top)
  })
})
