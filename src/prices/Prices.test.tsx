// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import Prices, { priceRows } from './Prices'
import { DEFAULT_RATES, exactPrice, setRates } from '../profit/calc'

describe('price breaks', () => {
  const rows = priceRows()
  const at = (cost: number) => rows.find((r) => r.cost === cost)!

  it('runs US$2 to US$30 in 50¢ steps, then US$5 steps to US$100', () => {
    expect(rows[0]!.cost).toBe(2)
    expect(rows[1]!.cost).toBe(2.5)
    expect(rows.map((r) => r.cost).slice(4, 8)).toEqual([4, 4.25, 4.5, 5])
    expect(rows[57]!.cost).toBe(30)
    expect(rows[58]!.cost).toBe(35)
    expect(rows.at(-1)!.cost).toBe(100)
    expect(rows).toHaveLength(72)
  })

  // Brien's handwritten table, 3 Dec 2026 (J&T 5 kg, 0.01 CBM).
  it.each([
    [7, 30.88, 34.88],
    [4.25, 21.88, 24.88],
    [17, 62.88, 70.88],
    [22, 78.88, 89.88],
    [5, 24.88, 27.88],
    [4.5, 22.88, 25.88],
  ])('US$%s sells at S$%s (30%%) and S$%s (35%%)', (cost, p30, p35) => {
    expect(at(cost).prices[0]).toBe(p30)
    expect(at(cost).prices[1]).toBe(p35)
  })

  it('every price makes at least its margin and ends in .88 below S$100', () => {
    for (const r of rows)
      r.prices.forEach((p, i) => {
        expect(p).not.toBeNull()
        expect(p!).toBeGreaterThanOrEqual(exactPrice(r.landed, [0.3, 0.35, 0.4][i]!, false)! - 1e-9)
        if (p! < 100) expect(Math.round((p! % 1) * 100)).toBe(88)
        else expect(p! % 10).toBeCloseTo(8)
      })
  })

  it('renders a row per cost with the three margins', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const el = document.createElement('div')
    document.body.appendChild(el)
    await act(async () => createRoot(el).render(<Prices />))
    const heads = [...el.querySelectorAll('thead th')].map((t) => t.textContent)
    expect(heads).toEqual(['Cost US$', 'Landed S$', '30%', '35%', '40%'])
    expect(el.querySelectorAll('tbody tr')).toHaveLength(72)
    const seven = [...el.querySelectorAll('tbody tr')].find((r) => r.querySelector('th')?.textContent === '7.00')!
    expect([...seven.querySelectorAll('td')].map((t) => t.textContent).slice(1)).toEqual(['30.88', '34.88', '39.88'])
  })

  it('follows the sheet: target column, its mark and the footnote move with the rates', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    setRates({ ...DEFAULT_RATES, target: 0.4, agent: 0.06, fx: 1.32 })
    try {
      const el = document.createElement('div')
      document.body.appendChild(el)
      await act(async () => createRoot(el).render(<Prices />))
      const heads = [...el.querySelectorAll('thead th')]
      expect(heads.map((t) => t.textContent)).toEqual(['Cost US$', 'Landed S$', '35%', '40%', '45%'])
      expect(heads[3]!.className).toContain('text-accent')
      expect(el.textContent).toContain('at 35%, 40% and 45% net margin')
      expect(el.textContent).toContain('supplier cost + 6% agent at S$1.32 per US$')
    } finally {
      setRates(DEFAULT_RATES)
    }
  })
})
