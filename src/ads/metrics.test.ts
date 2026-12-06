import { describe, it, expect } from 'vitest'
import { blendedProfitRoi, contribution, daysLeft, profitRoi, roas } from './metrics'
import { loadDashboard, metric } from './dashboard'
import { MockAds } from './mock'
import type { AdsSource, GmvMaxReportRow, ShopSalesSource, MarginSource } from './types'

describe('the Ads maths', () => {
  it('ROAS is GMV over spend, and none without spend', () => {
    expect(roas(50, 360)).toBeCloseTo(7.2)
    expect(roas(0, 100)).toBeNull()
  })

  it('Profit ROI takes the margin off first: ROAS 3 at 30% loses money', () => {
    // (300 × 0.3 − 100) ÷ 100 = −10%
    expect(profitRoi(100, 300, 0.3)).toBeCloseTo(-0.1)
    // (720 × 0.3 − 100) ÷ 100 = +116%
    expect(profitRoi(100, 720, 0.3)).toBeCloseTo(1.16)
    expect(profitRoi(0, 720, 0.3)).toBeNull()
  })

  it('blends Profit ROI by what each shop sold, not by averaging margins', () => {
    const parts = [
      { spend: 100, revenue: 700, margin: 0.3 }, // gross 210
      { spend: 20, revenue: 42, margin: 0.42 }, // gross 17.64
    ]
    expect(blendedProfitRoi(parts)).toBeCloseTo((210 + 17.64 - 120) / 120)
  })

  it('sales contribution is GMV Max revenue over the whole shop GMV, capped at 100%', () => {
    expect(contribution(250, 1000)).toBeCloseTo(0.25)
    expect(contribution(1200, 1000)).toBe(1)
    expect(contribution(10, 0)).toBeNull()
  })

  it('the balance lasts whole days at the current spend', () => {
    expect(daysLeft(148.2, 33)).toBe(4)
    expect(daysLeft(100, 0)).toBeNull()
  })

  it('reads report metrics as numbers, and junk as 0 rather than NaN', () => {
    expect(metric('12.50')).toBe(12.5)
    expect(metric('')).toBe(0)
    expect(metric('n/a')).toBe(0)
    expect(metric(undefined)).toBe(0)
  })
})

describe('loadDashboard', () => {
  const now = Date.parse('2026-12-06T10:00:00+08:00')

  it('adds up exactly the report rows in the period, per shop and in total', async () => {
    const mock = new MockAds({ now: () => now })
    const d = await loadDashboard(mock, ['HZ', 'TM', 'PM'], '7d', now)
    expect(d.start).toBe('2026-11-30')
    expect(d.end).toBe('2026-12-06')
    for (const s of d.shops) {
      const rows = (await mock.report(s.advertiser_id, d.start, d.end)) as GmvMaxReportRow[]
      const spend = rows.reduce((t, r) => t + Number(r.metrics.cost), 0)
      const revenue = rows.reduce((t, r) => t + Number(r.metrics.gross_revenue), 0)
      expect(s.range.spend).toBeCloseTo(spend, 6)
      expect(s.range.revenue).toBeCloseTo(revenue, 6)
      expect(s.range.roas).toBeCloseTo(revenue / spend, 6)
      expect(s.profitRoi).toBeCloseTo((revenue * mock.margin(s.shop) - spend) / spend, 6)
      expect(s.contribution).toBeCloseTo(revenue / (await mock.totalGmv(s.shop, d.start, d.end)), 6)
    }
    const spend = d.shops.reduce((t, s) => t + s.range.spend, 0)
    const revenue = d.shops.reduce((t, s) => t + s.range.revenue, 0)
    expect(d.totals.spend).toBeCloseTo(spend, 6)
    expect(d.totals.roas).toBeCloseTo(revenue / spend, 6)
    expect(d.totals.contribution).toBeCloseTo(revenue / d.totals.shopGmv, 6)
    expect(d.series).toHaveLength(7)
    expect(d.shops.map((s) => s.shop)).toEqual(['HZ', 'TM', 'PM'])
  })

  it('takes the contribution denominator from the shop sales source, not from the ads', async () => {
    const mock = new MockAds({ now: () => now })
    const source: AdsSource & ShopSalesSource & MarginSource = Object.assign(Object.create(mock), {
      totalGmv: async () => 4000,
      margin: () => 0.5,
    })
    const d = await loadDashboard(source, ['HZ'], 'today', now)
    expect(d.shops[0]!.shopGmv).toBe(4000)
    expect(d.totals.contribution).toBeCloseTo(d.totals.revenue / 4000, 6)
    expect(d.totals.profitRoi).toBeCloseTo((d.totals.revenue * 0.5 - d.totals.spend) / d.totals.spend, 6)
  })

  it('shows thirty bars for 30 days and seven for today', async () => {
    const mock = new MockAds({ now: () => now })
    expect((await loadDashboard(mock, ['PM'], '30d', now)).series).toHaveLength(30)
    expect((await loadDashboard(mock, ['PM'], 'today', now)).series).toHaveLength(7)
  })
})
