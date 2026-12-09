// @vitest-environment happy-dom
/**
 * What one push writes when it fails, on the real queue (fake-indexeddb).
 *
 * The sender retries the moment a wait runs out, so what a failure costs —
 * one of the five automatic attempts, or none — decides whether a Wi-Fi
 * outage or a sign-out leaves the queue moving or parks all of it.
 */
import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// As in runner.stream.test.tsx: fake-indexeddb's structuredClone turns
// happy-dom's Blob into a plain object; a browser keeps the Blob itself.
vi.hoisted(() => {
  const orig = globalThis.structuredClone
  globalThis.structuredClone = ((v: unknown, o?: StructuredSerializeOptions) =>
    v instanceof Blob ? v : orig(v, o)) as typeof structuredClone
})

const ctl = vi.hoisted(() => ({
  push: null as null | (() => Promise<unknown>),
  state: null as null | (() => Promise<unknown>),
  prep: null as null | (() => void),
  squares: 0,
}))

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      pushDraft: vi.fn(() => ctl.push!()),
      listingState: vi.fn(() => (ctl.state ? ctl.state() : Promise.reject(new real.ApiError(0, 'No connection: Load failed')))),
    },
  }
})
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  // Counted, so "the push makes no small copy" (29 Nov) is an assertion.
  toSquareJpeg: async () => {
    ctl.squares++
    throw new Error('no canvas in test')
  },
}))
// A slow step on the phone, simulated where the photo is encoded — the one
// long local step left now there is no thumbnail to make (29 Nov).
vi.mock('../lib/bytes', async (orig) => {
  const real = await orig<typeof import('../lib/bytes')>()
  return {
    ...real,
    toBase64: async (b: Blob) => {
      ctl.prep?.()
      return real.toBase64(b)
    },
  }
})

import { api, ApiError, LANDED_READ } from '../lib/api'
import { resetReachForTests, setUploadStatusForTests, uploadStatus, watchVisibility } from './reach'
import { readPushLog, resetPushLogForTests } from './pushlog'
import { getIdToken, getSessionToken, hasCredential, setIdToken, setSessionToken } from '../lib/script-api'
import { AUTH_FAULT_RETRY_MS, pushOne, UNREACHED_RETRY_MS } from './push'
import { drainQueue } from './runner'
import {
  allDrafts, enqueue, getDraft, isStuck, MAX_AUTO_ATTEMPTS, nextBatch, PARKED, resetDevice, revivable, skipBackoff,
  updateDraft, type QueuedDraft,
} from './queue'
import type { Draft } from '../types'

let n = 0
function draft(): Draft {
  n++
  return {
    draft_id: `p${n}`, listing_id: 'L1', stream_id: 'L1', continues_from: null, shop_id: 'HZ',
    identifier: `A${n}`, title: 'HOUZE live', variant_name: 'v', price: '9.90', stock: 1, weight_kg: '1',
    dimensions: null, include_dims_in_title: false, image_preview: null, tiktok_image_uri: null,
    tiktok_attribute_image_uri: null, status: 'queued', error: null, idempotency_key: `k${n}`,
    created_at: new Date(Date.UTC(2026, 9, 17, 3, 0, n)).toISOString(),
  }
}
const photo = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
const row = async (id: string) => (await getDraft(id)) as QueuedDraft

beforeEach(async () => {
  for (const d of await allDrafts()) await updateDraft(d.draft_id, { status: 'pushed' })
  await resetDevice()
  ctl.push = null
  ctl.state = null
  ctl.prep = null
  ctl.squares = 0
  vi.mocked(api.pushDraft).mockClear()
  vi.mocked(api.listingState).mockClear()
  resetReachForTests()
  resetPushLogForTests()
  setSessionToken(null)
  setIdToken('google-id-token')                     // signed in
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('a push the backend took with a shortened name (review, 6 Dec)', () => {
  it('records what buyers see on the draft, so the row can say so', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1',
      variant_name: 'A1 Hand thrown reactive glaze stoneware dinner', name_truncated: true, name_max: 50 })
    await pushOne(await row(q.draft_id))
    const r = await row(q.draft_id)
    expect([r.status, r.name_shortened_to]).toEqual(['pushed', 'A1 Hand thrown reactive glaze stoneware dinner'])
  })

  it('records nothing when the name went whole', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1',
      variant_name: 'A1 Teal', name_truncated: false })
    await pushOne(await row(q.draft_id))
    expect((await row(q.draft_id)).name_shortened_to ?? null).toBeNull()
  })
})

