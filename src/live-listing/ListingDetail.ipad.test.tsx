// @vitest-environment happy-dom
/**
 * Studio on a landscape iPad (iPad design, 30 Nov): the Listing screen fits
 * the viewport, the form and the list each fill the height and scroll inside
 * themselves, and the square photo is capped so the form fits beside the list.
 *
 * The layout itself is CSS (the "Studio iPad" section at the end of
 * index.css, guarded by tools/studio-ipad.test.ts); this guards the hooks it
 * needs: rendered in Studio, and never in Classic.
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
vi.mock('./DraftQueue', () => ({ default: () => <div data-testid="queue" /> }))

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

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  localStorage.setItem('tikshop:cost-supported', '1')
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('Studio iPad listing: the hooks the landscape layout needs', () => {
  beforeEach(() => setSkin('studio'))

  it('nests screen > columns > form and queue, the panel holding the square and List', async () => {
    await render()
    const screen = el.querySelector('.listing-detail')!
    expect(screen).not.toBeNull()
    const columns = screen.querySelector(':scope > .listing-columns')!
    expect(columns).not.toBeNull()
    const form = columns.querySelector(':scope > .listing-form')!
    expect(form).not.toBeNull()
    expect(columns.querySelector(':scope > .listing-queue [data-testid="queue"]')).not.toBeNull()

    const panel = form.querySelector('.listing-form-panel')!
    expect(panel).not.toBeNull()
    expect(panel.querySelector('.studio-photo-square.aspect-square')).not.toBeNull()
    // List is the panel's one direct-child button: the CSS pins it to the
    // panel's foot with `> button { margin-top: auto }`.
    const direct = [...panel.children].filter((c) => c.tagName === 'BUTTON')
    expect(direct).toHaveLength(1)
    expect(direct[0]!.textContent).toMatch(/to list [A-Z]+\d+$/)
  })
})

describe('Classic listing is unchanged', () => {
  it('renders none of the Studio iPad hooks', async () => {
    await render()
    for (const hook of ['listing-detail', 'listing-form', 'listing-form-panel', 'studio-photo-square']) {
      expect(el.querySelector(`.${hook}`)).toBeNull()
    }
    // The two-column grid and its sticky queue are Classic's own, kept.
    expect(el.querySelector('.listing-columns > .listing-queue')).not.toBeNull()
  })
})
