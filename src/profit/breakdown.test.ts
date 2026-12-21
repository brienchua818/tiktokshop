import { describe, expect, it } from 'vitest'
import { inCents, myPriceBreakdown, sgBreakdown, type PriceBreakdown } from './breakdown'
import { DEFAULT_RATES, netProfit, setRates, unitCosts, type CostInput } from './calc'
import { afterEach, beforeEach } from 'vitest'
import { MY_DEFAULTS, MY_RATES, PAINTING_SIZES, myCosts, myListPrice, myNet, setMyRates } from './calc-my'
import { loadMyFields, myInputOf } from './ProfitMY'

/** Shown in cents, price − every line is the net, with no cent lost to rounding. */
function addsUp(b: PriceBreakdown) {
  const c = inCents(b)
  const cents = (v: number) => Math.round(v * 100)
  expect(cents(c.price) - c.lines.reduce((s, l) => s + cents(l.amount), 0)).toBe(cents(c.net))
  expect(c.net).toBeCloseTo(b.net, 2)
}

describe('Singapore breakdown', () => {
  const cases: [string, CostInput, number][] = [
    ['J&T, US$, agent on', { cost: 5, currency: 'USD', cbm: 0.02, kg: 5, delivery: 'jnt', agentFee: true }, 19.88],
    ['bulky, carton sides, cashback capped', { cost: 136, currency: 'USD', cbm: null, kg: null, delivery: 'bulky', dims: [233.68, 45.72, 86.36], agentFee: true }, 998],
    ['CN¥, agent off, free delivery', { cost: 100, currency: 'CNY', cbm: 0.05, kg: 3, delivery: 'jnt', agentFee: false, freeDelivery: true }, 48.88],
    ['own freight and delivery', { cost: 20, currency: 'SGD', cbm: 0.1, kg: 2, delivery: 'jnt', freightOverride: 4, deliveryOverride: 7 }, 68.88],
  ]
  for (const [name, input, price] of cases) {
    for (const affiliate of [false, true]) {
      it(`${name}${affiliate ? ', affiliate' : ''}: lines take the price to the calculator's net`, () => {
        const c = unitCosts(input)!
        const b = sgBreakdown(price, input, c, affiliate)
        expect(b.net).toBeCloseTo(netProfit(price, c.total, affiliate), 9)
        addsUp(b)
        expect(b.lines.some((l) => l.label.startsWith('Affiliate'))).toBe(affiliate)
      })
    }
  }

  it('splits the agent fee from the product and shows the freight working', () => {
    const input: CostInput = { cost: 5, currency: 'USD', cbm: 0.02, kg: 5, delivery: 'jnt', agentFee: true }
    const b = sgBreakdown(19.88, input, unitCosts(input)!, false)
    const by = (s: string) => b.lines.find((l) => l.label.startsWith(s))!
    expect(by('Product').amount).toBeCloseTo(6.5, 9)
    expect(by('Product').note).toBe('US$5 × 1.3')
    expect(by('Agent fee').amount).toBeCloseTo(0.325, 9)
    expect(by('Freight').note).toBe('0.02 CBM × S$58.82 per CBM')
    expect(by('Delivery').note).toBe('J&T standard, 5 kg (S$2.87)')
    const off = sgBreakdown(19.88, { ...input, agentFee: false }, unitCosts({ ...input, agentFee: false })!, false)
    expect(off.lines.find((l) => l.label.startsWith('Agent'))).toBeUndefined()
  })
})

describe('Malaysia breakdown', () => {
  // These prices were read off QUICK PRICE - MY when freight was CN¥580 per CBM (to 20 Dec 2026);
  // the sheet's formula is what they check, so they keep that rate, and RM3.19 / CN¥5.2 per S$ (to 21 Dec).
  beforeEach(() => {
    setMyRates({ ...MY_DEFAULTS, freightCnyPerCbm: 580, myrPerSgd: 3.19 })
    setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 })
  })
  afterEach(() => {
    setMyRates(null)
    setRates(null)
  })
  const at = (name: string, cost: number, jd = true) => {
    const s = PAINTING_SIZES.find((x) => x.name === name)!
    const f = loadMyFields()
    return { ...myInputOf({ ...f, cost: String(cost), jdOn: jd }), dims: s.box, stock: s.stock, carton: s.carton }
  }

  it('CN¥130 80×120 through Isis: RM303, every line adds up to the net', () => {
    const input = at('80×120', 130)
    const c = myCosts(input)!
    const price = myListPrice(c, MY_RATES.target, false)!
    expect(price).toBe(303)
    const b = myPriceBreakdown(price, input, c)
    expect(b.net).toBeCloseTo(myNet(price, c, false), 9)
    expect(b.net / price).toBeGreaterThanOrEqual(0.35)
    addsUp(b)
    const by = (s: string) => b.lines.find((l) => l.label.startsWith(s))
    expect(by('Isis')!.amount).toBeCloseTo(30.3, 9)
    expect(by('Freight')!.note).toMatch(/^0\.0606 CBM × CN¥580/)
    expect(by('Agent')).toBeUndefined() // off by default
    expect(by('Affiliate')).toBeUndefined()
  })

  for (const [name, cost, jd] of [['60×60', 100, true], ['60×90', 100, true], ['60×60', 100, false], ['160×60', 160, true]] as const) {
    it(`${name} at CN¥${cost}${jd ? '' : ', no JD'}: break-even, 35% and a round price all add up`, () => {
      const input = at(name, cost, jd)
      const c = myCosts(input)!
      for (const price of [myListPrice(c, 0, false)!, myListPrice(c, MY_RATES.target, false)!, 250]) {
        const b = myPriceBreakdown(price, input, c)
        expect(b.net).toBeCloseTo(myNet(price, c, false), 9)
        addsUp(b)
      }
    })
  }

  it('adds the agent fee, SST and import tax as their own lines when switched on', () => {
    const input = { ...at('80×120', 130), agentFee: true, sst: true, importTax: 0.1 }
    const c = myCosts(input)!
    const b = myPriceBreakdown(330, input, c)
    expect(b.net).toBeCloseTo(myNet(330, c, false), 9)
    addsUp(b)
    expect(b.lines.map((l) => l.label)).toEqual(expect.arrayContaining(['Agent fee 5%', 'Import duty + sales tax']))
  })
})

describe('in cents', () => {
  it('puts a rounding cent on the biggest line so the column adds up', () => {
    const b = inCents({ price: 10, net: 10 - 3.333 * 3, lines: [1, 2, 3].map(() => ({ label: 'x', amount: 3.333, kind: 'fee' as const })) })
    // The net rounds to RM0.00, so the cent the three RM3.33s leave goes on the first line.
    expect(b.net).toBe(0)
    expect(b.lines.map((l) => l.amount)).toEqual([3.34, 3.33, 3.33])
    const odd = inCents({ price: 1, net: 1 - 0.335 - 0.335, lines: [0.335, 0.335].map((amount) => ({ label: 'y', amount, kind: 'fee' as const })) })
    expect(Math.round(odd.price * 100) - odd.lines.reduce((s, l) => s + Math.round(l.amount * 100), 0)).toBe(Math.round(odd.net * 100))
  })
})
