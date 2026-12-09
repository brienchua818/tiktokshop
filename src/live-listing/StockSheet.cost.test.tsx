// @vitest-environment happy-dom
/**
 * Editing the cost of a variation already listed (Brien, 6 Dec: "sometimes we
 * enter wrongly or we didn't know the cost when we were listing").
 *
 * Judged by what reaches api.setCost, or by a write that was NOT sent, in both
 * styles: the box starts on the cost on record, a change, a clear and a
 * currency switch each send one absolute request carrying the cost the sheet
 * showed, a busy backend is retried, and a lost reply is checked, never sent
 * again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin, type Skin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({ setStock: vi.fn(), setPrice: vi.fn(), setCost: vi.fn() }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, setStock: ctl.setStock, setPrice: ctl.setPrice, setCost: ctl.setCost } }
})

import { ApiError, type LiveVariant } from '../lib/api'
import { StockSheet, costKeyOf, costSaid } from './DraftQueue'

const variant = (over: Partial<LiveVariant> = {}): LiveVariant => ({
  identifier: 'E12', variant: 'E12 Linen cushion', price: '12.90', status: 'pushed', external: false,
  tiktok_sku_id: '9012', image_url: '', created_at: '', created_by: '', state: 'live', buyable: true,
  on_tiktok: true, removed: false, stock_available: 10, stock_total: 12, held: 0, refunded: 0,
  at_risk: 0, sold: 2, cancelled: 0, cost: '4.20', cost_currency: 'SGD', ...over,
})

let el: HTMLDivElement | undefined
let root: Root | undefined

async function mount(
  v: LiveVariant = variant(),
  onUnknown?: () => Promise<LiveVariant | null>,
  costCurrenciesHere?: ('SGD' | 'USD' | 'CNY')[],
) {
  const onDone = vi.fn(async (_note: string, _changed?: unknown) => {})
  const onStale = vi.fn()
  const host = document.createElement('div')
  el = host
  document.body.appendChild(host)
  const r = createRoot(host)
  root = r
  await act(async () => {
    r.render(
      <StockSheet
        v={v}
        listingId="P1"
        onClose={() => {}}
        onDone={onDone}
        onUnknown={onUnknown}
        onStale={onStale}
        costCurrenciesHere={costCurrenciesHere}
      />,
    )
  })
  return { onDone, onStale }
}

const costBox = () => el!.querySelector<HTMLInputElement>('input[aria-label^="Cost each"]')
const buttonSaying = (re: RegExp) =>
  [...el!.querySelectorAll<HTMLButtonElement>('button')].find((b) => re.test(b.textContent?.trim() ?? ''))
const currency = (c: 'SGD' | 'USD' | 'CNY') =>
  [...el!.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Cost currency"] button')].find(
    (b) => b.textContent === c,
  )
const click = (b: HTMLButtonElement | null | undefined) =>
  act(async () => {
    if (!b) throw new Error('no such button')
    b.click()
  })
const typeCost = (value: string) =>
  act(() => {
    const input = costBox()
    if (!input) throw new Error('no cost box')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  ctl.setStock.mockReset()
  ctl.setPrice.mockReset()
  ctl.setCost.mockReset()
  try {
    localStorage.clear()
    // This phone has chosen a currency before: the once-only question is CostField.guard.test.tsx's.
    localStorage.setItem('tikshop:cost-currency-chosen', '1')
  } catch {
    /* none */
  }
})
afterEach(() => {
  const r = root
  if (r) act(() => r.unmount())
  root = undefined
  el?.remove()
  setSkin('classic')
})

