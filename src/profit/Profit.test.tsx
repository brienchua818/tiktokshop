// @vitest-environment happy-dom
/** The Profit tab: renders the sheet's prices, and the free-delivery switch really removes delivery (1 Dec 2026). */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import Profit from './Profit'
import { loadMyOverrides } from './my-rates'
import { MY_DEFAULTS, setMyRates } from './calc-my'
import { DEFAULT_RATES, setRates } from './calc'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function mount() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(<Profit />))
  return el
}
/** The sheet's QUICK PRICE adds the 5% agent; the tab adds it only with the switch on (Brien, 13 Dec). */
const withAgent = (fields: Record<string, unknown> = {}) =>
  localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { ...fields, sourcingAgent: true } }))
// Matches a button's visible text, or its full name where it shows a short one (the SG/MY and One/List switches).
const button = (el: HTMLElement, text: RegExp) =>
  [...el.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '') || text.test(b.getAttribute('aria-label') ?? ''))!

describe('Profit tab', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('opens with the agent fee off: US$5 costs S$10.55, not the sheet’s S$10.87 (Brien, 13 Dec)', async () => {
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('Supplier cost · US$1 = S$1.3')
    expect(el.textContent).toContain('S$10.55')
    expect(el.textContent).not.toContain('S$10.87')
    expect(button(el, /Host · 35% net/).textContent).toContain('S$28.88')
    expect(button(el, /Affiliate · 35% net/).textContent).toContain('S$51.88')
  })

  it('with the agent fee on, opens on the sheet’s numbers for US$5, 0.02 CBM, 5 kg, J&T', async () => {
    withAgent()
    const el = await mount()
    const text = el.textContent ?? ''
    expect(text).toContain('S$10.87') // cost to cover, as QUICK PRICE shows
    expect(button(el, /Host · 35% net/).textContent).toContain('S$28.88')
    expect(button(el, /Affiliate · 35% net/).textContent).toContain('S$52.88')
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('28.88')
  })

  it('has a closed line-by-line breakdown whose lines add up to the net', async () => {
    withAgent()
    const el = await mount()
    const card = el.querySelector('section[aria-label="Where every dollar goes"]')!
    const details = card.querySelector('details')!
    expect(details.open).toBe(false)
    const text = card.textContent ?? ''
    for (const line of ['Output GST 9%', 'TikTok commission 7.085%', 'LIVE Xtra 3.27%', 'Transaction fee 3.27%', 'BXP cashback 5.45%', 'Product', 'Agent fee 5%', 'Freight', 'Delivery'])
      expect(text).toContain(line)
    expect(text).toContain('US$5 × 1.3')
    // At S$28.88, we host: every line in cents, and the net row is the price less all of them.
    const cents = [...card.querySelectorAll('details .tabular-nums.text-right')]
      .map((n) => n.textContent ?? '')
      .filter((t) => t.includes('S$'))
      .map((t) => Math.round(parseFloat(t.replace(/[^\d.-]/g, '')) * 100))
    const [price, ...rest] = cents
    const net = rest.pop()!
    expect(price).toBe(2888)
    expect(price! + rest.reduce((a, b) => a + b, 0)).toBe(net)
  })

  it('takes delivery out of the cost when delivery is free', async () => {
    withAgent()
    const el = await mount()
    const toggle = button(el, /Free delivery/)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => toggle.click())
    expect(button(el, /Free delivery/).getAttribute('aria-pressed')).toBe('true')
    // S$10.87 less the S$2.87 J&T fee.
    expect(el.textContent).toContain('S$8.00')
    expect(el.textContent).toContain('Delivery we pay (free delivery)')
  })

  it('converts a CNY supplier cost at S$1 = CN¥5.15 (Brien, 21 Dec), opening on a remembered CNY', async () => {
    withAgent({ cost: '51.5', currency: 'CNY' })
    const el = await mount()
    const group = el.querySelector('[role="group"][aria-label="Currency"]')!
    expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['USD', 'SGD', 'CNY'])
    expect(button(el, /^CNY$/).getAttribute('aria-pressed')).toBe('true')
    // CN¥51.50 = S$10.00, plus the 5% agent.
    expect(el.textContent).toContain('Cost + 5% agent · S$1 = CN¥5.15')
    expect(el.textContent).toContain('S$10.50')
    await act(async () => button(el, /^SGD$/).click())
    // S$51.50 + 5% agent: the same figure, now in dollars, so it moves.
    expect(el.textContent).toContain('S$54.08')
  })

  it('switches the 5% agent fee on and off again (Brien, 13 Dec)', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'SGD' } }))
    const el = await mount()
    const toggle = () => button(el, /5% agent fee/)
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('S$52.00')
    expect(el.textContent).not.toContain('S$54.60')
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).toContain('Cost + 5% agent')
    // S$52 + 5%.
    expect(el.textContent).toContain('S$54.60')
    expect(JSON.parse(localStorage.getItem('tikshop.profit')!).fields.sourcingAgent).toBe(true)
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).not.toContain('S$54.60')
  })

  it('ignores the 12 Dec agentFee key, saved true while on was the default, and stops saving it', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '52', currency: 'SGD', agentFee: true } }))
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).not.toContain('S$54.60')
    expect(JSON.parse(localStorage.getItem('tikshop.profit')!).fields).not.toHaveProperty('agentFee')
  })

  it('opens with the agent fee on when that was the last choice on this phone', async () => {
    withAgent({ cost: '52', currency: 'SGD' })
    const el = await mount()
    expect(button(el, /5% agent fee/).getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).toContain('S$54.60')
  })

  it('a stored currency this version does not offer opens on the default, not on S$', async () => {
    localStorage.setItem('tikshop.profit', JSON.stringify({ fields: { cost: '5', currency: 'EUR' } }))
    const el = await mount()
    expect(button(el, /^USD$/).getAttribute('aria-pressed')).toBe('true')
  })

  it('moves the price when a jump button is pressed', async () => {
    withAgent()
    const el = await mount()
    await act(async () => button(el, /Affiliate · break-even/).click())
    expect((el.querySelector('input[aria-label="Selling price in S$"]') as HTMLInputElement).value).toBe('19.88')
  })

  it('lays the four price buttons out as host row then affiliate row, break-even left', async () => {
    const el = await mount()
    const grid = [...el.querySelectorAll('button')].filter((b) => / · (break-even|35% net)/.test(b.textContent ?? ''))
    expect(grid.map((b) => b.querySelector('span')?.textContent)).toEqual([
      'Host · break-even',
      'Host · 35% net profit',
      'Affiliate · break-even',
      'Affiliate · 35% net profit',
    ])
    expect(grid[0]?.parentElement?.className).toContain('grid-cols-2')
  })

  it('clears a field with its × button and keeps the keyboard there', async () => {
    const el = await mount()
    const cost = el.querySelector('input[aria-label="Supplier cost per unit"]') as HTMLInputElement
    expect(cost.value).toBe('5')
    await act(async () => (el.querySelector('button[aria-label="Clear supplier cost per unit"]') as HTMLButtonElement).click())
    const after = el.querySelector('input[aria-label="Supplier cost per unit"]') as HTMLInputElement
    expect(after.value).toBe('')
    expect(document.activeElement).toBe(after)
    expect(el.querySelector('button[aria-label="Clear supplier cost per unit"]')).toBeNull()
    expect(el.textContent).toContain('Type a supplier cost')
  })

  it('shows each seller’s net margin as a ring with the figure inside', async () => {
    withAgent()
    const el = await mount()
    const rings = [...el.querySelectorAll('[role="img"][aria-label^="Net margin"]')]
    expect(rings).toHaveLength(2)
    // US$5 default at the S$28.88 target: we host makes 35.0%, an affiliate 18.0% (sheet QUICK PRICE).
    expect(rings[0]!.getAttribute('aria-label')).toBe('Net margin 35.0%, target 35.0%')
    expect(rings[0]!.textContent).toContain('35.0%')
    expect(rings[1]!.textContent).toContain('18.0%')
  })
})

