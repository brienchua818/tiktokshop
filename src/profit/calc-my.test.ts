import { describe, expect, it } from 'vitest'
import { JD_RATES, warehouseCost, chargeableKg, jntMyFee, myBreakdown, myCosts, myExactPrice, myListPrice, myNet, myRate, toMyr, type MyInput } from './calc-my'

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
  warehouse: null,
  carton: null,
  returns: null,
  bxp: false,
  agency: null,
  affiliateRate: 0.17,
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
    expect(c.kg).toBe(6) // TikTok rounds up to the next whole kilo
    expect(chargeableKg(5, [null, 90, 5]).kg).toBe(5)
    expect(chargeableKg(0.3, [null, null, null]).kg).toBe(1) // minimum 1 kg
    expect(chargeableKg(4.2, [null, null, null]).kg).toBe(5)
  })
  it('flags parcels over the Standard size limit', () => {
    expect(chargeableKg(5, [149, 100, 5]).oversize).toBe(false)
    expect(chargeableKg(5, [150, 60, 5]).oversize).toBe(true)
    expect(chargeableKg(5, [120, 120, 60]).oversize).toBe(true)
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
    expect(myRate(c, false)).toBeCloseTo(0.1782, 6)
    const exact = myExactPrice(c, 0.35, false)!
    expect(exact).toBeCloseTo(c.fixed / 0.4718, 6)
    expect(myNet(exact, c, false) / exact).toBeCloseTo(0.35, 6)
    expect(myListPrice(c, 0.35, false)).toBe(141)
  })
  it('is exactly break-even at the break-even price', () => {
    const even = myExactPrice(c, 0, true)!
    expect(myNet(even, c, true)).toBeCloseTo(0, 6)
  })
  it('free shipping puts the fee and its SST on us and drops it from the transaction base', () => {
    const free = myCosts({ ...painting, freeShipping: true })!
    expect(free.sellerShipping).toBeCloseTo(12.72 * 1.06, 6)
    expect(myBreakdown(150, free, false).transaction).toBeCloseTo(150 * 0.0378, 6)
    expect(myBreakdown(150, c, false).transaction).toBeCloseTo((150 + 12.72) * 0.0378, 6)
  })
  it('the Bonus Extra Programme swaps commission for its own fee', () => {
    const b = myBreakdown(100, myCosts({ ...painting, bxp: true })!, false)
    expect(b.commission).toBeCloseTo(11.34, 6)
    expect(b.bxp).toBeCloseTo(4.86, 6)
  })
  it('the agency takes its cut of every sale', () => {
    const a = myCosts({ ...painting, agency: 0.1 })!
    expect(myRate(a, false)).toBeCloseTo(0.2782, 6)
    expect(myBreakdown(200, a, false).agency).toBeCloseTo(20, 6)
    expect(myListPrice(a, 0.35, false)).toBe(179) // RM66.20 / (1 − 27.82% − 35%) = RM178.05
    expect(myNet(200, a, false)).toBeCloseTo(myNet(200, c, false) - 20, 6)
  })
  it('a carton and returns we pay for add to the cost to cover', () => {
    const boxed = myCosts({ ...painting, carton: 5 })!
    expect(boxed.fixed - c.fixed).toBeCloseTo(5, 6)
    const ret = myCosts({ ...painting, carton: 5, returns: 0.1 })!
    // 10% × (12.72 × 1.06 both ways + RM0.54 + RM5 carton)
    expect(ret.returns).toBeCloseTo(0.1 * (2 * 12.72 * 1.06 + 0.54 + 5), 6)
    expect(ret.fixed - boxed.fixed).toBeCloseTo(ret.returns, 6)
    const exact = myExactPrice(ret, 0.35, false)!
    expect(myNet(exact, ret, false) / exact).toBeCloseTo(0.35, 6)
  })
  it('the affiliate rate can be changed', () => {
    expect(myBreakdown(100, myCosts({ ...painting, affiliateRate: 0.2 })!, true).affiliate).toBeCloseTo(20, 6)
  })
  it('adds the JD quote: handling per piece and storage by CBM and days', () => {
    const jd = { ...JD_RATES, sorting: null, inspection: null, peak: null }
    const w = warehouseCost(jd, [65, 95, 8])
    expect(w.handling).toBeCloseTo(0.54 + 0.97 + 0.85, 6)
    expect(w.cbm).toBeCloseTo(0.0494, 6)
    expect(w.storage).toBeCloseTo(1.2 * 0.0494 * 30, 6) // RM1.78 for 30 days
    const withJd = myCosts({ ...painting, dims: [65, 95, 8], warehouse: jd })!
    const without = myCosts({ ...painting, dims: [65, 95, 8] })!
    expect(withJd.fixed - without.fixed).toBeCloseTo(w.total, 6)
    expect(warehouseCost({ ...jd, peak: 1 }, [65, 95, 8]).handling).toBeCloseTo(w.handling + 1, 6)
  })
  it('a 65 × 95 × 8 cm box is billed as 10 kg, not 5', () => {
    expect(myCosts({ ...painting, dims: [65, 95, 8] })!.kg).toBe(10)
    expect(myCosts({ ...painting, dims: [85, 125, 8] })!.bulky).toBe(true) // 17 kg
  })
  it('needs a supplier cost', () => {
    expect(myCosts({ ...painting, cost: null })).toBeNull()
  })
})
