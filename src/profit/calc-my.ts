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

import { pctText, toSgd } from './calc'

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
  /**
   * Brien, 13 Dec 2026: "Our rate for landed cost for shipping from china to
   * Malaysia is cny 580/cbm of goods. All Inclusive." Charged on the carton.
   */
  freightCnyPerCbm: 580,
  /** TikTok's own fees carry 8% SST; the rates above include it. */
  feeSst: 0.08,
  /** Net margin the price buttons aim at: the same 35% as the Singapore tab. Labels read it through myTargetLabel(). */
  target: 0.35,
  /** Affiliate commission, the Singapore tab's 17% until Brien sets a Malaysia figure. Editable on screen. */
  affiliate: 0.17,
  /** Brien, 13 Dec 2026: Isis (iStoreISend) runs every Malaysia livestream and takes 10% of each sale. Editable on screen. */
  agency: 0.1,
} as const

/**
 * The Malaysia target as a label ("35%"), read from MY_RATES.target at call
 * time, so every heading follows it once Malaysia's rates come from the
 * sheet's Settings - MY tab.
 */
export const myTargetLabel = () => pctText(MY_RATES.target)

/**
 * JD Malaysia warehouse, MYR before SST. Sources, newest first:
 * - JD's November 2026 statement to GO LIVE INTERNATIONAL SDN. BHD. (emailed
 *   9 Dec 2026): inbound "IB-Inspect&Putaway" RM0.54 a piece (inspection is
 *   inside it, no separate sorting line), outbound "OB-Pick&Pack" RM1.82 a
 *   piece (RM0.97 pick and pack plus RM0.85 packaging), storage RM1.20 per CBM
 *   per day on the painting's own size, peak season surcharge 10% of storage,
 *   return inspect and putaway RM1.50 (good) to RM2.00 (damaged), and 6% SST
 *   on every line.
 * - JD (Teoh Kien Tung), 24 Nov 2026: storage RM1.20 / CBM / day, no minimum
 *   volume, October to December peak surcharge "10% of total storage fee".
 * - The revised quote Brien pasted on 13 Dec 2026: the same per piece rates.
 */
export const JD_RATES = {
  inbound: 0.54,
  outbound: 0.97,
  packaging: 0.85,
  storagePerCbmDay: 1.2,
  days: 30,
  /** Peak season (October to December) surcharge, a share of storage. */
  peak: 0.1,
  /** Return inspect and putaway, per returned piece: the damaged rate, so it errs high. */
  returnInspect: 2,
  /** Malaysian service tax JD adds to every charge, cartons included. */
  sst: 0.06,
} as const

/**
 * Brien's painting sizes, as stored at JD (November statement), with the
 * 5-ply carton JD made for each and the padding that goes in it. Carton and
 * padding prices are JD's consumables pricing (Teoh Kien Tung, 10 Dec 2026),
 * before SST: the carton, two 10 mm bubble sheets (400 bought per 200
 * cartons) and four corner protectors at RM0.15 (4,000 per 1,000 cartons).
 */
export type PaintingSize = {
  name: string
  /** The carton, cm: what TikTok weighs and measures for shipping. */
  box: [number, number, number]
  /** The painting as JD measures it for storage, cm. */
  stock: [number, number, number]
  /** Carton plus padding, RM before SST. */
  carton: number
}

export const PAINTING_SIZES: readonly PaintingSize[] = [
  { name: '60×60', box: [62.5, 62.5, 6], stock: [61, 61, 4], carton: 3.44 + 2 * 0.4 + 4 * 0.15 },
  { name: '60×90', box: [92.5, 62.5, 6], stock: [91, 61, 4], carton: 4.72 + 2 * 0.4 + 4 * 0.15 },
  { name: '80×120', box: [122.5, 82.5, 6], stock: [121, 81, 4], carton: 7.94 + 2 * 0.8 + 4 * 0.15 },
  { name: '100×100', box: [102.5, 102.5, 6], stock: [101, 101, 4], carton: 8.41 + 2 * 1.1 + 4 * 0.15 },
  { name: '160×60', box: [162.5, 62.5, 6], stock: [161, 61, 4], carton: 8.16 + 2 * 0.8 + 4 * 0.15 },
]

