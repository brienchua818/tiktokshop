/**
 * A whole SKU list through the profit calculator: find the header, guess
 * which column is which, then run every row through the SAME maths as the
 * one-item calculator (calc.ts for Singapore, calc-my.ts for Malaysia) with
 * the settings saved there. Nothing here has its own rates.
 *
 * Brien, 13 Dec 2026: "How can we allow the calculator ... to be able to
 * analyse a full list of SKUs ... Example my furniture list from Manu reads
 * the full list and presents it in a different way." The Manu sheet keeps the
 * supplier's rows as they are, adds the cost and the prices to each row, and
 * prints the settings it used under the table; the export here does the same.
 *
 * Pure functions only: no network, no storage.
 */

import { RATES, listPrice, netProfit, pctText, targetLabel, targetLabelAt, targetPrice, unitCosts, verdict, type CostInput, type Verdict } from './calc'
import { MY_RATES, PAINTING_SIZES, myCosts, myListPrice, myNet, myTargetLabel, type MyCurrency, type MyInput } from './calc-my'
import type { Grid } from './sheet'
import { myPriceBreakdown, sgBreakdown, type PriceBreakdown } from './breakdown'

export type FieldKey = 'name' | 'sku' | 'cost' | 'currency' | 'qty' | 'cbm' | 'kg' | 'l' | 'w' | 'h' | 'price'

export const FIELD_LABELS: Record<FieldKey, string> = {
  name: 'Product name',
  sku: 'SKU / code',
  cost: 'Supplier cost',
  currency: 'Currency (column)',
  qty: 'Quantity',
  cbm: 'CBM',
  kg: 'Weight (kg)',
  l: 'Carton length',
  w: 'Carton width',
  h: 'Carton height',
  price: 'Your selling price',
}

/** Column index per field, or -1 when the list has no such column. */
export type Mapping = Record<FieldKey, number>

