import type { LiveRoom, LiveSales } from '../lib/api'

/**
 * What the live sales pill shows, worked out from one `liveSales` answer.
 *
 * Brien, 29 Nov: "have a live sales amt here … that shows how much we did
 * during this current livestream … so that ashleah's affiliated sales doesnt
 * overlap to mine". In India two phones stream at once, each on its own
 * listing, and TikTok tags each order line with the LIVE room it was bought
 * in. So "mine" is the room that sold the most of THIS phone's listing, never
 * the shop's total for the evening, which would add Ashleah's room to ours.
 */

/** A sale this recent means the stream is still going: the dot pulses. */
export const FRESH_MS = 10 * 60_000

/** 'YYYY-MM-DD HH:mm' in Singapore time, as an instant. NaN when unreadable. */
export function sgtMs(at: string): number {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(at ?? '')) return NaN
  return Date.parse(`${at.slice(0, 10)}T${at.slice(11, 16)}:00+08:00`)
}

const unitsOn = (room: LiveRoom, ids: readonly string[]) =>
  room.listings.reduce((n, l) => (ids.includes(l.listing_id) ? n + (l.units ?? 0) : n), 0)

/** Rooms that are a LIVE at all. A blank room_id is "not bought in a LIVE". */
export const liveRooms = (rooms: LiveRoom[]) => rooms.filter((r) => (r.room_id ?? '').trim() !== '')

/**
 * This phone's LIVE room: of the rooms that sold this listing, the one that
 * sold the most of it; on a tie, the one with the latest sale.
 *
 * Most units on the listing rather than "any room that sold it", because a
 * viewer in Ashleah's room can still tap our listing in the shop tab, and
 * that one stray order must not make her room ours.
 *
 * Two exceptions (29 Nov audit):
 *  - A room whose last sale came before another candidate room had even
 *    started is an earlier stream, and is passed over. One listing is often
 *    streamed twice in the 12 hours the backend reads (an afternoon LIVE that
 *    sold 40, an evening one that has sold 12 so far), and the pill showed
 *    the afternoon's figure until the evening passed it. Rooms that overlap in
 *    time (Ela's and Ashleah's, at once) are still decided by units.
 *  - `also`: the listings this one continues (a full listing's continuation
 *    is the same stream). Their units count as this listing's, so opening a
 *    continuation that has not sold yet keeps the stream's room rather than
 *    falling back to "1 LIVE" with no figures.
 */
export function pickMine(rooms: LiveRoom[], listingId: string, also: readonly string[] = []): LiveRoom | null {
  if (!listingId) return null
  const ids = [listingId, ...also]
  const sold = liveRooms(rooms).filter((r) => unitsOn(r, ids) > 0)
  // Only a clear gap marks a room as an earlier stream: an hour with no sale
  // before the other room's first. A pause in our own LIVE must not hand the
  // pill to a co-host's room that sold one stray unit of our listing
  // (review, 29 Nov audit).
  const GAP_MS = 60 * 60_000
  const later = sold.filter(
    (r) => !sold.some((o) => o !== r && sgtMs(r.last_at) + GAP_MS < sgtMs(o.first_at)),
  )
  // Never empty for sane times; a room whose first sale is after its last is not.
  const current = later.length ? later : sold
  let best: LiveRoom | null = null
  for (const r of current) {
    const u = unitsOn(r, ids)
    if (
      !best ||
      u > unitsOn(best, ids) ||
      (u === unitsOn(best, ids) && (sgtMs(r.last_at) || 0) > (sgtMs(best.last_at) || 0))
    ) {
      best = r
    }
  }
  return best
}

export type PillView =
  | { kind: 'hidden' }
  /** This phone's LIVE room. `fresh`: a sale within the last ten minutes. */
  | { kind: 'live'; sales: number; units: number; fresh: boolean; room: LiveRoom }
  /** TikTok sends no room ids yet: the listing's own figure over the window. */
  | { kind: 'listing'; sales: number; units: number }
  /** LIVE rooms sold, none of them this listing (or no listing opened yet). */
  | { kind: 'rooms'; count: number }

