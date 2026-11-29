/**
 * Which LIVE room is this phone's, and what the pill shows (Brien, 29 Nov:
 * "so that ashleah's affiliated sales doesnt overlap to mine").
 */
import { describe, it, expect } from 'vitest'
import type { LiveRoom, LiveSales } from '../lib/api'
import { compactMoney, listedBy, money, pickMine, pillView, sgtMs } from './liveSales'

const room = (id: string, over: Partial<LiveRoom> = {}): LiveRoom => ({
  room_id: id, sales: 100, units: 5, orders: 4, cancelled: 0,
  first_at: '2026-12-03 19:00', last_at: '2026-12-03 21:00',
  listings: [], listers: [], ...over,
})
const data = (rooms: LiveRoom[], over: Partial<LiveSales> = {}): LiveSales => ({
  rooms, room_ids_seen: true, checked_at: '2026-12-03T13:30:00Z', ...over,
})
// 21:05 SGT on 3 Dec.
const NOW = Date.parse('2026-12-03T21:05:00+08:00')

describe('pickMine', () => {
  it('takes the room that sold the most of this listing, not the biggest room', () => {
    const ashleah = room('R1', { sales: 5000, units: 200, listings: [{ listing_id: 'THEIRS', units: 199 }, { listing_id: 'MINE', units: 1 }] })
    const ours = room('R2', { sales: 900, units: 30, listings: [{ listing_id: 'MINE', units: 30 }] })
    expect(pickMine([ashleah, ours], 'MINE')).toBe(ours)
  })

  it('on a tie, the room with the latest sale', () => {
    const early = room('R1', { last_at: '2026-12-03 19:30', listings: [{ listing_id: 'L', units: 4 }] })
    const late = room('R2', { last_at: '2026-12-03 20:59', listings: [{ listing_id: 'L', units: 4 }] })
    expect(pickMine([early, late], 'L')).toBe(late)
    expect(pickMine([late, early], 'L')).toBe(late)
  })

  it('never picks the blank room (bought outside a LIVE)', () => {
    const outside = room('', { listings: [{ listing_id: 'L', units: 50 }] })
    const live = room('R9', { listings: [{ listing_id: 'L', units: 2 }] })
    expect(pickMine([outside, live], 'L')).toBe(live)
    expect(pickMine([outside], 'L')).toBeNull()
    expect(pickMine([room('   ', { listings: [{ listing_id: 'L', units: 9 }] })], 'L')).toBeNull()
  })

  it('no listing, or no room sold it: none', () => {
    const r = room('R1', { listings: [{ listing_id: 'OTHER', units: 3 }] })
    expect(pickMine([r], 'L')).toBeNull()
    expect(pickMine([r], '')).toBeNull()
  })
})

describe('pickMine, two streams on one listing and continuations (29 Nov audit)', () => {
  it('a room that ended before another began is an earlier stream: the later one is mine', () => {
    const afternoon = room('R1', { first_at: '2026-12-03 14:00', last_at: '2026-12-03 16:30', listings: [{ listing_id: 'L', units: 40 }] })
    const evening = room('R2', { first_at: '2026-12-03 20:00', last_at: '2026-12-03 21:00', listings: [{ listing_id: 'L', units: 12 }] })
    expect(pickMine([afternoon, evening], 'L')).toBe(evening)
    expect(pickMine([evening, afternoon], 'L')).toBe(evening)
  })

  it('a pause in our LIVE does not hand the pill to a co-host room that opened in the gap', () => {
    const ours = room('R1', { first_at: '2026-12-03 19:00', last_at: '2026-12-03 21:00', listings: [{ listing_id: 'L', units: 40 }] })
    const hers = room('R2', { first_at: '2026-12-03 21:10', last_at: '2026-12-03 21:15', listings: [{ listing_id: 'L', units: 1 }] })
    expect(pickMine([ours, hers], 'L')).toBe(ours)
  })

  it('rooms at the same time are still decided by units, so a stray order never makes hers mine', () => {
    const ours = room('R1', { first_at: '2026-12-03 19:00', last_at: '2026-12-03 20:40', listings: [{ listing_id: 'L', units: 30 }] })
    const hers = room('R2', { first_at: '2026-12-03 19:30', last_at: '2026-12-03 21:04', listings: [{ listing_id: 'L', units: 1 }] })
    expect(pickMine([ours, hers], 'L')).toBe(ours)
  })

  it('a continuation that has not sold yet keeps the stream room of the listing it continues', () => {
    const r = room('R1', { sales: 900, units: 30, listings: [{ listing_id: 'FULL', units: 30 }] })
    expect(pillView(data([r]), 'CONT', NOW)).toEqual({ kind: 'rooms', count: 1 })
    expect(pickMine([r], 'CONT', ['FULL'])).toBe(r)
    expect(pillView(data([r]), 'CONT', NOW, ['FULL'])).toMatchObject({ kind: 'live', sales: 900, units: 30 })
  })
})

