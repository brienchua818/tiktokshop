// @vitest-environment happy-dom
/**
 * Classic Orders gets Studio's gross to net (Brien, 7 Dec: "Apply all to
 * classic view too"), in Classic's own look: the one-line totals, the figure
 * named Net sales and grouped, the breakdown card under it built by the same
 * salesBreakdown with the same labels, and the "gross $X" hint on a listing
 * card. Studio is covered by Orders.studio.test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ListingTotals } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({
  listingOrders: vi.fn(),
  totals: null as Record<string, number> | null,
  revenue: 2394.55,
  units: 59,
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
        from: '', to: '', total_orders: 50, total_units: ctl.units, total_revenue: ctl.revenue,
        ...(ctl.totals ? { totals: ctl.totals } : {}),
        listings: [
          L({ ordered_value: 2010 }),
          L({ listing_id: 'L2', product_name: '(A) HOUZE | SAFRA Choa Chu Kang', units: 17, revenue: 12528.35 }),
        ],
      })),
      listingOrders: ctl.listingOrders,
      syncOrders: vi.fn(),
      exportOrders: vi.fn(),
    },
  }
})

import Orders from './Orders'
import { salesBreakdown } from './breakdown'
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
const card = (el: HTMLElement) => el.querySelector('section[aria-label="Gross to net sales"]') as HTMLElement | null
const row = (c: HTMLElement, k: string) =>
  [...c.querySelectorAll(`[data-row="${k}"] dt, [data-row="${k}"] dd`)].map((n) => n.textContent).join(' | ')

describe('Orders in Classic: gross to net', () => {
  beforeEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    ctl.totals = TOTALS
    ctl.revenue = 2394.55
    ctl.units = 59
    ctl.listingOrders.mockResolvedValue({
      listing_id: 'L1', from: '', to: '', order_count: 3, total_units: 40, total_revenue: 12345.6,
      variations: [{ seller_sku: 'A1', variation: 'A1 bowl', units: 40, unsold_units: 0, revenue: 12345.6, price: '10' }],
    })
    setSkin('classic')
  })
  afterEach(() => setSkin('classic'))

  it('the one-line totals name the figure Net sales, grouped, and keep Classic’s look', async () => {
    const el = await render()
    const fig = el.querySelector('[data-net-total]')!
    expect(fig.textContent).toBe('$2,394.55')
    expect(fig.parentElement!.textContent).toBe('$2,394.55 net sales')
    // Classic's own figure style, never Studio's tiles or title.
    expect(fig.className).toContain('font-mono')
    expect(fig.parentElement!.className).toContain('whitespace-nowrap')
    expect(el.querySelector('.grid-cols-3')).toBeNull()
    expect(el.querySelector('[data-sales-tile]')).toBeNull()
    expect(el.querySelector('h1')).toBeNull()
  })

  it('the breakdown under the totals: the same rows, labels and note as Studio, ending at the shown figure', async () => {
    const el = await render()
    const c = card(el)!
    expect(c).not.toBeNull()
    expect(c.className).toContain('rounded-xl')
    expect(c.className).not.toContain('rounded-[20px]')
    expect(c.querySelector('dl')!.className).toContain('text-[13px]')
    // The figures come from salesBreakdown itself, not rebuilt here.
    const b = salesBreakdown({ totals: TOTALS, total_revenue: 2394.55, total_units: 59 })!
    expect([...c.querySelectorAll('[data-row]')].map((r) => r.getAttribute('data-row'))).toEqual(b.rows.map((r) => r.key))
    for (const r of b.rows) {
      const cells = [...c.querySelectorAll(`[data-row="${r.key}"] dt, [data-row="${r.key}"] dd`)].map((n) => n.textContent)
      expect(cells[0]).toBe(`${r.label}${r.pct}`)
      expect(cells[2]).toBe(r.amount)
    }
    expect(row(c, 'gross')).toBe('Gross sales | 69 units | $2,800.00')
    expect(row(c, 'cancelled')).toBe('Cancelled7.5% | 5 units | −$210.00')
    expect(row(c, 'unpaid')).toBe('Awaiting payment1.4% | 1 unit | −$40.00')
    expect(row(c, 'refunded')).toBe('Refunded3.6% | 2 units | −$100.00')
    expect(row(c, 'at_risk')).toBe('Returning2% | 2 units | −$55.45')
    expect(row(c, 'net')).toBe('Net sales85.5% | 59 units | $2,394.55')
    expect(c.textContent).toContain(b.note)
    // Classic keeps the note behind a tap, so the listings stay near the top.
    const why = c.querySelector('details')!
    expect(why.open).toBe(false)
    expect(why.textContent).toContain(b.note)
    // Net in the card is the figure on the line above it.
    expect(c.querySelector('[data-row="net"] dd:last-child')!.textContent).toBe(el.querySelector('[data-net-total]')!.textContent)
    // A percentage is one piece; an amount never wraps.
    for (const p of c.querySelectorAll('dt > span')) expect(p.className).toContain('whitespace-nowrap')
    for (const d of c.querySelectorAll('dd')) expect(d.className).toContain('whitespace-nowrap')
    // Under the totals, above the list.
    const totals = el.querySelector('[data-net-total]')!
    expect(totals.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(c.compareDocumentPosition(el.querySelector('ul')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says Not reconciled when the backend’s figures do not add up, rather than hiding it', async () => {
    ctl.revenue = 2390
    const el = await render()
    const c = card(el)!
    expect(row(c, 'residual')).toMatch(/^Not reconciled/)
    expect(row(c, 'net')).toContain('$2,390.00')
    expect(el.querySelector('[data-net-total]')!.textContent).toBe('$2,390.00')
  })

  it('an older backend with no totals: no breakdown, the figure still Net sales', async () => {
    ctl.totals = null
    const el = await render()
    expect(card(el)).toBeNull()
    expect(el.querySelector('[data-net-total]')!.textContent).toBe('$2,394.55')
  })

  it('a seven-figure night shows whole, grouped', async () => {
    ctl.revenue = 9999999.99
    ctl.totals = { ...TOTALS, ordered_value: 10000500, sold_value: 9999999.99 }
    const el = await render()
    expect(el.querySelector('[data-net-total]')!.textContent).toBe('$9,999,999.99')
    expect(row(card(el)!, 'net')).toContain('$9,999,999.99')
  })

  it('the totals line groups its counts as the card and Studio do', async () => {
    ctl.units = 10200
    const el = await render()
    expect(el.textContent).toContain('10,200 items')
    expect(el.textContent).not.toContain('10200')
  })

  it('a listing card names its gross only when some of it did not stay sold; its amount is grouped', async () => {
    const el = await render()
    const li = (name: string) => [...el.querySelectorAll('li')].find((x) => x.textContent?.includes(name))!.textContent ?? ''
    expect(li('(B) HOUZE')).toContain('40 orders · gross $2,010.00')
    expect(li('(B) HOUZE')).toContain('$1,866.20')
    expect(li('(A) HOUZE')).not.toContain('gross')
    expect(li('(A) HOUZE')).toContain('$12,528.35')
  })

  it('the drill-down groups its amounts too', async () => {
    const el = await render()
    const open = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('(B) HOUZE'))!
    await act(async () => open.click())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    // The per-SKU summary (9 Dec): grouped, the column heads saying S$.
    expect(el.textContent).toContain('40 sold across 3 orders · S$12,345.60')
    expect([...el.querySelectorAll('[data-sku-table] tbody td')].some((td) => td.textContent === '12,345.60')).toBe(true)
  })
})

describe('Studio’s drill-down is the same per-SKU summary (9 Dec)', () => {
  beforeEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    ctl.totals = TOTALS
    ctl.revenue = 2394.55
    setSkin('studio')
  })
  afterEach(() => setSkin('classic'))

  it('grouped, one component for both looks', async () => {
    const el = await render()
    const open = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('(B) HOUZE'))!
    await act(async () => open.click())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(el.textContent).toContain('40 sold across 3 orders · S$12,345.60')
    expect(el.querySelector('[data-sku-summary]')).not.toBeNull()
  })
})