export type Header = {
  /** First row of the header (0-based). */
  row: number
  /** Rows the header takes: 2 when a second row carries L / W / H under a group heading. */
  rows: 1 | 2
  /** One label per column, group heading and sub-heading joined. */
  labels: string[]
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
const isNumeric = (s: string) => /^[-+]?[\s$¥€£]*(rm|s\$|us\$|rmb)?\s*[\d,]*\.?\d+\s*%?$/i.test(s.trim())

const HINTS =
  /\b(sku|code|item|desc|description|name|product|qty|quantity|moq|cbm|m3|volume|kg|weight|g\.?w|rate|cost|price|fob|exw|usd|rmb|cny|sgd|size|carton|ctn|length|width|height|l|w|h|material|finish|photo|picture|colou?r|unit|amount|remarks?)\b/

/** How much a row looks like a header: cells that name a known column, minus numbers. */
function headerScore(row: string[]): number {
  let s = 0
  for (const v of row) {
    if (!v) continue
    if (isNumeric(v)) s -= 1
    else if (HINTS.test(norm(v))) s += 2
    else if (v.length < 40) s += 0.25
  }
  return s
}

const DIM_SUB = /^(l|w|h|length|width|height|len|wid|hgt|ht|d|depth)\b/

/** Finds the header among the first 30 rows, joining a second row of L / W / H sub-headings. */
export function findHeader(grid: Grid): Header | null {
  let best = -1
  let bestScore = 0
  for (let r = 0; r < Math.min(30, grid.length); r++) {
    const s = headerScore(grid[r] ?? [])
    if (s > bestScore) {
      best = r
      bestScore = s
    }
  }
  if (best < 0) return null
  const subsOf = (row: string[] | undefined) => (row ?? []).filter((v) => v && DIM_SUB.test(norm(v))).length
  const numbersOf = (row: string[] | undefined) => (row ?? []).filter((v) => v && isNumeric(v)).length
  // The L / W / H row can outscore its group headings: then the header starts one row up.
  if (best > 0 && subsOf(grid[best]) >= 2 && headerScore(grid[best - 1] ?? []) > 2 && numbersOf(grid[best - 1]) <= 1) best--
  const top = grid[best] ?? []
  const below = grid[best + 1] ?? []
  const twoRows = subsOf(below) >= 2 && numbersOf(below) <= 1
  const width = Math.max(top.length, twoRows ? below.length : 0)
  const labels: string[] = []
  for (let c = 0; c < width; c++) {
    const a = top[c] ?? ''
    const b = twoRows ? (below[c] ?? '') : ''
    labels.push(a && b && norm(a) !== norm(b) ? `${a} ${b}` : a || b)
  }
  return { row: best, rows: twoRows ? 2 : 1, labels }
}

type Rule = { field: FieldKey; re: RegExp; not?: RegExp; score: number }

const RULES: Rule[] = [
  { field: 'sku', re: /\b(sku|item code|product code|code|model|style|art\.? ?no|item no|ref)\b/, score: 3 },
  { field: 'name', re: /\b(description|desc|product name|item name|name|title)\b/, score: 3 },
  { field: 'name', re: /\b(product|item)\b/, not: /\b(l|w|h|length|width|height|inch|cm|size|code|no)\b/, score: 1 },
  { field: 'cost', re: /\b(fob|exw|unit price|rate|purchase|supplier price|factory price|cost price|cost)\b/, not: /\b(landed|per piece|shipping|freight|delivery|total|rsp|retail|selling|tiktok|net|margin|affiliate|host)\b/, score: 3 },
  { field: 'cost', re: /\b(price|usd|rmb|cny)\b/, not: /\b(rsp|retail|selling|tiktok|sale|net|margin|affiliate|host|landed|total)\b/, score: 1 },
  { field: 'price', re: /\b(selling price|sell price|rsp|retail|tiktok price|list price|sale price)\b/, not: /\b(net|margin)\b/, score: 3 },
  { field: 'currency', re: /^(currency|ccy|cur)$/, score: 4 },
  { field: 'qty', re: /\b(qty|quantity|moq|pcs|stock|available)\b/, not: /\b(per carton|pcs\/ctn|carton qty)\b/, score: 2 },
  { field: 'cbm', re: /\b(cbm|m3|m³|volume)\b/, not: /\btotal\b/, score: 3 },
  { field: 'kg', re: /\b(kg|weight|g\.?w|gross)\b/, not: /\b(n\.?w|net)\b/, score: 2 },
]

const CARTON = /\b(carton|ctn|package|packing|packed|box|shipping)\b/
const DIM_OF: Record<'l' | 'w' | 'h', RegExp> = {
  l: /(^|\s)(l|length|len)$|\blength\b/,
  w: /(^|\s)(w|width|wid)$|\bwidth\b/,
  h: /(^|\s)(h|height|hgt|ht|d|depth)$|\b(height|depth)\b/,
}

/** The best column for each field, by its heading. Carton sizes win over product sizes. */
export function guessMapping(labels: string[]): Mapping {
  const m: Mapping = { name: -1, sku: -1, cost: -1, currency: -1, qty: -1, cbm: -1, kg: -1, l: -1, w: -1, h: -1, price: -1 }
  const scores: Partial<Record<FieldKey, number>> = {}
  labels.forEach((raw, c) => {
    const v = norm(raw)
    if (!v) return
    // "Carton L (cm)": the unit in brackets is not part of the name.
    const bare = v.replace(/\s*\((cm|mm|m|in|inch|inches|")\)\s*$/, '')
    const dim = (['l', 'w', 'h'] as const).find((k) => DIM_OF[k].test(bare))
    if (dim) {
      const s = CARTON.test(v) ? 3 : 1
      if ((scores[dim] ?? 0) < s) {
        scores[dim] = s
        m[dim] = c
      }
      return
    }
    for (const r of RULES) {
      if (!r.re.test(v) || (r.not && r.not.test(v))) continue
      if ((scores[r.field] ?? 0) < r.score) {
        scores[r.field] = r.score
        m[r.field] = c
      }
      break
    }
  })
  return m
}

/** Inches when the size headings or the sheet's top lines say so; otherwise centimetres. */
export function guessUnit(grid: Grid, header: Header, map: Mapping): 'cm' | 'in' {
  const near = [...(grid.slice(0, header.row + header.rows).flat()), ...[map.l, map.w, map.h].map((c) => header.labels[c] ?? '')]
  return near.some((v) => /\b(inch|inches|in\.?\))|"/i.test(v)) ? 'in' : 'cm'
}

export function guessCurrency(grid: Grid, header: Header, map: Mapping): 'USD' | 'CNY' | 'SGD' | 'MYR' | null {
  const text = [header.labels[map.cost] ?? '', ...grid.slice(0, header.row).flat()].join(' ').toLowerCase()
  if (/\b(rmb|cny)\b|¥|yuan/.test(text)) return 'CNY'
  if (/\b(usd|us\$)\b|fob/.test(text)) return 'USD'
  if (/\b(sgd|s\$)\b/.test(text)) return 'SGD'
  if (/\b(myr|rm)\b/.test(text)) return 'MYR'
  return null
}

/** A number from a cell such as "US$1,234.50", "12 kg" or "$176.80"; null when there is none. */
export function cellNumber(s: string | undefined): number | null {
  if (!s) return null
  const m = s.replace(/,/g, '').match(/-?\d*\.?\d+/)
  if (!m) return null
  const v = parseFloat(m[0])
  return Number.isFinite(v) ? v : null
}

export function cellCurrency(s: string | undefined): 'USD' | 'CNY' | 'SGD' | 'MYR' | null {
  const v = (s ?? '').toLowerCase()
  if (/\b(rmb|cny)\b|¥|yuan/.test(v)) return 'CNY'
  if (/\b(usd)\b|us\$/.test(v)) return 'USD'
  if (/\b(sgd)\b|s\$/.test(v)) return 'SGD'
  if (/\b(myr|rm)\b/.test(v)) return 'MYR'
  return null
}

export type Item = {
  /** Row number in the sheet, 1-based, as Excel shows it. */
  sheetRow: number
  name: string
  sku: string
  cost: number | null
  currency: 'USD' | 'CNY' | 'SGD' | 'MYR' | null
  qty: number | null
  cbm: number | null
  kg: number | null
  /** Carton sides in cm (converted from inches when the list is in inches). */
  dims: [number | null, number | null, number | null]
  price: number | null
  /** The whole sheet row, for the export. */
  cells: string[]
}

const INCH = 2.54

/** Every product row under the header. Rows with neither a name nor a cost (notes, totals, terms) are left out. */
export function readItems(grid: Grid, header: Header, map: Mapping, unit: 'cm' | 'in'): { items: Item[]; skipped: number } {
  const items: Item[] = []
  let skipped = 0
  const at = (row: string[], c: number) => (c >= 0 ? (row[c] ?? '') : '')
  for (let r = header.row + header.rows; r < grid.length; r++) {
    const row = grid[r] ?? []
    if (!row.some((v) => v)) continue
    const cost = cellNumber(at(row, map.cost))
    const name = at(row, map.name) || at(row, map.sku)
    // Without a cost, a row is a product only if it has a real name and at
    // least two sizes or quantities: notes, totals, terms and settings blocks
    // under the table have neither.
    if (!(cost != null && cost > 0)) {
      const sized = [map.qty, map.cbm, map.kg, map.l, map.w, map.h].filter((c) => (cellNumber(at(row, c)) ?? 0) > 0).length
      const distinct = new Set(row.filter((v) => v)).size
      if (!name || isNumeric(name) || sized < 2 || distinct <= 1) {
        skipped++
        continue
      }
    }
    const side = (c: number) => {
      const v = cellNumber(at(row, c))
      return v != null && v > 0 ? +(unit === 'in' ? v * INCH : v).toFixed(2) : null
    }
    items.push({
      sheetRow: r + 1,
      name: at(row, map.name),
      sku: at(row, map.sku),
      cost: cost != null && cost > 0 ? cost : null,
      currency: cellCurrency(at(row, map.currency)) ?? cellCurrency(at(row, map.cost)),
      qty: cellNumber(at(row, map.qty)),
      cbm: cellNumber(at(row, map.cbm)),
      kg: cellNumber(at(row, map.kg)),
      dims: [side(map.l), side(map.w), side(map.h)],
      price: cellNumber(at(row, map.price)),
      cells: row,
    })
  }
  return { items, skipped }
}

export type Flag = { text: string; tone: 'bad' | 'warn' }

export type Result = {
  item: Item
  /** What one sale has to cover, in the market's money. */
  cost: number | null
  hostEven: number | null
  host: number | null
  affEven: number | null
  aff: number | null
  /** At the list's own selling price, when it has one. */
  netHost: number | null
  netAff: number | null
  verdict: Verdict | null
  /**
   * The targets as labels, from the market's live rates (the sheet's, for
   * Singapore): the margin the host and affiliate prices are held to, and the
   * one the row's own price is judged against. Each is that price's own band,
   * so at 40% / 30% under S$100 a S$28.88 price reads "30%" and a S$128 one "40%".
   */
  targets: { host: string; aff: string; verdict: string }
  flags: Flag[]
  /** Every line of one sale at a price, for "Show breakdown"; null when the row cannot be priced. */
  explain: ((price: number, affiliate: boolean) => PriceBreakdown) | null
}

/** The Singapore calculator's list-wide settings (taken from the one-item screen). */
export type SgSettings = Pick<CostInput, 'currency' | 'delivery' | 'freeDelivery' | 'agentFee'>

export function priceSg(item: Item, s: SgSettings): Result {
  const flags: Flag[] = []
  const rowCur = item.currency && item.currency !== 'MYR' ? item.currency : null
  if (item.currency === 'MYR') flags.push({ text: 'Cost in RM: read as the list currency', tone: 'warn' })
  const input: CostInput = {
    cost: item.cost,
    currency: rowCur ?? s.currency,
    cbm: item.cbm,
    kg: item.kg,
    delivery: s.delivery,
    dims: item.dims,
    freeDelivery: s.freeDelivery,
    agentFee: s.agentFee,
  }
  const c = unitCosts(input)
  const t = targetLabel()
  const empty = { cost: null, hostEven: null, host: null, affEven: null, aff: null, netHost: null, netAff: null, verdict: null, explain: null, targets: { host: t, aff: t, verdict: t } }
  if (item.cost == null) return { item, ...empty, flags: [{ text: 'No cost', tone: 'bad' }] }
  if (!c) return { item, ...empty, flags: [{ text: 'No size: add CBM or carton L × W × H', tone: 'bad' }] }
  if (s.delivery === 'jnt' && !s.freeDelivery && item.kg == null) flags.push({ text: 'No weight: J&T 1 kg fee used', tone: 'warn' })
  if (s.delivery === 'jnt' && (item.kg ?? 0) > 20) flags.push({ text: 'Over 20 kg: bulky delivery?', tone: 'warn' })
  if (s.delivery === 'jnt' && c.cbm >= 0.1) flags.push({ text: 'Large carton: bulky delivery?', tone: 'warn' })
  const host = targetPrice(c.total, false)
  const aff = targetPrice(c.total, true)
  if (host == null) flags.push({ text: `No price reaches ${t}`, tone: 'bad' })
  const p = item.price
  const netHost = p ? netProfit(p, c.total, false) : null
  const netAff = p ? netProfit(p, c.total, true) : null
  const v = p && netAff != null ? verdict(p, netAff) : null
  if (v === 'loss') flags.push({ text: 'Loses money at your price', tone: 'bad' })
  return {
    item,
    cost: c.total,
    hostEven: listPrice(c.total, 0, false),
    host,
    affEven: listPrice(c.total, 0, true),
    aff,
    netHost,
    netAff,
    verdict: v,
    targets: { host: targetLabelAt(host), aff: targetLabelAt(aff), verdict: p ? targetLabelAt(p) : t },
    flags,
    explain: (price, affiliate) => sgBreakdown(price, input, c, affiliate),
  }
}

/**
 * The Malaysia calculator's settings for a whole list: the one-item input with
 * the product's own figures (cost, weight, sizes, carton) left to each row.
 * `kg` is the default weight for rows with none.
 */
export type MySettings = Omit<MyInput, 'cost' | 'dims' | 'stock'>

/** A painting size preset whose carton matches these sides (either way round), within 1 cm. */
export function matchPainting(dims: [number | null, number | null, number | null]) {
  const [l, w, h] = dims
  if (!l || !w) return null
  const [a, b] = [Math.max(l, w), Math.min(l, w)]
  return (
    PAINTING_SIZES.find((p) => {
      const [x, y] = [Math.max(p.box[0], p.box[1]), Math.min(p.box[0], p.box[1])]
      return Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1 && (h == null || Math.abs(h - p.box[2]) <= 1)
    }) ?? null
  )
}

export function priceMy(item: Item, s: MySettings): Result {
  const flags: Flag[] = []
  const preset = matchPainting(item.dims)
  const input: MyInput = {
    ...s,
    cost: item.cost,
    currency: (item.currency as MyCurrency | null) ?? s.currency,
    kg: item.kg ?? s.kg,
    dims: item.dims,
    stock: preset ? preset.stock : undefined,
    carton: preset ? preset.carton : s.carton,
  }
  const t = myTargetLabel()
  const empty = { cost: null, hostEven: null, host: null, affEven: null, aff: null, netHost: null, netAff: null, verdict: null, explain: null, targets: { host: t, aff: t, verdict: t } }
  if (item.cost == null) return { item, ...empty, flags: [{ text: 'No cost', tone: 'bad' }] }
  const c = myCosts(input)
  if (!c) return { item, ...empty, flags: [{ text: 'Check the RM rate', tone: 'bad' }] }
  if (item.kg == null) flags.push({ text: `No weight: ${s.kg ?? 0} kg used`, tone: 'warn' })
  if (!item.dims.every((d) => d && d > 0)) flags.push({ text: 'No carton size: weight only', tone: 'warn' })
  if (c.oversize) flags.push({ text: 'Over TikTok size limit', tone: 'bad' })
  if (c.bulky) flags.push({ text: `Over ${MY_RATES.bulkyKg} kg: Bulky rate card`, tone: 'bad' })
  // Brien, 13 Dec 2026: Isis (iStoreISend) runs every Malaysia livestream for 10%, so there is
  // one price per painting with Isis's cut in it, and no host or affiliate split.
  const host = myListPrice(c, MY_RATES.target, false)
  if (host == null) flags.push({ text: `No price reaches ${t}`, tone: 'bad' })
  const p = item.price
  const netHost = p ? myNet(p, c, false) : null
  // An affiliate type picked on the one-item screen (Streamer, TAP or TSP): its prices beside ours.
  const withAff = (s.affiliateRate ?? 0) > 0
  let v: Verdict | null = null
  if (p && netHost != null) v = netHost / p >= MY_RATES.target - 1e-6 ? 'ok' : netHost > 0 ? 'thin' : 'loss'
  if (v === 'loss') flags.push({ text: 'Loses money at your price', tone: 'bad' })
  return {
    item,
    cost: c.fixed,
    hostEven: myListPrice(c, 0, false),
    host,
    affEven: withAff ? myListPrice(c, 0, true) : null,
    aff: withAff ? myListPrice(c, MY_RATES.target, true) : null,
    netHost,
    netAff: withAff && p ? myNet(p, c, true) : null,
    verdict: v,
    targets: { host: t, aff: t, verdict: t },
    flags,
    explain: (price, affiliate) => myPriceBreakdown(price, input, c, affiliate),
  }
}

export type Summary = {
  items: number
  priced: number
  flagged: number
  /** At the list's own prices: how many make their target, make less, or lose money (affiliate selling in Singapore, after Isis in Malaysia). */
  ok: number
  thin: number
  loss: number
}

export function summarise(results: Result[]): Summary {
  return {
    items: results.length,
    priced: results.filter((r) => r.host != null).length,
    flagged: results.filter((r) => r.flags.length > 0).length,
    ok: results.filter((r) => r.verdict === 'ok').length,
    thin: results.filter((r) => r.verdict === 'thin').length,
    loss: results.filter((r) => r.verdict === 'loss').length,
  }
}

const csvCell = (v: string | number | null | undefined) => {
  const s = v == null ? '' : typeof v === 'number' ? String(+v.toFixed(2)) : v
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * The list as the supplier sent it, with the worked-out columns added on the
 * right and the settings used printed underneath, as the Manu sheet does.
 */
export function toCsv(header: Header, results: Result[], money: string, settings: string[], single = false): string {
  const width = Math.max(header.labels.length, ...results.map((r) => r.item.cells.length))
  const original = Array.from({ length: width }, (_, c) => header.labels[c] ?? '')
  if (single) {
    // Malaysia: one price per painting, Isis's commission inside it.
    const lines = [[...original, `Cost to cover (${money})`, `Break-even (${money})`, `${myTargetLabel()} price (${money})`, `Net at your price (${money})`, 'Margin at your price', 'Warnings'].map(csvCell).join(',')]
    for (const r of results) {
      const p = r.item.price
      const cells = Array.from({ length: width }, (_, c) => r.item.cells[c] ?? '')
      const margin = p && r.netHost != null ? `${((r.netHost / p) * 100).toFixed(1)}%` : ''
      lines.push([...cells, r.cost, r.hostEven, r.host, r.netHost, margin, r.flags.map((f) => f.text).join('; ')].map(csvCell).join(','))
    }
    lines.push('', csvCell('Settings used'), ...settings.map((s) => csvCell(s)))
    return lines.join('\r\n') + '\r\n'
  }
  const t = targetLabel()
  const added = [
    `Cost to cover (${money})`,
    `We host break-even (${money})`,
    `We host ${t} price (${money})`,
    `Affiliate break-even (${money})`,
    `Affiliate ${t} price (${money})`,
    `Net we host at your price (${money})`,
    'Margin we host at your price',
    `Net affiliate at your price (${money})`,
    'Margin affiliate at your price',
    'Warnings',
  ]
  const lines = [[...original, ...added].map(csvCell).join(',')]
  for (const r of results) {
    const p = r.item.price
    const margin = (n: number | null) => (p && n != null ? `${((n / p) * 100).toFixed(1)}%` : '')
    const cells = Array.from({ length: width }, (_, c) => r.item.cells[c] ?? '')
    lines.push(
      [
        ...cells,
        r.cost,
        r.hostEven,
        r.host,
        r.affEven,
        r.aff,
        r.netHost,
        margin(r.netHost),
        r.netAff,
        margin(r.netAff),
        r.flags.map((f) => f.text).join('; '),
      ]
        .map(csvCell)
        .join(','),
    )
  }
  lines.push('', csvCell('Settings used'), ...settings.map((s) => csvCell(s)))
  return lines.join('\r\n') + '\r\n'
}

/** The settings line for the Singapore list, in words. */
export function sgSettingsText(s: SgSettings): string[] {
  const cur = { USD: 'US$', CNY: 'CN¥', SGD: 'S$' }[s.currency]
  return [
    `Market: Singapore, prices in S$ incl. ${pctText(RATES.gst)} GST`,
    `Costs in ${cur} unless the row says otherwise; agent fee ${s.agentFee ? `on (${pctText(RATES.agent)})` : 'off'}`,
    `Sea freight S$${(RATES.freightPerCbm).toFixed(2)} per CBM; delivery ${s.freeDelivery ? 'free (we pay none)' : s.delivery === 'bulky' ? 'bulky furniture by CBM' : 'J&T by weight'}`,
    `Target net margin ${targetLabel('long')}; affiliate ${pctText(RATES.affiliate)}; prices end in .88 under S$100, in 8 from S$108`,
  ]
}

export function mySettingsText(s: MySettings): string[] {
  const zone = { west: 'Peninsular', westEast: 'to Sabah / Sarawak', east: 'within East Malaysia' }[s.zone]
  return [
    `Market: Malaysia (Sinaran Kayangan), prices in RM, whole ringgit`,
    `Costs in ${s.currency} unless the row says otherwise; RM ${s.myrPerSgd} per S$; agent fee ${s.agentFee ? `on (${+(MY_RATES.agent * 100).toFixed(2)}%)` : 'off'}`,
    `Shipping ${zone}, ${s.freeShipping ? 'free to buyer (we pay)' : 'buyer pays'}; default weight ${s.kg ?? 0} kg for rows with none`,
    `JD warehouse ${s.warehouse ? `on, ${s.warehouse.days ?? 0} days storage` : 'off'}; BXP ${s.bxp ? 'on' : 'off'}; Isis ${+((s.agency ?? 0) * 100).toFixed(1)}% of each sale; returns ${+((s.returns ?? 0) * 100).toFixed(1)}%`,
    `Carton price from the size preset when the carton matches one of the ${PAINTING_SIZES.length} presets, else RM${s.carton ?? 0}`,
    ...((s.affiliateRate ?? 0) > 0 ? [`Affiliate ${+((s.affiliateRate ?? 0) * 100).toFixed(2)}% of the sale, on top of Isis`] : []),
    `Freight CN¥${MY_RATES.freightCnyPerCbm} per CBM of carton${s.freightOverride != null ? ` (or RM${s.freightOverride} a piece as typed)` : ''}; SST ${s.sst ?? true ? 'paid' : 'not paid'}; import tax ${+((s.importTax ?? 0) * 100).toFixed(1)}%, duty ${+((s.importDuty ?? 0) * 100).toFixed(1)}%`,
    `Target net margin ${myTargetLabel()}; rates from the sheet's Settings - MY tab, plus any typed over on this device`,
  ]
}
