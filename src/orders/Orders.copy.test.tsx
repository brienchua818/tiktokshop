// @vitest-environment happy-dom
/**
 * Copy beside each listing ID on Orders (Brien, 9 Dec), in both looks. It puts
 * that listing's ID on the clipboard, says Copied, and does nothing else: it
 * neither ticks the row for export nor opens its drill-down. Where the
 * clipboard API refuses (older iOS), it falls back to execCommand('copy').
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ListingTotals } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ listingOrders: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  const L = (over: Partial<ListingTotals>): ListingTotals => ({
    listing_id: '1732416882995922926', product_name: '(B) Bowl', order_count: 1, units: 1, unsold_units: 0,
    revenue: 10, latest_order_sgt: '2026-12-09 20:47', ...over,
  })
  return {
    ...real,
    api: {
      ...real.api,
      orderSummary: vi.fn(async () => ({
        from: '', to: '', total_orders: 2, total_units: 2, total_revenue: 20,
        listings: [L({}), L({ listing_id: '1734903629786286062', product_name: '(A) Plate' })],
      })),
      listingOrders: ctl.listingOrders,
      exportOrders: vi.fn(),
      syncOrders: vi.fn(),
    },
  }
})

import Orders from './Orders'
import { setSkin } from '../lib/skin'

let root: Root | null = null
async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<Orders shop={{ shop_id: 'HZ', brand: 'HOUZE' } as never} />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return el
}
const copyFor = (el: HTMLElement, id: string) =>
  el.querySelector<HTMLButtonElement>(`button[aria-label="Copy listing ID ${id}"]`)
const tickFor = (el: HTMLElement, name: string) =>
  el.querySelector<HTMLButtonElement>(`[role="checkbox"][aria-label="Export ${name}"]`)
async function tap(b: HTMLElement) {
  await act(async () => {
    b.click()
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe.each(['classic', 'studio'] as const)('Orders, %s: Copy beside the listing ID', (skin) => {
  let writeText: ReturnType<typeof vi.fn>
  beforeEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    ctl.listingOrders.mockReset()
    ctl.listingOrders.mockResolvedValue({
      listing_id: '1732416882995922926', from: '', to: '', order_count: 1, total_units: 1, total_revenue: 10,
      variations: [{ seller_sku: 'A1', variation: 'A1 bowl', units: 1, unsold_units: 0, revenue: 10, price: '10' }],
    })
    writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    setSkin(skin)
  })
  afterEach(() => setSkin('classic'))

  it('one per listing, each copying its own ID, and says Copied', async () => {
    const el = await render()
    const first = copyFor(el, '1732416882995922926')!
    const second = copyFor(el, '1734903629786286062')!
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(first.textContent).toBe('Copy')
    await tap(second)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('1734903629786286062')
    expect(second.textContent).toBe('Copied')
    expect(second.getAttribute('aria-label')).toBe('Copied listing ID 1734903629786286062')
  })

  it('neither ticks the row for export nor opens it', async () => {
    const el = await render()
    const tick = tickFor(el, '(B) Bowl')!
    expect(tick.getAttribute('aria-checked')).toBe('false')
    await tap(copyFor(el, '1732416882995922926')!)
    expect(tick.getAttribute('aria-checked')).toBe('false')
    expect(ctl.listingOrders).not.toHaveBeenCalled()
    expect(el.textContent).not.toContain('A1 bowl')
    // The Export button still says it takes all, as nothing was selected.
    expect(el.textContent).toContain('None selected')
  })

  it('a tap elsewhere on the card still opens it', async () => {
    const el = await render()
    const id = [...el.querySelectorAll('p, span')].find((n) => n.textContent === '1732416882995922926')!
    await tap(id as HTMLElement)
    expect(ctl.listingOrders).toHaveBeenCalledTimes(1)
  })

  it('falls back to execCommand when the clipboard API refuses', async () => {
    writeText.mockRejectedValue(new Error('NotAllowedError'))
    // What was in the helper textarea at the moment of copying.
    let copied = ''
    const exec = vi.fn(() => {
      copied = document.querySelector('textarea')?.value ?? ''
      return true
    })
    ;(document as unknown as { execCommand: unknown }).execCommand = exec
    const el = await render()
    const b = copyFor(el, '1732416882995922926')!
    await tap(b)
    expect(exec).toHaveBeenCalledWith('copy')
    expect(copied).toBe('1732416882995922926')
    expect(b.textContent).toBe('Copied')
    // The helper textarea is gone again.
    expect(document.querySelector('textarea')).toBeNull()
  })
})
