import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 29 Nov audit. AI name and Voice had no deadline (a stalled upload on weak
 * 4G held "Reading…", and List with it, for as long as the browser liked),
 * and after the first hour every tap waited a fixed 4 s for a Google renewal
 * Safari never gives, even though the app session alone would do.
 */
const promptSilently = vi.fn(() => new Promise<void>(() => {}))
vi.mock('../auth/google', () => ({
  onToken: () => () => {},
  promptSilently: () => promptSilently(),
}))

import { api, AI_TIMEOUT_MS } from './api'
import { ScriptError, setIdToken, setSessionToken } from './script-api'

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
const session = `${b64({ e: 'brien@x.com', n: 'Brien', x: Date.now() + 10 * 3600_000 })}.sig`
const expiredGoogle = `h.${b64({ exp: Math.floor(Date.now() / 1000) - 600 })}.s`
const nearlyExpiredGoogle = `h.${b64({ exp: Math.floor(Date.now() / 1000) + 120 })}.s`

const realFetch = globalThis.fetch
let sent: Record<string, unknown> | null = null
const ok = () =>
  vi.fn(async (_u: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ variant_name: 'Teal pot', material: null, problems: [] }))
  })

beforeEach(() => {
  sent = null
  promptSilently.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  globalThis.fetch = realFetch
  setIdToken(null)
  setSessionToken(null)
})

describe('with a live app session, an AI call never waits on Google', () => {
  it('sends at once, without the expired Google token, and renews in the background', async () => {
    globalThis.fetch = ok() as never
    setIdToken(expiredGoogle)
    setSessionToken(session)
    const started = Date.now()
    await api.variantFromPhoto('AAAA')
    await api.variantFromPhoto('AAAA')
    // The old path waited a fixed 4 s per tap for onToken.
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(sent!.session_token).toBe(session)
    expect(sent!.id_token).toBeUndefined()
    // One renewal in flight, however many taps.
    expect(promptSilently).toHaveBeenCalledTimes(1)
  })

  it('still sends a Google token that is short but not yet expired', async () => {
    globalThis.fetch = ok() as never
    setIdToken(nearlyExpiredGoogle)
    setSessionToken(session)
    await api.variantFromPhoto('AAAA')
    expect(sent!.id_token).toBe(nearlyExpiredGoogle)
    expect(sent!.session_token).toBe(session)
  })
})

describe('without a session, an expired Google token is not sent', () => {
  it('refuses locally with GOOGLE_TOKEN_STALE after the renewal wait', async () => {
    vi.useFakeTimers()
    // Google answers the prompt but sends no credential, as Safari does.
    promptSilently.mockImplementationOnce(async () => {})
    const fetcher = ok()
    globalThis.fetch = fetcher as never
    setIdToken(expiredGoogle)
    const p = api.variantFromPhoto('AAAA').catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(5_000)
    const err = (await p) as ScriptError
    expect(err).toBeInstanceOf(ScriptError)
    expect(err.code).toBe('GOOGLE_TOKEN_STALE')
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('an AI call has a deadline', () => {
  it('gives up with TIMEOUT when the network stalls', async () => {
    vi.useFakeTimers()
    globalThis.fetch = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        }),
    ) as never
    setSessionToken(session)
    const p = api.variantFromPhoto('AAAA').catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS + 10)
    const err = (await p) as ScriptError
    expect(err).toBeInstanceOf(ScriptError)
    expect(err.status).toBe(0)
    expect(err.code).toBe('TIMEOUT')
  })

  it('a stalled body counts too', async () => {
    vi.useFakeTimers()
    globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const body = new ReadableStream({
        start(c) {
          init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')))
        },
      })
      return new Response(body)
    }) as never
    setSessionToken(session)
    const p = api.variantFromPhoto('AAAA').catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS + 10)
    expect(((await p) as ScriptError).code).toBe('TIMEOUT')
  })
})