describe('a failed push', () => {
  it('that reached nobody costs none of the five attempts, however long the outage', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.reject(new ApiError(0, 'No connection: Load failed'))
    for (let i = 0; i < MAX_AUTO_ATTEMPTS * 3; i++) {
      const before = Date.now()
      await pushOne(await row(q.draft_id))
      const r = await row(q.draft_id)
      expect(r.attempts).toBe(0)
      expect(r.status).toBe('failed')
      expect(r.error).toMatch(/No connection/)
      expect(r.retryAfter).toBeGreaterThanOrEqual(before + UNREACHED_RETRY_MS)
    }
    expect(isStuck(await row(q.draft_id))).toBe(false)
  })

  it('that timed out still counts: it may have reached TikTok', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.reject(new ApiError(0, 'gave no reply after 120s', 'TIMEOUT'))
    await pushOne(await row(q.draft_id))
    expect((await row(q.draft_id)).attempts).toBe(1)
  })

  it('because nobody is signed in waits, says why, and is neither charged nor parked — and sends nothing', async () => {
    const q = await enqueue(draft(), photo())
    setIdToken(null)
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(await row(q.draft_id))
    const r = await row(q.draft_id)
    expect(api.pushDraft).not.toHaveBeenCalled()
    expect(r.attempts).toBe(0)
    expect(r.retryAfter).toBeLessThan(PARKED)
    expect(r.error).toMatch(/Sign in/)
    expect(isStuck(r)).toBe(false)
  })

  it('with a sign-in the backend calls dead drops it, so the photo is not re-sent every ten seconds', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.reject(new ApiError(401, 'Your Google sign-in has expired. Sign in again.', 'TOKEN_REJECTED'))
    for (let i = 0; i < 5; i++) await pushOne(await row(q.draft_id))
    expect(api.pushDraft).toHaveBeenCalledTimes(1)
    expect(hasCredential()).toBe(false)               // the app shell now shows sign-in
    const r = await row(q.draft_id)
    expect([r.attempts, isStuck(r)]).toEqual([0, false])
  })

  it('never drops a sign-in made after the push set out', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = async () => {
      setIdToken(null)                                // signed out ...
      setIdToken('the-next-persons-token')            // ... and the next person in
      throw new ApiError(401, 'Your Google sign-in has expired. Sign in again.', 'TOKEN_REJECTED')
    }
    await pushOne(await row(q.draft_id))
    expect(getIdToken()).toBe('the-next-persons-token')
  })

  it('never drops a session renewed while the push was out, whatever the old one\'s refusal says', async () => {
    const session = (msLeft: number, tag: string) =>
      btoa(JSON.stringify({ e: 'a@x.com', x: Date.now() + msLeft })).replace(/=+$/, '') + '.sig-' + tag
    const q = await enqueue(draft(), photo())
    setIdToken(null)
    setSessionToken(session(90_000, 'old'))
    const renewed = session(14 * 3600_000, 'new')
    ctl.push = async () => {
      setSessionToken(renewed)                        // the app's check-in landed meanwhile
      throw new ApiError(401, 'Your sign-in has expired after a long day. Sign in again.', 'SESSION_EXPIRED')
    }
    await pushOne(await row(q.draft_id))
    expect(getSessionToken()).toBe(renewed)
  })

  it('a sign-in lost in transit is tried again as soon as an outage is, not held a minute', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.reject(new ApiError(401, 'Your session is still good, so try again.', 'CREDENTIAL_LOST_IN_TRANSIT'))
    const before = Date.now()
    await pushOne(await row(q.draft_id))
    const r = await row(q.draft_id)
    expect(r.retryAfter).toBeLessThan(before + AUTH_FAULT_RETRY_MS)
    expect(getIdToken()).toBe('google-id-token')
  })

  it('refused for a backend fault waits a minute, not ten seconds, and keeps the sign-in', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.reject(new ApiError(401, 'The backend is not set up for this app.', 'CLIENT_ID_MISMATCH'))
    const before = Date.now()
    await pushOne(await row(q.draft_id))
    const r = await row(q.draft_id)
    expect(r.retryAfter).toBeGreaterThanOrEqual(before + AUTH_FAULT_RETRY_MS)
    expect(r.attempts).toBe(0)
    expect(getIdToken()).toBe('google-id-token')
  })

  it('with the sign-in lapsed, the sender does not stop without a word: each SKU says why', async () => {
    const q = await enqueue(draft(), photo())
    setIdToken(null)
    await drainQueue()
    const r = await row(q.draft_id)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/Sign in/)
    expect(api.pushDraft).not.toHaveBeenCalled()
  })

  it('never turns a SKU another attempt has put live back into a failed one', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = async () => {
      // The watchdog gave up on this push; a second one went through meanwhile.
      await updateDraft(q.draft_id, { status: 'pushed', settled: true, pushed_at: new Date().toISOString() })
      throw new ApiError(503, 'Service unavailable')
    }
    await pushOne(await row(q.draft_id))
    const r = await row(q.draft_id)
    expect(r.status).toBe('pushed')
    expect(r.settled).toBe(true)
  })
})

