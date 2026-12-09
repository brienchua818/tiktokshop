// @vitest-environment happy-dom
/**
 * Bulk Add for India (2–8 Dec, 29 Nov): forty one-piece items, same size,
 * cost and stock 1, differing only by design.
 *
 * What must hold: a failure part way leaves the rest on screen to list again;
 * a double tap is one save; photos show up as they are read; the tile shows a
 * small copy while the full one is queued; the details survive to the next
 * batch; and List says why when it is greyed out.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { enqueue, onSaved, reserve, toSquareJpeg } = vi.hoisted(() => ({
  enqueue: vi.fn(async (..._a: unknown[]) => {}),
  onSaved: vi.fn(async (_n: number, _r: boolean, _i: { partial: boolean }) => {}),
  reserve: vi.fn(async (..._a: unknown[]): Promise<unknown> => { throw new Error('no backend in this test') }),
  toSquareJpeg: vi.fn(),
}))
// The full photo is 'full:<name>', its preview 'small:full:<name>'.
async function squareJpeg(source: unknown, opts?: { target?: number; quality?: number }) {
  if (opts?.target) return new Blob([`small:${await (source as Blob).text()}`])
  const name = (source as File).name
  if (name.startsWith('bad')) throw new Error('cannot decode')
  return new Blob([`full:${name}`])
}
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return { ...real, api: { ...real.api, reserveIdentifier: reserve } }
})
vi.mock('../offline/queue', async (orig) => ({ ...(await orig<typeof import('../offline/queue')>()), enqueue }))
vi.mock('../capture/camera', async (orig) => ({ ...(await orig<typeof import('../capture/camera')>()), toSquareJpeg }))

import BulkAdd, { type BulkDetails } from './BulkAdd'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Stools', supplier: null, default_weight_kg: null, created_at: '' }

type Props = Partial<Parameters<typeof BulkAdd>[0]>
async function render(props: Props = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => {
    root.render(<BulkAdd shop={shop} listing={listing} startIdentifier="BRI5" onSaved={onSaved} embedded {...props} />)
  })
  return { el, root }
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const byPlaceholder = (el: HTMLElement, p: string) => el.querySelector<HTMLInputElement>(`input[placeholder="${p}"]`)
const button = (el: HTMLElement, re: RegExp) => [...el.querySelectorAll('button')].find((b) => re.test(b.textContent?.trim() || ''))
const listButton = (el: HTMLElement) => button(el, /^List/)!

async function pick(el: HTMLElement, names: string[]) {
  const input = el.querySelector<HTMLInputElement>('input[type=file][multiple]')!
  const files = names.map((n) => new File([new Uint8Array([1])], n, { type: 'image/jpeg' }))
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
}

async function fill(el: HTMLElement, name = 'Brass Tray', price = '1200') {
  await act(async () => {
    type(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!, name)
    type(byPlaceholder(el, '18.90')!, price)
  })
}

let urlCount = 0
const created = new Map<string, Blob>()

describe('Bulk Add', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    // This phone has chosen SGD before: the once-only currency question is CostField.guard.test.tsx's.
    localStorage.setItem('tikshop:cost-currency', 'SGD')
    enqueue.mockReset()
    enqueue.mockImplementation(async () => {})
    onSaved.mockClear()
    reserve.mockReset()
    reserve.mockRejectedValue(new Error('no backend in this test'))
    toSquareJpeg.mockReset()
    toSquareJpeg.mockImplementation(squareJpeg)
    created.clear()
    URL.createObjectURL = vi.fn((b: Blob) => {
      const u = `blob:${++urlCount}`
      created.set(u, b)
      return u
    })
    URL.revokeObjectURL = vi.fn()
  })

  it('opens straight away inside the sheet, with no Close of its own', async () => {
    const { el } = await render()
    expect(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')).not.toBeNull()
    expect(button(el, /^Close$/)).toBeUndefined()
    expect(button(el, /Bulk add — same details/)).toBeUndefined()
  })

  it('still starts closed, with its Close, outside a sheet', async () => {
    const { el } = await render({ embedded: false })
    expect(button(el, /Bulk add — same details/)).toBeDefined()
    await act(async () => button(el, /Bulk add — same details/)!.click())
    expect(button(el, /^Close$/)).toBeDefined()
  })

  it('each photo’s quantity starts at 1, still editable, and there is no shared stock (Classic, 7 Dec)', async () => {
    const { el } = await render()
    expect(byPlaceholder(el, '50')).toBeNull()
    await pick(el, ['a.jpg', 'b.jpg'])
    const qty = el.querySelector<HTMLInputElement>('input[aria-label="Qty for BRI5"]')!
    expect(qty.value).toBe('1')
    await act(async () => type(qty, '3'))
    expect(qty.value).toBe('3')
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="One more for BRI6"]')!.click())
    expect(el.querySelector<HTMLInputElement>('input[aria-label="Qty for BRI6"]')!.value).toBe('2')
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    expect((enqueue.mock.calls as unknown as [{ stock: number }][]).map((c) => c[0].stock)).toEqual([3, 2])
  })

  it('labels List with the count and the range, en dash', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg', 'c.jpg'])
    expect(listButton(el).textContent).toBe('List 3 — BRI5–BRI7')
  })

  it('says why List is greyed out, but not "add a photo" over an empty grid', async () => {
    const { el } = await render()
    expect(listButton(el).disabled).toBe(true)
    let why = el.querySelector('ul[aria-label="Why List is not ready"]')!
    expect(why.textContent).toMatch(/Variant name is required/)
    expect(why.textContent).toMatch(/price/i)
    expect(why.textContent).not.toMatch(/Add at least one photo/)
    // A photo's quantity that is not a whole number from 1, named by its photo.
    await pick(el, ['a.jpg'])
    await act(async () => type(el.querySelector<HTMLInputElement>('input[aria-label="Qty for BRI5"]')!, '0'))
    why = el.querySelector('ul[aria-label="Why List is not ready"]')!
    expect(why.textContent).toMatch(/BRI5: Qty must be a whole number/)
  })

  it('shows a small copy in the grid and queues the full photo', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg'])
    expect(toSquareJpeg).toHaveBeenCalledWith(expect.any(Blob), { target: 300, quality: 0.7, enhance: false })
    // The full photo from the gallery goes through the upload encode, which
    // enhances it (capture/autoEnhance.ts): no options that turn that off.
    expect(vi.mocked(toSquareJpeg).mock.calls[0]).toEqual([expect.any(File)])
    const img = el.querySelector('img')!
    expect(img.getAttribute('decoding')).toBe('async')
    expect(await created.get(img.getAttribute('src')!)!.text()).toBe('small:full:a.jpg')
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    const [draft, blob] = enqueue.mock.calls[0] as unknown as [{ image_preview: string; stock: number }, Blob]
    expect(await blob.text()).toBe('full:a.jpg')
    expect(draft.image_preview).toBe(img.getAttribute('src'))
    expect(draft.stock).toBe(1)
  })

  it('saves the small copy with each draft and marks it as Bulk Add (29 Nov audit)', async () => {
    // The queue row draws the small copy instead of decoding the 1600 px
    // photo, and a piece captured live goes ahead of these.
    const { el } = await render()
    await pick(el, ['a.jpg'])
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    const [draft, blob, small] = enqueue.mock.calls[0] as unknown as [{ bulk?: boolean }, Blob, Blob | null]
    expect(await blob.text()).toBe('full:a.jpg')
    expect(await small!.text()).toBe('small:full:a.jpg')
    expect(draft.bulk).toBe(true)
  })

  it('a removed photo can be put back with Undo; its image is freed once that Undo is gone', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg'])
    const src = el.querySelector('img')!.getAttribute('src')
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Remove photo BRI5"]')!.click())
    expect(el.querySelectorAll('img')).toHaveLength(1)
    // Kept while Undo can still bring it back.
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(src)
    await act(async () => button(el, /^Undo$/)!.click())
    expect(el.querySelectorAll('img')).toHaveLength(2)
    expect(el.querySelector('img')!.getAttribute('src')).toBe(src)
    // Removed again, then another: the first Undo is replaced and its image freed.
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Remove photo BRI5"]')!.click())
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Remove photo BRI5"]')!.click())
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(src)
    expect(el.querySelectorAll('img')).toHaveLength(0)
  })

  it('shows reading progress, adds each photo as it is read, and blocks the pickers meanwhile', async () => {
    const gates: (() => void)[] = []
    toSquareJpeg.mockImplementation(async (source: unknown, opts?: { target?: number }) => {
      if (opts?.target) return new Blob(['small'])
      await new Promise<void>((r) => gates.push(r))
      return new Blob([(source as File).name])
    })
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg'])
    expect(el.textContent).toContain('Reading photos 1 of 2…')
    expect(button(el, /^Take photo$/)!.disabled).toBe(true)
    expect(button(el, /^Choose photos$/)!.disabled).toBe(true)
    expect(listButton(el).disabled).toBe(true)
    await act(async () => gates.shift()!())
    await flush()
    // The first is in the grid while the second is still being read.
    expect(el.querySelectorAll('img')).toHaveLength(1)
    expect(el.textContent).toContain('Reading photos 2 of 2…')
    await act(async () => gates.shift()!())
    await flush()
    expect(el.querySelectorAll('img')).toHaveLength(2)
    expect(el.textContent).not.toContain('Reading photos')
    expect(button(el, /^Choose photos$/)!.disabled).toBe(false)
  })

  it('names every photo it could not read, in one message', async () => {
    const { el } = await render()
    await pick(el, ['bad1.heic', 'a.jpg', 'bad2.heic'])
    expect(el.textContent).toContain('Could not read bad1.heic, bad2.heic. Skipped them.')
    expect(el.querySelectorAll('img')).toHaveLength(1)
  })

  it('says it is reserving the run before the reservation answers', async () => {
    let answer!: (v: unknown) => void
    reserve.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el)
    await act(async () => { listButton(el).click() })
    expect(el.textContent).toContain('Reserving BRI5–BRI6…')
    await act(async () => answer({ identifier: 'BRI5', prefix: 'BRI', seq: 5, last: 6 }))
    await flush()
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(el.textContent).not.toContain('Reserving')
  })

  it('keeps the numbers on the tiles when this phone already holds the first one', async () => {
    // The listing screen claimed BRI5 for this phone. Asking for the whole run
    // from BRI5 again was answered from BRI6, so every batch came out one
    // later than its tiles (review, 29 Nov). Only the rest is reserved.
    reserve.mockResolvedValue({ identifier: 'BRI6', prefix: 'BRI', seq: 6, last: 7 })
    const { el } = await render({ heldSeq: 5 })
    await pick(el, ['a.jpg', 'b.jpg', 'c.jpg'])
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    expect(reserve).toHaveBeenCalledWith('L1', 'BRI', 6, 2)
    expect(enqueue.mock.calls.map((c) => (c[0] as { identifier: string }).identifier)).toEqual(['BRI5', 'BRI6', 'BRI7'])
    expect(onSaved).toHaveBeenCalledWith(3, false, { partial: false })
    expect(el.textContent).not.toMatch(/taken by the other phone/)
  })

  it('reserves nothing more for a batch of one it already holds', async () => {
    const { el } = await render({ heldSeq: 5 })
    await pick(el, ['a.jpg'])
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    expect(reserve).not.toHaveBeenCalled()
    expect((enqueue.mock.calls[0]![0] as { identifier: string }).identifier).toBe('BRI5')
  })

  it('moves the whole run up when the other phone took the number after ours', async () => {
    reserve
      .mockResolvedValueOnce({ identifier: 'BRI7', prefix: 'BRI', seq: 7, last: 8 })
      .mockResolvedValueOnce({ identifier: 'BRI9', prefix: 'BRI', seq: 9, last: 11 })
    const { el } = await render({ heldSeq: 5 })
    await pick(el, ['a.jpg', 'b.jpg', 'c.jpg'])
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    expect(reserve).toHaveBeenLastCalledWith('L1', 'BRI', 5, 3)
    expect(enqueue.mock.calls.map((c) => (c[0] as { identifier: string }).identifier)).toEqual(['BRI9', 'BRI10', 'BRI11'])
    expect(el.textContent).toMatch(/taken by the other phone/)
  })

  it('starts one save for a double tap', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el)
    await act(async () => {
      listButton(el).click()
      listButton(el).click()
    })
    await flush()
    expect(reserve).toHaveBeenCalledTimes(1)
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('keeps the unsaved photos when a save fails part way, and reports what did save', async () => {
    enqueue
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => { throw new Error('The phone is out of storage.') })
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg', 'c.jpg'])
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    expect(el.textContent).toContain(
      'Saved 1 of 3. BRI6 and later were not saved: The phone is out of storage.',
    )
    expect(onSaved).toHaveBeenLastCalledWith(1, false, { partial: true })
    // The saved one is gone from the grid; the two that were not are left.
    expect(el.querySelectorAll('img')).toHaveLength(2)
    // Not stuck on "Listing…".
    expect(listButton(el).disabled).toBe(false)
    expect(el.textContent).not.toMatch(/Saving BRI/)
  })

  it('lists only the rest on the next press', async () => {
    enqueue.mockImplementationOnce(async () => {}).mockImplementationOnce(async () => { throw new Error('full') })
    const { el, root } = await render()
    await pick(el, ['a.jpg', 'b.jpg', 'c.jpg'])
    await fill(el)
    await act(async () => listButton(el).click())
    await flush()
    // The screen moves the start on past what was saved.
    await act(async () => {
      root.render(<BulkAdd shop={shop} listing={listing} startIdentifier="BRI6" onSaved={onSaved} embedded />)
    })
    expect(listButton(el).textContent).toBe('List 2 — BRI6–BRI7')
    enqueue.mockClear()
    await act(async () => listButton(el).click())
    await flush()
    const ids = (enqueue.mock.calls as unknown as [{ identifier: string }][]).map((c) => c[0].identifier)
    expect(ids).toEqual(['BRI6', 'BRI7'])
    expect(onSaved).toHaveBeenLastCalledWith(2, false, { partial: false })
  })

  it('clears only the photos after a full save; the details stay for the next batch', async () => {
    const details: BulkDetails[] = []
    const { el } = await render({ costSupported: true, onDetailsChange: (d) => details.push(d) })
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el)
    await act(async () => type(byPlaceholder(el, 'Cost each')!, '300'))
    await act(async () => listButton(el).click())
    await flush()
    expect(onSaved).toHaveBeenLastCalledWith(2, false, { partial: false })
    expect(el.querySelectorAll('img')).toHaveLength(0)
    expect(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!.value).toBe('Brass Tray')
    expect(byPlaceholder(el, '18.90')!.value).toBe('1200')
    expect(byPlaceholder(el, 'Cost each')!.value).toBe('300')
    expect(details.at(-1)).toMatchObject({ name: 'Brass Tray', price: '1200', stock: '1', cost: '300' })
  })

  it('starts from the details it is given, and Clear details resets them', async () => {
    const { el } = await render({
      costSupported: true,
      initial: { name: 'Brass Tray', price: '1200', stock: '2', cost: '300' },
    })
    expect(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!.value).toBe('Brass Tray')
    expect(byPlaceholder(el, '18.90')!.value).toBe('1200')
    expect(byPlaceholder(el, 'Cost each')!.value).toBe('300')
    await act(async () => button(el, /^Clear details$/)!.click())
    expect(byPlaceholder(el, 'e.g. Reactive Glaze Bowl')!.value).toBe('')
    expect(byPlaceholder(el, '18.90')!.value).toBe('')
    expect(byPlaceholder(el, 'Cost each')!.value).toBe('')
  })

  it('adds a photo’s design to its name', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el)
    const design = el.querySelector<HTMLInputElement>('input[aria-label="Design for BRI6"]')!
    expect(design.placeholder).toBe('design')
    await act(async () => type(design, 'peacock'))
    // The preview shows the longest name of the batch.
    expect(el.textContent).toContain('BRI6 Brass Tray peacock')
    await act(async () => listButton(el).click())
    await flush()
    const names = (enqueue.mock.calls as unknown as [{ variant_name: string }][]).map((c) => c[0].variant_name)
    expect(names).toEqual(['Brass Tray', 'Brass Tray peacock'])
  })

  it('queues single spaces when the shared name ends in one (a word pad chip leaves one; e2e 5 Dec)', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el, '(40x40cm) Seat cushion ')
    const design = el.querySelector<HTMLInputElement>('input[aria-label="Design for BRI6"]')!
    await act(async () => type(design, ' velvet  blue '))
    await act(async () => listButton(el).click())
    await flush()
    const names = (enqueue.mock.calls as unknown as [{ variant_name: string }][]).map((c) => c[0].variant_name)
    expect(names).toEqual(['(40x40cm) Seat cushion', '(40x40cm) Seat cushion velvet blue'])
  })

  it('flags a design that makes its name too long, and holds List', async () => {
    const { el } = await render({ nameMax: 80 })
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el)
    const design = el.querySelector<HTMLInputElement>('input[aria-label="Design for BRI5"]')!
    await act(async () => type(design, 'hand-beaten with peacock and lotus inlay, gold rim and a matching stand'))
    expect(design.getAttribute('aria-invalid')).toBe('true')
    expect(el.querySelector<HTMLInputElement>('input[aria-label="Design for BRI6"]')!.getAttribute('aria-invalid')).toBeNull()
    expect(el.textContent).toMatch(/BRI5: Variant name must be at most 80 characters/)
    expect(listButton(el).disabled).toBe(true)
  })

  it('holds a design to the shop\'s learned 50 when TikTok refused longer names', async () => {
    const { el } = await render({ nameMax: 50 })
    await pick(el, ['a.jpg', 'b.jpg'])
    await fill(el)
    const design = el.querySelector<HTMLInputElement>('input[aria-label="Design for BRI5"]')!
    await act(async () => type(design, 'hand-beaten with peacock and lotus inlay'))
    expect(design.getAttribute('aria-invalid')).toBe('true')
    expect(el.textContent).toMatch(/BRI5: Variant name must be at most 50 characters/)
    expect(el.textContent).toMatch(/\/50 max/)
  })

  it('with no stated name length, counts to the proven 50, never a guessed 80', async () => {
    const { el } = await render()
    await pick(el, ['a.jpg'])
    await fill(el, 'Hand beaten brass tray with peacock and lotus inlay')
    expect(el.querySelector('[data-testid="buyer-sees-note"]')?.textContent).toMatch(/^Buyers will see: “BRI5 Hand beaten/)
    expect(el.textContent).toMatch(/\/50 max/)
  })

  it('says what buyers will see when the shared name will be shortened, and only then', async () => {
    const { el } = await render({ nameMax: 80 })
    await pick(el, ['a.jpg'])
    await fill(el, 'Brass Tray')
    expect(el.querySelector('[data-testid="buyer-sees-note"]')).toBeNull()
    await fill(el, 'Hand beaten brass tray with peacock and lotus inlay, gold rim and a matching stand')
    expect(el.querySelector('[data-testid="buyer-sees-note"]')?.textContent).toMatch(/^Buyers will see: “BRI5 Hand beaten/)
    expect(el.textContent).toMatch(/\/80 max/)
  })

  it('warns, without blocking, when the batch is more than the listing has room for', async () => {
    const { el } = await render({ roomLeft: 1 })
    await pick(el, ['a.jpg'])
    expect(el.textContent).not.toMatch(/fit on this listing/)
    await pick(el, ['b.jpg', 'c.jpg'])
    expect(el.textContent).toContain('Only 1 fit on this listing. The other')
    await fill(el)
    expect(listButton(el).disabled).toBe(false)
  })

  it('tells the screen when it is saving and how many photos it holds', async () => {
    const states: { busy: boolean; photos: number }[] = []
    let answer!: (v: unknown) => void
    reserve.mockImplementationOnce(() => new Promise((r) => { answer = r }))
    const { el } = await render({ onStateChange: (s) => states.push(s) })
    await pick(el, ['a.jpg', 'b.jpg'])
    expect(states.at(-1)).toEqual({ busy: false, photos: 2 })
    await fill(el)
    await act(async () => { listButton(el).click() })
    expect(states.at(-1)).toEqual({ busy: true, photos: 2 })
    await act(async () => answer(null))
    await flush()
    expect(states.at(-1)).toEqual({ busy: false, photos: 0 })
  })
})
