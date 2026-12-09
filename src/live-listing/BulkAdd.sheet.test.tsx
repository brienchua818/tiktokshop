// @vitest-environment happy-dom
/**
 * Bulk Add inside the listing screen's sheet (29 Nov, for India).
 *
 * The sheet must not close mid-save, must ask before throwing away picked
 * photos, must stay open when a save stops part way, and must hand the next
 * batch the details this one used.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctl = vi.hoisted(() => ({
  enqueue: vi.fn(async (..._a: unknown[]) => {}),
  reserve: vi.fn(async (..._a: unknown[]): Promise<unknown> => { throw new Error('offline') }),
  onTikTok: 26,
  /** The shop's cap as listingState states it; undefined is an older backend. */
  maxSkus: undefined as number | undefined,
}))
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>()
  return {
    ...real,
    api: {
      ...real.api,
      reserveIdentifier: ctl.reserve,
      listedSkus: vi.fn(async () => []),
      listingAllowance: vi.fn(async () => { throw new Error('offline') }),
    },
  }
})
vi.mock('../offline/queue', async (orig) => ({
  ...(await orig<typeof import('../offline/queue')>()),
  enqueue: ctl.enqueue,
  allDrafts: vi.fn(async () => []),
  removeDraft: vi.fn(async () => {}),
}))
vi.mock('../offline/runner', () => ({ onQueueChange: () => () => {} }))
vi.mock('../capture/camera', async (orig) => ({
  ...(await orig<typeof import('../capture/camera')>()),
  toSquareJpeg: vi.fn(async () => new Blob(['jpeg'])),
}))
// The queue is not under test; it only reports the listing's live count.
vi.mock('./DraftQueue', async () => {
  const { useEffect } = await import('react')
  return {
    default: ({ onLive }: { onLive?: (s: unknown) => void }) => {
      useEffect(() => {
        onLive?.({ product_status: 'ACTIVATE', variations_on_tiktok: ctl.onTikTok, max_skus: ctl.maxSkus, variants: [] })
      }, [onLive])
      return null
    },
  }
})

import ListingDetail from './ListingDetail'

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const shop = { shop_id: 'HZ', brand: 'HOUZE' } as never
const listing = { listing_id: 'L1', shop_id: 'HZ', product_name: 'Trays', supplier: null, default_weight_kg: null, created_at: '' } as never

async function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    createRoot(el).render(<ListingDetail shop={shop} listing={listing} onBack={() => {}} onQueueChange={() => {}} />)
  })
  await flush()
  return el
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const sheet = () => [...document.querySelectorAll('h2')].find((h) => h.textContent === 'Bulk add')?.closest('.fixed') as HTMLElement | undefined
const sheetX = () => sheet()!.querySelector<HTMLButtonElement>('h2 + button[aria-label="Close"]')!
const byPlaceholder = (el: ParentNode, p: string) => el.querySelector<HTMLInputElement>(`input[placeholder="${p}"]`)!

async function openBulk(el: HTMLElement) {
  const link = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Bulk add')!
  await act(async () => link.click())
}
async function pick(n: number) {
  const input = sheet()!.querySelector<HTMLInputElement>('input[type=file][multiple]')!
  const files = Array.from({ length: n }, (_, i) => new File([new Uint8Array([1])], `${i}.jpg`, { type: 'image/jpeg' }))
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
}
async function fill(name = 'Brass Tray', price = '1200') {
  await act(async () => {
    type(byPlaceholder(sheet()!, 'e.g. Reactive Glaze Bowl'), name)
    type(byPlaceholder(sheet()!, '18.90'), price)
  })
}
const listButton = () => [...sheet()!.querySelectorAll('button')].find((b) => /^List/.test(b.textContent || ''))!

