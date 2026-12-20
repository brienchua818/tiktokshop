// @vitest-environment happy-dom
/**
 * The Whole list screen's target labels follow the market's live target
 * (Brien, 20 Dec 2026: "make the labels follow the sheet"). Singapore reads
 * RATES.target / RATES.targetLow, which the sheet's Settings tab sets; Malaysia
 * reads MY_RATES.target, so its labels follow once that comes from Settings - MY.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import ProfitList from './ProfitList'
import { DEFAULT_RATES, setRates, targetLabel, targetLabelAt, targetPrice } from './calc'
import { MY_RATES, myTargetLabel } from './calc-my'
import { findHeader, guessMapping, priceMy, priceSg, readItems, sgSettingsText, mySettingsText, toCsv, type MySettings, type SgSettings } from './list'
import { parseDelimited } from './sheet'
import { refreshRates, resetRatesForTest } from './rates'
import type { SgFields } from './Profit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// A cheap lamp (target prices under S$100) and a dear cabinet (S$100 and up), each with a selling price.
const SG_LIST = 'Product name\tUnit price (USD)\tCBM\tWeight kg\tSelling price\nLamp\t5\t0.02\t5\t19.88\nCabinet\t60\t0.05\t9\t388'
const MY_LIST = 'Product name\tCost\tWeight kg\tSelling price\nPainting\t100\t5\t60'

const SG_FIELDS = { currency: 'USD', delivery: 'jnt', freeDelivery: false, sourcingAgent: false } as SgFields
const loadSg = () => SG_FIELDS
const MY_TARGET = MY_RATES.target
const setMyTarget = (t: number) => ((MY_RATES as { target: number }).target = t)

function save(text: string) {
  localStorage.setItem('tikshop.profit.list', JSON.stringify({ name: 'Supplier list', grid: parseDelimited(text) }))
}

async function mount(market: 'sg' | 'my') {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(<ProfitList market={market} loadSg={loadSg} />))
  return el
}

/** Every label on the list: card headings, verdict tags, summary, warnings and the breakdown buttons. */
const labels = (el: HTMLElement) =>
  [...el.querySelectorAll('section[aria-label="Products"] span, [aria-label="Products"] span, [aria-label="Products"] li, section[aria-label="List summary"] p')]
    .map((n) => n.textContent ?? '')
    .join(' | ')
const card = (el: HTMLElement, name: string) => el.querySelector(`section[aria-label="${name}"]`) as HTMLElement
const headings = (sec: HTMLElement) => [...sec.querySelectorAll('.grid > div > span:first-child')].map((s) => s.textContent)
const tag = (sec: HTMLElement) => sec.querySelector('.rounded-full')?.textContent
const breakdownButtons = (sec: HTMLElement) => [...sec.querySelectorAll('[aria-label="Breakdown at"] button span:first-child')].map((s) => s.textContent)

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
  setRates(null)
  setMyTarget(MY_TARGET)
})
afterEach(() => {
  setRates(null)
  setMyTarget(MY_TARGET)
  resetRatesForTest()
  vi.unstubAllEnvs()
})

describe('target labels', () => {
  it('format the target without float noise', () => {
    expect(targetLabel()).toBe('35%')
    setRates({ target: 0.4, targetLow: 0.3 })
    expect(targetLabel()).toBe('40%/30%')
    expect(targetLabel('long')).toBe('40% (30% under S$100)')
    expect(targetLabelAt(28.88)).toBe('30%')
    expect(targetLabelAt(128)).toBe('40%')
    setRates({ target: 0.1 + 0.2, targetLow: 0.375 })
    expect(targetLabel()).toBe('30%/37.5%')
    setMyTarget(0.1 + 0.2)
    expect(myTargetLabel()).toBe('30%')
  })
})

