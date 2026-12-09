// @vitest-environment happy-dom
/**
 * The Live window's pickers: the iOS-style wheel (scroll snap picks the row
 * in the band, keys and taps, read out as spin buttons), the calendar (today
 * ringed, the future out of reach), and the Live sheet on the Ads screen.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Wheel, TimeWheel, ROW, SETTLE_MS } from './Wheel'
import Calendar from './Calendar'
import LiveSheet from './LiveSheet'
import Ads from './Ads'
import { MockAds } from './mock'
import { clearChangeLog } from './dashboard'
import { fromSgParts, LIVE_KEY, type LiveWindow } from './window'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let el: HTMLDivElement
async function render(node: React.ReactNode) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(node))
}
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const settle = async () => {
  for (let i = 0; i < 4; i++) await wait(0)
}
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const ITEMS = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))
function Harness({ start = 3, spy }: { start?: number; spy: (v: number) => void }) {
  const [v, setV] = useState(start)
  return (
    <Wheel
      items={ITEMS}
      value={v}
      label="From hour"
      onChange={(x) => {
        spy(x)
        setV(x)
      }}
    />
  )
}
const spin = (name: string) => document.querySelector<HTMLElement>(`[role="spinbutton"][aria-label="${name}"]`)!

describe('the wheel', () => {
  it('starts on its value, and reads out as a spin button', async () => {
    await render(<Harness spy={() => {}} />)
    const w = spin('From hour')
    expect(w.scrollTop).toBe(2 * ROW)
    expect(w.getAttribute('aria-valuenow')).toBe('3')
    expect(w.getAttribute('aria-valuetext')).toBe('3')
    expect(w.getAttribute('aria-valuemin')).toBe('1')
    expect(w.getAttribute('aria-valuemax')).toBe('12')
    expect(w.tabIndex).toBe(0)
    expect(w.className).toContain('snap-mandatory')
    expect(w.className).toContain('overscroll-contain')
  })

  it('takes the row that comes to rest in the band once the scroll settles', async () => {
    const spy = vi.fn()
    await render(<Harness spy={spy} />)
    const w = spin('From hour')
    await act(async () => {
      w.scrollTop = 7 * ROW + 10 // a flick that stopped a little past row 8
      w.dispatchEvent(new Event('scroll'))
    })
    expect(spy).not.toHaveBeenCalled() // still moving
    await wait(SETTLE_MS + 30)
    expect(spy).toHaveBeenLastCalledWith(8)
    expect(w.getAttribute('aria-valuenow')).toBe('8')
    expect(w.scrollTop).toBe(7 * ROW) // snapped onto the row
  })

  it('takes it at once where the browser says the scroll has ended', async () => {
    const spy = vi.fn()
    await render(<Harness spy={spy} />)
    const w = spin('From hour')
    await act(async () => {
      w.scrollTop = 0
      w.dispatchEvent(new Event('scroll'))
      w.dispatchEvent(new Event('scrollend'))
    })
    expect(spy).toHaveBeenLastCalledWith(1)
  })

  it('does not snap or take a row while a finger is still on the column', async () => {
    const spy = vi.fn()
    await render(<Harness spy={spy} />)
    const w = spin('From hour')
    await act(async () => {
      w.dispatchEvent(new Event('touchstart'))
      w.scrollTop = 5 * ROW + 15 // a slow drag that rests between rows
      w.dispatchEvent(new Event('scroll'))
      w.dispatchEvent(new Event('scrollend'))
    })
    await wait(SETTLE_MS * 3)
    expect(spy).not.toHaveBeenCalled()
    expect(w.scrollTop).toBe(5 * ROW + 15) // left under the finger
    await act(async () => { w.dispatchEvent(new Event('touchend')) })
    await wait(SETTLE_MS + 30)
    expect(spy).toHaveBeenLastCalledWith(6)
    expect(w.scrollTop).toBe(5 * ROW)
  })

  it('moves with the arrow keys, Page keys, Home and End', async () => {
    const spy = vi.fn()
    await render(<Harness spy={spy} />)
    const w = spin('From hour')
    const key = (k: string) => act(async () => { w.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
    await key('ArrowDown')
    expect(spy).toHaveBeenLastCalledWith(4)
    await key('ArrowUp')
    await key('ArrowUp')
    expect(spy).toHaveBeenLastCalledWith(2)
    await key('PageDown')
    expect(spy).toHaveBeenLastCalledWith(7)
    await key('End')
    expect(spy).toHaveBeenLastCalledWith(12)
    await key('ArrowDown') // the end of the column: nothing
    expect(spy).toHaveBeenCalledTimes(5)
    await key('Home')
    expect(spy).toHaveBeenLastCalledWith(1)
    expect(w.getAttribute('aria-valuetext')).toBe('1')
  })

  it('picks a row when it is tapped', async () => {
    const spy = vi.fn()
    await render(<Harness spy={spy} />)
    const rows = [...spin('From hour').querySelectorAll<HTMLElement>('.snap-center')]
    await act(async () => rows[9]!.click())
    expect(spy).toHaveBeenLastCalledWith(10)
  })

  it('the time wheel turns hour, minute and AM/PM into a 24-hour time', async () => {
    const spy = vi.fn()
    function T() {
      const [t, setT] = useState({ h: 20, m: 5 })
      return <TimeWheel hour={t.h} minute={t.m} label="From" onChange={(h, m) => { spy(h, m); setT({ h, m }) }} />
    }
    await render(<T />)
    expect(spin('From hour').getAttribute('aria-valuenow')).toBe('8')
    expect(spin('From minute').getAttribute('aria-valuetext')).toBe('05')
    expect(spin('From AM or PM').getAttribute('aria-valuetext')).toBe('PM')
    const key = (w: HTMLElement, k: string) => act(async () => { w.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
    await key(spin('From AM or PM'), 'ArrowUp')
    expect(spy).toHaveBeenLastCalledWith(8, 5)
    await key(spin('From hour'), 'End') // 12 am is midnight
    expect(spy).toHaveBeenLastCalledWith(0, 5)
    await key(spin('From minute'), 'Home')
    expect(spy).toHaveBeenLastCalledWith(0, 0)
  })
})

describe('the calendar', () => {
  const days = () => [...document.querySelectorAll<HTMLButtonElement>('button[data-date]')]
  const day = (d: string) => document.querySelector<HTMLButtonElement>(`button[data-date="${d}"]`)!

  it('rings today, fills the chosen day and keeps the future out of reach', async () => {
    const spy = vi.fn()
    await render(<Calendar value="2026-12-07" today="2026-12-09" onChange={spy} label="From date" />)
    expect(el.textContent).toContain('December 2026')
    expect(days()).toHaveLength(31)
    expect(day('2026-12-09').getAttribute('aria-current')).toBe('date')
    expect(day('2026-12-09').getAttribute('aria-label')).toBe('Wednesday 9 December 2026, today')
    expect(day('2026-12-07').getAttribute('aria-pressed')).toBe('true')
    expect(day('2026-12-10').disabled).toBe(true)
    expect(day('2026-12-31').disabled).toBe(true)
    expect(day('2026-12-01').disabled).toBe(false)
    await act(async () => day('2026-12-08').click())
    expect(spy).toHaveBeenLastCalledWith('2026-12-08')
    // No month after this one.
    const next = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Next month')!
    expect(next.disabled).toBe(true)
  })

  it('goes back a month with the arrow and with a swipe', async () => {
    await render(<Calendar value="2026-12-07" today="2026-12-09" onChange={() => {}} label="From date" />)
    const prev = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Previous month')!
    await act(async () => prev.click())
    expect(el.textContent).toContain('November 2026')
    expect(days()).toHaveLength(30)
    const grid = day('2026-11-15').closest('.grid')!
    await act(async () => {
      grid.dispatchEvent(new PointerEvent('pointerdown', { clientX: 50, clientY: 100, bubbles: true }))
      grid.dispatchEvent(new PointerEvent('pointerup', { clientX: 200, clientY: 105, bubbles: true }))
    })
    expect(el.textContent).toContain('October 2026')
  })

  it('moves the day with the arrow keys, never into the future', async () => {
    const spy = vi.fn()
    await render(<Calendar value="2026-12-08" today="2026-12-09" onChange={spy} label="From date" />)
    const key = (k: string) => act(async () => { day('2026-12-08').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
    await key('ArrowLeft')
    expect(spy).toHaveBeenLastCalledWith('2026-12-07')
    await key('ArrowUp')
    expect(spy).toHaveBeenLastCalledWith('2026-12-01')
    spy.mockClear()
    await key('ArrowDown') // the 15th is in the future
    expect(spy).not.toHaveBeenCalled()
  })

  it('lets the swipe pan sideways on a touch screen (inline, past the global manipulation rule)', async () => {
    await render(<Calendar value="2026-12-07" today="2026-12-09" onChange={() => {}} label="From date" />)
    const grid = day('2026-12-15').closest('.grid') as HTMLElement
    expect(grid.style.touchAction).toBe('pan-y')
  })

  it('keeps keyboard focus on the new day when an arrow key crosses into another month', async () => {
    function Controlled({ start }: { start: string }) {
      const [v, setV] = useState(start)
      return <Calendar value={v} today="2026-12-09" onChange={setV} label="From date" />
    }
    await render(<Controlled start="2026-11-30" />)
    day('2026-11-30').focus()
    await act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(el.textContent).toContain('December 2026')
    expect(document.activeElement).toBe(day('2026-12-01'))
    await act(async () => { day('2026-12-02').focus() })
    await act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })) })
    expect(el.textContent).toContain('November 2026')
    expect(document.activeElement).toBe(day('2026-11-25'))
  })

  it('keeps one day in the grid reachable by Tab after the month arrows', async () => {
    await render(<Calendar value="2026-12-07" today="2026-12-09" onChange={() => {}} label="From date" />)
    const tabbable = () => days().filter((b) => b.tabIndex === 0).map((b) => b.dataset.date)
    expect(tabbable()).toEqual(['2026-12-07'])
    const prev = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Previous month')!
    await act(async () => prev.click())
    expect(tabbable()).toEqual(['2026-11-01'])
  })
})

/** 10:15 pm, Wed 9 Dec 2026, Singapore. */
const NOW = Date.UTC(2026, 11, 9, 14, 15, 30)
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
const button = (name: string | RegExp) => {
  const b = buttons().find((x) => {
    const n = (x.getAttribute('aria-label') || x.textContent || '').trim()
    return typeof name === 'string' ? n === name : name.test(n)
  })
  if (!b) throw new Error(`no button ${name}: ${buttons().map((x) => x.getAttribute('aria-label') || x.textContent).join(' | ')}`)
  return b
}

