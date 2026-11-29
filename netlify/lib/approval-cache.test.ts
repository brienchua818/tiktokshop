import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * 29 Nov audit: a single transient backend error (Google tokeninfo
 * unreachable, a Sheet read timing out) was cached as "not approved" for five
 * minutes, and the app session sent alongside was never tried. Only definite
 * answers are remembered now, and the session gets its turn.
 */
vi.mock('./google-auth', () => ({
  verifyIdToken: vi.fn(async (token: string) => ({ email: `${token}@x.com`, name: token })),
}))

import { withIdToken, json } from './http'

const realFetch = globalThis.fetch
beforeEach(() => {
  process.env.APPS_SCRIPT_URL = 'https://script.test/exec'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

function post(body: Record<string, unknown>) {
  return new Request('https://x.test/api/ai-variant', { method: 'POST', body: JSON.stringify(body) })
}

const reply = (o: unknown) => new Response(JSON.stringify(o))

describe('the allowlist cache keeps only definite answers', () => {
  it('a transient backend error is not remembered: the next call asks again and gets through', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(reply({ error: 'Google unreachable', code: 'GOOGLE_UNREACHABLE', _status: 401 }))
      .mockResolvedValueOnce(reply({ email: 'flaky@x.com', approved: true }))
    globalThis.fetch = fetcher as never
    const handler = withIdToken(async () => json({ ok: true }))
    expect((await handler(post({ id_token: 'flaky' }))).status).toBe(403)
    expect((await handler(post({ id_token: 'flaky' }))).status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('a 500 from the backend is not remembered either', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(reply({ error: 'Sheet timed out', _status: 500 }))
      .mockResolvedValueOnce(reply({ email: 'sheet@x.com', approved: true }))
    globalThis.fetch = fetcher as never
    const handler = withIdToken(async () => json({ ok: true }))
    await handler(post({ id_token: 'sheet' }))
    expect((await handler(post({ id_token: 'sheet' }))).status).toBe(200)
  })

  it('a definite "not approved" is still remembered', async () => {
    const fetcher = vi.fn(async () => reply({ email: 'pending@x.com', approved: false }))
    globalThis.fetch = fetcher as never
    const handler = withIdToken(async () => json({ ok: true }))
    expect((await handler(post({ id_token: 'pending' }))).status).toBe(403)
    expect((await handler(post({ id_token: 'pending' }))).status).toBe(403)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('a definite approval is remembered', async () => {
    const fetcher = vi.fn(async () => reply({ email: 'ok@x.com', approved: true }))
    globalThis.fetch = fetcher as never
    const handler = withIdToken(async () => json({ ok: true }))
    await handler(post({ id_token: 'ok' }))
    await handler(post({ id_token: 'ok' }))
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('the app session gets its turn when the Google check fails', () => {
  it('falls back to an approved session after a transient allowlist error', async () => {
    const fetcher = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body))
      return sent.session_token
        ? reply({ email: 'Brien@x.com', name: 'Brien', approved: true })
        : reply({ error: 'Google unreachable', code: 'GOOGLE_UNREACHABLE', _status: 401 })
    })
    globalThis.fetch = fetcher as never
    const handler = withIdToken(async (_r, ctx) => json({ who: ctx.user.email }))
    const r = await handler(post({ id_token: 'blip', session_token: 'S-fallback-1' }))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ who: 'brien@x.com' })
  })

  it('still refuses when the session is not approved either', async () => {
    globalThis.fetch = vi.fn(async () => reply({ email: 'nope@x.com', approved: false })) as never
    const handler = withIdToken(async () => json({ ok: true }))
    expect((await handler(post({ id_token: 'nope', session_token: 'S-nope' }))).status).toBe(403)
  })
})
