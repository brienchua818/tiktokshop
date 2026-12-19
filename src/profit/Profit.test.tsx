// @vitest-environment happy-dom
/** The Profit tab: renders the sheet's prices, and the free-delivery switch really removes delivery (1 Dec 2026). */
import { describe, it, expect, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import Profit from './Profit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function mount() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(<Profit />))
  return el
}
/** The sheet's QUICK PRICE adds the 5% agent; the tab adds it only with the switch on (Brien, 13 Dec). */
const withAgent = (fields: Record<string, unknown> = {}) =>
  localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { ...fields, sourcingAgent: true } }))
const button = (el: HTMLElement, text: RegExp) => [...el.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''))!

describe('Profit tab', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('opens with the agent fee off: US$5 costs S$10.55, not the sheet’s S$10.87 (Brien, 13 Dec)', async () => {
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('Supplier cost · US$1 = S$1.3')
    expect(el.textContent).toContain('S$10.55')
    expect(el.textContent).not.toContain('S$10.87')
    expect(button(el, /Host · 35% net/).textContent).toContain('S$28.88')
    expect(button(el, /Affiliate · 35% net/).textContent).toContain('S$51.88')
  })

  it('with the agent fee on, opens on the sheet’s numbers for US$5, 0.02 CBM, 5 kg, J&T', async () => {
    withAgent()
    const el = await mount()
    const text = el.textContent ?? ''
    expect(text).toContain('S$10.87') // cost to cover, as QUICK PRICE shows
    expect(button(el, /Host · 35% net/).textContent).toContain('S$28.88')
    expect(button(el, /Affiliate · 35% net/).textContent).toContain('S$52.88')
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('28.88')
  })

  it('takes delivery out of the cost when delivery is free', async () => {
    withAgent()
    const el = await mount()
    const toggle = button(el, /Free delivery/)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => toggle.click())
    expect(button(el, /Free delivery/).getAttribute('aria-pressed')).toBe('true')
    // S$10.87 less the S$2.87 J&T fee.
    expect(el.textContent).toContain('S$8.00')
    expect(el.textContent).toContain('Delivery we pay (free delivery)')
  })

  it('converts a CNY supplier cost at S$1 = CN¥5.2 (Brien, 9 Dec), opening on a remembered CNY', async () => {
    withAgent({ cost: '52', currency: 'CNY' })
    const el = await mount()
    const group = el.querySelector('[role="group"][aria-label="Currency"]')!
    expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['USD', 'SGD', 'CNY'])
    expect(button(el, /^CNY$/).getAttribute('aria-pressed')).toBe('true')
    // CN¥52 = S$10.00, plus the 5% agent.
    expect(el.textContent).toContain('Cost + 5% agent · S$1 = CN¥5.2')
    expect(el.textContent).toContain('S$10.50')
    await act(async () => button(el, /^SGD$/).click())
    // S$52 + 5% agent: the same figure, now in dollars, so it moves.
    expect(el.textContent).toContain('S$54.60')
  })

  it('switches the 5% agent fee on and off again (Brien, 13 Dec)', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'SGD' } }))
    const el = await mount()
    const toggle = () => button(el, /5% agent fee/)
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('S$52.00')
    expect(el.textContent).not.toContain('S$54.60')
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).toContain('Cost + 5% agent')
    // S$52 + 5%.
    expect(el.textContent).toContain('S$54.60')
    expect(JSON.parse(localStorage.getItem('tikshop.profit')!).fields.sourcingAgent).toBe(true)
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).not.toContain('S$54.60')
  })

  it('ignores the 12 Dec agentFee key, saved true while on was the default, and stops saving it', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'SGD', agentFee: true } }))
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).not.toContain('S$54.60')
    expect(JSON.parse(localStorage.getItem('tikshop.profit')!).fields).not.toHaveProperty('agentFee')
  })

  it('opens with the agent fee on when that was the last choice on this phone', async () => {
    withAgent({ cost: '52', currency: 'SGD' })
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).toContain('S$54.60')
  })

  it('a stored currency this version does not offer opens on the default, not on S$', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '5', currency: 'EUR' } }))
    const el = await mount()
    expect(button(el, /^USD$/).getAttribute('aria-pressed')).toBe('true')
  })

  it('moves the price when a jump button is pressed', async () => {
    withAgent()
    const el = await mount()
    await act(async () => button(el, /Affiliate · break-even/).click())
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('19.88')
  })

  it('lays the four price buttons out as host row then affiliate row, break-even left', async () => {
    const el = await mount()
    const grid = [...el.querySelectorAll('button')].filter((b) => / · (break-even|35% net)/.test(b.textContent ?? ''))
    expect(grid.map((b) => b.querySelector('span')?.textContent)).toEqual([
      'Host · break-even',
      'Host · 35% net',
      'Affiliate · break-even',
      'Affiliate · 35% net',
    ])
    expect(grid[0]?.parentElement?.className).toContain('grid-cols-2')
  })

  it('clears a field with its × button and keeps the keyboard there', async () => {
    const el = await mount()
    const cost = el.querySelector('input[aria-label="Supplier cost per unit"]') as HTMLInputElement
    expect(cost.value).toBe('5')
    await act(async () => (el.querySelector('button[aria-label="Clear supplier cost per unit"]') as HTMLButtonElement).click())
    const after = el.querySelector('input[aria-label="Supplier cost per unit"]') as HTMLInputElement
    expect(after.value).toBe('')
    expect(document.activeElement).toBe(after)
    expect(el.querySelector('button[aria-label="Clear supplier cost per unit"]')).toBeNull()
    expect(el.textContent).toContain('Type a supplier cost')
  })

  it('shows each seller’s net margin as a ring with the figure inside', async () => {
    withAgent()
    const el = await mount()
    const rings = [...el.querySelectorAll('[role="img"][aria-label^="Net margin"]')]
    expect(rings).toHaveLength(2)
    // US$5 default at the S$28.88 target: we host makes 35.0%, an affiliate 18.0% (sheet QUICK PRICE).
    expect(rings[0]!.getAttribute('aria-label')).toBe('Net margin 35.0%, target 35.0%')
    expect(rings[0]!.textContent).toContain('35.0%')
    expect(rings[1]!.textContent).toContain('18.0%')
  })
})