export type Warehouse = {
  inbound: number | null
  outbound: number | null
  packaging: number | null
  /** Peak season surcharge as a share of storage (0–1). */
  peak: number | null
  storagePerCbmDay: number | null
  days: number | null
}

export type WarehouseCost = {
  handling: number
  /** Storage including any peak surcharge. */
  storage: number
  sst: number
  cbm: number
  total: number
}

type Dims = [number | null, number | null, number | null]

const cbmOf = ([l, w, h]: Dims) => (l && w && h && l > 0 && w > 0 && h > 0 ? (l * w * h) / 1e6 : 0)

/**
 * One piece's warehouse cost: handling per piece, storage on the painting's
 * own CBM over the days it sits there (plus the peak surcharge), then JD's 6% SST.
 */
export function warehouseCost(w: Warehouse, stock: Dims, sst = true): WarehouseCost {
  const cbm = cbmOf(stock)
  const v = (x: number | null) => (x != null && x > 0 ? x : 0)
  const handling = v(w.inbound) + v(w.outbound) + v(w.packaging)
  const storage = v(w.storagePerCbmDay) * cbm * v(w.days) * (1 + v(w.peak))
  const tax = sst ? (handling + storage) * JD_RATES.sst : 0
  return { handling, storage, sst: tax, cbm, total: handling + storage + tax }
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

export function chargeableKg(kg: number | null, dims: Dims): {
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
  /** The parcel (carton), cm. */
  dims: Dims
  /** The painting as the warehouse stores it, cm; the parcel size when not given. */
  stock?: Dims
  zone: Zone
  /** We pay the shipping (free shipping to the buyer). */
  freeShipping: boolean
  /** RM, before SST; replaces the J&T estimate. */
  shippingOverride: number | null
  /** RM per piece; replaces the CBM estimate. */
  freightOverride: number | null
  /** Warehouse (JD) fees per piece, or null when the painting does not go through the warehouse. */
  warehouse: Warehouse | null
  /**
   * Brien, 13 Dec 2026: the carton box (and padding) for one painting, RM.
   * Before SST when the warehouse is on, since JD supplies the cartons and adds 6%.
   */
  carton: number | null
  /**
   * Share of orders returned at our cost (0–1). From 7 Dec 2026 the seller pays
   * both ways for change-of-mind returns (TikTok Shop MY notice to Sinaran
   * Kayangan). Each such return costs the shipping both ways with SST, the
   * platform support fee (not refunded), the carton and, with the warehouse
   * on, JD's return inspect and putaway fee.
   */
  returns: number | null
  bxp: boolean
  /** Agency commission on each sale, 0–1, or null when no agency runs this promo. */
  agency: number | null
  /** Affiliate commission, 0–1. */
  affiliateRate: number
  /**
   * Whether Malaysian SST is paid on TikTok's fees (8%), the shipping fee (6%)
   * and JD's charges (6%). Brien, 13 Dec 2026: "We don't pay sst." The screen
   * opens with it off; absent here means paid, as the rates are quoted.
   */
  sst?: boolean
  /**
   * Brien, 13 Dec 2026: "For msia do we need to factor in sst?" Malaysian
   * sales tax charged at import, 0–1: 10% on wall art (headings 97.01, 49.11,
   * 44.14 are in neither the 5% list nor the exempt list of the Sales Tax
   * (Rate of Sales Tax) Order 2025, P.U.(A) 170/2025, and P.U.(A) 171/2025, in
   * force 1 Jul 2025). Absent means none. Brien's CNY 580 per CBM freight is
   * all inclusive, so the screen opens at 0.
   */
  importTax?: number | null
  /**
   * Import duty, 0–1: 0 for goods from China with an ACFTA Form E; printed
   * pictures (49.11) and frames (44.14) are listed at 20% without it
   * (third-party copy of JKDM's tariff, not confirmed on JKDM's own finder).
   */
  importDuty?: number | null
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
  /** Import duty plus sales tax at import, per piece. */
  importTax: number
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
  /** Malaysian SST paid on TikTok's fees, shipping and JD. */
  sst: boolean
}

const clamp01 = (x: number | null | undefined) => Math.min(1, Math.max(0, x ?? 0))

export function myCosts(input: MyInput): MyCosts | null {
  if (input.cost == null || !(input.cost > 0) || !(input.myrPerSgd > 0)) return null
  const fx = toMyr(input.currency, input.myrPerSgd)
  const base = input.cost * (1 + (input.agentFee ? 0.05 : 0)) * fx
  const { kg, volumetric, oversize } = chargeableKg(input.kg, input.dims)
  const cbm = cbmOf(input.dims)
  const freight =
    input.freightOverride != null ? input.freightOverride : cbm * MY_RATES.freightCnyPerCbm * toMyr('CNY', input.myrPerSgd)
  const paysSst = input.sst ?? true
  // Customs value is cost, insurance and freight: the supplier's price and the
  // sea freight. The agent's buying fee is not part of it. Sales tax is charged
  // on that value plus the duty.
  const cif = input.cost * fx + freight
  const duty = cif * clamp01(input.importDuty)
  const importTax = duty + (cif + duty) * clamp01(input.importTax)
  const warehouse = input.warehouse ? warehouseCost(input.warehouse, input.stock ?? input.dims, paysSst) : null
  const packing = warehouse?.total ?? 0
  const jdSst = warehouse && paysSst ? 1 + JD_RATES.sst : 1
  const platformFee = feeOf(MY_RATES.platformFee, paysSst)
  const carton = (input.carton ?? 0) * jdSst
  const estimatedShipping = input.shippingOverride == null
  const shippingFee = estimatedShipping ? jntMyFee(kg, input.zone) : input.shippingOverride!
  const sst = paysSst ? shippingFee * MY_RATES.shippingSst : 0
  // TikTok: seller shipping = actual fee incl. SST − platform discount − what the buyer paid.
  const sellerShipping = input.freeShipping ? shippingFee + sst : sst
  const buyerShipping = input.freeShipping ? 0 : shippingFee
  const returnInspect = warehouse ? JD_RATES.returnInspect * jdSst : 0
  const returns =
    Math.min(1, Math.max(0, input.returns ?? 0)) * (2 * (shippingFee + sst) + platformFee + carton + returnInspect)
  const fixed =
    base +
    freight +
    importTax +
    packing +
    carton +
    returns +
    sellerShipping +
    platformFee +
    buyerShipping * feeOf(MY_RATES.transaction, paysSst)
  return {
    base,
    freight,
    packing,
    warehouse,
    carton,
    returns,
    importTax,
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
    sst: paysSst,
  }
}

/** A TikTok fee as quoted (8% SST included), or without the SST. */
function feeOf(rate: number, sst: boolean): number {
  return sst ? rate : rate / (1 + MY_RATES.feeSst)
}

/** TikTok's percentage rates and the support fee for these costs, with or without SST. */
export function myFees(c: Pick<MyCosts, 'sst'>) {
  return {
    commissionNonBxp: feeOf(MY_RATES.commissionNonBxp, c.sst),
    commissionBxp: feeOf(MY_RATES.commissionBxp, c.sst),
    bxp: feeOf(MY_RATES.bxp, c.sst),
    transaction: feeOf(MY_RATES.transaction, c.sst),
    platformFee: feeOf(MY_RATES.platformFee, c.sst),
  }
}

/** The share of the item price TikTok, the agency and (when one sells) an affiliate take. */
export function myRate(c: Pick<MyCosts, 'bxp' | 'agency' | 'affiliateRate' | 'sst'>, affiliate: boolean): number {
  const f = myFees(c)
  return (
    (c.bxp ? f.commissionBxp + f.bxp : f.commissionNonBxp) +
    f.transaction +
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
  const f = myFees(c)
  const commission = price * (c.bxp ? f.commissionBxp : f.commissionNonBxp)
  const bxpFee = c.bxp ? price * f.bxp : 0
  const transaction = (price + c.buyerShipping) * f.transaction
  const agency = price * c.agency
  const aff = affiliate ? price * c.affiliateRate : 0
  const net =
    price -
    commission -
    bxpFee -
    transaction -
    f.platformFee -
    agency -
    aff -
    c.base -
    c.freight -
    c.importTax -
    c.packing -
    c.carton -
    c.returns -
    c.sellerShipping
  return { commission, bxp: bxpFee, transaction, platform: f.platformFee, agency, affiliate: aff, net }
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
