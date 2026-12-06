// @vitest-environment happy-dom
/**
 * Two findings from the 29 Nov audit, on the single-SKU form.
 *
 * 1. List waited for the backend's number claim (up to 30 s on weak 4G) and
 *    only then cleared the form, wiping the next item the operator had
 *    started meanwhile.
 * 2. When the listed-SKU read failed on open, the prefix was never seeded from
 *    the live read, so a BRI listing offered A1 and claimed in the A series.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useEffect } from 'react'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  reserve: vi.fn(),
  listed: vi.fn(),
  live: null as unknown,
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: h.reserve,
      listedSkus: h.listed,
      listingAllowance: vi.fn(async () => {
        throw new Error('offline')
      }),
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
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  toSquareJpeg: vi.fn(async (f: Blob) => f),
}))
vi.mock('../lib/bytes', () => ({ toBase64: vi.fn(async () => 'AAAA') }))
// The queue reports the live read up to the screen; here it reports `h.live`.
vi.mock('./DraftQueue', () => ({
  default: ({ onLive }: { onLive: (s: unknown) => void }) => {
    useEffect(() => {
      if (h.live) onLive(h.live)
    }, [onLive])
    return null
  },
}))

import ListingDetail from './ListingDetail'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((a) => { resolve = a })
  return { promise, resolve }
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Trays', supplier: null, default_weight_kg: null, created_at: '' } as never
const at = (prefix: string, seq: number) => ({ identifier: prefix + seq, prefix, seq })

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
}
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const input = (label: string) => el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
const listButton = () =>
  [...el.querySelectorAll('button')].find((b) => /^(List [A-Z]+\d+|Listing…|Reserving [A-Z]+\d+…)$/.test(b.textContent?.trim() ?? ''))!
async function addPhoto() {
  const file = el.querySelector('[data-testid="photo-library-input"]') as HTMLInputElement
  Object.defineProperty(file, 'files', { value: [new Blob(['x'], { type: 'image/jpeg' })], configurable: true })
  await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
}
async function fill(name: string, price: string, stock: string) {
  await addPhoto()
  await act(async () => {
    type(input('Variant name'), name)
    type(input('Price in Singapore dollars'), price)
    type(input('Stock'), stock)
  })
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  h.reserve.mockReset()
  h.listed.mockReset()
  h.live = null
  if (!URL.createObjectURL) (URL as { createObjectURL: unknown }).createObjectURL = () => 'blob:x'
  if (!URL.revokeObjectURL) (URL as { revokeObjectURL: unknown }).revokeObjectURL = () => {}
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
})

describe('List does not wait for the number claim (audit, 29 Nov)', () => {
  it('clears at once, and keeps the next item entered while the claim is out', async () => {
    h.listed.mockResolvedValue([{ seller_sku: 'A1', title: null }])
    const slow = deferred<ReturnType<typeof at>>()
    h.reserve.mockResolvedValueOnce(at('A', 2)).mockReturnValueOnce(slow.promise)
    await render()
    expect(listButton().textContent).toBe('List A2')

    await fill('Teal tray', '12', '3')
    await act(async () => listButton().click())
    await flush()

    // The claim is still out, and the form is already free for the next item.
    expect(h.reserve).toHaveBeenCalledTimes(2)
    expect(listButton().textContent).not.toBe('Listing…')
    // But List waits for the number to be ours: a local guess could be the
    // number the other phone was just given (review, 29 Nov audit).
    expect(listButton().textContent).toMatch(/^Reserving A\d+…$/)
    expect(listButton().disabled).toBe(true)
    expect(input('Variant name').value).toBe('')
    expect(input('Price in Singapore dollars').value).toBe('')

    await fill('Blue tray', '15', '2')
    await act(async () => { slow.resolve(at('A', 3)) })
    await flush()

    expect(input('Variant name').value).toBe('Blue tray')
    expect(input('Price in Singapore dollars').value).toBe('15')
    expect(input('Stock').value).toBe('2')
    expect(listButton().textContent).toBe('List A3')
  })
})

describe('Prefix seeding on a slow open (audit, 29 Nov)', () => {
  it('seeds from the live read when the listed-SKU read has not answered', async () => {
    h.listed.mockReturnValue(new Promise(() => {}))
    h.reserve.mockImplementation(async (_l: string, prefix: string) => at(prefix, 41))
    h.live = {
      listing_id: 'L1', title: 'Trays', product_status: 'ACTIVATE', audit_reasons: [],
      variations_on_tiktok: 40, max_skus: 100, checked_at: '',
      variants: Array.from({ length: 40 }, (_, i) => ({
        identifier: `BRI${i + 1}`, variant: 'x', price: '1', status: 'ACTIVATE', external: false,
      })),
    }
    await render()
    expect(listButton().textContent).toBe('List BRI41')
    expect(h.reserve.mock.calls.every((c) => c[1] === 'BRI')).toBe(true)
  })

  it('makes no claim in the default series while nothing has answered', async () => {
    h.listed.mockReturnValue(new Promise(() => {}))
    h.reserve.mockImplementation(async (_l: string, prefix: string) => at(prefix, 1))
    await render()
    expect(h.reserve).not.toHaveBeenCalled()
  })

  it('claims once a read confirms the listing is empty', async () => {
    h.listed.mockResolvedValue([])
    h.reserve.mockImplementation(async (_l: string, prefix: string) => at(prefix, 1))
    await render()
    expect(h.reserve).toHaveBeenCalledWith('L1', 'A', 1)
    expect(listButton().textContent).toBe('List A1')
  })
})

describe('the raised limits (owner, 6 Dec: 150 variations, 80-character names)', () => {
  const liveWith = (over: Record<string, unknown>) => ({
    listing_id: 'L1', title: 'Trays', product_status: 'ACTIVATE', audit_reasons: [],
    variations_on_tiktok: 40, max_skus: 150, value_name_max: 80, checked_at: '',
    variants: Array.from({ length: 40 }, (_, i) => ({
      identifier: `BRI${i + 1}`, variant: 'x', price: '1', status: 'ACTIVATE', external: false,
    })),
    ...over,
  })
  const note = () => el.querySelector('[data-testid="buyer-sees-note"]')?.textContent ?? null
  const LONG = 'Hand thrown reactive glaze stoneware dinner plate with gold rim'

  beforeEach(() => {
    h.listed.mockResolvedValue([])
    h.reserve.mockImplementation(async (_l: string, prefix: string) => at(prefix, 41))
  })

  it('the header counts against the cap the backend states', async () => {
    h.live = liveWith({ max_skus: 150 })
    await render()
    expect(el.textContent).toContain('40/150')
    await act(async () => root?.unmount())
    h.live = liveWith({ max_skus: 100 })
    await render()
    expect(el.textContent).toContain('40/100')
  })

  it('Classic: a 66-character name goes whole at 80, with no note', async () => {
    const { setSkin } = await import('../lib/skin')
    setSkin('classic')
    h.live = liveWith({})
    await render()
    await act(async () => type(input('Variant name'), LONG))
    expect(el.textContent).toContain(`BRI41 ${LONG}`)
    expect(el.textContent).toContain('/80')
    expect(note()).toBeNull()
  })

  it('Classic: on a shop TikTok held to 50, the clip is said, not silent', async () => {
    const { setSkin } = await import('../lib/skin')
    setSkin('classic')
    h.live = liveWith({ value_name_max: 50 })
    await render()
    await act(async () => type(input('Variant name'), LONG))
    // Classic: the preview line itself becomes the note, not a second copy.
    expect(note()).toBe('Buyers will see: “BRI41 Hand thrown reactive glaze stoneware dinner” · 49/50')
    expect(el.textContent.match(/stoneware dinner/g)?.length).toBe(1)
  })

  it('an older backend (no value_name_max, clips at 50): the note shows at /50, never a silent clip', async () => {
    const { setSkin } = await import('../lib/skin')
    setSkin('classic')
    h.live = liveWith({ value_name_max: undefined, max_skus: undefined })
    await render()
    expect(el.textContent).toContain('40/100')
    await act(async () => type(input('Variant name'), LONG))
    expect(note()).toMatch(/^Buyers will see: “BRI41 Hand thrown reactive glaze stoneware dinner” · 49\/50$/)
  })

  it('Studio: the note appears only once the name passes the limit', async () => {
    const { setSkin } = await import('../lib/skin')
    setSkin('studio')
    try {
      h.live = liveWith({})
      await render()
      await act(async () => type(input('Variant name'), LONG))
      expect(note()).toBeNull()
      await act(async () => type(input('Variant name'), `${LONG} and matching saucer in a box`))
      expect(note()).toMatch(/^Buyers will see: “BRI41 Hand thrown/)
    } finally {
      setSkin('classic')
    }
  })
})