describe('Singapore list labels follow the sheet', () => {
  it('read 35% on the built-in rates', async () => {
    save(SG_LIST)
    const el = await mount('sg')
    const lamp = card(el, 'Lamp')
    expect(headings(lamp)).toEqual(['Host even', 'Host 35%', 'Aff. even', 'Aff. 35%'])
    expect(breakdownButtons(lamp)).toContain('Host 35%')
    expect(breakdownButtons(lamp)).toContain('Affiliate 35%')
    expect(tag(card(el, 'Cabinet'))).toMatch(/^(35%\+|Under 35%|Loss)$/)
    expect(el.querySelector('section[aria-label="List summary"]')!.textContent).toContain('make 35% or more')
  })

  it('read 40% and never 35% when the sheet sets 40%', async () => {
    setRates({ target: 0.4, targetLow: 0.4 })
    save(SG_LIST)
    const el = await mount('sg')
    expect(labels(el)).not.toContain('35%')
    expect(el.textContent).not.toContain('35%')
    expect(headings(card(el, 'Lamp'))).toEqual(['Host even', 'Host 40%', 'Aff. even', 'Aff. 40%'])
    expect(headings(card(el, 'Cabinet'))).toEqual(['Host even', 'Host 40%', 'Aff. even', 'Aff. 40%'])
    expect(breakdownButtons(card(el, 'Lamp'))).toEqual(expect.arrayContaining(['Host 40%', 'Affiliate 40%']))
    expect(['40%+', 'Under 40%', 'Loss']).toContain(tag(card(el, 'Lamp')))
    expect(el.querySelector('section[aria-label="List summary"]')!.textContent).toContain('make 40% or more')
  })

  it('show each price’s own band at 40% from S$100 and 30% under', async () => {
    setRates({ target: 0.4, targetLow: 0.3 })
    save(SG_LIST)
    const el = await mount('sg')
    expect(el.textContent).not.toContain('35%')
    const lamp = card(el, 'Lamp')
    // US$5: both target prices under S$100, so both are held to 30%.
    expect(headings(lamp)).toEqual(['Host even', 'Host 30%', 'Aff. even', 'Aff. 30%'])
    // S$19.88 is under S$100: judged against 30%.
    expect(['30%+', 'Under 30%', 'Loss']).toContain(tag(lamp))
    const cab = card(el, 'Cabinet')
    expect(headings(cab)).toEqual(['Host even', 'Host 40%', 'Aff. even', 'Aff. 40%'])
    // S$388 is from S$100: judged against 40%.
    expect(['40%+', 'Under 40%', 'Loss']).toContain(tag(cab))
    expect(breakdownButtons(cab)).toEqual(expect.arrayContaining(['Host 40%', 'Affiliate 40%']))
    expect(el.querySelector('section[aria-label="List summary"]')!.textContent).toContain('make their target (40%, 30% under S$100)')
  })

  it('re-label when the sheet’s rates arrive after the first paint', async () => {
    vi.stubEnv('VITE_APPS_SCRIPT_URL', 'https://script.google.com/macros/s/AAA/exec')
    save(SG_LIST)
    const el = await mount('sg')
    expect(headings(card(el, 'Lamp'))).toEqual(['Host even', 'Host 35%', 'Aff. even', 'Aff. 35%'])
    const reply = { rates: { ...DEFAULT_RATES, target: 0.4, targetLow: 0.4 }, asOf: '2026-12-20T01:00:00.000Z', source: 'sheet', warnings: [] }
    await act(async () => {
      await refreshRates((async () => new Response(JSON.stringify(reply), { status: 200 })) as unknown as typeof fetch)
    })
    expect(headings(card(el, 'Lamp'))).toEqual(['Host even', 'Host 40%', 'Aff. even', 'Aff. 40%'])
    expect(el.textContent).not.toContain('35%')
  })
})

