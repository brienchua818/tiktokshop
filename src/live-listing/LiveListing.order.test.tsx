// @vitest-environment happy-dom
/**
 * The Live Listing list's Select (hide several at once, Undo), Arrange (the
 * team's shared order) and sort (Brien, 9 Dec).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { hideListings, hideListing, reorderListings, orderSummary, listings, listingNames } = vi.hoisted(() => ({
  hideListings: vi.fn(),
  hideListing: vi.fn(),
  reorderListings: vi.fn(),
  orderSummary: vi.fn(),
  listings: vi.fn(),
  listingNames: vi.fn(),
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: { ...real.api, listings, listingNames, hideListings, hideListing, reorderListings, orderSummary },
  }
})
vi.mock('./ListingDetail', () => ({ default: () => <div>DETAIL</div> }))

import LiveListing from './LiveListing'
import { ApiError } from '../lib/api'

const ROWS = [
  { listing_id: '1', shop_id: 'HZ', product_name: '(B10) Knobs', supplier: '', created_at: '2026-11-03T00:00:00Z', position: 1 },
  { listing_id: '2', shop_id: 'HZ', product_name: '(B2) Marble', supplier: '', created_at: '2026-11-01T00:00:00Z', position: 2 },
  { listing_id: '3', shop_id: 'HZ', product_name: '(A) Rattan', supplier: '', created_at: '2026-11-02T00:00:00Z', position: 3 },
  { listing_id: '4', shop_id: 'HZ', product_name: 'Old', supplier: '', created_at: '2026-10-01T00:00:00Z', position: 4, hidden_at: '2026-11-29T01:00:00Z', hidden_by: 'Judy' },
]

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

// Unmounted after each test: a list left mounted still listens for the page
// coming back into view, and would answer the next test's refresh.
const roots: Root[] = []
async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  roots.push(root)
  await act(async () => {
    root.render(<LiveListing shop={{ shop_id: 'HZ', brand: 'HOUZE', authorised: true } as never} onQueueChange={() => {}} />)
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
  for (const f of [hideListings, hideListing, reorderListings, orderSummary, listings, listingNames]) f.mockReset()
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

describe('arranging the team’s order', () => {
  it('Move down saves one move by neighbour, and the list moves at once', async () => {
    let resolve: (v: unknown) => void = () => {}
    reorderListings.mockImplementation(() => new Promise((r) => { resolve = r }))
    const el = await render()
    await click(button(el, 'Arrange'))
    await click(button(el, 'Move down: (B10) Knobs'))
    expect(order(el)).toEqual(['2', '1', '3'])
    expect(reorderListings).toHaveBeenCalledWith('HZ', [{ id: '1', after: '2', before: '3' }])
    expect(el.textContent).toContain('Saving…')
    // The backend's answer is the order to keep, someone else's move included.
    await act(async () => { resolve({ shop_id: 'HZ', order: ['3', '2', '1', '4'], moved: 1 }) })
    await flush()
    expect(order(el)).toEqual(['3', '2', '1'])
  })

  it('a refused save puts the list back and says why', async () => {
    reorderListings.mockRejectedValue(new ApiError(400, 'Unknown action: reorderListings'))
    const el = await render()
    await click(button(el, 'Arrange'))
    await click(button(el, 'Move to top: (A) Rattan'))
    await flush()
    expect(order(el)).toEqual(['1', '2', '3'])
    expect(el.textContent).toContain('Arranging needs the updated backend')
  })

  it('two moves, the first saved and the second refused: the list keeps the first', async () => {
    let first: (v: unknown) => void = () => {}
    let second: (e: unknown) => void = () => {}
    reorderListings
      .mockImplementationOnce(() => new Promise((r) => { first = r }))
      .mockImplementationOnce(() => new Promise((_, j) => { second = j }))
    const el = await render()
    await click(button(el, 'Arrange'))
    await click(button(el, 'Move down: (B10) Knobs'))
    await click(button(el, 'Move to top: (A) Rattan'))
    expect(order(el)).toEqual(['3', '2', '1'])
    await act(async () => { first({ shop_id: 'HZ', order: ['2', '1', '3', '4'], moved: 1 }) })
    await flush()
    await act(async () => { second(new ApiError(400, 'Sheet busy')) })
    await flush()
    // The sheet has the first move; the phone shows it too.
    expect(order(el)).toEqual(['2', '1', '3'])
    expect(el.textContent).toContain('Not saved')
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
  it('Title A–Z is natural, remembered on this phone, and saves nothing to the team', async () => {
    const el = await render()
    await click(button(el, /^Sort: /))
    await click(button(document.body, /^Title A–Z/))
    expect(order(el)).toEqual(['3', '2', '1'])
    expect(localStorage.getItem('tikshop.listSort')).toBe('title')
    expect(reorderListings).not.toHaveBeenCalled()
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
