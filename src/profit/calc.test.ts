import { describe, expect, it } from 'vitest'
import {
  RATES,
  baseCost,
  exactPrice,
  listPrice,
  targetPrice,
  nearestEnding,
  netProfit,
  roundUpToEnding,
  stepEnding,
  toSgd,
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
    sheet: { delivery: 2.87, total: 10.87, hostPrice: 28.88, affPrice: 52.88, hostBreakEven: 15.88, affBreakEven: 19.88,
      hostNetAtHostPrice: 10.12, affNetAtHostPrice: 5.21, affNetAtAffPrice: 18.57, hostNetAtAffPrice: 27.56 },
  },
  {
    name: 'S$120, 0.3 CBM, 12 kg, J&T',
    input: { cost: 120, currency: 'SGD', cbm: 0.3, kg: 12, delivery: 'jnt' },
    sheet: { delivery: 5.42, total: 149.07, hostPrice: 398, affPrice: 688, hostBreakEven: 208, affBreakEven: 268,
      hostNetAtHostPrice: 140.15, affNetAtHostPrice: 72.49, affNetAtAffPrice: 241.43, hostNetAtAffPrice: 358.39 },
  },
  {
    name: 'US$80, 0.5 CBM, bulky',
    input: { cost: 80, currency: 'USD', cbm: 0.5, kg: 25, delivery: 'bulky' },
    sheet: { delivery: 60, total: 198.61, hostPrice: 528, affPrice: 878, hostBreakEven: 278, affBreakEven: 358,
      hostNetAtHostPrice: 185.08, affNetAtHostPrice: 95.32, affNetAtAffPrice: 308.01, hostNetAtAffPrice: 457.27 },
  },
  {
    name: 'US$300, 1.2 CBM, bulky (cashback cap applies)',
    input: { cost: 300, currency: 'USD', cbm: 1.2, kg: 40, delivery: 'bulky' },
    sheet: { delivery: 90, total: 570.09, hostPrice: 1398, affPrice: 2298, hostBreakEven: 778, affBreakEven: 988,
      hostNetAtHostPrice: 492.0, affNetAtHostPrice: 254.34, affNetAtAffPrice: 804.41, hostNetAtAffPrice: 1195.07 },
  },
  {
    name: 'US$10, carton 40x30x20 cm replacing 0.5 CBM, 0.8 kg',
    input: { cost: 10, currency: 'USD', cbm: 0.5, kg: 0.8, delivery: 'jnt', dims: [40, 30, 20] },
    sheet: { delivery: 2.03, total: 17.09, hostPrice: 45.88, affPrice: 82.88, hostBreakEven: 23.88, affBreakEven: 30.88,
      hostNetAtHostPrice: 16.25, affNetAtHostPrice: 8.45, affNetAtAffPrice: 29.05, hostNetAtAffPrice: 43.14 },
  },
  {
    name: 'US$20, freight typed S$4, delivery typed S$0',
    input: { cost: 20, currency: 'USD', cbm: 0.05, kg: 3, delivery: 'jnt', freightOverride: 4, deliveryOverride: 0 },
    sheet: { delivery: 0, total: 31.3, hostPrice: 83.88, affPrice: 158, hostBreakEven: 43.88, affBreakEven: 56.88,
      hostNetAtHostPrice: 29.65, affNetAtHostPrice: 15.39, affNetAtAffPrice: 56.66, hostNetAtAffPrice: 83.52 },
  },
]

const cents = (x: number) => Math.round(x * 100) / 100

