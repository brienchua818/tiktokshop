/**
 * Line-by-line breakdown of one sale, for the "Show breakdown" view on the
 * Profit tab (Brien, 13 Dec 2026: "I would like this breakdown for each
 * calculation avail as a dropdown or thru a click on the profit calculator
 * page so I can analyse it with different products").
 *
 * Every line is taken off the selling price, and the lines are built from the
 * same terms as netProfit (Singapore) and myBreakdown (Malaysia), so
 * price − every line = the net the calculator shows. breakdown.test.ts checks
 * that to the cent for both markets.
 */
import { RATES, bulkyFee, costToSgd, jntFee, type CostInput, type Costs } from './calc'
import { MY_RATES, myFees, toMyr, type MyCosts, type MyInput } from './calc-my'

export type BreakLine = {
  label: string
  /** How the figure is worked out, in a few words. */
  note?: string
  /** Taken off the price (positive), in the market's money. */
  amount: number
  kind: 'fee' | 'cost'
}

export type PriceBreakdown = {
  price: number
  lines: BreakLine[]
  /** price − every line. */
  net: number
}

const rate = (v: number) => `${+(v * 100).toFixed(3)}%`
const two = (v: number) => v.toFixed(2)
const cbmText = (cbm: number) => `${+cbm.toFixed(4)} CBM`
const CUR = { USD: 'US$', SGD: 'S$', CNY: 'CN¥', MYR: 'RM' } as const

function finish(price: number, lines: BreakLine[]): PriceBreakdown {
  const kept = lines.filter((l) => Math.abs(l.amount) > 1e-9)
  return { price, lines: kept, net: price - kept.reduce((s, l) => s + l.amount, 0) }
}

/** One Singapore sale at `price`, for these inputs and their unitCosts. */
export function sgBreakdown(price: number, input: CostInput, c: Costs, affiliate: boolean): PriceBreakdown {
  const product = input.cost != null ? costToSgd(input.cost, input.currency) : c.base
  const cashback = Math.min(price * RATES.cashback, RATES.cashbackCap)
  const fx = input.currency === 'USD' ? `× ${RATES.fx}` : input.currency === 'CNY' ? `÷ ${RATES.cnyPerSgd}` : ''
  let delivery: string
  if (input.freeDelivery) delivery = 'free delivery: none for us'
  else if (input.deliveryOverride != null) delivery = 'your figure'
  else if (input.delivery === 'bulky') delivery = `bulky, ${cbmText(c.cbm)} band (S$${bulkyFee(c.cbm)})`
  else delivery = `J&T standard, ${input.kg ?? 0} kg (S$${two(jntFee(input.kg))})`
  return finish(price, [
    { label: `Output GST ${rate(RATES.gst)}`, note: 'inside the price', amount: price - price / (1 + RATES.gst), kind: 'fee' },
    { label: `TikTok commission ${rate(RATES.commission)}`, amount: price * RATES.commission, kind: 'fee' },
    { label: `LIVE Xtra ${rate(RATES.liveXtra)}`, amount: price * RATES.liveXtra, kind: 'fee' },
    { label: `Transaction fee ${rate(RATES.transaction)}`, amount: price * RATES.transaction, kind: 'fee' },
    {
      label: `BXP cashback ${rate(RATES.cashback)}`,
      note: cashback >= RATES.cashbackCap ? `capped at S$${RATES.cashbackCap}` : undefined,
      amount: cashback,
      kind: 'fee',
    },
    ...(affiliate ? [{ label: `Affiliate ${rate(RATES.affiliate)}`, amount: price * RATES.affiliate, kind: 'fee' as const }] : []),
    {
      label: 'Product',
      note: input.cost != null ? `${CUR[input.currency]}${input.cost} ${fx}`.trim() : undefined,
      amount: product,
      kind: 'cost',
    },
    { label: `Agent fee ${rate(RATES.agent)}`, note: 'on the supplier cost', amount: c.base - product, kind: 'cost' },
    {
      label: 'Freight',
      note: input.freightOverride != null ? 'your figure' : `${cbmText(c.cbm)} × S$${two(RATES.freightPerCbm)} per CBM`,
      amount: c.freight,
      kind: 'cost',
    },
    { label: 'Delivery', note: delivery, amount: c.delivery, kind: 'cost' },
  ])
}

