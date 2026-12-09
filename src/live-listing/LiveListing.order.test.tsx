// @vitest-environment happy-dom
/**
 * The Live Listing list's Select (hide several at once, Undo), Arrange (this
 * phone's own order) and sort (Brien, 9 Dec: "Ensure the sort and view is
 * only specific to that local device").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { hideListings, hideListing, orderSummary, listings, listingNames } = vi.hoisted(() => ({
  hideListings: vi.fn(),
  hideListing: vi.fn(),
  orderSummary: vi.fn(),
  listings: vi.fn(),
  listingNames: vi.fn(),
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: { ...real.api, listings, listingNames, hideListings, hideListing, orderSummary },
  }
})
vi.mock('./ListingDetail', () => ({ default: () => <div>DETAIL</div> }))

import LiveListing from './LiveListing'
import { ApiError } from '../lib/api'
import { forgetUnsavedOrders } from './listOrder'

const ROWS = [
  { listing_id: '1', shop_id: 'HZ', product_name: '(B10) Knobs', supplier: '', created_at: '2026-11-03T00:00:00Z' },
  { listing_id: '2', shop_id: 'HZ', product_name: '(B2) Marble', supplier: '', created_at: '2026-11-01T00:00:00Z' },
  { listing_id: '3', shop_id: 'HZ', product_name: '(A) Rattan', supplier: '', created_at: '2026-11-02T00:00:00Z' },
  { listing_id: '4', shop_id: 'HZ', product_name: 'Old', supplier: '', created_at: '2026-10-01T00:00:00Z', hidden_at: '2026-11-29T01:00:00Z', hidden_by: 'Judy' },
]

const KEY = (shopId: string) => `tikshop.listOrder.${shopId}`
const saved = (shopId: string) => JSON.parse(localStorage.getItem(KEY(shopId)) || 'null')

/** Storage as a private window or a locked-down browser has it: touching it throws. */
function blockStorage() {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked') } })
  return () => {
    if (was) Object.defineProperty(globalThis, 'localStorage', was)
  }
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

// Unmounted after each test: a list left mounted still listens for the page
// coming back into view, and would answer the next test's refresh.
const roots: Root[] = []
async function render(shopId = 'HZ') {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  roots.push(root)
  await act(async () => {
    root.render(<LiveListing shop={{ shop_id: shopId, brand: shopId, authorised: true } as never} onQueueChange={() => {}} />)
  })
  await flush()
  return el
}

function button(root: ParentNode, text: string | RegExp) {
  const b = [...root.querySelectorAll('button')].find((x) => {
    const name = x.getAttribute('aria-label') || x.textContent?.trim() || ''
    return typeof text === 'string' ? name === text || x.textContent?.trim() === text : text.test(name)
  })
  if (!b) throw new Error('no button ' + text)
  return b
}
const order = (el: HTMLElement) => [...el.querySelectorAll('[data-arrange-id]')].map((r) => r.getAttribute('data-arrange-id'))
const click = (b: HTMLElement) => act(async () => { b.click() })

beforeEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()))
  document.body.innerHTML = ''
  localStorage.clear()
  forgetUnsavedOrders()
  // This phone already arranged HOUZE as 1, 2, 3 (4 is hidden).
  localStorage.setItem(KEY('HZ'), JSON.stringify(['1', '2', '3', '4']))
  for (const f of [hideListings, hideListing, orderSummary, listings, listingNames]) f.mockReset()
  listings.mockResolvedValue(ROWS.map((r) => ({ ...r })))
  listingNames.mockResolvedValue({ names: [], checked_at: '' })
})

