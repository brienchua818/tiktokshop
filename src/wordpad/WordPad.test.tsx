// @vitest-environment happy-dom
/**
 * The Studio variant-name field with the word pad. What matters most is how
 * it behaves on an iPhone, so the tests pin the rules from the research:
 * the keyboard is the default; the pad never focuses the real input; going
 * back to the keyboard focuses it ONCE, synchronously, inside the click; and
 * chips cancel pointerdown so the iOS keyboard stays up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The word pad is switched off in the app for now (wordpad/flag.ts); these
// tests are about the pad itself, so they run with it on.
vi.mock('./flag', () => ({ WORDPAD_ON: true }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      wordPad: vi.fn(async () => {
        throw new Error('offline')
      }),
      wordPadEdit: vi.fn(async () => {
        throw new Error('offline')
      }),
    },
  }
})

import WordPadField, { type EarlierName } from './WordPad'
import { resetWordPadStore } from './store'

let root: Root | null = null
let el: HTMLElement
let current = ''

function Harness({ initial, earlier }: { initial: string; earlier: EarlierName[] }) {
  const [v, setV] = useState(initial)
  current = v
  return (
    <WordPadField
      identifier="A13"
      value={v}
      onChange={setV}
      earlier={earlier}
      inputClassName="field"
      labelClassName="label"
    />
  )
}

const EARLIER: EarlierName[] = [
  { identifier: 'A11', name: '(40x40cm) Seat cushion velvet green' },
  { identifier: 'A12', name: '(40x40cm) Seat cushion cotton floral' },
]

async function render(initial = '', earlier: EarlierName[] = EARLIER) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<Harness initial={initial} earlier={earlier} />))
}
const input = () => document.querySelector('input[aria-label="Variant name"]') as HTMLInputElement
const btn = (name: string | RegExp) =>
  [...document.querySelectorAll('button')].find((b) => {
    const n = b.getAttribute('aria-label') || b.textContent?.trim() || ''
    return typeof name === 'string' ? n === name : name.test(n)
  }) as HTMLButtonElement | undefined
const click = async (name: string | RegExp) => {
  const b = btn(name)
  if (!b) throw new Error(`no button ${String(name)}`)
  await act(async () => b.click())
}
const pad = () => document.querySelector('[role="group"][aria-label="Word pad"]')

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  resetWordPadStore()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
})

describe('the Studio name field', () => {
  it('opens on the keyboard: a normal input, the switch reading "Word pad", no pad', async () => {
    await render()
    expect(input().hidden).toBe(false)
    expect(btn('Switch to word pad')?.textContent).toContain('Word pad')
    expect(pad()).toBeNull()
  })

  it("typing is the form's value, exactly as before", async () => {
    await render()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(input(), 'Blue jute rug')
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(current).toBe('Blue jute rug')
  })

  it('switching to the word pad never focuses the real input', async () => {
    await render('(40x40cm) Seat cushion')
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus')
    await click('Switch to word pad')
    expect(pad()).not.toBeNull()
    expect(input().hidden).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    // The name is shown as tokens instead.
    expect(btn(/^Seat cushion, word 2 of 2/)).toBeDefined()
    // Building with the pad does not focus it either.
    await click('velvet')
    expect(focus).not.toHaveBeenCalled()
    expect(current).toBe('(40x40cm) Seat cushion velvet')
  })

  it('back to the keyboard focuses the input once, synchronously, inside the click', async () => {
    await render('Jute rug')
    await click('Switch to word pad')
    let clicking = false
    const during: boolean[] = []
    vi.spyOn(HTMLInputElement.prototype, 'focus').mockImplementation(function (this: HTMLInputElement) {
      during.push(clicking)
    })
    const keys = btn('Switch to keyboard')!
    await act(async () => {
      clicking = true
      keys.click()
      clicking = false
    })
    expect(during).toEqual([true])
    expect(pad()).toBeNull()
    expect(input().hidden).toBe(false)
  })

  it('the pad builds a size from digits and unit keys, then (…) brackets it', async () => {
    await render()
    await click('Switch to word pad')
    for (const k of ['4', '0', 'x', '4', '0', 'cm']) await click(k)
    expect(current).toBe('40x40cm')
    await click('Brackets')
    expect(current).toBe('(40x40cm)')
    // The first word after a size takes a capital.
    await click('Items')
    await click('Seat cushion')
    await click('Material')
    await click('velvet')
    expect(current).toBe('(40x40cm) Seat cushion velvet')
    await click('Delete word')
    expect(current).toBe('(40x40cm) Seat cushion')
  })

  it('a tapped token is selected and the strip offers its siblings to swap in', async () => {
    await render('(40x40cm) Seat cushion velvet blue')
    await click('Switch to word pad')
    await click(/^velvet, word 3/)
    expect(btn(/^velvet, word 3/)!.getAttribute('aria-pressed')).toBe('true')
    const strip = document.querySelector('[aria-label="Suggestions"]')!
    expect(strip.textContent).toContain('cotton')
    await act(async () => [...strip.querySelectorAll('button')].find((b) => b.textContent === 'cotton')!.click())
    expect(current).toBe('(40x40cm) Seat cushion cotton blue')
  })

  it('"Same as" on an empty name copies the last variation and selects the word that changed', async () => {
    await render()
    const same = btn(/^Start from A12/)!
    expect(same.textContent).toContain('Same as A12')
    await act(async () => same.click())
    expect(current).toBe('(40x40cm) Seat cushion cotton floral')
    const i = input()
    expect(i.value.slice(i.selectionStart!, i.selectionEnd!)).toBe('cotton')
  })

  it('"Same as" in pad mode selects that word as a token', async () => {
    localStorage.setItem('tikshop.wordpad.open', '"pad"')
    await render()
    await click('Tap words below')
    const strip = document.querySelector('[aria-label="Suggestions"]')!
    await act(async () => (strip.querySelector('button[aria-label^="Start from A12"]') as HTMLButtonElement).click())
    expect(current).toBe('(40x40cm) Seat cushion cotton floral')
    expect(btn(/^cotton, word 3/)!.getAttribute('aria-pressed')).toBe('true')
  })

  it('suggestion chips cancel pointerdown and mousedown, so the iOS keyboard stays up', async () => {
    await render('(40x40cm) ')
    const chip = btn(/^Add /)!
    const down = new Event('pointerdown', { bubbles: true, cancelable: true })
    chip.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    const mouse = new Event('mousedown', { bubbles: true, cancelable: true })
    chip.dispatchEvent(mouse)
    expect(mouse.defaultPrevented).toBe(true)
  })

  it('a chip inserts with smart spacing and casing into what was typed', async () => {
    await render('(40x40cm)')
    const chip = btn('Add Seat cushion')!
    await act(async () => chip.click())
    expect(current).toBe('(40x40cm) Seat cushion ')
  })

  it("a chip insert keeps React's value tracker current, so clearing the field afterwards still reaches the form", async () => {
    // Browsers change the value in setRangeText without going through the
    // instance's value setter React watches; happy-dom goes through it. Make
    // it behave like a browser.
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
    const real = HTMLInputElement.prototype.setRangeText
    vi.spyOn(HTMLInputElement.prototype, 'setRangeText').mockImplementation(function (
      this: HTMLInputElement,
      ...args: unknown[]
    ) {
      const before = proto.get!.call(this) as string
      const probe = document.createElement('input')
      proto.set!.call(probe, before)
      ;(real as (...a: unknown[]) => void).apply(probe, args)
      proto.set!.call(this, proto.get!.call(probe))
    })
    await render('')
    const chip = btn(/^Add /)!
    const word = chip.textContent!
    await act(async () => chip.click())
    expect(current).toBe(`${word} `)
    // Select all, delete: back to the text before the chip (empty).
    await act(async () => {
      proto.set!.call(input(), '')
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input().value).toBe('')
    expect(current).toBe('')
  })

  it('Keys selects the tapped token by its place, not the first or last match of its text', async () => {
    await render('Tea cup with teaspoon')
    await click('Switch to word pad')
    await click(/^Tea, word 1/)
    // The pad's own Keys key.
    const keysKey = pad()!.querySelector('button[aria-label="Switch to keyboard"]') as HTMLButtonElement
    await act(async () => keysKey.click())
    const i = input()
    expect([i.selectionStart, i.selectionEnd]).toEqual([0, 3])
    await act(async () => root?.unmount())
    document.body.innerHTML = ''
    await render('Blue vase blue lid')
    await click('Switch to word pad')
    await click(/^Blue, word 1/)
    await click('Switch to keyboard')
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 4])
  })

  it('a hardware key pressed in pad mode switches to the keyboard, so the key is not lost', async () => {
    await render('Rug')
    await click('Switch to word pad')
    expect(input().hidden).toBe(true)
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus')
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true })))
    expect(input().hidden).toBe(false)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(pad()).toBeNull()
    // A shortcut (cmd-c) does nothing.
    await click('Switch to word pad')
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true })),
    )
    expect(input().hidden).toBe(true)
  })

  it('typing "constructor" (a built-in name) does not crash the suggestions', async () => {
    await render('Constructor ')
    expect(input().value).toBe('Constructor ')
    await click('Switch to word pad')
    expect(pad()).not.toBeNull()
  })

  it('shows at most 3 chips on a phone and 5 on an iPad', async () => {
    const many: EarlierName[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((x, i) => ({
      identifier: `A${i + 1}`,
      name: `Rug ${x}word`,
    }))
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    })
    await render('Rug ', many)
    expect([...document.querySelectorAll('button[aria-label^="Add "]')]).toHaveLength(3)
    await act(async () => root?.unmount())
    document.body.innerHTML = ''
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 820,
    })
    await render('Rug ', many)
    expect([...document.querySelectorAll('button[aria-label^="Add "]')]).toHaveLength(5)
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1024,
    })
  })

  it('warns, without blocking, on a name another variation already has and on one over 50 characters', async () => {
    await render('(40x40cm) seat cushion COTTON floral')
    expect(document.body.textContent).toContain('Same name as A12')
    await act(async () => root?.unmount())
    document.body.innerHTML = ''
    await render('Hand thrown reactive glaze stoneware dinner plate set')
    expect(document.body.textContent).toContain('Too long for TikTok')
  })

  it('the Edit button opens the customise sheet; a word already on another tab is refused by name', async () => {
    await render()
    await click('Switch to word pad')
    await click('✎ Edit')
    const sheet = document.querySelector('[role="dialog"][aria-label="Customise word pad"]')!
    expect(sheet).not.toBeNull()
    const add = sheet.querySelector('input[aria-label="Add a word"]') as HTMLInputElement
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(add, 'velvet')
      add.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => [...sheet.querySelectorAll('button')].find((b) => b.textContent === 'Add')!.click())
    expect(sheet.textContent).toContain('Already in Material')
    // A new word lands on the tab at once, for the whole team.
    await act(async () => {
      set.call(add, 'Kori plate')
      add.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => [...sheet.querySelectorAll('button')].find((b) => b.textContent === 'Add')!.click())
    expect(sheet.textContent).toContain('Kori plate')
    // Escape closes it.
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('reset needs a second tap, which says it is for the whole team', async () => {
    await render()
    await click('Switch to word pad')
    await click('✎ Edit')
    await click('Tabs & settings')
    await click('Reset all words to the suggested set')
    expect(btn('Tap again: reset for the whole team')).toBeDefined()
  })

  it('Done offers to add a word the pad does not know, once', async () => {
    await render('Set of 6 kori')
    await click('Switch to word pad')
    await click('Done')
    expect(document.body.textContent).toContain('Add “kori” to the word pad?')
  })
})
