// @vitest-environment happy-dom
/**
 * The word pad's small touches (Studio, 5 Dec): the long-press word menu on
 * a key or a name token, the Shorten chip over 50, usage counts and "Remove
 * unused" in Customise, the Android tick under the finger, and the field's
 * label and duplicate warning as Bulk Add sets them.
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

import WordPadField, { LONG_PRESS_MS, type EarlierName } from './WordPad'
import Customise from './Customise'
import { CACHE_KEY, getWordPadState, resetWordPadStore } from './store'
import { defaultConfig } from './logic'

let root: Root | null = null
let current = ''

function Harness(props: { initial: string; earlier?: EarlierName[]; label?: string; checkDuplicate?: boolean }) {
  const [v, setV] = useState(props.initial)
  current = v
  return (
    <WordPadField
      identifier="A13"
      value={v}
      onChange={setV}
      earlier={props.earlier ?? []}
      inputClassName="field"
      labelClassName="label"
      {...(props.label ? { label: props.label } : {})}
      {...(props.checkDuplicate !== undefined ? { checkDuplicate: props.checkDuplicate } : {})}
    />
  )
}

async function render(initial = '', more: Omit<Parameters<typeof Harness>[0], 'initial'> = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(<Harness initial={initial} {...more} />))
}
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
const wait = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)))
const pointer = (el: Element, type: string, x = 10, y = 10) =>
  act(async () => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
  })
const menu = () => document.querySelector('[role="menu"]')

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

describe('long-press word menu', () => {
  it('a word key held for 450 ms offers its plural and its other case; the press adds nothing by itself', async () => {
    await render('(40x40cm)')
    await click('Switch to word pad')
    await click('Items')
    const key = btn('Plate')!
    await pointer(key, 'pointerdown')
    await wait(LONG_PRESS_MS + 60)
    expect(menu()).not.toBeNull()
    expect(menu()!.getAttribute('aria-label')).toBe('Change Plate')
    // The click that ends the press is not a tap.
    await pointer(key, 'pointerup')
    await act(async () => key.click())
    expect(current).toBe('(40x40cm)')
    const plural = [...menu()!.querySelectorAll('[role="menuitem"]')].find((b) => /Plural/.test(b.textContent!))!
    await act(async () => (plural as HTMLButtonElement).click())
    expect(current).toBe('(40x40cm) Plates')
    expect(menu()).toBeNull()
    // An ordinary tap still adds the word.
    await act(async () => btn('Bowl')!.click())
    expect(current).toBe('(40x40cm) Plates Bowl')
  })

  it('a name token held changes that word in place: singular/plural, capital/lower case', async () => {
    await render('(40x40cm) Seat cushion velvet blue')
    await click('Switch to word pad')
    const tok = btn(/^Seat cushion, word 2/)!
    await pointer(tok, 'pointerdown')
    await wait(LONG_PRESS_MS + 60)
    const items = [...menu()!.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)
    expect(items).toEqual(['PluralSeat cushions', 'Lower caseseat cushion'])
    await act(async () => (menu()!.querySelector('[role="menuitem"]') as HTMLButtonElement).click())
    expect(current).toBe('(40x40cm) Seat cushions velvet blue')
  })

  it('moving the finger cancels it (a scroll of the pad), and a short press is a tap', async () => {
    await render('')
    await click('Switch to word pad')
    await click('Items')
    const key = btn('Plate')!
    await pointer(key, 'pointerdown', 10, 10)
    await pointer(key, 'pointermove', 10, 40)
    await wait(LONG_PRESS_MS + 60)
    expect(menu()).toBeNull()
    await pointer(key, 'pointerdown')
    await wait(100)
    await pointer(key, 'pointerup')
    await act(async () => key.click())
    expect(menu()).toBeNull()
    expect(current).toBe('Plate')
  })

  it('the keyboard opens it too (Shift+F10, or the menu key); focus goes in, arrows move, Escape returns focus', async () => {
    await render('(40x40cm) Seat cushion velvet blue')
    await click('Switch to word pad')
    const tok = btn(/^Seat cushion, word 2/)!
    expect(tok.getAttribute('aria-label')).toMatch(/Shift\+F10, for plural and case/)
    await act(async () => tok.focus())
    await act(async () => {
      tok.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(menu()).not.toBeNull()
    const items = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(document.activeElement).toBe(items[0])
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(items[1])
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(tok)
    // The next activation of a key is not swallowed.
    await act(async () => tok.click())
    expect(btn(/^Seat cushion, word 2/)!.getAttribute('aria-pressed')).toBe('true')
  })

  it('a press that opened the menu but brought no click does not swallow the next activation', async () => {
    await render('')
    await click('Switch to word pad')
    await click('Items')
    const key = btn('Plate')!
    await pointer(key, 'pointerdown')
    await wait(LONG_PRESS_MS + 60)
    expect(menu()).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await act(async () => btn('Plate')!.click())
    expect(current).toBe('Plate')
  })

  it('colours, materials and styles get no plural', async () => {
    await render('(40x40cm) Cushion navy')
    await click('Switch to word pad')
    const tok = btn(/^navy, word 3/)!
    await pointer(tok, 'pointerdown')
    await wait(LONG_PRESS_MS + 60)
    const items = [...menu()!.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)
    expect(items).toEqual(['CapitaliseNavy'])
  })

  it('a size or a number has no menu, and its press stays a tap', async () => {
    await render('(40x40cm) Rug')
    await click('Switch to word pad')
    const tok = btn(/^\(40x40cm\), word 1/)!
    await pointer(tok, 'pointerdown')
    await wait(LONG_PRESS_MS + 60)
    expect(menu()).toBeNull()
    await act(async () => tok.click())
    expect(btn(/^\(40x40cm\), word 1/)!.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('Shorten chip', () => {
  it('only over 50 with the identifier; abbreviates first, then offers the least telling word', async () => {
    await render('(45x45cm) Cushion with insert')
    expect(btn(/^Shorten/)).toBeUndefined()
    await act(async () => root!.unmount())
    await render('(45x45cm) Cushion with insert velvet mustard embroidered handmade')
    expect(btn('Shorten the name')!.textContent).toBe('Shorten')
    await click('Shorten the name')
    expect(current).toBe('(45x45cm) Cushion w/ insert velvet mustard embroidered handmade')
    expect(btn('Shorten: drop handmade')!.textContent).toBe('Drop “handmade”')
    await click('Shorten: drop handmade')
    expect(current).toBe('(45x45cm) Cushion w/ insert velvet mustard embroidered')
    await click('Shorten: drop embroidered')
    expect(current).toBe('(45x45cm) Cushion w/ insert velvet mustard')
    expect(`A13 ${current}`.length).toBeLessThanOrEqual(50)
    expect(btn(/^Shorten/)).toBeUndefined()
  })

  it('works in pad mode too, on the tokens', async () => {
    await render('(45x45cm) Cushion with insert velvet mustard embroidered handmade')
    await click('Switch to word pad')
    await click('Shorten the name')
    expect(current).toBe('(45x45cm) Cushion w/ insert velvet mustard embroidered handmade')
    expect(btn(/^w\/, word 3/)).toBeDefined()
  })
})

describe('haptic tick', () => {
  it('a pad key taps navigator.vibrate(8) where it exists, and nothing breaks where it does not', async () => {
    const vibrate = vi.fn(() => true)
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true })
    await render('')
    await click('Switch to word pad')
    await click('4')
    expect(vibrate).toHaveBeenCalledWith(8)
    // iOS: no vibrate at all.
    Object.defineProperty(navigator, 'vibrate', { value: undefined, configurable: true, writable: true })
    await click('0')
    expect(current).toBe('40')
  })
})

describe('the field as Bulk Add uses it', () => {
  const earlier = [{ identifier: 'A12', name: '(40x40cm) Seat cushion' }]
  it('its own label, on the input too; the duplicate warning can be turned off', async () => {
    await render('(40x40cm) Seat cushion', { earlier, label: 'Variant name — shared by every photo', checkDuplicate: false })
    expect(document.querySelector('input[aria-label="Variant name — shared by every photo"]')).not.toBeNull()
    expect(document.body.textContent).not.toMatch(/Same name as/)
  })
  it('on by default: a single SKU is still warned', async () => {
    await render('(40x40cm) Seat cushion', { earlier })
    expect(document.body.textContent).toMatch(/Same name as A12/)
  })
})

describe('usage in Customise', () => {
  function seed() {
    const config = defaultConfig()
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        config,
        model: {
          start: [],
          next: {},
          next2: {},
          usage: { 'seat cushion': [12, 40], cushion: [0, 3], rug: [0, 0], pouf: [0, 0], 'free gift': [0, 0], with: [0, 0], large: [0, 0], 'with pompoms': [0, 0] },
        },
      }),
    )
    resetWordPadStore()
  }
  async function open(onToast = vi.fn(), section = 1) {
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () =>
      root!.render(
        <Customise
          config={getWordPadState().config}
          section={section}
          focusAdd={false}
          onSection={() => {}}
          onToast={onToast}
          onClose={() => {}}
        />,
      ),
    )
    return onToast
  }
  const row = (word: string) => btn(`Remove ${word}`)!.parentElement!

  it('each word shows how often it was used; unused for 30 days is a muted tag; an uncounted word shows nothing', async () => {
    seed()
    await open()
    expect(row('Seat cushion').textContent).toContain('12× this week')
    expect(row('Cushion').textContent).toContain('3× in 30 days')
    expect(row('Rug').textContent).toContain('not used in 30 days')
    expect(row('Bowl').textContent).not.toMatch(/×|not used/)
  })

  it('"Remove unused" takes them all off in one go, and Undo puts each back where it was', async () => {
    seed()
    const onToast = await open()
    const before = getWordPadState().config.tabs[0]!.w.slice()
    await click('Remove unused (2)')
    const after = getWordPadState().config.tabs[0]!.w
    expect(after).not.toContain('Rug')
    expect(after).not.toContain('Pouf')
    expect(onToast).toHaveBeenCalledWith('Removed 2 unused words', expect.any(Function))
    await act(async () => (onToast.mock.calls[0]![1] as () => void)())
    expect(getWordPadState().config.tabs[0]!.w).toEqual(before)
  })

  it('no bulk remove on the Offer tab, and never a joining word', async () => {
    seed()
    await open(vi.fn(), 5)
    expect(row('free gift').textContent).toContain('not used in 30 days')
    expect(btn(/^Remove unused/)).toBeUndefined()
    await act(async () => root!.unmount())
    seed()
    await open(vi.fn(), 4)
    expect(btn('Remove unused (2)')).toBeDefined()
  })

  it('no counts from the backend: no tags and no bulk remove', async () => {
    resetWordPadStore()
    await open()
    expect(btn(/^Remove unused/)).toBeUndefined()
    expect(document.body.textContent).not.toMatch(/this week|not used in 30 days/)
  })
})