describe('the Live session sheet', () => {
  it('opens on today and now, Apply waiting for a start; a quick pick makes it readable', async () => {
    const apply = vi.fn()
    await render(<LiveSheet initial={{ from: Math.floor(NOW / 60_000) * 60_000, to: 'now' }} clock={() => NOW} onApply={apply} onClose={() => {}} />)
    expect(button('From date, Wed 9 Dec')).toBeTruthy()
    expect(button('From time, 10:15 pm').getAttribute('aria-pressed')).toBe('true')
    expect(button('To follows the clock (Now)').getAttribute('aria-pressed')).toBe('true')
    expect(spin('From hour').getAttribute('aria-valuenow')).toBe('10')
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Scroll From back to when the live started.')
    expect(button('Apply').disabled).toBe(true)

    await act(async () => button('Last 2 h').click())
    expect(button('Last 2 h').getAttribute('aria-pressed')).toBe('true')
    expect(el.ownerDocument.body.textContent).toContain('Live · 8:15 pm – now, 2 h')
    expect(button('Apply').disabled).toBe(false)
    await act(async () => button('Apply').click())
    expect(apply).toHaveBeenCalledWith({ from: fromSgParts('2026-12-09', 20, 15), to: 'now' })
  })

  it('scrolling To back stops it following the clock; a To in the future is refused', async () => {
    await render(<LiveSheet initial={{ from: fromSgParts('2026-12-09', 20, 0), to: 'now' }} clock={() => NOW} onApply={() => {}} onClose={() => {}} />)
    await act(async () => button(/^To time/).click())
    const key = (k: string) => act(async () => { spin('To hour').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
    await key('ArrowUp') // 9:15 pm
    expect(button('Set To to now').getAttribute('aria-pressed')).toBe('false')
    expect(button('To time, 9:15 pm')).toBeTruthy()
    expect(button('Apply').disabled).toBe(false)
    await key('ArrowDown')
    await key('ArrowDown') // 11:15 pm: later than now
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/can’t be in the future/)
    expect(button('Apply').disabled).toBe(true)
    await act(async () => button('Set To to now').click())
    expect(button('Apply').disabled).toBe(false)
  })

  it('From after To says so', async () => {
    await render(<LiveSheet initial={{ from: fromSgParts('2026-12-09', 21, 0), to: fromSgParts('2026-12-09', 20, 0) }} clock={() => NOW} onApply={() => {}} onClose={() => {}} />)
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('From must be before To.')
    expect(button('Apply').disabled).toBe(true)
  })
})

describe('Live on the Ads screen', () => {
  beforeEach(() => {
    localStorage.clear()
    clearChangeLog()
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  })
  afterEach(() => vi.useRealTimers())

  it('Live opens the sheet; Apply shows the window’s figures and remembers it', async () => {
    localStorage.setItem('tikshop.ads', JSON.stringify({ shop: 'HZ', range: '7d' }))
    await render(<Ads user={{ name: 'Owner', admin: true }} source={new MockAds({ now: () => Date.now() })} />)
    await settle()
    await act(async () => button('Live').click())
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Live session')
    await act(async () => button('Since 6 pm').click())
    await act(async () => button('Apply').click())
    await settle()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(button(/Change the live window$/).textContent).toContain('Live · 6:00 pm – now, 4 h 15 m')
    expect(el.textContent).toContain('Spend vs GMV · by hour')
    expect(el.textContent).toContain('Spent live')
    expect(JSON.parse(localStorage.getItem(LIVE_KEY)!)).toEqual({ from: fromSgParts('2026-12-09', 18, 0), to: 'now' } satisfies LiveWindow)
    expect(JSON.parse(localStorage.getItem('tikshop.ads')!).range).toBe('live')
  })

  it('comes back on Live with the remembered window; a stale one falls back to Today', async () => {
    localStorage.setItem('tikshop.ads', JSON.stringify({ shop: 'HZ', range: 'live' }))
    localStorage.setItem(LIVE_KEY, JSON.stringify({ from: fromSgParts('2026-12-09', 20, 0), to: 'now' }))
    await render(<Ads user={{ name: 'Owner', admin: true }} source={new MockAds({ now: () => Date.now() })} />)
    await settle()
    expect(button(/Change the live window$/).textContent).toContain('Live · 8:00 pm – now, 2 h 15 m')
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''

    localStorage.setItem(LIVE_KEY, JSON.stringify({ from: fromSgParts('2026-12-07', 20, 0), to: 'now' }))
    await render(<Ads user={{ name: 'Owner', admin: true }} source={new MockAds({ now: () => Date.now() })} />)
    await settle()
    expect(button('Today').getAttribute('aria-pressed')).toBe('true')
    expect(buttons().some((b) => /Change the live window$/.test(b.getAttribute('aria-label') ?? ''))).toBe(false)
  })

  it('works with storage blocked', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('SecurityError') })
    try {
      await render(<Ads user={{ name: 'Owner', admin: true }} source={new MockAds({ now: () => Date.now() })} />)
      await settle()
      await act(async () => button('Live').click())
      await act(async () => button('Last 4 h').click())
      await act(async () => button('Apply').click())
      await settle()
      expect(button(/Change the live window$/).textContent).toContain('Live · 6:15 pm – now, 4 h')
    } finally {
      get.mockRestore()
      set.mockRestore()
    }
  })
})