describe('Profit tab: where the rates came from (19 Dec 2026)', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('says the rates are the sheet’s, with the time, and flags built-in ones; a new fx reprices the tab', async () => {
    const { resetRatesForTest, refreshRates } = await import('./rates')
    const { vi } = await import('vitest')
    resetRatesForTest()
    const el = await mount()
    const line = () => el.querySelector('[aria-label="Rates source"]')!
    expect(line().getAttribute('data-rates-source')).toBe('builtin')
    expect(line().textContent).toContain('Built-in rates')
    const before = el.textContent
    vi.stubEnv('VITE_APPS_SCRIPT_URL', 'https://script.google.com/macros/s/AAA/exec')
    const { DEFAULT_RATES } = await import('./calc')
    expect(el.textContent).toContain('Target: 35% net')
    const reply = { rates: { ...DEFAULT_RATES, fx: 1.4, agent: 0.06, target: 0.4, targetLow: 0.3 }, asOf: '2026-12-19T09:30:00.000Z', source: 'sheet', warnings: [] }
    const impl = (async () => new Response(JSON.stringify(reply))) as unknown as typeof fetch
    await act(async () => {
      await refreshRates(impl)
    })
    expect(line().getAttribute('data-rates-source')).toBe('sheet')
    expect(line().textContent).toBe('Rates from the Profit Calculator sheet · updated 19 Dec, 17:30')
    expect(el.textContent).toContain('US$1 = S$1.4')
    // The labels beside the figures follow the sheet too (no fixed 5% or 35%).
    expect(el.textContent).toContain('Target: 40% net profit (30% under S$100)')
    expect(el.textContent).not.toContain('Target: 35% net')
    expect(el.textContent).not.toContain('5% agent')
    expect(el.textContent).toContain('6% agent fee')
    expect(el.textContent).not.toBe(before)
    resetRatesForTest()
    vi.unstubAllEnvs()
  })
})

