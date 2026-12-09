import { describe, it, expect } from 'vitest'
import type { VariationTotals } from '../lib/api'
import { RATES, netProfit, toSgd, unitCosts } from '../profit/calc'
import { COLUMN_HELP, sgd, skuProfit, skuRow, skuTotals } from './skuSummary'

/** A variation as listingOrders sends it (backend of 9 Dec). Invented figures. */
const V = (over: Partial<VariationTotals>): VariationTotals => ({
  seller_sku: 'A1',
  variation: 'A1 Mug',
  units: 3,
  unsold_units: 3,
  revenue: 32.5,
  price: '10',
  key: 'S1',
  ordered_units: 6,
  ordered_value: 62.5,
  sold_units: 3,
  sold_value: 32.5,
  cancelled_units: 2,
  cancelled_value: 20,
  unpaid_units: 1,
  unpaid_value: 10,
  refunded_units: 1,
  refunded_value: 10,
  at_risk_units: 0,
  at_risk_value: 0,
  held_units: 0,
  held_value: 0,
  unknown_units: 0,
  unknown_value: 0,
  sold_prices: [
    [10, 2],
    [12.5, 1],
  ],
  unit_cost: 2,
  unit_cost_currency: 'USD',
  ...over,
})

describe('per-SKU summary: the quantities', () => {
  it('gross, cancelled (not counting awaiting payment), returned, pending and net reconcile', () => {
    const r = skuRow(V({}))
    expect([r.gross, r.cancelled, r.returned, r.pending, r.net]).toEqual([6, 1, 1, 1, 3])
    expect(r.cancelled + r.returned + r.pending + r.net).toBe(r.gross)
    expect(r.revenue).toBe(32.5)
    expect(r.price).toBeCloseTo(32.5 / 3, 10)
  })

  it('a backend that predates the tally still reads: gross is sold + unsold', () => {
    const r = skuRow({
      seller_sku: 'B1',
      variation: 'B1',
      units: 4,
      unsold_units: 2,
      revenue: 40,
      price: '10',
    })
    expect([r.gross, r.cancelled, r.returned, r.net, r.revenue]).toEqual([6, 2, 0, 4, 40])
    expect(r.profit).toBeNull()
    expect(r.key).toBe('B1')
  })
})

describe('per-SKU summary: cost converted with the Profit tab’s one rate source', () => {
  it.each([
    ['USD', 2, 2 * RATES.fx],
    ['CNY', 5.2, 5.2 / RATES.cnyPerSgd],
    ['SGD', 3.5, 3.5],
    // Anything else is SGD, as the backend's costCurrency_ reads it.
    ['', 4, 4],
  ])('%s %s → S$%s, the same figure toSgd gives', (cur, cost, want) => {
    const r = skuRow(V({ unit_cost: cost, unit_cost_currency: cur }))
    expect(r.cost).toBeCloseTo(want, 10)
    expect(r.cost).toBeCloseTo(cost * toSgd((cur || 'SGD') as 'USD' | 'SGD' | 'CNY'), 10)
  })

  it('the base cost matches unitCosts().base, so Profit tab and Orders agree on the agent', () => {
    for (const currency of ['USD', 'SGD', 'CNY'] as const) {
      const tab = unitCosts({
        cost: 7,
        currency,
        cbm: 0,
        kg: 1,
        delivery: 'jnt',
        freeDelivery: true,
      })!
      // Freight 0 (no CBM) and delivery 0 (free): the Profit tab's total is the base.
      expect(tab.total).toBeCloseTo(tab.base, 10)
      const units = 1
      expect(skuProfit([[50, units]], 7, currency)).toBeCloseTo(netProfit(50, tab.total, false), 10)
    }
  })

  it('no cost typed: cost null, profit null ("no cost"), never a profit equal to revenue', () => {
    const r = skuRow(V({ unit_cost: null, unit_cost_currency: '' }))
    expect(r.cost).toBeNull()
    expect(r.profit).toBeNull()
  })

  it('no cost typed and nothing net sold: still "no cost", not a profit of 0.00', () => {
    const r = skuRow(V({ unit_cost: null, unit_cost_currency: '', sold_units: 0, sold_value: 0, sold_prices: [] }))
    expect(r.cost).toBeNull()
    expect(r.profit).toBeNull()
    // Nothing sold, so it is not "left out" of the totals' profit.
    expect(skuTotals([r]).uncosted).toBe(0)
    expect(skuTotals([r]).profit).toBe(0)
  })
})