const cbmOf = ([l, w, h]: MyInput['dims']) => (l && w && h && l > 0 && w > 0 && h > 0 ? (l * w * h) / 1e6 : 0)

/** One Malaysia sale at `price`, for these inputs and their myCosts. */
export function myPriceBreakdown(price: number, input: MyInput, c: MyCosts, affiliate = false): PriceBreakdown {
  const f = myFees(c)
  const fx = toMyr(input.currency, input.myrPerSgd)
  const product = input.cost != null ? input.cost * fx : c.base
  const cnyRm = toMyr('CNY', input.myrPerSgd)
  const tax = c.sst ? ', with SST' : ''
  return finish(price, [
    { label: `TikTok commission ${rate(c.bxp ? f.commissionBxp : f.commissionNonBxp)}`, amount: price * (c.bxp ? f.commissionBxp : f.commissionNonBxp), kind: 'fee' },
    ...(c.bxp ? [{ label: `Bonus Extra Programme ${rate(f.bxp)}`, amount: price * f.bxp, kind: 'fee' as const }] : []),
    {
      label: `Transaction fee ${rate(f.transaction)}`,
      note: c.buyerShipping > 0 ? `on the price + RM${two(c.buyerShipping)} buyer's shipping` : undefined,
      amount: (price + c.buyerShipping) * f.transaction,
      kind: 'fee',
    },
    { label: 'Platform support fee', note: 'per order', amount: f.platformFee, kind: 'fee' },
    { label: `Isis ${rate(c.agency)}`, amount: price * c.agency, kind: 'fee' },
    ...(affiliate ? [{ label: `Affiliate ${rate(c.affiliateRate)}`, amount: price * c.affiliateRate, kind: 'fee' as const }] : []),
    {
      label: 'Item',
      note: input.cost != null && input.currency !== 'MYR' ? `${CUR[input.currency]}${input.cost} × ${+fx.toFixed(4)}` : undefined,
      amount: product,
      kind: 'cost',
    },
    { label: `Agent fee ${rate(MY_RATES.agent)}`, note: 'on the supplier cost', amount: c.base - product, kind: 'cost' },
    {
      label: 'Freight',
      note:
        input.freightOverride != null
          ? 'your figure'
          : `${cbmText(cbmOf(input.dims))} × CN¥${MY_RATES.freightCnyPerCbm} (RM${two(MY_RATES.freightCnyPerCbm * cnyRm)} per CBM)`,
      amount: c.freight,
      kind: 'cost',
    },
    { label: 'Import duty + sales tax', amount: c.importTax, kind: 'cost' },
    { label: 'Carton + padding', note: c.warehouse && c.sst ? 'with SST' : undefined, amount: c.carton, kind: 'cost' },
    { label: 'JD warehouse', note: `in, out and storage${tax}`, amount: c.packing, kind: 'cost' },
    {
      label: 'Shipping we pay',
      note: c.buyerShipping > 0 ? 'SST on the shipping fee' : `free shipping, ${c.kg} kg${tax}`,
      amount: c.sellerShipping,
      kind: 'cost',
    },
    { label: 'Returns we pay for', note: 'expected, per order', amount: c.returns, kind: 'cost' },
  ])
}

/**
 * The breakdown in whole cents that still adds up: each line rounded, the net
 * rounded as the calculator shows it, and any cent left over by rounding put
 * on the biggest line, so price − lines = net exactly on screen.
 */
export function inCents(b: PriceBreakdown): PriceBreakdown {
  const c = (v: number) => Math.round(v * 100)
  const price = c(b.price)
  const net = c(b.net)
  const lines = b.lines.map((l) => ({ ...l, amount: c(l.amount) }))
  const gap = price - net - lines.reduce((s, l) => s + l.amount, 0)
  if (gap !== 0 && lines.length) {
    const big = lines.reduce((m, l, i) => (Math.abs(l.amount) > Math.abs(lines[m]!.amount) ? i : m), 0)
    lines[big]!.amount += gap
  }
  return { price: price / 100, net: net / 100, lines: lines.map((l) => ({ ...l, amount: l.amount / 100 })) }
}