/** Sets a React-controlled input's value the way a keyboard would. */
async function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Profit tab, Malaysia (Sinaran Kayangan)', () => {
  // Prices here were read off QUICK PRICE - MY at freight CN¥580 per CBM, RM3.19 and CN¥5.2 per S$ (to 20 Dec 2026), so they keep those rates.
  beforeEach(() => {
    localStorage.clear()
    setMyRates({ ...MY_DEFAULTS, freightCnyPerCbm: 580, myrPerSgd: 3.19 })
    setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 })
    loadMyOverrides()
    document.body.innerHTML = ''
  })
  afterEach(() => setRates(null))

  it('puts the currency on the same row as the supplier cost, in both markets (Brien, 14 Dec)', async () => {
    const el = await mount()
    const row = (label: string) => {
      const input = el.querySelector(`input[aria-label="${label}"]`)!
      const group = el.querySelector('[role="group"][aria-label="Currency"]')!
      return input.closest('.grid') === group.parentElement!.parentElement
    }
    expect(row('Supplier cost per unit')).toBe(true)
    await act(async () => button(el, /Malaysia/).click())
    expect(row('Supplier cost per item')).toBe(true)
  })

  it('picks the market and the view with two small switches on one line', async () => {
    const el = await mount()
    const market = el.querySelector('[role="group"][aria-label="Market"]')!
    const view = el.querySelector('[role="group"][aria-label="Work out"]')!
    expect(market.parentElement).toBe(view.parentElement) // one line, not two rows
    expect([...market.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['SG', 'MY'])
    expect([...view.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['One', 'List'])
    expect(market.querySelector('button[aria-label="Malaysia · Sinaran Kayangan"]')).not.toBeNull()
    await act(async () => (view.querySelector('button[aria-label="Whole list"]') as HTMLButtonElement).click())
    expect(view.querySelector('button[aria-label="Whole list"]')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('opens on Singapore and switches to ringgit prices for a painting', async () => {
    const el = await mount()
    expect(button(el, /^Singapore$/).getAttribute('aria-pressed')).toBe('true')
    await act(async () => button(el, /Malaysia/).click())
    expect(el.querySelector('input[aria-label="Selling price in S$"]')).toBeNull()
    const weight = el.querySelector('input[aria-label="Packed weight in kg"]') as HTMLInputElement
    expect(weight.value).toBe('5') // Brien: 5 kg as the default shipping weight
    expect(button(el, /sourcing agent fee/).getAttribute('aria-pressed')).toBe('false') // Brien, 13 Dec: off by default
    await typeInto(el.querySelector('input[aria-label="Supplier cost per item"]') as HTMLInputElement, '100')
    // CN¥100 (no sourcing agent fee by default), 60 × 60 painting (5 kg carton), Peninsular, buyer pays shipping,
    // JD as billed in November with the 10% peak surcharge, carton and padding RM4.84, freight CN¥580 per CBM of
    // carton (RM8.33), no SST (Brien: "We don't pay sst"), Isis 10% on every sale:
    // RM78.42 / (1 − 13% − 3.5% − 10% − 35%) = RM203.69. See calc-my.test.ts for the working.
    expect(button(el, /^60×60$/).getAttribute('aria-pressed')).toBe('true')
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM204')
    expect((el.querySelector('input[aria-label="Selling price in RM"]') as HTMLInputElement).value).toBe('204')
    // No affiliate picked: one price per item, Isis's cut in it, and no affiliate card.
    expect(button(el, /^None$/).getAttribute('aria-pressed')).toBe('true')
    expect(el.querySelector('section[aria-label^="If a"]')).toBeNull()
    expect(el.querySelector('section[aria-label="Net profit after Isis"]')!.textContent).toContain('35.')
    // The choice of market is remembered on this device.
    expect(localStorage.getItem('tikshop.profit.market')).toBe('my')
  })

  it('folds the Malaysia settings into short groups that show their values when closed (Brien, 13 Dec)', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per item"]') as HTMLInputElement, '130')
    const card = el.querySelector('section[aria-label="What one item costs"]')!
    const folds = [...card.querySelectorAll('details')].map((d) => d.querySelector('summary')!.textContent ?? '')
    expect(folds).toHaveLength(4)
    expect(folds[0]).toContain('Shipping')
    expect(folds[0]).toContain('Peninsular')
    expect(folds[1]).toContain('Isis 10%')
    expect(folds[1]).toContain('SST off')
    expect(folds[2]).toContain('JD warehouse')
    expect(folds[3]).toContain('CN¥580 per CBM')
    expect([...card.querySelectorAll('details')].every((d) => !d.open)).toBe(true)
    // The size presets (six paintings and Custom) wrap onto two rows instead of seven cut-off columns.
    const sizes = card.querySelector('[role="group"][aria-label="Size preset (optional)"]') as HTMLElement
    expect(sizes.style.gridTemplateColumns).toContain('repeat(4')
    // What one painting must cover shows under the price and at the foot of the card.
    expect(card.textContent).toContain('Cost to cover')
    expect(el.querySelector('section[aria-label="Selling price in ringgit"]')!.textContent).toContain('Cost to cover')
    // The result carries the same margin ring as Singapore.
    expect(el.querySelector('section[aria-label="Net profit after Isis"] [role="img"]')!.getAttribute('aria-label')).toContain('target 35.0%')
  })

  it('Isis takes 10% by default, and JD off drops its fees', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per item"]') as HTMLInputElement, '100')
    const isis = el.querySelector('input[aria-label="Isis commission in percent"]') as HTMLInputElement
    expect(isis.value).toBe('10')
    expect(el.textContent).toContain('Isis 10%')
    // The breakdown sits behind a tap, closed, and lists Isis's cut at the RM204 price.
    const card = el.querySelector('section[aria-label="Where the ringgit goes"]')!
    const details = card.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')!.textContent).toContain('Show breakdown')
    expect(card.textContent).toContain('Isis 10%-RM20.40')
    expect(card.textContent).toContain('Net profitRM71.52')
    // Turning JD off takes out its RM2.95: RM75.47 / 38.5% = RM196.03.
    await act(async () => button(el, /JD warehouse/).click())
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM197')
    // Isis at 0%: RM75.47 / 48.5% = RM155.61.
    await typeInto(isis, '0')
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM156')
  })

  it('the Isis agency switch takes the 10% off and back on, keeping the typed % (fix, 19 Dec)', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per item"]') as HTMLInputElement, '100')
    const sw = () => button(el, /Isis agency/)
    expect(sw().getAttribute('aria-pressed')).toBe('true')
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM204')
    await act(async () => sw().click())
    expect(sw().getAttribute('aria-pressed')).toBe('false')
    // No Isis: RM78.42 / (1 - 13% - 3.5% - 35%) = RM161.69.
    expect(button(el, /^35% net profit/).textContent).toContain('RM162')
    expect(el.textContent).toContain('Isis off')
    // Its % box hides while Isis is off (it would change nothing), and the labels drop "after Isis".
    expect(el.querySelector('input[aria-label="Isis commission in percent"]')).toBeNull()
    expect(button(el, /^35% net profitRM/).textContent).not.toContain('after Isis')
    expect(JSON.parse(localStorage.getItem('tikshop.profit.my')!).fields.agencyOn).toBe(false)
    await act(async () => sw().click())
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM204')
    expect((el.querySelector('input[aria-label="Isis commission in percent"]') as HTMLInputElement).value).toBe('10')
  })

  it('a size preset fills in its carton sides and the size JD stores it at; its carton price follows the sheet', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per item"]') as HTMLInputElement, '100')
    await act(async () => button(el, /^60×90$/).click())
    const val = (label: string) => (el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement).value
    const carton = el.querySelector('input[aria-label="Carton and padding per item in RM"]') as HTMLInputElement
    expect([carton.value, carton.placeholder]).toEqual(['', '6.12'])
    expect(val('Carton length in cm')).toBe('92.5')
    expect(val('Stored item length in cm')).toBe('91')
    // The 92.5 × 62.5 × 6 cm carton bills as 7 kg: RM84.07 / 38.5% = RM218.36.
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM219')
  })

  it('opens with no SST and no import tax, and both can be turned on', async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    await typeInto(el.querySelector('input[aria-label="Supplier cost per item"]') as HTMLInputElement, '100')
    const tax = el.querySelector('input[aria-label="Malaysian sales tax at import in percent"]') as HTMLInputElement
    expect(tax.value).toBe('0')
    expect(el.textContent).not.toContain('Import duty + sales tax')
    expect(button(el, /Malaysian SST/).textContent).toContain('not paid')
    // SST on: TikTok's fees with 8%, 6% on shipping, JD and the carton: RM79.73 / 37.18% = RM214.43.
    await act(async () => button(el, /Malaysian SST/).click())
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM215')
    // Plus 10% sales tax at import on the RM58.43 painting and RM8.33 freight: RM86.69 / 37.18% = RM233.18.
    await typeInto(tax, '10')
    expect(el.textContent).toContain('Import duty + sales tax')
    expect(button(el, /35% net profit after Isis/).textContent).toContain('RM234')
  })
})

