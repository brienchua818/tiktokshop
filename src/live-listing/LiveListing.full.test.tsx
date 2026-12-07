// @vitest-environment happy-dom
/**
 * The picker's "— full" is judged against the shop's own cap (owner, 6 Dec):
 * 150 tried, or what TikTok taught the backend. Not a hard-coded 100.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { tiktokProducts } = vi.hoisted(() => ({ tiktokProducts: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      listings: vi.fn(async () => []),
      listingNames: vi.fn(async () => ({ names: [], checked_at: '' })),
      tiktokProducts,
    },
  }
})
vi.mock('./ListingDetail', () => ({ default: () => <div>DETAIL</div> }))

import LiveListing from './LiveListing'

const product = (id: string, count: number, max?: number) => ({
  listing_id: id, product_name: 'P' + id, sku_count: count, status: 'ACTIVATE', image: '',
  ...(max === undefined ? {} : { max_skus: max }),
})

async function openPicker() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(<LiveListing shop={{ shop_id: 'HZ', brand: 'HOUZE', authorised: true } as never} onQueueChange={() => {}} />)
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  const add = [...el.querySelectorAll('button')].find((b) => /^Add Listing$/.test(b.textContent?.trim() ?? ''))!
  await act(async () => { add.click() })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return el
}

describe('"full" in the listing picker', () => {
  beforeEach(() => { document.body.innerHTML = ''; tiktokProducts.mockReset() })

  it('a listing at 100 is not full while the shop tries 150; one at 150 is', async () => {
    tiktokProducts.mockResolvedValue({ products: [product('1', 100, 150), product('2', 150, 150)], next_page_token: '' })
    const el = await openPicker()
    expect(el.textContent).toContain('100 variations')
    expect(el.textContent).not.toContain('100 variations — full')
    expect(el.textContent).toContain('150 variations — full')
  })

  it('a shop TikTok capped at 100 shows 100 as full', async () => {
    tiktokProducts.mockResolvedValue({ products: [product('1', 100, 100)], next_page_token: '' })
    const el = await openPicker()
    expect(el.textContent).toContain('100 variations — full')
  })

  it('an older backend that states no cap is judged at 100, as before', async () => {
    tiktokProducts.mockResolvedValue({ products: [product('1', 100)], next_page_token: '' })
    const el = await openPicker()
    expect(el.textContent).toContain('100 variations — full')
  })
})
