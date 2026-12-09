import type {
  AdAccount,
  AdsShopKey,
  AdsSource,
  AdvertiserBalance,
  CampaignPatch,
  GmvMaxCampaign,
  GmvMaxHourlyReportRow,
  GmvMaxReportRow,
  MarginSource,
  OperationStatus,
  ShopSalesSource,
} from './types'

/**
 * How much of an hour's figures fall inside [from, to). The hour we are in
 * holds only what has happened by `now`, so it is shared over its elapsed
 * part. TikTok reports go no finer than the hour: this is the one place a
 * part hour is shared out, by the minute.
 */
export function hourShare(hourStart: number, from: number, to: number, now: number): number {
  const end = Math.min(hourStart + 3600_000, now)
  const len = end - hourStart
  if (len <= 0) return 0
  const overlap = Math.min(end, to) - Math.max(hourStart, from)
  return overlap <= 0 ? 0 : Math.min(1, overlap / len)
}

/**
 * TEST DATA for the Ads prototype. Not anybody's real ads.
 *
 * Plausible Singapore-dollar figures for HOUZE, Table Matters and Painting
 * Matters so Brien can judge the design: a Product GMV Max and a LIVE GMV Max
 * on HOUZE, two Product GMV Max on Table Matters (one paused), one on Painting
 * Matters running at a ROAS that loses money once the margin is counted.
 *
 * Deterministic: the same day always draws the same numbers, so a refresh
 * does not make the chart dance. Writes change this in-memory copy only and
 * are lost on reload.
 */

/** One campaign's typical day, from which each day's figures are drawn. */
type Profile = { shop: AdsShopKey; cost: number; roi: number; aov: number; liveEvery?: number; pausedAfterDaysAgo?: number }

const START_CAMPAIGNS: (GmvMaxCampaign & { profile: Profile })[] = [
  {
    campaign_id: 'mock-hz-product',
    campaign_name: 'HOUZE · All products',
    shopping_ads_type: 'PRODUCT',
    operation_status: 'ENABLE',
    budget: 50,
    roas_bid: 6,
    recommended_budget: 80,
    recommended_roas_bid: 5.5,
    profile: { shop: 'HZ', cost: 44, roi: 7.4, aov: 46 },
  },
  {
    campaign_id: 'mock-hz-live',
    campaign_name: 'HOUZE · Factory LIVE',
    shopping_ads_type: 'LIVE',
    operation_status: 'ENABLE',
    budget: 60,
    roas_bid: 4,
    recommended_budget: 70,
    recommended_roas_bid: 3.8,
    // Spends hard on stream nights, little in between.
    profile: { shop: 'HZ', cost: 52, roi: 5.2, aov: 38, liveEvery: 3 },
  },
  {
    campaign_id: 'mock-tm-tableware',
    campaign_name: 'Table Matters · Tableware',
    shopping_ads_type: 'PRODUCT',
    operation_status: 'ENABLE',
    budget: 40,
    roas_bid: 5,
    recommended_budget: 45,
    recommended_roas_bid: 5,
    profile: { shop: 'TM', cost: 33, roi: 6.1, aov: 29 },
  },
  {
    campaign_id: 'mock-tm-christmas',
    campaign_name: 'Table Matters · Christmas sets',
    shopping_ads_type: 'PRODUCT',
    operation_status: 'DISABLE',
    budget: 30,
    roas_bid: 4.5,
    recommended_budget: 35,
    recommended_roas_bid: 4.2,
    profile: { shop: 'TM', cost: 26, roi: 3.6, aov: 34, pausedAfterDaysAgo: 9 },
  },
  {
    campaign_id: 'mock-pm-kits',
    campaign_name: 'Painting Matters · Paint kits',
    shopping_ads_type: 'PRODUCT',
    operation_status: 'ENABLE',
    budget: 25,
    // Two decimal places, as TikTok's own targets often have: the sheet must
    // show and keep 3.25, never round it to 3.3 and offer that as a change.
    roas_bid: 3.25,
    recommended_budget: 30,
    recommended_roas_bid: 3.5,
    // ROAS about 2.1 at a 42% margin: TikTok calls it fine, it loses money.
    profile: { shop: 'PM', cost: 21, roi: 2.1, aov: 32 },
  },
]

const ACCOUNTS: AdAccount[] = [
  { advertiser_id: 'mock-adv-hz', shop_key: 'HZ', currency: 'SGD' },
  { advertiser_id: 'mock-adv-tm', shop_key: 'TM', currency: 'SGD' },
  { advertiser_id: 'mock-adv-pm', shop_key: 'PM', currency: 'SGD' },
]

