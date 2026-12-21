/**
 * The India livestream profit maths, as the QUICK PRICE tab of the
 * "India Livestream Profit Calculator" Google Sheet does it.
 *
 * The sheet is the MASTER for every rate (owner decision, 19 Dec 2026): its
 * Settings tab holds them, the backend reads them by label (Rates.gs, action
 * `rates`), and src/profit/rates.ts puts the current answer into `RATES`
 * below. DEFAULT_RATES is today's figures, used until that answer arrives
 * and whenever it cannot. Checked against the sheet on 1 Dec 2026 with six
 * products (see calc.test.ts), to the cent.
 *
 * No network, no storage here: everything is a pure function of its inputs
 * and of the current rates.
 */

export const DEFAULT_RATES = {
  /** S$ per US$. */
  fx: 1.3,
  /**
   * CN¥ per S$: 1 SGD buys 5.15 CNY, so a CNY cost is amount / 5.15 in S$.
   * Brien, 21 Dec 2026: 5.15 to match the market (was 5.2 from 9 Dec). The
   * sheet's Settings tab (CNY per SGD) is the master; this is the fallback.
   */
  cnyPerSgd: 5.15,
  /** Sourcing agent, on the supplier cost. */
  agent: 0.05,
  /** Sea freight: S$4,000 per 68 CBM container. */
  freightPerCbm: 4000 / 68,
  /** TikTok Shop SG furniture commission, BXP, GST included. */
  commission: 0.07085,
  /** LIVE Xtra: 3% + 9% GST. */
  liveXtra: 0.0327,
  /** Transaction fee, GST included. */
  transaction: 0.0327,
  /** BXP Coins Cashback fee, and its cap per item in S$. */
  cashback: 0.0545,
  cashbackCap: 30,
  /** Affiliate commission, when an affiliate sells. */
  affiliate: 0.17,
  /** Output GST: Sheldon Global is GST registered. */
  gst: 0.09,
  /** Minimum net margin for a price of S$100 and up. Brien, 2 Dec 2026 (later): 35%, furniture included. */
  target: 0.35,
  /** Minimum net margin for a price under S$100. Brien, 2 Dec 2026. */
  targetLow: 0.35,
  /** Bulky furniture delivery we absorb: small below `bulkySmallBelow` CBM, medium below `bulkyMediumBelow`, else large. */
  bulkySmallBelow: 0.4,
  bulkyMediumBelow: 0.8,
  bulkySmall: 30,
  bulkyMedium: 60,
  bulkyLarge: 90,
  /** TikTok Shop SG Standard Delivery (J&T), from 1 Apr 2026, GST included: up to 1, 5, 10, 20 kg, and above 20 kg. */
  jnt1: 2.03,
  jnt5: 2.87,
  jnt10: 3.38,
  jnt20: 5.42,
  jntHeavy: 10.0,
} as const

export type Rates = { -readonly [K in keyof typeof DEFAULT_RATES]: number }
export type RateKey = keyof Rates

/**
 * The rates in force: DEFAULT_RATES until the sheet's answer arrives, then
 * that. Every function in this file reads it at call time, so one setRates()
 * changes the Profit tab, the Prices tab and the Orders screen together.
 */
export const RATES: Rates = { ...DEFAULT_RATES }

/** Puts `next` in force, key by key; a key missing or not a finite number keeps its default. */
export function setRates(next: Partial<Record<RateKey, unknown>> | null | undefined): void {
  for (const k of Object.keys(DEFAULT_RATES) as RateKey[]) {
    const v = next?.[k]
    RATES[k] = typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_RATES[k]
  }
}

/** The J&T weight bands, in kg; each band's fee is a rate (jnt1 … jnt20), jntHeavy above the last. */
const JNT_BANDS: readonly (readonly [number, RateKey])[] = [
  [1, 'jnt1'],
  [5, 'jnt5'],
  [10, 'jnt10'],
  [20, 'jnt20'],
]

/** The J&T card in force: [up to kg, S$]. */
export function jntCard(): [number, number][] {
  return JNT_BANDS.map(([kg, key]) => [kg, RATES[key]])
}

export function jntFee(kg: number | null): number {
  for (const [upTo, fee] of jntCard()) if ((kg ?? 0) <= upTo) return fee
  return RATES.jntHeavy
}

/** Bulky furniture delivery we absorb, by packed CBM: thresholds and fees from the Settings tab. */
export function bulkyFee(cbm: number): number {
  return cbm < RATES.bulkySmallBelow ? RATES.bulkySmall : cbm < RATES.bulkyMediumBelow ? RATES.bulkyMedium : RATES.bulkyLarge
}