describe('Malaysia list labels follow MY_RATES.target', () => {
  it('read 35% today, and 40% when the target is 40%', async () => {
    save(MY_LIST)
    let el = await mount('my')
    expect(headings(card(el, 'Painting'))).toEqual(['Break-even', '35% net profit'])
    expect(breakdownButtons(card(el, 'Painting'))).toContain('35% price')
    expect(['35%+', 'Under 35%', 'Loss']).toContain(tag(card(el, 'Painting')))

    document.body.innerHTML = ''
    setMyTarget(0.4)
    el = await mount('my')
    expect(el.textContent).not.toContain('35%')
    expect(headings(card(el, 'Painting'))).toEqual(['Break-even', '40% net profit'])
    expect(breakdownButtons(card(el, 'Painting'))).toContain('40% price')
    expect(['40%+', 'Under 40%', 'Loss']).toContain(tag(card(el, 'Painting')))
    expect(el.querySelector('section[aria-label="List summary"]')!.textContent).toContain('make 40% or more')
  })
})

describe('the downloaded sheet’s headings follow the target', () => {
  const sg: SgSettings = { currency: 'USD', delivery: 'jnt', freeDelivery: false, agentFee: false }
  const grid = parseDelimited(SG_LIST)
  const h = findHeader(grid)!
  const sgRows = () => readItems(grid, h, guessMapping(h.labels), 'cm').items.map((i) => priceSg(i, sg))

  it('Singapore CSV: 35%, 40%, then 40%/30% with the bands spelled out under the table', () => {
    expect(toCsv(h, sgRows(), 'S$', sgSettingsText(sg)).split('\r\n')[0]).toContain('We host 35% price (S$),Affiliate break-even (S$),Affiliate 35% price (S$)')
    setRates({ target: 0.4, targetLow: 0.4 })
    let csv = toCsv(h, sgRows(), 'S$', sgSettingsText(sg))
    expect(csv.split('\r\n')[0]).toContain('We host 40% price (S$),Affiliate break-even (S$),Affiliate 40% price (S$)')
    expect(csv).not.toContain('35%')
    setRates({ target: 0.4, targetLow: 0.3 })
    csv = toCsv(h, sgRows(), 'S$', sgSettingsText(sg))
    expect(csv.split('\r\n')[0]).toContain('We host 40%/30% price (S$),Affiliate break-even (S$),Affiliate 40%/30% price (S$)')
    expect(csv).toContain('Target net margin 40% (30% under S$100); affiliate 17%;')
    expect(csv).not.toContain('35%')
    // The prices in those columns are the ones each band gives.
    expect(sgRows()[1]!.host).toBe(targetPrice(sgRows()[1]!.cost!, false))
  })

  it('Malaysia CSV: the target price column reads MY_RATES.target', () => {
    const my: MySettings = {
      currency: 'CNY', agentFee: true, myrPerSgd: 3.19, kg: 5, zone: 'west', freeShipping: false, shippingOverride: null, freightOverride: null,
      warehouse: null, carton: 2, returns: null, bxp: false, agency: null, affiliateRate: 0.17, importTax: 0, importDuty: 0,
    }
    const g = parseDelimited(MY_LIST)
    const mh = findHeader(g)!
    const rows = () => readItems(g, mh, guessMapping(mh.labels), 'cm').items.map((i) => priceMy(i, my))
    expect(toCsv(mh, rows(), 'RM', mySettingsText(my), true).split('\r\n')[0]).toContain('Break-even (RM),35% price (RM),Net at your price (RM)')
    setMyTarget(0.4)
    const csv = toCsv(mh, rows(), 'RM', mySettingsText(my), true)
    expect(csv.split('\r\n')[0]).toContain('Break-even (RM),40% price (RM),Net at your price (RM)')
    expect(csv).toContain('Target net margin 40%')
    expect(csv).not.toContain('35%')
  })

  it('the "No price reaches" warning names the target', () => {
    // A target no price can reach: fees plus 99% leave nothing.
    setRates({ target: 0.99, targetLow: 0.99 })
    expect(sgRows()[0]!.flags.map((f) => f.text)).toContain('No price reaches 99%')
    setRates({ target: 0.99, targetLow: 0.98 })
    expect(sgRows()[0]!.flags.map((f) => f.text)).toContain('No price reaches 99%/98%')
  })
})