describe('an upload the app died during', () => {
  it('on its fifth attempt asks for a person, instead of sitting under "waiting" for good', async () => {
    const { reviveOrphanedUploads } = await import('./queue')
    const q = await enqueue(draft(), photo())
    await updateDraft(q.draft_id, { status: 'uploading', uploading_at: 1, attempts: MAX_AUTO_ATTEMPTS - 1 })
    await reviveOrphanedUploads()
    const r = await row(q.draft_id)
    expect(r.attempts).toBe(MAX_AUTO_ATTEMPTS)
    expect(isStuck(r)).toBe(true)
  })

  it('before its fifth goes back in the queue', async () => {
    const { reviveOrphanedUploads } = await import('./queue')
    const q = await enqueue(draft(), photo())
    await updateDraft(q.draft_id, { status: 'uploading', uploading_at: 1, attempts: 1 })
    await reviveOrphanedUploads()
    const r = await row(q.draft_id)
    expect([r.status, r.attempts, isStuck(r)]).toEqual(['queued', 2, false])
  })
})

describe('a long push', () => {
  it('keeps its claim through every long step, so it is never revived while still running', async () => {
    const t0 = Date.parse('2026-10-17T03:00:00Z')
    let clock = t0
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const q = await enqueue(draft(), photo())
    const seen: number[] = []
    ctl.prep = () => { clock = t0 + 100_000 }             // a slow photo on the phone
    ctl.push = async () => {
      seen.push(revivable(await allDrafts(), t0 + 200_000).length)
      clock = t0 + 240_000                                 // then the 120 s deadline
      throw new ApiError(0, 'gave no reply after 120s', 'TIMEOUT')
    }
    ctl.state = async () => {
      seen.push(revivable(await allDrafts(), t0 + 300_000).length)
      return { variants: [], checked_at: new Date(clock).toISOString() }
    }
    await pushOne(await row(q.draft_id))
    expect(seen).toEqual([0, 0])
  })
})

