// @vitest-environment happy-dom
/**
 * "Same": repeat the previous variation's name, from inside the Variant name
 * box (Brien, 6 Dec). The pure choice of name first, then the real form in
 * both looks: what it offers, when it hides, what a tap does and does not do.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSkin } from '../lib/skin'
import { bareName, offerRepeat, previousName } from './RepeatName'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('previousName', () => {
  const earlier = [
    { identifier: 'B15', name: 'Floor lamp' },
    { identifier: 'OA27', name: '220x270cm - Quilt' },
  ]

  it('takes the last save from this form over the listing history', () => {
    expect(previousName({ identifier: 'B16', name: 'Rattan basket' }, earlier)).toBe('Rattan basket')
  })

  it('falls back to the newest variation on the listing (earlier is oldest first)', () => {
    expect(previousName(null, earlier)).toBe('220x270cm - Quilt')
  })

  it('skips a nameless newest variation', () => {
    expect(previousName(null, [...earlier, { identifier: 'OA28', name: '' }])).toBe('220x270cm - Quilt')
  })

  it('is empty with nothing to repeat', () => {
    expect(previousName(null, [])).toBe('')
    expect(previousName({ identifier: 'A1', name: '   ' }, [])).toBe('')
  })

  it.each([
    ['OA27 220x270cm - Quilt', 'OA27', '220x270cm - Quilt'],
    ['B16 Rattan basket', 'B16', 'Rattan basket'],
    ['b16:  Rattan  basket', 'B16', 'Rattan basket'],
    ['B016 Rattan basket', 'B16', 'Rattan basket'],
    // Names that start with digits keep them.
    ['220x270cm - Quilt', 'OA27', '220x270cm - Quilt'],
    ['220x270cm - Quilt', 'B16', '220x270cm - Quilt'],
    // Only the variation's own identifier goes, not a code that is the name.
    ['E27 Lamp holder', 'B16', 'E27 Lamp holder'],
    ['B16 E27 Lamp holder', 'B16', 'E27 Lamp holder'],
    // Made in Seller Center: no identifier, nothing taken off.
    ['Diatomite Absorbent Mat', '', 'Diatomite Absorbent Mat'],
  ])('bareName(%j on %j) is %j', (name, id, want) => {
    expect(bareName(name, id)).toBe(want)
  })

  it('strips the identifier from a saved name that carries it', () => {
    expect(previousName({ identifier: 'OA27', name: 'OA27 220x270cm - Quilt' }, [])).toBe('220x270cm - Quilt')
  })
})

describe('offerRepeat', () => {
  it('hides with nothing to offer, and when the box already holds the name', () => {
    expect(offerRepeat('', '')).toBe(false)
    expect(offerRepeat('Teal tray', '')).toBe(true)
    expect(offerRepeat('Teal tray', '   ')).toBe(true)
    expect(offerRepeat('Teal tray', 'Teal')).toBe(true)
    expect(offerRepeat('Teal tray', ' teal  T')).toBe(true)
    expect(offerRepeat('Teal tray', 'Teal tray')).toBe(false)
    expect(offerRepeat('Teal tray', '  teal   TRAY ')).toBe(false)
  })

  it('stays hidden once a colour is added, so a second tap cannot wipe it', () => {
    expect(offerRepeat('Teal tray', 'Teal tray blue')).toBe(false)
    expect(offerRepeat('Showroom Floor Lamp', 'Showroom Floor Lamp Blue')).toBe(false)
  })

  it('is not offered over words of their own, so a tap cannot replace them', () => {
    expect(offerRepeat('Showroom Floor Lamp', 'Red')).toBe(false)
    expect(offerRepeat('220x270cm - Quilt', '220x200')).toBe(false)
  })
})

// ---- the real form ------------------------------------------------------

const h = vi.hoisted(() => ({
  live: null as unknown,
  enqueue: vi.fn(async () => {}),
  seq: 2,
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: vi.fn(async () => ({ identifier: `OA${h.seq}`, prefix: 'OA', seq: h.seq++ })),
      listedSkus: vi.fn(async () => [{ seller_sku: 'OA1', title: null }]),
      listingAllowance: vi.fn(async () => {
        throw new Error('offline')
      }),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue: h.enqueue,
  allDrafts: vi.fn(async () => []),
  removeDraft: vi.fn(async () => {}),
}))
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  toSquareJpeg: vi.fn(async (f: Blob) => f),
}))
vi.mock('../lib/bytes', () => ({ toBase64: vi.fn(async () => 'AAAA') }))
vi.mock('./DraftQueue', () => ({
  default: ({ onLive }: { onLive: (s: unknown) => void }) => {
    useEffect(() => {
      if (h.live) onLive(h.live)
    }, [onLive])
    return null
  },
}))

import ListingDetail from './ListingDetail'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Quilts', supplier: null, default_weight_kg: null, created_at: '' } as never
const liveVariant = (identifier: string, variant: string, created_at: string) => ({
  identifier, variant, created_at, price: '10', status: 'pushed', external: false, tiktok_sku_id: '1', image_url: '',
  created_by: '', on_tiktok: true, under_review: false, unaccounted: false, removed: false,
  stock_set: 1, stock_available: 1, sold: 0, cancelled: 0,
})

let root: Root | null = null
let el: HTMLElement
async function render() {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => {
    root!.render(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
  })
  await flush()
  await flush()
}
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const input = (label: string) => el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
const name = () => input('Variant name')
const price = () => input('Price in Singapore dollars')
const stock = () => input('Stock')
const repeat = () => el.querySelector('button[aria-label^="Repeat previous name"]') as HTMLButtonElement | null
const listButton = () =>
  [...el.querySelectorAll('button')].find((b) => /\blist [A-Z]+\d+$|^Listing…$|^Reserving/i.test(b.textContent?.trim() ?? ''))!
async function save(variant: string) {
  const file = el.querySelector('[data-testid="photo-library-input"]') as HTMLInputElement
  Object.defineProperty(file, 'files', { value: [new Blob(['x'], { type: 'image/jpeg' })], configurable: true })
  await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
  await act(async () => {
    type(name(), variant)
    type(price(), '12')
    type(stock(), '3')
  })
  await act(async () => listButton().click())
  await flush()
  await flush()
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  h.live = null
  h.seq = 2
  h.enqueue.mockClear()
  if (!URL.createObjectURL) (URL as { createObjectURL: unknown }).createObjectURL = () => 'blob:x'
  if (!URL.revokeObjectURL) (URL as { revokeObjectURL: unknown }).revokeObjectURL = () => {}
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe.each(['studio', 'classic'] as const)('"Same" in the Variant name box (%s)', (look) => {
  beforeEach(() => setSkin(look))

  it('is not there on a listing with no variations yet', async () => {
    await render()
    expect(repeat()).toBeNull()
  })

  it('offers the newest variation on the listing before anything is saved, without its identifier', async () => {
    h.live = {
      listing_id: 'L1', title: 'Quilts', product_status: 'ACTIVATE', audit_reasons: [], variations_on_tiktok: 2,
      max_skus: 100, checked_at: new Date().toISOString(),
      variants: [
        liveVariant('OA27', 'OA27 220x270cm - Quilt', '2026-12-06T02:00:00Z'),
        liveVariant('B16', 'B16 Floor lamp', '2026-12-05T02:00:00Z'),
      ],
    }
    await render()
    expect(repeat()?.getAttribute('aria-label')).toBe('Repeat previous name: 220x270cm - Quilt')
  })

  it('after a save, offers that name, ahead of the listing history', async () => {
    h.live = {
      listing_id: 'L1', title: 'Quilts', product_status: 'ACTIVATE', audit_reasons: [], variations_on_tiktok: 1,
      max_skus: 100, checked_at: new Date().toISOString(),
      // Newer than this save by the clock: the session's own save still wins.
      variants: [liveVariant('OA27', 'OA27 220x270cm - Quilt', '2099-01-01T00:00:00Z')],
    }
    await render()
    await save('King size quilt blue')
    expect(h.enqueue).toHaveBeenCalledTimes(1)
    expect(name().value).toBe('')
    expect(repeat()?.getAttribute('aria-label')).toBe('Repeat previous name: King size quilt blue')
  })

  it('fills the box, puts the cursor at the end, hides itself, and saves nothing', async () => {
    await render()
    await save('220x270cm - Quilt')
    expect(h.enqueue).toHaveBeenCalledTimes(1)
    // The box takes right padding only while the button shows.
    expect(name().style.paddingRight).not.toBe('')

    const b = repeat()!
    const down = new Event('pointerdown', { bubbles: true, cancelable: true })
    b.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    await act(async () => b.click())
    await flush()

    expect(name().value).toBe('220x270cm - Quilt')
    expect(document.activeElement).toBe(name())
    expect(name().selectionStart).toBe('220x270cm - Quilt'.length)
    expect(name().selectionEnd).toBe('220x270cm - Quilt'.length)
    // Nothing else touched, nothing saved.
    expect(price().value).toBe('')
    expect(stock().value).toBe('')
    expect(h.enqueue).toHaveBeenCalledTimes(1)
    // No photo, price or stock: List stays shut, and nothing is being listed.
    expect(listButton().disabled).toBe(true)
    expect(listButton().textContent).not.toBe('Listing…')
    // The box already holds it: no button, no padding.
    expect(repeat()).toBeNull()
    expect(name().style.paddingRight).toBe('')

    // Adding a colour keeps it hidden and the padding off: a second tap
    // cannot wipe the colour.
    await act(async () => type(name(), '220x270cm - Quilt blue'))
    expect(repeat()).toBeNull()
    expect(name().style.paddingRight).toBe('')
    // Back to the start of the name: offered again.
    await act(async () => type(name(), '220x'))
    expect(repeat()).not.toBeNull()
  })

  it('is not offered over words of their own', async () => {
    await render()
    await save('Teal tray')
    await act(async () => type(name(), 'Red'))
    expect(repeat()).toBeNull()
    expect(name().value).toBe('Red')
  })

  it('adds no row: the button sits inside the box wrapper', async () => {
    await render()
    await save('Teal tray')
    const b = repeat()!
    expect(b.parentElement).toBe(name().parentElement)
    expect(b.className).toContain('absolute')
    expect(b.className).toContain('inset-y-0')
    expect(b.className).toContain('min-w-11')
  })
})

describe('"Same" and the duplicate-name warning (studio)', () => {
  beforeEach(() => setSkin('studio'))
  const warning = () => [...el.querySelectorAll('p')].find((p) => /^Same name as /.test(p.textContent ?? '')) ?? null

  it('does not warn about the name it just filled, but does once the operator types it', async () => {
    h.live = {
      listing_id: 'L1', title: 'Quilts', product_status: 'ACTIVATE', audit_reasons: [], variations_on_tiktok: 1,
      max_skus: 100, checked_at: new Date().toISOString(),
      variants: [liveVariant('B15', 'B15 Showroom Floor Lamp', '2026-12-05T02:00:00Z')],
    }
    await render()
    await act(async () => repeat()!.click())
    await flush()
    expect(name().value).toBe('Showroom Floor Lamp')
    expect(warning()).toBeNull()
    // A colour added: still no warning (it is a new name now).
    await act(async () => type(name(), 'Showroom Floor Lamp Blue'))
    expect(warning()).toBeNull()
    // The same name typed by hand still warns, as before.
    await act(async () => type(name(), 'Showroom Floor Lamp'))
    expect(warning()?.textContent).toContain('B15')
  })
})
