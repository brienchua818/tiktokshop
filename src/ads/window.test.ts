import { describe, it, expect } from 'vitest'
import {
  clockLabel,
  defaultWindow,
  floorMinute,
  fromSgParts,
  LIVE_KEY,
  loadLiveWindow,
  quickWindow,
  resolveWindow,
  saveLiveWindow,
  sgParts,
  spanLabel,
  whenLabel,
  windowLabel,
  windowProblem,
} from './window'
import { MockAds, hourShare, apportion } from './mock'
import { loadDashboard, type FullSource } from './dashboard'

/** 10:15:30 pm, Wed 9 Dec 2026, Singapore (14:15:30 UTC). */
const NOW = Date.UTC(2026, 11, 9, 14, 15, 30)
const at = (h: number, m: number, date = '2026-12-09') => fromSgParts(date, h, m)

function memoryStorage(seed: Record<string, string> = {}) {
  const data = { ...seed }
  return { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), data }
}

describe('Singapore time', () => {
  it('reads the Singapore clock whatever the phone’s zone', () => {
    expect(sgParts(NOW)).toEqual({ date: '2026-12-09', hour: 22, minute: 15 })
    // 16:30 UTC is already the next day in Singapore.
    expect(sgParts(Date.UTC(2026, 11, 9, 16, 30))).toEqual({ date: '2026-12-10', hour: 0, minute: 30 })
    expect(fromSgParts('2026-12-10', 0, 30)).toBe(Date.UTC(2026, 11, 9, 16, 30))
  })
  it('words a time and a window as the header shows them', () => {
    expect(clockLabel(at(20, 0))).toBe('8:00 pm')
    expect(clockLabel(at(0, 5))).toBe('12:05 am')
    expect(clockLabel(at(12, 0))).toBe('12:00 pm')
    expect(whenLabel(at(20, 0, '2026-12-10'))).toBe('Thu 10 Dec · 8:00 pm')
    expect(spanLabel(2 * 3600_000 + 15 * 60_000)).toBe('2 h 15 m')
    expect(spanLabel(45 * 60_000)).toBe('45 m')
    expect(windowLabel({ from: at(20, 0), to: 'now' }, at(22, 15))).toBe('Live · 8:00 pm – now, 2 h 15 m')
    expect(windowLabel({ from: at(22, 0, '2026-12-08'), to: at(1, 15) }, NOW)).toBe('Live · Tue 8 Dec 10:00 pm – 1:15 am, 3 h 15 m')
  })
})

describe('the window', () => {
  it('opens on today and now, To following the clock, and asks for a start', () => {
    const w = defaultWindow(NOW)
    expect(w).toEqual({ from: floorMinute(NOW), to: 'now' })
    expect(windowProblem(w, NOW)).toBe('Scroll From back to when the live started.')
  })
  it('lets Now follow the clock', () => {
    const w = { from: at(20, 0), to: 'now' as const }
    expect(resolveWindow(w, NOW).to).toBe(NOW)
    expect(resolveWindow(w, NOW + 600_000).to).toBe(NOW + 600_000)
    expect(windowProblem(w, NOW)).toBeNull()
  })
  it('refuses a window back to front, in the future or over 7 days', () => {
    expect(windowProblem({ from: at(21, 0), to: at(20, 0) }, NOW)).toBe('From must be before To.')
    expect(windowProblem({ from: at(20, 0), to: at(20, 0) }, NOW)).toBe('From must be before To.')
    expect(windowProblem({ from: at(20, 0), to: at(22, 16) }, NOW)).toMatch(/future/)
    // The minute we are in is not the future.
    expect(windowProblem({ from: at(20, 0), to: at(22, 15) }, NOW)).toBeNull()
    expect(windowProblem({ from: at(23, 0), to: 'now' }, NOW)).toMatch(/future/)
    expect(windowProblem({ from: NOW - 7 * 86_400_000 - 60_000, to: 'now' }, NOW)).toMatch(/7 days/)
    expect(windowProblem({ from: NOW - 7 * 86_400_000, to: 'now' }, NOW)).toBeNull()
  })
  it('quick picks end now; Since 6 pm is last night’s before 6 pm', () => {
    expect(quickWindow('last2h', NOW)).toEqual({ from: at(20, 15), to: 'now' })
    expect(quickWindow('last4h', NOW)).toEqual({ from: at(18, 15), to: 'now' })
    expect(quickWindow('since6pm', NOW)).toEqual({ from: at(18, 0), to: 'now' })
    expect(quickWindow('since6pm', at(1, 30))).toEqual({ from: at(18, 0, '2026-12-08'), to: 'now' })
  })
})

describe('remembering the window', () => {
  it('keeps the last window while it is recent and readable', () => {
    const s = memoryStorage()
    saveLiveWindow({ from: at(20, 0), to: 'now' }, s)
    expect(JSON.parse(s.data[LIVE_KEY]!)).toEqual({ from: at(20, 0), to: 'now' })
    expect(loadLiveWindow(NOW, s)).toEqual({ from: at(20, 0), to: 'now' })
    // A day and more later it is not offered again.
    expect(loadLiveWindow(NOW + 25 * 3600_000, s)).toBeNull()
  })
  it('is safe with no storage, blocked storage or junk', () => {
    expect(loadLiveWindow(NOW, null)).toBeNull()
    const throws = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('QuotaExceeded') } }
    expect(loadLiveWindow(NOW, throws)).toBeNull()
    expect(() => saveLiveWindow({ from: at(20, 0), to: 'now' }, throws)).not.toThrow()
    expect(loadLiveWindow(NOW, memoryStorage({ [LIVE_KEY]: '{not json' }))).toBeNull()
    expect(loadLiveWindow(NOW, memoryStorage({ [LIVE_KEY]: JSON.stringify({ from: 'x', to: 'now' }) }))).toBeNull()
    expect(loadLiveWindow(NOW, memoryStorage({ [LIVE_KEY]: JSON.stringify({ from: at(21, 0), to: at(20, 0) }) }))).toBeNull()
  })
})