describe('cost per variation (29 Nov)', () => {
  it('sends the cost and its currency with the push', async () => {
    const q = await enqueue({ ...draft(), cost: '4.50', cost_currency: 'USD' }, photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(await row(q.draft_id))
    const body = vi.mocked(api.pushDraft).mock.calls[0]?.[0] as Record<string, unknown>
    expect([body.cost, body.cost_currency]).toEqual(['4.50', 'USD'])
  })

  it('sends a CNY cost as CNY (9 Dec), never as the SGD default', async () => {
    const q = await enqueue({ ...draft(), cost: '21.84', cost_currency: 'CNY' }, photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(await row(q.draft_id))
    const body = vi.mocked(api.pushDraft).mock.calls[0]?.[0] as Record<string, unknown>
    expect([body.cost, body.cost_currency]).toEqual(['21.84', 'CNY'])
  })

  it('sends neither when no cost was typed', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(await row(q.draft_id))
    const body = vi.mocked(api.pushDraft).mock.calls[0]?.[0] as Record<string, unknown>
    expect('cost' in body || 'cost_currency' in body).toBe(false)
  })
})

describe('a Bulk Add burst (India, 2-8 Dec)', () => {
  it('saves each draft and its photo together: the sender never reads a draft without its photo', async () => {
    // One snapshot of both stores at a time, as often as the database will
    // answer, while sixty saves go in. A draft committed before its photo
    // shows up here as an orphan; with the two in one write it cannot.
    const snapshot = () =>
      new Promise<{ drafts: string[]; photos: string[] }>((resolve, reject) => {
        const open = indexedDB.open('tikshop')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const t = db.transaction(['drafts', 'photos'], 'readonly')
          const d = t.objectStore('drafts').getAllKeys()
          const p = t.objectStore('photos').getAllKeys()
          t.oncomplete = () => {
            db.close()
            resolve({ drafts: d.result.map(String), photos: p.result.map(String) })
          }
        }
      })
    const orphans = new Set<string>()
    let looks = 0
    let done = false
    const reader = (async () => {
      while (!done) {
        const { drafts, photos } = await snapshot()
        looks++
        for (const id of drafts) if (!photos.includes(id)) orphans.add(id)
      }
    })()
    // One after another, as Bulk Add saves them. Sixty at once on the kept
    // connection (29 Nov audit) finish before the reader can look twice.
    for (let i = 0; i < 60; i++) await enqueue(draft(), photo())
    done = true
    await reader
    expect(looks).toBeGreaterThan(1)
    expect([...orphans]).toEqual([])
  })

  it('stores exactly what it stored before', async () => {
    const { getPhoto } = await import('./queue')
    const d = draft()
    const q = await enqueue(d, photo())
    expect(await row(q.draft_id)).toEqual({ ...d, attempts: 0, retryAfter: 0, settled: false })
    expect((await getPhoto(q.draft_id))?.size).toBe(4)
    const bare = await enqueue(draft(), null)
    expect(await getPhoto(bare.draft_id)).toBeUndefined()
  })

  it('asks the browser to keep its storage, once', async () => {
    const { keepStorage, resetKeepStorageForTests } = await import('./queue')
    resetKeepStorageForTests()
    const persist = vi.fn(async () => true)
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist, persisted: async () => false } })
    try {
      await enqueue(draft(), photo())
      await enqueue(draft(), photo())
      expect(await keepStorage()).toBe(true)
      expect(persist).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined })
      resetKeepStorageForTests()
    }
  })

  it('without the storage API, or refused, saving still works', async () => {
    const { keepStorage, resetKeepStorageForTests } = await import('./queue')
    resetKeepStorageForTests()
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persist: () => Promise.reject(new Error('denied')) },
    })
    try {
      const q = await enqueue(draft(), photo())
      expect(await keepStorage()).toBe(false)
      expect((await row(q.draft_id)).status).toBe('queued')
    } finally {
      Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined })
      resetKeepStorageForTests()
    }
  })

  const full = () => Promise.reject(new ApiError(409, 'This listing has 100 variations, the most TikTok allows.', 'LISTING_FULL'))

  it('crossing 100 parks every draft behind it with one backend push, not one each', async () => {
    const qs = []
    for (let i = 0; i < 40; i++) qs.push(await enqueue(draft(), photo()))
    ctl.push = full
    await drainQueue()
    expect(api.pushDraft).toHaveBeenCalledTimes(1)
    for (const q of qs) {
      const r = await row(q.draft_id)
      expect(isStuck(r)).toBe(true)
      expect(r.error).toMatch(/^\[listing-full\] This listing has 100/)
      expect([r.status, r.attempts, r.retryAfter]).toEqual(['failed', MAX_AUTO_ATTEMPTS, Number.MAX_SAFE_INTEGER])
    }
  })

  it('leaves alone what is not waiting on that listing', async () => {
    const first = await enqueue(draft(), photo())
    const sent = await enqueue(draft(), photo())
    await updateDraft(sent.draft_id, { status: 'pushed', settled: true })
    const refused = await enqueue(draft(), photo())
    await updateDraft(refused.draft_id, { status: 'failed', error: 'Title too short', attempts: 1, retryAfter: PARKED })
    const other = await enqueue({ ...draft(), listing_id: 'L2', stream_id: 'L2' }, photo())
    // Tried once and timed out: it may already be on TikTok as the 100th, so
    // it goes through its own push rather than to the continuation listing.
    const unclear = await enqueue(draft(), photo())
    await updateDraft(unclear.draft_id, { status: 'failed', error: 'Timed out', attempts: 1, retryAfter: Date.now() + 5000 })
    const waiting = await enqueue(draft(), photo())
    ctl.push = full
    await pushOne(await row(first.draft_id))
    expect(isStuck(await row(unclear.draft_id))).toBe(false)
    expect((await row(unclear.draft_id)).error).toBe('Timed out')
    expect((await row(sent.draft_id)).status).toBe('pushed')
    expect((await row(refused.draft_id)).error).toBe('Title too short')
    expect((await row(other.draft_id)).status).toBe('queued')
    expect(isStuck(await row(waiting.draft_id))).toBe(true)
  })

  it('"Start continuation listing" then moves them all, and the first creates it as before', async () => {
    const { startContinuationListing } = await import('../live-listing/DraftQueue')
    const { needsAttention } = await import('./queue')
    const { LISTING_FULL_MARKER } = await import('./push')
    const qs = []
    for (let i = 0; i < 5; i++) qs.push(await enqueue(draft(), photo()))
    ctl.push = full
    await drainQueue()

    // What the banner's button does, on what the banner counts.
    const parked = needsAttention((await allDrafts()).filter((d) => d.listing_id === 'L1'))
      .filter((d) => d.error?.includes(LISTING_FULL_MARKER))
    expect(parked.map((d) => d.draft_id)).toEqual(qs.map((q) => q.draft_id))
    for (const d of parked) await startContinuationListing(d, 'S2')

    vi.mocked(api.pushDraft).mockClear()
    ctl.push = () => Promise.resolve({ mode: 'listing_created', listing_id: 'L9', product_id: 'L9' })
    let first = true
    vi.mocked(api.pushDraft).mockImplementation((() => {
      const mode = first ? 'listing_created' : 'variation_added'
      first = false
      return Promise.resolve({ mode, listing_id: 'L9', product_id: 'L9' })
    }) as never)
    await drainQueue()
    const bodies = vi.mocked(api.pushDraft).mock.calls.map((c) => c[0] as Record<string, unknown>)
    expect(bodies).toHaveLength(5)
    expect([bodies[0]!.listing_id, bodies[0]!.continues_from]).toEqual([undefined, 'L1'])
    expect(bodies.slice(1).every((b) => b.listing_id === 'L9')).toBe(true)
    for (const q of qs) expect((await row(q.draft_id)).status).toBe('pushed')
    vi.mocked(api.pushDraft).mockImplementation((() => ctl.push!()) as never)
  })
})

