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
    expect(button(el, /30% · we host/).textContent).toContain('S$25.88')
    expect(button(el, /30% · affiliate/).textContent).toContain('S$42.88')
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('25.88')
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

  it('moves the price when a jump button is pressed', async () => {
    const el = await mount()
    await act(async () => button(el, /Break-even · affiliate/).click())
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('19.88')
  })
})
