import { describe, it, expect } from 'vitest'
import type { Tally } from '../lib/api'
import { pctOf, salesBreakdown, type BreakdownRow } from './breakdown'
import { centsFit, fittedPx, fitStyle, FIT_EM, MIN_CENTS_PX } from './StatTiles'
import { wholeMoney } from '../live-sales/liveSales'

const zero: Tally = {
  ordered_units: 0, ordered_value: 0, sold_units: 0, sold_value: 0,
  cancelled_units: 0, cancelled_value: 0, refunded_units: 0, refunded_value: 0,
  at_risk_units: 0, at_risk_value: 0, held_units: 0, held_value: 0,
  unknown_units: 0, unknown_value: 0,
}
const summary = (t: Partial<Tally> | undefined, net = t?.sold_value ?? 0, units = t?.sold_units ?? 0) => ({
  totals: t, total_revenue: net, total_units: units,
})
const cents = (s: string) => {
  const neg = s.startsWith('−')
  const n = Math.round(Number(s.replace(/[^\d.]/g, '')) * 100)
  return neg ? -n : n
}

describe('salesBreakdown', () => {
  // A realistic stream: $29,412.55 kept out of $33,980.40 ordered.
  const t: Partial<Tally> & { unpaid_units: number; unpaid_value: number } = {
    ...zero,
    ordered_units: 412, ordered_value: 33980.4,
    sold_units: 356, sold_value: 29412.55,
    cancelled_units: 31, cancelled_value: 2471.3, unpaid_units: 4, unpaid_value: 318.9,
    refunded_units: 14, refunded_value: 1240.15,
    at_risk_units: 6, at_risk_value: 512.6,
    held_units: 3, held_value: 287.9,
    unknown_units: 2, unknown_value: 55.9,
  }

  it('gross minus every line is net, to the cent and to the unit', () => {
    const b = salesBreakdown(summary(t))!
    const [gross, ...rest] = b.rows as [BreakdownRow, ...BreakdownRow[]]
    const net = rest.pop()!
    expect(gross.key).toBe('gross')
    expect(net.key).toBe('net')
    expect(rest.map((r) => r.key)).toEqual(['cancelled', 'unpaid', 'refunded', 'at_risk', 'held', 'unknown'])
    expect(gross.cents - rest.reduce((a, r) => a + r.cents, 0)).toBe(net.cents)
    expect(gross.units - rest.reduce((a, r) => a + r.units, 0)).toBe(net.units)
    // And what is SHOWN adds up, not only the numbers behind it.
    expect(cents(gross.amount) + rest.reduce((a, r) => a + cents(r.amount), 0)).toBe(cents(net.amount))
  })

  it('net is the Sales tile figure, formatted by the same money()', () => {
    const b = salesBreakdown(summary(t))!
    expect(b.rows.at(-1)!.amount).toBe('$29,412.55')
    expect(b.rows[0]!.amount).toBe('$33,980.40')
  })

  it('unpaid comes out of cancelled and is named apart', () => {
    const b = salesBreakdown(summary(t))!
    const row = (k: string) => b.rows.find((r) => r.key === k)!
    expect(row('cancelled')).toMatchObject({ label: 'Cancelled', units: 27, amount: '−$2,152.40', pct: '6.3%' })
    expect(row('unpaid')).toMatchObject({ label: 'Not paid yet', units: 4, amount: '−$318.90' })
    expect(row('refunded')).toMatchObject({ label: 'Refunded', units: 14, pct: '3.6%' })
    expect(row('at_risk').label).toBe('Return pending')
    expect(row('held').label).toBe('On hold')
    expect(row('unknown').label).toBe('Status unknown')
    expect(b.note).toContain('Not paid yet, return pending and on hold are not in net until settled.')
  })

  it('an older backend without the unpaid split says "Cancelled or unpaid"', () => {
    const { unpaid_units: _u, unpaid_value: _v, ...old } = t
    void _u
    void _v
    const b = salesBreakdown(summary(old))!
    expect(b.rows[1]).toMatchObject({ key: 'cancelled', label: 'Cancelled or unpaid', units: 31, amount: '−$2,471.30' })
    expect(b.rows.find((r) => r.key === 'unpaid')).toBeUndefined()
  })

  it('cancelled and refunded show at $0 (a 0% rate is an answer); empty buckets do not', () => {
    const b = salesBreakdown(summary({ ...zero, ordered_units: 3, ordered_value: 30, sold_units: 3, sold_value: 30 }))!
    expect(b.rows.map((r) => [r.key, r.amount, r.pct])).toEqual([
      ['gross', '$30.00', ''],
      ['cancelled', '$0.00', '0%'],
      ['refunded', '$0.00', '0%'],
      ['net', '$30.00', '100%'],
    ])
    expect(b.note).toBe('% of gross. Gross is every order placed in this window; net is what was kept.')
  })

  it('hidden for an older backend with no totals, and for an empty window', () => {
    expect(salesBreakdown(summary(undefined, 100, 2))).toBeNull()
    expect(salesBreakdown(null)).toBeNull()
    expect(salesBreakdown(summary({ ...zero }))).toBeNull()
  })

  it('a difference it cannot explain is shown as its own line, never absorbed', () => {
    const b = salesBreakdown(summary(t, 29412.5, 356))!
    const r = b.rows.find((x) => x.key === 'residual')!
    expect(r).toMatchObject({ label: 'Not reconciled', cents: 5, amount: '−$0.05', units: 0 })
    const net = b.rows.at(-1)!
    expect(b.rows[0]!.cents - b.rows.slice(1, -1).reduce((a, x) => a + x.cents, 0)).toBe(net.cents)
  })

  it('float noise in the sums does not leave a residual', () => {
    const b = salesBreakdown(summary({ ...zero, ordered_units: 3, ordered_value: 0.1 + 0.2, sold_units: 2, sold_value: 0.2, cancelled_units: 1, cancelled_value: 0.1 }))!
    expect(b.rows.find((r) => r.key === 'residual')).toBeUndefined()
  })

  it('pctOf', () => {
    expect(pctOf(1, 3)).toBe('33.3%')
    expect(pctOf(1, 10000)).toBe('<0.1%')
    expect(pctOf(0, 10)).toBe('0%')
    expect(pctOf(5, 0)).toBe('')
  })
})

describe('fitting the tile figures', () => {
  it('wholeMoney is the nearest dollar, grouped', () => {
    expect(wholeMoney(29412.55)).toBe('$29,413')
    expect(wholeMoney(29412.45)).toBe('$29,412')
    expect(wholeMoney(0)).toBe('$0')
    expect(wholeMoney(9_999_999.99)).toBe('$10,000,000')
    expect(wholeMoney(NaN)).toBe('$0')
  })

  it('font size is width over characters times FIT_EM', () => {
    expect(fittedPx(FIT_EM * 10 * 20, 10)).toBeCloseTo(20)
    expect(fitStyle('$29,413')).toEqual({ '--fit-chars': 7 })
  })

  it('cents only when they fit at a readable size', () => {
    // iPhone 15: a tile third ~85 px of figure: "$29,412.55" would be ~13.7 px.
    expect(centsFit(85, '$29,412.55')).toBe(false)
    // iPad portrait: ~230 px.
    expect(centsFit(230, '$29,412.55')).toBe(true)
    // Exactly at the threshold.
    expect(centsFit(MIN_CENTS_PX * FIT_EM * 9, '$2,394.55')).toBe(true)
    // Not measured yet (or no layout): assume it does not.
    expect(centsFit(0, '$1.00')).toBe(false)
  })
})