export type CostInput = {
  /** Supplier cost per unit, in `currency`. */
  cost: number | null
  currency: 'USD' | 'SGD' | 'CNY'
  /** Packed CBM per unit. Ignored when all three carton sides are given. */
  cbm: number | null
  /** Packed weight per unit, kg. */
  kg: number | null
  delivery: 'jnt' | 'bulky'
  /** Carton sides in cm; all three replace `cbm`. */
  dims?: [number | null, number | null, number | null]
  /** S$ per unit, replacing the standard figure when given. */
  freightOverride?: number | null
  deliveryOverride?: number | null
  /** Brien, 1 Dec 2026: free delivery means we pay none, whatever else is set. */
  freeDelivery?: boolean
  /**
   * Brien, 12 Dec 2026: the 5% agent fee is paid only when the agent sources
   * the buy, so it can be switched off. Absent means on, as before.
   */
  agentFee?: boolean
}

export type Costs = {
  /** Supplier cost plus agent (when the agent fee is on), in S$. */
  base: number
  freight: number
  delivery: number
  /** What one sale has to cover. */
  total: number
  /** The CBM actually used. */
  cbm: number
  /** True when the carton sides replaced the CBM box. */
  fromCarton: boolean
}

/** S$ per one unit of `currency`: 1.3 for US$, 1 / 5.15 for CN¥, 1 for S$. */
export function toSgd(currency: CostInput['currency']): number {
  return currency === 'USD' ? RATES.fx : currency === 'CNY' ? 1 / RATES.cnyPerSgd : 1
}

/**
 * An amount typed in `currency`, in S$. THE conversion: the Profit tab, the
 * Prices tab and the Orders screen's per-SKU cost all go through here, so a
 * rate changed in RATES changes every screen at once.
 */
export function costToSgd(amount: number, currency: CostInput['currency']): number {
  return amount * toSgd(currency)
}

/**
 * Supplier cost plus the sourcing agent, in S$: the `base` of unitCosts.
 * `agent` false leaves the 5% out (Brien, 12 Dec 2026: no agent fee on buys
 * the agent did not source); every caller that does not say keeps it on.
 */
export function baseCost(amount: number, currency: CostInput['currency'], agent = true): number {
  return costToSgd(amount * (1 + (agent ? RATES.agent : 0)), currency)
}

/** The cost of one unit, or null while the inputs cannot give one. */
export function unitCosts(input: CostInput): Costs | null {
  const [l, w, h] = input.dims ?? [null, null, null]
  const fromCarton = !!(l && w && h && l > 0 && w > 0 && h > 0)
  const cbm = fromCarton ? (l! * w! * h!) / 1e6 : input.cbm
  if (input.cost == null || !(input.cost > 0) || cbm == null || !(cbm >= 0)) return null
  const base = baseCost(input.cost, input.currency, input.agentFee !== false)
  const freight = input.freightOverride != null ? input.freightOverride : cbm * RATES.freightPerCbm
  const delivery = input.freeDelivery
    ? 0
    : input.deliveryOverride != null
      ? input.deliveryOverride
      : input.delivery === 'bulky'
        ? bulkyFee(cbm)
        : jntFee(input.kg)
  return { base, freight, delivery, total: base + freight + delivery, cbm, fromCarton }
}

/** Net profit on one sale at `price`, after output GST, TikTok's fees, the capped cashback and, if `affiliate`, 17%. */
export function netProfit(price: number, cost: number, affiliate: boolean): number {
  return (
    price / (1 + RATES.gst) -
    price * (RATES.commission + RATES.liveXtra + RATES.transaction) -
    Math.min(price * RATES.cashback, RATES.cashbackCap) -
    cost -
    (affiliate ? price * RATES.affiliate : 0)
  )
}

/**
 * The exact price at which net margin is `margin`, before rounding; null when
 * no price reaches it (GST and fees grow with the price, so very high margins
 * are impossible).
 */
export function exactPrice(cost: number, margin: number, affiliate: boolean): number | null {
  const g = 1 / (1 + RATES.gst)
  const ded = RATES.commission + RATES.liveXtra + RATES.transaction + (affiliate ? RATES.affiliate : 0)
  const d1 = g - ded - RATES.cashback - margin
  if (d1 > 0) {
    const p = cost / d1
    if (p * RATES.cashback <= RATES.cashbackCap) return p
  }
  const d2 = g - ded - margin
  if (d2 > 0) {
    const p = (cost + RATES.cashbackCap) / d2
    if (p * RATES.cashback > RATES.cashbackCap) return p
  }
  return null
}