describe('selecting several and hiding them', () => {
  it('Select ticks rows, the bar counts them, Hide asks once, then hides all in ONE call', async () => {
    hideListings.mockImplementation(async (ids: string[]) => ({
      results: ids.map((id) => ({ listing_id: id, ok: true, hidden_at: '2026-12-09T01:00:00Z', hidden_by: 'Brien' })),
      changed: ids.length,
      failed: 0,
    }))
    const el = await render()
    await click(button(el, 'Select'))
    await click(button(el, 'Select (B10) Knobs'))
    await click(button(el, 'Select (A) Rattan'))
    expect(el.querySelector('[data-testid="selection-bar"]')?.textContent).toContain('2 selected')
    await click(button(el, 'Hide'))
    expect(document.body.textContent).toContain('Hide 2 listings from this list? They stay on TikTok.')
    expect(hideListings).not.toHaveBeenCalled()
    await click(button(document.body, 'Hide 2'))
    await flush()
    expect(hideListings).toHaveBeenCalledTimes(1)
    expect(hideListings).toHaveBeenCalledWith(['1', '3'], true)
    expect(order(el)).toEqual(['2'])
    expect(el.textContent).toContain('Removed (3)')
    expect(el.querySelector('[data-testid="undo-toast"]')?.textContent).toContain('2 listings hidden')
    // Back out of selecting once everything went through.
    expect(el.querySelector('[data-testid="selection-bar"]')).toBeNull()
  })

  it('Undo puts back exactly what that press hid, in one call', async () => {
    hideListings.mockImplementation(async (ids: string[], hidden: boolean) => ({
      results: ids.map((id) => ({ listing_id: id, ok: true, hidden_at: hidden ? 'x' : '', hidden_by: hidden ? 'B' : '' })),
      changed: ids.length,
      failed: 0,
    }))
    const el = await render()
    await click(button(el, 'Select'))
    await click(button(el, 'Select all shown'))
    await click(button(el, 'Hide'))
    await click(button(document.body, 'Hide 3'))
    await flush()
    expect(order(el)).toEqual([])
    await click(button(el, 'Undo'))
    await flush()
    expect(hideListings).toHaveBeenLastCalledWith(['1', '2', '3'], false)
    expect(order(el)).toEqual(['1', '2', '3'])
    expect(el.querySelector('[data-testid="undo-toast"]')).toBeNull()
  })

  it('a listing that fails stays ticked, and the toast says which and why', async () => {
    hideListings.mockResolvedValue({
      results: [
        { listing_id: '1', ok: true, hidden_at: 'x', hidden_by: 'B' },
        { listing_id: '2', ok: false, code: 'TS-SHT-16', error: 'Could not change 2' },
      ],
      changed: 1,
      failed: 1,
    })
    const el = await render()
    await click(button(el, 'Select'))
    await click(button(el, 'Select (B10) Knobs'))
    await click(button(el, 'Select (B2) Marble'))
    await click(button(el, 'Hide'))
    await click(button(document.body, 'Hide 2'))
    await flush()
    expect(el.querySelector('[data-testid="selection-bar"]')?.textContent).toContain('1 selected')
    expect(button(el, 'Select (B2) Marble').getAttribute('aria-checked')).toBe('true')
    expect(el.querySelector('[data-testid="undo-toast"]')?.textContent).toMatch(/1 could not be hidden: \[TS-SHT-16\]/)
  })

  it('an older backend: the same hide, one listing at a time through the single remove', async () => {
    hideListings.mockRejectedValue(new ApiError(400, 'Unknown action: hideListings'))
    hideListing.mockImplementation(async (id: string) => ({ listing_id: id, hidden_at: 'x', hidden_by: 'B' }))
    const el = await render()
    await click(button(el, 'Select'))
    await click(button(el, 'Select (B10) Knobs'))
    await click(button(el, 'Select (B2) Marble'))
    await click(button(el, 'Hide'))
    await click(button(document.body, 'Hide 2'))
    await flush()
    expect(hideListing.mock.calls).toEqual([['1', true], ['2', true]])
    expect(order(el)).toEqual(['3'])
  })

  it('"Keep them" hides nothing; Cancel leaves selecting', async () => {
    const el = await render()
    await click(button(el, 'Select'))
    await click(button(el, 'Select (B10) Knobs'))
    await click(button(el, 'Hide'))
    await click(button(document.body, 'Keep them'))
    expect(hideListings).not.toHaveBeenCalled()
    await click(button(el, 'Cancel'))
    expect(el.querySelector('[data-testid="selection-bar"]')).toBeNull()
    expect(order(el)).toEqual(['1', '2', '3'])
  })
})

