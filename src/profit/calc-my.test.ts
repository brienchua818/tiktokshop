import { afterAll, describe, expect, it } from 'vitest'
import { DEFAULT_RATES, setRates } from './calc'
import { JD_RATES, PAINTING_SIZES, warehouseCost, chargeableKg, jntMyFee, myBreakdown, myCosts, myExactPrice, myListPrice, myNet, myRate, toMyr, type MyInput } from './calc-my'

// The hand-worked figures below use RM3.19 and CN¥5.2 per S$, the rates in force when they were worked (to 21 Dec 2026).
// Set at load, not in beforeAll: some describes work their figures out while the file is collected.
setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 })
afterAll(() => setRates(null))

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
  it('adds JD as billed: handling per piece, storage on the painting with the peak surcharge, then 6% SST', () => {
    const jd = { ...JD_RATES, peak: 0 }
    const w = warehouseCost(jd, [91, 61, 4])
    expect(w.handling).toBeCloseTo(0.54 + 0.97 + 0.85, 6) // RM0.54 in, RM1.82 out on the November bill
    expect(w.cbm).toBeCloseTo(0.022204, 6) // the exact CBM JD billed for a 60 × 90 painting
    expect(w.storage).toBeCloseTo(1.2 * 0.022204 * 30, 6)
    expect(w.sst).toBeCloseTo((w.handling + w.storage) * 0.06, 6)
    expect(w.total).toBeCloseTo((w.handling + w.storage) * 1.06, 6)
    // October to December: 10% on storage only (JD, 24 Nov 2026).
    const peak = warehouseCost({ ...jd, peak: 0.1 }, [91, 61, 4])
    expect(peak.storage).toBeCloseTo(w.storage * 1.1, 6)
    expect(peak.handling).toBeCloseTo(w.handling, 6)
  })
  it('stores on the painting size, ships and freights on the carton size', () => {
    const jd = { ...JD_RATES, peak: 0 }
    const box: MyInput['dims'] = [92.5, 62.5, 6]
    const withJd = myCosts({ ...painting, dims: box, stock: [91, 61, 4], warehouse: jd })!
    const without = myCosts({ ...painting, dims: box })!
    expect(withJd.warehouse!.cbm).toBeCloseTo(0.022204, 6)
    expect(withJd.fixed - without.fixed).toBeCloseTo(warehouseCost(jd, [91, 61, 4]).total, 6)
    expect(without.freight).toBeCloseTo(0.0346875 * 780 * (3.19 / 5.2), 6) // CN¥780 per CBM of carton
    // No stored size given: storage falls back to the carton.
    expect(myCosts({ ...painting, dims: box, warehouse: jd })!.warehouse!.cbm).toBeCloseTo(0.0346875, 6)
  })
  it('with JD on, the carton and the return fee carry JD’s 6% SST', () => {
    const jd = { ...JD_RATES }
    const on = myCosts({ ...painting, warehouse: jd, carton: 4.84 })!
    expect(on.carton).toBeCloseTo(4.84 * 1.06, 6)
    expect(myCosts({ ...painting, carton: 4.84 })!.carton).toBeCloseTo(4.84, 6)
    const ret = myCosts({ ...painting, warehouse: jd, carton: 4.84, returns: 0.1 })!
    expect(ret.returns).toBeCloseTo(0.1 * (2 * 12.72 * 1.06 + 0.54 + 4.84 * 1.06 + 2 * 1.06), 6)
  })
  it('the five painting sizes carry JD’s carton and padding prices', () => {
    const by = (name: string) => PAINTING_SIZES.find((x) => x.name === name)!
    expect(by('60×60').carton).toBeCloseTo(4.84, 6) // RM3.44 carton + 2 × RM0.40 sheet + 4 × RM0.15 corner
    expect(by('60×90').carton).toBeCloseTo(6.12, 6)
    expect(by('80×120').carton).toBeCloseTo(10.14, 6)
    expect(by('100×100').carton).toBeCloseTo(11.21, 6)
    expect(by('160×60').carton).toBeCloseTo(10.36, 6)
  })
  it('the cartons bill by size weight: 5, 7 and 13 kg, and the 160 cm one is over the size limit', () => {
    const kg = (name: string) => {
      const s = PAINTING_SIZES.find((x) => x.name === name)!
      return myCosts({ ...painting, dims: s.box })!
    }
    expect(kg('60×60').kg).toBe(5) // 62.5 × 62.5 × 6 / 5000 = 4.69
    expect(kg('60×90').kg).toBe(7) // 6.94
    expect(kg('80×120').kg).toBe(13) // 12.13
    expect(kg('100×100').kg).toBe(13) // 12.61
    expect(kg('160×60').oversize).toBe(true) // a 162.5 cm side
    expect(kg('100×100').oversize).toBe(false)
  })
  it('needs a supplier cost', () => {
    expect(myCosts({ ...painting, cost: null })).toBeNull()
  })
})

describe('without Malaysian SST (Brien, 13 Dec 2026: "We don\'t pay sst.")', () => {
  it('takes the 8% out of TikTok fees and adds no 6% on shipping, cartons or JD', () => {
    const size = PAINTING_SIZES.find((p) => p.name === '60×60')!
    const base = { ...painting, dims: size.box, stock: size.stock, carton: size.carton, warehouse: { ...JD_RATES }, freeShipping: true, returns: 0.1 }
    const off = myCosts({ ...base, sst: false })!
    const on = myCosts({ ...base, sst: true })!
    expect(off.sellerShipping).toBeCloseTo(12.72, 6)
    expect(off.carton).toBeCloseTo(4.84, 6)
    expect(off.warehouse!.sst).toBe(0)
    expect(on.carton).toBeCloseTo(4.84 * 1.06, 6)
    expect(myRate(off, false)).toBeCloseTo(0.1782 / 1.08, 6) // 13% commission + 3.5% transaction
    expect(myBreakdown(100, off, false).platform).toBeCloseTo(0.5, 6)
    expect(myNet(myExactPrice(off, 0.35, false)!, off, false) / myExactPrice(off, 0.35, false)!).toBeCloseTo(0.35, 6)
    expect(myListPrice(off, 0.35, false)!).toBeLessThan(myListPrice(on, 0.35, false)!)
  })
})
