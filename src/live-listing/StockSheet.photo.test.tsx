// @vitest-environment happy-dom
/**
 * Tapping the photo in the stock sheet shows it fit to the screen (Brien, 4 Dec 2026).
 * Escape or the close button returns to the sheet, which stays open.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import type { LiveVariant } from '../lib/api'
import { StockSheet } from './DraftQueue'

const variant: LiveVariant = {
  identifier: 'AA8', variant: 'AA8 Quilt cover Blue', price: '34.88', status: 'pushed', external: false,
  tiktok_sku_id: '9001', image_url: 'https://example.test/aa8.jpg', created_at: '', created_by: '', state: 'live', buyable: true,
  on_tiktok: true, removed: false, stock_available: 1, stock_total: 2, held: 0, refunded: 0,
  at_risk: 0, sold: 1, cancelled: 0, cost: '7', cost_currency: 'USD',
}

let el: HTMLDivElement
let root: Root
const onClose = vi.fn()

afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  document.body.innerHTML = ''
  onClose.mockReset()
})

describe.each(['studio', 'classic'] as const)('stock sheet photo (%s)', (skin) => {
  it('opens the photo full screen and closes back to the sheet', async () => {
    setSkin(skin)
    el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root.render(<StockSheet v={variant} listingId="P1" onClose={onClose} onDone={async () => {}} />))

    const open = document.querySelector<HTMLButtonElement>('button[aria-label^="Show photo of"]')
    if (skin === 'classic') {
      // Classic's sheet has no photo, so there is nothing to open.
      expect(open).toBeNull()
      return
    }
    expect(open).not.toBeNull()
    await act(async () => open!.click())
    const viewer = document.querySelector('[role="dialog"][aria-label^="Photo:"]')
    expect(viewer).not.toBeNull()
    expect(viewer!.querySelector('img')!.getAttribute('src')).toBe('https://example.test/aa8.jpg')

    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.querySelector('[aria-label^="Photo:"]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled() // the sheet is still open

    await act(async () => open!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Close photo"]')!.click())
    expect(document.querySelector('[aria-label^="Photo:"]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // Tapping the enlarged photo itself (or the black around it) also closes it.
    await act(async () => open!.click())
    await act(async () => document.querySelector<HTMLImageElement>('[aria-label^="Photo:"] img')!.click())
    expect(document.querySelector('[aria-label^="Photo:"]')).toBeNull()
    await act(async () => open!.click())
    await act(async () => document.querySelector<HTMLElement>('[aria-label^="Photo:"]')!.click())
    expect(document.querySelector('[aria-label^="Photo:"]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // And the sheet can still be closed normally afterwards.
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
