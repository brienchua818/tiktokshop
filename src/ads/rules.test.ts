import { describe, it, expect } from 'vitest'
import { BIG_CHANGE_SGD, checkBudget, checkTurnOn, DAILY_BUDGET_CAP_SGD, parseAmount, shopDailyTotal } from './rules'
import { adsTabVisible, canControlAds } from './access'
import type { GmvMaxCampaign } from './types'

const camp = (id: string, budget: number, on = true): GmvMaxCampaign => ({
  campaign_id: id,
  campaign_name: id,
  shopping_ads_type: 'PRODUCT',
  operation_status: on ? 'ENABLE' : 'DISABLE',
  budget,
  roas_bid: 5,
})

describe('the budget guard rails', () => {
  const shop = [camp('a', 50), camp('b', 60), camp('c', 30, false)]

  it('defaults to Brien’s numbers: S$200/day per shop, second check over S$50', () => {
    expect(DAILY_BUDGET_CAP_SGD).toBe(200)
    expect(BIG_CHANGE_SGD).toBe(50)
  })

  it('counts only ON campaigns toward the shop total', () => {
    expect(shopDailyTotal(shop)).toBe(110)
    expect(shopDailyTotal(shop, { campaign_id: 'c', on: true })).toBe(140)
  })

  it('allows a small change with one confirmation', () => {
    const r = checkBudget(shop, 'a', 80)
    expect(r).toMatchObject({ ok: true, big: false, delta: 30, shopTotal: 140 })
  })

  it('asks a second time for a change over S$50, up or down', () => {
    expect(checkBudget(shop, 'a', 101)).toMatchObject({ ok: true, big: true })
    expect(checkBudget(shop, 'a', 100)).toMatchObject({ ok: true, big: false })
    expect(checkBudget([camp('a', 120)], 'a', 60)).toMatchObject({ ok: true, big: true, delta: -60 })
  })

  it('refuses a budget that takes the shop past the cap', () => {
    const r = checkBudget(shop, 'a', 141)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/S\$201\/day.*S\$200\/day/)
    expect(checkBudget(shop, 'a', 140).ok).toBe(true)
  })

  it('refuses turning a campaign on when that breaks the cap', () => {
    const full = [camp('a', 100), camp('b', 80), camp('c', 30, false)]
    expect(checkTurnOn(full, 'c').ok).toBe(false)
    expect(checkTurnOn(shop, 'c').ok).toBe(true)
  })

  it('refuses a budget under the minimum, or not a number', () => {
    expect(checkBudget(shop, 'a', 5).ok).toBe(false)
    expect(checkBudget(shop, 'a', NaN).ok).toBe(false)
    expect(checkBudget(shop, 'zz', 60).ok).toBe(false)
  })
})

describe('who sees the Ads tab', () => {
  it('only admins, only in Studio, only with the flag on', () => {
    expect(adsTabVisible({ flag: true, skin: 'studio', admin: true })).toBe(true)
    expect(adsTabVisible({ flag: true, skin: 'classic', admin: true })).toBe(false)
    expect(adsTabVisible({ flag: true, skin: 'studio', admin: false })).toBe(false)
    expect(adsTabVisible({ flag: false, skin: 'studio', admin: true })).toBe(false)
  })

  it('controls are for admins only, by role, never by a list of addresses', () => {
    expect(canControlAds({ admin: true })).toBe(true)
    expect(canControlAds({ admin: false })).toBe(false)
    expect(canControlAds({})).toBe(false)
    expect(canControlAds(null)).toBe(false)
  })
})

describe('reading a typed amount', () => {
  it('takes digits with up to two decimal places, with or without S$', () => {
    expect(parseAmount('80')).toBe(80)
    expect(parseAmount(' S$80.4 ')).toBe(80.4)
    expect(parseAmount('5.25')).toBe(5.25)
  })

  it('refuses what it would otherwise turn into a different valid number', () => {
    // Stripping characters made these 80, 45 and 12.
    for (const t of ['-80', '4,5', '1e2', '', '80.123', '8 0', 'abc']) expect(parseAmount(t), t).toBeNaN()
  })
})
