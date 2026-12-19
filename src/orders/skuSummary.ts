import type { VariationTotals } from '../lib/api'
import { RATES, baseCost, costToSgd, netProfit } from '../profit/calc'
import { tallyOf } from './tally'

/**
 * The per-SKU summary under an opened listing (Brien, 9 Dec: "cost (expressed
 * in SGD), total qty sold, cancelled | returned qty, net qty sold, price per
 * unit, revenue (SGD), profit ... this actually gives a very good summary").
 *
 * Pure, so every figure is a function with a test rather than arithmetic in
 * JSX. The money is converted with the Profit tab's own functions (calc.ts:
 * costToSgd, baseCost, netProfit), so a rate or fee changed there changes this
 * screen in the same step — there is no second copy of any rate.
 *
 *   cost       the unit cost typed on the variation, in S$ (costToSgd)
 *   gross      every unit a buyer put in a basket (ordered_units)
 *   cancelled  cancelled by buyer or seller; NOT the ones awaiting payment,
 *              which are not cancellations (the screen's existing rule)
 *   returned   refunded units (Returns tab)
 *   pending    awaiting payment, returning, on hold or unrecognised: neither
 *              lost nor kept yet. gross = cancelled + returned + pending + net
 *   net        sold_units: the number a factory is paid on
 *   revenue    sold_value: what buyers paid for the net units, S$
 *   price      revenue / net
 *   profit     the Profit tab's "we host" net profit, per net unit at the price
 *              it actually sold for (the cashback cap is per item), against
 *              the supplier cost plus the 5% agent. Freight and delivery are
 *              not recorded per variation, so they are not in it.
 */
export interface SkuRow {
  key: string
  sku: string
  variation: string
  /** S$ per unit, or null when no cost is typed. */
  cost: number | null
  /** The cost as typed, e.g. "US$2.00", for the tooltip; '' when none. */
  costTyped: string
  gross: number
  cancelled: number
  returned: number
  pending: number
  net: number
  revenue: number
  /** S$ per net unit, or null when nothing is net sold. */
  price: number | null
  /** S$, or null when no cost is typed ("no cost", whether or not anything sold). */
  profit: number | null
}

export interface SkuTotals {
  /**
   * What the NET UNITS cost, S$ (unit cost × net, summed): not a unit cost,
   * so the screen labels it "total cost". Leaves out the uncosted SKUs.
   */
  cost: number | null
  /** SKUs with net sales and no cost: their profit is missing from `profit`. */
  uncosted: number
  gross: number
  cancelled: number
  returned: number
  pending: number
  net: number
  revenue: number
  price: number | null
  profit: number | null
}

const SYMBOL: Record<string, string> = { SGD: 'S$', USD: 'US$', CNY: 'CN¥' }