describe('one photo per product (29 Nov)', () => {
  it('sends the full photo and no thumbnail, and never makes one', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(await row(q.draft_id))
    const body = vi.mocked(api.pushDraft).mock.calls[0]?.[0] as Record<string, unknown>
    expect('thumb_base64' in body).toBe(false)
    expect(typeof body.photo_base64).toBe('string')
    expect((body.photo_base64 as string).length).toBeGreaterThan(0)
    expect(body.photo_mime).toBe('image/jpeg')
    expect(ctl.squares).toBe(0)
  })
})

describe('the local database, kept open (29 Nov audit)', () => {
  it('opens one connection for many reads and writes, and a write is one transaction', async () => {
    const { forgetConnection } = await import('./queue')
    forgetConnection()
    const open = vi.spyOn(indexedDB, 'open')
    const q = await enqueue(draft(), photo())
    for (let i = 0; i < 10; i++) {
      await allDrafts()
      await updateDraft(q.draft_id, { uploading_at: i })
    }
    expect(open).toHaveBeenCalledTimes(1)
    expect((await row(q.draft_id)).uploading_at).toBe(9)
    // A read that stalled forgets it, so the next one opens afresh.
    forgetConnection()
    await allDrafts()
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('says when this tab wrote to the queue, so the header need not poll', async () => {
    const { onDraftsWritten, removeDraft } = await import('./queue')
    let heard = 0
    const off = onDraftsWritten(() => heard++)
    const q = await enqueue(draft(), photo())
    await updateDraft(q.draft_id, { error: 'x' })
    await removeDraft(q.draft_id)
    await allDrafts()
    off()
    expect(heard).toBe(3)
  })
})

describe('queue thumbnails (29 Nov audit)', () => {
  it('stores the small copy beside the photo, reads it first, and removes both with the draft', async () => {
    const { getThumb, getPhoto, removeDraft } = await import('./queue')
    const small = new Blob(['small'], { type: 'image/jpeg' })
    const q = await enqueue(draft(), photo(), small)
    expect(await (await getThumb(q.draft_id))!.text()).toBe('small')
    // The photo that goes to TikTok is still the full one.
    expect((await getPhoto(q.draft_id))!.size).toBe(4)
    await removeDraft(q.draft_id)
    expect(await getThumb(q.draft_id)).toBeUndefined()
  })

  it('falls back to the full photo for a draft saved without one', async () => {
    const { getThumb } = await import('./queue')
    const q = await enqueue(draft(), photo())
    expect((await getThumb(q.draft_id))!.size).toBe(4)
  })
})

describe('a continuation, remembered (29 Nov audit)', () => {
  it('its first push keeps the new listing id against the one it continues', async () => {
    const { rememberedContinuation } = await import('./queue')
    localStorage.clear()
    const q = await enqueue({ ...draft(), listing_id: null, stream_id: 'C', continues_from: 'L1' }, photo())
    ctl.push = () => Promise.resolve({ mode: 'listing_created', listing_id: 'L2', product_id: 'L2' })
    await pushOne(await row(q.draft_id))
    expect(rememberedContinuation('L1')).toBe('L2')
  })
})

describe('a push with no reply (3 Dec, India)', () => {
  const timeout = (waitedMs = 120_000) => {
    const e = new ApiError(0, '"pushSku" gave no reply after 120s.', 'TIMEOUT')
    e.waitedMs = waitedMs
    return Promise.reject(e)
  }

  it('checks whether it landed with one short read, not two hedged 40 s ones', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = timeout
    ctl.state = async () => ({ variants: [], checked_at: new Date().toISOString() })
    await pushOne(await row(q.draft_id))
    expect(vi.mocked(api.listingState).mock.calls[0]?.[1]).toBe(LANDED_READ)
    expect(LANDED_READ).toEqual({ hedgeMs: Infinity, deadlineMs: 20_000, attempts: 1 })
    const r = await row(q.draft_id)
    expect([r.attempts, r.status]).toEqual([1, 'failed'])
    expect(readPushLog().at(-1)).toMatchObject({ action: 'pushSku', identifier: r.identifier, outcome: 'timeout' })
  })

  it('found landed by that read, is live', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = timeout
    ctl.state = async () => ({
      variants: [{ identifier: q.identifier, push_key: q.idempotency_key }], checked_at: new Date().toISOString(),
    })
    await pushOne(await row(q.draft_id))
    expect((await row(q.draft_id)).status).toBe('pushed')
  })

  it('with the server unreachable, skips the check, costs no attempt and waits only briefly', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => {
      setUploadStatusForTests({ reach: 'offline', probedAt: Date.now() })   // the probe found no server
      return timeout()
    }
    const before = Date.now()
    await pushOne(await row(q.draft_id))
    expect(api.listingState).not.toHaveBeenCalled()
    const r = await row(q.draft_id)
    expect(r.attempts).toBe(0)
    expect(r.retryAfter).toBeGreaterThanOrEqual(before + UNREACHED_RETRY_MS)
    expect(r.retryAfter).toBeLessThan(before + UNREACHED_RETRY_MS + 5_000)
    expect(readPushLog().at(-1)).toMatchObject({ outcome: 'offline', probe: 'offline' })
  })

  it('cut off by the app being hidden, says so once, costs no attempt, and still asks whether it landed', async () => {
    const stop = watchVisibility()
    const q = await enqueue(draft(), photo())
    ctl.push = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      return Promise.reject(new ApiError(0, 'No connection: Load failed'))
    }
    await pushOne(await row(q.draft_id))
    stop()
    const r = await row(q.draft_id)
    expect(r.attempts).toBe(0)
    expect(uploadStatus().paused).toBe(true)
    expect(readPushLog().at(-1)!.outcome).toBe('paused')
    // The next push that gets through clears the notice.
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(r)
    expect(uploadStatus()).toMatchObject({ paused: false, current: null, reach: 'ok' })
    expect(readPushLog().at(-1)!.outcome).toBe('ok')
  })

  it('"offline" left from before this push does not skip its landed check or spare its attempt', async () => {
    setUploadStatusForTests({ reach: 'offline', probedAt: Date.now() - 60_000 })
    const q = await enqueue(draft(), photo())
    ctl.push = timeout
    ctl.state = async () => ({ variants: [], checked_at: new Date().toISOString() })
    await pushOne(await row(q.draft_id))
    expect(api.listingState).toHaveBeenCalledTimes(1)
    expect((await row(q.draft_id)).attempts).toBe(1)
    expect(readPushLog().at(-1)!.outcome).toBe('timeout')
  })

  it('a timeout on time while the page was hidden for a moment is a timeout: it counts', async () => {
    const stop = watchVisibility()
    const q = await enqueue(draft(), photo())
    ctl.push = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      return timeout(120_020)
    }
    ctl.state = async () => ({ variants: [], checked_at: new Date().toISOString() })
    await pushOne(await row(q.draft_id))
    stop()
    expect((await row(q.draft_id)).attempts).toBe(1)
    expect(uploadStatus().paused).toBe(false)
    expect(readPushLog().at(-1)).toMatchObject({ outcome: 'timeout', visibility: 'hidden-during' })
  })

  it('a slow first send and a second that timed out on time is a timeout, not a pause', async () => {
    const t0 = Date.parse('2026-12-03T10:00:00Z')
    let clock = t0
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const q = await enqueue(draft(), photo())
    ctl.push = () => {
      clock = t0 + 160_000                              // 40 s first leg + a 120 s second send
      return timeout(120_000)
    }
    ctl.state = async () => ({ variants: [], checked_at: new Date(clock).toISOString() })
    await pushOne(await row(q.draft_id))
    expect((await row(q.draft_id)).attempts).toBe(1)
    expect(readPushLog().at(-1)!.outcome).toBe('timeout')
  })

  it('a stream\'s first SKU that timed out while offline stays its head: a draft joining later cannot create a second product', async () => {
    const creator = await enqueue({ ...draft(), listing_id: null, stream_id: 'C', continues_from: 'L1' }, photo())
    ctl.push = () => {
      setUploadStatusForTests({ reach: 'offline', probedAt: Date.now() })
      return timeout()
    }
    await pushOne(await row(creator.draft_id))
    const z = await row(creator.draft_id)
    expect(z.attempts).toBe(1)                          // not spent, but "has tried to create" is kept
    // An older draft joins the stream (Start continuation listing again).
    const older = { ...draft(), listing_id: null, stream_id: 'C', continues_from: 'L1', created_at: '2026-01-01T00:00:00.000Z' }
    const joiner = await enqueue(older, photo())
    const all = await allDrafts()
    const later = Date.now() + 3_600_000
    const batch = nextBatch(all, later)
    expect(batch.map((d) => d.draft_id)).toEqual([creator.draft_id])
    expect(batch.map((d) => d.draft_id)).not.toContain(joiner.draft_id)
    // And it does not run up its attempts while offline.
    await pushOne(await row(creator.draft_id))
    expect((await row(creator.draft_id)).attempts).toBe(1)
  })

  it('a clock far past the 120 s timer means the app was asleep, not that the server was slow', async () => {
    const t0 = Date.parse('2026-12-03T10:00:00Z')
    let clock = t0
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const q = await enqueue(draft(), photo())
    ctl.push = () => {
      clock = t0 + 400_000
      return timeout(400_000)
    }
    ctl.state = async () => ({ variants: [], checked_at: new Date(clock).toISOString() })
    await pushOne(await row(q.draft_id))
    expect((await row(q.draft_id)).attempts).toBe(0)
    expect(readPushLog().at(-1)).toMatchObject({ outcome: 'paused', ms: 400_000 })
  })

  it('a TikTok refusal is never called paused or offline', async () => {
    setUploadStatusForTests({ reach: 'offline' })
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.reject(new ApiError(422, 'Title too short', 'TS-PRD-01'))
    await pushOne(await row(q.draft_id))
    expect(readPushLog().at(-1)!.outcome).toBe('error')
    expect(isStuck(await row(q.draft_id))).toBe(true)
  })

  it('shows which SKU is out while it is out, and nothing once it is back', async () => {
    const q = await enqueue(draft(), photo())
    let during: unknown = null
    ctl.push = async () => {
      during = uploadStatus().current
      return { mode: 'variation_added', listing_id: 'L1', product_id: 'L1' }
    }
    await pushOne(await row(q.draft_id))
    expect(during).toMatchObject({ draftId: q.draft_id, identifier: q.identifier, listingId: 'L1' })
    expect(uploadStatus().current).toBeNull()
  })
})

describe('Retry now (skipBackoff)', () => {
  it('makes a draft waiting out its delay due now, and leaves parked and spent ones alone', async () => {
    const waiting = await enqueue(draft(), photo())
    const parked = await enqueue(draft(), photo())
    const spent = await enqueue(draft(), photo())
    const later = Date.now() + 30_000
    await updateDraft(waiting.draft_id, { status: 'failed', attempts: 2, retryAfter: later })
    await updateDraft(parked.draft_id, { status: 'failed', attempts: 1, retryAfter: PARKED })
    await updateDraft(spent.draft_id, { status: 'failed', attempts: MAX_AUTO_ATTEMPTS, retryAfter: later })
    expect(await skipBackoff()).toBe(1)
    const w = await row(waiting.draft_id)
    expect([w.retryAfter, w.attempts, w.idempotency_key]).toEqual([0, 2, waiting.idempotency_key])
    expect((await row(parked.draft_id)).retryAfter).toBe(PARKED)
    expect((await row(spent.draft_id)).retryAfter).toBe(later)
  })
})
