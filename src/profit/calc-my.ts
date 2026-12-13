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
  /**
   * TikTok Shop MY Standard rate card rules (Academy page updated 20 Nov 2026,
   * read 13 Dec 2026): chargeable weight is the higher of actual and L × W × H
   * / 5000, rounded UP to the next whole kg, minimum 1 kg; fees exclude SST;
   * limit 15 kg, any side under 150 cm and L + W + H under 300 cm.
   */
  volumetricDivisor: 5000,
  maxSideCm: 150,
  maxSumCm: 300,
  /**
   * RM per S$. Wise mid-market, read from a copy dated 27 Oct 2026. Editable
   * on screen because it moves.
   */
  myrPerSgd: 3.19,
  /** Sea freight, the Singapore container rate (S$4,000 per 68 CBM). An assumption for Malaysia. */
  freightSgdPerCbm: 4000 / 68,
  /** Net margin the price buttons aim at: the same 35% as the Singapore tab. */
  target: 0.35,
  /** Affiliate commission, the Singapore tab's 17% until Brien sets a Malaysia figure. Editable on screen. */
  affiliate: 0.17,
  /** Brien, 13 Dec 2026: the agency running his promos, iStoreISend, takes 10% of each sale. Editable on screen. */
  agency: 0.1,
} as const

/**
 * JD Malaysia warehouse quote Brien pasted on 13 Dec 2026 (MYR, per piece):
 * inbound RM0.54, outbound RM0.97, packaging RM0.85 (corner sponge and bubble
 * wrap, no carton), storage RM1.20 per CBM per day. Sorting, inspection and the
 * October to December peak season charge were not priced in the quote, so they
 * start at 0 and the screen says so.
 */
export const JD_RATES = {
  inbound: 0.54,
  outbound: 0.97,
  packaging: 0.85,
  storagePerCbmDay: 1.2,
  days: 30,
} as const

/** Brien's three painting box sizes from the JD quote (cm). */
export const PAINTING_SIZES: readonly [string, [number, number, number]][] = [
  ['65 × 65', [65, 65, 8]],
  ['65 × 95', [65, 95, 8]],
  ['85 × 125', [85, 125, 8]],
]

export type Warehouse = {
  inbound: number | null
  outbound: number | null
  packaging: number | null
  sorting: number | null
  inspection: number | null
  peak: number | null
  storagePerCbmDay: number | null
  days: number | null
}

export type WarehouseCost = {
  handling: number
  storage: number
  cbm: number
  total: number
}

/** One piece's warehouse cost: handling per piece plus storage for its CBM over the days it sits there. */
export function warehouseCost(w: Warehouse, dims: [number | null, number | null, number | null]): WarehouseCost {
  const [l, wd, h] = dims
  const cbm = l && wd && h && l > 0 && wd > 0 && h > 0 ? (l * wd * h) / 1e6 : 0
  const v = (x: number | null) => (x != null && x > 0 ? x : 0)
  const handling = v(w.inbound) + v(w.outbound) + v(w.packaging) + v(w.sorting) + v(w.inspection) + v(w.peak)
  const storage = v(w.storagePerCbmDay) * cbm * v(w.days)
  return { handling, storage, cbm, total: handling + storage }
}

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
  /** The weight TikTok bills: higher of actual and size weight, up to the next whole kg, at least 1 kg. */
  kg: number
  volumetric: number | null
  /** Over TikTok's Standard size limits (a side of 150 cm or more, or L + W + H of 300 cm or more). */
  oversize: boolean
} {
  const [l, w, h] = dims
  const full = !!(l && w && h && l > 0 && w > 0 && h > 0)
  const volumetric = full ? (l! * w! * h!) / MY_RATES.volumetricDivisor : null
  const raw = Math.max(kg ?? 0, volumetric ?? 0)
  const oversize = full && (Math.max(l!, w!, h!) >= MY_RATES.maxSideCm || l! + w! + h! >= MY_RATES.maxSumCm)
  return { kg: Math.max(1, Math.ceil(raw - 1e-9)), volumetric, oversize }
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
  /** Warehouse (JD) fees per piece, or null when the painting does not go through the warehouse. */
  warehouse: Warehouse | null
  /** Brien, 13 Dec 2026: the carton box for one painting, RM. */
  carton: number | null
  /**
   * Share of orders returned at our cost (0–1). From 7 Dec 2026 the seller pays
   * both ways for change-of-mind returns (TikTok Shop MY notice to Sinaran
   * Kayangan). Each such return costs the shipping both ways with SST, the
   * platform support fee (not refunded) and the carton.
   */
  returns: number | null
  bxp: boolean
  /** Agency commission on each sale, 0–1, or null when no agency runs this promo. */
  agency: number | null
  /** Affiliate commission, 0–1. */
  affiliateRate: number
}

