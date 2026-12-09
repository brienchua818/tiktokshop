// @vitest-environment happy-dom
/**
 * The currency picker beside every cost box (Classic, Bulk Add, Edit cost),
 * and the currency the phone remembers between variations. CNY was added on
 * 9 Dec (Brien: "add another currency which would be the Chinese yuan").
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import CostField, { rememberedCostCurrency, useCost, useCostCurrenciesFromRead, offeredCostCurrencies } from './CostField'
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
    localStorage.setItem('tikshop:cost-currencies', 'SGD,USD,CNY')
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

  /**
   * The app deploys on push; the backend waits for a paste. A backend from
   * before 9 Dec drops a CNY cost at listing time with only a Log-tab warning,
   * so CNY is offered only once a read says the backend takes it.
   */
  describe('CNY waits for a backend that takes it', () => {
    function Probe({ said }: { said: string[] | undefined }) {
      useCostCurrenciesFromRead(said)
      const c = useCost()
      return (
        <>
          <span data-testid="cur">{c.currency}</span>
          <CostField cost="" onCost={() => {}} currency={c.currency} onCurrency={c.setCurrency} />
        </>
      )
    }
    const shown = () =>
      [...el.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Cost currency"] button')].map((b) => b.textContent)
    const cur = () => el.querySelector('[data-testid="cur"]')!.textContent
    async function show(said: string[] | undefined) {
      if (!root) {
        el = document.createElement('div')
        document.body.appendChild(el)
        root = createRoot(el)
      }
      await act(async () => root!.render(<Probe said={said} />))
      await act(async () => {})
    }

    it('before any read: SGD and USD only', async () => {
      expect(offeredCostCurrencies()).toEqual(['SGD', 'USD'])
      await show(undefined)
      expect(shown()).toEqual(['SGD', 'USD'])
    })

    it('a read listing CNY offers it, and the phone keeps that for the next visit', async () => {
      await show(['SGD', 'USD', 'CNY'])
      expect(shown()).toEqual(['SGD', 'USD', 'CNY'])
      expect(offeredCostCurrencies()).toEqual(['SGD', 'USD', 'CNY'])
      await act(async () => root?.unmount())
      root = null
      await show(undefined)
      expect(shown()).toEqual(['SGD', 'USD', 'CNY'])
    })

    it('an older backend (no cost_currencies) takes CNY away, and a remembered CNY is used as SGD', async () => {
      localStorage.setItem('tikshop:cost-currencies', 'SGD,USD,CNY')
      localStorage.setItem('tikshop:cost-currency', 'CNY')
      await show(undefined)
      expect(cur()).toBe('CNY')
      await show([])
      expect(shown()).toEqual(['SGD', 'USD'])
      expect(cur()).toBe('SGD')
      // The choice is kept, not overwritten: the pasted backend brings it back.
      expect(localStorage.getItem('tikshop:cost-currency')).toBe('CNY')
      await show(['SGD', 'USD', 'CNY'])
      expect(cur()).toBe('CNY')
    })

    it('a currency it does not know in the read is ignored', async () => {
      await show(['SGD', 'USD', 'EUR'])
      expect(shown()).toEqual(['SGD', 'USD'])
    })

    it('a cost on record in CNY still shows its CNY button when CNY is not offered', async () => {
      el = document.createElement('div')
      document.body.appendChild(el)
      root = createRoot(el)
      await act(async () => root!.render(<CostField cost="52" onCost={() => {}} currency="CNY" onCurrency={() => {}} />))
      expect(shown()).toEqual(['SGD', 'USD', 'CNY'])
    })
  })
})