describe('arranging: this phone’s own order', () => {
  it('Move down moves the list at once, is kept on this phone, and sends nothing', async () => {
    const el = await render()
    await click(button(el, 'Arrange'))
    expect(el.querySelector('[data-testid="arrange-local"]')?.textContent).toBe('Only on this phone — everyone can arrange their own.')
    await click(button(el, 'Move down: (B10) Knobs'))
    expect(order(el)).toEqual(['2', '1', '3'])
    // The hidden listing keeps its slot.
    expect(saved('HZ')).toEqual(['2', '1', '3', '4'])
    expect(el.textContent).not.toContain('Saving')
    await flush()
    // No write of any kind, and no reload of the list.
    expect(hideListings).not.toHaveBeenCalled()
    expect(hideListing).not.toHaveBeenCalled()
    expect(listings).toHaveBeenCalledTimes(1)
  })

  it('the order is there again after a reload on the same phone', async () => {
    const el = await render()
    await click(button(el, 'Arrange'))
    await click(button(el, 'Move to top: (A) Rattan'))
    await click(button(el, 'Done'))
    act(() => roots.splice(0).forEach((r) => r.unmount()))
    document.body.innerHTML = ''
    const again = await render()
    expect(order(again)).toEqual(['3', '1', '2'])
  })

  it('a listing added since goes on top; one no longer on the list is skipped', async () => {
    localStorage.setItem(KEY('HZ'), JSON.stringify(['GONE', '3', '2', '1']))
    listings.mockResolvedValue(
      ROWS.concat({ listing_id: '9', shop_id: 'HZ', product_name: 'New today', supplier: '', created_at: '2026-12-09T00:00:00Z' } as never).map((r) => ({ ...r })),
    )
    const el = await render()
    expect(order(el)).toEqual(['9', '3', '2', '1'])
  })

  it('storage blocked: newest first, Arrange still works for the visit, nothing throws', async () => {
    const restore = blockStorage()
    try {
      const el = await render()
      expect(order(el)).toEqual(['1', '3', '2'])
      await click(button(el, 'Arrange'))
      await click(button(el, 'Move to top: (B2) Marble'))
      expect(order(el)).toEqual(['2', '1', '3'])
    } finally {
      restore()
    }
  })

  it('storage blocked: HOUZE, then TABLE MATTERS, then back keeps HOUZE as arranged, names asked in that order', async () => {
    listings.mockImplementation(async (shopId: string) =>
      shopId === 'TM'
        ? [{ listing_id: '7', shop_id: 'TM', product_name: 'Plates', supplier: '', created_at: '2026-11-01T00:00:00Z' }]
        : ROWS.map((r) => ({ ...r })),
    )
    const restore = blockStorage()
    try {
      const el = document.createElement('div')
      document.body.appendChild(el)
      const root = createRoot(el)
      roots.push(root)
      const show = async (shopId: string) => {
        await act(async () => {
          root.render(<LiveListing shop={{ shop_id: shopId, brand: shopId, authorised: true } as never} onQueueChange={() => {}} />)
        })
        await flush()
      }
      await show('HZ')
      await click(button(el, 'Arrange'))
      await click(button(el, 'Move to top: (B2) Marble'))
      expect(order(el)).toEqual(['2', '1', '3'])
      await show('TM')
      expect(order(el)).toEqual(['7'])
      listingNames.mockClear()
      await show('HZ')
      expect(order(el)).toEqual(['2', '1', '3'])
      expect(listingNames).toHaveBeenLastCalledWith('HZ', ['2', '1', '3'])
    } finally {
      restore()
    }
  })

  it('two shops keep separate orders', async () => {
    listings.mockImplementation(async (shopId: string) =>
      shopId === 'TM'
        ? [
            { listing_id: '7', shop_id: 'TM', product_name: 'Plates', supplier: '', created_at: '2026-11-01T00:00:00Z' },
            { listing_id: '8', shop_id: 'TM', product_name: 'Bowls', supplier: '', created_at: '2026-11-02T00:00:00Z' },
          ]
        : ROWS.map((r) => ({ ...r })),
    )
    const tm = await render('TM')
    expect(order(tm)).toEqual(['8', '7'])
    await click(button(tm, 'Arrange'))
    await click(button(tm, 'Move to top: Plates'))
    expect(saved('TM')).toEqual(['7', '8'])
    expect(saved('HZ')).toEqual(['1', '2', '3', '4'])
    const hz = await render('HZ')
    expect(order(hz)).toEqual(['1', '2', '3'])
  })

  it('TikTok names are asked for the top of THIS phone’s list', async () => {
    localStorage.setItem(KEY('HZ'), JSON.stringify(['3', '1', '2']))
    await render()
    expect(listingNames).toHaveBeenCalledWith('HZ', ['3', '1', '2'])
  })

  it('the first row cannot move up, the last cannot move down', async () => {
    const el = await render()
    await click(button(el, 'Arrange'))
    expect(button(el, 'Move up: (B10) Knobs').disabled).toBe(true)
    expect(button(el, 'Move to top: (B10) Knobs').disabled).toBe(true)
    expect(button(el, 'Move down: (A) Rattan').disabled).toBe(true)
  })

  it('Arrange from another sort switches to My order', async () => {
    localStorage.setItem('tikshop.listSort', 'title')
    const el = await render()
    expect(order(el)).toEqual(['3', '2', '1'])
    await click(button(el, 'Arrange'))
    expect(order(el)).toEqual(['1', '2', '3'])
    await click(button(el, 'Done'))
    expect(button(el, /^Sort: /).getAttribute('aria-label')).toBe('Sort: My order')
  })
})

