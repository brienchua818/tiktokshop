// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLElement | null = null
function render(el: ReturnType<typeof createElement>): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(el))
  return host
}

vi.mock('../offline/pushlog', () => ({ recordPush: vi.fn() }))

import { recordPush } from '../offline/pushlog'

type Mod = typeof import('./autoEnhance')

/** A fresh copy of the module and its page-load counters. */
async function load(): Promise<Mod> {
  vi.resetModules()
  delete (globalThis as { __tikshopEnhance?: unknown }).__tikshopEnhance
  return import('./autoEnhance')
}

/** A 2D context double that holds real pixels: a warm-cast grey with a light square in it. */
function fakeContext(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      const light = x > w / 4 && x < (3 * w) / 4 && y > h / 4 && y < (3 * h) / 4
      const v = light ? 200 : 120
      data[p] = Math.min(255, v * 1.12)
      data[p + 1] = v
      data[p + 2] = v * 0.85
      data[p + 3] = 255
    }
  const ctx = {
    data,
    reads: 0,
    writes: 0,
    getImageData: vi.fn((_x: number, _y: number, cw: number, chh: number) => {
      ctx.reads++
      return { data: new Uint8ClampedArray(ctx.data), width: cw, height: chh }
    }),
    putImageData: vi.fn((img: { data: Uint8ClampedArray }) => {
      ctx.writes++
      ctx.data = new Uint8ClampedArray(img.data)
    }),
  }
  return ctx
}

const asCtx = (c: unknown) => c as CanvasRenderingContext2D

function fakeCanvas(w: number, h: number, qualities: number[]) {
  return {
    width: w,
    height: h,
    toBlob: (cb: (b: Blob | null) => void, _type: string, q: number) => {
      qualities.push(q)
      cb(new Blob(['jpeg']))
    },
  } as unknown as HTMLCanvasElement
}

beforeEach(() => {
  localStorage.clear()
  vi.mocked(recordPush).mockClear()
})
afterEach(() => {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = null
  host = null
  vi.restoreAllMocks()
})

describe('the per-device switch', () => {
  it('is on when this device never chose', async () => {
    const m = await load()
    expect(m.readAutoEnhance()).toBe(true)
    expect(m.autoEnhanceOn()).toBe(true)
  })

  it('remembers off on this device, and on again', async () => {
    const m = await load()
    m.setAutoEnhance(false)
    expect(localStorage.getItem('tikshop.autoEnhance')).toBe('off')
    expect(m.readAutoEnhance()).toBe(false)
    const again = await load()
    expect(again.autoEnhanceOn()).toBe(false)
    again.setAutoEnhance(true)
    expect(again.readAutoEnhance()).toBe(true)
  })

  it('stays on when storage cannot be read', async () => {
    const m = await load()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(m.readAutoEnhance()).toBe(true)
  })

  it('re-renders what shows it', async () => {
    const m = await load()
    function Probe() {
      return createElement('span', null, m.useAutoEnhance() ? 'on' : 'off')
    }
    const el = render(createElement(Probe))
    expect(el.textContent).toBe('on')
    act(() => m.setAutoEnhance(false))
    expect(el.textContent).toBe('off')
  })
})

describe('enhanceCanvas', () => {
  it('reads the pixels once, enhances them and writes them back once', async () => {
    const m = await load()
    const ctx = fakeContext(40, 40)
    const before = new Uint8ClampedArray(ctx.data)
    expect(m.enhanceCanvas(asCtx(ctx), 40, 40)).toBe(true)
    expect(ctx.reads).toBe(1)
    expect(ctx.writes).toBe(1)
    expect(ctx.data).not.toEqual(before)
    const s = m.enhanceStats()
    expect(s.done).toBe(1)
    expect(s.last).toMatchObject({ width: 40, height: 40 })
    expect(s.last!.report!.applied).toBe(true)
  })

  it('an error leaves the canvas exactly as drawn, is counted and logged once, and never throws', async () => {
    const m = await load()
    const ctx = fakeContext(20, 20)
    ctx.getImageData.mockImplementation(() => {
      throw new Error('tainted')
    })
    expect(m.enhanceCanvas(asCtx(ctx), 20, 20)).toBe(false)
    expect(m.enhanceCanvas(asCtx(ctx), 20, 20)).toBe(false)
    expect(ctx.writes).toBe(0)
    expect(m.enhanceStats().errors).toBe(2)
    expect(recordPush).toHaveBeenCalledTimes(1)
    expect(vi.mocked(recordPush).mock.calls[0]![0].error).toMatch(/photo not enhanced: error: tainted/)
  })

  it('over the time budget: keeps that photo, then stops enhancing for this page load', async () => {
    const m = await load()
    let t = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      t += m.ENHANCE_BUDGET_MS // start, then end: one run reads as the whole budget and more
      return t + (t > m.ENHANCE_BUDGET_MS ? 1 : 0)
    })
    const ctx = fakeContext(16, 16)
    expect(m.enhanceCanvas(asCtx(ctx), 16, 16)).toBe(true)
    expect(m.enhanceStats().slow).toBe(true)
    expect(m.enhanceCanvas(asCtx(ctx), 16, 16)).toBe(false)
    expect(ctx.reads).toBe(1)
    expect(m.enhanceStats().skipped).toBe(1)
    expect(vi.mocked(recordPush).mock.calls[0]![0].error).toMatch(/slow/)
  })

  it('leaves a picture far over the upload size alone, without reading it', async () => {
    const m = await load()
    const ctx = fakeContext(2, 2)
    expect(m.enhanceCanvas(asCtx(ctx), 4000, 3000)).toBe(false)
    expect(ctx.reads).toBe(0)
  })

  it('a context that cannot read pixels back is skipped, not an error', async () => {
    const m = await load()
    expect(m.enhanceCanvas(asCtx({ drawImage() {} }), 100, 100)).toBe(false)
    expect(m.enhanceStats().errors).toBe(0)
    expect(recordPush).not.toHaveBeenCalled()
  })
})

