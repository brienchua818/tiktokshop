// @vitest-environment happy-dom
/**
 * Studio's "On this listing" (design canvas, 29 Nov).
 *
 * Brien: "i like the bottom row part [the coloured chips]… the top row prefix
 * and item name is too big… the on listing photos seem a bit small". Each row
 * is now a card: a photo the card's height, identifier and name at 14 px with
 * the price, a status line (state · cost · who) and the chips. Above them, big
 * totals and three tabs, Sold out being a filter of the variations still on
 * the listing. Classic keeps its rows, header and two tabs exactly as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ListingState, LiveVariant } from '../lib/api'
import type { QueuedDraft } from '../offline/queue'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ listingState: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      listingState: ctl.listingState,
      removedVariations: vi.fn(async () => ({ variants: [], total: 0 })),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  allDrafts: vi.fn(async () => []),
  updateDraft: vi.fn(async () => {}),
  removeDraft: vi.fn(async () => {}),
  getPhoto: vi.fn(async () => null),
  getThumb: vi.fn(async () => null),
}))
vi.mock('../offline/runner', () => ({ kickQueue: vi.fn() }))

import DraftQueue from './DraftQueue'

function variant(id: string, over: Partial<LiveVariant> = {}): LiveVariant {
  return {
    identifier: id, variant: `${id} Crofton 20cm Teal`, price: '28.00', status: 'pushed', external: false,
    tiktok_sku_id: `S${id}`, image_url: '', created_at: '', created_by: 'Ela', state: 'live',
    buyable: true, on_tiktok: true, removed: false, stock_available: 4, stock_total: null, held: 0,
    refunded: 0, at_risk: 0, sold: 0, cancelled: 0, unpaid: 0, cost: '9.50', cost_currency: 'SGD', sales: 0,
    ...over,
  }
}
function state(...variants: LiveVariant[]): ListingState {
  return {
    listing_id: 'L1', title: 'HOUZE live', product_status: 'ACTIVATE', audit_reasons: [],
    variations_on_tiktok: variants.length, removed_count: 0, max_skus: 100, variants,
    checked_at: new Date().toISOString(),
  }
}

let root: Root | null = null
let el: HTMLElement

async function mount(drafts: QueuedDraft[] = []) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<DraftQueue drafts={drafts} listingId="L1" onChanged={async () => {}} onDelete={() => {}} />)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}
const button = (text: RegExp) =>
  [...el.querySelectorAll('button')].find((b) => text.test(b.textContent?.replace(/\s+/g, ' ').trim() ?? ''))
const rowFor = (id: string) =>
  [...el.querySelectorAll('li')].find((li) => [...li.querySelectorAll('span')].some((s) => s.textContent === id)) as
    | HTMLElement
    | undefined
const chip = (row: HTMLElement, text: string) =>
  [...row.querySelectorAll('span')].find((s) => s.textContent === text) as HTMLElement | undefined

const listing = state(
  variant('BRI16', { state: 'reviewing', buyable: false, stock_available: null, sold: 0 }),
  variant('BRI2', { variant: 'BRI2 Wagon', price: '24.87', stock_available: 1, sold: 17, cancelled: 2, unpaid: 1, cost: '' }),
  variant('BRI3', { variant: 'BRI3 Crofton 17.5cm Orange', stock_available: 0, sold: 4, refunded: 1, cost: '11.20' }),
  variant('BRI1', { variant: 'BRI1 Yoga 160L', stock_available: 3, sold: 2, cost: '12.00', cost_currency: 'USD' }),
)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-11-29T10:00:00.000Z'))
  document.body.innerHTML = ''
  ctl.listingState.mockReset()
  ctl.listingState.mockResolvedValue(listing)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
  vi.useRealTimers()
})

describe('Studio rows', () => {
  beforeEach(() => setSkin('studio'))

  it('puts state and cost on the second line, in the design wording', async () => {
    await mount()
    expect(rowFor('BRI16')?.textContent).toContain('In review · S$9.50')
    expect(rowFor('BRI3')?.textContent).toContain('Live · S$11.20')
    expect(rowFor('BRI1')?.textContent).toContain('Live · US$12.00')
    // A blank cost is called out in amber, so it is caught on the stream.
    const noCost = chip(rowFor('BRI2')!, 'no cost')
    expect(noCost?.className).toContain('text-warn')
    // Who listed it is kept, at the end of the line.
    expect(rowFor('BRI1')?.textContent).toContain('· Ela')
  })

  it('colours the stock chip by what is left, and words the rest as chips', async () => {
    await mount()
    expect(chip(rowFor('BRI1')!, '3 left')?.className).toContain('bg-ok-tint')
    expect(chip(rowFor('BRI2')!, '1 left')?.className).toContain('bg-warn-tint')
    expect(chip(rowFor('BRI3')!, 'Sold out')?.className).toContain('bg-bad-tint')
    expect(chip(rowFor('BRI2')!, '17 sold')).toBeDefined()
    expect(chip(rowFor('BRI2')!, '2 cancelled')?.className).toContain('studio-pink')
    expect(chip(rowFor('BRI2')!, '1 unpaid')?.className).toContain('text-warn')
    expect(chip(rowFor('BRI3')!, '1 refunded')).toBeDefined()
    // "0 sold" is an answer; in review there is no stock for sale to show.
    expect(chip(rowFor('BRI16')!, '0 sold')).toBeDefined()
    expect(rowFor('BRI16')?.textContent).not.toMatch(/left|Sold out/)
  })

  it('keeps the photo square at the card height and the name at 14 px', async () => {
    await mount()
    const row = rowFor('BRI1')!
    const photo = row.querySelector('div.bg-chip, img')!
    expect(photo.className).toContain('w-[72px]')
    expect(photo.className).toContain('h-[72px]')
    expect(row.querySelector('.text-sm.truncate')?.textContent).toContain('BRI1 Yoga 160L')
  })

  it('keeps every row action: the card opens stock and price, the bin removes', async () => {
    await mount()
    const row = rowFor('BRI1')!
    expect(row.querySelector('[aria-label="Stock and price for BRI1"]')).not.toBeNull()
    expect(row.querySelector('[aria-label="Remove BRI1 from TikTok"]')).not.toBeNull()
  })

  it('shows the totals, the tabs and the footer hint', async () => {
    await mount()
    const totals = el.querySelector('[aria-label="Listing totals"]')!.textContent!
    expect(totals).toContain('Sold23')
    expect(totals).toContain('4 variations · 1 sold out')
    expect(el.textContent).toContain('On this listing')
    expect(el.textContent).toContain('updated just now')
    expect(button(/^On listing ?4$/)?.getAttribute('aria-pressed')).toBe('true')
    expect(button(/^Sold out ?1$/)).toBeDefined()
    // Removed appears only once something has been, as in Classic.
    expect(button(/^Removed/)).toBeUndefined()
    expect(el.textContent).toContain('Tap a variation for stock, price and cost · newest first')
  })

  it('Sold out filters to the sold-out variations, which stay under On listing too', async () => {
    await mount()
    expect(rowFor('BRI3')).toBeDefined()
    await act(async () => button(/^Sold out ?1$/)!.click())
    expect(button(/^Sold out ?1$/)?.getAttribute('aria-pressed')).toBe('true')
    const ids = [...el.querySelectorAll('li')].map((li) => li.querySelector('.text-identifier')?.textContent)
    expect(ids).toEqual(['BRI3'])
    await act(async () => button(/^On listing ?4$/)!.click())
    expect(el.querySelectorAll('li')).toHaveLength(4)
  })
})

describe('Classic is unchanged', () => {
  it('keeps the bordered list rows, the header count and no Sold out tab', async () => {
    await mount()
    expect(button(/^Sold out/)).toBeUndefined()
    expect(el.textContent).not.toContain('Tap a variation for stock')
    const row = rowFor('BRI1')!
    expect(row.className).toContain('border-b')
    // The 48 px photo and 15 px identifier, as before.
    expect(row.querySelector('.w-12.h-12')).not.toBeNull()
    expect(row.querySelector('.text-\\[15px\\].font-mono')?.textContent).toBe('BRI1')
    // Classic's line still says "awaiting payment" and "SOLD OUT".
    expect(rowFor('BRI2')?.textContent).toContain('1 awaiting payment')
    expect(rowFor('BRI3')?.textContent).toContain('SOLD OUT')
  })
})