describe('profit maths matches the QUICK PRICE sheet', () => {
  it.each(CASES)('$name', ({ input, sheet }) => {
    const c = unitCosts(input)!
    expect(c).not.toBeNull()
    expect(cents(c.delivery)).toBe(sheet.delivery)
    expect(cents(c.total)).toBe(sheet.total)
    expect(targetPrice(c.total, false)).toBe(sheet.hostPrice)
    expect(targetPrice(c.total, true)).toBe(sheet.affPrice)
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

  it('converts a CNY cost to S$ at 1 SGD = 5.15 CNY (Brien, 21 Dec; was 5.2 from 9 Dec)', () => {
    expect(RATES.cnyPerSgd).toBe(5.15)
    expect(toSgd('CNY')).toBeCloseTo(1 / 5.15, 12)
    expect(toSgd('USD')).toBe(RATES.fx)
    expect(toSgd('SGD')).toBe(1)
    // CN¥51.50 = S$10, plus 5% agent = S$10.50; freight and delivery are S$ either way.
    const cny = unitCosts({ cost: 51.5, currency: 'CNY', cbm: 0.02, kg: 5, delivery: 'jnt' })!
    const sgd = unitCosts({ cost: 10, currency: 'SGD', cbm: 0.02, kg: 5, delivery: 'jnt' })!
    expect(cents(cny.base)).toBe(10.5)
    expect(cents(cny.total)).toBe(cents(sgd.total))
    expect(listPrice(cny.total, RATES.target, false)).toBe(listPrice(sgd.total, RATES.target, false))
  })

  it('leaves the 5% agent out only when the agent fee is switched off (Brien, 12 Dec)', () => {
    const base: CostInput = { cost: 51.5, currency: 'CNY', cbm: 0.02, kg: 5, delivery: 'jnt' }
    const on = unitCosts(base)!
    const explicitOn = unitCosts({ ...base, agentFee: true })!
    const off = unitCosts({ ...base, agentFee: false })!
    // CN¥51.50 = S$10: S$10.50 with the agent, S$10.00 without; freight and delivery untouched.
    expect(cents(on.base)).toBe(10.5)
    expect(explicitOn.base).toBe(on.base)
    expect(cents(off.base)).toBe(10)
    expect(off.freight).toBe(on.freight)
    expect(off.delivery).toBe(on.delivery)
    expect(cents(on.total - off.total)).toBe(0.5)
    // US$5 at 1.3: S$6.825 with the agent, S$6.50 without.
    expect(baseCost(5, 'USD')).toBeCloseTo(6.825, 9)
    expect(baseCost(5, 'USD', false)).toBeCloseTo(6.5, 9)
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
  it('needs 35% at every price; a thin profit is thin, the rest a loss', () => {
    expect(verdict(28.88, 10.12)).toBe('ok') // 35.0% under S$100
    expect(verdict(25.88, 7.94)).toBe('thin') // 30.7% under S$100: short of 35%
    expect(verdict(398, 140.15)).toBe('ok') // 35.2% from S$100
    expect(verdict(358, 111.08)).toBe('thin') // 31.0% from S$100: short of 35%
    expect(verdict(25.88, 3.54)).toBe('thin')
    expect(verdict(10, 0)).toBe('loss')
    expect(verdict(10, -1)).toBe('loss')
  })
})

describe('injected rates (the sheet is the master, 19 Dec 2026)', () => {
  it('every function reads the rates in force, and setRates(null) restores the defaults', async () => {
    const { setRates, DEFAULT_RATES } = await import('./calc')
    const input: CostInput = { cost: 52, currency: 'CNY', cbm: 0.02, kg: 5, delivery: 'jnt', dims: [20, 10, 5] }
    try {
      setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 }) // the sheet as it was read on 19 Dec
      // The sheet's QUICK PRICE, set to CNY 52 (carton 20x10x5, 5 kg, J&T) with the agent fee, read 19 Dec: base S$10.50, total S$13.43, list S$35.88.
      const c = unitCosts({ ...input, agentFee: true })!
      expect(c.base).toBeCloseTo(10.5, 10)
      expect(+c.total.toFixed(2)).toBe(13.43)
      expect(targetPrice(c.total, false)).toBe(35.88)
      setRates({ ...DEFAULT_RATES, cnyPerSgd: 5, gst: 0 })
      expect(toSgd('CNY')).toBe(0.2)
      expect(unitCosts({ ...input, agentFee: true })!.base).toBeCloseTo(10.92, 10)
      expect(netProfit(100, 0, false)).toBeCloseTo(100 - 100 * (0.07085 + 0.0327 + 0.0327) - 5.45, 10)
      setRates({ fx: Number.NaN })
      expect(RATES.fx).toBe(1.3)
      expect(RATES.gst).toBe(0.09)
    } finally {
      setRates(null)
    }
    expect({ ...RATES }).toEqual({ ...DEFAULT_RATES })
  })

  it('the J&T card and the bulky thresholds and fees follow the rates too', async () => {
    const { setRates, DEFAULT_RATES, jntFee, bulkyFee } = await import('./calc')
    expect([jntFee(1), jntFee(5), jntFee(10), jntFee(20), jntFee(25)]).toEqual([2.03, 2.87, 3.38, 5.42, 10])
    expect([bulkyFee(0.39), bulkyFee(0.4), bulkyFee(0.79), bulkyFee(0.8)]).toEqual([30, 60, 60, 90])
    try {
      setRates({ ...DEFAULT_RATES, jnt5: 3.1, jntHeavy: 12, bulkySmallBelow: 0.5, bulkyLarge: 120 })
      expect([jntFee(4), jntFee(25)]).toEqual([3.1, 12])
      expect([bulkyFee(0.45), bulkyFee(0.9)]).toEqual([30, 120])
    } finally {
      setRates(null)
    }
  })
})
