import { blendedProfitRoi, contribution, daysLeft, profitRoi, roas } from './metrics'
import { checkBudget, checkTurnOn } from './rules'
import { addDays, sgDate } from './mock'
import {
  ADS_SHOPS,
  type AdsShopKey,
  type AdsSource,
  type GmvMaxCampaign,
  type GmvMaxReportRow,
  type MarginSource,
  type OperationStatus,
  type ShopSalesSource,
} from './types'

/**
 * Reads the Ads tab's figures from an AdsSource and works them out once.
 *
 * The screen draws what this returns and does no sums of its own, so every
 * tile, card and test agrees on what "ROAS" or "contribution" means.
 */

export type AdsRange = 'today' | '7d' | '30d'
export const RANGES: { id: AdsRange; label: string; days: number }[] = [
  { id: 'today', label: 'Today', days: 1 },
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
]

export type FullSource = AdsSource & ShopSalesSource & MarginSource

export interface DayPoint {
  date: string
  spend: number
  revenue: number
}

export interface Figures {
  spend: number
  revenue: number
  orders: number
  roas: number | null
}

export interface CampaignView {
  shop: AdsShopKey
  advertiser_id: string
  campaign: GmvMaxCampaign
  today: Figures
  range: Figures
}

export interface ShopView {
  shop: AdsShopKey
  brand: string
  advertiser_id: string
  balance: number
  /** Average over the last seven whole days, for "lasts about N days". */
  dailySpend: number
  daysLeft: number | null
  range: Figures
  shopGmv: number
  margin: number
  profitRoi: number | null
  contribution: number | null
  campaigns: CampaignView[]
  series: DayPoint[]
}

export interface Dashboard {
  range: AdsRange
  start: string
  end: string
  shops: ShopView[]
  totals: Figures & { shopGmv: number; profitRoi: number | null; contribution: number | null }
  /** The chart: seven days for Today and 7 days, thirty for 30 days. */
  series: DayPoint[]
  checkedAt: number
}

/** A metric string from the report, as a number. A blank or junk value is 0, never NaN. */
export function metric(value: string | undefined): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function figures(rows: GmvMaxReportRow[]): Figures {
  let spend = 0
  let revenue = 0
  let orders = 0
  for (const r of rows) {
    spend += metric(r.metrics.cost)
    revenue += metric(r.metrics.gross_revenue)
    orders += metric(r.metrics.orders)
  }
  return { spend, revenue, orders, roas: roas(spend, revenue) }
}

const dayOf = (r: GmvMaxReportRow) => r.dimensions.stat_time_day.slice(0, 10)

export function rangeDates(range: AdsRange, today: string): { start: string; end: string; chartStart: string } {
  const days = RANGES.find((r) => r.id === range)?.days ?? 1
  return { start: addDays(today, -(days - 1)), end: today, chartStart: addDays(today, range === '30d' ? -29 : -6) }
}

