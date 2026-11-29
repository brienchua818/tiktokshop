import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * AI name and Voice an hour into a stream (Brien, 29 Nov: "AI name not
 * working"). The Google ID token had expired and Safari would not renew it,
 * so the app now also sends its own backend session, and these functions ask
 * the backend who that is.
 */
vi.mock('./google-auth', () => ({ verifyIdToken: vi.fn(async () => null) }))

import { withIdToken, whoIsSession, json } from './http'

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

describe('the app session stands in for a stale Google token', () => {
  it('lets an approved session through, asking the backend once', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ email: 'Brien@x.com', name: 'Brien', approved: true })))
    globalThis.fetch = fetcher as never
    const handler = withIdToken(async (_r, ctx) => json({ who: ctx.user.email }))
    const r1 = await handler(post({ id_token: 'expired', session_token: 'S-ok-1' }))
    expect(r1.status).toBe(200)
    expect(await r1.json()).toEqual({ who: 'brien@x.com' })
    const r2 = await handler(post({ session_token: 'S-ok-1' }))
    expect(r2.status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const sent = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(sent).toEqual({ session_token: 'S-ok-1' })
  })

  it('refuses a session the backend does not recognise', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'not recognised', _status: 401 }))) as never
    const handler = withIdToken(async () => json({ ok: true }))
    const r = await handler(post({ session_token: 'forged' }))
    expect(r.status).toBe(401)
  })

  it('refuses an account that is not approved', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ email: 'x@y.com', approved: false }))) as never
    const handler = withIdToken(async () => json({ ok: true }))
    const r = await handler(post({ session_token: 'S-pending' }))
    expect(r.status).toBe(403)
  })

  it('with neither credential, refuses', async () => {
    const handler = withIdToken(async () => json({ ok: true }))
    expect((await handler(post({}))).status).toBe(401)
  })

  it('a refusal is not remembered: the next call asks again', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ _status: 503 })))
    expect(await whoIsSession('S-flaky', fetcher as never, 1)).toBeNull()
    expect(await whoIsSession('S-flaky', fetcher as never, 2)).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
