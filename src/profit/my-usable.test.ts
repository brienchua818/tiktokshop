// @vitest-environment happy-dom
/**
 * The Malaysia calculator against the sheet's QUICK PRICE - MY, to the cent,
 * through the app's own field-to-input path (myInputOf), plus the owner's
 * 20 Dec 2026 ask: rates follow Settings - MY by default and can be typed over
 * on this device to price other items (storage boxes, carton prices).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MY_DEFAULTS, MY_RATES, PAINTING_SIZES, myBreakdown, myCosts, myListPrice, myNet, setMyRates } from './calc-my'
import { DEFAULT_RATES, setRates } from './calc'
import { loadMyFields, myInputOf, num, type MyFields } from './ProfitMY'
import { OVERRIDES_KEY, editedKeys, loadMyOverrides, resetMyOverrides, setMyOverride } from './my-rates'
import { parseRates } from './rates'

const START = (): MyFields => {
  localStorage.removeItem('tikshop.profit.my')
  return loadMyFields()
}
const cents = (v: number) => Math.round(v * 100) / 100

/** Host net at the host target price, affiliate net at the affiliate target price, and the four marks, as QUICK PRICE - MY shows them. */
function quick(f: MyFields) {
  const c = myCosts(myInputOf(f))!
  const hostEven = myListPrice(c, 0, false)!
  const host = myListPrice(c, MY_RATES.target, false)!
  const affEven = myListPrice(c, 0, true)!
  const aff = myListPrice(c, MY_RATES.target, true)!
  return {
    fixed: c.fixed,
    hostNet: cents(myBreakdown(host, c, false).net),
    affNet: cents(myBreakdown(aff, c, true).net),
    marks: [hostEven, host, affEven, aff],
  }
}

const T1 = (): MyFields => ({ ...START(), cost: '120', affType: 'tap' })
const T2 = (): MyFields => ({
  ...START(),
  cost: '35',
  currency: 'USD',
  agentFee: true,
  kg: '8',
  l: '92.5',
  w: '62.5',
  h: '6',
  sl: '91',
  sw: '61',
  sh: '4',
  zone: 'westEast',
  freeShipping: true,
  carton: '6.12',
  returns: '10',
  bxp: true,
  sstOn: true,
  affType: 'tap',
})
const T3 = (): MyFields => ({
  ...START(),
  cost: '250',
  currency: 'MYR',
  kg: '3',
  l: '102.5',
  w: '102.5',
  h: '6',
  sl: '101',
  sw: '101',
  sh: '4',
  zone: 'east',
  jdOn: false,
  carton: '11.21',
  returns: '5',
  importTax: '10',
  importDuty: '20',
  agencyOn: false,
  affType: 'tap',
})

/**
 * The sheet as T1-T3 were read from it: freight CN¥580 per CBM, RM3.19 and CN¥5.2 per S$.
 * On 21 Dec 2026 freight went to 780, then the two exchange rates to 3.21 and 5.15.
 */
const SHEET_580 = { ...MY_DEFAULTS, freightCnyPerCbm: 580, myrPerSgd: 3.19 }
beforeEach(() => {
  localStorage.clear()
  setMyRates(SHEET_580)
  setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 })
  loadMyOverrides()
})
afterEach(() => {
  localStorage.clear()
  setMyRates(null)
  setRates(null)
  loadMyOverrides()
})

describe('QUICK PRICE - MY reference rows, through the app', () => {
  it('T1: CNY 120, defaults, TAP', () => {
    const q = quick(T1())
    expect(q.fixed).toBeCloseTo(90.6892, 4)
    expect([q.hostNet, q.affNet]).toEqual([82.77, 147.74])
    expect(q.marks).toEqual([124, 236, 161, 422])
  })
  it('T2: USD 35, agent, 60×90, 8 kg, Sabah/Sarawak, free shipping, returns 10%, BXP, SST, TAP', () => {
    const q = quick(T2())
    expect(q.fixed).toBeCloseTo(309.6036, 4)
    expect([q.hostNet, q.affNet]).toEqual([310.07, 601.81])
    expect(q.marks).toEqual([443, 885, 584, 1719])
  })
  it('T3: MYR 250, 100×100, 3 kg, Within East, JD off, returns 5%, tax 10%, duty 20%, Isis off, TAP', () => {
    const q = quick(T3())
    expect(q.fixed).toBeCloseTo(394.7981, 4)
    expect([q.hostNet, q.affNet]).toEqual([285.73, 439.11])
    expect(q.marks).toEqual([473, 815, 594, 1254])
  })
  it('the affiliate types are single rates from Settings - MY, not stacked', () => {
    const f = T1()
    const rateOf = (t: MyFields['affType']) => myInputOf({ ...f, affType: t }).affiliateRate
    expect([rateOf('none'), rateOf('streamer'), rateOf('tap'), rateOf('tsp')]).toEqual([0, 0.15, 0.17, 0.2])
  })
})