export async function loadDashboard(
  source: FullSource,
  shops: AdsShopKey[],
  range: AdsRange,
  now: number = Date.now(),
): Promise<Dashboard> {
  const today = sgDate(now)
  const { start, end, chartStart } = rangeDates(range, today)
  const balanceFrom = addDays(today, -7)
  const fetchFrom = [start, chartStart, balanceFrom].sort()[0]!
  const accounts = (await source.accounts()).filter((a) => shops.includes(a.shop_key))

  const views = await Promise.all(
    accounts.map(async (a): Promise<ShopView> => {
      const [campaigns, rows, bal, shopGmv] = await Promise.all([
        source.campaigns(a.advertiser_id),
        source.report(a.advertiser_id, fetchFrom, end),
        source.balance(a.advertiser_id),
        source.totalGmv(a.shop_key, start, end),
      ])
      const inRange = rows.filter((r) => dayOf(r) >= start && dayOf(r) <= end)
      const range_ = figures(inRange)
      const margin = source.margin(a.shop_key)
      const lastWeek = rows.filter((r) => dayOf(r) >= balanceFrom && dayOf(r) < today)
      const dailySpend = figures(lastWeek).spend / 7
      const balance = metric(bal.balance)
      const series: DayPoint[] = []
      for (let d = chartStart; d <= end; d = addDays(d, 1)) {
        const f = figures(rows.filter((r) => dayOf(r) === d))
        series.push({ date: d, spend: f.spend, revenue: f.revenue })
      }
      return {
        shop: a.shop_key,
        brand: ADS_SHOPS.find((s) => s.key === a.shop_key)?.brand ?? a.shop_key,
        advertiser_id: a.advertiser_id,
        balance,
        dailySpend,
        daysLeft: daysLeft(balance, dailySpend),
        range: range_,
        shopGmv,
        margin,
        profitRoi: profitRoi(range_.spend, range_.revenue, margin),
        contribution: contribution(range_.revenue, shopGmv),
        campaigns: campaigns.map((c) => ({
          shop: a.shop_key,
          advertiser_id: a.advertiser_id,
          campaign: c,
          today: figures(rows.filter((r) => r.dimensions.campaign_id === c.campaign_id && dayOf(r) === today)),
          range: figures(inRange.filter((r) => r.dimensions.campaign_id === c.campaign_id)),
        })),
        series,
      }
    }),
  )
  // Always in HZ, TM, PM order, whatever order the accounts came back in.
  views.sort((x, y) => ADS_SHOPS.findIndex((s) => s.key === x.shop) - ADS_SHOPS.findIndex((s) => s.key === y.shop))

  const spend = views.reduce((s, v) => s + v.range.spend, 0)
  const revenue = views.reduce((s, v) => s + v.range.revenue, 0)
  const orders = views.reduce((s, v) => s + v.range.orders, 0)
  const shopGmv = views.reduce((s, v) => s + v.shopGmv, 0)
  const series = (views[0]?.series ?? []).map((p, i) => ({
    date: p.date,
    spend: views.reduce((s, v) => s + (v.series[i]?.spend ?? 0), 0),
    revenue: views.reduce((s, v) => s + (v.series[i]?.revenue ?? 0), 0),
  }))
  return {
    range,
    start,
    end,
    shops: views,
    totals: {
      spend,
      revenue,
      orders,
      roas: roas(spend, revenue),
      shopGmv,
      profitRoi: blendedProfitRoi(views.map((v) => ({ spend: v.range.spend, revenue: v.range.revenue, margin: v.margin }))),
      contribution: contribution(revenue, shopGmv),
    },
    series,
    checkedAt: now,
  }
}

/* ---------------------------------------------------------------------------
   Changes: absolute values, re-read after, and a log of every one.
   --------------------------------------------------------------------------- */

export type ChangeField = 'budget' | 'roas_bid' | 'status'

export type Change =
  | { field: 'budget'; from: number; to: number }
  | { field: 'roas_bid'; from: number; to: number }
  | { field: 'status'; from: OperationStatus; to: OperationStatus }

/**
 * What became of a change. `confirmed`: a fresh read shows the new value.
 * `unsure`: the write was sent, and either its reply was lost or the read
 * does not show it yet. Never "failed": a write whose answer was lost may
 * well have landed (CLAUDE.md, "Who knows whether a write happened").
 */
export type Outcome = 'confirmed' | 'unsure'

export interface ChangeEntry {
  id: number
  at: number
  /** The person's name, as shown. */
  who: string
  /**
   * Whose session this was (their email, else their name). The log lists only
   * the signed-in person's own changes, so a second admin signing in on the
   * same device, without a reload, does not see the first one's.
   */
  by: string
  shop: AdsShopKey
  advertiser_id: string
  campaign_id: string
  campaign_name: string
  change: Change
  outcome: Outcome
}

export interface CampaignRef {
  shop: AdsShopKey
  advertiser_id: string
  campaign_id: string
  campaign_name: string
}

/** Does the campaign as read now hold the value the change asked for? */
export function holds(c: GmvMaxCampaign | undefined, change: Change): boolean {
  if (!c) return false
  if (change.field === 'status') return c.operation_status === change.to
  if (change.field === 'budget') return Math.abs(c.budget - change.to) < 0.005
  return Math.abs(c.roas_bid - change.to) < 0.0005
}

