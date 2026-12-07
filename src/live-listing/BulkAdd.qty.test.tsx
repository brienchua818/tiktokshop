// @vitest-environment happy-dom
/**
 * Studio Bulk Add, per-photo quantity and the in-app camera (Brien, 5 Dec):
 * "We write the general description, then with every photo … the suffix and
 * also qty avail for that variant. Storage box w wheel: blue, qty 1; yellow,
 * qty 3; pink, qty 2". Each queued draft carries its own photo's quantity.
 * Classic has the same since 7 Dec ("Apply all to classic view too"), in its
 * own look, so the behaviour here runs in both styles.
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

import BulkAdd, { parseQty } from './BulkAdd'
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

const LOOKS = ['studio', 'classic'] as const
const NAME_LABEL = {
  studio: 'Variant name — shared by every photo',
  classic: 'Variant name — used for every photo',
} as const
const qty = (id: string) => el.querySelector<HTMLInputElement>(`input[aria-label="Qty for ${id}"]`)!

const tracks: { stop: ReturnType<typeof vi.fn> }[] = []
function fakeMedia(mode: 'ok' | 'denied' | 'none') {
  // happy-dom accepts only its own MediaStream, and plays nothing.
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get: () => null, set: () => {} })
  HTMLMediaElement.prototype.play = vi.fn(async () => {})
  if (mode === 'none') {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    return
  }
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        if (mode === 'denied') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
        const track = { stop: vi.fn() }
        tracks.push(track)
        return { getTracks: () => [track] }
      }),
    },
  })
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  resetWordPadStore()
  enqueue.mockClear()
  onSaved.mockClear()
  tracks.length = 0
  let n = 0
  URL.createObjectURL = vi.fn(() => `blob:${++n}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  setSkin('classic')
})

describe('parseQty', () => {
  it('reads digits only', () => {
    expect(parseQty('3')).toBe(3)
    expect(parseQty(' 12 ')).toBe(12)
    expect(parseQty('')).toBeNaN()
    expect(parseQty('2.5')).toBeNaN()
    expect(parseQty('-1')).toBeNaN()
    expect(parseQty('3a')).toBeNaN()
  })
})

describe.each(LOOKS)('%s: a quantity per photo', (look) => {
  it('Storage box w wheel: blue 1, yellow 3, pink 2 reach the queue with their own stock', async () => {
    setSkin(look)
    await render({ initial: { name: 'Storage box w wheel', price: '12', stock: '7', cost: '' } })
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    await waitFor(() => qty('BRI7'))
    // No shared stock box, in either style (Classic since 7 Dec).
    expect(el.querySelector('input[placeholder="50"]')).toBeNull()
    expect(el.textContent).not.toContain('Stock, each')
    // Every photo starts at 1, whatever the old shared stock was.
    expect([qty('BRI5').value, qty('BRI6').value, qty('BRI7').value]).toEqual(['1', '1', '1'])
    expect(qty('BRI5').getAttribute('inputmode')).toBe('numeric')

    await act(async () => type(design('BRI5'), 'blue'))
    await act(async () => type(design('BRI6'), 'yellow'))
    await act(async () => type(design('BRI7'), 'pink'))
    await click('One more for BRI6')
    await click('One more for BRI6')
    await act(async () => type(qty('BRI7'), '2'))
    expect(qty('BRI6').value).toBe('3')

    await click(/^List 3/)
    for (let i = 0; i < 5; i++) await flush()
    const drafts = enqueue.mock.calls.map((c) => c[0] as { identifier: string; variant_name: string; stock: number })
    expect(drafts.map((d) => [d.identifier, d.variant_name, d.stock])).toEqual([
      ['BRI5', 'Storage box w wheel blue', 1],
      ['BRI6', 'Storage box w wheel yellow', 3],
      ['BRI7', 'Storage box w wheel pink', 2],
    ])
  })

  it('refuses a quantity that is not a whole number from 1, and names the photo', async () => {
    setSkin(look)
    await render({ initial: { name: 'Tray', price: '12', stock: '1', cost: '' } })
    await pick(['a.jpg', 'b.jpg'])
    await waitFor(() => qty('BRI6'))
    const list = () => btn(/^List 2/) as HTMLButtonElement
    expect(list().disabled).toBe(false)
    for (const bad of ['0', '', '2.5', 'x', '100000']) {
      await act(async () => type(qty('BRI6'), bad))
      expect(list().disabled).toBe(true)
      expect(qty('BRI6').getAttribute('aria-invalid')).toBe('true')
      // Worded for the box it is about (review, 5 Dec): it says Qty.
      const why = el.querySelector('[aria-label="Why List is not ready"]')?.textContent ?? ''
      expect(why).toContain('BRI6: Qty must be a whole number from 1 to 99,999.')
      expect(why).not.toMatch(/Stock/)
    }
    await act(async () => type(qty('BRI6'), '4'))
    expect(list().disabled).toBe(false)
  })

  it('the stepper stops at 1 and recovers from a bad value', async () => {
    setSkin(look)
    await render({ initial: { name: 'Tray', price: '12', stock: '1', cost: '' } })
    await pick(['a.jpg'])
    await waitFor(() => qty('BRI5'))
    expect((btn('One fewer for BRI5') as HTMLButtonElement).disabled).toBe(true)
    // From a garbled or blank box, + and − both start again at 1 (review,
    // 5 Dec: clearing the box and tapping + for one piece listed 2).
    await act(async () => type(qty('BRI5'), 'abc'))
    await click('One more for BRI5')
    expect(qty('BRI5').value).toBe('1')
    await act(async () => type(qty('BRI5'), ''))
    await click('One more for BRI5')
    expect(qty('BRI5').value).toBe('1')
    await act(async () => type(qty('BRI5'), 'x'))
    await click('One fewer for BRI5')
    expect(qty('BRI5').value).toBe('1')
    await click('One more for BRI5')
    expect(qty('BRI5').value).toBe('2')
    await click('One fewer for BRI5')
    expect(qty('BRI5').value).toBe('1')
  })

  it('a removed photo comes back with Undo keeping its quantity', async () => {
    setSkin(look)
    await render({ initial: { name: 'Tray', price: '12', stock: '1', cost: '' } })
    await pick(['a.jpg', 'b.jpg'])
    await waitFor(() => strip())
    await act(async () => type(qty('BRI5'), '6'))
    await act(async () => design('BRI5').focus())
    const remove = btn(/^Remove/)
    if (!remove) throw new Error('no Remove in the strip')
    await act(async () => remove.click())
    expect(el.querySelectorAll('input[aria-label^="Qty for"]').length).toBe(1)
    await click(/^Undo/)
    expect(qty('BRI5').value).toBe('6')
  })

  it('still reports the shared stock it was given, so Classic gets it back', async () => {
    setSkin(look)
    const details: unknown[] = []
    await render({ initial: { name: 'Tray', price: '12', stock: '4', cost: '' }, onDetailsChange: (d) => details.push(d) })
    expect(details.at(-1)).toMatchObject({ name: 'Tray', price: '12', stock: '4' })
    // Studio's Clear details leaves Classic's hidden stock alone (review, 5 Dec).
    await click('Clear details')
    expect(details.at(-1)).toMatchObject({ name: '', price: '', stock: '4' })
  })

  it('asks for the general name before the camera and the photos', async () => {
    setSkin(look)
    fakeMedia('ok')
    await render()
    const label = NAME_LABEL[look]
    const nameBox = await (async () => {
      await waitFor(() => el.querySelector(`[aria-label="${label}"]`))
      return el.querySelector(`[aria-label="${label}"]`)!
    })()
    const take = btn('Take photo')!
    expect(nameBox.compareDocumentPosition(take) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe.each(LOOKS)('%s: the in-app camera', (look) => {
  it('opens inside the sheet, adds a tile per shot, stays open, and stops on Done', async () => {
    setSkin(look)
    fakeMedia('ok')
    await render({ initial: { name: 'Tray', price: '12', stock: '1', cost: '' } })
    const native = el.querySelector<HTMLInputElement>('[data-testid="bulk-camera-input"]')!
    const nativeClick = vi.spyOn(native, 'click')
    await click('Take photo')
    await flush()
    expect(nativeClick).not.toHaveBeenCalled()
    expect(el.querySelector('[data-testid="bulk-viewfinder"]')).not.toBeNull()
    const video = el.querySelector('video')!
    expect(video).not.toBeNull()
    Object.defineProperty(video, 'videoWidth', { value: 640, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 480, configurable: true })
    video.dispatchEvent(new Event('loadedmetadata'))
    await flush()
    await waitFor(() => !(btn('Take') as HTMLButtonElement)?.disabled)
    // Canvas in happy-dom has no 2D context: give captureFrame one.
    const ctx = { drawImage: vi.fn() }
    const proto = HTMLCanvasElement.prototype as unknown as { getContext: unknown }
    const orig = proto.getContext
    proto.getContext = () => ctx
    // The design strip appearing under the first shot must not scroll the
    // sheet away from Take (review, 5 Dec: iPhone SE).
    const scrolled: Element[] = []
    const proto2 = Element.prototype as unknown as { scrollIntoView?: unknown }
    const origScroll = proto2.scrollIntoView
    proto2.scrollIntoView = function (this: Element) { scrolled.push(this) }
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      await click('Take')
      now.mockReturnValue(10_500)
      await click('Take')
      await waitFor(() => el.querySelectorAll('input[aria-label^="Qty for"]').length === 2)
    } finally {
      proto.getContext = orig
      now.mockRestore()
    }
    await waitFor(() => strip())
    proto2.scrollIntoView = origScroll
    const st = strip()!
    expect(scrolled.filter((x) => x.contains(st) || st.contains(x))).toEqual([])
    expect(el.querySelectorAll('input[aria-label^="Qty for"]').length).toBe(2)
    // One set of camera controls while it is open: no second "Close camera".
    expect(btn('Close camera')).toBeUndefined()
    expect(btn('Take photo')).toBeUndefined()
    // Still open, counting, and showing the next number.
    expect(el.querySelector('[data-testid="bulk-viewfinder"]')).not.toBeNull()
    expect(el.textContent).toContain('2 in batch')
    expect(el.textContent).toContain('BRI7')
    expect(tracks[0]!.stop).not.toHaveBeenCalled()
    await click('Done')
    expect(tracks[0]!.stop).toHaveBeenCalled()
    expect(el.querySelector('[data-testid="bulk-viewfinder"]')).toBeNull()
  })

  it('stops the camera when the app is backgrounded and when the sheet closes', async () => {
    setSkin(look)
    fakeMedia('ok')
    await render()
    await click('Take photo')
    await flush()
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    vis.mockRestore()
    expect(tracks[0]!.stop).toHaveBeenCalledTimes(1)
    expect(el.textContent).toContain('Camera paused')
    await click(/Camera paused/)
    await flush()
    expect(tracks).toHaveLength(2)
    await act(async () => root?.unmount())
    root = null
    expect(tracks[1]!.stop).toHaveBeenCalled()
  })

  it('a refusal shows how to allow it and offers the phone camera', async () => {
    setSkin(look)
    fakeMedia('denied')
    await render()
    const native = el.querySelector<HTMLInputElement>('[data-testid="bulk-camera-input"]')!
    const nativeClick = vi.spyOn(native, 'click').mockImplementation(() => {})
    await click('Take photo')
    await flush()
    expect(el.textContent).toContain('Camera access was blocked')
    await click('Use the phone’s camera instead')
    expect(nativeClick).toHaveBeenCalledTimes(1)
  })

  it('with no in-app camera, Take photo opens the phone camera in the same tap', async () => {
    setSkin(look)
    fakeMedia('none')
    await render()
    const native = el.querySelector<HTMLInputElement>('[data-testid="bulk-camera-input"]')!
    const nativeClick = vi.spyOn(native, 'click').mockImplementation(() => {})
    await click('Take photo')
    expect(nativeClick).toHaveBeenCalledTimes(1)
    expect(el.querySelector('[data-testid="bulk-viewfinder"]')).toBeNull()
  })
})

describe('Classic Bulk Add in its own look (7 Dec)', () => {
  it('the viewfinder is Classic’s: square beside its buttons, Take on top, nothing laid over the picture', async () => {
    setSkin('classic')
    fakeMedia('ok')
    await render({ initial: { name: 'Tray', price: '12', stock: '3', cost: '' } })
    await click('Take photo')
    await flush()
    const finder = el.querySelector('[data-testid="bulk-viewfinder"]')!
    expect(finder).not.toBeNull()
    expect(finder.querySelector('.bulk-camera-classic')!.className).toContain('rounded-xl')
    expect(finder.innerHTML).not.toContain('rounded-[28px]')
    // Classic's own ActionButtons (bordered, rounded-xl), in a column beside the square.
    const take = [...finder.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Take')!
    expect(take.className).toContain('rounded-xl')
    expect(take.className).toContain('border')
    const column = take.parentElement!
    expect(column.previousElementSibling!.className).toContain('bulk-camera-classic')
    expect([...column.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Take', 'Photos', 'Done'])
    expect(finder.querySelector('.bulk-camera-classic button')).toBeNull()
    expect(finder.textContent).toContain('Next BRI5')
    expect(finder.querySelector('[role="status"]')!.textContent).toBe('0 in batch')
  })

  it('the gallery still picks several at once, each a row with its design, qty and remove, no Studio photo button', async () => {
    setSkin('classic')
    await render({ initial: { name: 'Tray', price: '12', stock: '3', cost: '' } })
    expect(el.querySelector('input[type=file][multiple]')).not.toBeNull()
    expect(el.querySelector('[data-testid="bulk-camera-input"]')!.getAttribute('capture')).toBe('environment')
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    await waitFor(() => qty('BRI7'))
    expect(el.querySelectorAll('[data-bulk-row]')).toHaveLength(3)
    for (const r of el.querySelectorAll('[data-bulk-row]')) expect(r.className).toContain('border-line2')
    expect(btn(/^Photo BRI5/)).toBeUndefined()
    expect(btn('Remove photo BRI6')).toBeDefined()
    expect(qty('BRI5').className).toContain('bg-sunken')
    expect(qty('BRI5').className).toContain('rounded-lg')
    await act(async () => type(design('BRI6'), 'blue'))
    await click('One more for BRI6')
    await click(/^List 3/)
    for (let i = 0; i < 5; i++) await flush()
    const drafts = enqueue.mock.calls.map((c) => c[0] as { variant_name: string; stock: number })
    expect(drafts.map((d) => [d.variant_name, d.stock])).toEqual([['Tray', 1], ['Tray blue', 2], ['Tray', 1]])
  })

  it('Undo for a removed photo is pinned to the foot of the sheet, or under the open camera', async () => {
    setSkin('classic')
    fakeMedia('ok')
    await render({ initial: { name: 'Tray', price: '12', stock: '3', cost: '' } })
    await pick(['a.jpg', 'b.jpg', 'c.jpg'])
    await waitFor(() => qty('BRI7'))
    await click('Remove photo BRI5')
    // After ten rows an Undo after the list was ~800 px out of view (review, 7 Dec).
    expect(btn('Undo')!.closest('.sticky')).not.toBeNull()
    await click('Undo')
    expect(el.querySelectorAll('[data-bulk-row]')).toHaveLength(3)
    // Camera open: under its strip, and not also at the foot.
    await click('Take photo')
    await flush()
    await click('Remove photo BRI6')
    const undos = [...el.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Undo')
    expect(undos).toHaveLength(1)
    expect(undos[0]!.closest('[data-testid="bulk-viewfinder"]')).not.toBeNull()
    expect(undos[0]!.closest('.sticky')).toBeNull()
  })

  it('a turn of the phone with the camera open brings the square back into view; a keyboard does not', async () => {
    setSkin('classic')
    fakeMedia('ok')
    await render({ initial: { name: 'Tray', price: '12', stock: '3', cost: '' } })
    const scrolled: Element[] = []
    const proto = Element.prototype as unknown as { scrollIntoView?: unknown }
    const orig = proto.scrollIntoView
    proto.scrollIntoView = function (this: Element) { scrolled.push(this) }
    const w = window.innerWidth
    const h = window.innerHeight
    try {
      await click('Take photo')
      await flush()
      const opened = scrolled.length
      expect(opened).toBeGreaterThan(0)
      // Height only (a keyboard on Android): left alone.
      Object.defineProperty(window, 'innerHeight', { value: h - 300, configurable: true })
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(scrolled.length).toBe(opened)
      // Width changes (turned on its side): the square again.
      Object.defineProperty(window, 'innerWidth', { value: w + 200, configurable: true })
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(scrolled.length).toBe(opened + 1)
      // The button column is a fixed 52 px (h-13): a min-height lost to the
      // coarse-pointer 44 px floor in index.css (review, 7 Dec).
      const take = btn('Take')!
      expect(take.parentElement!.className).toContain('[&>button]:h-13')
    } finally {
      proto.scrollIntoView = orig
      Object.defineProperty(window, 'innerWidth', { value: w, configurable: true })
      Object.defineProperty(window, 'innerHeight', { value: h, configurable: true })
    }
  })
})
