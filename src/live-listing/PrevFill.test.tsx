// @vitest-environment happy-dom
/**
 * "Use previous" on price, stock and cost (Brien, 9 Dec): a small button in
 * each box that fills it with the previous variation's figure. The pure
 * choices first, then the single form in both looks, then Bulk Add.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'
import { detailsOf, fillPad, offerCostFill, previousDetails, roomForFigure, type PrevDetails } from './PrevFill'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const d = (over: Partial<PrevDetails> = {}): PrevDetails => ({
  identifier: 'A1', price: '18.90', stock: '4', cost: '2', currency: 'USD', ...over,
})

describe('previousDetails', () => {
  it('takes the last save from this form over the listing', () => {
    expect(previousDetails(d({ identifier: 'A9', price: '5' }), [d()])?.price).toBe('5')
  })
  it('falls back to the newest on the listing (oldest first)', () => {
    expect(previousDetails(null, [d({ identifier: 'A1', price: '1' }), d({ identifier: 'A2', price: '2' })])?.identifier).toBe('A2')
  })
  it('takes the listing\'s own row for the last save once it has one (a corrected price or cost)', () => {
    const saved = d({ identifier: 'B16', price: '24.50', cost: '3.20' })
    expect(previousDetails(saved, [d({ identifier: 'b16', price: '26', cost: '2.80' })])).toMatchObject({ price: '26', cost: '2.80' })
  })
  it('never offers a stock the form refuses', () => {
    expect(detailsOf({ identifier: 'B1', price: '1', stock: 0 }).stock).toBe('')
    expect(detailsOf({ identifier: 'B1', price: '1', stock: 100000 }).stock).toBe('')
    expect(detailsOf({ identifier: 'B1', price: '1', stock: '2.5' }).stock).toBe('')
    expect(detailsOf({ identifier: 'B1', price: '1', stock: 1 }).stock).toBe('1')
  })
  it('gives a box too narrow for the figure the icon alone (Classic cost at 320px)', () => {
    expect(roomForFigure('US$3.20', 85)).toBe(false)
    expect(fillPad('US$3.20', '', 85)).toBe('2.25rem')
    expect(fillPad('US$3.20', '3', 85)).toBe('2.75rem')
    expect(roomForFigure('US$3.20', 160)).toBe(true)
    expect(fillPad('US$3.20', '', 160)).toBe('5.65rem')
    expect(fillPad('US$3.20')).toBe('5.65rem')
  })
  it('is null with nothing before', () => {
    expect(previousDetails(null, [])).toBeNull()
  })
  it('reads a draft or a live row as text, blank currency as SGD', () => {
    expect(detailsOf({ identifier: 'B1', price: '12', stock: 3, cost: ' 4.2 ', cost_currency: '' })).toEqual({
      identifier: 'B1', price: '12', stock: '3', cost: '4.2', currency: 'SGD',
    })
    expect(detailsOf({ identifier: 'B2', price: '12', stock: null, cost: undefined, cost_currency: 'cny' })).toEqual({
      identifier: 'B2', price: '12', stock: '', cost: '', currency: 'CNY',
    })
  })
})

describe('offerCostFill', () => {
  const all = ['SGD', 'USD', 'CNY'] as const
  it('needs a cost, in a currency the picker offers', () => {
    expect(offerCostFill(null, '', 'SGD', all)).toBe(false)
    expect(offerCostFill(d({ cost: '' }), '', 'SGD', all)).toBe(false)
    expect(offerCostFill(d({ currency: 'CNY' }), '', 'SGD', ['SGD', 'USD'])).toBe(false)
    expect(offerCostFill(d(), '', 'SGD', all)).toBe(true)
  })
  it('hides once the box holds it in its currency, or other figures', () => {
    expect(offerCostFill(d(), '2', 'USD', all)).toBe(false)
    expect(offerCostFill(d(), '7', 'USD', all)).toBe(false)
  })
  it('still offers to put the currency right when only that differs', () => {
    expect(offerCostFill(d(), '2', 'SGD', all)).toBe(true)
  })
})

// ---- the single form ----------------------------------------------------

const h = vi.hoisted(() => ({
  live: null as unknown,
  enqueue: vi.fn(async (..._a: unknown[]) => {}),
  drafts: [] as unknown[],
  seq: 2,
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: vi.fn(async () => ({ identifier: `OA${h.seq}`, prefix: 'OA', seq: h.seq++ })),
      listedSkus: vi.fn(async () => [{ seller_sku: 'OA1', title: null }]),
      listingAllowance: vi.fn(async () => {
        throw new Error('offline')
      }),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue: h.enqueue,
  allDrafts: vi.fn(async () => h.drafts),
  removeDraft: vi.fn(async () => {}),
}))
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  toSquareJpeg: vi.fn(async (f: Blob) => f),
}))
vi.mock('../lib/bytes', () => ({ toBase64: vi.fn(async () => 'AAAA') }))
vi.mock('./DraftQueue', () => ({
  default: ({ onLive }: { onLive: (s: unknown) => void }) => {
    useEffect(() => {
      if (h.live) onLive(h.live)
    }, [onLive])
    return null
  },
}))

import ListingDetail from './ListingDetail'
import BulkAdd from './BulkAdd'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Quilts', supplier: null, default_weight_kg: null, created_at: '' } as never
const liveVariant = (identifier: string, created_at: string, over: Record<string, unknown> = {}) => ({
  identifier, variant: `${identifier} Quilt`, created_at, price: '10', status: 'pushed', external: false, tiktok_sku_id: '1',
  image_url: '', created_by: '', on_tiktok: true, removed: false, stock_available: 1, stock_total: 1, ...over,
})
const liveWith = (variants: unknown[]) => ({
  listing_id: 'L1', title: 'Quilts', product_status: 'ACTIVATE', audit_reasons: [], variations_on_tiktok: variants.length,
  max_skus: 100, checked_at: new Date().toISOString(), cost_supported: true, cost_currencies: ['SGD', 'USD', 'CNY'], variants,
})

let root: Root | null = null
let el: HTMLElement
async function render() {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
  })
  await flush()
  await flush()
}
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const input = (label: string) => el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
const nameBox = () => input('Variant name')
const price = () => input('Price in Singapore dollars')
const stock = () => input('Stock')
const cost = () => el.querySelector('input[aria-label^="Cost (optional), in"]') as HTMLInputElement
const fill = (what: string) => el.querySelector(`button[aria-label^="Use previous ${what}"]`) as HTMLButtonElement | null
const pressed = () =>
  el.querySelector('[role="group"][aria-label="Cost currency"] button[aria-pressed="true"]')?.textContent ?? null
const listButton = () =>
  [...el.querySelectorAll('button')].find((b) => /\blist [A-Z]+\d+$|^Listing…$|^Reserving/i.test(b.textContent?.trim() ?? ''))!
async function addPhoto() {
  const file = el.querySelector('[data-testid="photo-library-input"]') as HTMLInputElement
  Object.defineProperty(file, 'files', { value: [new Blob(['x'], { type: 'image/jpeg' })], configurable: true })
  await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
}
async function tap(b: HTMLButtonElement) {
  const down = new Event('pointerdown', { bubbles: true, cancelable: true })
  b.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  await act(async () => b.click())
  await flush()
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  h.live = null
  h.drafts = []
  h.seq = 2
  h.enqueue.mockClear()
  if (!URL.createObjectURL) (URL as { createObjectURL: unknown }).createObjectURL = () => 'blob:x'
  if (!URL.revokeObjectURL) (URL as { revokeObjectURL: unknown }).revokeObjectURL = () => {}
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe.each(['studio', 'classic'] as const)('"Use previous" on the single form (%s)', (look) => {
  beforeEach(() => setSkin(look))

  it('is not there on a listing with no variations yet', async () => {
    h.live = liveWith([])
    await render()
    expect(cost()).not.toBeNull()
    expect(fill('price')).toBeNull()
    expect(fill('stock')).toBeNull()
    expect(fill('cost')).toBeNull()
  })

  it('offers the newest variation on the listing, and hides a figure it did not have', async () => {
    h.live = liveWith([
      liveVariant('OA1', '2026-12-05T02:00:00Z', { price: '9', stock_total: 2, cost: '1', cost_currency: 'SGD' }),
      liveVariant('OA7', '2026-12-06T02:00:00Z', { price: '12.00', stock_total: 5, cost: '' }),
    ])
    await render()
    expect(fill('price')?.getAttribute('aria-label')).toBe('Use previous price S$12.00')
    expect(fill('price')?.textContent).toContain('12.00')
    expect(fill('stock')?.getAttribute('aria-label')).toBe('Use previous stock 5')
    // The newest had no cost: none offered, not an older one's.
    expect(fill('cost')).toBeNull()
  })

  it('each fills its own box only, focuses it, hides itself, and saves nothing', async () => {
    h.live = liveWith([liveVariant('OA7', '2026-12-06T02:00:00Z', { price: '12.00', stock_total: 5, cost: '2.50', cost_currency: 'USD' })])
    await render()
    await act(async () => type(nameBox(), 'Blue quilt'))

    await tap(fill('price')!)
    expect(price().value).toBe('12.00')
    expect(document.activeElement).toBe(price())
    expect(price().selectionStart).toBe(5)
    expect(stock().value).toBe('')
    expect(cost().value).toBe('')
    expect(nameBox().value).toBe('Blue quilt')
    expect(fill('price')).toBeNull()

    await tap(fill('stock')!)
    expect(stock().value).toBe('5')
    expect(document.activeElement).toBe(stock())
    expect(price().value).toBe('12.00')
    expect(cost().value).toBe('')

    expect(pressed()).toBe('SGD')
    await tap(fill('cost')!)
    expect(cost().value).toBe('2.50')
    // The currency comes with it.
    expect(pressed()).toBe('USD')
    expect(cost().getAttribute('aria-label')).toBe('Cost (optional), in USD')
    expect(fill('cost')).toBeNull()
    expect(document.activeElement).toBe(cost())
    expect(nameBox().value).toBe('Blue quilt')
    expect(h.enqueue).not.toHaveBeenCalled()
  })

  it('is undone by editing: offered again for an empty box, never over figures of their own', async () => {
    h.live = liveWith([liveVariant('OA7', '2026-12-06T02:00:00Z', { price: '12.00', stock_total: 5 })])
    await render()
    await tap(fill('price')!)
    await act(async () => type(price(), '15'))
    expect(fill('price')).toBeNull()
    expect(price().value).toBe('15')
    await act(async () => type(price(), ''))
    expect(fill('price')).not.toBeNull()
    expect(fill('price')?.textContent).toContain('12.00')
    await act(async () => type(price(), '1'))
    // The start of 12.00: still offered, as the icon alone, so the box
    // keeps room for the typing; its name still says the figure.
    expect(fill('price')).not.toBeNull()
    expect(fill('price')?.textContent).toBe('')
    expect(fill('price')?.getAttribute('aria-label')).toBe('Use previous price S$12.00')
    expect(price().style.paddingRight).toBe('2.75rem')
  })

  it('saves a copied cost in its currency without the first-cost question, and asks for a typed one later', async () => {
    h.live = liveWith([liveVariant('OA7', '2026-12-06T02:00:00Z', { price: '12.00', stock_total: 5, cost: '21.84', cost_currency: 'CNY' })])
    await render()
    await addPhoto()
    await act(async () => type(nameBox(), 'Blue quilt'))
    await tap(fill('price')!)
    await tap(fill('stock')!)
    await tap(fill('cost')!)
    expect(pressed()).toBe('CNY')
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(document.querySelector('[data-currency-question]')).toBeNull()
    expect(h.enqueue).toHaveBeenCalledTimes(1)
    const draft = h.enqueue.mock.calls[0]![0] as { price: string; stock: number; cost?: string; cost_currency?: string }
    expect([draft.price, draft.stock, draft.cost, draft.cost_currency]).toEqual(['12.00', 5, '21.84', 'CNY'])
    // Not this phone's choice: nothing remembered.
    expect(localStorage.getItem('tikshop:cost-currency')).toBeNull()

    // A cost typed for the next one still gets the question.
    await addPhoto()
    await act(async () => {
      type(nameBox(), 'Red quilt')
      type(price(), '12')
      type(stock(), '1')
      type(cost(), '30')
    })
    await act(async () => listButton().click())
    await flush()
    expect(document.querySelector('[data-currency-question]')).not.toBeNull()
  })

  it('after a save, offers what was just saved, ahead of the listing', async () => {
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    h.live = liveWith([liveVariant('OA7', '2099-01-01T00:00:00Z', { price: '99', stock_total: 9, cost: '1', cost_currency: 'USD' })])
    await render()
    await addPhoto()
    await act(async () => {
      type(nameBox(), 'Blue quilt')
      type(price(), '14.50')
      type(stock(), '3')
      type(cost(), '4.20')
    })
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(h.enqueue).toHaveBeenCalledTimes(1)
    expect(price().value).toBe('')
    expect(fill('price')?.getAttribute('aria-label')).toBe('Use previous price S$14.50')
    expect(fill('stock')?.getAttribute('aria-label')).toBe('Use previous stock 3')
    expect(fill('cost')?.getAttribute('aria-label')).toBe('Use previous cost S$4.20')
  })

  it('sits inside its box, a 44 px-wide target, and the box makes room for it', async () => {
    h.live = liveWith([liveVariant('OA7', '2026-12-06T02:00:00Z', { price: '12.00', stock_total: 5, cost: '2', cost_currency: 'SGD' })])
    await render()
    for (const [what, box] of [['price', price()], ['stock', stock()], ['cost', cost()]] as const) {
      const b = fill(what)!
      expect(b.parentElement).toBe(box.parentElement)
      expect(b.className).toContain('absolute')
      expect(b.className).toContain('inset-y-0')
      expect(b.className).toContain('min-w-11')
      expect(box.style.paddingRight).not.toBe('')
    }
    await tap(fill('stock')!)
    expect(stock().style.paddingRight).toBe('')
  })
})

describe('"Use previous" after corrections, and the copied currency', () => {
  const pushed = (identifier: string, over: Record<string, unknown> = {}) => ({
    id: identifier, listing_id: 'L1', shop_id: 'HZ', identifier, variant_name: 'Quilt', price: '24.50', stock: 6,
    cost: '3.20', cost_currency: 'USD', status: 'pushed', created_at: '2026-12-06T02:00:00Z', ...over,
  })

  it('offers the live price and cost over this phone\'s pushed draft once corrected', async () => {
    h.drafts = [pushed('B16')]
    h.live = liveWith([liveVariant('B16', '2026-12-06T02:00:05Z', { price: '26.00', stock_total: 6, cost: '2.80', cost_currency: 'USD' })])
    await render()
    expect(fill('price')?.getAttribute('aria-label')).toBe('Use previous price S$26.00')
    expect(fill('cost')?.getAttribute('aria-label')).toBe('Use previous cost US$2.80')
    expect(fill('stock')?.getAttribute('aria-label')).toBe('Use previous stock 6')
  })

  it('keeps the draft\'s stock when the live row has none above 0, and offers no 0', async () => {
    h.drafts = [pushed('B16', { stock: 4 })]
    h.live = liveWith([liveVariant('B16', '2026-12-06T02:00:05Z', { stock_total: 0, stock_available: 0 })])
    await render()
    expect(fill('stock')?.getAttribute('aria-label')).toBe('Use previous stock 4')
  })

  it('has no stock button for a live row set to 0 with nothing sold', async () => {
    h.live = liveWith([liveVariant('B17', '2026-12-06T02:00:05Z', { stock_total: 0, stock_available: 0 })])
    await render()
    expect(fill('price')).not.toBeNull()
    expect(fill('stock')).toBeNull()
  })

  it('goes back to the phone\'s currency after saving a copied cost', async () => {
    localStorage.setItem('tikshop:cost-currency-chosen', '1')
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    h.live = liveWith([liveVariant('OA7', '2026-12-06T02:00:00Z', { price: '12.00', stock_total: 5, cost: '16', cost_currency: 'CNY' })])
    await render()
    await addPhoto()
    await act(async () => type(nameBox(), 'Blue quilt'))
    await tap(fill('price')!)
    await tap(fill('stock')!)
    await tap(fill('cost')!)
    expect(pressed()).toBe('CNY')
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(h.enqueue).toHaveBeenCalledTimes(1)
    expect((h.enqueue.mock.calls[0]![0] as { cost_currency?: string }).cost_currency).toBe('CNY')
    expect(pressed()).toBe('SGD')

    await addPhoto()
    await act(async () => {
      type(nameBox(), 'Red quilt')
      type(price(), '12')
      type(stock(), '1')
      type(cost(), '4')
    })
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(document.querySelector('[data-currency-question]')).toBeNull()
    expect(h.enqueue).toHaveBeenCalledTimes(2)
    const second = h.enqueue.mock.calls[1]![0] as { cost?: string; cost_currency?: string }
    expect([second.cost, second.cost_currency]).toEqual(['4', 'SGD'])
    expect(localStorage.getItem('tikshop:cost-currency')).toBe('SGD')
  })

  it('goes back to the phone\'s currency when the copied cost is emptied', async () => {
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    h.live = liveWith([liveVariant('OA7', '2026-12-06T02:00:00Z', { cost: '16', cost_currency: 'CNY' })])
    await render()
    await tap(fill('cost')!)
    expect(pressed()).toBe('CNY')
    await act(async () => type(cost(), ''))
    expect(pressed()).toBe('SGD')
  })
})

describe('"Use previous" in Bulk Add', () => {
  const prev: PrevDetails = { identifier: 'A3', price: '18.90', stock: '2', cost: '3', currency: 'USD' }
  const byPlaceholder = (p: string) => el.querySelector<HTMLInputElement>(`input[placeholder="${p}"]`)
  async function renderBulk(previous: PrevDetails | null) {
    el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => {
      root!.render(
        <BulkAdd shop={shop} listing={listing} startIdentifier="A4" costSupported previous={previous} onSaved={async () => {}} />,
      )
    })
    await act(async () => [...el.querySelectorAll('button')].find((b) => /Bulk add/.test(b.textContent || ''))!.click())
  }

  it.each(['studio', 'classic'] as const)('fills the shared price and the cost with its currency (%s), and has no stock button', async (look) => {
    setSkin(look)
    await renderBulk(prev)
    expect(fill('stock')).toBeNull()
    await tap(fill('price')!)
    expect(byPlaceholder('18.90')!.value).toBe('18.90')
    expect(byPlaceholder('Cost each')!.value).toBe('')
    await tap(fill('cost')!)
    expect(byPlaceholder('Cost each')!.value).toBe('3')
    expect(pressed()).toBe('USD')
    expect(byPlaceholder('18.90')!.value).toBe('18.90')
    expect(fill('price')).toBeNull()
    expect(fill('cost')).toBeNull()
  })

  it('has none with no previous variation', async () => {
    await renderBulk(null)
    expect(fill('price')).toBeNull()
    expect(fill('cost')).toBeNull()
  })
})
