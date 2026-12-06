// @vitest-environment happy-dom
/**
 * Studio's stock, price and cost sheet (design canvas, 30 Nov).
 *
 * Studio only restyles: every step, the 1-minimum, the exact set and its
 * expected_before, and the second-tap confirm for a far-off price must send
 * exactly what Classic sends. What Studio adds is said, not sent: the "+5 sent
 * · now 7" chip and a price button that names the direction. The cost is
 * editable in both styles since 6 Dec (StockSheet.cost.test.tsx); otherwise
 * Classic must not change at all, so it is checked too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ setStock: vi.fn(), setPrice: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, setStock: ctl.setStock, setPrice: ctl.setPrice } }
})

import type { LiveVariant } from '../lib/api'
import { StockSheet } from './DraftQueue'

const variant = (over: Partial<LiveVariant> = {}): LiveVariant => ({
  identifier: 'A1', variant: 'A1 Ceramic Bowl', price: '12.90', status: 'pushed', external: false,
  tiktok_sku_id: '9001', image_url: '', created_at: '', created_by: '', state: 'live', buyable: true,
  on_tiktok: true, removed: false, stock_available: 10, stock_total: 12, held: 0, refunded: 0,
  at_risk: 0, sold: 2, cancelled: 0, cost: '9.40', cost_currency: 'SGD', ...over,
})

let el: HTMLDivElement
let root: Root

async function mount(v: LiveVariant = variant()) {
  const onDone = vi.fn(async (_note: string, _changed?: unknown) => {})
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root.render(<StockSheet v={v} listingId="P1" onClose={() => {}} onDone={onDone} />)
  })
  return { onDone }
}

const labelled = (label: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const titled = (text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)
const click = (b: HTMLButtonElement | null | undefined) =>
  act(async () => {
    if (!b) throw new Error('no such button')
    b.click()
  })
const type = (selector: string, value: string) =>
  act(() => {
    const input = el.querySelector<HTMLInputElement>(selector)
    if (!input) throw new Error('no input ' + selector)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  ctl.setStock.mockReset()
  ctl.setPrice.mockReset()
  setSkin('studio')
})
afterEach(() => {
  act(() => root.unmount())
  el.remove()
  setSkin('classic')
})

describe('Studio stock sheet', () => {
  it('heads with the identifier, the name once, and the stock in green', async () => {
    await mount()
    const dialog = el.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('Stock and price for A1')
    expect(dialog.textContent).toContain('A1 Ceramic Bowl')
    expect(dialog.textContent).not.toContain('A1 A1')
    const left = [...el.querySelectorAll('p')].find((p) => p.textContent === '10 left on TikTok')!
    expect(left.className).toContain('text-ok')
    expect(el.textContent).toContain('2 sold')
  })

  it('a sold-out variation says so in red, and every take-off step is off', async () => {
    await mount(variant({ stock_available: 0 }))
    const out = [...el.querySelectorAll('p')].find((p) => p.textContent === 'Sold out on TikTok')!
    expect(out.className).toContain('text-bad')
    for (const n of [1, 5, 10]) expect(labelled(`Take ${n} off`)?.disabled).toBe(true)
    expect(labelled('Add 5')?.disabled).toBe(false)
  })

  it('a step sends a delta as in Classic, then shows what went and TikTok’s figure', async () => {
    ctl.setStock.mockResolvedValue({ identifier: 'A1', before: 10, after: 15, requested: 15 })
    const { onDone } = await mount()
    await click(labelled('Add 5'))
    expect(ctl.setStock.mock.calls[0]![0]).toMatchObject({ delta: 5 })
    expect(onDone).toHaveBeenCalledWith('A1: 15 left, was 10.', { stock_available: 15 })
    expect(el.querySelector('[role="status"]')?.textContent).toBe('+5 sent · now 15')
  })

  it('keeps the 1-minimum on the take-off steps', async () => {
    await mount(variant({ stock_available: 3 }))
    expect(labelled('Take 1 off')?.disabled).toBe(false)
    expect(labelled('Take 5 off')?.disabled).toBe(true)
    await click(labelled('Take 5 off'))
    expect(ctl.setStock).not.toHaveBeenCalled()
  })

  it('Exact opens the exact set, which still carries the number the screen showed', async () => {
    ctl.setStock.mockResolvedValue({ identifier: 'A1', before: 10, after: 6, requested: 6 })
    await mount()
    await click(labelled('Exact number'))
    type('input[aria-label="Exact stock"]', '6')
    await click(titled('Set'))
    expect(ctl.setStock.mock.calls[0]![0]).toMatchObject({ absolute: 6, expected_before: 10 })
    expect(el.querySelector('[role="status"]')?.textContent).toBe('Set to 6 · now 6')
    await click(titled('Back to adding and taking off'))
    expect(labelled('Add 1')).not.toBeNull()
  })

  it('the price button names the direction, and the helper says the current price', async () => {
    await mount()
    expect(titled('Save price')?.disabled).toBe(true)
    expect(el.textContent).toContain('Now $12.90. Goes live straight away.')
    type('input[aria-label="New price"]', '11.50')
    expect(titled('Drop to $11.50')?.disabled).toBe(false)
    type('input[aria-label="New price"]', '14')
    expect(titled('Raise to $14.00')?.disabled).toBe(false)
  })

  it('a far-off price still asks once more before it is sent', async () => {
    ctl.setPrice.mockResolvedValue({
      identifier: 'A1', before: '12.90', after: '99.00', requested: '99.00', pending_price: false, currency: 'SGD',
    })
    await mount()
    type('input[aria-label="New price"]', '99')
    expect(el.textContent).toContain('Now $12.90. You will be asked to confirm.')
    await click(titled('Raise to $99.00'))
    expect(ctl.setPrice).not.toHaveBeenCalled()
    expect(titled('Raise to $99.00')?.disabled).toBe(true)
    await click(titled('Yes, set $99.00'))
    expect(ctl.setPrice).toHaveBeenCalledTimes(1)
    expect(ctl.setPrice.mock.calls[0]![0]).toMatchObject({ price: '99.00', expected_before: '12.90' })
  })

  it('shows the cost on record in its box, in its currency', async () => {
    await mount(variant({ cost: '9.40', cost_currency: 'USD' }))
    const group = el.querySelector('[role="group"][aria-labelledby="stock-sheet-cost"]')!
    expect(group.querySelector<HTMLInputElement>('input')?.value).toBe('9.40')
    expect(group.querySelector('input')?.getAttribute('aria-label')).toBe('Cost each, in USD')
    expect(group.querySelector('button[aria-pressed="true"]')?.textContent).toBe('USD')
    expect(group.textContent).toContain('Now US$9.40.')
  })

  it('a missing cost is said; a Seller Center row or an older backend shows no cost', async () => {
    await mount(variant({ cost: '' }))
    expect(el.textContent).toContain('No cost on record yet.')
    act(() => root.unmount())
    el.remove()
    await mount(variant({ external: true }))
    expect(el.textContent).not.toContain('Cost each')
    act(() => root.unmount())
    el.remove()
    await mount(variant({ cost: undefined }))
    expect(el.textContent).not.toContain('Cost each')
  })
})

describe('Classic stock sheet is unchanged', () => {
  it('keeps its own labels and shows none of Studio’s additions', async () => {
    setSkin('classic')
    ctl.setStock.mockResolvedValue({ identifier: 'A1', before: 10, after: 15, requested: 15 })
    await mount()
    expect(titled('Set an exact number instead')).toBeDefined()
    expect(labelled('Exact number')).toBeNull()
    expect(el.textContent).toContain('Take stock off')
    type('input[aria-label="New price"]', '11.50')
    expect(titled('Save price')?.disabled).toBe(false)
    expect(el.textContent).toContain('$12.90 → $11.50')
    expect(el.textContent).not.toContain('never on TikTok')
    await click(labelled('Add 5'))
    expect(el.querySelector('[role="status"]')).toBeNull()
  })
})
