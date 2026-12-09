// @vitest-environment happy-dom
import { describe, expect, it, beforeEach } from 'vitest'
import type { Listing } from '../types'
import type { ListingStock } from '../lib/api'
import {
  applyMoves,
  keepShown,
  moveTo,
  naturalCompare,
  readSort,
  saveSort,
  sgtToday,
  sharedOrder,
  sortListings,
  toggleAll,
  toggleOne,
  withPositions,
} from './listOrder'

const L = (id: string, extra: Partial<Listing> = {}): Listing => ({
  listing_id: id,
  shop_id: 'HZ',
  product_name: `P${id}`,
  supplier: null,
  default_weight_kg: null,
  created_at: '2026-11-01T00:00:00Z',
  ...extra,
})
const ids = (ls: Listing[]) => ls.map((l) => l.listing_id)

describe('natural sort of names', () => {
  const sorted = (xs: string[]) => xs.slice().sort(naturalCompare)

  it('puts (B2) before (B10), and numbers in order however many digits', () => {
    expect(sorted(['(B10) Knobs', '(B2) Marble', '(B1) Bowls', '(B100) Lamps'])).toEqual([
      '(B1) Bowls', '(B2) Marble', '(B10) Knobs', '(B100) Lamps',
    ])
  })

  it('orders factory letters (A) < (AA) < (B) < (B2)', () => {
    expect(sorted(['(B2) x', '(AA) x', '(B) x', '(A) x'])).toEqual(['(A) x', '(AA) x', '(B) x', '(B2) x'])
  })

  it('ignores case, and leading zeros do not change a number', () => {
    expect(naturalCompare('rattan', 'Rattan')).toBe(0)
    expect(naturalCompare('B02', 'B2')).toBe(0)
    expect(naturalCompare('B02', 'B3')).toBeLessThan(0)
    expect(naturalCompare('abc', 'abcd')).toBeLessThan(0)
  })
})

describe('the team’s shared order', () => {
  it('puts listings never placed on top, newest first, then by position', () => {
    const list = [
      L('A', { position: 2, created_at: '2026-11-01T00:00:00Z' }),
      L('B', { position: 1, created_at: '2026-11-02T00:00:00Z' }),
      L('C', { position: '', created_at: '2026-11-05T00:00:00Z' }),
      L('D', { created_at: '2026-11-04T00:00:00Z' }),
      L('E', { position: '2', created_at: '2026-11-03T00:00:00Z' }),
    ]
    // The same answer as the backend's listingOrder_ (run.cjs has this case).
    expect(ids(sharedOrder(list))).toEqual(['C', 'D', 'B', 'E', 'A'])
  })

  it('a new listing added after an arrange goes on top', () => {
    const list = [L('A', { position: 1 }), L('B', { position: 2 }), L('NEW', { created_at: '2026-12-09T00:00:00Z' })]
    expect(ids(sharedOrder(list))[0]).toBe('NEW')
  })
})

describe('moves by neighbour (the backend’s rule, mirrored)', () => {
  const o = ['A', 'B', 'C', 'D', 'E']
  it('places after the neighbour above, or at the top', () => {
    expect(applyMoves(o, [{ id: 'D', after: '', before: 'A' }])).toEqual(['D', 'A', 'B', 'C', 'E'])
    expect(applyMoves(o, [{ id: 'A', after: 'C', before: 'D' }])).toEqual(['B', 'C', 'A', 'D', 'E'])
  })
  it('falls back to the neighbour below when the one above is gone, and leaves it be when both are', () => {
    expect(applyMoves(o, [{ id: 'A', after: 'GONE', before: 'E' }])).toEqual(['B', 'C', 'D', 'A', 'E'])
    expect(applyMoves(o, [{ id: 'A', after: 'GONE', before: '' }])).toEqual(['B', 'C', 'D', 'E', 'A'])
    expect(applyMoves(o, [{ id: 'A', after: 'GONE', before: 'GONE' }])).toEqual(o)
  })
  it('merges with a move made meanwhile on another phone instead of overwriting it', () => {
    const theirs = applyMoves(o, [{ id: 'E', after: '', before: 'A' }])
    // This phone, still looking at `o`, put B between C and D.
    const mine = moveTo(o, 'B', 2)!
    expect(mine).toEqual({ id: 'B', after: 'C', before: 'D' })
    expect(applyMoves(theirs, [mine])).toEqual(['E', 'A', 'C', 'B', 'D'])
    // Neighbours that no longer agree: the one above wins.
    const dMoved = applyMoves(o, [{ id: 'D', after: '', before: 'A' }])
    expect(applyMoves(dMoved, [mine])).toEqual(['D', 'A', 'C', 'B', 'E'])
  })
  it('moveTo names the new neighbours, and nothing when it would not move', () => {
    expect(moveTo(o, 'C', 0)).toEqual({ id: 'C', after: '', before: 'A' })
    expect(moveTo(o, 'C', 4)).toEqual({ id: 'C', after: 'E', before: '' })
    expect(moveTo(o, 'C', 2)).toBeNull()
    expect(moveTo(o, 'Z', 0)).toBeNull()
    expect(moveTo(o, 'A', -3)).toBeNull()
  })
  it('withPositions numbers the order 1..n so sharedOrder agrees without a reload', () => {
    const list = [L('A'), L('B'), L('C')]
    const next = withPositions(list, ['C', 'A', 'B'])
    expect(ids(sharedOrder(next))).toEqual(['C', 'A', 'B'])
    expect(next.map((l) => l.position)).toEqual([2, 3, 1])
    // An object not moved is kept, so its row does not redraw.
    const same = withPositions(next, ['C', 'A', 'B'])
    expect(same[0]).toBe(next[0])
  })
})