const BALANCES: Record<string, number> = { 'mock-adv-hz': 612.4, 'mock-adv-tm': 148.2, 'mock-adv-pm': 310 }

/** Each shop's whole GMV on a typical day, for the contribution share. */
const SHOP_DAILY_GMV: Record<AdsShopKey, number> = { HZ: 1180, TM: 520, PM: 240 }

/** Blended gross margin on what each shop sells. */
const MARGINS: Record<AdsShopKey, number> = { HZ: 0.3, TM: 0.35, PM: 0.42 }

/** A stable number in [0, 1) for a key: the same day always draws the same. */
function noise(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return ((h >>> 0) % 10_000) / 10_000
}

/** YYYY-MM-DD in Singapore for an instant. */
export function sgDate(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
}

/** The Singapore date `days` before `date` (YYYY-MM-DD). */
export function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}

/** How far through the Singapore day `ms` is, 0..1. */
function dayFraction(ms: number): number {
  const sg = new Date(ms + 8 * 3600_000)
  return (sg.getUTCHours() * 60 + sg.getUTCMinutes()) / 1440
}

/**
 * How a typical day's sales spread over the Singapore clock: quiet overnight,
 * a lunch bump, busiest 8 to 11 pm. Weights, not shares.
 */
const SHOP_HOURS = [0.5, 0.4, 0.15, 0.15, 0.15, 0.15, 0.15, 0.4, 0.5, 0.6, 0.8, 0.8, 1.1, 1.1, 0.9, 0.9, 0.9, 0.9, 1.3, 1.3, 1.8, 1.8, 1.8, 1]
/** A LIVE GMV Max campaign on a stream night: nearly all of it from 8 pm to midnight. */
const STREAM_HOURS = SHOP_HOURS.map((_, h) => (h >= 20 ? 6 : h === 19 ? 2 : 0.15))

/** The hour (0..23) and fraction of it that have happened by `ms`, Singapore time. */
function clockNow(ms: number): { hour: number; part: number } {
  const sg = new Date(ms + 8 * 3600_000)
  return { hour: sg.getUTCHours(), part: (sg.getUTCMinutes() * 60 + sg.getUTCSeconds()) / 3600 }
}

/**
 * Share `total` out over `weights` in whole `unit`s (cents, or single
 * orders) so the parts add up to the total exactly: largest remainder.
 */
export function apportion(total: number, weights: number[], unit: number): number[] {
  const units = Math.round(total / unit)
  const sum = weights.reduce((a, b) => a + b, 0)
  if (!(sum > 0) || units <= 0) return weights.map(() => 0)
  const raw = weights.map((w) => (w / sum) * units)
  const parts = raw.map(Math.floor)
  let left = units - parts.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (const [, i] of order) {
    if (left <= 0) break
    parts[i]! += 1
    left--
  }
  return parts.map((p) => Math.round(p * unit * 100) / 100)
}

export interface MockOptions {
  /** The clock, for tests. */
  now?: () => number
  /** Pretend round-trip time, so the screen's "checking" state is real. */
  latencyMs?: number
  /** Accept writes but do not apply them: the "not sure it went through" case. */
  dropWrites?: boolean
}

export class MockAds implements AdsSource, ShopSalesSource, MarginSource {
  private campaignsById = new Map<string, GmvMaxCampaign & { profile: Profile }>()
  private now: () => number
  readonly testData = true
  latencyMs: number
  dropWrites: boolean

  constructor(options: MockOptions = {}) {
    this.now = options.now ?? Date.now
    this.latencyMs = options.latencyMs ?? 0
    this.dropWrites = options.dropWrites ?? false
    for (const c of START_CAMPAIGNS) this.campaignsById.set(c.campaign_id, { ...c, profile: { ...c.profile } })
  }

  private wait(): Promise<void> {
    if (this.latencyMs <= 0) return Promise.resolve()
    return new Promise((r) => setTimeout(r, this.latencyMs))
  }

  private shopOf(advertiserId: string): AdsShopKey {
    const a = ACCOUNTS.find((x) => x.advertiser_id === advertiserId)
    if (!a) throw new Error(`Unknown ad account ${advertiserId}`)
    return a.shop_key
  }

