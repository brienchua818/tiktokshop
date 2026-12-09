import type { Listing } from '../types'
import type { ListingStock } from '../lib/api'

/**
 * The Live Listing list's order, sorts and moves (Brien, 9 Dec: "re-order the
 * listings, and maybe even have a sort feature").
 *
 * All of it is THIS phone's (Brien, 9 Dec: "Ensure the sort and view is only
 * specific to that local device. So every user gets to do their own sorting
 * style"). Nothing here is sent to the backend or seen by anyone else:
 *
 *  - "My order" is this phone's own order of a shop's list, changed only by
 *    Arrange and kept in this browser's storage, one per shop (`readOrder`).
 *    A listing it has not placed yet (added since) goes on top, newest first.
 *  - Every other sort is a view, also remembered per device (`readSort`).
 *
 * Hiding is the one shared change to the list, and is not in this file.
 */

export type SortMode = 'mine' | 'newest' | 'oldest' | 'title' | 'sold' | 'stock'

export const SORTS: { id: SortMode; label: string; hint: string }[] = [
  { id: 'mine', label: 'My order', hint: 'Your own order. Arrange changes it.' },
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

const byId = (a: Listing, b: Listing) => (a.listing_id < b.listing_id ? -1 : a.listing_id > b.listing_id ? 1 : 0)
const newestFirst = (a: Listing, b: Listing) => when(b) - when(a) || byId(a, b)

const ORDER_KEY = 'tikshop.listOrder.'
/** More than any shop will have; a bad or huge value is ignored, not trusted. */
const ORDER_MAX = 5000

/**
 * Orders this browser could not store (storage blocked, or full), per shop,
 * so an Arrange still lasts until the app is closed, across shop switches.
 * An order that did get stored is not held here: storage is the one copy.
 */
const unsaved = new Map<string, string[]>()

/** Tests only: forget the orders held for this visit. */
export function forgetUnsavedOrders(): void {
  unsaved.clear()
}

/**
 * This phone's own order of one shop's list: listing ids, top first. Null
 * when none was saved, or storage holds something unreadable: the list is
 * then newest first, as before Arrange existed. With storage blocked, the
 * order arranged during this visit (if any).
 */
export function readOrder(shopId: string): string[] | null {
  const held = unsaved.get(shopId)
  if (held) return held.slice()
  try {
    const raw = localStorage.getItem(ORDER_KEY + shopId)
    if (!raw) return null
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v) || v.length > ORDER_MAX) return null
    const ids = v.filter((x): x is string => typeof x === 'string' && x !== '')
    return ids.length ? ids : null
  } catch {
    return null
  }
}

/** Remember this phone's order of one shop's list. Blocked storage: kept for this visit only. */
export function saveOrder(shopId: string, ids: readonly string[]): void {
  const kept = ids.slice(0, ORDER_MAX)
  try {
    localStorage.setItem(ORDER_KEY + shopId, JSON.stringify(kept))
    unsaved.delete(shopId)
  } catch {
    // Not remembered by the browser: held in memory, so the order still
    // applies (this shop and any other) until the app is closed.
    unsaved.set(shopId, kept)
  }
}

/**
 * The list in this phone's own order. Listings the saved order has never
 * placed (added since, or nothing saved) go on top, newest first; the rest
 * follow the saved order. Ids saved for listings no longer here are skipped.
 * Every listing passed in comes out exactly once.
 */
export function deviceOrder(listings: readonly Listing[], saved: readonly string[] | null): Listing[] {
  const rank = new Map<string, number>()
  ;(saved ?? []).forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i)
  })
  return listings.slice().sort((a, b) => {
    const ra = rank.get(a.listing_id)
    const rb = rank.get(b.listing_id)
    if (ra === undefined && rb !== undefined) return -1
    if (rb === undefined && ra !== undefined) return 1
    if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb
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
 * The list as this phone shows it. Every sort falls back to this phone's own
 * order (`saved`, see deviceOrder) for ties.
 */
export function sortListings(
  listings: readonly Listing[],
  mode: SortMode,
  data: { sold?: SoldIndex | null; stock?: StockIndex | null; saved?: readonly string[] | null } = {},
): Listing[] {
  const base = deviceOrder(listings, data.saved ?? null)
  if (mode === 'mine') return base
  const rank = new Map(base.map((l, i) => [l.listing_id, i]))
  const tie = (a: Listing, b: Listing) => (rank.get(a.listing_id) ?? 0) - (rank.get(b.listing_id) ?? 0)
  const out = base.slice()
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
      if (!sold) return base
      return out.sort((a, b) => (sold.get(b.listing_id) ?? 0) - (sold.get(a.listing_id) ?? 0) || tie(a, b))
    }
    case 'stock': {
      const stock = data.stock
      if (!stock) return base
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
  return base
}

/**
 * `order` with `id` moved to index `to` (as the list will read after the
 * move, clamped to the ends). Null when nothing moves.
 */
export function moveTo(order: readonly string[], id: string, to: number): string[] | null {
  const from = order.indexOf(id)
  if (from < 0) return null
  const rest = order.filter((x) => x !== id)
  const at = Math.max(0, Math.min(rest.length, to))
  if (at === from) return null
  rest.splice(at, 0, id)
  return rest
}

/**
 * The order to save after an Arrange: `all` is every listing of the shop in
 * this phone's order (hidden ones included), `shown` the new order of the ones
 * on screen. The shown listings take the shown slots in their new order;
 * hidden ones keep their own slot, so putting one back returns it to where it
 * was rather than to the top.
 */
export function withShownOrder(all: readonly string[], shown: readonly string[]): string[] {
  const on = new Set(shown)
  let next = 0
  const out = all.map((id) => (on.has(id) ? (shown[next++] ?? id) : id))
  // Anything shown that `all` did not have (should not happen): kept, at the top.
  const have = new Set(out)
  const extra = shown.filter((id) => !have.has(id))
  return extra.concat(out)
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
