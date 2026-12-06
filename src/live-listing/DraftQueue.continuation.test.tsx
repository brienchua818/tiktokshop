// @vitest-environment happy-dom
/**
 * Continuation listings (29 Nov audit).
 *
 * Drafts moved to a continuation have no listing id until its first push
 * creates it, and the screen lists drafts by listing id: a continuation whose
 * create was refused stranded them on no screen, with no Retry. And each tap
 * of "Start continuation listing" made another product, even when one
 * already existed for this listing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { QueuedDraft } from '../offline/queue'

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
import * as q from '../offline/queue'
import { LISTING_FULL_MARKER } from '../offline/push'

function d(over: Partial<QueuedDraft>): QueuedDraft {
  return {
    draft_id: 'x', listing_id: 'L1', stream_id: 'L1', continues_from: null, shop_id: 'HZ', identifier: 'A1',
    title: 'HOUZE live', variant_name: null, price: '9.90', stock: 1, weight_kg: '1', dimensions: null,
    include_dims_in_title: false, image_preview: null, tiktok_image_uri: null, tiktok_attribute_image_uri: null,
    status: 'queued', error: null, idempotency_key: 'k', created_at: '2026-11-29T10:00:00.000Z',
    attempts: 0, retryAfter: 0, settled: false, ...over,
  }
}
const parkedFull = (id: string, identifier: string) =>
  d({ draft_id: id, identifier, status: 'failed', attempts: q.MAX_AUTO_ATTEMPTS, retryAfter: q.PARKED,
    error: `${LISTING_FULL_MARKER} This listing has 100 variations.` })

let root: Root | null = null
let el: HTMLElement
async function mount(drafts: QueuedDraft[]) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<DraftQueue drafts={drafts} listingId="L1" onChanged={async () => {}} onDelete={() => {}} />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}
const button = (text: RegExp) =>
  [...el.querySelectorAll('button')].find((b) => text.test(b.textContent?.replace(/\s+/g, ' ').trim() ?? ''))

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  ctl.listingState.mockReset()
  ctl.listingState.mockImplementation(() => new Promise(() => {}))
  vi.mocked(q.updateDraft).mockClear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

describe('drafts moving to a continuation', () => {
  it('show under the listing they continue, with Retry once they stop', async () => {
    const refused = d({ draft_id: 'c1', identifier: 'A101', listing_id: null, stream_id: 'C', continues_from: 'L1',
      status: 'failed', attempts: 1, retryAfter: q.PARKED, error: 'Could not read the title of the listing this continues' })
    const behind = d({ draft_id: 'c2', identifier: 'A102', listing_id: null, stream_id: 'C', continues_from: 'L1' })
    vi.mocked(q.allDrafts).mockResolvedValue([refused, behind])
    await mount([])
    expect(el.textContent).toContain('2 SKUs moving to the continuation listing')
    expect(el.textContent).toContain('A101')
    expect(el.textContent).toContain('A102')
    expect(button(/Retry A101/)).toBeDefined()
    expect(button(/Retry A102/)).toBeUndefined()
  })

  it('nothing extra shows when there is no continuation', async () => {
    vi.mocked(q.allDrafts).mockResolvedValue([])
    await mount([])
    expect(el.textContent).not.toContain('moving to the continuation')
    expect(el.textContent).toContain('No SKUs yet')
  })
})

describe('"Start continuation listing"', () => {
  it('joins the continuation that already exists instead of creating another product', async () => {
    const full = [parkedFull('f1', 'A130')]
    const inB = d({ draft_id: 'b1', identifier: 'A110', listing_id: 'L2', stream_id: 'C', continues_from: 'L1',
      status: 'pushed', settled: true })
    vi.mocked(q.allDrafts).mockResolvedValue([...full, inB])
    await mount(full)
    await act(async () => button(/Start continuation listing/)!.click())
    expect(vi.mocked(q.updateDraft)).toHaveBeenCalledWith('f1', expect.objectContaining({
      stream_id: 'C', listing_id: 'L2', continues_from: 'L1', status: 'queued',
    }))
  })

  it('starts a new one, as before, when there is none', async () => {
    const full = [parkedFull('f1', 'A101'), parkedFull('f2', 'A102')]
    vi.mocked(q.allDrafts).mockResolvedValue(full)
    await mount(full)
    await act(async () => button(/Start continuation listing/)!.click())
    const calls = vi.mocked(q.updateDraft).mock.calls as unknown as [string, Partial<QueuedDraft>][]
    expect(calls.map((c) => c[0])).toEqual(['f1', 'f2'])
    expect(calls[0]![1].listing_id).toBeNull()
    expect(calls[0]![1].stream_id).toBe(calls[1]![1].stream_id)
    expect(calls[0]![1].stream_id).not.toBe('L1')
  })
})

describe('queue thumbnails (29 Nov audit)', () => {
  it('a row reads the small copy, not the 1600 px photo', async () => {
    vi.mocked(q.allDrafts).mockResolvedValue([])
    vi.mocked(q.getThumb).mockClear()
    vi.mocked(q.getPhoto).mockClear()
    await mount([d({ draft_id: 'r1', identifier: 'A1' })])
    expect(vi.mocked(q.getThumb)).toHaveBeenCalledWith('r1')
    expect(vi.mocked(q.getPhoto)).not.toHaveBeenCalled()
  })
})

describe('the full banner names the cap the listing actually stopped at (6 Dec)', () => {
  it('says the figure the backend answered with, learned or tried', async () => {
    const at100 = d({ draft_id: 'f1', identifier: 'A101', status: 'failed', attempts: q.MAX_AUTO_ATTEMPTS,
      retryAfter: q.PARKED, error: `${LISTING_FULL_MARKER} This listing is full at 100 variations. Start a continuation listing to carry on.` })
    await mount([at100])
    expect(el.textContent).toContain('This listing is full at 100 variations. 1 SKU waiting.')
    expect(el.textContent).not.toContain('Singapore')
    await act(async () => root?.unmount())
    const at150 = { ...at100, error: `${LISTING_FULL_MARKER} This listing is full at 150 variations. Start a continuation listing to carry on.` }
    await mount([at150])
    expect(el.textContent).toContain('This listing is full at 150 variations.')
  })

  it('falls back to the documented 100, never the 150 only tried, when an older answer gives no figure', async () => {
    await mount([parkedFull('f2', 'A9')])
    expect(el.textContent).toContain('This listing is full at 100 variations.')
  })
})

describe('a name the backend shortened after it was typed (review, 6 Dec)', () => {
  it('says so on the row: what buyers see, and to how many characters', async () => {
    await mount([d({ draft_id: 'n1', identifier: 'A7', status: 'pushed', settled: true,
      name_shortened_to: 'A7 Hand thrown reactive glaze stoneware dinner' })])
    expect(el.querySelector('[data-testid="name-shortened"]')?.textContent).toBe(
      'Buyers see: “A7 Hand thrown reactive glaze stoneware dinner” (shortened to 46 characters)')
  })

  it('says nothing on a row whose name went whole', async () => {
    await mount([d({ draft_id: 'n2', identifier: 'A8', status: 'pushed', settled: true })])
    expect(el.querySelector('[data-testid="name-shortened"]')).toBeNull()
  })
})
