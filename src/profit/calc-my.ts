/**
 * Sinaran Kayangan: TikTok Shop Malaysia profit maths for wall art.
 *
 * Brien, 12 Dec 2026: "start building within this calculator another
 * component ... for my TikTok Malaysia side business. Sinaran Kayangan. Use
 * J&T Malaysia rates and TikTok commission rates for Malaysia. My category is
 * wall art ... 5kg as a default shipping weight."
 *
 * Every TikTok rate is SST inclusive, as TikTok quotes it. The rates come
 * from the sheet's Settings - MY tab (rates.ts puts them in force with
 * setMyRates), with any figure typed over on this device on top
 * (setMyOverrides, from my-rates.ts). Pure functions otherwise: no network,
 * no storage.
 */

import { RATES, pctText } from './calc'

/**
 * Every Malaysia rate, by the key the backend serves it under (apps-script/Rates.gs,
 * RATES_MY_SPEC). Owner decision, 20 Dec 2026: the Profit Calculator sheet's
 * "Settings - MY" tab is the MASTER; these are today's figures, used until its
 * answer arrives and whenever a key is missing from it. Sources for each
 * figure sit next to its row on the sheet.
 */
export const MY_DEFAULTS = {
  /** RM per S$: Brien, 21 Dec 2026, market 3.215 (was 3.19, Wise 27 Oct 2026). */
  myrPerSgd: 3.21,
  /**
   * Commission, Lifestyle > Home Supplies > Home Decor, Marketplace seller,
   * from 31 Oct 2026 (TikTok Shop MY Academy). 8% SST included, as TikTok quotes it.
   */
  commissionNonBxp: 0.1404,
  commissionBxp: 0.1134,
  /** Bonus Extra Programme (BXP) fee. */
  bxp: 0.0486,
  /** Transaction fee from 5 Sep 2026 (3.5% + 8% SST), on price plus buyer-paid shipping. */
  transaction: 0.0378,
  /** Platform support fee per delivered order, RM, with 8% SST. */
  platformFee: 0.54,
  /** TikTok's own fees carry 8% SST; the rates above include it. */
  feeSst: 0.08,
  /** 6% service tax on the actual shipping fee, from 7 Sep 2026. */
  shippingSst: 0.06,
  /** Brien, 13 Dec 2026: Isis (iStoreISend) runs every Malaysia livestream and takes 10% of each sale. */
  agency: 0.1,
  /** The old single affiliate rate; the three types below replace it on screen. */
  affiliate: 0.17,
  /** Brien, 19 Dec 2026: three affiliate types, each ONE % of the sale, not stacked. */
  affStreamer: 0.15,
  affTap: 0.17,
  affTsp: 0.2,
  /** Net margin the price buttons aim at. */
  target: 0.35,
  /** Sourcing agent fee on the supplier cost, when switched on. */
  agent: 0.05,
  /**
   * Brien, 21 Dec 2026: CNY 780 per CBM of goods (was 580 from 13 Dec). Grey channel, all inclusive:
   * door-to-door delivery, all taxes, SST and any tariff. Charged on the carton.
   */
  freightCnyPerCbm: 780,
  /** Reference only: the screen opens import tax and duty at 0. */
  importTaxRef: 0.1,
  importDutyRef: 0.2,
  /** Share of orders returned at our cost, when the returns box is left empty. */
  returnsDefault: 0,
  /** TikTok Shop MY Standard rate card rules (Academy, updated 20 Nov 2026). */
  volumetricDivisor: 5000,
  minKg: 1,
  /** Over this TikTok moves the parcel to its Bulky rate card, which is not modelled here. */
  bulkyKg: 15,
  maxSideCm: 150,
  maxSumCm: 300,
  /** J&T Express MY counter rates, RM before SST (EasyParcel 7 Oct 2026; SellerShipment 16 Nov 2026). */
  jntWest3: 10,
  jntWest4: 11.66,
  jntWestPerKg: 1.06,
  jntWestEast1: 15.9,
  jntEast1: 16.96,
  jntEastPerHalfKg: 6.36,
  /** JD Malaysia warehouse, RM before SST (November 2026 statement; 24 Nov and 13 Dec quotes). */
  jdInbound: 0.54,
  jdOutbound: 0.97,
  jdPackaging: 0.85,
  jdStoragePerCbmDay: 1.2,
  jdDays: 30,
  /** Peak season (October to December) surcharge, a share of storage. */
  jdPeak: 0.1,
  /** Return inspect and putaway per returned piece: the damaged rate, so it errs high. */
  jdReturnInspect: 2,
  /** Malaysian service tax JD adds to every charge, cartons included. */
  jdSst: 0.06,
  /** Painting sizes: carton + padding RM before SST, carton (box) and stock sides in cm. JD consumables pricing, 10 Dec 2026. */
  size60x60_carton: 4.84,
  size60x60_boxL: 62.5,
  size60x60_boxW: 62.5,
  size60x60_boxH: 6,
  size60x60_stockL: 61,
  size60x60_stockW: 61,
  size60x60_stockH: 4,
  size60x90_carton: 6.12,
  size60x90_boxL: 92.5,
  size60x90_boxW: 62.5,
  size60x90_boxH: 6,
  size60x90_stockL: 91,
  size60x90_stockW: 61,
  size60x90_stockH: 4,
  size80x120_carton: 10.14,
  size80x120_boxL: 122.5,
  size80x120_boxW: 82.5,
  size80x120_boxH: 6,
  size80x120_stockL: 121,
  size80x120_stockW: 81,
  size80x120_stockH: 4,
  size100x100_carton: 11.21,
  size100x100_boxL: 102.5,
  size100x100_boxW: 102.5,
  size100x100_boxH: 6,
  size100x100_stockL: 101,
  size100x100_stockW: 101,
  size100x100_stockH: 4,
  size160x60_carton: 10.36,
  size160x60_boxL: 162.5,
  size160x60_boxW: 62.5,
  size160x60_boxH: 6,
  size160x60_stockL: 161,
  size160x60_stockW: 61,
  size160x60_stockH: 4,
  /** Brien, 20 Dec 2026: ships in the 160×60 box. */
  size140x70_carton: 10.36,
  size140x70_boxL: 162.5,
  size140x70_boxW: 62.5,
  size140x70_boxH: 6,
  size140x70_stockL: 141,
  size140x70_stockW: 71,
  size140x70_stockH: 4,
} as const

