import { describe, expect, it } from 'vitest'
import {
  RATES,
  exactPrice,
  listPrice,
  nearestEnding,
  netProfit,
  roundUpToEnding,
  stepEnding,
  unitCosts,
  verdict,
  type CostInput,
} from './calc'

/**
 * Every expected figure below was READ from the QUICK PRICE tab of the India
 * Livestream Profit Calculator sheet on 1 Dec 2026, with these inputs typed
 * in. None was worked out by this file's own maths, so a wrong formula here
 * cannot pass by agreeing with itself.
 */
type Case = {
  name: string
  input: CostInput
  sheet: {
    delivery: number
    total: number
    hostPrice: number
    affPrice: number
    hostBreakEven: number
    affBreakEven: number
    hostNetAtHostPrice: number
    affNetAtHostPrice: number
    affNetAtAffPrice: number
    hostNetAtAffPrice: number
  }
}

const CASES: Case[] = [
  {
    name: 'US$5, 0.02 CBM, 5 kg, J&T',
    input: { cost: 5, currency: 'USD', cbm: 0.02, kg: 5, delivery: 'jnt' },
    sheet: { delivery: 2.87, total: 10.87, hostPrice: 25.88, affPrice: 42.88, hostBreakEven: 15.88, affBreakEven: 19.88,
      hostNetAtHostPrice: 7.94, affNetAtHostPrice: 3.54, affNetAtAffPrice: 13.0, hostNetAtAffPrice: 20.29 },
  },
  {
    name: 'S$120, 0.3 CBM, 12 kg, J&T',
    input: { cost: 120, currency: 'SGD', cbm: 0.3, kg: 12, delivery: 'jnt' },
    sheet: { delivery: 5.42, total: 149.07, hostPrice: 358, affPrice: 578, hostBreakEven: 208, affBreakEven: 268,
      hostNetAtHostPrice: 111.08, affNetAtHostPrice: 50.22, affNetAtAffPrice: 174.2, hostNetAtAffPrice: 272.46 },
  },
  {
    name: 'US$80, 0.5 CBM, bulky',
    input: { cost: 80, currency: 'USD', cbm: 0.5, kg: 25, delivery: 'bulky' },
    sheet: { delivery: 60, total: 198.61, hostPrice: 468, affPrice: 738, hostBreakEven: 278, affBreakEven: 358,
      hostNetAtHostPrice: 141.48, affNetAtHostPrice: 61.92, affNetAtAffPrice: 222.44, hostNetAtAffPrice: 347.9 },
  },
  {
    name: 'US$300, 1.2 CBM, bulky (cashback cap applies)',
    input: { cost: 300, currency: 'USD', cbm: 1.2, kg: 40, delivery: 'bulky' },
    sheet: { delivery: 90, total: 570.09, hostPrice: 1248, affPrice: 1938, hostBreakEven: 778, affBreakEven: 988,
      hostNetAtHostPrice: 374.83, affNetAtHostPrice: 162.67, affNetAtAffPrice: 584.38, hostNetAtAffPrice: 913.84 },
  },
  {
    name: 'US$10, carton 40x30x20 cm replacing 0.5 CBM, 0.8 kg',
    input: { cost: 10, currency: 'USD', cbm: 0.5, kg: 0.8, delivery: 'jnt', dims: [40, 30, 20] },
    sheet: { delivery: 2.03, total: 17.09, hostPrice: 40.88, affPrice: 66.88, hostBreakEven: 23.88, affBreakEven: 30.88,
      hostNetAtHostPrice: 12.61, affNetAtHostPrice: 5.67, affNetAtAffPrice: 20.14, hostNetAtAffPrice: 31.51 },
  },
  {
    name: 'US$20, freight typed S$4, delivery typed S$0',
    input: { cost: 20, currency: 'USD', cbm: 0.05, kg: 3, delivery: 'jnt', freightOverride: 4, deliveryOverride: 0 },
    sheet: { delivery: 0, total: 31.3, hostPrice: 73.88, affPrice: 128, hostBreakEven: 43.88, affBreakEven: 56.88,
      hostNetAtHostPrice: 22.39, affNetAtHostPrice: 9.83, affNetAtAffPrice: 39.96, hostNetAtAffPrice: 61.72 },
  },
]

const cents = (x: number) => Math.round(x * 100) / 100

