// @vitest-environment happy-dom
/**
 * One screen failing to draw is not the app failing (29 Nov audit).
 *
 * There was no error boundary, so a render error anywhere unmounted the whole
 * app — a white screen — and with it the shell's effect that runs the queue's
 * sender. The live pill once crashed every screen exactly like this.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const tok = (email: string) => b64({ e: email, n: email, x: Date.now() + 10 * 3600_000 }) + '.sig'
const SHOPS = [{ shop_id: 'HZ', brand: 'HOUZE', authorised: true }]

const ctl = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), pillThrows: false, liveThrows: false,
  written: null as null | (() => void), reads: 0,
}))
vi.mock('./lib/script-api', async (orig) => {
  const real = await orig<typeof import('./lib/script-api')>()
  return {
    ...real,
    call: vi.fn((action: string) => {
      if (action === 'whoami') {
        return Promise.resolve({
          email: 'a@x.com', name: 'A', picture: null, role: 'lister', approved: true, admin: false,
          session_token: tok('a@x.com'), shops: SHOPS,
        })
      }
      return new Promise(() => {})
    }),
  }
})
vi.mock('./auth/google', () => ({ forgetAccount: () => Promise.resolve() }))
vi.mock('./lib/pwa', () => ({ useAppUpdate: () => ({ available: false, apply: () => {} }) }))
vi.mock('./offline/queue', () => ({
  onDraftsWritten: (fn: () => void) => { ctl.written = fn; return () => { ctl.written = null } },
  allDrafts: async () => { ctl.reads++; return [] },
  pendingCount: () => 0, needsAttention: () => [], reviveOrphanedUploads: async () => 0,
}))
vi.mock('./offline/runner', () => ({
  onQueueChange: () => () => {},
  startQueueRunner: () => { ctl.start(); return ctl.stop },
}))
vi.mock('./auth/SignIn', () => ({ default: () => <div>SIGNIN</div> }))
vi.mock('./live-listing/LiveListing', () => ({
  default: () => { if (ctl.liveThrows) throw new Error('listings is null'); return <div>LIVE</div> },
}))
vi.mock('./orders/Orders', () => ({ default: () => <div>ORDERS</div> }))
vi.mock('./live-sales/LivePill', () => ({
  default: () => { if (ctl.pillThrows) throw new Error('rooms is undefined'); return <div>PILL</div> },
}))
vi.mock('./more/More', () => ({ default: () => <div>MORE</div> }))
vi.mock('./more/Users', () => ({ default: () => <div>USERS</div> }))
vi.mock('./more/About', () => ({ default: () => <div>ABOUT</div> }))

import App from './App'
import { setSessionToken } from './lib/script-api'

let root: Root | null = null
async function boot() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => { root!.render(<MemoryRouter initialEntries={['/live-listing']}><App /></MemoryRouter>) })
  await act(async () => {
    await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise((r) => setTimeout(r, 0)))
  })
  return el
}

beforeEach(() => {
  localStorage.clear()
  ctl.start.mockClear()
  ctl.stop.mockClear()
  ctl.pillThrows = false
  ctl.liveThrows = false
  ctl.reads = 0
  setSessionToken(tok('a@x.com'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
})

describe('a render error (29 Nov audit)', () => {
  it('in the header pill: the pill goes, the screens and the sender stay', async () => {
    ctl.pillThrows = true
    const el = await boot()
    expect(el.textContent).toContain('LIVE')
    expect(el.textContent).not.toContain('PILL')
    expect(ctl.start).toHaveBeenCalledTimes(1)
    expect(ctl.stop).not.toHaveBeenCalled()
  })

  it('in a screen: a Reload card in its place, the header kept, and the sender not stopped', async () => {
    ctl.liveThrows = true
    const el = await boot()
    expect(el.textContent).toContain('This screen hit a problem.')
    expect(el.querySelector('header')).not.toBeNull()
    expect(ctl.start).toHaveBeenCalledTimes(1)
    expect(ctl.stop).not.toHaveBeenCalled()
  })
})

describe('the header count (29 Nov audit)', () => {
  it('reads the queue when this tab writes to it, not once a second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      await boot()
      const settled = ctl.reads
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(ctl.reads).toBe(settled)           // no read on a one-second clock
      // A push's several stamps: one read for all of them.
      await act(async () => { ctl.written!(); ctl.written!(); ctl.written!() })
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      expect(ctl.reads).toBe(settled + 1)
      // And the slow fallback, for another tab's writes.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(ctl.reads).toBeGreaterThan(settled + 1)
    } finally {
      vi.useRealTimers()
    }
  })
})