describe('sorting', () => {
  it('Title A–Z is natural, remembered on this phone, and saves nothing to the backend', async () => {
    const el = await render()
    await click(button(el, /^Sort: /))
    expect(document.body.querySelector('[data-testid="sort-local"]')?.textContent).toBe('Only on this phone — everyone can sort their own.')
    await click(button(document.body, /^Title A–Z/))
    expect(order(el)).toEqual(['3', '2', '1'])
    expect(localStorage.getItem('tikshop.listSort')).toBe('title')
    expect(saved('HZ')).toEqual(['1', '2', '3', '4'])
    expect(hideListings).not.toHaveBeenCalled()
  })

  it('Most sold asks for the all-time summary and shows each figure', async () => {
    orderSummary.mockResolvedValue({ listings: [{ listing_id: '3', units: 9, sold_units: 9 }, { listing_id: '2', units: 4, sold_units: 4 }] })
    const el = await render()
    await click(button(el, /^Sort: /))
    await click(button(document.body, /^Most sold/))
    await flush()
    expect(orderSummary).toHaveBeenCalledWith('HZ', expect.objectContaining({ from_date: '2025-01-01' }))
    expect(order(el)).toEqual(['3', '2', '1'])
    expect(el.textContent).toContain('9 sold')
  })

  it('Low stock uses the stock sent with the names; an older backend says so', async () => {
    listingNames.mockResolvedValue({
      names: [],
      stock: [
        { listing_id: '1', left: 50, variations: 10, low: 1, out: 0 },
        { listing_id: '2', left: 2, variations: 2, low: 2, out: 1 },
      ],
      stock_low_at: 2,
      checked_at: '',
    })
    localStorage.setItem('tikshop.listSort', 'stock')
    const el = await render()
    expect(order(el)).toEqual(['2', '1', '3'])
    expect(el.textContent).toContain('2 of 2 low · 2 left')
    document.body.innerHTML = ''
    listingNames.mockResolvedValue({ names: [], checked_at: '' })
    const old = await render()
    expect(old.textContent).toContain('Stock levels need the updated backend')
  })
})

describe('a quiet refresh that lands late', () => {
  const later = () => {
    let done: (v: unknown) => void = () => {}
    listings.mockImplementationOnce(() => new Promise((r) => { done = r }))
    return (rows: unknown) => act(async () => { done(rows) })
  }
  const show = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')) })

  it('does not bring back a listing removed while it was on its way', async () => {
    hideListing.mockResolvedValue({ listing_id: '1', hidden_at: '2026-12-09T01:00:00Z', hidden_by: 'Brien' })
    const el = await render()
    const land = later()
    await show()
    expect(listings).toHaveBeenCalledTimes(2)
    await click(button(el, /Remove \(B10\) Knobs from this list/))
    await click(button(document.body, 'Remove'))
    await flush()
    expect(order(el)).toEqual(['2', '3'])
    // Read before the remove: hidden_at blank.
    await land(ROWS.map((r) => ({ ...r })))
    await flush()
    expect(order(el)).toEqual(['2', '3'])
  })

  it('does not replace the list once Select has started, nor over Hide N', async () => {
    hideListings.mockImplementation(async (ids: string[]) => ({
      results: ids.map((id) => ({ listing_id: id, ok: true, hidden_at: '2026-12-09T01:00:00Z', hidden_by: 'Brien' })),
      changed: ids.length,
      failed: 0,
    }))
    const el = await render()
    const land = later()
    await show()
    expect(listings).toHaveBeenCalledTimes(2)
    await click(button(el, 'Select'))
    await click(button(el, 'Select (B10) Knobs'))
    await click(button(el, 'Hide'))
    await click(button(document.body, 'Hide 1'))
    await flush()
    expect(order(el)).toEqual(['2', '3'])
    await land(ROWS.map((r) => ({ ...r, product_name: 'Stale ' + r.product_name })))
    await flush()
    expect(order(el)).toEqual(['2', '3'])
    expect(el.textContent).not.toContain('Stale')
  })
})
