// @vitest-environment happy-dom
/**
 * Top up never pays in the app and never opens anything the TikTok app can
 * claim: only ads.tiktok.com or business.tiktok.com, in a new browser tab,
 * cut off with noopener. Paid inside the TikTok iOS app, Apple adds ~30%.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { APPLE_WARNING, isSafeTopUpUrl, openTopUp, TOP_UP_HOSTS, TOP_UP_PAGES } from './topup'
import { TopUpSheet } from './sheets'
import type { ShopView } from './dashboard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const UNSAFE = [
  'https://www.tiktok.com/',
  'https://tiktok.com/',
  'https://www.tiktok.com/business/payment',
  'https://seller.tiktok.com/ulink/redirect?target=topup',
  'https://seller-sg.tiktok.com/',
  'https://vm.tiktok.com/abc',
  'https://ads.tiktok.com.evil.example/i18n/account/payment',
  'http://ads.tiktok.com/i18n/account/payment',
  'https://user:pw@ads.tiktok.com/',
  'snssdk1233://wallet',
  'tiktok://recharge',
  'intent://ads.tiktok.com#Intent;scheme=https;package=com.zhiliaoapp.musically;end',
  'not a url',
]

describe('which pages a top-up may open', () => {
  it('allows only the two web payment hosts', () => {
    expect([...TOP_UP_HOSTS].sort()).toEqual(['ads.tiktok.com', 'business.tiktok.com'])
    expect(isSafeTopUpUrl('https://ads.tiktok.com/i18n/account/payment')).toBe(true)
    expect(isSafeTopUpUrl('https://business.tiktok.com/')).toBe(true)
  })

  it.each(UNSAFE)('refuses %s', (url) => {
    expect(isSafeTopUpUrl(url)).toBe(false)
  })

  it('every configured page is one of them', () => {
    expect(TOP_UP_PAGES.account.url).toBe('https://ads.tiktok.com/i18n/account/payment')
    expect(TOP_UP_PAGES.business.url).toBe('https://business.tiktok.com/')
    for (const p of Object.values(TOP_UP_PAGES)) expect(isSafeTopUpUrl(p.url)).toBe(true)
  })

  it('opens in a new tab with noopener, and nothing for an unknown page', () => {
    const open = vi.fn()
    expect(openTopUp('account', open)).toBe(true)
    expect(open).toHaveBeenCalledWith('https://ads.tiktok.com/i18n/account/payment', '_blank', expect.stringContaining('noopener'))
    expect(openTopUp('nope' as never, open)).toBe(false)
    expect(open).toHaveBeenCalledTimes(1)
  })
})

const shop: ShopView = {
  shop: 'TM', brand: 'Table Matters', advertiser_id: 'mock-adv-tm', balance: 148.2, dailySpend: 50, daysLeft: 2,
  range: { spend: 0, revenue: 0, orders: 0, roas: null }, shopGmv: 0, margin: 0.35, profitRoi: null, contribution: null, campaigns: [], series: [],
}

describe('the Top up sheet', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('opens each page with window.open, _blank and noopener, and says why not the app', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => createRoot(el).render(<TopUpSheet shop={shop} onClose={() => {}} />))
    expect(el.textContent).toContain(APPLE_WARNING)
    expect(el.textContent).toContain('Lasts about 2 days')
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('button[data-topup-url]')]
    expect(buttons).toHaveLength(2)
    for (const b of buttons) await act(async () => b.click())
    expect(open).toHaveBeenCalledTimes(2)
    for (const [url, target, features] of open.mock.calls) {
      expect(isSafeTopUpUrl(String(url))).toBe(true)
      expect(new URL(String(url)).hostname).not.toMatch(/^(www\.)?tiktok\.com$|^seller/)
      expect(target).toBe('_blank')
      expect(String(features)).toContain('noopener')
    }
    // No link the phone could hand to the TikTok app.
    expect(el.querySelector('a[href*="tiktok"]')).toBeNull()
  })
})
