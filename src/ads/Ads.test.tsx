// @vitest-environment happy-dom
/**
 * The Ads screen against the mock: every change asks first, in absolute
 * values; a big budget change asks twice; the shop cap refuses; on/off goes
 * through a confirm; a lost write reads "not sure", never "failed"; and every
 * change lands in the log with who, old and new.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import Ads from './Ads'
import { MockAds } from './mock'
import { clearChangeLog, changeLog } from './dashboard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BRIEN = { name: 'Brien Chua', email: 'owner@example.com', admin: true }
let root: Root | null = null
let el: HTMLDivElement

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

async function mount(mock: MockAds, user: { name?: string; admin?: boolean } = BRIEN) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<Ads user={user} source={mock} />))
  await settle()
}

const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
const byText = (text: string | RegExp, scope: ParentNode = document) => {
  const b = buttons(scope).find((x) => (typeof text === 'string' ? x.textContent?.trim() === text : text.test(x.textContent ?? '')))
  if (!b) throw new Error(`no button "${text}" in: ${buttons(scope).map((x) => x.textContent?.trim()).join(' | ')}`)
  return b
}
const byLabel = (label: string | RegExp) => {
  const b = buttons().find((x) => {
    const l = x.getAttribute('aria-label') ?? ''
    return typeof label === 'string' ? l === label : label.test(l)
  })
  if (!b) throw new Error(`no button labelled ${label}`)
  return b
}
const click = async (b: HTMLElement) => {
  await act(async () => b.click())
  await settle()
}
const dialog = () => document.querySelector('[role="dialog"]')
async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const budgetOf = async (mock: MockAds, id: string) => (await mock.campaigns('mock-adv-hz')).find((c) => c.campaign_id === id)!

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tikshop.ads', JSON.stringify({ shop: 'HZ', range: '7d' }))
  clearChangeLog()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

describe('the Ads screen', () => {
  it('says it is test data, and labels ROAS and contribution honestly', async () => {
    await mount(new MockAds())
    expect(el.textContent).toContain('Prototype — test data, not your real ads.')
    expect(el.textContent).toContain('ROAS (TikTok calls this ROI)')
    expect(el.textContent).toContain('Share of sales from GMV Max products (includes organic sales of promoted products)')
    expect(el.textContent).toContain('Profit ROI')
    expect(el.textContent).toMatch(/Lasts about \d+ days? at current spend/)
    expect(el.textContent).toMatch(/Last checked/)
  })

  it('changes a budget only after a confirm that says old and new, then logs it', async () => {
    const mock = new MockAds()
    await mount(mock)
    await click(byLabel('Open HOUZE · All products'))
    const input = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Daily budget in S$"]')!
    await type(input, '80')
    await click(byText('Review change', dialog()!))
    expect(dialog()!.textContent).toContain('Change HZ budget from S$50 to S$80/day?')
    expect((await budgetOf(mock, 'mock-hz-product')).budget).toBe(50) // nothing sent yet
    await click(byText('Yes, change it', dialog()!))
    expect((await budgetOf(mock, 'mock-hz-product')).budget).toBe(80)
    expect(dialog()!.textContent).toContain('Done: TikTok now shows S$80/day.')
    expect(changeLog()[0]).toMatchObject({ who: 'Brien Chua', shop: 'HZ', change: { field: 'budget', from: 50, to: 80 }, outcome: 'confirmed' })
    await click(byText('Done', dialog()!))
    expect(el.textContent).toContain('budget S$50 → S$80/day')
  })

  it('asks a second time for a change over S$50, and sends nothing until then', async () => {
    const mock = new MockAds()
    await mount(mock)
    await click(byLabel('Open HOUZE · All products'))
    await type(dialog()!.querySelector<HTMLInputElement>('input[aria-label="Daily budget in S$"]')!, '110')
    await click(byText('Review change', dialog()!))
    await click(byText('Yes, change it', dialog()!))
    expect(dialog()!.textContent).toMatch(/A big change: S\$60 a day more/)
    expect((await budgetOf(mock, 'mock-hz-product')).budget).toBe(50)
    await click(byText('Yes, I’m sure', dialog()!))
    expect((await budgetOf(mock, 'mock-hz-product')).budget).toBe(110)
  })

  it('refuses a budget that would take the shop past S$200/day', async () => {
    const mock = new MockAds()
    await mount(mock)
    await click(byLabel('Open HOUZE · All products'))
    // HOUZE's other ON campaign budgets S$60, so S$141 makes S$201.
    await type(dialog()!.querySelector<HTMLInputElement>('input[aria-label="Daily budget in S$"]')!, '141')
    expect(dialog()!.textContent).toMatch(/S\$201\/day together, over this app.s S\$200\/day limit/)
    expect(byText('Review change', dialog()!).disabled).toBe(true)
  })

  it('offers TikTok’s recommended budget', async () => {
    await mount(new MockAds())
    await click(byLabel('Open HOUZE · All products'))
    await click(byText(/TikTok recommends S\$80\/day/, dialog()!))
    expect(dialog()!.querySelector<HTMLInputElement>('input[aria-label="Daily budget in S$"]')!.value).toBe('80')
  })

  it('turns a campaign off only through its confirm, and Cancel changes nothing', async () => {
    const mock = new MockAds()
    await mount(mock)
    const sw = byLabel('HOUZE · Factory LIVE: on')
    expect(sw.getAttribute('aria-pressed')).toBe('true')
    await click(sw)
    expect(dialog()!.textContent).toContain('Turn off this HZ campaign?')
    await click(byText('Cancel', dialog()!))
    expect(dialog()).toBeNull()
    expect((await budgetOf(mock, 'mock-hz-live')).operation_status).toBe('ENABLE')

    await click(byLabel('HOUZE · Factory LIVE: on'))
    await click(byText('Yes, turn off', dialog()!))
    expect((await budgetOf(mock, 'mock-hz-live')).operation_status).toBe('DISABLE')
    expect(changeLog()[0]).toMatchObject({ change: { field: 'status', from: 'ENABLE', to: 'DISABLE' }, outcome: 'confirmed' })
    await click(byText('Done', dialog()!))
    expect(byLabel('HOUZE · Factory LIVE: off').getAttribute('aria-pressed')).toBe('false')
  })

  it('a write that does not show on the read-back is "not sure", with Check again', async () => {
    const mock = new MockAds({ dropWrites: true })
    await mount(mock)
    await click(byLabel('HOUZE · Factory LIVE: on'))
    await click(byText('Yes, turn off', dialog()!))
    expect(dialog()!.textContent).toContain('Not sure it went through')
    expect(dialog()!.textContent).not.toMatch(/failed/i)
    expect(changeLog()[0]!.outcome).toBe('unsure')
    mock.dropWrites = false
    await mock.setStatus('mock-adv-hz', 'mock-hz-live', 'DISABLE') // it had landed after all
    await click(byText('Check again', dialog()!))
    expect(dialog()!.textContent).toContain('Done: TikTok now shows it off.')
    expect(changeLog()[0]!.outcome).toBe('confirmed')
  })

  it('shows no switches that work, and no Top up, to someone who may not control ads', async () => {
    await mount(new MockAds(), { name: 'Viewer', admin: false })
    expect(byLabel('HOUZE · Factory LIVE: on').disabled).toBe(true)
    expect(buttons().some((b) => /^Top up/.test(b.getAttribute('aria-label') ?? ''))).toBe(false)
  })

  it('All puts HZ, TM and PM side by side', async () => {
    localStorage.setItem('tikshop.ads', JSON.stringify({ shop: 'all', range: '30d' }))
    await mount(new MockAds())
    const byShop = el.querySelector('[aria-label="By shop"]')!
    expect([...byShop.children].map((c) => c.querySelector('p')?.textContent)).toEqual(['HZ', 'TM', 'PM'])
    expect(el.textContent).toContain('last 30 days')
  })
})
