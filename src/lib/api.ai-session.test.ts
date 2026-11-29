import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * Brien, 29 Nov: "AI name not working" an hour into a stream. The Google ID
 * token had expired and Safari declined the silent renewal; the app's own
 * backend session now goes with every AI call so the function can use it.
 */
vi.mock('../auth/google', () => ({
  onToken: () => () => {},
  promptSilently: async () => { throw new Error('declined') },
}))

import { api } from './api'
import { setIdToken, setSessionToken } from './script-api'

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
const session = `${b64({ e: 'brien@x.com', n: 'Brien', x: Date.now() + 10 * 3600_000 })}.sig`
const expiredGoogle = `h.${b64({ exp: Math.floor(Date.now() / 1000) - 600 })}.s`

const realFetch = globalThis.fetch
let sent: Record<string, unknown> | null = null
beforeEach(() => {
  sent = null
  globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ variant_name: 'Teal pot', material: null, problems: [] }))
  }) as never
})
afterEach(() => {
  globalThis.fetch = realFetch
  setIdToken(null)
  setSessionToken(null)
})

describe('AI calls with a stale Google sign-in', () => {
  it('still go through, carrying the app session', async () => {
    setIdToken(expiredGoogle)
    setSessionToken(session)
    const r = await api.variantFromPhoto('AAAA')
    expect(r.variant_name).toBe('Teal pot')
    expect(sent!.session_token).toBe(session)
  }, 10_000)

  it('with no Google token at all, send the session alone', async () => {
    setSessionToken(session)
    await api.variantFromPhoto('AAAA')
    expect(sent!.session_token).toBe(session)
    expect(sent!.id_token).toBeUndefined()
  }, 10_000)
})
