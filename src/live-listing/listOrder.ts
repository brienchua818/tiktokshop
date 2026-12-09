import type { Listing } from '../types'
import type { ListingMove, ListingStock } from '../lib/api'

/**
 * The Live Listing list's order, sorts and moves (Brien, 9 Dec: "re-order the
 * listings, and maybe even have a sort feature").
 *
 * Two different things, kept apart on purpose:
 *
 *  - "My order" is the TEAM's order. It lives in the Listings tab (`position`)
 *    so every phone on a stream sees the same list, and it changes only by
 *    Arrange, as moves by neighbour (see `applyMoves`).
 *  - Every other sort is a VIEW on this phone. It never changes the shared
 *    order and is remembered per device.
 */

export type SortMode = 'mine' | 'newest' | 'oldest' | 'title' | 'sold' | 'stock'

export const SORTS: { id: SortMode; label: string; hint: string }[] = [
  { id: 'mine', label: 'My order', hint: 'The team’s order. Arrange changes it for everyone.' },
  { id: 'newest', label: 'Newest', hint: 'Added most recently first' },
  { id: 'oldest', label: 'Oldest', hint: 'Added longest ago first' },
  { id: 'title', label: 'Title A–Z', hint: 'By letter, so (B2) comes before (B10)' },
  { id: 'sold', label: 'Most sold', hint: 'Units sold, all time' },
  { id: 'stock', label: 'Low stock', hint: 'Most variations running out first' },
]

export const sortLabel = (mode: SortMode) => SORTS.find((s) => s.id === mode)?.label ?? 'My order'

const SORT_KEY = 'tikshop.listSort'

export function isSortMode(value: unknown): value is SortMode {
  return SORTS.some((s) => s.id === value)
}

/** This device's sort, or "My order". Private windows and blocked storage read as nothing chosen. */
export function readSort(): SortMode {
  try {
    const v = localStorage.getItem(SORT_KEY)
    return isSortMode(v) ? v : 'mine'
  } catch {
    return 'mine'
  }
}

export function saveSort(mode: SortMode): void {
  try {
    localStorage.setItem(SORT_KEY, mode)
  } catch {
    /* not remembered: the sort still applies for this visit */
  }
}

/** An instant from a created_at, -Infinity when unreadable (sorts last when newest first). */
function when(l: Listing): number {
  const t = Date.parse(l.created_at ?? '')
  return Number.isNaN(t) ? -Infinity : t
}

