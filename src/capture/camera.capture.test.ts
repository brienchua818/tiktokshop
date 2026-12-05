// @vitest-environment happy-dom
/**
 * captureFrame releases every canvas it makes (review, 5 Dec). Its full-frame
 * canvas was never released: ~11 MB a shot at 1920x1440, and iOS caps canvas
 * memory, so thirty quick Bulk Add shots in one stream could reload the page.
 */
import { it, expect, vi, afterEach } from 'vitest'
import { captureFrame, grabSquare } from './camera'

const restore: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  restore.splice(0).forEach((f) => f())
})

function fakeCanvasWorld() {
  const canvases: HTMLCanvasElement[] = []
  const draws: unknown[][] = []
  const make = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = make(tag)
    if (tag === 'canvas') canvases.push(el as HTMLCanvasElement)
    return el
  }) as typeof document.createElement)
  const proto = HTMLCanvasElement.prototype as unknown as { getContext: unknown; toBlob: unknown }
  const saved = { getContext: proto.getContext, toBlob: proto.toBlob }
  restore.push(() => Object.assign(proto, saved))
  proto.getContext = () => ({ drawImage: (...a: unknown[]) => draws.push(a) })
  proto.toBlob = (cb: (b: Blob) => void) => cb(new Blob(['j']))
  ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async (src: HTMLCanvasElement) => ({
    width: src.width,
    height: src.height,
    close() {},
  })
  return { canvases, draws }
}

it('thirty shots leave no canvas holding pixels', async () => {
  const { canvases } = fakeCanvasWorld()
  const video = { videoWidth: 1920, videoHeight: 1440 } as HTMLVideoElement
  for (let i = 0; i < 30; i++) await captureFrame(video)
  expect(canvases.length).toBeGreaterThan(0)
  expect(canvases.filter((c) => c.width * c.height > 0)).toEqual([])
})

it('grabSquare draws the centre square straight from the video, no full-frame copy', () => {
  const { canvases, draws } = fakeCanvasWorld()
  const video = { videoWidth: 1920, videoHeight: 1440 } as HTMLVideoElement
  const square = grabSquare(video)
  expect(canvases).toHaveLength(1)
  expect(square.width).toBe(square.height)
  expect(square.width).toBeLessThanOrEqual(1440)
  // sx 240, sy 0, the 1440 square, into the output square.
  expect(draws[0]!.slice(1, 5)).toEqual([240, 0, 1440, 1440])
})

it('grabSquare refuses a video with no frame yet', () => {
  fakeCanvasWorld()
  expect(() => grabSquare({ videoWidth: 0, videoHeight: 0 } as HTMLVideoElement)).toThrow(/not ready/)
})