/**
 * The Malaysia target as a label ("35%"), read from MY_RATES.target at call
 * time, so every heading follows the target in force (the sheet's Settings -
 * MY, or this device's override).
 */
export const myTargetLabel = () => pctText(MY_RATES.target)

export type MyRates = { -readonly [K in keyof typeof MY_DEFAULTS]: number }
export type MyRateKey = keyof MyRates

/**
 * Two rates the Malaysia screen can override that are not on Settings - MY:
 * USD and CNY costs go to S$ through the Settings tab's own figures (calc.ts
 * RATES.fx and RATES.cnyPerSgd), then to RM. Brien may want a different CNY
 * rate for one what-if, so they can be typed over here too.
 */
export type MyFxKey = 'usdToSgd' | 'cnyPerSgd'
export type MyOverrideKey = MyRateKey | MyFxKey
export type MyOverrides = Partial<Record<MyOverrideKey, number>>

/** The Malaysia rates from the sheet (or the defaults), before anything typed on this device. */
const SHEET: MyRates = { ...MY_DEFAULTS }
let OVERRIDES: MyOverrides = {}

/**
 * The Malaysia rates in force: the sheet's, with this device's typed-over
 * values on top. Every function here reads it at call time, so the one-item
 * screen, the whole-list view and the breakdown move together.
 */
export const MY_RATES: MyRates = { ...MY_DEFAULTS }

/** JD's fees in force, in the shape warehouseCost takes. Rebuilt in place with MY_RATES. */
export const JD_RATES = {
  inbound: 0,
  outbound: 0,
  packaging: 0,
  storagePerCbmDay: 0,
  days: 0,
  peak: 0,
  returnInspect: 0,
  sst: 0,
}

/**
 * A size preset: the carton TikTok weighs and measures, the item as JD
 * stores it, and the carton + padding price. Presets are shortcuts only: any
 * item (a storage box, a mirror) can be priced with its own sides and carton.
 */
export type PaintingSize = {
  name: string
  /** The carton, cm: what TikTok weighs and measures for shipping. */
  box: [number, number, number]
  /** The item as JD measures it for storage, cm. */
  stock: [number, number, number]
  /** Carton plus padding, RM before SST. */
  carton: number
}

/** The six sizes, fixed in code so a typo on the sheet cannot add or remove one; their figures come from the sheet. */
export const SIZE_IDS: readonly [id: string, name: string][] = [
  ['60x60', '60×60'],
  ['60x90', '60×90'],
  ['80x120', '80×120'],
  ['100x100', '100×100'],
  ['160x60', '160×60'],
  ['140x70', '140×70'],
]

/** The size presets in force. Rebuilt in place, so importers always see the current figures. */
export const PAINTING_SIZES: PaintingSize[] = []

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function recompute(): void {
  for (const k of Object.keys(MY_DEFAULTS) as MyRateKey[]) {
    const o = OVERRIDES[k]
    MY_RATES[k] = isNum(o) ? o : SHEET[k]
  }
  Object.assign(JD_RATES, {
    inbound: MY_RATES.jdInbound,
    outbound: MY_RATES.jdOutbound,
    packaging: MY_RATES.jdPackaging,
    storagePerCbmDay: MY_RATES.jdStoragePerCbmDay,
    days: MY_RATES.jdDays,
    peak: MY_RATES.jdPeak,
    returnInspect: MY_RATES.jdReturnInspect,
    sst: MY_RATES.jdSst,
  })
  const r = (k: string) => (MY_RATES as Record<string, number>)[k] ?? 0
  PAINTING_SIZES.length = 0
  for (const [id, name] of SIZE_IDS) {
    PAINTING_SIZES.push({
      name,
      box: [r(`size${id}_boxL`), r(`size${id}_boxW`), r(`size${id}_boxH`)],
      stock: [r(`size${id}_stockL`), r(`size${id}_stockW`), r(`size${id}_stockH`)],
      carton: r(`size${id}_carton`),
    })
  }
}
recompute()