export type MyCosts = {
  /** Supplier cost (+ agent when on), RM. */
  base: number
  freight: number
  /** Warehouse handling and storage per piece. */
  packing: number
  warehouse: WarehouseCost | null
  carton: number
  /** Expected cost of returns we pay for, per order. */
  returns: number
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
  oversize: boolean
  estimatedShipping: boolean
  bxp: boolean
  agency: number
  affiliateRate: number
}

export function myCosts(input: MyInput): MyCosts | null {
  if (input.cost == null || !(input.cost > 0) || !(input.myrPerSgd > 0)) return null
  const fx = toMyr(input.currency, input.myrPerSgd)
  const base = input.cost * (1 + (input.agentFee ? 0.05 : 0)) * fx
  const { kg, volumetric, oversize } = chargeableKg(input.kg, input.dims)
  const [l, w, h] = input.dims
  const cbm = l && w && h && l > 0 && w > 0 && h > 0 ? (l * w * h) / 1e6 : 0
  const freight = input.freightOverride != null ? input.freightOverride : cbm * MY_RATES.freightSgdPerCbm * input.myrPerSgd
  const warehouse = input.warehouse ? warehouseCost(input.warehouse, input.dims) : null
  const packing = warehouse?.total ?? 0
  const carton = input.carton ?? 0
  const estimatedShipping = input.shippingOverride == null
  const shippingFee = estimatedShipping ? jntMyFee(kg, input.zone) : input.shippingOverride!
  const sst = shippingFee * MY_RATES.shippingSst
  // TikTok: seller shipping = actual fee incl. SST − platform discount − what the buyer paid.
  const sellerShipping = input.freeShipping ? shippingFee + sst : sst
  const buyerShipping = input.freeShipping ? 0 : shippingFee
  const returns = Math.min(1, Math.max(0, input.returns ?? 0)) * (2 * (shippingFee + sst) + MY_RATES.platformFee + carton)
  const fixed =
    base + freight + packing + carton + returns + sellerShipping + MY_RATES.platformFee + buyerShipping * MY_RATES.transaction
  return {
    base,
    freight,
    packing,
    warehouse,
    carton,
    returns,
    kg,
    volumetric,
    shippingFee,
    sellerShipping,
    buyerShipping,
    fixed,
    bulky: kg > BULKY_KG,
    oversize,
    estimatedShipping,
    bxp: input.bxp,
    agency: input.agency ?? 0,
    affiliateRate: input.affiliateRate,
  }
}

/** The share of the item price TikTok, the agency and (when one sells) an affiliate take. */
export function myRate(c: Pick<MyCosts, 'bxp' | 'agency' | 'affiliateRate'>, affiliate: boolean): number {
  return (
    (c.bxp ? MY_RATES.commissionBxp + MY_RATES.bxp : MY_RATES.commissionNonBxp) +
    MY_RATES.transaction +
    c.agency +
    (affiliate ? c.affiliateRate : 0)
  )
}

export type MyBreakdown = {
  commission: number
  bxp: number
  transaction: number
  platform: number
  agency: number
  affiliate: number
  net: number
}

export function myBreakdown(price: number, c: MyCosts, affiliate: boolean): MyBreakdown {
  const commission = price * (c.bxp ? MY_RATES.commissionBxp : MY_RATES.commissionNonBxp)
  const bxpFee = c.bxp ? price * MY_RATES.bxp : 0
  const transaction = (price + c.buyerShipping) * MY_RATES.transaction
  const agency = price * c.agency
  const aff = affiliate ? price * c.affiliateRate : 0
  const net =
    price -
    commission -
    bxpFee -
    transaction -
    MY_RATES.platformFee -
    agency -
    aff -
    c.base -
    c.freight -
    c.packing -
    c.carton -
    c.returns -
    c.sellerShipping
  return { commission, bxp: bxpFee, transaction, platform: MY_RATES.platformFee, agency, affiliate: aff, net }
}

export function myNet(price: number, c: MyCosts, affiliate: boolean): number {
  return myBreakdown(price, c, affiliate).net
}

/** The exact price for net margin `margin`; null when fees leave no room for it. */
export function myExactPrice(c: MyCosts, margin: number, affiliate: boolean): number | null {
  const d = 1 - myRate(c, affiliate) - margin
  return d > 0 ? c.fixed / d : null
}

/** Rounded UP to the next whole ringgit, so the margin is never under the mark. */
export function myListPrice(c: MyCosts, margin: number, affiliate: boolean): number | null {
  const p = myExactPrice(c, margin, affiliate)
  return p == null ? null : Math.ceil(p - 1e-9)
}
