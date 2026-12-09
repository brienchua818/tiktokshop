// @vitest-environment happy-dom
/**
 * The cost currency guard (Brien, 10 Dec). E1-E5 of the (E) India listing
 * were saved as S$5 while the picker sat on its SGD default; they were US$5.
 * So a phone that has never chosen a currency is asked once, "Is this cost in
 * SGD, USD or CNY?", before its first cost is saved, and the answer is kept;
 * and a cost that would leave a listing's costs in two currencies says so,
 * without blocking. The pure parts first, then the hook, then the real form
 * in both looks. Bulk Add and Edit cost: BulkAdd.cost.test.tsx and
 * StockSheet.cost.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---- the real form ------------------------------------------------------

const h = vi.hoisted(() => ({
  live: null as unknown,
  enqueue: vi.fn(async () => {}),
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
  allDrafts: vi.fn(async () => []),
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
import {
  costCurrencyChosen,
  mixedCurrencyNote,
  otherCostCurrencies,
  rememberedCostCurrency,
  useCost,
  MixedCurrencyNote,
} from './CostField'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Quilts', supplier: null, default_weight_kg: null, created_at: '' } as never
const liveVariant = (identifier: string, variant: string, created_at: string) => ({
  identifier, variant, created_at, price: '10', status: 'pushed', external: false, tiktok_sku_id: '1', image_url: '',
  created_by: '', on_tiktok: true, under_review: false, unaccounted: false, removed: false,
  stock_set: 1, stock_available: 1, sold: 0, cancelled: 0,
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
const name = () => input('Variant name')
const price = () => input('Price in Singapore dollars')
const stock = () => input('Stock')
const listButton = () =>
  [...el.querySelectorAll('button')].find((b) => /\blist [A-Z]+\d+$|^Listing…$|^Reserving/i.test(b.textContent?.trim() ?? ''))!


const question = () => document.querySelector('[data-currency-question] [role="dialog"]')
const answer = (c: string) =>
  act(async () => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('[data-currency-question] button')].find(
      (x) => x.textContent?.startsWith(c),
    )
    if (!b) throw new Error('no ' + c + ' answer')
    b.click()
  })
const costBox = () => el.querySelector('input[aria-label^="Cost (optional), in"]') as HTMLInputElement
const drafts = () => (h.enqueue.mock.calls as unknown as [{ cost?: string; cost_currency?: string }][]).map((c) => c[0])

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  localStorage.setItem('tikshop:cost-supported', '1')
  localStorage.setItem('tikshop:cost-currencies', 'SGD,USD,CNY')
  h.live = null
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

describe('otherCostCurrencies and mixedCurrencyNote', () => {
  it('lists the currencies costs are in, most common first; no cost says nothing', () => {
    expect(otherCostCurrencies([])).toEqual([])
    expect(
      otherCostCurrencies([
        { cost: '5', cost_currency: 'USD' },
        { cost: '2', cost_currency: 'usd' },
        { cost: '3', cost_currency: 'SGD' },
        { cost: '', cost_currency: 'CNY' },
        { cost: null },
      ]),
    ).toEqual(['USD', 'SGD'])
    // A cost with no currency is SGD, as the backend reads it.
    expect(otherCostCurrencies([{ cost: 4.2, cost_currency: '' }])).toEqual(['SGD'])
  })

  it('warns only when a typed cost would mix currencies', () => {
    expect(mixedCurrencyNote('5', 'SGD', ['USD'])).toBe('Other variations here are in US$ — keep S$?')
    expect(mixedCurrencyNote('5', 'USD', ['USD'])).toBeNull()
    expect(mixedCurrencyNote('', 'SGD', ['USD'])).toBeNull()
    expect(mixedCurrencyNote('5', 'SGD', [])).toBeNull()
    expect(mixedCurrencyNote('5', 'CNY', ['USD', 'SGD'])).toBe('Other variations here are in US$ and S$ — keep CN¥?')
    expect(mixedCurrencyNote('5', 'SGD', ['USD', 'SGD'])).toBeNull()
  })
})

describe('useCost: asked once, remembered', () => {
  function Form({ onSave }: { onSave: (c: string | null) => void }) {
    const u = useCost()
    const [cost] = useState('5')
    useEffect(() => u.setCost(cost), [cost]) // eslint-disable-line react-hooks/exhaustive-deps
    return (
      <div>
        <p data-testid="cur">{u.currency}</p>
        <button onClick={async () => onSave(await u.confirmCurrency())}>Save</button>
        <MixedCurrencyNote cost={u.cost} currency={u.currency} others={['USD']} onSwitch={u.setCurrency} />
        {u.currencyQuestion}
      </div>
    )
  }
  async function mountForm(onSave: (c: string | null) => void) {
    el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root!.render(<Form onSave={onSave} />))
  }
  const saveBtn = () => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Save')!

  it('a phone that never chose is asked "SGD, USD or CNY?" with three big buttons; the answer is used and kept', async () => {
    const saved: (string | null)[] = []
    await mountForm((c) => saved.push(c))
    expect(costCurrencyChosen()).toBe(false)
    expect(rememberedCostCurrency()).toBe('SGD')
    await act(async () => saveBtn().click())
    expect(question()?.textContent).toContain('Is this cost in SGD, USD or CNY?')
    const answers = [...document.querySelectorAll<HTMLButtonElement>('[data-currency-question] [role="dialog"] .grid button')]
    expect(answers.map((b) => b.textContent)).toEqual(['SGDS$', 'USDUS$', 'CNYCN¥'])
    expect(answers.every((b) => b.className.includes('min-h-16'))).toBe(true)
    expect(saved).toEqual([])
    await answer('USD')
    expect(saved).toEqual(['USD'])
    expect(question()).toBeNull()
    expect(el.querySelector('[data-testid="cur"]')!.textContent).toBe('USD')
    expect(costCurrencyChosen()).toBe(true)
    expect(rememberedCostCurrency()).toBe('USD')
    // Never asked again on this phone.
    await act(async () => saveBtn().click())
    expect(question()).toBeNull()
    expect(saved).toEqual(['USD', 'USD'])
  })

  it('closed unanswered (Escape or Not now): nothing is saved, and it asks again next time', async () => {
    const saved: (string | null)[] = []
    await mountForm((c) => saved.push(c))
    await act(async () => saveBtn().click())
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(question()).toBeNull()
    expect(saved).toEqual([null])
    expect(costCurrencyChosen()).toBe(false)
    await act(async () => saveBtn().click())
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[data-currency-question] button')].find((b) => /^Not now/.test(b.textContent ?? ''))!.click(),
    )
    expect(saved).toEqual([null, null])
  })

  it('a phone that tapped a currency before is not asked', async () => {
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    const saved: (string | null)[] = []
    await mountForm((c) => saved.push(c))
    await act(async () => saveBtn().click())
    expect(question()).toBeNull()
    expect(saved).toEqual(['SGD'])
  })

  it('offers only what the backend takes: "SGD or USD?" before it says CNY', async () => {
    localStorage.removeItem('tikshop:cost-currencies')
    await mountForm(() => {})
    await act(async () => saveBtn().click())
    expect(question()?.textContent).toContain('Is this cost in SGD or USD?')
  })

  it('the mixed-currency warning switches with one tap, and never blocks', async () => {
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    const saved: (string | null)[] = []
    await mountForm((c) => saved.push(c))
    expect(el.querySelector('[data-mixed-currency]')?.textContent).toContain('Other variations here are in US$ — keep S$?')
    await act(async () => saveBtn().click())
    expect(saved).toEqual(['SGD'])
    await act(async () => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Use US$')!.click())
    expect(el.querySelector('[data-mixed-currency]')).toBeNull()
    expect(el.querySelector('[data-testid="cur"]')!.textContent).toBe('USD')
  })
})

describe.each(['classic', 'studio'] as const)('the add form (%s)', (look) => {
  beforeEach(() => setSkin(look))

  async function fill(cost: string) {
    const file = el.querySelector('[data-testid="photo-library-input"]') as HTMLInputElement
    Object.defineProperty(file, 'files', { value: [new Blob(['x'], { type: 'image/jpeg' })], configurable: true })
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })) })
    await flush()
    await act(async () => {
      type(name(), 'Brass bowl')
      type(price(), '12')
      type(stock(), '3')
      type(costBox(), cost)
    })
  }

  it('asks before the first cost is saved, and lists it in the currency answered', async () => {
    await render()
    await fill('5')
    await act(async () => listButton().click())
    await flush()
    expect(h.enqueue).not.toHaveBeenCalled()
    expect(question()?.textContent).toContain('Is this cost in SGD, USD or CNY?')
    await answer('USD')
    await flush()
    await flush()
    expect(drafts().map((d) => [d.cost, d.cost_currency])).toEqual([['5', 'USD']])
    // The next one is not asked, and is in USD.
    await fill('6')
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(question()).toBeNull()
    expect(drafts().map((d) => [d.cost, d.cost_currency])).toEqual([['5', 'USD'], ['6', 'USD']])
  })

  it('closed unanswered: nothing is listed, the details stay', async () => {
    await render()
    await fill('5')
    await act(async () => listButton().click())
    await flush()
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await flush()
    expect(h.enqueue).not.toHaveBeenCalled()
    expect(costBox().value).toBe('5')
    expect(name().value).toBe('Brass bowl')
  })

  it('no cost typed: never asked', async () => {
    await render()
    await fill('')
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(question()).toBeNull()
    expect(h.enqueue).toHaveBeenCalledTimes(1)
  })

  it('warns when the other variations here are costed in US$ and this one is in S$', async () => {
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    h.live = {
      listing_id: 'L1', title: 'Bowls', product_status: 'ACTIVATE', audit_reasons: [], variations_on_tiktok: 2,
      max_skus: 100, checked_at: new Date().toISOString(), cost_supported: true, cost_currencies: ['SGD', 'USD', 'CNY'],
      variants: [
        { ...liveVariant('E1', 'E1 Bowl', '2026-12-08T02:00:00Z'), cost: '5', cost_currency: 'USD' },
        { ...liveVariant('E2', 'E2 Bowl', '2026-12-08T02:01:00Z'), cost: '5', cost_currency: 'USD' },
      ],
    }
    await render()
    expect(el.querySelector('[data-mixed-currency]')).toBeNull()
    await fill('5')
    expect(el.querySelector('[data-mixed-currency]')?.textContent).toContain('Other variations here are in US$ — keep S$?')
    // Not blocking: it lists as S$ when kept.
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(drafts().map((d) => d.cost_currency)).toEqual(['SGD'])
    await fill('5')
    await act(async () => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Use US$')!.click())
    expect(el.querySelector('[data-mixed-currency]')).toBeNull()
    await act(async () => listButton().click())
    await flush()
    await flush()
    expect(drafts().map((d) => d.cost_currency)).toEqual(['SGD', 'USD'])
  })
})
