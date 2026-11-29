// @vitest-environment happy-dom
/**
 * Switching brand with a listing open (29 Nov audit).
 *
 * The selection was cleared in LiveListing's own effect, which runs after its
 * children's, so for one commit ListingDetail had the new shop and the old
 * listing, and its effect remembered that listing as the new brand's live
 * listing: the new brand's LIVE pill then looked in the wrong room.
 */
import { describe, it, expect, vi } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const seen = vi.hoisted(() => ({ pairs: [] as string[] }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      listings: vi.fn(async (shop: string) => [
        { listing_id: `${shop}-L`, shop_id: shop, brand: shop, product_name: `${shop} stream`, supplier: '', created_at: '' },
      ]),
      listingNames: vi.fn(async () => ({ names: [], checked_at: '' })),
    },
  }
})
// Stands in for ListingDetail: records each shop and listing it is given, and
// remembers the listing the way the real one does.
vi.mock('./ListingDetail', async () => {
  const { rememberLiveListing } = await import('../live-sales/liveListing')
  return {
    default: ({ shop, listing }: { shop: { shop_id: string }; listing: { listing_id: string } }) => {
      seen.pairs.push(`${shop.shop_id}:${listing.listing_id}`)
      useEffect(() => rememberLiveListing(shop.shop_id, listing.listing_id), [shop.shop_id, listing.listing_id])
      return <div>DETAIL</div>
    },
  }
})

import LiveListing from './LiveListing'
import { liveListingOf } from '../live-sales/liveListing'

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

describe('switching brand with a listing open', () => {
  it("never shows one brand's listing under another, nor remembers it as that brand's live listing", async () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    await act(async () => {
      root.render(<LiveListing shop={{ shop_id: 'HZ', brand: 'HOUZE' } as never} onQueueChange={() => {}} />)
    })
    await tick()
    const row = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('HZ stream'))!
    await act(async () => row.click())
    expect(el.textContent).toContain('DETAIL')
    expect(liveListingOf('HZ')).toBe('HZ-L')

    await act(async () => {
      root.render(<LiveListing shop={{ shop_id: 'TM', brand: 'TABLE MATTERS' } as never} onQueueChange={() => {}} />)
    })
    await tick()
    expect(seen.pairs.every((p) => p === 'HZ:HZ-L')).toBe(true)
    expect(liveListingOf('TM')).toBe('')
    expect(el.textContent).not.toContain('DETAIL')
    expect(el.textContent).toContain('TM stream')
    root.unmount()
  })
})
