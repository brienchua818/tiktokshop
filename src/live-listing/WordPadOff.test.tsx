// @vitest-environment happy-dom
/**
 * The word pad switched off (Brien, 5 Dec: "Remove the word pad feature
 * across the whole app first"), with its one flag, wordpad/flag.ts, as the
 * app ships it. Studio's name fields are plain boxes; Bulk Add keeps the
 * camera, a suffix and a Qty per photo, and a way to remove a photo; voice
 * and AI name still fill the field, tidied with the team's current words (one
 * silent read); nothing writes to the team's words.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { enqueue, onSaved, toSquareJpeg, wordPad, wordPadEdit, variantFromPhoto, voice, loaded } = vi.hoisted(() => ({
  enqueue: vi.fn(async (..._a: unknown[]) => {}),
  onSaved: vi.fn(async (_n: number, _r: boolean, _i: { partial: boolean }) => {}),
  toSquareJpeg: vi.fn(async (source: unknown, opts?: { target?: number }) =>
    opts?.target ? new Blob(['small']) : new Blob([`full:${(source as File).name}`]),
  ),
  wordPad: vi.fn(async () => ({ config: null, model: null })),
  wordPadEdit: vi.fn(async () => ({ config: null, applied: 0, ignored: [] })),
  variantFromPhoto: vi.fn(),
  voice: { fields: {} as Record<string, unknown> },
  loaded: [] as string[],
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: vi.fn(async () => {
        throw new Error('offline')
      }),
      listedSkus: vi.fn(async () => []),
      listingAllowance: vi.fn(async () => {
        throw new Error('offline')
      }),
      wordPad,
      wordPadEdit,
      variantFromPhoto,
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue,
  allDrafts: vi.fn(async () => []),
  removeDraft: vi.fn(async () => {}),
}))
// The pad's own chunks: noted if anything imports them.
vi.mock('../wordpad/WordPad', async (orig) => {
  loaded.push('WordPad')
  return orig()
})
vi.mock('../wordpad/BulkStrip', async (orig) => {
  loaded.push('BulkStrip')
  return orig()
})
vi.mock('../wordpad/Customise', async (orig) => {
  loaded.push('Customise')
  return orig()
})
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('./DraftQueue', () => ({ default: () => null }))
vi.mock('../capture/camera', async (orig) => ({ ...(await orig<typeof import('../capture/camera')>()), toSquareJpeg }))
vi.mock('./VoiceCapture', () => ({
  default: ({ onFields }: { onFields: (f: Record<string, unknown>) => void }) => (
    <button type="button" onClick={() => onFields(voice.fields)}>
      Voice
    </button>
  ),
}))
vi.mock('./PhotoBlock', () => ({
  default: ({ voice: v, aiName, onCapture }: { voice: React.ReactNode; aiName: React.ReactNode; onCapture: (b: Blob) => void }) => (
    <div>
      {v}
      {aiName}
      <button type="button" onClick={() => onCapture(new Blob(['jpeg'], { type: 'image/jpeg' }))}>
        Shoot
      </button>
    </div>
  ),
  ActionButton: ({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) => (
    <button type="button" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}))

import { WORDPAD_ON } from '../wordpad/flag'
import ListingDetail from './ListingDetail'
import BulkAdd from './BulkAdd'
import { editWordPad, getWordPadState, PENDING_KEY, resetWordPadStore } from '../wordpad/store'
import { allDrafts } from '../offline/queue'

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Cushions', supplier: null, default_weight_kg: null, created_at: '' } as never
const EARLIER = [
  { identifier: 'BRI1', name: '(40x40cm) Seat cushion velvet green' },
  { identifier: 'BRI2', name: '(40x40cm) Seat cushion velvet blue' },
]

let root: Root | null = null
let el: HTMLElement
async function mount(node: React.ReactNode) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root!.render(node))
  for (let i = 0; i < 10; i++) await flush()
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
  [...document.querySelectorAll('button')].find((b) => {
    const n = b.getAttribute('aria-label') || b.textContent?.trim() || ''
    return typeof name === 'string' ? n === name : name.test(n)
  })
const click = async (name: string | RegExp) => {
  const b = btn(name)
  if (!b) throw new Error(`no button ${String(name)}`)
  await act(async () => b.click())
  for (let i = 0; i < 5; i++) await flush()
}
const design = (id: string) => el.querySelector<HTMLInputElement>(`input[aria-label="Design for ${id}"]`)!
const qty = (id: string) => el.querySelector<HTMLInputElement>(`input[aria-label="Qty for ${id}"]`)!

/** Nothing of the word pad's own UI is on the page. */
function expectNoPad() {
  const text = document.body.textContent ?? ''
  expect(btn('Switch to word pad')).toBeUndefined()
  expect(btn(/^Switch to (the )?keyboard/i)).toBeUndefined()
  expect(btn(/✎ Edit|\+ Add word/)).toBeUndefined()
  expect(btn(/^Shorten/)).toBeUndefined()
  expect(btn(/^Same as/)).toBeUndefined()
  expect(btn('Auto next')).toBeUndefined()
  expect(document.querySelector('.wp-pad')).toBeNull()
  expect(document.querySelector('.wp-sheet-spacer')).toBeNull()
  expect(document.querySelector('[aria-label="Variant name, built with the word pad"]')).toBeNull()
  expect(document.querySelector('[aria-label^="Design words for"]')).toBeNull()
  expect(document.querySelector('[aria-label="Next words"], [aria-label="Words"]')).toBeNull()
  expect(text).not.toMatch(/Word pad|Customise|of \d+ named/)
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  resetWordPadStore()
  enqueue.mockClear()
  onSaved.mockClear()
  wordPad.mockClear()
  wordPadEdit.mockClear()
  variantFromPhoto.mockReset()
  let n = 0
  URL.createObjectURL = vi.fn(() => `blob:${++n}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('the switch', () => {
  it('is off as the app ships', () => {
    expect(WORDPAD_ON).toBe(false)
  })

  it('the pad’s own code is never imported, in Studio or Classic', async () => {
    for (const skin of ['studio', 'classic'] as const) {
      setSkin(skin)
      await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
      await act(async () => root?.unmount())
      await mount(<BulkAdd shop={shop} listing={listing} startIdentifier="BRI5" onSaved={onSaved} embedded earlier={EARLIER} />)
      await pick(['a.jpg'])
      await act(async () => root?.unmount())
      root = null
    }
    expect(loaded).toEqual([])
  })

  it('nothing writes to the team’s words, and an edit queued before stays on the phone unsent', async () => {
    localStorage.setItem(PENDING_KEY, JSON.stringify([{ op: 'addWord', tab: 'Items', word: 'Kori plate', id: 'x1' }]))
    resetWordPadStore()
    editWordPad([{ op: 'addWord', tab: 'Items', word: 'Tray' }])
    window.dispatchEvent(new Event('online'))
    await flush()
    expect(wordPadEdit).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!)).toHaveLength(1)
  })
})

describe('Studio single listing, word pad off', () => {
  it('the name is a plain box with the counter and buyer preview, and no word pad UI', async () => {
    setSkin('studio')
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    expectNoPad()
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
    expect(field).not.toBeNull()
    expect(field.readOnly).toBe(false)
    expect(field.getAttribute('inputmode')).toBe('text')
    await act(async () => type(field, 'Seat cushion velvet blue'))
    expect(field.value).toBe('Seat cushion velvet blue')
    expect(document.body.textContent).toContain('Buyers see “A1 Seat cushion velvet blue”')
    // Still counted against TikTok's ceiling. No backend has stated a figure
    // on this phone yet, so the proven 50 (shopLimits.ts), never a guess at 80.
    await act(async () => type(field, 'x'.repeat(60)))
    expect(document.body.textContent).toMatch(/\b50\/50\b/)
    expectNoPad()
    expect(wordPadEdit).not.toHaveBeenCalled()
  })

  it('says what buyers will see only when the name will be shortened (past 80)', async () => {
    setSkin('studio')
    // The backend told this phone 80 for HZ on an earlier read (shopLimits.ts).
    localStorage.setItem('tikshop.nameMax.HZ', '80')
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
    // 63 characters with the identifier: sent whole now, so no note.
    await act(async () => type(field, 'Seat cushion velvet blue with tassels extra large set of two'))
    expect(document.body.textContent).not.toContain('Buyers will see')
    await act(async () =>
      type(field, 'Seat cushion velvet blue with tassels extra large set of two in a gift box with ribbon'),
    )
    expect(document.querySelector('[data-testid="buyer-sees-note"]')?.textContent).toBe(
      'Buyers will see: “A1 Seat cushion velvet blue with tassels extra large set of two in a gift box”',
    )
    expectNoPad()
  })

  it('warns when an earlier variation of this listing already has the name', async () => {
    vi.mocked(allDrafts).mockResolvedValue([
      { identifier: 'A0', listing_id: 'L1', variant_name: 'Seat cushion velvet blue', created_at: '2026-12-05T10:00:00Z' },
    ] as never)
    try {
      setSkin('studio')
      await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
      await act(async () => type(field, 'Seat cushion velvet green'))
      expect(document.body.textContent).not.toContain('Same name as')
      await act(async () => type(field, '  seat cushion  Velvet blue '))
      expect(document.body.textContent).toContain('Same name as A0 — change a word so buyers can tell them apart.')
      expectNoPad()
    } finally {
      vi.mocked(allDrafts).mockResolvedValue([])
    }
  })

  it('reads the team’s current words once, silently, and sends no queued edit', async () => {
    localStorage.setItem(PENDING_KEY, JSON.stringify([{ op: 'addWord', tab: 'Items', word: 'Zebra', id: 'z1' }]))
    resetWordPadStore()
    wordPad.mockResolvedValueOnce({
      config: { ...getWordPadState().base, version: 99 },
      model: null,
    } as never)
    setSkin('studio')
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    expect(wordPad).toHaveBeenCalledTimes(1)
    expect(getWordPadState().base.version).toBe(99)
    await act(async () => root?.unmount())
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    expect(wordPad).toHaveBeenCalledTimes(1)
    expect(wordPadEdit).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(PENDING_KEY)!)).toHaveLength(1)
  })

  it('Classic never reads the word list', async () => {
    setSkin('classic')
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    expect(wordPad).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('Too long for TikTok')
    expect(document.body.textContent).not.toContain('Buyers will see')
  })

  it('voice still fills the field, tidied, with Undo snap', async () => {
    setSkin('studio')
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    voice.fields = { spoken: 'forty by forty sit kushan velvet blue', price: '18.90' }
    await click('Voice')
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
    expect(field.value).toBe('(40x40cm) Seat cushion velvet blue')
    expect(document.body.textContent).toContain('Said: “forty by forty sit kushan velvet blue”')
    await click(/^Undo snap/)
    expect(field.value).toBe('forty by forty sit kushan velvet blue')
    expectNoPad()
    expect(wordPadEdit).not.toHaveBeenCalled()
  })

  it('AI name still fills the field in the team’s format', async () => {
    setSkin('studio')
    await mount(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
    variantFromPhoto.mockResolvedValue({ variant_name: '40 x 40 cm Seat Cushion, Velvet, Blue', material: null, problems: [] })
    await click('Shoot')
    await click('AI name')
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
    expect(field.value).toBe('(40x40cm) Seat cushion velvet blue')
    expect(document.body.textContent).toContain('AI wrote:')
    expectNoPad()
    expect(wordPadEdit).not.toHaveBeenCalled()
  })
})

describe('Studio Bulk Add, word pad off', () => {
  const render = (props: Partial<Parameters<typeof BulkAdd>[0]> = {}) =>
    mount(<BulkAdd shop={shop} listing={listing} startIdentifier="BRI5" onSaved={onSaved} embedded earlier={EARLIER} {...props} />)

  it('a plain shared name, no strip; each photo keeps its suffix and Qty and lists with them', async () => {
    setSkin('studio')
    await render({ initial: { name: '', price: '12', stock: '1', cost: '' } })
    const name = el.querySelector<HTMLInputElement>('input[aria-label="Variant name — shared by every photo"]')!
    expect(name).not.toBeNull()
    await act(async () => type(name, 'Storage box w wheel'))
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    expectNoPad()
    // The in-app camera is still there.
    expect(btn('Take photo')).toBeDefined()
    await act(async () => type(design('BRI5'), 'blue'))
    await act(async () => type(design('BRI6'), 'yellow'))
    await act(async () => type(design('BRI7'), 'pink'))
    await click('One more for BRI6')
    await click('One more for BRI6')
    await act(async () => type(qty('BRI7'), '2'))
    await click(/^List 3/)
    const drafts = enqueue.mock.calls.map((c) => c[0] as { identifier: string; variant_name: string; stock: number; price: string })
    expect(drafts.map((d) => [d.identifier, d.variant_name, d.stock, d.price])).toEqual([
      ['BRI5', 'Storage box w wheel blue', 1, '12'],
      ['BRI6', 'Storage box w wheel yellow', 3, '12'],
      ['BRI7', 'Storage box w wheel pink', 2, '12'],
    ])
    expect(wordPad).not.toHaveBeenCalled()
    expect(wordPadEdit).not.toHaveBeenCalled()
  })

  it('Enter in a suffix box goes to the next photo', async () => {
    setSkin('studio')
    await render({ initial: { name: 'Tray', price: '12', stock: '1', cost: '' } })
    await pick(['a.jpg', 'b.jpg'])
    design('BRI5').focus()
    await act(async () => type(design('BRI5'), 'blue'))
    await act(async () => {
      design('BRI5').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(document.activeElement).toBe(design('BRI6'))
  })

  it('each row removes its own photo, and Undo puts it back in place', async () => {
    setSkin('studio')
    await render({ initial: { name: 'Tray', price: '12', stock: '1', cost: '' } })
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    await act(async () => type(design('BRI6'), 'green'))
    await click('Remove photo BRI6')
    expect(el.querySelectorAll('input[aria-label^="Design for"]')).toHaveLength(2)
    expect(design('BRI6').value).toBe('')
    expect(el.textContent).toContain('Photo removed.')
    await click('Undo')
    expect(el.querySelectorAll('input[aria-label^="Design for"]')).toHaveLength(3)
    expect(design('BRI6').value).toBe('green')
    expect(el.textContent).not.toContain('Photo removed.')
  })
})
