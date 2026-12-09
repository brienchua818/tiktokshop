// @vitest-environment happy-dom
/**
 * Studio's add form (design canvas, 29 Nov): the photo square with the next
 * SKU on it, then Variant name, and Price / Stock / Cost in one labelled row
 * where the phone is wide enough, the currency choice right under it, and a
 * line saying what buyers will see. Classic keeps its form as it was.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: vi.fn(async () => {
        throw new Error('offline')
      }),
      listedSkus: vi.fn(async () => []),
      listingAllowance: vi.fn(async () => {
        throw new Error('offline')
      }),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue: vi.fn(async () => {}),
  allDrafts: vi.fn(async () => []),
  removeDraft: vi.fn(async () => {}),
}))
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('./DraftQueue', () => ({ default: () => null }))

import ListingDetail from './ListingDetail'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Trays', supplier: null, default_weight_kg: null, created_at: '' } as never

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
}
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const input = (label: RegExp) =>
  [...el.querySelectorAll('input')].find((i) => label.test(i.getAttribute('aria-label') ?? '')) as HTMLInputElement
const labelText = (i: HTMLInputElement) => i.closest('label')?.textContent?.trim() ?? ''
const button = (text: string) =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  // The backend has said it stores costs, so the cost box shows.
  localStorage.setItem('tikshop:cost-supported', '1')
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('Studio add form', () => {
  beforeEach(() => setSkin('studio'))

  it('labels each field and puts price, stock and cost in one row from 360 px', async () => {
    await render()
    expect(labelText(input(/^Variant name$/))).toBe('Variant name')
    expect(labelText(input(/^Price in Singapore dollars$/))).toBe('Price (SGD)')
    expect(labelText(input(/^Stock$/))).toBe('Stock')
    const cost = input(/^Cost \(optional\), in SGD$/)
    expect(labelText(cost)).toMatch(/^Cost · SGD/)
    const row = cost.closest('label')!.parentElement!
    expect(row.className).toContain('grid-cols-2')
    expect(row.className).toContain('min-[360px]:grid-cols-3')
    // Under 360 px the cost takes its own row, as before.
    expect(cost.closest('label')!.className).toContain('col-span-2')
    expect(row.contains(input(/^Stock$/))).toBe(true)
  })

  it('keeps the SGD / USD choice, right under the row', async () => {
    await render()
    const usd = button('USD')!
    expect(button('SGD')!.getAttribute('aria-pressed')).toBe('true')
    await act(async () => usd.click())
    expect(usd.getAttribute('aria-pressed')).toBe('true')
    expect(input(/^Cost \(optional\), in USD$/)).toBeDefined()
    expect(labelText(input(/^Cost/))).toMatch(/^Cost · USD/)
  })

  it('offers no CNY until the backend says it takes it (9 Dec)', async () => {
    await render()
    expect(button('USD')).toBeDefined()
    expect(button('CNY')).toBeUndefined()
  })

  it('offers CNY too (9 Dec), and the phone remembers it for the next variation', async () => {
    // The backend has said it takes CNY (cost_currencies, 9 Dec).
    localStorage.setItem('tikshop:cost-currencies', 'SGD,USD,CNY')
    await render()
    const cny = button('CNY')!
    expect(cny).toBeDefined()
    await act(async () => cny.click())
    expect(cny.getAttribute('aria-pressed')).toBe('true')
    expect(button('SGD')!.getAttribute('aria-pressed')).toBe('false')
    expect(labelText(input(/^Cost/))).toMatch(/^Cost · CNY/)
    expect(localStorage.getItem('tikshop:cost-currency')).toBe('CNY')
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
    await render()
    expect(button('CNY')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('says what buyers will see, and that the cost stays with us', async () => {
    await render()
    const next = el.querySelector('.aspect-square .text-identifier')!.textContent!
    expect(el.textContent).toContain(`Buyers see “${next} …”`)
    await act(async () => type(input(/^Variant name$/), 'Crofton 20cm Teal'))
    expect(el.textContent).toContain(`Buyers see “${next} Crofton 20cm Teal”`)
    expect(el.textContent).toContain('Cost stays with us, never on TikTok.')
  })

  it('refuses a thousands comma in the cost, with the reason', async () => {
    await render()
    await act(async () => type(input(/^Cost/), '1,500'))
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('no commas')
    await act(async () => type(input(/^Cost/), '4,50'))
    expect(input(/^Cost/).value).toBe('4.50')
  })

  it('keeps the prefix editor, Bulk add and the List button', async () => {
    await render()
    expect(el.querySelector('[aria-label^="Next SKU "][aria-label$=". Change the prefix."]')).not.toBeNull()
    expect(button('Bulk add')).toBeDefined()
    expect([...el.querySelectorAll('button')].some((b) => /to list [A-Z]+\d+$/.test(b.textContent ?? ''))).toBe(true)
  })
})

describe('Classic add form is unchanged', () => {
  it('has no field labels or one-row layout, and keeps the cost box beside its currency', async () => {
    await render()
    expect(el.textContent).not.toContain('Price (SGD)')
    expect(el.textContent).not.toContain('Buyers see')
    expect(el.querySelector('.aspect-square')).toBeNull()
    expect(input(/^Price in Singapore dollars$/).placeholder).toBe('Price')
    expect(input(/^Stock$/).placeholder).toBe('Stock')
    expect(input(/^Cost \(optional\), in SGD$/).placeholder).toBe('Cost (optional)')
    expect([...el.querySelectorAll('button')].some((b) => /^List [A-Z]+\d+$/.test(b.textContent ?? ''))).toBe(true)
  })
})
