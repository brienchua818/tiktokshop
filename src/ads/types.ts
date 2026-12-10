/**
 * The Ads tab's data, shaped like TikTok's Marketing API (Business API v1.3)
 * as researched for GMV Max, so the mock in mock.ts can later be swapped for
 * a real client without the screen changing.
 *
 * NOT YET VERIFIED against a live account: the developer app does not exist
 * yet (Brien creates it after India). Field names follow the published docs
 * as read during planning; endpoint paths and exact fields must be checked,
 * and their limits recorded in apps-script/LIMITS.md, before any of this
 * talks to TikTok (CLAUDE.md: read the limits first).
 *
 * Like the real API, report metrics arrive as STRINGS. They are parsed once,
 * in dashboard.ts, never compared as text.
 */

/** The three shops the Ads tab knows. Keys, not TikTok ids. */
export type AdsShopKey = 'HZ' | 'TM' | 'PM'
export const ADS_SHOPS: { key: AdsShopKey; brand: string }[] = [
  { key: 'HZ', brand: 'HOUZE' },
  { key: 'TM', brand: 'Table Matters' },
  { key: 'PM', brand: 'Painting Matters' },
]

/** One ad account (advertiser), one per shop. */
export interface AdAccount {
  advertiser_id: string
  shop_key: AdsShopKey
  /** ISO 4217. Singapore dollars for all three today. */
  currency: 'SGD'
}

/** `operation_status` as the campaign endpoints use it. */
export type OperationStatus = 'ENABLE' | 'DISABLE'

/** Product GMV Max promotes the catalogue; LIVE GMV Max promotes a LIVE. */
export type GmvMaxType = 'PRODUCT' | 'LIVE'

/** A GMV Max campaign, as the campaign list returns it. */
export interface GmvMaxCampaign {
  campaign_id: string
  campaign_name: string
  /** Product or LIVE GMV Max. */
  shopping_ads_type: GmvMaxType
  operation_status: OperationStatus
  /** Daily budget, in the account currency. */
  budget: number
  /** The ROI target TikTok optimises for (TikTok's "ROI" is revenue ÷ cost: a ROAS). */
  roas_bid: number
  /** TikTok's own suggestions, when it offers them. */
  recommended_budget?: number
  recommended_roas_bid?: number
}

/** One row of `gmv_max/report/get`, dimensions campaign_id × stat_time_day. */
export interface GmvMaxReportRow {
  dimensions: { campaign_id: string; stat_time_day: string }
  metrics: { cost: string; gross_revenue: string; roi: string; orders: string }
}

/**
 * One row of the same report with the hourly breakdown: dimensions
 * campaign_id × stat_time_hour ("YYYY-MM-DD HH:00:00", the advertiser's time
 * zone, Singapore). TikTok's reports go no finer than the hour, so a Live
 * window that starts or ends inside an hour shares that hour out by the
 * minute (dashboard.ts). The hour we are in holds only what has happened so far.
 */
export interface GmvMaxHourlyReportRow {
  dimensions: { campaign_id: string; stat_time_hour: string }
  metrics: { cost: string; gross_revenue: string; roi: string; orders: string }
}

/** The ad account's balance. */
export interface AdvertiserBalance {
  advertiser_id: string
  balance: string
  currency: 'SGD'
}

/** A write, always an ABSOLUTE value: never "+S$10", which replays as +S$20. */
export type CampaignPatch = { budget?: number; roas_bid?: number }

/**
 * Everything the Ads tab reads from or writes to TikTok.
 *
 * Writes resolve when TikTok accepted the request; they say nothing about
 * what TikTok now holds. The screen re-reads afterwards and compares
 * (dashboard.ts), because a lost reply is "not sure", never "failed".
 */
export interface AdsSource {
  /**
   * True for the prototype's test copy (mock.ts). The screen words results
   * from it ("saved to the test copy"), so it never says TikTok confirmed a
   * change that never reached TikTok.
   */
  readonly testData?: boolean
  accounts(): Promise<AdAccount[]>
  campaigns(advertiserId: string): Promise<GmvMaxCampaign[]>
  /** Inclusive Singapore dates, YYYY-MM-DD. */
  report(advertiserId: string, startDate: string, endDate: string): Promise<GmvMaxReportRow[]>
  /**
   * The hourly report for inclusive Singapore dates, for the Live window.
   * Optional: a source without it offers Today / 7 days / 30 days only.
   */
  reportHourly?(advertiserId: string, startDate: string, endDate: string): Promise<GmvMaxHourlyReportRow[]>
  balance(advertiserId: string): Promise<AdvertiserBalance>
  updateCampaign(advertiserId: string, campaignId: string, patch: CampaignPatch): Promise<void>
  setStatus(advertiserId: string, campaignId: string, status: OperationStatus): Promise<void>
}

/**
 * The shop's whole GMV for a period: the denominator of sales contribution.
 *
 * Mocked in the prototype. Later it is the app's own Orders data
 * (`api.orderSummary(shopId, window).total_revenue`), not an ads endpoint,
 * so the share compares like with like on the app's own count of sales.
 */
export interface ShopSalesSource {
  totalGmv(shop: AdsShopKey, startDate: string, endDate: string): Promise<number>
  /**
   * The shop's whole GMV between two instants (epoch ms, [from, to)), for the
   * Live window. Later from the app's own orders, which carry their times.
   */
  totalGmvBetween?(shop: AdsShopKey, fromMs: number, toMs: number): Promise<number>
}

/**
 * The gross margin on what GMV Max sells, for Profit ROI.
 *
 * Mocked per shop for now (a blended figure). Later from the Profit tab's
 * costs, or a per-shop setting Brien keeps.
 */
export interface MarginSource {
  margin(shop: AdsShopKey): number
}