describe('profit maths matches the QUICK PRICE sheet', () => {
  it.each(CASES)('$name', ({ input, sheet }) => {
    const c = unitCosts(input)!
    expect(c).not.toBeNull()
    expect(cents(c.delivery)).toBe(sheet.delivery)
    expect(cents(c.total)).toBe(sheet.total)
    expect(listPrice(c.total, RATES.target, false)).toBe(sheet.hostPrice)
    expect(listPrice(c.total, RATES.target, true)).toBe(sheet.affPrice)
    expect(listPrice(c.total, 0, false)).toBe(sheet.hostBreakEven)
    expect(listPrice(c.total, 0, true)).toBe(sheet.affBreakEven)
    expect(cents(netProfit(sheet.hostPrice, c.total, false))).toBe(sheet.hostNetAtHostPrice)
    expect(cents(netProfit(sheet.hostPrice, c.total, true))).toBe(sheet.affNetAtHostPrice)
    expect(cents(netProfit(sheet.affPrice, c.total, true))).toBe(sheet.affNetAtAffPrice)
    expect(cents(netProfit(sheet.affPrice, c.total, false))).toBe(sheet.hostNetAtAffPrice)
  })

  it('uses the carton sides only when all three are filled', () => {
    const typed = unitCosts({ cost: 10, currency: 'USD', cbm: 0.5, kg: 1, delivery: 'bulky', dims: [40, 30, null] })!
    expect(typed.fromCarton).toBe(false)
    expect(typed.cbm).toBe(0.5)
    const carton = unitCosts({ cost: 10, currency: 'USD', cbm: 0.5, kg: 1, delivery: 'bulky', dims: [40, 30, 20] })!
    expect(carton.fromCarton).toBe(true)
    expect(carton.cbm).toBeCloseTo(0.024, 6)
  })

  it('charges no delivery when delivery is free, even over a typed fee or bulky band', () => {
    const base: CostInput = { cost: 80, currency: 'USD', cbm: 0.5, kg: 25, delivery: 'bulky' }
    const paid = unitCosts(base)!
    const free = unitCosts({ ...base, freeDelivery: true, deliveryOverride: 12 })!
    expect(paid.delivery).toBe(60)
    expect(free.delivery).toBe(0)
    expect(cents(free.total)).toBe(cents(paid.total - 60))
    // Same as typing delivery S$0 in the sheet (case 6 above).
    expect(listPrice(free.total, RATES.target, false)).toBe(listPrice(unitCosts({ ...base, deliveryOverride: 0 })!.total, RATES.target, false))
  })

  it('gives no cost until there is a cost and a size', () => {
    expect(unitCosts({ cost: null, currency: 'USD', cbm: 0.1, kg: 1, delivery: 'jnt' })).toBeNull()
    expect(unitCosts({ cost: 0, currency: 'USD', cbm: 0.1, kg: 1, delivery: 'jnt' })).toBeNull()
    expect(unitCosts({ cost: 5, currency: 'USD', cbm: null, kg: 1, delivery: 'jnt' })).toBeNull()
  })

  it('says a margin GST and fees make impossible is impossible', () => {
    expect(exactPrice(10, 0.8, false)).toBeNull()
    expect(listPrice(10, 0.8, false)).toBeNull()
  })
})

describe('price endings', () => {
  it('rounds up like the sheet', () => {
    expect(roundUpToEnding(1195.48)).toBe(1198)
    expect(roundUpToEnding(27.65)).toBe(27.88)
    expect(roundUpToEnding(99.9)).toBe(108)
    expect(roundUpToEnding(27.88)).toBe(27.88)
  })

  it('snaps to the nearest allowed price', () => {
    expect(nearestEnding(100.5)).toBe(99.88)
    expect(nearestEnding(104)).toBe(108)
    expect(nearestEnding(1234)).toBe(1238)
    expect(nearestEnding(0.2)).toBe(0.88)
    expect(nearestEnding(25.3)).toBe(24.88)
  })

  it('steps to the next allowed price either way', () => {
    expect(stepEnding(0.5, 1)).toBe(0.88)
    expect(stepEnding(25.88, 1)).toBe(26.88)
    expect(stepEnding(99.88, 1)).toBe(108)
    expect(stepEnding(108, 1)).toBe(118)
    expect(stepEnding(0.88, -1)).toBe(0.88)
    expect(stepEnding(108, -1)).toBe(99.88)
    expect(stepEnding(113, -1)).toBe(108)
    expect(stepEnding(1238, -1)).toBe(1228)
  })
})

describe('verdict', () => {
  it('calls 30% or more OK, a thin profit thin, and the rest a loss', () => {
    expect(verdict(25.88, 7.94)).toBe('ok')
    expect(verdict(25.88, 3.54)).toBe('thin')
    expect(verdict(10, 0)).toBe('loss')
    expect(verdict(10, -1)).toBe('loss')
  })
})
