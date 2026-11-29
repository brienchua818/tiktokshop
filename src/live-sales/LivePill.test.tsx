// @vitest-environment happy-dom
/**
 * The live sales pill in the top bar: what it shows, when it hides, and the
 * detail behind it, through the real component with the network stubbed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { LiveRoom, LiveSales } from '../lib/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ liveSales: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, liveSales: ctl.liveSales } }
})

import LivePill from './LivePill'
import { rememberLiveListing, resetLiveListingCache } from './liveListing'

const room = (id: string, over: Partial<LiveRoom> = {}): LiveRoom => ({
  room_id: id, sales: 100, units: 5, orders: 4, cancelled: 0,
  first_at: '2026-12-03 19:00', last_at: '2026-12-03 21:00',
  listings: [], listers: [], ...over,
})
const answer = (rooms: LiveRoom[], over: Partial<LiveSales> = {}): LiveSales => ({
  rooms, room_ids_seen: true, checked_at: '2026-12-03T13:30:00Z', ...over,
})

let root: Root | null = null
async function render(shopId = 'HZ') {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<LivePill shopId={shopId} />)
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return el
}
const pill = () => document.querySelector('button[aria-label$="Show details"]') as HTMLButtonElement | null

describe('LivePill', () => {
  beforeEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    localStorage.clear()
    resetLiveListingCache()
    ctl.liveSales.mockReset()
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  })

  it('shows my room and asks for the listing this phone last opened', async () => {
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockResolvedValue(
      answer([
        room('ASH', { sales: 5000, units: 200, listings: [{ listing_id: 'THEIRS', units: 200 }], listers: ['Ashleah'] }),
        room('OURS', { sales: 1388.72, units: 47, listings: [{ listing_id: 'MINE', units: 47 }] }),
      ]),
    )
    await render()
    expect(ctl.liveSales).toHaveBeenCalledWith('HZ', 'MINE')
    const p = pill()!
    expect(p).not.toBeNull()
    expect(p.textContent).toContain('LIVE')
    expect(p.textContent).toContain('$1,388.72 · 47 sold')
    // The compact form for small phones is there too, shown by width.
    expect(p.textContent).toContain('$1.4k · 47')
    expect(p.getAttribute('aria-label')).toContain('$1,388.72')
    // Never Ashleah's figure.
    expect(p.textContent).not.toContain('5,000')
  })

  it('a continuation listing shows the stream room of the full listing it continues (29 Nov audit)', async () => {
    // What push.ts remembers when the continuation's first piece creates it.
    localStorage.setItem('tikshop.continuation.FULL', 'CONT')
    rememberLiveListing('HZ', 'CONT')
    ctl.liveSales.mockResolvedValue(
      answer([room('OURS', { sales: 1388.72, units: 47, listings: [{ listing_id: 'FULL', units: 47 }] })]),
    )
    await render()
    const p = pill()!
    expect(p.textContent).toContain('$1,388.72 · 47 sold')
    expect(p.textContent).not.toContain('1 LIVE')
  })

  it('the listing is remembered per shop across a reload', async () => {
    rememberLiveListing('HZ', 'MINE')
    expect(localStorage.getItem('tikshop.liveListing.HZ')).toBe('MINE')
    resetLiveListingCache()
    ctl.liveSales.mockResolvedValue(answer([]))
    await render()
    expect(ctl.liveSales).toHaveBeenCalledWith('HZ', 'MINE')
  })

  it('no room ids yet: the listing figure, labelled "this listing" not LIVE', async () => {
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockResolvedValue(
      answer([], {
        room_ids_seen: false,
        listing: { listing_id: 'MINE', sales: 250, units: 9, orders: 8, cancelled: 1, first_at: '2026-12-03 19:00' },
      }),
    )
    await render()
    expect(pill()!.textContent).toContain('this listing')
    expect(pill()!.textContent).not.toContain('LIVE')
    expect(pill()!.textContent).toContain('$250.00 · 9 sold')
  })

  it('hidden when nothing has sold', async () => {
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockResolvedValue(answer([]))
    await render()
    expect(pill()).toBeNull()
  })

  it('hidden, silently, on a backend that does not know the action', async () => {
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockRejectedValue(new Error('Unknown action: liveSales'))
    const el = await render()
    expect(pill()).toBeNull()
    expect(el.textContent).toBe('')
  })

  it('hidden, and the app keeps working, when the answer has no rooms list', async () => {
    // A backend without liveSales can answer {_status: 200}; reading .rooms
    // off it crashed every screen (speed check, 29 Nov).
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockResolvedValue({ _status: 200 } as never)
    const el = await render()
    expect(pill()).toBeNull()
    expect(el.textContent).toBe('')
  })

  it('hidden offline, and asks nothing', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockResolvedValue(answer([room('OURS', { listings: [{ listing_id: 'MINE', units: 5 }] })]))
    await render()
    expect(ctl.liveSales).not.toHaveBeenCalled()
    expect(pill()).toBeNull()
  })

  it('the detail keeps the other rooms apart, with who listed them', async () => {
    rememberLiveListing('HZ', 'MINE')
    ctl.liveSales.mockResolvedValue(
      answer([
        room('OURS', { sales: 1388.72, units: 47, orders: 40, cancelled: 2, listings: [{ listing_id: 'MINE', units: 47 }], listers: ['Brien'] }),
        room('ASH', { sales: 812.5, units: 20, listings: [{ listing_id: 'THEIRS', units: 20 }], listers: ['Ela'] }),
        room('', { sales: 45, units: 2, listings: [{ listing_id: 'MINE', units: 2 }] }),
      ]),
    )
    await render()
    await act(async () => pill()!.click())
    const sheet = document.querySelector('[role="dialog"]') as HTMLElement
    expect(sheet).not.toBeNull()
    const text = sheet.textContent ?? ''
    expect(text).toContain('Your stream')
    expect(text).toContain('$1,388.72')
    expect(text).toContain('Items sold47')
    expect(text).toContain('Orders40')
    expect(text).toContain('Cancelled2')
    expect(text).toContain('Started')
    expect(text).toContain('Last sale')
    expect(text).toContain('Other LIVE rooms in the last 12 h')
    expect(text).toContain('$812.50')
    expect(text).toContain('listed by Ela')
    expect(text).toContain('Not in a LIVE: $45.00 · 2 sold')
    expect(text).toContain('TikTok’s GMV counts every order placed')
    expect(text).toContain('Updated 1-2 min behind TikTok')
  })

  it('rooms selling but none on my listing: a rooms pill whose detail lists them', async () => {
    ctl.liveSales.mockResolvedValue(answer([room('ASH', { listings: [{ listing_id: 'THEIRS', units: 5 }], listers: ['Ela'] })]))
    await render()
    expect(pill()!.textContent).toContain('1 LIVE')
    await act(async () => pill()!.click())
    const text = document.querySelector('[role="dialog"]')!.textContent ?? ''
    expect(text).toContain('Open your listing in the Listing tab')
    expect(text).toContain('listed by Ela')
  })

  it('opening a listing elsewhere re-asks for that listing', async () => {
    ctl.liveSales.mockResolvedValue(answer([]))
    await render()
    expect(ctl.liveSales).toHaveBeenLastCalledWith('HZ', undefined)
    await act(async () => rememberLiveListing('HZ', 'NEW'))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(ctl.liveSales).toHaveBeenLastCalledWith('HZ', 'NEW')
  })
})
