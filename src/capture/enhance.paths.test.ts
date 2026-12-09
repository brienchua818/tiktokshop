// @vitest-environment happy-dom
/**
 * Every upload photo is enhanced exactly once, in its own encode canvas, and
 * that canvas is still released (review, 5 Dec: iOS caps canvas memory). The
 * paths: a gallery pick or a frame (toSquareJpeg), a full photo
 * (encodeTurned). Bulk Add's tile copy of an already-enhanced photo is not
 * enhanced again.
 */
import { it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

vi.mock('../offline/pushlog', () => ({ recordPush: vi.fn() }))

import { captureFrame, toSquareJpeg } from './camera'
import { encodeTurned } from './still'
import { canvasReadsTrue, setAutoEnhance, wasEnhanced } from './autoEnhance'

const restore: (() => void)[] = []
// The once-a-page-load check that canvas reads come back true, done before the doubles below.
beforeAll(() => {
  canvasReadsTrue()
})
beforeEach(() => setAutoEnhance(true))
afterEach(() => {
  vi.restoreAllMocks()
  restore.splice(0).forEach((f) => f())
  setAutoEnhance(true)
})

/** Canvases whose 2D context keeps real pixels, so the enhance can run on them. */
function pixelWorld() {
  const canvases: HTMLCanvasElement[] = []
  const reads: { canvas: HTMLCanvasElement; w: number; h: number }[] = []
  const writes: HTMLCanvasElement[] = []
  const qualities: number[] = []
  const make = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = make(tag)
    if (tag === 'canvas') canvases.push(el as HTMLCanvasElement)
    return el
  }) as typeof document.createElement)
  const proto = HTMLCanvasElement.prototype as unknown as { getContext: unknown; toBlob: unknown }
  const saved = { getContext: proto.getContext, toBlob: proto.toBlob }
  restore.push(() => Object.assign(proto, saved))
  proto.getContext = function (this: HTMLCanvasElement) {
    const canvas = this
    return {
      drawImage() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        reads.push({ canvas, w, h })
        const data = new Uint8ClampedArray(w * h * 4)
        for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : 60 + ((i * 7) % 120)
        return { data, width: w, height: h }
      },
      putImageData() {
        writes.push(canvas)
      },
    }
  }
  proto.toBlob = (cb: (b: Blob) => void, _t: string, q: number) => {
    qualities.push(q)
    cb(new Blob(['j']))
  }
  ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async (src: { width: number; height: number }) => ({
    width: src.width,
    height: src.height,
    close() {},
  })
  return { canvases, reads, writes, qualities }
}

it('a gallery pick: enhanced once in its 1080 encode canvas, which is then released', async () => {
  const w = pixelWorld()
  const blob = await toSquareJpeg({ width: 4032, height: 3024 } as unknown as ImageBitmapSource)
  expect(w.reads).toHaveLength(1)
  expect(w.reads[0]).toMatchObject({ w: 1080, h: 1080 })
  expect(w.writes).toEqual([w.reads[0]!.canvas])
  expect(w.qualities).toEqual([0.82])
  expect(wasEnhanced(blob)).toBe(true)
  // One canvas, at the upload size, released after: no extra full-size canvas.
  expect(w.canvases).toHaveLength(1)
  expect(w.canvases.filter((c) => c.width * c.height > 0)).toEqual([])
})

it('a video frame shot: enhanced once, every canvas released', async () => {
  const w = pixelWorld()
  const blob = await captureFrame({ videoWidth: 1920, videoHeight: 1440 } as HTMLVideoElement)
  expect(w.reads).toHaveLength(1)
  expect(wasEnhanced(blob)).toBe(true)
  expect(w.canvases.filter((c) => c.width * c.height > 0)).toEqual([])
})

it('a full photo, turned: enhanced once at 1080 in its own canvas, released', async () => {
  const w = pixelWorld()
  const bitmap = { width: 4032, height: 3024, close() {} } as unknown as ImageBitmap
  const blob = await encodeTurned(bitmap, 3024, 90)
  expect(w.reads).toHaveLength(1)
  expect(w.reads[0]).toMatchObject({ w: 1080, h: 1080 })
  expect(w.writes).toEqual([w.reads[0]!.canvas])
  expect(wasEnhanced(blob)).toBe(true)
  expect(w.canvases).toHaveLength(1)
  expect(w.canvases[0]!.width).toBe(0)
})

it("Bulk Add's tile copy is not enhanced again", async () => {
  const w = pixelWorld()
  await toSquareJpeg({ width: 1080, height: 1080 } as unknown as ImageBitmapSource, { target: 300, quality: 0.7, enhance: false })
  expect(w.reads).toHaveLength(0)
  expect(w.qualities).toEqual([0.7])
})

it('switched off on this device: no photo is read back, and the usual quality', async () => {
  const w = pixelWorld()
  setAutoEnhance(false)
  const blob = await toSquareJpeg({ width: 4032, height: 3024 } as unknown as ImageBitmapSource)
  await encodeTurned({ width: 4032, height: 3024, close() {} } as unknown as ImageBitmap, 3024, 0)
  expect(w.reads).toHaveLength(0)
  expect(w.qualities).toEqual([0.82, 0.82])
  expect(wasEnhanced(blob)).toBe(false)
})

it('a gallery photo this app already enhanced (it carries the marker) is not enhanced again', async () => {
  const w = pixelWorld()
  const mark = new TextEncoder().encode('tikshop-enhanced')
  const head = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0, mark.length + 2, ...mark, 0xff, 0xda, 0, 2])
  const again = Object.assign(new Blob([head], { type: 'image/jpeg' }), { width: 1080, height: 1080 })
  const plain = Object.assign(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2])], { type: 'image/jpeg' }), {
    width: 1080,
    height: 1080,
  })
  const blob = await toSquareJpeg(again)
  expect(w.reads).toHaveLength(0)
  expect(wasEnhanced(blob)).toBe(false)
  // An ordinary gallery JPEG still is.
  expect(wasEnhanced(await toSquareJpeg(plain))).toBe(true)
  expect(w.reads).toHaveLength(1)
})