describe('Profit tab, Malaysia: usable on the phone (20 Dec 2026)', () => {
  // Prices here were read off QUICK PRICE - MY at freight CN¥580 per CBM, RM3.19 and CN¥5.2 per S$ (to 20 Dec 2026), so they keep those rates.
  beforeEach(() => {
    localStorage.clear()
    setMyRates({ ...MY_DEFAULTS, freightCnyPerCbm: 580, myrPerSgd: 3.19 })
    setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 })
    loadMyOverrides()
    document.body.innerHTML = ''
  })
  afterEach(() => setRates(null))
  const q = (el: HTMLElement, label: string) => el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
  const openMy = async () => {
    const el = await mount()
    await act(async () => button(el, /Malaysia/).click())
    return el
  }

  it('T1 on screen: CNY 120, TAP picked, matches QUICK PRICE - MY to the cent', async () => {
    const el = await openMy()
    await typeInto(q(el, 'Supplier cost per item'), '120')
    await act(async () => button(el, /^TAP$/).click())
    expect(button(el, /^Break-even/).textContent).toContain('RM124')
    expect(button(el, /^35% net profit after Isis/).textContent).toContain('RM236')
    expect(button(el, /^TAP · break-even/).textContent).toContain('RM161')
    expect(button(el, /^TAP · 35% net profit/).textContent).toContain('RM422')
    expect(el.querySelector('section[aria-label="Net profit after Isis"]')!.textContent).toContain('RM82.77')
    expect(el.textContent).toContain('RM90.69') // cost to cover
    await act(async () => button(el, /^TAP · 35% net profit/).click())
    expect(q(el, 'Selling price in RM').value).toBe('422')
    expect(el.querySelector('section[aria-label="If a TAP sells (17%)"]')!.textContent).toContain('RM147.74')
  })

  it('a new selling price can be typed straight over the target price (B1), and stays when a rate changes', async () => {
    const el = await openMy()
    await typeInto(q(el, 'Supplier cost per item'), '120')
    const box = q(el, 'Selling price in RM')
    expect(box.value).toBe('236')
    // Tapping the box clears the target price to type (it stays as the hint).
    await act(async () => box.focus())
    expect([box.value, box.placeholder]).toEqual(['', '236'])
    await typeInto(box, '199')
    expect(box.value).toBe('199')
    const host = () => el.querySelector('section[aria-label="Net profit after Isis"]')!.textContent ?? ''
    expect(host()).not.toContain('73.5%')
    // RM199 with Isis 10%: under the 35% mark.
    expect(host()).toContain('Under target')
    // A what-if at that price: a different carton price keeps RM199.
    await typeInto(q(el, 'Carton and padding per item in RM'), '10')
    expect(q(el, 'Selling price in RM').value).toBe('199')
    expect(JSON.parse(localStorage.getItem('tikshop.profit.my')!).price).toBe(199)
    // Emptied and left: back to the target price, never a stale result.
    await act(async () => q(el, 'Selling price in RM').focus())
    await typeInto(q(el, 'Selling price in RM'), '')
    await act(async () => q(el, 'Selling price in RM').blur())
    const target = () => button(el, /^35% net profit after Isis/).textContent!.split('RM')[1]
    expect(q(el, 'Selling price in RM').value).toBe(target())
    // A new cost is a new item: back to its target price.
    await typeInto(q(el, 'Selling price in RM'), '500')
    await typeInto(q(el, 'Supplier cost per item'), '100')
    expect(q(el, 'Selling price in RM').value).toBe(target())
    expect(target()).not.toBe('500')
  })

  it('Adjust rates: prefilled from Settings - MY, an edit is marked with a badge and resets', async () => {
    const el = await openMy()
    await typeInto(q(el, 'Supplier cost per item'), '120')
    const panel = el.querySelector('section[aria-label="Adjust rates"]')!
    expect(panel.querySelector('details')!.open).toBe(false)
    const storage = q(el, 'Storage per CBM a day (adjust rates)')
    expect(storage.value).toBe('1.2')
    expect(q(el, 'Platform support fee RM (adjust rates)').value).toBe('0.54')
    expect(q(el, 'Target net margin % (adjust rates)').value).toBe('35')
    expect(q(el, '140×70 (adjust rates)').value).toBe('10.36')
    expect(el.querySelector('[data-testid="my-edited-badge"]')).toBeNull()
    await typeInto(storage, '3')
    await typeInto(q(el, 'Target net margin % (adjust rates)'), '30')
    expect(el.querySelector('[data-testid="my-edited-badge"]')!.textContent).toContain('2 rates changed from the Sheet')
    expect(el.querySelector('[data-rate="jdStoragePerCbmDay"]')!.getAttribute('data-edited')).toBe('true')
    // The labels follow the target in force.
    expect(button(el, /^30% net profit after Isis/)).toBeTruthy()
    await act(async () => button(el, /^Reset Target net margin % \(adjust rates\) to Settings - MY$/).click())
    expect(el.querySelector('[data-testid="my-edited-badge"]')!.textContent).toContain('1 rate changed')
    await act(async () => button(el, /^Reset all to Settings - MY$/).click())
    expect(el.querySelector('[data-testid="my-edited-badge"]')).toBeNull()
    expect(button(el, /^35% net profit after Isis/).textContent).toContain('RM236')
  })

  it('prices a storage box with its own sides, weight and carton: Custom, no painting preset needed', async () => {
    const el = await openMy()
    await act(async () => button(el, /^Custom$/).click())
    expect(q(el, 'Carton length in cm').value).toBe('')
    await typeInto(q(el, 'Supplier cost per item'), '30')
    for (const [k, v] of [['length', '40'], ['width', '30'], ['height', '25']]) await typeInto(q(el, `Carton ${k} in cm`), v!)
    await typeInto(q(el, 'Packed weight in kg'), '2')
    await typeInto(q(el, 'Carton and padding per item in RM'), '3.50')
    expect(button(el, /^Custom$/).getAttribute('aria-pressed')).toBe('true')
    expect(el.textContent).not.toMatch(/painting size|Pick a painting/i)
    expect(el.textContent).toContain('Size weight 6.0 kg')
    expect(el.querySelector('section[aria-label="Net profit after Isis"]')!.textContent).toContain('OK to sell')
  })
})