describe('Profit tab: where the rates came from (19 Dec 2026)', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('says the rates are the sheet’s, with the time, and flags built-in ones; a new fx reprices the tab', async () => {
    const { resetRatesForTest, refreshRates } = await import('./rates')
    const { vi } = await import('vitest')
    resetRatesForTest()
    const el = await mount()
    const line = () => el.querySelector('[aria-label="Rates source"]')!
    expect(line().getAttribute('data-rates-source')).toBe('builtin')
    expect(line().textContent).toContain('Built-in rates')
    const before = el.textContent
    vi.stubEnv('VITE_APPS_SCRIPT_URL', 'https://script.google.com/macros/s/AAA/exec')
    const { DEFAULT_RATES } = await import('./calc')
    expect(el.textContent).toContain('Target: 35% net')
    const reply = { rates: { ...DEFAULT_RATES, fx: 1.4, agent: 0.06, target: 0.4, targetLow: 0.3 }, asOf: '2026-12-19T09:30:00.000Z', source: 'sheet', warnings: [] }
    const impl = (async () => new Response(JSON.stringify(reply))) as unknown as typeof fetch
    await act(async () => {
      await refreshRates(impl)
    })
    expect(line().getAttribute('data-rates-source')).toBe('sheet')
    expect(line().textContent).toBe('Rates from the Profit Calculator sheet · updated 19 Dec, 17:30')
    expect(el.textContent).toContain('US$1 = S$1.4')
    // The labels beside the figures follow the sheet too (no fixed 5% or 35%).
    expect(el.textContent).toContain('Target: 40% net (30% under S$100)')
    expect(el.textContent).not.toContain('Target: 35% net')
    expect(el.textContent).not.toContain('5% agent')
    expect(el.textContent).toContain('6% agent fee')
    expect(el.textContent).not.toBe(before)
    resetRatesForTest()
    vi.unstubAllEnvs()
  })
})
