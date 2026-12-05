// @vitest-environment happy-dom
/**
 * Voice and AI name in the team's words (Studio, 5 Dec). In Studio the
 * answer is snapped to the shared word list and the team's format before it
 * lands in the field, with the words as said one tap away. Classic is exactly
 * as before: the answer as given, and the AI request as it always was.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { variantFromPhoto, voice } = vi.hoisted(() => ({
  variantFromPhoto: vi.fn(),
  voice: { fields: {} as Record<string, unknown> },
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
      wordPad: vi.fn(async () => {
        throw new Error('offline')
      }),
      variantFromPhoto,
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue: vi.fn(async () => {}),
  allDrafts: vi.fn(async () => []),
  removeDraft: vi.fn(async () => {}),
}))
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('./DraftQueue', () => ({ default: () => null }))
// The microphone and the camera, replaced by buttons that hand over a result.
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

import ListingDetail from './ListingDetail'
import { resetWordPadStore } from '../wordpad/store'

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Cushions', supplier: null, default_weight_kg: null, created_at: '' } as never

let root: Root | null = null
async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
  })
  for (let i = 0; i < 30 && !document.querySelector('[aria-label="Switch to word pad"]'); i++) await flush()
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
const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Variant name"]')!
const price = () => document.querySelector<HTMLInputElement>('input[aria-label="Price in Singapore dollars"]')!

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  resetWordPadStore()
  variantFromPhoto.mockReset()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('Voice in the team’s words', () => {
  it('Studio: the item as said is snapped before it lands, and Undo snap puts the words back', async () => {
    setSkin('studio')
    await render()
    voice.fields = {
      name: 'Seat Cushion',
      variant: 'Velvet Blue',
      spoken: 'forty by forty sit kushan velvet blue',
      price: '18.90',
    }
    await click('Voice')
    expect(field().value).toBe('(40x40cm) Seat cushion velvet blue')
    expect(price().value).toBe('18.90')
    expect(document.body.textContent).toContain('Said: “forty by forty sit kushan velvet blue”')
    await click(/^Undo snap/)
    expect(field().value).toBe('forty by forty sit kushan velvet blue')
    expect(btn(/^Undo snap/)).toBeUndefined()
  })

  it('Studio: an older backend (no spoken words) snaps the variant as given; a change of case alone offers no undo', async () => {
    setSkin('studio')
    await render()
    voice.fields = { name: 'Seat Cushion', variant: 'Velvet Blue' }
    await click('Voice')
    expect(field().value).toBe('Velvet blue')
    expect(btn(/^Undo snap/)).toBeUndefined()
  })

  it('Studio: the undo goes once the name is edited', async () => {
    setSkin('studio')
    await render()
    voice.fields = { spoken: 'forty by forty seat kushan' }
    await click('Voice')
    expect(btn(/^Undo snap/)).toBeDefined()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(field(), '(40x40cm) Seat cushion green')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(btn(/^Undo snap/)).toBeUndefined()
  })

  it('Studio (fix pass): Singlish fillers, a repeated word, and the price and stock heard are not left in the name', async () => {
    setSkin('studio')
    await render()
    voice.fields = {
      variant: 'Velvet Blue',
      spoken: 'seat cushion velvet blue twenty five dollars four pieces',
      price: '25',
      stock: 4,
    }
    await click('Voice')
    expect(field().value).toBe('Seat cushion velvet blue')
    expect(price().value).toBe('25')
    for (const [said, name] of [
      ['rattan basket lor', 'Rattan basket'],
      ['storage box grey liddat', 'Storage box grey'],
      ['seat cushion velvet blue one', 'Seat cushion velvet blue'],
      ['cushion velvet blue can or not', 'Cushion velvet blue'],
      ['rattan basket large large', 'Rattan basket large'],
    ] as const) {
      voice.fields = { spoken: said }
      await click('Voice')
      expect(field().value).toBe(name)
    }
  })

  it('Studio (fix pass): a stock heard is not taken off a count that is part of the name', async () => {
    setSkin('studio')
    await render()
    voice.fields = { spoken: 'three piece knife set', stock: 3 }
    await click('Voice')
    expect(field().value).toBe('3pcs Knife set')
  })

  it('Studio (safer pass): a stock heard is not taken off a count after "set of"', async () => {
    setSkin('studio')
    await render()
    voice.fields = { spoken: 'bowls set of four', stock: 4, price: '20' }
    await click('Voice')
    expect(field().value).toBe('Bowls set of 4')
  })

  it('Classic: exactly as before — the variant as heard, never snapped, no undo', async () => {
    setSkin('classic')
    await render()
    voice.fields = { name: 'Seat Cushion', variant: 'Velvet Blue', spoken: 'forty by forty sit kushan velvet blue' }
    await click('Voice')
    expect(field().value).toBe('Velvet Blue')
    expect(btn(/^Undo snap/)).toBeUndefined()
  })
})

describe('AI name in team style', () => {
  it('Studio: sends the team style (identifier, budget, word list) and snaps the answer to team format', async () => {
    setSkin('studio')
    await render()
    variantFromPhoto.mockResolvedValue({ variant_name: '40 x 40 cm Seat Cushion, Velvet, Blue', material: null, problems: [] })
    await click('Shoot')
    await click('AI name')
    expect(variantFromPhoto).toHaveBeenCalledTimes(1)
    const [, title, hint, style] = variantFromPhoto.mock.calls[0]!
    expect(title).toBe('Cushions')
    expect(hint).toBeUndefined()
    expect(style.identifier).toBe('A1')
    expect(style.max_len).toBe(47)
    expect(style.vocab.tabs[0].n).toBe('Items')
    expect(style.vocab.tabs[0].w).toContain('Seat cushion')
    expect(Array.isArray(style.examples)).toBe(true)
    expect(field().value).toBe('(40x40cm) Seat cushion velvet blue')
  })

  it("Studio: the model's own answer is one tap away (Undo snap), and its hyphens and words are not bent", async () => {
    setSkin('studio')
    await render()
    variantFromPhoto.mockResolvedValue({ variant_name: '45 x 45 cm Anti-slip Scandinavian style mat', material: null, problems: [] })
    await click('Shoot')
    await click('AI name')
    expect(field().value).toBe('(45x45cm) Anti-slip Scandinavian style mat')
    expect(document.body.textContent).toContain('AI wrote: “45 x 45 cm Anti-slip Scandinavian style mat”')
    await click(/^Undo snap/)
    expect(field().value).toBe('45 x 45 cm Anti-slip Scandinavian style mat')
  })

  it('Studio (fix pass): an answer of spaces or emoji alone leaves the field empty and says so; emoji inside a name are dropped', async () => {
    setSkin('studio')
    await render()
    variantFromPhoto.mockResolvedValue({ variant_name: '   ', material: null, problems: [] })
    await click('Shoot')
    await click('AI name')
    expect(field().value).toBe('')
    expect(document.body.textContent).toContain('The AI gave no name for this photo')
    variantFromPhoto.mockResolvedValue({ variant_name: 'Seat cushion 🔥 velvet blue', material: null, problems: [] })
    await click('AI name')
    expect(field().value).toBe('Seat cushion velvet blue')
  })

  it('Studio (fix pass): the size the AI put last goes first, and the item before its material and colour', async () => {
    setSkin('studio')
    await render()
    variantFromPhoto.mockResolvedValue({ variant_name: 'Quilt cover turquoise (270x220cm)', material: null, problems: [] })
    await click('Shoot')
    await click('AI name')
    expect(field().value).toBe('(270x220cm) Quilt cover turquoise')
    variantFromPhoto.mockResolvedValue({ variant_name: 'Velvet Seat Cushion 40x40cm, Blue', material: null, problems: [] })
    await click('AI name')
    expect(field().value).toBe('(40x40cm) Seat cushion velvet blue')
  })

  it('Studio (safer pass): text typed while the AI is reading is kept, and the answer does not replace it', async () => {
    setSkin('studio')
    await render()
    let answer: (v: unknown) => void = () => {}
    variantFromPhoto.mockReturnValue(new Promise((r) => (answer = r)))
    await click('Shoot')
    await click('AI name')
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      set.call(field(), 'Kori plate')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => answer({ variant_name: '40 x 40 cm Seat Cushion, Velvet, Blue', material: null, problems: [] }))
    for (let i = 0; i < 5; i++) await flush()
    expect(field().value).toBe('Kori plate')
    expect(btn(/^Undo snap/)).toBeUndefined()
    // Untouched, the answer lands as before.
    variantFromPhoto.mockResolvedValue({ variant_name: 'Quilt cover turquoise (270x220cm)', material: null, problems: [] })
    await click('AI name')
    expect(field().value).toBe('(270x220cm) Quilt cover turquoise')
  })

  it('Studio: a failure leaves the field as typed and says so', async () => {
    setSkin('studio')
    await render()
    variantFromPhoto.mockRejectedValue(new Error('The AI gave no reply after 30s.'))
    await click('Shoot')
    await click('AI name')
    expect(field().value).toBe('')
    expect(document.body.textContent).toContain('Could not read the photo: The AI gave no reply after 30s.')
  })

  it('Classic: the request as it always was, and the answer as given', async () => {
    setSkin('classic')
    await render()
    variantFromPhoto.mockResolvedValue({ variant_name: 'Blue Velvet Seat Cushion', material: null, problems: [] })
    await click('Shoot')
    await click('AI name')
    expect(variantFromPhoto.mock.calls[0]!.length).toBe(3)
    expect(field().value).toBe('Blue Velvet Seat Cushion')
  })
})
