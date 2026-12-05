// @vitest-environment happy-dom
/**
 * The word pad, fix pass after the blind test (5 Dec): keyboard <-> pad keeps
 * a space before the next word, ⌫ after Same as deletes the last word, Same
 * as is offered with the pad put away, a bounced double tap adds a word
 * once, Shorten is inside the pad (a phone on its side), a tap on a button
 * outside the pad lands before the pad goes, and Customise refuses emoji,
 * says why it refuses, and reorders from the keyboard.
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

import WordPadField, { DOUBLE_TAP_MS, type EarlierName } from './WordPad'
import Customise from './Customise'
import { api } from '../lib/api'
import { getWordPadState, resetWordPadStore, useWordPad } from './store'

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
const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
const strip = () => document.querySelector('[aria-label="Suggestions"]')!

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

describe('keyboard and pad', () => {
  it('back to the keyboard puts a space after the last word, so the next word typed is not glued on', async () => {
    await render('Seat cushion ')
    await click('Switch to word pad')
    // The pad trims the name to its words…
    expect(current).toBe('Seat cushion')
    await click('Switch to keyboard')
    // …and the keyboard gets the space back, the caret after it.
    expect(current).toBe('Seat cushion ')
    expect(input().selectionStart).toBe('Seat cushion '.length)
  })

  it('a word selected on the pad goes to the keyboard selected, with no space added', async () => {
    await render('Seat cushion blue')
    await click('Switch to word pad')
    await click(/^blue, word 2/)
    await click('Switch to keyboard')
    expect(current).toBe('Seat cushion blue')
    expect(input().value.slice(input().selectionStart!, input().selectionEnd!)).toBe('blue')
  })
})

describe('Same as', () => {
  const earlier = [
    { identifier: 'A1', name: '(40x40cm) Seat cushion velvet green' },
    { identifier: 'A2', name: '(40x40cm) Seat cushion velvet blue' },
  ]

  it('after Same as, ⌫ deletes the last word, not the highlighted one; a word tapped is still what ⌫ deletes', async () => {
    localStorage.setItem('tikshop.wordpad.open', '"pad"')
    await render('', { earlier })
    await click('Tap words below')
    await act(async () => (strip().querySelector('button[aria-label^="Start from A2"]') as HTMLButtonElement).click())
    expect(current).toBe('(40x40cm) Seat cushion velvet blue')
    await click('Delete word')
    expect(current).toBe('(40x40cm) Seat cushion velvet')
    await click('Colour')
    await click('grey')
    expect(current).toBe('(40x40cm) Seat cushion velvet grey')
    // A word the operator taps is theirs: ⌫ deletes it.
    await click(/^velvet, word 3/)
    await click('Delete word')
    expect(current).toBe('(40x40cm) Seat cushion grey')
  })

  it('is offered under the field with the pad put away (after List), not only inside the pad', async () => {
    localStorage.setItem('tikshop.wordpad.open', '"pad"')
    await render('', { earlier })
    expect(btn(/^Start from A2/)).toBeDefined()
    await click(/^Start from A2/)
    expect(current).toBe('(40x40cm) Seat cushion velvet blue')
  })
})

describe('taps', () => {
  it('a bounced double tap on a word adds it once; a second tap after a beat adds it again', async () => {
    await render('Seat cushion')
    await click('Switch to word pad')
    await click('Colour')
    await click('blue')
    await click('blue')
    expect(current).toBe('Seat cushion blue')
    await wait(DOUBLE_TAP_MS + 40)
    await click('blue')
    expect(current).toBe('Seat cushion blue blue')
  })

  it('a different word straight after is never swallowed', async () => {
    await render('Seat cushion')
    await click('Switch to word pad')
    await click('Colour')
    await click('blue')
    await click('grey')
    expect(current).toBe('Seat cushion blue grey')
  })

  it('a tap on a button outside the open pad reaches the button before the pad goes', async () => {
    const outside = document.createElement('button')
    let clicks = 0
    outside.textContent = 'AI name'
    outside.addEventListener('click', () => {
      clicks++
      // The pad is still up when the click lands: nothing moved under the finger.
      expect(document.querySelector('.wp-pad')).not.toBeNull()
    })
    document.body.appendChild(outside)
    await render('Seat cushion')
    await click('Switch to word pad')
    expect(document.querySelector('.wp-pad')).not.toBeNull()
    await act(async () => {
      outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.wp-pad')).not.toBeNull()
    await act(async () => outside.click())
    expect(clicks).toBe(1)
    expect(document.querySelector('.wp-pad')).toBeNull()
  })

  it('a tap on plain page outside the pad still puts it away at once', async () => {
    const plain = document.createElement('div')
    document.body.appendChild(plain)
    await render('Seat cushion')
    await click('Switch to word pad')
    await act(async () => {
      plain.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.wp-pad')).toBeNull()
  })
})

describe('a phone on its side', () => {
  function viewport(height: number) {
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: Object.assign(new EventTarget(), { height, width: 734, offsetTop: 0, offsetLeft: 0, scale: 1 }),
    })
  }
  afterEach(() => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
  })

  it('the pad goes compact, and Shorten is inside the pad when the name is too long', async () => {
    viewport(343)
    await render('(45x45cm) Cushion with insert velvet mustard embroidered handmade')
    await click('Switch to word pad')
    await wait(20)
    const pad = document.querySelector('.wp-pad')!
    expect(pad.classList.contains('wp-short')).toBe(true)
    const h = Number.parseInt(document.documentElement.style.getPropertyValue('--wp-pad-h'), 10)
    expect(h).toBeLessThanOrEqual(343 - 150)
    const chip = strip().querySelector<HTMLButtonElement>('button.wp-warn')!
    expect(chip.textContent).toContain('Shorten')
    expect(chip.textContent).toMatch(/\d+\/50/)
    await act(async () => chip.click())
    expect(current).toBe('(45x45cm) Cushion w/ insert velvet mustard embroidered handmade')
    // The pad stays up: the next step is right there.
    expect(document.querySelector('.wp-pad')).not.toBeNull()
    expect(strip().querySelector('button.wp-warn')!.textContent).toContain('Drop “handmade”')
  })

  it('a tall screen keeps the full pad, and no Shorten in it while the name fits', async () => {
    viewport(844)
    await render('Seat cushion')
    await click('Switch to word pad')
    await wait(20)
    expect(document.querySelector('.wp-pad')!.classList.contains('wp-short')).toBe(false)
    expect(strip().querySelector('button.wp-warn')).toBeNull()
  })
})

describe('Customise', () => {
  // As the field mounts it: the config live from the store.
  function Live({ section }: { section: number }) {
    const { config } = useWordPad()
    return (
      <Customise
        config={config}
        section={section}
        focusAdd={false}
        onSection={() => {}}
        onToast={() => {}}
        onClose={() => {}}
      />
    )
  }
  async function open(section = 1) {
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root!.render(<Live section={section} />))
  }
  const sheet = () => document.querySelector('[role="dialog"][aria-label="Customise word pad"]')!
  const addBox = () => sheet().querySelector<HTMLInputElement>('input[aria-label="Add a word"]')!
  async function type(v: string) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(addBox(), v)
      addBox().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('refuses an emoji with a reason, and sends nothing to the team list', async () => {
    const edit = vi.spyOn(api, 'wordPadEdit')
    await open()
    await type('🔥 fire')
    await click('Add')
    expect(sheet().textContent).toContain('No emoji')
    expect(getWordPadState().config.tabs[0]!.w).not.toContain('🔥 fire')
    expect(edit).not.toHaveBeenCalled()
  })

  it('a phrase over the limit is said, not cut silently; a duplicate names the word and its tab', async () => {
    await open()
    expect(addBox().maxLength).toBeLessThan(0)
    await type('An extremely long word phrase that goes on and on well past the limit ok')
    expect(sheet().textContent).toMatch(/At most \d+ characters: this is 72/)
    await type('seat cushion')
    await click('Add')
    expect(sheet().textContent).toContain('Already in Items: “Seat cushion”')
  })

  it('the ≡ handle, tapped, takes focus and moves its word with the arrow keys', async () => {
    await open()
    const words = () => getWordPadState().config.tabs[0]!.w
    const at = words().indexOf('Lamp')
    const handle = btn('Move Lamp')!
    await act(async () => handle.click())
    expect(handle.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(handle)
    await act(async () => {
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(words().indexOf('Lamp')).toBe(at - 1)
    // Same element, still focused: the second press moves it again.
    expect(document.activeElement).toBe(btn('Move Lamp'))
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(words().indexOf('Lamp')).toBe(at - 2)
  })
})