describe('encodeUploadJpeg', () => {
  it('enhanced: encoded at 0.80 and known as enhanced', async () => {
    const m = await load()
    const q: number[] = []
    const ctx = fakeContext(30, 30)
    const blob = await m.encodeUploadJpeg(fakeCanvas(30, 30, q), asCtx(ctx))
    expect(ctx.writes).toBe(1)
    expect(q).toEqual([m.ENHANCED_QUALITY])
    expect(m.wasEnhanced(blob)).toBe(true)
  })

  it('switched off: not read, encoded at 0.82, not marked', async () => {
    const m = await load()
    m.setAutoEnhance(false)
    const q: number[] = []
    const ctx = fakeContext(30, 30)
    const blob = await m.encodeUploadJpeg(fakeCanvas(30, 30, q), asCtx(ctx))
    expect(ctx.reads).toBe(0)
    expect(q).toEqual([m.PLAIN_QUALITY])
    expect(m.wasEnhanced(blob)).toBe(false)
  })

  it('a copy of an enhanced photo is not enhanced again, and keeps the quality asked for', async () => {
    const m = await load()
    const q: number[] = []
    const ctx = fakeContext(30, 30)
    await m.encodeUploadJpeg(fakeCanvas(30, 30, q), asCtx(ctx), { enhance: false, quality: 0.7 })
    expect(ctx.reads).toBe(0)
    expect(q).toEqual([0.7])
  })

  it('an enhance that fails still saves the photo, as drawn, at the usual quality', async () => {
    const m = await load()
    const q: number[] = []
    const ctx = fakeContext(30, 30)
    ctx.putImageData.mockImplementation(() => {
      throw new Error('out of memory')
    })
    const before = new Uint8ClampedArray(ctx.data)
    const blob = await m.encodeUploadJpeg(fakeCanvas(30, 30, q), asCtx(ctx))
    expect(blob).toBeInstanceOf(Blob)
    expect(ctx.data).toEqual(before)
    expect(q).toEqual([m.PLAIN_QUALITY])
    expect(m.wasEnhanced(blob)).toBe(false)
  })
})

describe('the More screen switch', () => {
  it('shows On pressed by default; Off turns it off on this device', async () => {
    const m = await load()
    // More imports the module afresh after the reset above.
    const { default: More } = await import('../more/More')
    const el = render(
      createElement(
        MemoryRouter,
        null,
        createElement(More, {
          user: { email: 'a@b.c', name: 'A', links: { sheet: 'x', exports: 'y', photos: 'z' } } as never,
          theme: 'auto',
          onTheme: () => {},
          onSignOut: () => {},
        }),
      ),
    )
    const group = el.querySelector('[role="group"][aria-label="Auto-enhance photos"]')!
    expect(group).toBeTruthy()
    expect(group.querySelector('button[aria-pressed="true"]')?.textContent).toBe('On')
    const off = Array.from(group.querySelectorAll('button')).find((b) => b.textContent === 'Off')!
    act(() => off.click())
    expect(localStorage.getItem('tikshop.autoEnhance')).toBe('off')
    expect(m.autoEnhanceOn()).toBe(false)
    expect(group.querySelector('button[aria-pressed="true"]')?.textContent).toBe('Off')
  })
})
