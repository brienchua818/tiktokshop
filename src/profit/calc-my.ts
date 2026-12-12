/**
 * Sinaran Kayangan: TikTok Shop Malaysia profit maths for wall art.
 *
 * Brien, 12 Dec 2026: "start building within this calculator another
 * component ... for my TikTok Malaysia side business. Sinaran Kayangan. Use
 * J&T Malaysia rates and TikTok commission rates for Malaysia. My category is
 * wall art ... 5kg as a default shipping weight."
 *
 * Every TikTok rate below is SST inclusive, as TikTok quotes it, and was read
 * on 12 Dec 2026. Where a figure could not be confirmed from TikTok itself it
 * says so, and the screen labels it as an estimate. Pure functions only: no
 * network, no storage.
 */

import { toSgd } from './calc'

export const MY_RATES = {
  /**
   * Commission, Lifestyle > Home Supplies > Home Decor (wall art has no rate of
   * its own; Home Decor is the closest category), Marketplace seller, from
   * 31 Oct 2026. TikTok Shop MY Academy, "Commission Fee & Seller Fees
   * Calculations", page updated 16 Oct 2026. Base: item price less seller
   * discount; shipping excluded.
   */
  commissionNonBxp: 0.1404,
  commissionBxp: 0.1134,
  /** Bonus Extra Programme (BXP) fee, same Academy page's worked example. */
  bxp: 0.0486,
  /**
   * Transaction fee from 5 Sep 2026 (3.5% + 8% SST); TikTok PayLater orders pay
   * 4.86%. Base: item price less seller discount PLUS the shipping the buyer
   * pays. Academy, "Transaction Fee".
   */
  transaction: 0.0378,
  /**
   * Platform support fee per delivered order: RM0.50 in TikTok's example,
   * RM0.54 with 8% SST (Inseller, Jul 2026; tokfees, Jul 2026). Not confirmed on
   * TikTok's own page with SST.
   */
  platformFee: 0.54,
  /** 6% service tax on the actual shipping fee, charged to sellers from 7 Sep 2026. */
  shippingSst: 0.06,
  /** Volumetric weight: L × W × H (cm) / 5000, TikTok MY platform shipping guide. */
  volumetricDivisor: 5000,
  /**
   * RM per S$. Wise mid-market, read from a copy dated 27 Oct 2026. Editable
   * on screen because it moves.
   */
  myrPerSgd: 3.19,
  /** Sea freight, the Singapore container rate (S$4,000 per 68 CBM). An assumption for Malaysia. */
  freightSgdPerCbm: 4000 / 68,
  /** Net margin the price buttons aim at: the same 35% as the Singapore tab. */
  target: 0.35,
  /** Affiliate commission, the Singapore tab's 17% until Brien sets a Malaysia figure. */
  affiliate: 0.17,
} as const

export type Zone = 'west' | 'westEast' | 'east'

export const ZONES: readonly [Zone, string][] = [
  ['west', 'Peninsular'],
  ['westEast', 'To Sabah / Sarawak'],
  ['east', 'Within East'],
]

/**
 * J&T Express Malaysia counter rates, RM, as published by EasyParcel (article
 * "How Much Does It Cost to Ship with J&T by Weight", modified 7 Oct 2026) and
 * SellerShipment (checked 16 Nov 2026). NOT TikTok Shop's own rate card: that
 * sits in an Excel file on the Academy that could not be opened. Treated as
 * the fee before SST, so the estimate errs high.
 */
export function jntMyFee(kg: number, zone: Zone): number {
  const w = Math.max(0.01, kg)
  if (zone === 'west') {
    // Up to 3 kg RM10.00 (top of the RM6.99–10 range), 4 kg RM11.66, 5 kg RM12.72, 6 kg RM13.78: +RM1.06 a kg.
    if (w <= 3) return 10
    return +(11.66 + (Math.ceil(w - 1e-9) - 4) * 1.06).toFixed(2)
  }
  // East Malaysia is priced per 0.5 kg: RM6.36 a step after the first kilo.
  const first = zone === 'east' ? 16.96 : 15.9
  if (w <= 1) return first
  return +(first + Math.ceil((w - 1) / 0.5 - 1e-9) * 6.36).toFixed(2)
}

/** TikTok Shop MY moves parcels over 15 kg to its Bulky rate card, which is not modelled here. */
export const BULKY_KG = 15

export function chargeableKg(kg: number | null, dims: [number | null, number | null, number | null]): {
  kg: number
  volumetric: number | null
} {
  const [l, w, h] = dims
  const volumetric = l && w && h && l > 0 && w > 0 && h > 0 ? (l * w * h) / MY_RATES.volumetricDivisor : null
  return { kg: Math.max(kg ?? 0, volumetric ?? 0), volumetric }
}

export type MyCurrency = 'CNY' | 'USD' | 'SGD' | 'MYR'

