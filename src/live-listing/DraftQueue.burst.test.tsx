// @vitest-environment happy-dom
/**
 * A Bulk Add burst on the listing screen (India, 2-8 Dec): the progress
 * banner, and thumbnails that do not decode sixty photos at once. Through the
 * real DraftQueue; the network, IndexedDB and the sender are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { QueuedDraft } from '../offline/queue'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      listingState: vi.fn(() => new Promise(() => {})),
      removedVariations: vi.fn(async () => ({ variants: [], total: 0 })),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  allDrafts: vi.fn(async () => []),
  updateDraft: vi.fn(async () => {}),
  removeDraft: vi.fn(async () => {}),
  getPhoto: vi.fn(async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' })),
  getThumb: vi.fn(async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' })),
}))
vi.mock('../offline/runner', () => ({ kickQueue: vi.fn() }))

import DraftQueue from './DraftQueue'
import { MAX_AUTO_ATTEMPTS } from '../offline/queue'

function draft(i: number, status: QueuedDraft['status'], over: Partial<QueuedDraft> = {}): QueuedDraft {
  return {
    draft_id: `d-${i}`, listing_id: 'L1', stream_id: 'L1', continues_from: null, shop_id: 'HZ',
    identifier: `IN${i}`, title: 'HOUZE live', variant_name: `design ${i}`, price: '10', stock: 1,
    weight_kg: '1', dimensions: null, include_dims_in_title: false, image_preview: null,
    tiktok_image_uri: null, tiktok_attribute_image_uri: null, status, error: null,
    idempotency_key: `k-${i}`, created_at: `2026-12-02T09:00:${String(i).padStart(2, '0')}.000Z`,
    attempts: 0, retryAfter: 0, settled: status === 'pushed',
    ...(status === 'pushed' ? { pushed_at: `2026-12-02T09:30:${String(i).padStart(2, '0')}.000Z` } : {}),
    ...over,
  } as QueuedDraft
}
/** A burst of `total` with the first `sent` through and the next one uploading. */
function burst(total: number, sent: number): QueuedDraft[] {
  return Array.from({ length: total }, (_, i) =>
    draft(i + 1, i < sent ? 'pushed' : i === sent ? 'uploading' : 'queued'),
  )
}

let root: Root
let el: HTMLElement
async function render(drafts: QueuedDraft[]) {
  await act(async () => {
    root.render(<DraftQueue drafts={drafts} listingId="L1" onChanged={async () => {}} onDelete={() => {}} />)
  })
}
const banner = () => el.querySelector('[role="status"]')?.textContent ?? null

beforeEach(() => {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
})

describe('the upload progress banner', () => {
  it('counts a burst from start to finish and asks for the screen to stay open', async () => {
    await render(burst(60, 0))
    expect(banner()).toBe('Uploading 0 of 60 — keep this screen open')
    await render(burst(60, 23))
    expect(banner()).toBe('Uploading 23 of 60 — keep this screen open')
    const bar = el.querySelector('[role="progressbar"]')!
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['23', '60'])
  })

  it('keeps counting a SKU as sent after the listing takes it over and it leaves the queue', async () => {
    // A landed draft is deleted within seconds; the count used to drop it from
    // both numbers and sat near zero for the whole batch (review, 29 Nov).
    await render(burst(10, 0))
    const left = burst(10, 4).filter((d) => d.status !== 'pushed')
    await render(left)
    expect(banner()).toBe('Uploading 4 of 10 — keep this screen open')
  })

  it('is not shown for a single SKU, nor once the burst is done', async () => {
    await render([draft(1, 'pushed'), draft(2, 'uploading')])
    expect(banner()).toBeNull()
    await render(burst(5, 4))                          // the last one going
    expect(banner()).toBeNull()
    await render(burst(5, 5))
    expect(banner()).toBeNull()
  })

  it('opened mid-burst, counts what this burst already sent', async () => {
    await render(burst(60, 23))
    expect(banner()).toBe('Uploading 23 of 60 — keep this screen open')
  })

  it('a second Bulk Add mid-burst adds to the total; the next burst starts the count again', async () => {
    await render(burst(10, 4))
    await render([...burst(10, 4), draft(11, 'queued'), draft(12, 'queued')])
    expect(banner()).toBe('Uploading 4 of 12 — keep this screen open')
    // SKUs sent before the next burst began are not counted in it.
    await render(burst(12, 12))
    const later = { created_at: '2026-12-02T10:00:00.000Z' }
    await render([...burst(12, 12), draft(13, 'queued', later), draft(14, 'queued', later)])
    expect(banner()).toBe('Uploading 0 of 2 — keep this screen open')
  })

  it('does not count a SKU stopped for a person as still going', async () => {
    const stuck = (i: number) => draft(i, 'failed', { attempts: MAX_AUTO_ATTEMPTS, error: 'Title too short' })
    await render([stuck(1), stuck(2), draft(3, 'uploading')])
    expect(banner()).toBeNull()
  })
})

describe('the queue thumbnail', () => {
  it('decodes off the main thread and only when scrolled near', async () => {
    await render([draft(1, 'queued')])
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    const img = el.querySelector('ul img')
    expect(img).not.toBeNull()
    expect([img!.getAttribute('decoding'), img!.getAttribute('loading'), img!.getAttribute('alt')]).toEqual(['async', 'lazy', ''])
  })
})
