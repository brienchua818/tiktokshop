// @vitest-environment happy-dom
/**
 * The currency picker beside every cost box (Classic, Bulk Add, Edit cost),
 * and the currency the phone remembers between variations. CNY was added on
 * 9 Dec (Brien: "add another currency which would be the Chinese yuan").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import CostField, { rememberedCostCurrency } from './CostField'
import { COST_CURRENCIES, costCurrencyOf, type CostCurrency } from '../lib/tiktok-rules'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let el: HTMLDivElement
beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

describe('cost currencies', () => {
  it('are SGD, USD and CNY, in that order', () => {
    expect([...COST_CURRENCIES]).toEqual(['SGD', 'USD', 'CNY'])
  })

  it('a recorded currency reads as the backend reads it', () => {
    expect(costCurrencyOf('cny')).toBe('CNY')
    expect(costCurrencyOf(' USD ')).toBe('USD')
    expect(costCurrencyOf('')).toBe('SGD')
    expect(costCurrencyOf('EUR')).toBe('SGD')
  })

  it('the phone remembers CNY, and anything it does not know is SGD', () => {
    expect(rememberedCostCurrency()).toBe('SGD')
    localStorage.setItem('tikshop:cost-currency', 'CNY')
    expect(rememberedCostCurrency()).toBe('CNY')
    localStorage.setItem('tikshop:cost-currency', 'USD')
    expect(rememberedCostCurrency()).toBe('USD')
    localStorage.setItem('tikshop:cost-currency', 'RMB')
    expect(rememberedCostCurrency()).toBe('SGD')
  })

  it('offers a button per currency, each a 44px target, and picks CNY', async () => {
    const picked: CostCurrency[] = []
    el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => {
      root!.render(<CostField cost="" onCost={() => {}} currency="SGD" onCurrency={(c) => picked.push(c)} />)
    })
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Cost currency"] button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['SGD', 'USD', 'CNY'])
    for (const b of buttons) expect(b.className).toMatch(/\bmin-h-11\b/)
    await act(async () => buttons[2]!.click())
    expect(picked).toEqual(['CNY'])
  })
})