/** RM per one unit of `currency`, through the Singapore tab's own S$ rates. */
export function toMyr(currency: MyCurrency, myrPerSgd: number): number {
  return currency === 'MYR' ? 1 : toSgd(currency) * myrPerSgd
}

export type MyInput = {
  cost: number | null
  currency: MyCurrency
  agentFee: boolean
  myrPerSgd: number
  kg: number | null
  dims: [number | null, number | null, number | null]
  zone: Zone
  /** We pay the shipping (free shipping to the buyer). */
  freeShipping: boolean
  /** RM, before SST; replaces the J&T estimate. */
  shippingOverride: number | null
  /** RM per piece; replaces the CBM estimate. */
  freightOverride: number | null
  /** Packing or 3PL fee per order, RM. */
  packing: number | null
  bxp: boolean
}

export type MyCosts = {
  /** Supplier cost (+ agent when on), RM. */
  base: number
  freight: number
  packing: number
  /** Chargeable weight and the shipping fee before SST, whoever pays it. */
  kg: number
  volumetric: number | null
  shippingFee: number
  /** What the seller pays TikTok for shipping, SST included. */
  sellerShipping: number
  /** What the buyer pays for shipping (0 when we offer free shipping). */
  buyerShipping: number
  /** Everything except the percentage fees: what one order must cover. */
  fixed: number
  bulky: boolean
  estimatedShipping: boolean
}

export function myCosts(input: MyInput): MyCosts | null {
  if (input.cost == null || !(input.cost > 0) || !(input.myrPerSgd > 0)) return null
  const fx = toMyr(input.currency, input.myrPerSgd)
  const base = input.cost * (1 + (input.agentFee ? 0.05 : 0)) * fx
  const { kg, volumetric } = chargeableKg(input.kg, input.dims)
  const [l, w, h] = input.dims
  const cbm = l && w && h && l > 0 && w > 0 && h > 0 ? (l * w * h) / 1e6 : 0
  const freight = input.freightOverride != null ? input.freightOverride : cbm * MY_RATES.freightSgdPerCbm * input.myrPerSgd
  const packing = input.packing ?? 0
  const estimatedShipping = input.shippingOverride == null
  const shippingFee = estimatedShipping ? jntMyFee(kg, input.zone) : input.shippingOverride!
  const sst = shippingFee * MY_RATES.shippingSst
  // TikTok: seller shipping = actual fee incl. SST − platform discount − what the buyer paid.
  const sellerShipping = input.freeShipping ? shippingFee + sst : sst
  const buyerShipping = input.freeShipping ? 0 : shippingFee
  const fixed = base + freight + packing + sellerShipping + MY_RATES.platformFee + buyerShipping * MY_RATES.transaction
  return {
    base,
    freight,
    packing,
    kg,
    volumetric,
    shippingFee,
    sellerShipping,
    buyerShipping,
    fixed,
    bulky: kg > BULKY_KG,
    estimatedShipping,
  }
}

/** The share of the item price TikTok (and an affiliate) take. */
export function myRate(bxp: boolean, affiliate: boolean): number {
  return (
    (bxp ? MY_RATES.commissionBxp + MY_RATES.bxp : MY_RATES.commissionNonBxp) +
    MY_RATES.transaction +
    (affiliate ? MY_RATES.affiliate : 0)
  )
}

export type MyBreakdown = {
  commission: number
  bxp: number
  transaction: number
  platform: number
  affiliate: number
  net: number
}

export function myBreakdown(price: number, c: MyCosts, bxp: boolean, affiliate: boolean): MyBreakdown {
  const commission = price * (bxp ? MY_RATES.commissionBxp : MY_RATES.commissionNonBxp)
  const bxpFee = bxp ? price * MY_RATES.bxp : 0
  const transaction = (price + c.buyerShipping) * MY_RATES.transaction
  const aff = affiliate ? price * MY_RATES.affiliate : 0
  const net = price - commission - bxpFee - transaction - MY_RATES.platformFee - aff - c.base - c.freight - c.packing - c.sellerShipping
  return { commission, bxp: bxpFee, transaction, platform: MY_RATES.platformFee, affiliate: aff, net }
}

export function myNet(price: number, c: MyCosts, bxp: boolean, affiliate: boolean): number {
  return myBreakdown(price, c, bxp, affiliate).net
}

/** The exact price for net margin `margin`; null when fees leave no room for it. */
export function myExactPrice(c: MyCosts, margin: number, bxp: boolean, affiliate: boolean): number | null {
  const d = 1 - myRate(bxp, affiliate) - margin
  return d > 0 ? c.fixed / d : null
}

/** Rounded UP to the next whole ringgit, so the margin is never under the mark. */
export function myListPrice(c: MyCosts, margin: number, bxp: boolean, affiliate: boolean): number | null {
  const p = myExactPrice(c, margin, bxp, affiliate)
  return p == null ? null : Math.ceil(p - 1e-9)
}
