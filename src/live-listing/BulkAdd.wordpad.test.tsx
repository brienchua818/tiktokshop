// @vitest-environment happy-dom
/**
 * Bulk Add's word strip (Studio, 5 Dec): the shared name with the word pad,
 * and a strip that names each photo with a tap. Classic must be exactly as
 * it was — same inputs, no strip, no pad, no request for the shared words —
 * and the names, the reservation and what is queued must not change in
 * either.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { enqueue, onSaved, reserve, toSquareJpeg, wordPad } = vi.hoisted(() => ({
  enqueue: vi.fn(async (..._a: unknown[]) => {}),
  onSaved: vi.fn(async (_n: number, _r: boolean, _i: { partial: boolean }) => {}),
  reserve: vi.fn(async (..._a: unknown[]): Promise<unknown> => {
    throw new Error('no backend in this test')
  }),
  toSquareJpeg: vi.fn(async (source: unknown, opts?: { target?: number }) =>
    opts?.target ? new Blob(['small']) : new Blob([`full:${(source as File).name}`]),
  ),
  wordPad: vi.fn(async () => {
    throw new Error('offline')
  }),
}))
// The word pad is switched off in the app for now (wordpad/flag.ts); these
// tests are about the pad itself, so they run with it on.
vi.mock('../wordpad/flag', () => ({ WORDPAD_ON: true }))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: reserve,
      wordPad: () => wordPad(),
      wordPadEdit: vi.fn(async () => {
        throw new Error('offline')
      }),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({ ...(await orig<typeof import('../offline/queue')>()), enqueue }))
vi.mock('../capture/camera', async (orig) => ({ ...(await orig<typeof import('../capture/camera')>()), toSquareJpeg }))

import BulkAdd from './BulkAdd'
import { resetWordPadStore } from '../wordpad/store'

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Cushions', supplier: null, default_weight_kg: null, created_at: '' }
const EARLIER = [
  { identifier: 'BRI1', name: '(40x40cm) Seat cushion velvet green' },
  { identifier: 'BRI2', name: '(40x40cm) Seat cushion velvet blue' },
]

let root: Root | null = null
let el: HTMLElement
async function render(props: Partial<Parameters<typeof BulkAdd>[0]> = {}) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(
      <BulkAdd shop={shop} listing={listing} startIdentifier="BRI5" onSaved={onSaved} embedded earlier={EARLIER} {...props} />,
    )
  })
  await flush()
}
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function pick(names: string[]) {
  const input = el.querySelector<HTMLInputElement>('input[type=file][multiple]')!
  Object.defineProperty(input, 'files', {
    value: names.map((n) => new File([new Uint8Array([1])], n, { type: 'image/jpeg' })),
    configurable: true,
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  for (let i = 0; i < 5; i++) await flush()
}
const btn = (name: string | RegExp) =>
  [...el.querySelectorAll('button')].find((b) => {
    const n = b.getAttribute('aria-label') || b.textContent?.trim() || ''
    return typeof name === 'string' ? n === name : name.test(n)
  })
const click = async (name: string | RegExp) => {
  const b = btn(name)
  if (!b) throw new Error(`no button ${String(name)}`)
  await act(async () => b.click())
}
const design = (id: string) => el.querySelector<HTMLInputElement>(`input[aria-label="Design for ${id}"]`)!
async function waitFor(fn: () => unknown) {
  for (let i = 0; i < 60 && !fn(); i++) await flush()
}
const strip = () => el.querySelector('[role="group"][aria-label^="Design words for"]')

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  resetWordPadStore()
  enqueue.mockClear()
  onSaved.mockClear()
  wordPad.mockClear()
  let n = 0
  URL.createObjectURL = vi.fn(() => `blob:${++n}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('Classic Bulk Add: its own look, no word pad', () => {
  it('Classic’s inputs, no strip, no word pad, and no request for the shared words', async () => {
    setSkin('classic')
    await render()
    await pick(['a.jpg', 'b.jpg'])
    expect(el.querySelector('input[placeholder="e.g. Reactive Glaze Bowl"]')).not.toBeNull()
    expect(el.textContent).toContain('Variant name — used for every photo')
    expect(design('BRI5').placeholder).toBe('design (optional)')
    // Classic's box (sunken, rounded-lg, text-sm), 44 px since it has a row of its own (7 Dec).
    expect(design('BRI5').className).toContain('h-11')
    expect(design('BRI5').className).toContain('rounded-lg')
    expect(design('BRI5').className).toContain('text-sm')
    expect(strip()).toBeNull()
    expect(btn('Switch to word pad')).toBeUndefined()
    expect(btn(/^Photo BRI5/)).toBeUndefined()
    expect(btn('Remove photo BRI5')).toBeDefined()
    expect(el.querySelector('.wp-sheet-spacer')).toBeNull()
    expect(wordPad).not.toHaveBeenCalled()
  })

  it("Classic does not import the word pad's code", async () => {
    const src = (await import('./BulkAdd.tsx?raw')).default as string
    // The word pad's one switch (a constant, no code of the pad's) is the
    // only static import from it.
    expect(src).not.toMatch(/^import (?!type)[^\n]*'\.\.\/wordpad\/(?!flag')/m)
    expect(src).toMatch(/^import \{ WORDPAD_ON \} from '\.\.\/wordpad\/flag'/m)
  })
})

describe('Studio Bulk Add word strip', () => {
  it('the shared name is the word pad field, labelled for every photo, with no duplicate warning', async () => {
    setSkin('studio')
    await render()
    await waitFor(() => btn('Switch to word pad'))
    const name = el.querySelector<HTMLInputElement>('input[aria-label="Variant name — shared by every photo"]')!
    expect(name).not.toBeNull()
    expect(el.textContent).toContain('Variant name — shared by every photo')
    await act(async () => type(name, '(40x40cm) Seat cushion velvet blue'))
    // The same as BRI2, which would warn on a single SKU: not here.
    expect(el.textContent).not.toMatch(/Same name as/)
  })

  it('a word tapped names the active photo and moves on to the next unnamed one; keyboard boxes still work', async () => {
    setSkin('studio')
    await render()
    await pick(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'])
    await waitFor(() => strip())
    const name = el.querySelector<HTMLInputElement>('input[aria-label="Variant name — shared by every photo"]')!
    await act(async () => type(name, '(40x40cm) Seat cushion'))
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI5')
    expect(btn(/^Photo BRI5/)!.getAttribute('aria-pressed')).toBe('true')
    // Predicted first (this listing had "velvet" after the stem).
    const first = strip()!.querySelector('[aria-label="Words"] button')!
    expect(first.textContent).toBe('velvet')
    await click('velvet for BRI5')
    expect(design('BRI5').value).toBe('velvet')
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI6')
    // Keyboard: typing in a box names that photo, as before.
    await act(async () => design('BRI6').focus())
    await act(async () => type(design('BRI6'), 'kori'))
    expect(design('BRI6').value).toBe('kori')
    expect(el.textContent).toContain('2 of 4 named')
    // A word used already says so.
    await click(/^Next/)
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI7')
    expect(btn(/^velvet for BRI7, on 1 already/)).toBeDefined()
    expect(btn(/^velvet for BRI7/)!.textContent).toBe('velvet×1')
  })

  it('a tab chooser shows that tab’s words; Undo takes back the last tap; Auto next can be turned off', async () => {
    setSkin('studio')
    await render()
    await pick(['a.jpg', 'b.jpg'])
    await waitFor(() => strip())
    await click('Colour')
    expect(btn('Colour')!.getAttribute('aria-selected')).toBe('true')
    expect(btn('mustard for BRI5')).toBeDefined()
    await click('Auto next')
    expect(btn('Auto next')!.getAttribute('aria-pressed')).toBe('false')
    await click('blue for BRI5')
    await click('green for BRI5')
    expect(design('BRI5').value).toBe('Blue green')
    await click('Undo')
    expect(design('BRI5').value).toBe('Blue')
  })

  it('Next › goes to the next photo without a design, and Enter in a box does too', async () => {
    setSkin('studio')
    await render()
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    await waitFor(() => strip())
    await act(async () => type(design('BRI6'), 'peacock'))
    await click(/^Next/)
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI7')
    await act(async () => design('BRI7').focus())
    await act(async () => {
      design('BRI7').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI5')
    expect(document.activeElement).toBe(design('BRI5'))
  })

  it('what is queued is the same as Classic: the shared name, then the design, under the same identifiers', async () => {
    setSkin('studio')
    await render()
    await pick(['a.jpg', 'b.jpg'])
    await waitFor(() => strip())
    const name = el.querySelector<HTMLInputElement>('input[aria-label="Variant name — shared by every photo"]')!
    await act(async () => {
      type(name, '(40x40cm) Seat cushion')
      type(el.querySelector<HTMLInputElement>('input[placeholder="18.90"]')!, '20')
    })
    await click('velvet for BRI5')
    await act(async () => type(design('BRI6'), 'kori'))
    await click(/^List 2/)
    for (let i = 0; i < 5; i++) await flush()
    const drafts = enqueue.mock.calls.map((c) => c[0] as { identifier: string; variant_name: string })
    expect(drafts.map((d) => [d.identifier, d.variant_name])).toEqual([
      ['BRI5', '(40x40cm) Seat cushion velvet'],
      ['BRI6', '(40x40cm) Seat cushion kori'],
    ])
  })

  it('a photo is removed from the strip; the strip follows', async () => {
    setSkin('studio')
    await render()
    await pick(['a.jpg', 'b.jpg'])
    await waitFor(() => strip())
    await click('Remove photo BRI5')
    expect(el.querySelectorAll('input[aria-label^="Design for"]').length).toBe(1)
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI5')
  })

  it('crossing a grid row keeps Auto next off and keeps Undo (strip is not remounted)', async () => {
    setSkin('studio')
    await render()
    // Three across (no matchMedia here): BRI7 ends the first row.
    await pick(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg', 'f.jpg', 'g.jpg'])
    await waitFor(() => strip())
    const node = strip()
    const asked = wordPad.mock.calls.length
    await click('Auto next')
    for (let i = 0; i < 4; i++) await click(/^Next/)
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI9')
    expect(btn('Auto next')!.getAttribute('aria-pressed')).toBe('false')
    expect(strip()).toBe(node)
    // Not remounted, so the word list is not asked for again on each row.
    expect(wordPad.mock.calls.length).toBe(asked)
    // Auto next on, a tap on the last tile of a row: the strip moves down a row, Undo stays.
    await click('Auto next')
    await click(/^Next/) // BRI10
    await click(/^Next/) // BRI11
    await click(/^Next/) // BRI5
    await click(/^Next/) // BRI6
    await click(/^Next/) // BRI7, last of row one
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI7')
    await click('Colour')
    await click('blue for BRI7')
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI8')
    expect(btn('Undo')).toBeDefined()
    await click('Undo')
    expect(design('BRI7').value).toBe('')
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI7')
  })

  it("Remove photo from the strip can be undone: same place, same identifier, its URL kept until then", async () => {
    setSkin('studio')
    await render()
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    await waitFor(() => strip())
    await act(async () => type(design('BRI6'), 'kori'))
    await click(/^Photo BRI6/)
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI6')
    await click('Remove photo BRI6')
    expect(el.querySelectorAll('input[aria-label^="Design for"]').length).toBe(2)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    await click('Undo')
    expect(el.querySelectorAll('input[aria-label^="Design for"]').length).toBe(3)
    expect(design('BRI6').value).toBe('kori')
    expect(strip()!.getAttribute('aria-label')).toBe('Design words for BRI6')
    // Removed again, then a word tap replaces the Undo: now its URL is freed.
    await click('Remove photo BRI6')
    await click('Colour')
    await click(/^blue for /)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('sixty photos: a tap draws the strip and one tile again, not sixty', async () => {
    setSkin('studio')
    await render()
    await pick(Array.from({ length: 60 }, (_, i) => `p${i}.jpg`))
    await waitFor(() => strip())
    expect(el.querySelectorAll('input[aria-label^="Design for"]').length).toBe(60)
    const imgs = [...el.querySelectorAll('img')]
    const t0 = performance.now()
    await click('Colour')
    await click(/^blue for BRI5/)
    const ms = performance.now() - t0
    expect(design('BRI5').value).toBe('Blue')
    // Same <img> nodes: no tile was remounted.
    expect([...el.querySelectorAll('img')]).toEqual(imgs)
    expect(ms).toBeLessThan(1500)
  })
})