describe('cost keys', () => {
  it('one cost however it is written, a different one in another currency, none when blank', () => {
    expect(costKeyOf('4.2', 'SGD')).toBe(costKeyOf('4.20', ''))
    expect(costKeyOf('4.20', 'USD')).not.toBe(costKeyOf('4.20', 'SGD'))
    expect(costKeyOf('', 'USD')).toBe('')
    expect(costSaid('5.1', 'SGD')).toBe('S$5.10')
    expect(costSaid('3', 'USD')).toBe('US$3.00')
    expect(costSaid('', 'SGD')).toBe('no cost')
    // Typed by hand in the Sheet: the backend upper-cases, so must this.
    expect(costKeyOf('4.20', 'usd')).toBe(costKeyOf('4.20', 'USD'))
    expect(costSaid('3', ' usd ')).toBe('US$3.00')
    // CNY (Brien, 9 Dec): its own currency, its own symbol.
    expect(costSaid('21.84', 'CNY')).toBe('CN¥21.84')
    expect(costSaid('5', 'cny')).toBe('CN¥5.00')
    expect(costKeyOf('5.20', 'CNY')).not.toBe(costKeyOf('5.20', 'SGD'))
    expect(costKeyOf('5.2', ' cny ')).toBe(costKeyOf('5.20', 'CNY'))
    // A currency the app does not offer still reads as SGD, as the backend's costKey_ does.
    expect(costKeyOf('5', 'EUR')).toBe(costKeyOf('5', 'SGD'))
  })
})

