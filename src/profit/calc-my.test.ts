import { describe, expect, it } from 'vitest'
import { chargeableKg, jntMyFee, myBreakdown, myCosts, myExactPrice, myListPrice, myNet, myRate, toMyr, type MyInput } from './calc-my'

const painting: MyInput = {
  cost: 100,
  currency: 'CNY',
  agentFee: true,
  myrPerSgd: 3.19,
  kg: 5,
  dims: [null, null, null],
  zone: 'west',
  freeShipping: false,
  shippingOverride: null,
  freightOverride: null,
  packing: null,
  bxp: false,
}

describe('J&T Malaysia estimate', () => {
  it('follows the published counter prices', () => {
    expect(jntMyFee(2, 'west')).toBe(10)
    expect(jntMyFee(4, 'west')).toBe(11.66)
    expect(jntMyFee(5, 'west')).toBe(12.72)
    expect(jntMyFee(5.4, 'west')).toBe(13.78)
    expect(jntMyFee(1, 'westEast')).toBe(15.9)
    expect(jntMyFee(5, 'westEast')).toBe(66.78)
    expect(jntMyFee(5, 'east')).toBe(67.84)
  })
})

describe('chargeable weight', () => {
  it('takes the size weight when the parcel is bulky but light', () => {
    const c = chargeableKg(5, [60, 90, 5])
    expect(c.volumetric).toBeCloseTo(5.4, 5)
    expect(c.kg).toBeCloseTo(5.4, 5)
    expect(chargeableKg(5, [null, 90, 5]).kg).toBe(5)
  })
})

describe('a CN¥100 painting, 5 kg, Peninsular, buyer pays shipping', () => {
  const c = myCosts(painting)!
  it('lands at the hand-worked cost', () => {
    // CN¥100 + 5% agent = CN¥105 → S$20.1923 → RM64.4135
    expect(toMyr('CNY', 3.19)).toBeCloseTo(3.19 / 5.2, 6)
    expect(c.base).toBeCloseTo(64.4135, 3)
    expect(c.shippingFee).toBe(12.72)
    expect(c.sellerShipping).toBeCloseTo(0.7632, 4) // only the 6% SST
    // cost + SST on shipping + RM0.54 + 3.78% of the buyer's RM12.72
    expect(c.fixed).toBeCloseTo(64.4135 + 0.7632 + 0.54 + 0.480816, 3)
  })
  it('prices it for a 35% net margin', () => {
    expect(myRate(false, false)).toBeCloseTo(0.1782, 6)
    const exact = myExactPrice(c, 0.35, false, false)!
    expect(exact).toBeCloseTo(c.fixed / 0.4718, 6)
    expect(myNet(exact, c, false, false) / exact).toBeCloseTo(0.35, 6)
    expect(myListPrice(c, 0.35, false, false)).toBe(141)
  })
  it('is exactly break-even at the break-even price', () => {
    const even = myExactPrice(c, 0, false, true)!
    expect(myNet(even, c, false, true)).toBeCloseTo(0, 6)
  })
  it('free shipping puts the fee and its SST on us and drops it from the transaction base', () => {
    const free = myCosts({ ...painting, freeShipping: true })!
    expect(free.sellerShipping).toBeCloseTo(12.72 * 1.06, 6)
    expect(myBreakdown(150, free, false, false).transaction).toBeCloseTo(150 * 0.0378, 6)
    expect(myBreakdown(150, c, false, false).transaction).toBeCloseTo((150 + 12.72) * 0.0378, 6)
  })
  it('the Bonus Extra Programme swaps commission for its own fee', () => {
    const b = myBreakdown(100, c, true, false)
    expect(b.commission).toBeCloseTo(11.34, 6)
    expect(b.bxp).toBeCloseTo(4.86, 6)
  })
  it('needs a supplier cost', () => {
    expect(myCosts({ ...painting, cost: null })).toBeNull()
  })
})