describe('QUICK PRICE - MY at CN¥780 per CBM (Brien, 21 Dec 2026: grey channel, all inclusive)', () => {
  // Read off the live sheet on 21 Dec 2026 right after Settings - MY row 19 went from 580 to 780:
  // freight RM5.87 -> RM7.90, total cost RM36.04 -> RM38.06, list at RM94 -> RM99, don't go below RM50 -> RM52.
  it('CNY 35, carton 55×75×4, 3 kg, Peninsular, JD, carton RM4.84, Isis, no affiliate: RM99 / RM52 as the sheet shows', () => {
    setMyRates({ ...MY_DEFAULTS, myrPerSgd: 3.19 }) // freight 780 by default; exchange rates as they were that morning
    expect(MY_RATES.freightCnyPerCbm).toBe(780)
    const f: MyFields = { ...START(), cost: '35', currency: 'CNY', l: '55', w: '75', h: '4', kg: '3', sl: '61', sw: '61', sh: '4', carton: '4.84', affType: 'none' }
    const c = myCosts(myInputOf(f))!
    expect(cents(c.freight)).toBe(7.9)
    expect(cents(c.fixed)).toBe(38.06)
    expect(myListPrice(c, MY_RATES.target, false)).toBe(99)
    expect(myListPrice(c, 0, false)).toBe(52)
  })
})

describe('QUICK PRICE - MY at RM3.21 and CN¥5.15 per S$ (Brien, 21 Dec 2026: market rates)', () => {
  // Read off the live sheet on 21 Dec 2026 after Settings B5 went to 5.15 and Settings - MY B4 to 3.21, with
  // RM88 typed as the selling price: 1 CNY = RM0.6233, cost RM21.82, freight + import RM8.02, total RM38.53,
  // net RM26.15 (29.7%) after commission RM11.44, transaction RM3.49, support RM0.50 and Isis RM8.80.
  it('CNY 35, carton 55×75×4, 3 kg, Peninsular, JD, carton RM4.84, Isis, no affiliate, at RM88: RM26.15 net', () => {
    setMyRates(null)
    setRates(null)
    expect([MY_RATES.myrPerSgd, MY_RATES.freightCnyPerCbm]).toEqual([3.21, 780])
    const f: MyFields = { ...START(), cost: '35', currency: 'CNY', l: '55', w: '75', h: '4', kg: '3', sl: '61', sw: '61', sh: '4', carton: '4.84', affType: 'none' }
    const c = myCosts(myInputOf(f))!
    expect(cents(c.base)).toBe(21.82)
    expect(cents(c.fixed)).toBe(38.53)
    expect(cents(myNet(88, c, false))).toBe(26.15)
  })
})