for (const skin of ['studio', 'classic'] as Skin[]) {
  describe(`${skin}: the cost in the stock sheet`, () => {
    beforeEach(() => setSkin(skin))

    it('starts on the cost on record, and saves nothing until it changes', async () => {
      await mount()
      expect(costBox()?.value).toBe('4.20')
      expect(currency('SGD')?.getAttribute('aria-pressed')).toBe('true')
      expect(el!.textContent).toContain('Now S$4.20.')
      expect(buttonSaying(/^Save cost$/)?.disabled).toBe(true)
      // The same cost written differently is not a change.
      await typeCost('4.2')
      expect(buttonSaying(/^Save cost$/)?.disabled).toBe(true)
    })

    it('a corrected figure is sent absolute, with the cost the sheet showed', async () => {
      ctl.setCost.mockResolvedValue({
        identifier: 'E12', before_cost: '4.2', before_currency: 'SGD', cost: '5.10', cost_currency: 'SGD',
      })
      const { onDone } = await mount()
      await typeCost('5.10')
      await click(buttonSaying(/^Change to S\$5\.10$/))
      expect(ctl.setCost).toHaveBeenCalledTimes(1)
      expect(ctl.setCost.mock.calls[0]![0]).toEqual({
        listing_id: 'P1', identifier: 'E12', tiktok_sku_id: '9012',
        cost: '5.10', cost_currency: 'SGD', expected_before: '4.20', expected_currency: 'SGD',
      })
      expect(onDone).toHaveBeenCalledWith(
        'E12: cost now S$5.10, was S$4.20. Orders and the purchase order use it from their next refresh.',
        { cost: '5.10', cost_currency: 'SGD' },
      )
      expect(ctl.setStock).not.toHaveBeenCalled()
      expect(ctl.setPrice).not.toHaveBeenCalled()
    })

    it('a phone that never chose a currency is asked before the cost is saved (10 Dec); the answer is sent', async () => {
      localStorage.removeItem('tikshop:cost-currency-chosen')
      ctl.setCost.mockResolvedValue({
        identifier: 'E1', before_cost: '', before_currency: '', cost: '5', cost_currency: 'USD',
      })
      await mount(variant({ identifier: 'E1', cost: '', cost_currency: '' }))
      await typeCost('5')
      await click(buttonSaying(/^Set S\$5\.00$/))
      expect(ctl.setCost).not.toHaveBeenCalled()
      const dialog = document.querySelector('[data-currency-question] [role="dialog"]')
      expect(dialog?.textContent).toContain('Is this cost in SGD or USD?')
      await click([...dialog!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith('USD')))
      expect(ctl.setCost).toHaveBeenCalledTimes(1)
      expect(ctl.setCost.mock.calls[0]![0]).toMatchObject({ cost: '5', cost_currency: 'USD', expected_before: '' })
    })

    it('Escape on the question closes only the question; nothing is sent', async () => {
      localStorage.removeItem('tikshop:cost-currency-chosen')
      await mount(variant({ cost: '', cost_currency: '' }))
      await typeCost('5')
      await click(buttonSaying(/^Set S\$5\.00$/))
      await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(document.querySelector('[data-currency-question]')).toBeNull()
      expect(costBox()?.value).toBe('5')
      expect(ctl.setCost).not.toHaveBeenCalled()
    })

    it('warns when the other variations here are costed in another currency, and switches in one tap', async () => {
      await mount(variant({ cost: '5', cost_currency: 'SGD' }), undefined, ['USD'])
      expect(el!.querySelector('[data-mixed-currency]')).toBeNull()
      await typeCost('6')
      expect(el!.querySelector('[data-mixed-currency]')?.textContent).toContain('Other variations here are in US$ — keep S$?')
      await click(buttonSaying(/^Use US\$$/))
      expect(currency('USD')?.getAttribute('aria-pressed')).toBe('true')
      expect(el!.querySelector('[data-mixed-currency]')).toBeNull()
    })

    it('a cost not known at listing is set, in the currency picked', async () => {
      ctl.setCost.mockResolvedValue({
        identifier: 'E12', before_cost: '', before_currency: '', cost: '3', cost_currency: 'USD',
      })
      const { onDone } = await mount(variant({ cost: '', cost_currency: '' }))
      expect(costBox()?.value).toBe('')
      expect(el!.textContent).toContain('No cost on record yet.')
      await click(currency('USD'))
      await typeCost('3')
      await click(buttonSaying(/^Set US\$3\.00$/))
      expect(ctl.setCost.mock.calls[0]![0]).toMatchObject({
        cost: '3', cost_currency: 'USD', expected_before: '', expected_currency: '',
      })
      expect(onDone.mock.calls[0]![0]).toBe(
        'E12: cost set to US$3.00. Orders and the purchase order use it from their next refresh.',
      )
    })

    it('switching only the currency is a change', async () => {
      ctl.setCost.mockResolvedValue({
        identifier: 'E12', before_cost: '4.20', before_currency: 'SGD', cost: '4.20', cost_currency: 'USD',
      })
      await mount()
      await click(currency('USD'))
      await click(buttonSaying(/^Change to US\$4\.20$/))
      expect(ctl.setCost.mock.calls[0]![0]).toMatchObject({ cost: '4.20', cost_currency: 'USD', expected_currency: 'SGD' })
    })

    it('a cost in CNY (9 Dec) is sent as CNY and said as CN¥', async () => {
      // The backend has said it takes CNY (cost_currencies, 9 Dec).
      localStorage.setItem('tikshop:cost-currencies', 'SGD,USD,CNY')
      ctl.setCost.mockResolvedValue({
        identifier: 'E12', before_cost: '4.20', before_currency: 'SGD', cost: '21.84', cost_currency: 'CNY',
      })
      const { onDone } = await mount()
      expect(currency('CNY')).toBeDefined()
      await click(currency('CNY'))
      expect(currency('CNY')?.getAttribute('aria-pressed')).toBe('true')
      await typeCost('21.84')
      await click(buttonSaying(/^Change to CN¥21\.84$/))
      expect(ctl.setCost.mock.calls[0]![0]).toMatchObject({
        cost: '21.84', cost_currency: 'CNY', expected_before: '4.20', expected_currency: 'SGD',
      })
      expect(onDone).toHaveBeenCalledWith(
        'E12: cost now CN¥21.84, was S$4.20. Orders and the purchase order use it from their next refresh.',
        { cost: '21.84', cost_currency: 'CNY' },
      )
    })

    it('a cost on record in CNY opens on CNY, and is unchanged until it changes', async () => {
      await mount(variant({ cost: '52', cost_currency: 'cny' }))
      expect(currency('CNY')?.getAttribute('aria-pressed')).toBe('true')
      expect(el!.textContent).toContain('Now CN¥52.00.')
      expect(buttonSaying(/^Save cost$/)?.disabled).toBe(true)
    })

    it('an emptied box clears the cost', async () => {
      ctl.setCost.mockResolvedValue({
        identifier: 'E12', before_cost: '4.20', before_currency: 'SGD', cost: '', cost_currency: '',
      })
      const { onDone } = await mount()
      await typeCost('')
      await click(buttonSaying(/^Clear cost$/))
      expect(ctl.setCost.mock.calls[0]![0]).toMatchObject({ cost: '', expected_before: '4.20' })
      expect(onDone.mock.calls[0]).toEqual([
        'E12: cost cleared (was S$4.20). Orders and the purchase order use it from their next refresh.',
        { cost: '', cost_currency: '' },
      ])
    })

    it('a bad figure is said under the box and never sent', async () => {
      await mount()
      for (const bad of ['1,500', '4.205', '-2', '100000.01']) {
        await typeCost(bad)
        expect(el!.querySelector('[role="alert"]')?.textContent).toBeTruthy()
        expect(buttonSaying(/^(Save cost|Clear cost|Change to .*|Set U?S\$.*)$/)?.disabled).toBe(true)
      }
      expect(ctl.setCost).not.toHaveBeenCalled()
    })

    it('a busy backend is retried with the same request', async () => {
      vi.useFakeTimers()
      try {
        ctl.setCost
          .mockRejectedValueOnce(new ApiError(409, 'busy', 'LISTING_BUSY', { retryable: true }))
          .mockResolvedValueOnce({
            identifier: 'E12', before_cost: '4.20', before_currency: 'SGD', cost: '6', cost_currency: 'SGD',
          })
        const { onDone } = await mount()
        await typeCost('6')
        await click(buttonSaying(/^Change to S\$6\.00$/))
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_500)
        })
        expect(ctl.setCost).toHaveBeenCalledTimes(2)
        expect(ctl.setCost.mock.calls[1]![0]).toEqual(ctl.setCost.mock.calls[0]![0])
        expect(onDone).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('a lost reply is checked against the record and not sent again', async () => {
      ctl.setCost.mockRejectedValue(new ApiError(0, 'no reply', 'TIMEOUT'))
      let answer: (v: LiveVariant | null) => void = () => {}
      const onUnknown = vi.fn(() => new Promise<LiveVariant | null>((resolve) => (answer = resolve)))
      await mount(variant(), onUnknown)
      await typeCost('5.50')
      await click(buttonSaying(/^Change to S\$5\.50$/))
      expect(onUnknown).toHaveBeenCalledTimes(1)
      // Said while it looks, then replaced by what the look found.
      expect(el!.textContent).toContain('so the cost change may already be saved. It was not sent again.')
      await act(async () => answer(variant({ cost: '5.5', cost_currency: 'SGD' })))
      expect(el!.textContent).toContain('Checked: the cost on record is now S$5.50.')
      // Locked: the box and both currencies too, not only the button.
      expect(costBox()?.disabled).toBe(true)
      expect(currency('SGD')?.disabled).toBe(true)
      expect(currency('USD')?.disabled).toBe(true)
      expect(buttonSaying(/^Change to/)?.disabled).toBe(true)
      expect(ctl.setCost).toHaveBeenCalledTimes(1)
    })

    it('a lost reply whose check also fails says to look at the cost', async () => {
      ctl.setCost.mockRejectedValue(new ApiError(0, 'no reply', 'TIMEOUT'))
      await mount(variant(), async () => null)
      await typeCost('5.50')
      await click(buttonSaying(/^Change to S\$5\.50$/))
      expect(el!.textContent).toContain('look at the cost before changing it again')
    })

    it('with no connection nothing is sent, and it says so', async () => {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      try {
        const { onDone } = await mount()
        await typeCost('5')
        await click(buttonSaying(/^Change to S\$5\.00$/))
        expect(ctl.setCost).not.toHaveBeenCalled()
        expect(onDone).not.toHaveBeenCalled()
        expect(el!.textContent).toContain('No connection: the cost was not sent, so nothing was changed.')
      } finally {
        online.mockRestore()
      }
    })

    it('a cost on record as "usd" (typed in the Sheet) is shown and kept as US dollars', async () => {
      await mount(variant({ cost: '4.20', cost_currency: 'usd' }))
      expect(currency('USD')?.getAttribute('aria-pressed')).toBe('true')
      expect(el!.textContent).toContain('Now US$4.20.')
      expect(buttonSaying(/^Save cost$/)?.disabled).toBe(true)
    })

    it('saving the cost says a price typed beside it was not sent, and sends only the cost', async () => {
      ctl.setCost.mockResolvedValue({
        identifier: 'E12', before_cost: '4.20', before_currency: 'SGD', cost: '5.10', cost_currency: 'SGD',
      })
      const { onDone } = await mount()
      await act(() => {
        const input = el!.querySelector<HTMLInputElement>('input[aria-label="New price"]')!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '19.90')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await typeCost('5.10')
      await click(buttonSaying(/^Change to S\$5\.10$/))
      expect(ctl.setPrice).not.toHaveBeenCalled()
      expect(onDone.mock.calls[0]![0]).toContain('Not saved: price 19.90 was typed but not sent.')
    })

    it('saving the price says a cost typed beside it was not sent', async () => {
      ctl.setPrice.mockResolvedValue({ identifier: 'E12', before: '12.90', after: '13.90' })
      const { onDone } = await mount()
      await typeCost('5.10')
      await act(() => {
        const input = el!.querySelector<HTMLInputElement>('input[aria-label="New price"]')!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '13.90')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click(buttonSaying(/^(Save price|Raise to \$13\.90)$/))
      expect(ctl.setPrice).toHaveBeenCalledTimes(1)
      expect(ctl.setCost).not.toHaveBeenCalled()
      expect(onDone.mock.calls[0]![0]).toContain('Not saved: cost S$5.10 was typed but not sent.')
    })

    it('a negative cost is called negative', async () => {
      await mount()
      await typeCost('-1')
      expect(el!.querySelector('[role="alert"]')?.textContent).toBe('Cost cannot be negative.')
    })

    it('a cost changed on another phone since is refused and the listing read again', async () => {
      ctl.setCost.mockRejectedValue(
        new ApiError(422, 'The cost of E12 is now S$4.80, not the S$4.20 shown.', 'TS-CST-04'),
      )
      const { onDone, onStale } = await mount()
      await typeCost('5')
      await click(buttonSaying(/^Change to S\$5\.00$/))
      expect(onStale).toHaveBeenCalledTimes(1)
      expect(onDone).not.toHaveBeenCalled()
      expect(el!.textContent).toContain('S$4.80')
    })

    it('a backend that predates it says so, and nothing changed', async () => {
      ctl.setCost.mockRejectedValue(new ApiError(400, 'Unknown action: setCost'))
      await mount()
      await typeCost('5')
      await click(buttonSaying(/^Change to S\$5\.00$/))
      expect(el!.textContent).toContain('This cost change needs the updated backend')
    })

    it('not offered on a Seller Center variation, nor by a backend that keeps no cost', async () => {
      await mount(variant({ external: true }))
      expect(costBox()).toBeNull()
      act(() => root!.unmount())
      el!.remove()
      root = undefined
      await mount(variant({ cost: undefined }))
      expect(costBox()).toBeNull()
    })
  })
}