describe('Bulk Add in the listing sheet', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    ctl.enqueue.mockReset()
    ctl.enqueue.mockImplementation(async () => {})
    ctl.reserve.mockReset()
    ctl.reserve.mockRejectedValue(new Error('offline'))
    ctl.onTikTok = 26
    URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`)
    URL.revokeObjectURL = vi.fn()
    window.confirm = vi.fn(() => true)
  })

  it('opens ready to pick, with the sheet’s X as the only close', async () => {
    const el = await render()
    await openBulk(el)
    expect(byPlaceholder(sheet()!, 'e.g. Reactive Glaze Bowl')).not.toBeNull()
    expect([...sheet()!.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Close')).toBe(false)
  })

  it('asks before discarding picked photos, and stays open on No', async () => {
    const el = await render()
    await openBulk(el)
    await pick(3)
    window.confirm = vi.fn(() => false)
    await act(async () => sheetX().click())
    expect(window.confirm).toHaveBeenCalledWith('Discard 3 photos?')
    expect(sheet()).toBeDefined()
    window.confirm = vi.fn(() => true)
    await act(async () => sheetX().click())
    expect(sheet()).toBeUndefined()
  })

  it('closes without asking when nothing is picked', async () => {
    const el = await render()
    await openBulk(el)
    await act(async () => sheetX().click())
    expect(window.confirm).not.toHaveBeenCalled()
    expect(sheet()).toBeUndefined()
  })

  it('cannot be closed while it saves', async () => {
    let answer!: (v: unknown) => void
    // Only the batch's reservation waits; the screen's own claims answer.
    ctl.reserve.mockImplementation((...a: unknown[]) =>
      a[3] ? new Promise((r) => { answer = r }) : Promise.reject(new Error('offline')),
    )
    const el = await render()
    await openBulk(el)
    await pick(2)
    await fill()
    await act(async () => { listButton().click() })
    expect(sheetX().disabled).toBe(true)
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(sheet()).toBeDefined()
    expect(window.confirm).not.toHaveBeenCalled()
    await act(async () => answer(null))
    await flush()
    // A full save closes it, as before.
    expect(sheet()).toBeUndefined()
  })

  it('stays open after a partial save, with the rest still to list', async () => {
    ctl.enqueue.mockImplementationOnce(async () => {}).mockImplementationOnce(async () => { throw new Error('full') })
    const el = await render()
    await openBulk(el)
    await pick(3)
    await fill()
    await act(async () => listButton().click())
    await flush()
    expect(sheet()).toBeDefined()
    expect(sheet()!.querySelectorAll('img')).toHaveLength(2)
    expect(sheet()!.textContent).toMatch(/Saved 1 of 3/)
  })

  it('opens the next batch with the details of the last', async () => {
    const el = await render()
    await openBulk(el)
    await pick(2)
    await fill()
    await act(async () => {
      for (const q of sheet()!.querySelectorAll<HTMLInputElement>('input[aria-label^="Qty for"]')) type(q, '2')
    })
    await act(async () => listButton().click())
    await flush()
    expect(sheet()).toBeUndefined()
    await openBulk(el)
    expect(byPlaceholder(sheet()!, 'e.g. Reactive Glaze Bowl').value).toBe('Brass Tray')
    expect(byPlaceholder(sheet()!, '18.90').value).toBe('1200')
    // Quantities belong to the photos, so the next batch starts each at 1.
    expect(sheet()!.querySelector('input[aria-label^="Qty for"]')).toBeNull()
    expect(sheet()!.querySelectorAll('img')).toHaveLength(0)
  })

  it('warns when the batch is more than the listing has room for', async () => {
    // A shop TikTok capped at 100 (learned): its own figure, not the 150 tried.
    ctl.onTikTok = 98
    ctl.maxSkus = 100
    try {
      const el = await render()
      await openBulk(el)
      await pick(3)
      expect(sheet()!.textContent).toContain('Only 2 fit on this listing. The other')
    } finally {
      ctl.maxSkus = undefined
    }
  })

  it('counts room against the 150 the backend states', async () => {
    ctl.onTikTok = 148
    ctl.maxSkus = 150
    try {
      const el = await render()
      expect(el.textContent).toContain('148/150')
      await openBulk(el)
      await pick(3)
      expect(sheet()!.textContent).toContain('Only 2 fit on this listing. The other')
    } finally {
      ctl.maxSkus = undefined
    }
  })

  it('an older backend that states no cap is counted at the proven 100, never a guessed 150', async () => {
    ctl.onTikTok = 98
    const el = await render()
    expect(el.textContent).toContain('98/100')
    await openBulk(el)
    await pick(3)
    expect(sheet()!.textContent).toContain('Only 2 fit on this listing. The other')
  })
})

describe('the LIVE pill link', () => {
  it('remembers the listing this phone has open, for the header pill', async () => {
    const { liveListingOf, rememberLiveListing } = await import('../live-sales/liveListing')
    rememberLiveListing('HZ', 'OTHER')
    await render()
    expect(liveListingOf('HZ')).toBe('L1')
    expect(localStorage.getItem('tikshop.liveListing.HZ')).toBe('L1')
  })
})
