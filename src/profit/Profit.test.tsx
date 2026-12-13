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
const button = (el: HTMLElement, text: RegExp) => [...el.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''))!

describe('Profit tab', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('opens on the sheet’s numbers for US$5, 0.02 CBM, 5 kg, J&T', async () => {
    const el = await mount()
    const text = el.textContent ?? ''
    expect(text).toContain('S$10.87') // cost to cover, as QUICK PRICE shows
    expect(button(el, /Host · 35% net/).textContent).toContain('S$28.88')
    expect(button(el, /Affiliate · 35% net/).textContent).toContain('S$52.88')
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('28.88')
  })

  it('takes delivery out of the cost when delivery is free', async () => {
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
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'CNY' } }))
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

  it('switches the 5% agent fee off and on again (Brien, 12 Dec)', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'SGD' } }))
    const el = await mount()
    const toggle = () => button(el, /5% agent fee/)
    // A phone saved before the switch existed opens with the fee on.
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).toContain('Cost + 5% agent')
    expect(el.textContent).toContain('S$54.60')
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('Cost, no agent fee')
    expect(el.textContent).not.toContain('S$54.60')
    // S$52 with nothing added.
    expect(el.textContent).toContain('S$52.00')
    expect(JSON.parse(localStorage.getItem('tikshop.profit')!).fields.agentFee).toBe(false)
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).toContain('S$54.60')
  })

  it('opens with the agent fee off when that was the last choice on this phone', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'SGD', agentFee: false } }))
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('S$52.00')
  })

  it('a stored currency this version does not offer opens on the default, not on S$', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '5', currency: 'EUR' } }))
    const el = await mount()
    expect(button(el, /^USD$/).getAttribute('aria-pressed')).toBe('true')
  })

  it('moves the price when a jump button is pressed', async () => {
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
    const el = await mount()
    const rings = [...el.querySelectorAll('[role="img"][aria-label^="Net margin"]')]
    expect(rings).toHaveLength(2)
    // US$5 default at the S$28.88 target: we host makes 35.0%, an affiliate 18.0% (sheet QUICK PRICE).
    expect(rings[0]!.getAttribute('aria-label')).toBe('Net margin 35.0%, target 35.0%')
    expect(rings[0]!.textContent).toContain('35.0%')
    expect(rings[1]!.textContent).toContain('18.0%')
  })
})

/** Sets a React-controlled input's value the way a keyboard would. */
async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Profit tab, Malaysia (Sinaran Kayangan)', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('opens on Singapore and switches to ringgit prices for a painting', async () => {
    const el = await mount()
    expect(button(el, /^Singapore$/).getAttribute('aria-pressed')).toBe('true')
    await act(async () => button(el, /Malaysia/).click())
    expect(el.querySelector('input[aria-label="Selling price in S$"]')).toBeNull()
    const weight = el.querySelector('input[aria-label="Packed weight in kg"]') as HTMLInputElement
    expect(weight.value).toBe('5') // Brien: 5 kg as the default shipping weight
    await typeInto(el.querySelector('input[aria-label="Supplier cost per painting"]') as HTMLInputElement, '100')
    // CN¥100 + 5% agent, 60 × 60 painting (5 kg carton), Peninsular, buyer pays shipping, JD as billed in
    // November with the 10% peak surcharge, carton and padding RM4.84 + SST: RM78.85 / (1 − 17.82% − 35%)
    // = RM167.13. See calc-my.test.ts for the working.
    expect(button(el, /^60×60$/).getAttribute('aria-pressed')).toBe('true')
    expect(button(el, /Host · 35% net/).textContent).toContain('RM168')
    expect((el.querySelector('input[aria-label="Selling price in RM"]') as HTMLInputElement).value).toBe('168')
    // The choice of market is remembered on this device.
    expect(localStorage.getItem('tikshop.profit.market')).toBe('my')
  })

  it('the agency switch takes iStoreISend’s 10%, and JD off drops its fees and its SST on the carton', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per painting"]') as HTMLInputElement, '100')
    expect(el.querySelector('input[aria-label="Agency commission in percent"]')).toBeNull()
    await act(async () => button(el, /Agency commission/).click())
    expect((el.querySelector('input[aria-label="Agency commission in percent"]') as HTMLInputElement).value).toBe('10')
    expect(button(el, /Host · 35% net/).textContent).toContain('RM213') // RM78.85 / 37.18% = RM212.08
    // Turning JD off takes out its RM3.13 and the 6% SST on the carton: RM75.44 / 37.18% = RM202.89.
    await act(async () => button(el, /JD warehouse/).click())
    expect(button(el, /Host · 35% net/).textContent).toContain('RM203')
  })

  it('a painting size fills in its carton, its price and the size JD stores it at', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per painting"]') as HTMLInputElement, '100')
    await act(async () => button(el, /^60×90$/).click())
    const val = (label: string) => (el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement).value
    expect(val('Carton box per painting in RM')).toBe('6.12')
    expect(val('Carton length in cm')).toBe('92.5')
    expect(val('Stored painting length in cm')).toBe('91')
    // The 92.5 × 62.5 × 6 cm carton bills as 7 kg: RM82.83 / 47.18% = RM175.57.
    expect(button(el, /Host · 35% net/).textContent).toContain('RM176')
  })
})
