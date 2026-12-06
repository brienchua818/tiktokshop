// @vitest-environment happy-dom
/**
 * The Ads tab (GMV Max prototype) is for admins, in Studio, only. Classic is
 * Sheerah's and must not change: no tab, no route, five tabs as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const tok = (email: string) => b64({ e: email, n: email, x: Date.now() + 10 * 3600_000 }) + '.sig'
const SHOPS = [{ shop_id: 'HZ', brand: 'HOUZE', authorised: true }]
let admin = true

vi.mock('./lib/script-api', async (orig) => {
  const real = await orig<typeof import('./lib/script-api')>()
  return {
    ...real,
    call: vi.fn((action: string) => {
      if (action === 'whoami') {
        return Promise.resolve({
          email: 'a@x.com', name: 'A', picture: null, role: admin ? 'admin' : 'lister', approved: true, admin,
          session_token: tok('a@x.com'), shops: SHOPS,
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
vi.mock('./more/Users', () => ({ default: () => <div>USERS</div> }))
vi.mock('./more/About', () => ({ default: () => <div>ABOUT</div> }))
vi.mock('./ads/Ads', () => ({ default: () => <div>ADS SCREEN</div> }))

import App from './App'
import { setSessionToken } from './lib/script-api'
import { setSkin, type Skin } from './lib/skin'

let root: Root | null = null
async function boot(skin: Skin, isAdmin: boolean, path = '/live-listing') {
  admin = isAdmin
  setSkin(skin)
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>))
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return el
}

const tabBar = (el: HTMLElement) => [...el.querySelectorAll('nav[aria-label="Sections"] a')].map((a) => a.textContent?.trim())
const topStrip = (el: HTMLElement) => [...el.querySelectorAll('header nav a')].map((a) => a.textContent?.trim())

beforeEach(() => {
  localStorage.clear()
  setSessionToken(tok('a@x.com'))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  setSkin('classic')
})

describe('the Ads tab', () => {
  it('is a sixth tab, phone bar and iPad strip, for an admin in Studio', async () => {
    const el = await boot('studio', true)
    expect(tabBar(el)).toEqual(['Listing', 'Orders', 'Profit', 'Prices', 'Ads', 'More'])
    expect(topStrip(el)).toEqual(['Listing', 'Orders', 'Profit', 'Prices', 'Ads', 'More'])
  })

  it('opens its screen at /ads for an admin in Studio', async () => {
    const el = await boot('studio', true, '/ads')
    expect(el.textContent).toContain('ADS SCREEN')
  })

  it('is absent in Classic, even for an admin: the five tabs as before', async () => {
    const el = await boot('classic', true)
    expect(tabBar(el)).toEqual(['Listing', 'Orders', 'Profit', 'Prices', 'More'])
    expect(topStrip(el)).toEqual(['Listing', 'Orders', 'Profit', 'Prices', 'More'])
    expect(el.querySelector('a[href="/ads"]')).toBeNull()
  })

  it('has no route in Classic: /ads goes to the listing', async () => {
    const el = await boot('classic', true, '/ads')
    expect(el.textContent).not.toContain('ADS SCREEN')
    expect(el.textContent).toContain('LIVE')
  })

  it('is absent for a non-admin in Studio, and /ads goes to the listing', async () => {
    const el = await boot('studio', false, '/ads')
    expect(tabBar(el)).not.toContain('Ads')
    expect(topStrip(el)).not.toContain('Ads')
    expect(el.textContent).not.toContain('ADS SCREEN')
    expect(el.textContent).toContain('LIVE')
  })
})