describe('pillView', () => {
  it('shows my room, pulsing while the last sale is under ten minutes old', () => {
    const mine = room('R2', { sales: 1388.72, units: 47, last_at: '2026-12-03 21:00', listings: [{ listing_id: 'L', units: 47 }] })
    const v = pillView(data([mine]), 'L', NOW)
    expect(v).toMatchObject({ kind: 'live', sales: 1388.72, units: 47, fresh: true })
    expect(pillView(data([mine]), 'L', NOW + 6 * 60_000)).toMatchObject({ kind: 'live', fresh: false })
  })

  it('no room ids from TikTok: the listing figure, labelled as the listing', () => {
    const d = data([], { room_ids_seen: false, listing: { listing_id: 'L', sales: 250, units: 9, orders: 8, cancelled: 1, first_at: '2026-12-03 19:00' } })
    expect(pillView(d, 'L', NOW)).toEqual({ kind: 'listing', sales: 250, units: 9 })
    // The figure is for another listing than the one now open: not shown.
    expect(pillView(d, 'OTHER', NOW)).toEqual({ kind: 'hidden' })
  })

  it('no room ids and no sales on the listing: hidden', () => {
    const d = data([], { room_ids_seen: false, listing: { listing_id: 'L', sales: 0, units: 0, orders: 0, cancelled: 0, first_at: '' } })
    expect(pillView(d, 'L', NOW)).toEqual({ kind: 'hidden' })
    expect(pillView(data([], { room_ids_seen: false }), 'L', NOW)).toEqual({ kind: 'hidden' })
  })

  it('hidden with no answer, and with nothing sold anywhere', () => {
    expect(pillView(null, 'L', NOW)).toEqual({ kind: 'hidden' })
    expect(pillView(data([]), 'L', NOW)).toEqual({ kind: 'hidden' })
    expect(pillView(data([room('', { listings: [{ listing_id: 'L', units: 3 }] })]), 'L', NOW)).toEqual({ kind: 'hidden' })
  })

  it('rooms sold but none on my listing: the rooms, never somebody else\'s figure', () => {
    const d = data([room('R1', { listings: [{ listing_id: 'THEIRS', units: 5 }] }), room('R2', { listings: [] })])
    expect(pillView(d, 'MINE', NOW)).toEqual({ kind: 'rooms', count: 2 })
    expect(pillView(d, '', NOW)).toEqual({ kind: 'rooms', count: 2 })
  })
})

describe('formatting', () => {
  it('compact money for small phones and tiles', () => {
    expect(compactMoney(0)).toBe('$0')
    expect(compactMoney(388.4)).toBe('$388')
    expect(compactMoney(999.6)).toBe('$1k')
    expect(compactMoney(1388.72)).toBe('$1.4k')
    expect(compactMoney(2394.55)).toBe('$2.4k')
    expect(compactMoney(2000)).toBe('$2k')
    expect(compactMoney(12_345)).toBe('$12.3k')
    expect(compactMoney(123_456)).toBe('$123k')
    expect(compactMoney(1_250_000)).toBe('$1.3M')
    expect(compactMoney(NaN)).toBe('$0')
  })

  it('exact money', () => {
    expect(money(1388.72)).toBe('$1,388.72')
    expect(money(5)).toBe('$5.00')
  })

  it('listers in words', () => {
    expect(listedBy([])).toBe('')
    expect(listedBy(['Ela'])).toBe('listed by Ela')
    expect(listedBy(['Ela', 'Ashleah'])).toBe('listed by Ela and Ashleah')
    expect(listedBy(['A', 'B', 'C', 'D'])).toBe('listed by A, B and 2 more')
  })

  it('Singapore stamps read as Singapore time', () => {
    expect(sgtMs('2026-12-03 21:00')).toBe(Date.parse('2026-12-03T13:00:00Z'))
    expect(sgtMs('')).toBeNaN()
  })
})
