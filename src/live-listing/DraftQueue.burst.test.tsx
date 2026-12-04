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
vi.mock('../offline/runner', () => ({ kickQueue: vi.fn(), retryNow: vi.fn() }))

import DraftQueue, { OFFLINE_TEXT, PAUSED_TEXT } from './DraftQueue'
import { MAX_AUTO_ATTEMPTS } from '../offline/queue'
import { retryNow } from '../offline/runner'
import { resetReachForTests, setUploadStatusForTests } from '../offline/reach'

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
/** The banner's lines: what it is doing, then the count. */
const lines = () => [...(el.querySelector('[role="status"]')?.querySelectorAll('p') ?? [])].map((p) => p.textContent)

beforeEach(() => {
  resetReachForTests()
  vi.mocked(retryNow).mockClear()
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
    expect(lines()).toEqual(['Uploading IN1', '0 of 60 sent — keep this screen open'])
    await render(burst(60, 23))
    expect(lines()).toEqual(['Uploading IN24', '23 of 60 sent — keep this screen open'])
    const bar = el.querySelector('[role="progressbar"]')!
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['23', '60'])
  })

  it('keeps counting a SKU as sent after the listing takes it over and it leaves the queue', async () => {
    // A landed draft is deleted within seconds; the count used to drop it from
    // both numbers and sat near zero for the whole batch (review, 29 Nov).
    await render(burst(10, 0))
    const left = burst(10, 4).filter((d) => d.status !== 'pushed')
    await render(left)
    expect(lines()[1]).toBe('4 of 10 sent — keep this screen open')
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
    expect(lines()[1]).toBe('23 of 60 sent — keep this screen open')
  })

  it('a second Bulk Add mid-burst adds to the total; the next burst starts the count again', async () => {
    await render(burst(10, 4))
    await render([...burst(10, 4), draft(11, 'queued'), draft(12, 'queued')])
    expect(lines()[1]).toBe('4 of 12 sent — keep this screen open')
    // SKUs sent before the next burst began are not counted in it.
    await render(burst(12, 12))
    const later = { created_at: '2026-12-02T10:00:00.000Z' }
    await render([...burst(12, 12), draft(13, 'queued', later), draft(14, 'queued', later)])
    // Nothing in flight yet: waiting, so no "keep this screen open" claim.
    expect(lines()).toEqual(['Waiting to upload', '0 of 2 sent'])
  })

  it('does not count a SKU stopped for a person as still going', async () => {
    const stuck = (i: number) => draft(i, 'failed', { attempts: MAX_AUTO_ATTEMPTS, error: 'Title too short' })
    await render([stuck(1), stuck(2), draft(3, 'uploading')])
    expect(banner()).toBeNull()
  })
})

describe('the upload banner says what the queue is doing (3 Dec, India)', () => {
  const current = (identifier: string, agoMs: number, draftId = 'd-1') =>
    ({ draftId, identifier, listingId: 'L1', startedAt: Date.now() - agoMs })

  it('counts the seconds a push has waited for its reply', async () => {
    setUploadStatusForTests({ current: current('IN1', 35_000), reach: 'unknown' })
    await render(burst(5, 0))
    expect(lines()).toEqual(['Uploading IN1 · waiting 35s', '0 of 5 sent — keep this screen open'])
  })

  it('says the server is working on it when the probe got a reply', async () => {
    setUploadStatusForTests({ current: current('IN1', 50_000), reach: 'server-slow', probedAt: Date.now() })
    await render(burst(5, 0))
    expect(lines()[0]).toBe('Server is working on IN1 (TikTok slow) · 50s')
  })

  it('says there is no connection when the probe got none, and stops claiming to send', async () => {
    setUploadStatusForTests({ current: current('IN1', 40_000), reach: 'offline', probedAt: Date.now() })
    await render(burst(5, 0))
    expect(lines()).toEqual([OFFLINE_TEXT, '0 of 5 sent'])
    expect(banner()).not.toContain('keep this screen open')
  })

  it('a verdict left from the last write is not this one\'s: no "No connection" or "TikTok slow" before its own probe', async () => {
    const before = Date.now() - 60_000
    setUploadStatusForTests({ current: current('IN1', 5_000), reach: 'offline', probedAt: before })
    await render(burst(5, 0))
    expect(lines()).toEqual(['Uploading IN1 · waiting 5s', '0 of 5 sent — keep this screen open'])
    setUploadStatusForTests({ current: current('IN1', 0), reach: 'server-slow', probedAt: before })
    await render(burst(5, 0))
    expect(lines()[0]).toBe('Uploading IN1')
    // A single SKU just going is not "trouble" on a stale verdict.
    await render([draft(1, 'uploading')])
    expect(banner()).toBeNull()
  })

  it('between attempts, the last probe\'s "offline" stands', async () => {
    setUploadStatusForTests({ current: null, reach: 'offline', probedAt: Date.now() - 30_000 })
    await render([draft(1, 'failed', { attempts: 1, retryAfter: Date.now() + 5_000 }), draft(2, 'queued')])
    expect(lines()[0]).toBe(OFFLINE_TEXT)
  })

  it('counts down a retry and offers Retry now, which skips the wait', async () => {
    const rows = [
      draft(1, 'failed', { attempts: 2, retryAfter: Date.now() + 15_000, error: 'no reply' }),
      draft(2, 'queued'),
    ]
    await render(rows)
    expect(lines()[0]).toBe('Retrying IN1 in 15s')
    const button = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Retry now')!
    expect(button).toBeTruthy()
    await act(async () => button.click())
    expect(retryNow).toHaveBeenCalledTimes(1)
  })

  it('shows for a single SKU when it is in trouble, though not when it is just going', async () => {
    await render([draft(1, 'failed', { attempts: 1, retryAfter: Date.now() + 5_000 })])
    expect(lines()[0]).toBe('Retrying IN1 in 5s')
    expect(lines()).toHaveLength(1)
    await render([draft(1, 'uploading')])
    expect(banner()).toBeNull()
    setUploadStatusForTests({ current: current('IN1', 20_000), reach: 'offline', probedAt: Date.now() })
    await render([draft(1, 'uploading')])
    expect(lines()).toEqual([OFFLINE_TEXT])
  })

  it('no Retry now for a SKU stopped for a person', async () => {
    const stuck = draft(1, 'failed', { attempts: MAX_AUTO_ATTEMPTS, error: 'Title too short' })
    await render([stuck, draft(2, 'uploading'), draft(3, 'queued')])
    expect([...el.querySelectorAll('[role="status"] button')]).toHaveLength(0)
  })

  it('says once that the iPad paused the app', async () => {
    setUploadStatusForTests({ paused: true })
    await render(burst(3, 0))
    expect(lines()[0]).toBe(PAUSED_TEXT)
    setUploadStatusForTests({ paused: false })
    await render(burst(3, 0))
    expect(banner()).not.toContain('paused')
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