describe('hourly figures', () => {
  it('shares out a part hour by the minute, the hour we are in by its elapsed part', () => {
    const h = at(20, 0)
    expect(hourShare(h, at(20, 30), at(23, 0), NOW)).toBeCloseTo(0.5)
    expect(hourShare(h, at(19, 0), at(20, 15), NOW)).toBeCloseTo(0.25)
    expect(hourShare(h, at(21, 0), at(23, 0), NOW)).toBe(0)
    // 10 pm hour, 15.5 minutes gone, window from 10:00: all of it so far.
    expect(hourShare(at(22, 0), at(22, 0), NOW, NOW)).toBeCloseTo(1)
    expect(hourShare(at(23, 0), at(22, 0), NOW, NOW)).toBe(0)
  })
  it('apportions to the cent and the order exactly', () => {
    const parts = apportion(10, [1, 1, 1], 0.01)
    expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(10, 9)
    expect(apportion(7, [3, 1, 0], 1)).toEqual([5, 2, 0])
  })
  it('hourly rows add up to the daily report; none from hours to come', async () => {
    const mock = new MockAds({ now: () => NOW })
    for (const date of ['2026-12-08', '2026-12-09']) {
      const day = await mock.report('mock-adv-hz', date, date)
      const hours = await mock.reportHourly('mock-adv-hz', date, date)
      const sum = (rows: { metrics: { cost: string; orders: string } }[], k: 'cost' | 'orders') => rows.reduce((s, r) => s + Number(r.metrics[k]), 0)
      expect(sum(hours, 'cost')).toBeCloseTo(sum(day, 'cost'), 6)
      expect(sum(hours, 'orders')).toBe(sum(day, 'orders'))
    }
    const today = await mock.reportHourly('mock-adv-hz', '2026-12-09', '2026-12-09')
    expect(Math.max(...today.map((r) => Number(r.dimensions.stat_time_hour.slice(11, 13))))).toBe(22)
  })
})

describe('the dashboard for a live window', () => {
  const mock = new MockAds({ now: () => NOW })
  const source: FullSource = mock

  it('covers exactly the window: tiles, shops, campaigns and the chart agree', async () => {
    const d = await loadDashboard(source, ['HZ', 'TM', 'PM'], 'live', NOW, { from: at(20, 0), to: 'now' })
    expect(d.range).toBe('live')
    expect(d.window).toEqual({ from: at(20, 0), to: NOW, now: true })
    expect(d.seriesUnit).toBe('hour')
    expect(d.series.map((p) => p.date)).toEqual(['2026-12-09 20:00', '2026-12-09 21:00', '2026-12-09 22:00'])
    const shopSpend = d.shops.reduce((s, v) => s + v.range.spend, 0)
    expect(d.totals.spend).toBeCloseTo(shopSpend, 6)
    for (const v of d.shops) {
      expect(v.campaigns.reduce((s, c) => s + c.range.spend, 0)).toBeCloseTo(v.range.spend, 1)
      expect(v.contribution ?? 0).toBeLessThanOrEqual(1)
    }
    expect(d.series.reduce((s, p) => s + p.spend, 0)).toBeCloseTo(d.totals.spend, 1)
  })

  it('a window inside an hour takes that part of it', async () => {
    const whole = await loadDashboard(source, ['HZ'], 'live', NOW, { from: at(20, 0), to: at(21, 0) })
    const half = await loadDashboard(source, ['HZ'], 'live', NOW, { from: at(20, 0), to: at(20, 30) })
    expect(half.totals.spend).toBeCloseTo(whole.totals.spend / 2, 1)
    expect(half.series).toHaveLength(1)
  })

  it('charts days, not hours, past 48 hours, and spans midnight', async () => {
    const d = await loadDashboard(source, ['HZ'], 'live', NOW, { from: at(20, 0, '2026-12-06'), to: 'now' })
    expect(d.seriesUnit).toBe('day')
    expect(d.series.map((p) => p.date)).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09'])
    const night = await loadDashboard(source, ['HZ'], 'live', NOW, { from: at(22, 0, '2026-12-08'), to: at(2, 0) })
    expect(night.series).toHaveLength(4)
    expect(night.start).toBe('2026-12-08')
    expect(night.end).toBe('2026-12-09')
  })

  it('refuses a window it cannot read, and keeps the day ranges as they were', async () => {
    await expect(loadDashboard(source, ['HZ'], 'live', NOW, { from: at(21, 0), to: at(20, 0) })).rejects.toThrow('From must be before To.')
    await expect(loadDashboard(source, ['HZ'], 'live', NOW)).rejects.toThrow(/live window/)
    const week = await loadDashboard(source, ['HZ'], '7d', NOW)
    expect(week.seriesUnit).toBe('day')
    expect(week.series).toHaveLength(7)
    expect(week.window).toBeUndefined()
  })
})