describe('sorting is a view', () => {
  const list = [
    L('1', { product_name: '(B10) Knobs', created_at: '2026-11-03T00:00:00Z', position: 1 }),
    L('2', { product_name: '(B2) Marble', created_at: '2026-11-01T00:00:00Z', position: 2 }),
    L('3', { product_name: '(A) Rattan', created_at: '2026-11-02T00:00:00Z', position: 3 }),
    L('4', { product_name: '', created_at: '', position: 4 }),
  ]
  it('My order is the shared order', () => {
    expect(ids(sortListings(list, 'mine'))).toEqual(['1', '2', '3', '4'])
  })
  it('Newest and Oldest by time, an unreadable time last either way', () => {
    expect(ids(sortListings(list, 'newest'))).toEqual(['1', '3', '2', '4'])
    expect(ids(sortListings(list, 'oldest'))).toEqual(['2', '3', '1', '4'])
  })
  it('Title A–Z naturally, a listing with no name last', () => {
    expect(ids(sortListings(list, 'title'))).toEqual(['3', '2', '1', '4'])
  })
  it('Most sold by units, ties in the team’s order; without figures, the team’s order', () => {
    const sold = new Map([['2', 9], ['3', 9], ['1', 1]])
    expect(ids(sortListings(list, 'sold', { sold }))).toEqual(['2', '3', '1', '4'])
    expect(ids(sortListings(list, 'sold'))).toEqual(['1', '2', '3', '4'])
  })
  it('Low stock: share of variations low first, then fewest left; unknown stock last', () => {
    const s = (id: string, low: number, variations: number, left: number): [string, ListingStock] => [id, { listing_id: id, low, variations, left, out: 0 }]
    const stock = new Map([s('1', 2, 100, 500), s('2', 2, 3, 4), s('3', 2, 3, 2)])
    expect(ids(sortListings(list, 'stock', { stock }))).toEqual(['3', '2', '1', '4'])
  })
  it('never changes the listings themselves', () => {
    const before = JSON.stringify(list)
    sortListings(list, 'title')
    sortListings(list, 'newest')
    expect(JSON.stringify(list)).toBe(before)
  })
})

describe('the sort is remembered per device, and storage failing is not an error', () => {
  beforeEach(() => localStorage.clear())
  it('round-trips, and reads My order when nothing (or nonsense) is stored', () => {
    expect(readSort()).toBe('mine')
    saveSort('title')
    expect(readSort()).toBe('title')
    localStorage.setItem('tikshop.listSort', 'sideways')
    expect(readSort()).toBe('mine')
  })
  it('survives storage that throws', () => {
    const get = Storage.prototype.getItem
    const set = Storage.prototype.setItem
    Storage.prototype.getItem = () => { throw new Error('blocked') }
    Storage.prototype.setItem = () => { throw new Error('blocked') }
    try {
      expect(readSort()).toBe('mine')
      expect(() => saveSort('oldest')).not.toThrow()
    } finally {
      Storage.prototype.getItem = get
      Storage.prototype.setItem = set
    }
  })
})

describe('selection', () => {
  it('toggles one, selects all shown, and clears when all were selected', () => {
    let s = toggleOne(new Set(), 'A')
    expect([...s]).toEqual(['A'])
    s = toggleOne(s, 'A')
    expect(s.size).toBe(0)
    s = toggleAll(new Set(['A']), ['A', 'B', 'C'])
    expect([...s]).toEqual(['A', 'B', 'C'])
    expect(toggleAll(s, ['A', 'B', 'C']).size).toBe(0)
  })
  it('drops a listing that is no longer shown (hidden by someone else)', () => {
    expect([...keepShown(new Set(['A', 'B']), ['B', 'C'])]).toEqual(['B'])
  })
})

it('the all-time sales window ends today in Singapore', () => {
  // 23:30 UTC on the 9th is already the 10th in Singapore.
  expect(sgtToday(new Date('2026-12-09T23:30:00Z'))).toBe('2026-12-10')
})