const EPS = 1e-9

/**
 * Brien, 30 Nov 2026: S$100 and up round UP to the next price ending in 8;
 * below S$100 to the next .88. Anything above S$99.88 goes to S$108: the
 * sheet's own formula sends S$99.89 to S$99.99 to S$100.88, which breaks the
 * rule (flagged to Brien on 1 Dec 2026).
 */
export function roundUpToEnding(x: number): number {
  if (x > 99.88 + EPS) return Math.max(108, Math.ceil((x - 8) / 10 - EPS) * 10 + 8)
  return +Math.max(0.88, Math.ceil(x - 0.88 - EPS) + 0.88).toFixed(2)
}

/** The rounded price for a margin, as the sheet lists it; null when impossible. */
export function listPrice(cost: number, margin: number, affiliate: boolean): number | null {
  const p = exactPrice(cost, margin, affiliate)
  return p == null ? null : roundUpToEnding(p)
}

/** The margin a price has to make: the under-S$100 margin below S$100, else the S$100-and-up one (both 35% since 2 Dec 2026). */
export function targetFor(price: number): number {
  return price < 100 ? RATES.targetLow : RATES.target
}

/** A rate as a percent, without float noise: 0.35 reads "35%", 0.0327 "3.27%", 0.375 "37.5%". */
export const pctText = (x: number) => `${+(x * 100).toFixed(3)}%`

/**
 * The target as a label, from the sheet's two minimum margins (RATES.target
 * for S$100 and up, RATES.targetLow under S$100). "35%" when they agree.
 * Short: "40%/30%" (S$100-and-up first), for headings. Long: "40% (30% under
 * S$100)", where there is room to say which is which.
 */
export function targetLabel(form: 'short' | 'long' = 'short'): string {
  if (RATES.target === RATES.targetLow) return pctText(RATES.target)
  return form === 'short' ? `${pctText(RATES.target)}/${pctText(RATES.targetLow)}` : `${pctText(RATES.target)} (${pctText(RATES.targetLow)} under S$100)`
}

/** The target a given price is held to, as a label ("30%" for S$28.88 at 40%/30%); with no price, targetLabel(). */
export function targetLabelAt(price: number | null | undefined): string {
  return price == null ? targetLabel() : pctText(targetFor(price))
}

/**
 * The lowest list price that meets the target for its own band: the 35% price if it lands
 * under S$100, otherwise the S$100-and-up price (at least S$108, the first allowed price from S$100).
 * The sheet's Pricelist, LIVE and QUICK PRICE solve it the same way.
 */
export function targetPrice(cost: number, affiliate: boolean): number | null {
  const lo = listPrice(cost, RATES.targetLow, affiliate)
  if (lo != null && lo < 100) return lo
  const hi = listPrice(cost, RATES.target, affiliate)
  return hi == null ? null : Math.max(108, hi)
}

/** The allowed price (….88 below S$100, …8 from S$108) nearest to `x`. */
export function nearestEnding(x: number): number {
  const candidates = [0.88, 99.88]
  const a = Math.floor(x - 0.88) + 0.88
  for (const v of [a, a + 1]) if (v >= 0.88 && v < 100) candidates.push(v)
  const t = Math.floor((x - 8) / 10) * 10 + 8
  for (const v of [t, t + 10, 108]) if (v >= 108) candidates.push(v)
  const best = candidates.reduce((b, v) => (Math.abs(v - x) < Math.abs(b - x) ? v : b))
  return +best.toFixed(2)
}

/** The next allowed price above (`dir` 1) or below (`dir` -1) `p`. */
export function stepEnding(p: number, dir: 1 | -1): number {
  if (dir > 0) {
    if (p < 0.88 - EPS) return 0.88
    if (p < 99.88 - EPS) return +(Math.max(0, Math.floor(p - 0.88 + EPS)) + 1.88).toFixed(2)
    return Math.floor((p - 8) / 10 + EPS) * 10 + 18
  }
  if (p > 108 + EPS) return Math.ceil((p - 8) / 10 - EPS) * 10 - 2
  if (p > 99.88 + EPS) return 99.88
  return +Math.max(0.88, Math.ceil(p - 0.88 - EPS) - 1 + 0.88).toFixed(2)
}

export type Verdict = 'ok' | 'thin' | 'loss'

/** OK at the target margin or more, thin when profitable but under it, loss at or below zero. */
export function verdict(price: number, net: number): Verdict {
  if (net / price >= targetFor(price) - 1e-6) return 'ok'
  return net > 0 ? 'thin' : 'loss'
}