describe('Settings - MY in force, with this device’s overrides on top', () => {
  it('the live sheet answer moves the sums; a key missing from it keeps its default', () => {
    const before = quick(T1()).marks[1]
    setMyRates({ ...MY_DEFAULTS, target: 0.3, agency: 'oops' })
    expect([MY_RATES.target, MY_RATES.agency]).toEqual([0.3, 0.1])
    expect(quick(T1()).marks[1]).toBeLessThan(before!)
  })

  it('the sheet’s sixth size (140×70) is a preset, its figures from the sheet', () => {
    expect(PAINTING_SIZES.map((s) => s.name)).toEqual(['60×60', '60×90', '80×120', '100×100', '160×60', '140×70'])
    setMyRates({ ...MY_DEFAULTS, size140x70_carton: 11 })
    expect(PAINTING_SIZES.find((s) => s.name === '140×70')).toEqual({ name: '140×70', box: [162.5, 62.5, 6], stock: [141, 71, 4], carton: 11 })
  })

  it('an override changes the result; reset restores the sheet value', () => {
    const base = quick(T1())
    setMyOverride('jdStoragePerCbmDay', 5)
    expect(MY_RATES.jdStoragePerCbmDay).toBe(5)
    expect(editedKeys()).toEqual(['jdStoragePerCbmDay'])
    expect(quick(T1()).fixed).toBeGreaterThan(base.fixed)
    setMyOverride('jdStoragePerCbmDay', null)
    expect(MY_RATES.jdStoragePerCbmDay).toBe(1.2)
    expect(quick(T1())).toEqual(base)
    setMyOverride('agency', 0.2)
    setMyOverride('size60x60_carton', 9)
    expect(editedKeys().sort()).toEqual(['agency', 'size60x60_carton'])
    resetMyOverrides()
    expect(editedKeys()).toEqual([])
    expect(quick(T1())).toEqual(base)
  })

  it('an override that cannot stand (0 divisor or exchange rate, 100% target, negative) is ignored, never RMNaN', () => {
    const base = quick(T1())
    for (const [k, v] of [['volumetricDivisor', 0], ['cnyPerSgd', 0], ['usdToSgd', 0], ['myrPerSgd', 0], ['target', 1], ['jdDays', -1]] as const) {
      setMyOverride(k, v)
      expect(editedKeys()).toEqual([])
    }
    expect(quick(T1())).toEqual(base)
    // A bad value already stored on the phone is dropped on load too.
    localStorage.setItem(OVERRIDES_KEY, JSON.stringify({ volumetricDivisor: 0, cnyPerSgd: 0, jdDays: 10 }))
    loadMyOverrides()
    expect(editedKeys()).toEqual(['jdDays'])
    expect(Number.isFinite(myCosts(myInputOf(T1()))!.fixed)).toBe(true)
  })

  it('overrides persist across a reload, on this device only (localStorage), and never touch the sheet rates', () => {
    setMyOverride('freightCnyPerCbm', 700)
    setMyOverride('cnyPerSgd', 5)
    expect(JSON.parse(localStorage.getItem(OVERRIDES_KEY)!)).toEqual({ freightCnyPerCbm: 700, cnyPerSgd: 5 })
    const edited = quick(T1())
    // A reload: the module state is rebuilt from storage.
    setMyRates(SHEET_580)
    loadMyOverrides()
    expect(MY_RATES.freightCnyPerCbm).toBe(700)
    expect(quick(T1())).toEqual(edited)
    // Typing the sheet's own figure back is no override.
    setMyOverride('freightCnyPerCbm', 580)
    setMyOverride('cnyPerSgd', 5.2)
    expect(localStorage.getItem(OVERRIDES_KEY)).toBeNull()
  })

  it('when the sheet changes later, untouched rates follow it and edited ones keep the typed value', () => {
    setMyOverride('jdDays', 60)
    setMyRates({ ...MY_DEFAULTS, jdDays: 45, jdStoragePerCbmDay: 1.5 })
    expect([MY_RATES.jdDays, MY_RATES.jdStoragePerCbmDay]).toEqual([60, 1.5])
  })

  it('a phone that saved the old rate fields follows the sheet again; a changed one becomes an override', () => {
    localStorage.setItem(
      'tikshop.profit.my',
      JSON.stringify({ fields: { cost: '120', rate: '3.19', agency: '12', jdStorage: '1.2', jdDays: '30', affiliate: '17', l: '62.5', w: '62.5', h: '6', carton: '4.84' }, price: null }),
    )
    const f = loadMyFields()
    expect('rate' in f || 'jdStorage' in f).toBe(false)
    expect(f.carton).toBe('') // the 60×60 preset's price, now from the sheet
    expect(editedKeys()).toEqual(['agency'])
    expect(MY_RATES.agency).toBeCloseTo(0.12, 9)
    expect(JSON.parse(localStorage.getItem('tikshop.profit.my')!).fields.rate).toBeUndefined()
  })

  it('the backend answer’s `my` block is read per key; an answer without it keeps the built-in MY rates', () => {
    const s = parseRates({ rates: { fx: 1.3 }, source: 'sheet', my: { rates: { target: 0.4, size140x70_carton: 12, junk: 1 }, source: 'cache', warnings: ['x'] } })!
    expect([s.my.rates.target, s.my.rates.size140x70_carton, s.my.rates.agency, s.my.source, s.my.warnings]).toEqual([0.4, 12, 0.1, 'cache', ['x']])
    expect(parseRates({ rates: { fx: 1.3 } })!.my.source).toBe('builtin')
  })
})

describe('any item, not only paintings', () => {
  it('a 40×30×25 cm storage box, 2 kg, carton RM3.50: a sensible price with no painting preset', () => {
    const f: MyFields = { ...START(), cost: '30', l: '40', w: '30', h: '25', sl: '', sw: '', sh: '', kg: '2', carton: '3.5' }
    const input = myInputOf(f)
    expect(input.carton).toBe(3.5)
    const c = myCosts(input)!
    // 40 × 30 × 25 / 5000 = 6 kg of size weight, so J&T bills 6 kg Peninsular: RM13.78, paid by the buyer.
    expect([c.kg, c.oversize, c.bulky]).toEqual([6, false, false])
    // Storage on the box's own 0.03 CBM (no stored size typed): RM1.20 × 0.03 × 30 days × 1.1.
    expect(c.warehouse!.cbm).toBeCloseTo(0.03, 9)
    expect(c.warehouse!.storage).toBeCloseTo(1.188, 9)
    const host = myListPrice(c, MY_RATES.target, false)!
    expect(host).toBeGreaterThan(c.fixed)
    expect(cents(myBreakdown(host, c, false).net) / host).toBeGreaterThanOrEqual(0.35)
    // A custom JD storage rate, typed over for this device, moves it.
    setMyOverride('jdStoragePerCbmDay', 3)
    expect(myCosts(myInputOf(f))!.warehouse!.storage).toBeCloseTo(2.97, 9)
  })

  it('reads typed numbers carefully: commas, spaces and junk', () => {
    expect([num('120'), num('120,5'), num('1,200'), num('1,200.50'), num(' 99 '), num('12abc'), num(''), num('1.2.3')]).toEqual([120, 120.5, 1200, 1200.5, 99, null, null, null])
  })
})