async function readBack(source: AdsSource, ref: CampaignRef, change: Change): Promise<Outcome> {
  try {
    const fresh = await source.campaigns(ref.advertiser_id)
    return holds(fresh.find((c) => c.campaign_id === ref.campaign_id), change) ? 'confirmed' : 'unsure'
  } catch {
    return 'unsure'
  }
}

/**
 * Just before sending: read the campaign list again and check the changes
 * against what is live NOW, not against the dashboard's last load (which can
 * be 15 minutes old, and miss a campaign turned on in TikTok's own web page
 * or from another phone). Refuses when a value moved since the person looked,
 * or when the shop cap would now be broken. Nothing is sent on a refusal, so
 * a failed read is a refusal too.
 *
 * The phone's check is not the limit. Once a real write endpoint exists, the
 * backend enforces the cap and the admin role again (rules.ts).
 */
export async function precheck(source: AdsSource, ref: CampaignRef, changes: Change[]): Promise<{ ok: true } | { ok: false; reason: string }> {
  let fresh: GmvMaxCampaign[]
  try {
    fresh = await source.campaigns(ref.advertiser_id)
  } catch {
    return { ok: false, reason: 'Could not read the latest figures, so nothing was sent. Try again in a moment.' }
  }
  const c = fresh.find((x) => x.campaign_id === ref.campaign_id)
  if (!c) return { ok: false, reason: 'That campaign is not in this shop any more, so nothing was sent. Refresh and look again.' }
  for (const ch of changes) {
    const moved =
      ch.field === 'status' ? c.operation_status !== ch.from : Math.abs((ch.field === 'budget' ? c.budget : c.roas_bid) - ch.from) >= 0.005
    if (moved) return { ok: false, reason: 'Changed since you looked, so nothing was sent. Refresh and check the figures again.' }
    if (ch.field === 'budget') {
      const r = checkBudget(fresh, c.campaign_id, ch.to)
      if (!r.ok) return { ok: false, reason: `${r.reason} Nothing was sent.` }
    }
    if (ch.field === 'status' && ch.to === 'ENABLE') {
      const r = checkTurnOn(fresh, c.campaign_id)
      if (!r.ok) return { ok: false, reason: `${r.reason} Nothing was sent.` }
    }
  }
  return { ok: true }
}

/** Send one change, then read it back. Logged whatever happens. */
export async function applyChange(
  source: AdsSource,
  ref: CampaignRef,
  change: Change,
  who: string,
  by: string = who,
  at = Date.now(),
): Promise<ChangeEntry> {
  try {
    if (change.field === 'status') await source.setStatus(ref.advertiser_id, ref.campaign_id, change.to)
    else if (change.field === 'budget') await source.updateCampaign(ref.advertiser_id, ref.campaign_id, { budget: change.to })
    else await source.updateCampaign(ref.advertiser_id, ref.campaign_id, { roas_bid: change.to })
  } catch {
    // The reply was lost, or the request was refused; from here the two look
    // the same. The read below says which.
  }
  const outcome = await readBack(source, ref, change)
  const entry: ChangeEntry = { id: ++logSeq, at, who, by, ...ref, change, outcome }
  log.unshift(entry)
  emit()
  return entry
}

/** Read again for a change that was "not sure", and record what the read says. */
export async function recheck(source: AdsSource, entry: ChangeEntry): Promise<ChangeEntry> {
  const outcome = await readBack(source, entry, entry.change)
  const updated = { ...entry, outcome }
  const i = log.findIndex((e) => e.id === entry.id)
  if (i >= 0) log[i] = updated
  emit()
  return updated
}

/* The change log: in memory, this session, newest first. */
let logSeq = 0
let log: ChangeEntry[] = []
const listeners = new Set<() => void>()
const emit = () => {
  log = [...log]
  listeners.forEach((l) => l())
}
export function changeLog(): ChangeEntry[] {
  return log
}
export function onChangeLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** Tests only. */
export function clearChangeLog(): void {
  log = []
  emit()
}