/** Puts the sheet's Malaysia rates in force, key by key; a key missing or not a finite number keeps its default. */
export function setMyRates(next: Partial<Record<MyRateKey, unknown>> | null | undefined): void {
  for (const k of Object.keys(MY_DEFAULTS) as MyRateKey[]) {
    const v = next?.[k]
    SHEET[k] = isNum(v) ? v : MY_DEFAULTS[k]
  }
  recompute()
}

/** The figure on the sheet (or its default) for `k`, before this device's overrides. */
export function mySheetValue(k: MyOverrideKey): number {
  if (k === 'usdToSgd') return RATES.fx
  if (k === 'cnyPerSgd') return RATES.cnyPerSgd
  return SHEET[k]
}

/** The figure in force for `k`: the override typed on this device, else the sheet's. */
export function myRateValue(k: MyOverrideKey): number {
  const o = OVERRIDES[k]
  return isNum(o) ? o : mySheetValue(k)
}

/** Rates that divide or convert: an override of 0 would make every cost infinite. */
const POSITIVE_KEYS: readonly MyOverrideKey[] = ['volumetricDivisor', 'cnyPerSgd', 'usdToSgd', 'myrPerSgd']

/**
 * Whether `v` can stand as an override of `k`: a finite number, not negative,
 * above 0 for a divisor or exchange rate, and a target margin under 100%.
 */
export function myOverrideOk(k: MyOverrideKey, v: unknown): v is number {
  if (!isNum(v) || v < 0) return false
  if (POSITIVE_KEYS.includes(k) && !(v > 0)) return false
  if (k === 'target' && !(v < 1)) return false
  return true
}

/** This device's typed-over rates (only valid numbers for known keys are kept). */
export function setMyOverrides(next: MyOverrides | null | undefined): void {
  const clean: MyOverrides = {}
  for (const [k, v] of Object.entries(next ?? {})) {
    if ((k in MY_DEFAULTS || k === 'usdToSgd' || k === 'cnyPerSgd') && myOverrideOk(k as MyOverrideKey, v)) clean[k as MyOverrideKey] = v
  }
  OVERRIDES = clean
  recompute()
}

export function getMyOverrides(): MyOverrides {
  return { ...OVERRIDES }
}

/** The affiliate types on Settings - MY: each one % of the sale, not stacked. */
export type AffType = 'none' | 'streamer' | 'tap' | 'tsp'
export const AFFILIATE_TYPES: readonly [type: AffType, name: string, key: MyRateKey | null][] = [
  ['none', 'None', null],
  ['streamer', 'Streamer', 'affStreamer'],
  ['tap', 'TAP', 'affTap'],
  ['tsp', 'TSP', 'affTsp'],
]

/** The affiliate commission in force for `type`, 0–1 (0 for none). */
export function affRate(type: AffType): number {
  const key = AFFILIATE_TYPES.find(([t]) => t === type)?.[2]
  return key ? MY_RATES[key] : 0
}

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
  const r = MY_RATES
  if (zone === 'west') {
    // Up to 3 kg RM10.00 (top of the RM6.99–10 range), 4 kg RM11.66, 5 kg RM12.72, 6 kg RM13.78: +RM1.06 a kg.
    if (w <= 3) return r.jntWest3
    return +(r.jntWest4 + (Math.ceil(w - 1e-9) - 4) * r.jntWestPerKg).toFixed(2)
  }
  // East Malaysia is priced per 0.5 kg: RM6.36 a step after the first kilo.
  const first = zone === 'east' ? r.jntEast1 : r.jntWestEast1
  if (w <= 1) return first
  return +(first + Math.ceil((w - 1) / 0.5 - 1e-9) * r.jntEastPerHalfKg).toFixed(2)
}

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
  return { kg: Math.max(MY_RATES.minKg, Math.ceil(raw - 1e-9)), volumetric, oversize }
}

export type MyCurrency = 'CNY' | 'USD' | 'SGD' | 'MYR'

/** RM per one unit of `currency`, through the Singapore tab's own S$ rates (or this device's override of them). */
export function toMyr(currency: MyCurrency, myrPerSgd: number): number {
  if (currency === 'MYR') return 1
  const sgd = currency === 'USD' ? myRateValue('usdToSgd') : currency === 'CNY' ? 1 / myRateValue('cnyPerSgd') : 1
  return sgd * myrPerSgd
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
   * force 1 Jul 2025). Absent means none. Brien's CNY 780 per CBM grey-channel freight
   * includes all taxes, SST and tariffs, so the screen opens at 0.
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
  const base = input.cost * (1 + (input.agentFee ? MY_RATES.agent : 0)) * fx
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
  // A rate typed as 0 where it divides (size weight divisor, CN¥ per S$) gives no sensible cost: show none rather than RMNaN.
  if (!Number.isFinite(fixed)) return null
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
    bulky: kg > MY_RATES.bulkyKg,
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