function currencyOf(c: string | undefined): 'SGD' | 'USD' | 'CNY' {
  const up = String(c || 'SGD').toUpperCase()
  return up === 'USD' || up === 'CNY' ? up : 'SGD'
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Net profit on the net-sold units, the Profit tab's formula, per unit at its own price. */
export function skuProfit(
  soldPrices: readonly (readonly [number, number])[],
  unitCost: number,
  currency: string | undefined,
): number {
  const base = baseCost(unitCost, currencyOf(currency))
  return soldPrices.reduce((sum, [price, units]) => sum + units * netProfit(price, base, false), 0)
}

export function skuRow(v: VariationTotals): SkuRow {
  const t = tallyOf(v)
  const unpaid = typeof v.unpaid_units === 'number' ? v.unpaid_units : 0
  // A backend older than the tally sends only units and unsold_units; a zero
  // in a tally that IS sent is a real zero, never a cue to fall back.
  const tallied = typeof v.ordered_units === 'number'
  const net = tallied ? t.sold_units : v.units || 0
  const revenue = tallied ? t.sold_value : v.revenue || 0
  const gross = tallied ? t.ordered_units : net + (v.unsold_units || 0)
  const cancelled = Math.max(0, (tallied ? t.cancelled_units : v.unsold_units || 0) - unpaid)
  const returned = t.refunded_units
  const pending = Math.max(0, gross - cancelled - returned - net)
  const hasCost = typeof v.unit_cost === 'number' && Number.isFinite(v.unit_cost)
  const cur = currencyOf(v.unit_cost_currency)
  // Units by price, from the backend; an older one sends none, and then every
  // net unit is taken at the average price (exact unless prices differed).
  const prices: [number, number][] =
    v.sold_prices && v.sold_prices.length ? v.sold_prices.map(([p, u]) => [p, u]) : net ? [[revenue / net, net]] : []
  return {
    key: v.key || v.seller_sku || v.variation,
    sku: v.seller_sku,
    variation: v.variation,
    cost: hasCost ? costToSgd(v.unit_cost as number, cur) : null,
    costTyped: hasCost ? `${SYMBOL[cur]}${(v.unit_cost as number).toFixed(2)}` : '',
    gross,
    cancelled,
    returned,
    pending,
    net,
    revenue: r2(revenue),
    price: net ? revenue / net : null,
    profit: hasCost ? r2(skuProfit(prices, v.unit_cost as number, cur)) : null,
  }
}

/**
 * The rows with anything cancelled or returned first (Brien, 10 Dec: easy to
 * spot), then the rest; each group keeps the order it came in.
 */
export function lostFirst(rows: readonly SkuRow[]): SkuRow[] {
  const lost = (r: SkuRow) => r.cancelled > 0 || r.returned > 0
  return [...rows.filter(lost), ...rows.filter((r) => !lost(r))]
}

/** The listing's totals line: sums, the average price, and profit over the costed SKUs. */
export function skuTotals(rows: SkuRow[]): SkuTotals {
  const sum = (f: (r: SkuRow) => number) => rows.reduce((n, r) => n + f(r), 0)
  const net = sum((r) => r.net)
  const revenue = r2(sum((r) => r.revenue))
  const costed = rows.filter((r) => r.cost !== null)
  const uncosted = rows.filter((r) => r.cost === null && r.net > 0).length
  return {
    cost: costed.length ? r2(costed.reduce((n, r) => n + (r.cost as number) * r.net, 0)) : null,
    uncosted,
    gross: sum((r) => r.gross),
    cancelled: sum((r) => r.cancelled),
    returned: sum((r) => r.returned),
    pending: sum((r) => r.pending),
    net,
    revenue,
    price: net ? revenue / net : null,
    profit: costed.length || !uncosted ? r2(sum((r) => r.profit ?? 0)) : null,
  }
}

/** "S$12.50"; "—" for null. */
export function sgd(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—'
  const s = Math.abs(n).toLocaleString('en-SG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${n < 0 ? '−' : ''}S$${s}`
}

/**
 * Said on screen under the table and the cards, not only in a tooltip
 * (review, 9 Dec): phones have no hover, and without it the figure reads as
 * the Profit tab's, which takes freight and delivery off.
 */
export const FREIGHT_NOTE =
  'Profit is before freight and delivery: they are not recorded per variation, so this reads higher than the Profit tab for the same product.'

const pct = (x: number) => `${+(x * 100).toFixed(3)}%`

/** What each column means, for the header tooltips and the legend. One list, so they cannot differ; rates read from RATES each time a help text is read, so the sheet's rates show once they arrive. */
export const COLUMN_HELP: {
  key: string
  label: string
  short: string
  help: string
}[] = [
  {
    key: 'cost',
    label: 'Cost (S$)',
    short: 'Cost',
    get help() {
      return `Unit cost typed on the variation, converted to S$ at the Profit tab’s rates (US$1 = S$${RATES.fx.toFixed(2)}, S$1 = CN¥${RATES.cnyPerSgd.toFixed(2)}). “no cost” when none was typed. On the Total line it is the total cost: unit cost × net units, added up over the SKUs that have a cost.`
    },
  },
  {
    key: 'gross',
    label: 'Total sold',
    short: 'Total',
    help: 'Every unit buyers ordered in this window, before cancellations and returns.',
  },
  {
    key: 'cxl',
    label: 'Cancelled | Returned',
    short: 'Cxl | Ret',
    help: 'Units cancelled (by buyer or seller), then units refunded. Orders still awaiting payment are not cancellations: they show as “pending” under Net.',
  },
  {
    key: 'net',
    label: 'Net sold',
    short: 'Net',
    help: 'Units kept: what the factory is paid on. Total − cancelled − returned − pending (awaiting payment, returning, on hold).',
  },
  {
    key: 'price',
    label: 'Price / unit',
    short: 'Price',
    help: 'Average price buyers paid per net unit, S$ (revenue ÷ net).',
  },
  {
    key: 'revenue',
    label: 'Revenue (S$)',
    short: 'Revenue',
    help: 'What buyers paid for the net units, S$, GST included.',
  },
  {
    key: 'profit',
    label: 'Profit* (S$)',
    short: 'Profit',
    get help() {
      return `As the Profit tab works it out when we host: price less ${pct(RATES.gst)} GST, commission ${pct(RATES.commission)}, LIVE Xtra ${pct(RATES.liveXtra)}, transaction ${pct(RATES.transaction)}, cashback ${pct(RATES.cashback)} (cap S$${RATES.cashbackCap}), and the cost plus ${pct(RATES.agent)} agent; each unit at the price it sold for. ${FREIGHT_NOTE}`
    },
  },
]
