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
  thumb: null as null | (() => void),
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
  toSquareJpeg: async () => {
    ctl.thumb?.()
    throw new Error('no canvas in test')
  },
}))

import { api, ApiError } from '../lib/api'
import { getIdToken, getSessionToken, hasCredential, setIdToken, setSessionToken } from '../lib/script-api'
import { AUTH_FAULT_RETRY_MS, pushOne, UNREACHED_RETRY_MS } from './push'
import { drainQueue } from './runner'
import {
  allDrafts, enqueue, getDraft, isStuck, MAX_AUTO_ATTEMPTS, PARKED, resetDevice, revivable, updateDraft,
  type QueuedDraft,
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
  ctl.thumb = null
  vi.mocked(api.pushDraft).mockClear()
  setSessionToken(null)
  setIdToken('google-id-token')                     // signed in
})
afterEach(() => {
  vi.restoreAllMocks()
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
    ctl.thumb = () => { clock = t0 + 100_000 }            // a slow photo on the phone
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

  it('sends neither when no cost was typed', async () => {
    const q = await enqueue(draft(), photo())
    ctl.push = () => Promise.resolve({ mode: 'variation_added', listing_id: 'L1', product_id: 'L1' })
    await pushOne(await row(q.draft_id))
    const body = vi.mocked(api.pushDraft).mock.calls[0]?.[0] as Record<string, unknown>
    expect('cost' in body || 'cost_currency' in body).toBe(false)
  })
})