  /** One campaign's figures for one Singapore date. */
  private day(c: GmvMaxCampaign & { profile: Profile }, date: string): { cost: number; revenue: number; orders: number } {
    const today = sgDate(this.now())
    const ago = daysBetween(date, today)
    if (ago < 0) return { cost: 0, revenue: 0, orders: 0 }
    const p = c.profile
    // Paused: nothing since it was paused (or, if paused today in the app, nothing more today).
    if (p.pausedAfterDaysAgo !== undefined && ago < p.pausedAfterDaysAgo) return { cost: 0, revenue: 0, orders: 0 }
    const r1 = noise(`${c.campaign_id}:${date}:c`)
    const r2 = noise(`${c.campaign_id}:${date}:r`)
    let cost = p.cost * (0.7 + 0.6 * r1)
    if (p.liveEvery) {
      const n = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000)
      cost = n % p.liveEvery === 0 ? cost * 2.1 : cost * 0.25
    }
    // Today follows the budget it is set to now, never past it; earlier days
    // keep what they spent, whatever the budget became since.
    if (ago === 0) cost = Math.min(cost, c.budget) * Math.max(0.05, dayFraction(this.now()))
    cost = Math.round(cost * 100) / 100
    const roi = p.roi * (0.8 + 0.4 * r2)
    const revenue = Math.round(cost * roi * 100) / 100
    const orders = revenue > 0 ? Math.max(1, Math.round(revenue / p.aov)) : 0
    return { cost, revenue, orders }
  }

  /** The weights over the hours of `date` that have happened by now (the hour we are in, in part). */
  private elapsedWeights(weights: number[], date: string): number[] {
    const now = this.now()
    const today = sgDate(now)
    if (date > today) return weights.map(() => 0)
    if (date < today) return weights
    const { hour, part } = clockNow(now)
    return weights.map((w, h) => (h < hour ? w : h === hour ? w * part : 0))
  }

  /** One campaign's day, hour by hour. Adds up to day() exactly, to the cent and the order. */
  private hours(c: GmvMaxCampaign & { profile: Profile }, date: string): { cost: number; revenue: number; orders: number }[] {
    const day = this.day(c, date)
    const p = c.profile
    const n = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000)
    const shape = p.liveEvery && n % p.liveEvery === 0 ? STREAM_HOURS : SHOP_HOURS
    const w = this.elapsedWeights(
      shape.map((x, h) => x * (0.85 + 0.3 * noise(`${c.campaign_id}:${date}:${h}`))),
      date,
    )
    const cost = apportion(day.cost, w, 0.01)
    const revenue = apportion(day.revenue, w, 0.01)
    const orders = apportion(day.orders, w, 1)
    return w.map((_, h) => ({ cost: cost[h]!, revenue: revenue[h]!, orders: orders[h]! }))
  }

  async accounts(): Promise<AdAccount[]> {
    await this.wait()
    return ACCOUNTS.map((a) => ({ ...a }))
  }

  async campaigns(advertiserId: string): Promise<GmvMaxCampaign[]> {
    await this.wait()
    const shop = this.shopOf(advertiserId)
    return [...this.campaignsById.values()]
      .filter((c) => c.profile.shop === shop)
      // A copy without the generator's profile: the screen sees only API fields.
      .map(({ profile: _profile, ...c }) => ({ ...c }))
  }

  async report(advertiserId: string, startDate: string, endDate: string): Promise<GmvMaxReportRow[]> {
    await this.wait()
    const shop = this.shopOf(advertiserId)
    const rows: GmvMaxReportRow[] = []
    for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
      for (const c of this.campaignsById.values()) {
        if (c.profile.shop !== shop) continue
        const { cost, revenue, orders } = this.day(c, d)
        rows.push({
          dimensions: { campaign_id: c.campaign_id, stat_time_day: `${d} 00:00:00` },
          metrics: {
            cost: cost.toFixed(2),
            gross_revenue: revenue.toFixed(2),
            roi: cost > 0 ? (revenue / cost).toFixed(2) : '0.00',
            orders: String(orders),
          },
        })
      }
    }
    return rows
  }

  /**
   * The hourly report (stat_time_hour), as TikTok's reports break a day down.
   * Hours still to come are absent; the hour we are in holds what it has so far.
   */
  async reportHourly(advertiserId: string, startDate: string, endDate: string): Promise<GmvMaxHourlyReportRow[]> {
    await this.wait()
    const shop = this.shopOf(advertiserId)
    const now = this.now()
    const rows: GmvMaxHourlyReportRow[] = []
    for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
      for (const c of this.campaignsById.values()) {
        if (c.profile.shop !== shop) continue
        this.hours(c, d).forEach((x, h) => {
          const start = Date.parse(`${d}T${String(h).padStart(2, '0')}:00:00Z`) - 8 * 3600_000
          if (start > now) return
          rows.push({
            dimensions: { campaign_id: c.campaign_id, stat_time_hour: `${d} ${String(h).padStart(2, '0')}:00:00` },
            metrics: {
              cost: x.cost.toFixed(2),
              gross_revenue: x.revenue.toFixed(2),
              roi: x.cost > 0 ? (x.revenue / x.cost).toFixed(2) : '0.00',
              orders: String(x.orders),
            },
          })
        })
      }
    }
    return rows
  }

  async balance(advertiserId: string): Promise<AdvertiserBalance> {
    await this.wait()
    this.shopOf(advertiserId)
    return { advertiser_id: advertiserId, balance: (BALANCES[advertiserId] ?? 0).toFixed(2), currency: 'SGD' }
  }

  async updateCampaign(advertiserId: string, campaignId: string, patch: CampaignPatch): Promise<void> {
    await this.wait()
    const c = this.campaignsById.get(campaignId)
    if (!c || c.profile.shop !== this.shopOf(advertiserId)) throw new Error(`Unknown campaign ${campaignId}`)
    if (this.dropWrites) return
    if (patch.budget !== undefined) c.budget = patch.budget
    if (patch.roas_bid !== undefined) c.roas_bid = patch.roas_bid
  }

  async setStatus(advertiserId: string, campaignId: string, status: OperationStatus): Promise<void> {
    await this.wait()
    const c = this.campaignsById.get(campaignId)
    if (!c || c.profile.shop !== this.shopOf(advertiserId)) throw new Error(`Unknown campaign ${campaignId}`)
    if (this.dropWrites) return
    c.operation_status = status
  }

  async totalGmv(shop: AdsShopKey, startDate: string, endDate: string): Promise<number> {
    await this.wait()
    let total = 0
    const today = sgDate(this.now())
    for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
      const base = SHOP_DAILY_GMV[shop] * (0.75 + 0.5 * noise(`${shop}:${d}:gmv`))
      // Never less than what GMV Max alone sold that day: the share stays a share.
      let ads = 0
      for (const c of this.campaignsById.values()) if (c.profile.shop === shop) ads += this.day(c, d).revenue
      const day = d === today ? base * Math.max(0.05, dayFraction(this.now())) : base
      total += Math.max(day, ads * 1.15)
    }
    return Math.round(total * 100) / 100
  }

  /**
   * The shop's GMV between two instants. Each hour is the shop's typical day
   * spread over the clock, never less than GMV Max alone sold in that hour;
   * an hour the window only partly covers counts in part, by the minute.
   */
  async totalGmvBetween(shop: AdsShopKey, fromMs: number, toMs: number): Promise<number> {
    await this.wait()
    const now = this.now()
    const end = Math.min(toMs, now)
    if (!(end > fromMs)) return 0
    const weightSum = SHOP_HOURS.reduce((a, b) => a + b, 0)
    const campaigns = [...this.campaignsById.values()].filter((c) => c.profile.shop === shop)
    let total = 0
    const firstDay = sgDate(fromMs)
    const lastDay = sgDate(end - 1)
    for (let d = firstDay; d <= lastDay; d = addDays(d, 1)) {
      const base = SHOP_DAILY_GMV[shop] * (0.75 + 0.5 * noise(`${shop}:${d}:gmv`))
      const ads = campaigns.map((c) => this.hours(c, d))
      for (let h = 0; h < 24; h++) {
        const start = Date.parse(`${d}T${String(h).padStart(2, '0')}:00:00Z`) - 8 * 3600_000
        const share = hourShare(start, fromMs, end, now)
        if (share <= 0) continue
        const sofar = (Math.min(start + 3600_000, now) - start) / 3600_000
        const shopHour = (base * SHOP_HOURS[h]!) / weightSum * sofar
        const adsHour = ads.reduce((s, x) => s + x[h]!.revenue, 0)
        total += Math.max(shopHour, adsHour * 1.15) * share
      }
    }
    return Math.round(total * 100) / 100
  }

  margin(shop: AdsShopKey): number {
    return MARGINS[shop]
  }
}

/**
 * The one copy the screen uses, so a change survives leaving the tab and
 * coming back (until the page reloads). Latency makes "checking…" visible.
 */
let shared: MockAds | null = null
export function sharedMockAds(): MockAds {
  shared ??= new MockAds({ latencyMs: 450 })
  return shared
}
