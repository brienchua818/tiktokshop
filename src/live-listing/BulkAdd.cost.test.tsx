// @vitest-environment happy-dom
/**
 * The cost box in Bulk Add (29 Nov).
 *
 * Shown only when the backend says it stores costs: the app deploys on push,
 * the backend waits for a hand paste, and an older backend would drop a cost
 * without a word. The cost is kept for the next batch, which in India is the
 * same piece in more designs, until "Clear details" (29 Nov).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { enqueue, onSaved, reserve } = vi.hoisted(() => ({
  enqueue: vi.fn(async (..._a: unknown[]) => {}),
  onSaved: vi.fn(async (_n: number, _r: boolean, _i: { partial: boolean }) => {}),
  reserve: vi.fn(async (..._a: unknown[]): Promise<unknown> => { throw new Error('no backend in this test') }),
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, reserveIdentifier: reserve } }
})
vi.mock('../offline/queue', async (orig) => ({ ...(await orig<typeof import('../offline/queue')>()), enqueue }))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  toSquareJpeg: vi.fn(async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' })),
}))

import BulkAdd from './BulkAdd'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Stools', supplier: null, default_weight_kg: null, created_at: '' }

async function render(costSupported: boolean) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(<BulkAdd shop={shop} listing={listing} startIdentifier="A1" costSupported={costSupported} onSaved={onSaved} />)
  })
  await act(async () => [...el.querySelectorAll('button')].find((b) => /Bulk add/.test(b.textContent || ''))!.click())
  return el
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const byPlaceholder = (el: HTMLElement, p: string) => el.querySelector<HTMLInputElement>(`input[placeholder="${p}"]`)

describe('Bulk Add cost', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    enqueue.mockClear()
    // This phone has chosen SGD before: the once-only currency question is CostField.guard.test.tsx's.
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
  })

  it('has no cost box while the backend cannot store costs', async () => {
    const el = await render(false)
    expect(byPlaceholder(el, 'Cost each')).toBeNull()
    expect(el.textContent).not.toMatch(/Cost each/)
  })

  it('has one once it can', async () => {
    const el = await render(true)
    expect(byPlaceholder(el, 'Cost each')).not.toBeNull()
  })

  it('saves the cost on every variation, and keeps it for the next batch', async () => {
    const el = await render(true)
    const files = el.querySelector<HTMLInputElement>('input[type=file][multiple]')!
    const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' })
    Object.defineProperty(files, 'files', { value: [file, file], configurable: true })
    await act(async () => { files.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await act(async () => {
      type(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!, 'Bowl')
      type(byPlaceholder(el, '18.90')!, '9.90')
      // Each photo's own quantity (Classic too since 7 Dec).
      for (const q of el.querySelectorAll<HTMLInputElement>('input[aria-label^="Qty for"]')) type(q, '3')
      type(byPlaceholder(el, 'Cost each')!, '4.50')
    })
    const save = [...el.querySelectorAll('button')].find((b) => /^List \d+ —/.test(b.textContent?.trim() || ''))!
    await act(async () => save.click())
    await flush()
    expect(enqueue).toHaveBeenCalledTimes(2)
    // The screen claims the next number past the whole batch, not past one.
    expect(onSaved).toHaveBeenLastCalledWith(2, false, { partial: false })
    const drafts = (enqueue.mock.calls as unknown as [{ cost?: string; cost_currency?: string }][]).map((c) => c[0])
    expect(drafts.map((d) => [d.cost, d.cost_currency])).toEqual([['4.50', 'SGD'], ['4.50', 'SGD']])
    expect((enqueue.mock.calls as unknown as [{ stock: number }][]).map((c) => c[0].stock)).toEqual([3, 3])
    // Open again for the next batch: the cost is still there.
    await act(async () => [...el.querySelectorAll('button')].find((b) => /Bulk add/.test(b.textContent || ''))!.click())
    expect(byPlaceholder(el, 'Cost each')!.value).toBe('4.50')
    // Until the details are cleared, for a different product.
    await act(async () => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Clear details')!.click())
    expect(byPlaceholder(el, 'Cost each')!.value).toBe('')
  })

  it('a phone that never chose a currency is asked once before the batch is saved (10 Dec), and the batch takes the answer', async () => {
    localStorage.clear()
    const el = await render(true)
    const files = el.querySelector<HTMLInputElement>('input[type=file][multiple]')!
    const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' })
    Object.defineProperty(files, 'files', { value: [file, file], configurable: true })
    await act(async () => { files.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await act(async () => {
      type(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!, 'Bowl')
      type(byPlaceholder(el, '18.90')!, '9.90')
      for (const q of el.querySelectorAll<HTMLInputElement>('input[aria-label^="Qty for"]')) type(q, '1')
      type(byPlaceholder(el, 'Cost each')!, '5')
    })
    const save = [...el.querySelectorAll('button')].find((b) => /^List \d+ —/.test(b.textContent?.trim() || ''))!
    await act(async () => save.click())
    await flush()
    expect(enqueue).not.toHaveBeenCalled()
    const dialog = document.querySelector('[data-currency-question] [role="dialog"]')
    expect(dialog?.textContent).toContain('Is this cost in SGD or USD?')
    await act(async () => [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith('USD'))!.click())
    await flush()
    await flush()
    const drafts = (enqueue.mock.calls as unknown as [{ cost?: string; cost_currency?: string }][]).map((c) => c[0])
    expect(drafts.map((d) => [d.cost, d.cost_currency])).toEqual([['5', 'USD'], ['5', 'USD']])
    expect(localStorage.getItem('tikshop:cost-currency')).toBe('USD')
  })

  it('warns, without blocking, when the listing\'s other costs are in another currency', async () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => {
      createRoot(el).render(
        <BulkAdd shop={shop} listing={listing} startIdentifier="A1" costSupported costCurrenciesHere={['USD']} onSaved={onSaved} />,
      )
    })
    await act(async () => [...el.querySelectorAll('button')].find((b) => /Bulk add/.test(b.textContent || ''))!.click())
    expect(el.querySelector('[data-mixed-currency]')).toBeNull()
    await act(async () => type(byPlaceholder(el, 'Cost each')!, '5'))
    expect(el.querySelector('[data-mixed-currency]')?.textContent).toContain('Other variations here are in US$ — keep S$?')
    await act(async () => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Use US$')!.click())
    expect(el.querySelector('[data-mixed-currency]')).toBeNull()
  })

  it('saves a CNY cost as CNY on every variation (9 Dec), and remembers CNY on the phone', async () => {
    localStorage.clear()
    // The backend has said it takes CNY (cost_currencies, 9 Dec).
    localStorage.setItem('tikshop:cost-currencies', 'SGD,USD,CNY')
    const el = await render(true)
    const cny = [...el.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Cost currency"] button')].find(
      (b) => b.textContent === 'CNY',
    )!
    expect(cny).toBeDefined()
    await act(async () => cny.click())
    expect(cny.getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('tikshop:cost-currency')).toBe('CNY')
    const files = el.querySelector<HTMLInputElement>('input[type=file][multiple]')!
    const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' })
    Object.defineProperty(files, 'files', { value: [file, file], configurable: true })
    await act(async () => { files.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await act(async () => {
      type(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!, 'Bowl')
      type(byPlaceholder(el, '18.90')!, '9.90')
      for (const q of el.querySelectorAll<HTMLInputElement>('input[aria-label^="Qty for"]')) type(q, '3')
      type(byPlaceholder(el, 'Cost each')!, '21.84')
    })
    const save = [...el.querySelectorAll('button')].find((b) => /^List \d+ —/.test(b.textContent?.trim() || ''))!
    await act(async () => save.click())
    await flush()
    const drafts = (enqueue.mock.calls as unknown as [{ cost?: string; cost_currency?: string }][]).map((c) => c[0])
    expect(drafts.map((d) => [d.cost, d.cost_currency])).toEqual([['21.84', 'CNY'], ['21.84', 'CNY']])
  })

  it('reserves the whole batch, and says so when the numbers had to move', async () => {
    reserve.mockResolvedValueOnce({ identifier: 'A7', prefix: 'A', seq: 7, last: 8 })
    const el = await render(true)
    const files = el.querySelector<HTMLInputElement>('input[type=file][multiple]')!
    const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' })
    Object.defineProperty(files, 'files', { value: [file, file], configurable: true })
    await act(async () => { files.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await act(async () => {
      type(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!, 'Bowl')
      type(byPlaceholder(el, '18.90')!, '9.90')
    })
    const save = [...el.querySelectorAll('button')].find((b) => /^List \d+ —/.test(b.textContent?.trim() || ''))!
    await act(async () => save.click())
    await flush()
    expect(reserve).toHaveBeenCalledWith('L1', 'A', 1, 2)
    const ids = (enqueue.mock.calls as unknown as [{ identifier: string }][]).map((c) => c[0].identifier)
    expect(ids).toEqual(['A7', 'A8'])
    expect(el.querySelector('[role=status]')?.textContent).toMatch(/A1 was taken.*A7 to A8/)
    expect(onSaved).toHaveBeenLastCalledWith(2, true, { partial: false })
  })
})
