// @vitest-environment happy-dom
/**
 * Waiting for approval (29 Nov audit).
 *
 * A first-time account that signs in is told to ask Brien for approval. The
 * screen then never asked again, so an approval from his phone changed
 * nothing on hers until somebody told her to tap the button again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ me: vi.fn(), token: null as null | ((t: string) => void) }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, me: ctl.me } }
})
vi.mock('../lib/script-api', async (orig) => {
  const real = await orig<typeof import('../lib/script-api')>()
  return { ...real, setIdToken: vi.fn() }
})
vi.mock('./google', () => ({
  isConfigured: () => true,
  onToken: (cb: (t: string) => void) => {
    ctl.token = cb
    return () => {}
  },
  renderSignInButton: async () => {},
  SignInUnavailable: class extends Error {},
}))

import SignIn, { APPROVAL_RECHECK_MS } from './SignIn'
import { ApiError } from '../lib/api'

const me = (approved: boolean) => ({
  email: 'ela@x.com', name: 'Ela', picture: null, role: approved ? 'lister' : 'pending', approved, admin: false,
  links: { sheet: 'x' }, session_token: 's',
})

let root: Root | null = null
let el: HTMLElement
let visibility: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
async function signInPending(onSignedIn: (m: unknown) => void) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<SignIn onSignedIn={onSignedIn} />))
  ctl.me.mockResolvedValueOnce(me(false))
  await act(async () => ctl.token!('google-token'))
  await advance(0)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  document.body.innerHTML = ''
  visibility = 'visible'
  ctl.me.mockReset()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.useRealTimers()
})

describe('waiting for approval', () => {
  it('asks again by itself and lets the person in once approved', async () => {
    const onSignedIn = vi.fn()
    await signInPending(onSignedIn)
    expect(el.textContent).toContain('waiting for')
    expect(el.textContent).toContain('lets you in once he has')
    expect(el.textContent).not.toContain('Nothing else is needed')
    ctl.me.mockResolvedValue(me(false))
    await advance(APPROVAL_RECHECK_MS)
    expect(ctl.me).toHaveBeenCalledTimes(2)
    expect(onSignedIn).not.toHaveBeenCalled()
    ctl.me.mockResolvedValue(me(true))
    await advance(APPROVAL_RECHECK_MS)
    expect(onSignedIn).toHaveBeenCalledTimes(1)
    expect(onSignedIn.mock.calls[0]![0]).toMatchObject({ approved: true })
    // And then stops asking.
    await advance(5 * APPROVAL_RECHECK_MS)
    expect(ctl.me).toHaveBeenCalledTimes(3)
  })

  it('does not ask while the page is hidden, and keeps going after a dropped connection', async () => {
    const onSignedIn = vi.fn()
    await signInPending(onSignedIn)
    visibility = 'hidden'
    await advance(3 * APPROVAL_RECHECK_MS)
    expect(ctl.me).toHaveBeenCalledTimes(1)
    visibility = 'visible'
    ctl.me.mockRejectedValueOnce(new ApiError(0, 'No connection: Load failed'))
    await advance(APPROVAL_RECHECK_MS)
    expect(ctl.me).toHaveBeenCalledTimes(2)
    ctl.me.mockResolvedValue(me(true))
    await advance(APPROVAL_RECHECK_MS)
    expect(onSignedIn).toHaveBeenCalledTimes(1)
  })

  it('a lapsed credential stops the checks and says to tap the button again', async () => {
    const onSignedIn = vi.fn()
    await signInPending(onSignedIn)
    ctl.me.mockRejectedValue(new ApiError(401, 'Session expired', 'SESSION_EXPIRED'))
    await advance(APPROVAL_RECHECK_MS)
    expect(el.textContent).toContain('tap the Google button below again')
    await advance(3 * APPROVAL_RECHECK_MS)
    expect(ctl.me).toHaveBeenCalledTimes(2)
    expect(onSignedIn).not.toHaveBeenCalled()
  })
})
