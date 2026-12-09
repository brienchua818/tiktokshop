// @vitest-environment happy-dom
import { describe, expect, it, beforeEach } from 'vitest'
import type { Listing } from '../types'
import type { ListingStock } from '../lib/api'
import {
  deviceOrder,
  keepShown,
  moveTo,
  naturalCompare,
  forgetUnsavedOrders,
  readOrder,
  readSort,
  saveOrder,
  saveSort,
  sgtToday,
  sortListings,
  toggleAll,
  toggleOne,
  withShownOrder,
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
/** Storage as a private window or a locked-down browser has it: touching it throws. */
function blockStorage() {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked') } })
  return () => {
    if (was) Object.defineProperty(globalThis, 'localStorage', was)
  }
}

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

describe('My order: this phone’s own order', () => {
  const list = [
    L('A', { created_at: '2026-11-01T00:00:00Z' }),
    L('B', { created_at: '2026-11-02T00:00:00Z' }),
    L('C', { created_at: '2026-11-03T00:00:00Z' }),
  ]
  it('with nothing saved, is newest first', () => {
    expect(ids(deviceOrder(list, null))).toEqual(['C', 'B', 'A'])
    expect(ids(deviceOrder(list, []))).toEqual(['C', 'B', 'A'])
  })
  it('follows the saved order', () => {
    expect(ids(deviceOrder(list, ['A', 'C', 'B']))).toEqual(['A', 'C', 'B'])
  })
  it('puts a listing added since on top, newest first', () => {
    const more = list.concat(
      L('NEW1', { created_at: '2026-12-08T00:00:00Z' }),
      L('NEW2', { created_at: '2026-12-09T00:00:00Z' }),
    )
    expect(ids(deviceOrder(more, ['A', 'C', 'B']))).toEqual(['NEW2', 'NEW1', 'A', 'C', 'B'])
  })
  it('skips saved ids that are gone, and never loses or doubles a listing', () => {
    const out = deviceOrder(list, ['GONE', 'B', 'B', 'ALSO_GONE', 'A'])
    expect(ids(out)).toEqual(['C', 'B', 'A'])
    expect(out).toHaveLength(list.length)
  })
})

describe('Arrange moves, on this phone', () => {
  const o = ['A', 'B', 'C', 'D', 'E']
  it('moveTo gives the new order, clamped to the ends; nothing when it would not move', () => {
    expect(moveTo(o, 'C', 0)).toEqual(['C', 'A', 'B', 'D', 'E'])
    expect(moveTo(o, 'C', 99)).toEqual(['A', 'B', 'D', 'E', 'C'])
    expect(moveTo(o, 'A', 2)).toEqual(['B', 'C', 'A', 'D', 'E'])
    expect(moveTo(o, 'C', 2)).toBeNull()
    expect(moveTo(o, 'Z', 0)).toBeNull()
    expect(moveTo(o, 'A', -3)).toBeNull()
    expect(o).toEqual(['A', 'B', 'C', 'D', 'E'])
  })
  it('withShownOrder keeps a hidden listing in its own slot', () => {
    // C is hidden; on screen E was moved to the top.
    expect(withShownOrder(['A', 'B', 'C', 'D', 'E'], ['E', 'A', 'B', 'D'])).toEqual(['E', 'A', 'C', 'B', 'D'])
  })
})

describe('the order is kept per shop on this device', () => {
  beforeEach(() => {
    localStorage.clear()
    forgetUnsavedOrders()
  })
  it('round-trips, one per shop', () => {
    expect(readOrder('HZ')).toBeNull()
    saveOrder('HZ', ['2', '1'])
    saveOrder('TM', ['9', '8', '7'])
    expect(readOrder('HZ')).toEqual(['2', '1'])
    expect(readOrder('TM')).toEqual(['9', '8', '7'])
  })
  it('reads nonsense as nothing saved', () => {
    localStorage.setItem('tikshop.listOrder.HZ', '{not json')
    expect(readOrder('HZ')).toBeNull()
    localStorage.setItem('tikshop.listOrder.HZ', '"A"')
    expect(readOrder('HZ')).toBeNull()
    localStorage.setItem('tikshop.listOrder.HZ', '[1, "", "B"]')
    expect(readOrder('HZ')).toEqual(['B'])
  })
  it('blocked storage: nothing saved or thrown, the list newest first until arranged', () => {
    const restore = blockStorage()
    try {
      const list = [L('A', { created_at: '2026-11-01T00:00:00Z' }), L('B', { created_at: '2026-11-02T00:00:00Z' })]
      expect(readOrder('HZ')).toBeNull()
      expect(ids(sortListings(list, 'mine', { saved: readOrder('HZ') }))).toEqual(['B', 'A'])
    } finally {
      restore()
    }
  })
  it('blocked storage: an Arrange lasts the visit, per shop, across shop switches', () => {
    const restore = blockStorage()
    try {
      expect(() => saveOrder('HZ', ['A', 'B'])).not.toThrow()
      saveOrder('TM', ['9'])
      // HZ, then TM, then back to HZ: each keeps its own order.
      expect(readOrder('HZ')).toEqual(['A', 'B'])
      expect(readOrder('TM')).toEqual(['9'])
      const list = [L('A', { created_at: '2026-11-01T00:00:00Z' }), L('B', { created_at: '2026-11-02T00:00:00Z' })]
      expect(ids(sortListings(list, 'mine', { saved: readOrder('HZ') }))).toEqual(['A', 'B'])
    } finally {
      restore()
    }
    // Once storage works again, a save goes there and the held copy is dropped.
    saveOrder('HZ', ['B', 'A'])
    expect(readOrder('HZ')).toEqual(['B', 'A'])
    expect(localStorage.getItem('tikshop.listOrder.HZ')).toBe('["B","A"]')
  })
})

describe('sorting is a view', () => {
  const list = [
    L('1', { product_name: '(B10) Knobs', created_at: '2026-11-03T00:00:00Z' }),
    L('2', { product_name: '(B2) Marble', created_at: '2026-11-01T00:00:00Z' }),
    L('3', { product_name: '(A) Rattan', created_at: '2026-11-02T00:00:00Z' }),
    L('4', { product_name: '', created_at: '' }),
  ]
  const saved = ['1', '2', '3', '4']
  it('My order is this phone’s saved order', () => {
    expect(ids(sortListings(list, 'mine', { saved }))).toEqual(['1', '2', '3', '4'])
  })
  it('Newest and Oldest by time, an unreadable time last either way', () => {
    expect(ids(sortListings(list, 'newest'))).toEqual(['1', '3', '2', '4'])
    expect(ids(sortListings(list, 'oldest'))).toEqual(['2', '3', '1', '4'])
  })
  it('Title A–Z naturally, a listing with no name last', () => {
    expect(ids(sortListings(list, 'title'))).toEqual(['3', '2', '1', '4'])
  })
  it('Most sold by units, ties in My order; without figures, My order', () => {
    const sold = new Map([['2', 9], ['3', 9], ['1', 1]])
    expect(ids(sortListings(list, 'sold', { sold, saved }))).toEqual(['2', '3', '1', '4'])
    expect(ids(sortListings(list, 'sold', { saved }))).toEqual(['1', '2', '3', '4'])
  })
  it('Low stock: share of variations low first, then fewest left; unknown stock last', () => {
    const s = (id: string, low: number, variations: number, left: number): [string, ListingStock] => [id, { listing_id: id, low, variations, left, out: 0 }]
    const stock = new Map([s('1', 2, 100, 500), s('2', 2, 3, 4), s('3', 2, 3, 2)])
    expect(ids(sortListings(list, 'stock', { stock, saved }))).toEqual(['3', '2', '1', '4'])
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