describe('Profit tab, whole list', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
  })

  it('reads pasted cells and prices every row with the Singapore settings', async () => {
    withAgent()
    const el = await mount()
    await act(async () => button(el, /^Whole list$/).click())
    expect(localStorage.getItem('tikshop.profit.view')).toBe('list')
    await act(async () => button(el, /^Paste cells$/).click())
    const area = el.querySelector('textarea[aria-label="Cells pasted from Google Sheets or Excel"]') as HTMLTextAreaElement
    await typeInto(area, 'Product name\tUnit price (USD)\tCBM\tWeight kg\nLamp\t5\t0.02\t5\nNo cost here\t\t0.02\t5')
    await act(async () => button(el, /Read the pasted cells/).click())
    const lamp = el.querySelector('section[aria-label="Lamp"]')!
    // US$5, 0.02 CBM, 5 kg, J&T: the one-item tab's own opening numbers.
    expect(lamp.textContent).toContain('S$10.87')
    expect(lamp.textContent).toContain('S$28.88')
    expect(lamp.textContent).toContain('S$52.88')
    expect(el.querySelector('section[aria-label="No cost here"]')!.textContent).toContain('No cost')
    expect(el.textContent).toContain('Download CSV')
    // Each product has its own breakdown, at whichever of its prices is picked.
    expect(lamp.querySelector('details summary')!.textContent).toContain('Show breakdown')
    expect(lamp.querySelector('details')!.textContent).not.toContain('Affiliate 17%')
    await act(async () => button(lamp as HTMLElement, /^Affiliate 35%/).click())
    expect(button(lamp as HTMLElement, /^Affiliate 35%/).getAttribute('aria-pressed')).toBe('true')
    expect(lamp.querySelector('details')!.textContent).toContain('Affiliate 17%')
    expect(lamp.querySelector('details')!.textContent).toContain('Selling priceS$52.88')
  })
})
