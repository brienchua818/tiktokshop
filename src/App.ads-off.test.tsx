// @vitest-environment happy-dom
/**
 * ADS_ON=false (src/ads/flag.ts) removes the Ads tab entirely, even for an
 * admin in Studio: no tab, no route.
 */
import { describe, it, expect, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const tok = (email: string) => b64({ e: email, n: email, x: Date.now() + 10 * 3600_000 }) + '.sig'
const SHOPS = [{ shop_id: 'HZ', brand: 'HOUZE', authorised: true }]

vi.mock('./ads/flag', () => ({ ADS_ON: false }))
vi.mock('./lib/script-api', async (orig) => {
  const real = await orig<typeof import('./lib/script-api')>()
  return {
    ...real,
    call: vi.fn((action: string) => {
      if (action === 'whoami') {
        return Promise.resolve({
          email: 'a@x.com', name: 'A', picture: null, role: 'admin', approved: true, admin: true, session_token: tok('a@x.com'), shops: SHOPS,
        })
      }
      if (action === 'shops') return Promise.resolve(SHOPS)
      return new Promise(() => {})
    }),
  }
})
vi.mock('./auth/google', () => ({ forgetAccount: () => Promise.resolve() }))
vi.mock('./lib/pwa', () => ({ useAppUpdate: () => ({ available: false, apply: () => {} }) }))
vi.mock('./offline/queue', () => ({ onDraftsWritten: () => () => {}, allDrafts: async () => [], pendingCount: () => 0, needsAttention: () => [], reviveOrphanedUploads: async () => 0 }))
vi.mock('./offline/runner', () => ({ onQueueChange: () => () => {}, startQueueRunner: () => () => {} }))
vi.mock('./auth/SignIn', () => ({ default: () => <div>SIGNIN</div> }))
vi.mock('./live-listing/LiveListing', () => ({ default: () => <div>LIVE</div> }))
vi.mock('./orders/Orders', () => ({ default: () => <div>ORDERS</div> }))
vi.mock('./live-sales/LivePill', () => ({ default: () => null }))
vi.mock('./more/More', () => ({ default: () => <div>MORE</div> }))
vi.mock('./ads/Ads', () => ({ default: () => <div>ADS SCREEN</div> }))

import App from './App'
import { setSessionToken } from './lib/script-api'
import { setSkin } from './lib/skin'

describe('the Ads flag', () => {
  it('off: no Ads tab and no /ads route, even for an admin in Studio', async () => {
    localStorage.clear()
    setSessionToken(tok('a@x.com'))
    setSkin('studio')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    await act(async () => root.render(<MemoryRouter initialEntries={['/ads']}><App /></MemoryRouter>))
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(el.querySelector('a[href="/ads"]')).toBeNull()
    expect([...el.querySelectorAll('nav[aria-label="Sections"] a')].map((a) => a.textContent?.trim())).toEqual(['Listing', 'Orders', 'Profit', 'Prices', 'More'])
    expect(el.textContent).not.toContain('ADS SCREEN')
    expect(el.textContent).toContain('LIVE')
    await act(async () => root.unmount())
    setSkin('classic')
  })
})