function positionOf(l: Listing): number | null {
  const v = l.position
  if (v === '' || v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const byId = (a: Listing, b: Listing) => (a.listing_id < b.listing_id ? -1 : a.listing_id > b.listing_id ? 1 : 0)
const newestFirst = (a: Listing, b: Listing) => when(b) - when(a) || byId(a, b)

/**
 * The team's order, as the backend keeps it (Sheet.gs `listingOrder_`): never
 * placed on top, newest first; then by position; ties newest first. The two
 * must agree, or the list would jump when a save comes back.
 */
export function sharedOrder(listings: readonly Listing[]): Listing[] {
  return listings.slice().sort((a, b) => {
    const pa = positionOf(a)
    const pb = positionOf(b)
    if (pa === null && pb !== null) return -1
    if (pb === null && pa !== null) return 1
    if (pa !== null && pb !== null && pa !== pb) return pa - pb
    return newestFirst(a, b)
  })
}

/**
 * Natural order for names: case ignored, runs of digits compared as numbers.
 * So (B2) < (B10), and factory letters sort (A) < (AA) < (B) < (B2), because
 * ")" comes before any letter or digit. Pure code-point order otherwise, so
 * the result is the same on every phone whatever its language.
 */
export function naturalCompare(a: string, b: string): number {
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  let i = 0
  let j = 0
  while (i < x.length && j < y.length) {
    const cx = x.charCodeAt(i)
    const cy = y.charCodeAt(j)
    const dx = cx >= 48 && cx <= 57
    const dy = cy >= 48 && cy <= 57
    if (dx && dy) {
      let ei = i
      let ej = j
      while (ei < x.length && x.charCodeAt(ei) >= 48 && x.charCodeAt(ei) <= 57) ei++
      while (ej < y.length && y.charCodeAt(ej) >= 48 && y.charCodeAt(ej) <= 57) ej++
      // Compare as numbers without parsing: strip leading zeros, then length, then digits.
      const nx = x.slice(i, ei).replace(/^0+(?=\d)/, '')
      const ny = y.slice(j, ej).replace(/^0+(?=\d)/, '')
      if (nx.length !== ny.length) return nx.length - ny.length
      if (nx !== ny) return nx < ny ? -1 : 1
      i = ei
      j = ej
      continue
    }
    if (cx !== cy) return cx - cy
    i++
    j++
  }
  return x.length - i - (y.length - j)
}

const titleOf = (l: Listing) => (l.product_name ?? '').trim()

/** Units sold per listing id, for "Most sold". */
export type SoldIndex = ReadonlyMap<string, number>
/** Stock per listing id, for "Low stock". */
export type StockIndex = ReadonlyMap<string, ListingStock>

/**
 * The list as this phone shows it. Every sort falls back to the team's order
 * for ties, so two phones on the same sort still agree with each other.
 */
export function sortListings(
  listings: readonly Listing[],
  mode: SortMode,
  data: { sold?: SoldIndex | null; stock?: StockIndex | null } = {},
): Listing[] {
  const team = sharedOrder(listings)
  if (mode === 'mine') return team
  const rank = new Map(team.map((l, i) => [l.listing_id, i]))
  const tie = (a: Listing, b: Listing) => (rank.get(a.listing_id) ?? 0) - (rank.get(b.listing_id) ?? 0)
  const out = team.slice()
  switch (mode) {
    case 'newest':
      return out.sort(newestFirst)
    case 'oldest':
      return out.sort((a, b) => {
        // Unknown times last here too, not first.
        const ta = when(a)
        const tb = when(b)
        if (ta === tb) return byId(a, b)
        if (ta === -Infinity) return 1
        if (tb === -Infinity) return -1
        return ta - tb
      })
    case 'title':
      return out.sort((a, b) => {
        const ta = titleOf(a)
        const tb = titleOf(b)
        // A listing with no name sorts after every named one.
        if (!ta || !tb) return ta ? -1 : tb ? 1 : tie(a, b)
        return naturalCompare(ta, tb) || tie(a, b)
      })
    case 'sold': {
      const sold = data.sold
      if (!sold) return team
      return out.sort((a, b) => (sold.get(b.listing_id) ?? 0) - (sold.get(a.listing_id) ?? 0) || tie(a, b))
    }
    case 'stock': {
      const stock = data.stock
      if (!stock) return team
      // Listings whose stock is known first, most of their variations low
      // (as a share, so a three-variation listing with two gone outranks a
      // hundred with two gone), then fewest units left.
      const share = (s: ListingStock) => (s.variations > 0 ? s.low / s.variations : 0)
      return out.sort((a, b) => {
        const sa = stock.get(a.listing_id)
        const sb = stock.get(b.listing_id)
        if (!sa || !sb) return sa ? -1 : sb ? 1 : tie(a, b)
        return share(sb) - share(sa) || sa.left - sb.left || tie(a, b)
      })
    }
  }
  return team
}

/**
 * Apply moves to an order of ids, by neighbour — exactly the backend's rule
 * (Sheet.gs `applyListingMoves_`), so the optimistic order on screen is the
 * order the save comes back with. `after` '' = top; if `after` is gone, before
 * `before`; '' there = bottom; failing both, the listing stays where it is.
 */
export function applyMoves(order: readonly string[], moves: readonly ListingMove[]): string[] {
  let out = order.slice()
  for (const m of moves) {
    const from = out.indexOf(m.id)
    if (!m.id || from < 0 || m.after === m.id || m.before === m.id) continue
    const rest = out.slice(0, from).concat(out.slice(from + 1))
    let to = -1
    if (m.after === '') to = 0
    else if (rest.includes(m.after)) to = rest.indexOf(m.after) + 1
    else if (m.before !== '' && rest.includes(m.before)) to = rest.indexOf(m.before)
    else if (m.before === '') to = rest.length
    if (to < 0) continue
    rest.splice(to, 0, m.id)
    out = rest
  }
  return out
}

/**
 * The move that puts `id` at index `to` of `order` (as the list will read
 * after the move), named by its new neighbours. Null when nothing moves.
 */
export function moveTo(order: readonly string[], id: string, to: number): ListingMove | null {
  const from = order.indexOf(id)
  if (from < 0) return null
  const rest = order.filter((x) => x !== id)
  const at = Math.max(0, Math.min(rest.length, to))
  if (at === from) return null
  return { id, after: at === 0 ? '' : (rest[at - 1] ?? ''), before: rest[at] ?? '' }
}

/**
 * The positions a list of listings takes in a given order of ids: what the
 * phone writes onto its own copy after a save (1..n, as the backend renumbers),
 * so the next sharedOrder() agrees without a reload. Listings missing from
 * `order` (another shop's, or one added since) keep what they had.
 */
export function withPositions(listings: readonly Listing[], order: readonly string[]): Listing[] {
  const rank = new Map(order.map((id, i) => [id, i + 1]))
  return listings.map((l) => {
    const p = rank.get(l.listing_id)
    return p === undefined || Number(l.position) === p ? l : { ...l, position: p }
  })
}

/** Selection after "Select all shown": everything shown, or nothing if all were already selected. */
export function toggleAll(selected: ReadonlySet<string>, shown: readonly string[]): Set<string> {
  const all = shown.length > 0 && shown.every((id) => selected.has(id))
  return all ? new Set() : new Set(shown)
}

/** One id in or out of the selection. */
export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/** The selection limited to what is still shown (a listing hidden by someone else drops out). */
export function keepShown(selected: ReadonlySet<string>, shown: readonly string[]): Set<string> {
  const on = new Set(shown)
  return new Set([...selected].filter((id) => on.has(id)))
}

/** 'YYYY-MM-DD' in Singapore, for the all-time sales window ending today. */
export function sgtToday(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10)
}

/** Where "all time" starts for "Most sold": before the app's first listing. */
export const SALES_SINCE = '2025-01-01'