describe('per-SKU profit equals the Profit tab’s formula on the same input', () => {
  it('each net unit at its own price, host (no affiliate), cost + 5% agent', () => {
    const base = 2 * (1 + RATES.agent) * RATES.fx
    const want = 2 * netProfit(10, base, false) + netProfit(12.5, base, false)
    expect(skuRow(V({})).profit).toBeCloseTo(Math.round(want * 100) / 100, 10)
  })

  it('the cashback cap is per unit: two units at S$700 are not one at S$1,400', () => {
    const cost = 100
    const perUnit = 2 * netProfit(700, cost * (1 + RATES.agent), false)
    expect(skuProfit([[700, 2]], cost, 'SGD')).toBeCloseTo(perUnit, 10)
    expect(skuProfit([[700, 2]], cost, 'SGD')).not.toBeCloseTo(netProfit(1400, 2 * cost * (1 + RATES.agent), false), 2)
  })

  it('an older backend with no prices takes the average price', () => {
    const r = skuRow(V({ sold_prices: undefined }))
    const base = 2 * (1 + RATES.agent) * RATES.fx
    expect(r.profit).toBeCloseTo(Math.round(3 * netProfit(32.5 / 3, base, false) * 100) / 100, 10)
  })

  it('a loss is negative and shown with a minus', () => {
    const r = skuRow(V({ unit_cost: 100, unit_cost_currency: 'SGD' }))
    expect(r.profit!).toBeLessThan(0)
    expect(sgd(r.profit)).toMatch(/^−S\$/)
  })
})

describe('per-SKU summary: the totals line', () => {
  it('sums, average price, cost of the net units, and profit over the costed SKUs with the rest named', () => {
    const rows = [
      skuRow(V({})),
      skuRow(
        V({
          key: 'S2',
          seller_sku: 'A2',
          unit_cost: null,
          unit_cost_currency: '',
          sold_prices: [[20, 1]],
          ordered_units: 1,
          sold_units: 1,
          sold_value: 20,
          cancelled_units: 0,
          unpaid_units: 0,
          refunded_units: 0,
        }),
      ),
    ]
    const t = skuTotals(rows)
    expect([t.gross, t.cancelled, t.returned, t.pending, t.net]).toEqual([7, 1, 1, 1, 4])
    expect(t.revenue).toBe(52.5)
    expect(t.price).toBeCloseTo(52.5 / 4, 10)
    expect(t.cost).toBeCloseTo(3 * 2 * RATES.fx, 2)
    expect(t.uncosted).toBe(1)
    expect(t.profit).toBe(rows[0]!.profit)
  })

  it('nothing costed and something sold: profit is unknown, not zero', () => {
    const t = skuTotals([skuRow(V({ unit_cost: null }))])
    expect(t.profit).toBeNull()
    expect(t.cost).toBeNull()
  })
})

describe('the column help', () => {
  it('names every column once and reads its rates from RATES', () => {
    expect(COLUMN_HELP.map((c) => c.key)).toEqual(['cost', 'gross', 'cxl', 'net', 'price', 'revenue', 'profit'])
    expect(COLUMN_HELP[0]!.help).toContain(`S$${RATES.fx.toFixed(2)}`)
    expect(COLUMN_HELP[0]!.help).toContain(`CN¥${RATES.cnyPerSgd.toFixed(2)}`)
    expect(COLUMN_HELP[6]!.help).toContain('7.085%')
    expect(COLUMN_HELP[6]!.help).toContain('before freight and delivery')
    expect(COLUMN_HELP[0]!.help).toContain('total cost')
  })
})
