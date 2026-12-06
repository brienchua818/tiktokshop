import type { GmvMaxCampaign } from './types'
import { sgd } from './metrics'

/**
 * The guard rails on a change. Brien's defaults, 6 Dec.
 *
 * The cap is this app's, not TikTok's: the most all of one shop's ON
 * campaigns may budget per day together. A change past it is refused here,
 * before anything is sent. Raising it is a code change on purpose.
 */
export const DAILY_BUDGET_CAP_SGD = 200

/** A budget change bigger than this, either way, asks a second time. */
export const BIG_CHANGE_SGD = 50

/**
 * Lowest daily budget the app will send. A PLACEHOLDER: TikTok's own GMV Max
 * minimum has not been read from its documentation yet. Check it, record it in
 * apps-script/LIMITS.md, and set this to it before the tab talks to TikTok.
 */
export const MIN_DAILY_BUDGET_SGD = 10

/** ROI target bounds the app will send. Placeholders, as above. */
export const MIN_ROAS_BID = 0.5
export const MAX_ROAS_BID = 50

/** What every ON campaign in a shop budgets per day, with one campaign's budget or state replaced. */
export function shopDailyTotal(
  campaigns: GmvMaxCampaign[],
  override?: { campaign_id: string; budget?: number; on?: boolean },
): number {
  return campaigns.reduce((sum, c) => {
    const isIt = override?.campaign_id === c.campaign_id
    const on = isIt && override?.on !== undefined ? override.on : c.operation_status === 'ENABLE'
    const budget = isIt && override?.budget !== undefined ? override.budget : c.budget
    return on ? sum + budget : sum
  }, 0)
}

export type BudgetCheck =
  | { ok: false; reason: string }
  | { ok: true; big: boolean; delta: number; shopTotal: number }

/**
 * May this campaign's daily budget become `next`? `shopCampaigns` is every
 * campaign in the same shop, this one included.
 */
export function checkBudget(
  shopCampaigns: GmvMaxCampaign[],
  campaignId: string,
  next: number,
  cap = DAILY_BUDGET_CAP_SGD,
): BudgetCheck {
  const c = shopCampaigns.find((x) => x.campaign_id === campaignId)
  if (!c) return { ok: false, reason: 'That campaign is not in this shop any more. Refresh and try again.' }
  if (!Number.isFinite(next)) return { ok: false, reason: 'Type a budget in dollars.' }
  if (next < MIN_DAILY_BUDGET_SGD) return { ok: false, reason: `The lowest daily budget is ${sgd(MIN_DAILY_BUDGET_SGD)}.` }
  const total = shopDailyTotal(shopCampaigns, { campaign_id: campaignId, budget: next })
  if (total > cap) {
    return {
      ok: false,
      reason: `This shop's ON campaigns would budget ${sgd(total)}/day together, over this app's ${sgd(cap)}/day limit.`,
    }
  }
  const delta = next - c.budget
  return { ok: true, big: Math.abs(delta) > BIG_CHANGE_SGD, delta, shopTotal: total }
}

/** May this campaign be turned on without taking the shop past the cap? */
export function checkTurnOn(shopCampaigns: GmvMaxCampaign[], campaignId: string, cap = DAILY_BUDGET_CAP_SGD): { ok: true } | { ok: false; reason: string } {
  const total = shopDailyTotal(shopCampaigns, { campaign_id: campaignId, on: true })
  if (total > cap) {
    return {
      ok: false,
      reason: `Turning this on makes the shop's ON campaigns budget ${sgd(total)}/day together, over this app's ${sgd(cap)}/day limit. Lower a budget first.`,
    }
  }
  return { ok: true }
}

export function checkRoasBid(next: number): { ok: true } | { ok: false; reason: string } {
  if (!Number.isFinite(next)) return { ok: false, reason: 'Type an ROI target, like 5.5.' }
  if (next < MIN_ROAS_BID || next > MAX_ROAS_BID) return { ok: false, reason: `Keep the ROI target between ${MIN_ROAS_BID} and ${MAX_ROAS_BID}.` }
  return { ok: true }
}