export function pillView(
  data: LiveSales | null,
  listingId: string,
  now = Date.now(),
  /** The listings `listingId` continues: the same stream (see pickMine). */
  also: readonly string[] = [],
): PillView {
  if (!data) return { kind: 'hidden' }
  if (!data.room_ids_seen) {
    const l = data.listing
    if (l && listingId && l.listing_id === listingId && (l.units > 0 || l.sales > 0)) {
      return { kind: 'listing', sales: l.sales, units: l.units }
    }
    return { kind: 'hidden' }
  }
  const mine = pickMine(data.rooms, listingId, also)
  if (mine && (mine.units > 0 || mine.sales > 0)) {
    const last = sgtMs(mine.last_at)
    return {
      kind: 'live',
      sales: mine.sales,
      units: mine.units,
      fresh: Number.isFinite(last) && now - last <= FRESH_MS,
      room: mine,
    }
  }
  const count = liveRooms(data.rooms).filter((r) => r.units > 0 || r.sales > 0).length
  return count > 0 ? { kind: 'rooms', count } : { kind: 'hidden' }
}

/** "$1,388.72": the exact figure, for the full pill and every title. */
export function money(n: number): string {
  return `$${(Number.isFinite(n) ? n : 0).toLocaleString('en-SG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

/**
 * "$29,412": the whole dollars of the amount, cents dropped (never rounded
 * up), for a tile too narrow for cents at a readable size (Orders, 6 Dec).
 * Truncated so the tile can never claim more than the exact figure beside it:
 * rounding showed $29,412.55 as "$29,413" and $9,999,999.99 as "$10,000,000".
 * Never the only place the figure is shown: the exact one is the title and
 * the accessible name.
 */
export function wholeMoney(n: number): string {
  // Through whole cents first, so 0.1 + 0.2 style noise (29412.999999…) is not
  // truncated a dollar short of what money() shows.
  const v = Math.trunc(Math.round((Number.isFinite(n) ? n : 0) * 100) / 100)
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-SG', { maximumFractionDigits: 0 })}`
}

/**
 * "$1.4k": short enough for a 320 px header or a tile a third of a phone
 * wide. Never the only place the figure is shown: the exact one goes in a
 * title and the accessible name beside it.
 */
export function compactMoney(n: number): string {
  const v = Number.isFinite(n) ? n : 0
  const sign = v < 0 ? '-' : ''
  const a = Math.abs(v)
  const trim = (s: string) => s.replace(/\.0$/, '')
  // 999.6 rounds to 1000: that is "$1k", not "$1000".
  if (a < 999.5) return `${sign}$${Math.round(a)}`
  if (a < 99_950) return `${sign}$${trim((a / 1000).toFixed(1))}k`
  if (a < 999_500) return `${sign}$${Math.round(a / 1000)}k`
  return `${sign}$${trim((a / 1_000_000).toFixed(1))}M`
}

/** "21:47", with the day too when it was not today in Singapore. */
export function sgtClock(at: string, now = Date.now()): string {
  if (!at) return ''
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
  const hm = at.slice(11, 16)
  if (at.slice(0, 10) === today) return hm
  const [, m, d] = at.slice(0, 10).split('-')
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${Number(d)} ${months[Number(m) - 1] ?? m} ${hm}`
}

/** "listed by Ela", "listed by Ela and Ashleah", "listed by Ela, Liz and 2 more". */
export function listedBy(listers: string[]): string {
  const names = listers.filter((n) => (n ?? '').trim())
  if (!names.length) return ''
  if (names.length === 1) return `listed by ${names[0]}`
  if (names.length === 2) return `listed by ${names[0]} and ${names[1]}`
  return `listed by ${names[0]}, ${names[1]} and ${names.length - 2} more`
}

/** A backend pasted before 29 Nov answers with "Unknown action: liveSales". */
export function isUnknownAction(e: unknown): boolean {
  return /unknown action/i.test(e instanceof Error ? e.message : String(e))
}
