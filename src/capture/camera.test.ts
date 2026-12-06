import { describe, it, expect, vi, afterEach } from 'vitest'
import { squareCropRect, isTooSmall, describeMediaError, toSquareJpeg } from './camera'
import { IMAGE_TARGET_PX, IMAGE_MIN_PX, IMAGE_MAX_PX } from '../lib/tiktok-rules'

describe('squareCropRect', () => {
  it('centres the crop on a landscape photo', () => {
    // 4000 wide, 3000 tall: the square is 3000, offset 500 from the left.
    const r = squareCropRect(4000, 3000)
    expect(r.size).toBe(3000)
    expect(r.sx).toBe(500)
    expect(r.sy).toBe(0)
  })

  it('centres the crop on a portrait photo', () => {
    const r = squareCropRect(3000, 4000)
    expect(r.size).toBe(3000)
    expect(r.sx).toBe(0)
    expect(r.sy).toBe(500)
  })

  it('takes the whole frame when already square', () => {
    const r = squareCropRect(2000, 2000)
    expect(r).toMatchObject({ sx: 0, sy: 0, size: 2000 })
  })

  it('downscales a large photo to the 1080px target', () => {
    // 1080, not 1600: well under half the upload on weak 4G (29-30 Nov).
    expect(IMAGE_TARGET_PX).toBe(1080)
    expect(squareCropRect(4000, 3000).out).toBe(1080)
    // A phone's 12 MP frame lands on the target too, not merely under 1600.
    expect(squareCropRect(4032, 3024).out).toBe(1080)
  })

  it('keeps a photo between the target and the old 1600 at the target', () => {
    expect(squareCropRect(1600, 1600).out).toBe(1080)
  })

  it('keeps the target inside TikTok’s accepted window', () => {
    expect(IMAGE_TARGET_PX).toBeGreaterThanOrEqual(IMAGE_MIN_PX)
    expect(IMAGE_TARGET_PX).toBeLessThanOrEqual(IMAGE_MAX_PX)
  })

  it('never upscales a small photo, which would only inflate the upload', () => {
    // 800px source stays 800px rather than being stretched to 1200.
    expect(squareCropRect(800, 900).out).toBe(800)
  })

  it('honours a custom target', () => {
    expect(squareCropRect(4000, 4000, 1000).out).toBe(1000)
  })

  it('stays within TikTok’s 4000px ceiling', () => {
    expect(squareCropRect(8000, 8000, 9000).out).toBeLessThanOrEqual(4000)
  })

  it('returns whole pixels, since a fractional crop shifts the image', () => {
    const r = squareCropRect(1001, 1000)
    expect(Number.isInteger(r.sx)).toBe(true)
    expect(Number.isInteger(r.sy)).toBe(true)
    expect(Number.isInteger(r.out)).toBe(true)
  })

  it('rejects a zero or negative source', () => {
    expect(() => squareCropRect(0, 100)).toThrow(/Cannot crop/)
    expect(() => squareCropRect(100, -1)).toThrow(/Cannot crop/)
  })
})

describe('isTooSmall', () => {
  it('flags anything under TikTok’s 300px main-image minimum', () => {
    expect(isTooSmall(299, 1000)).toBe(true)
    expect(isTooSmall(300, 300)).toBe(false)
    expect(isTooSmall(1600, 1600)).toBe(false)
  })
})

describe('describeMediaError', () => {
  it('tells the operator how to fix a blocked permission', () => {
    const msg = describeMediaError({ name: 'NotAllowedError' }, 'microphone')
    expect(msg).toMatch(/Microphone access was blocked/)
    // Names the actual menu rather than "site settings" in the abstract.
    expect(msg).toMatch(/Website Settings/)
  })

  it('says how to stop being asked every time, not just how to allow it once', () => {
    // iOS grants this per browsing session, so the permission lapses rather
    // than breaks. Telling someone to allow it again is advice they will need
    // again tomorrow; installing to the Home Screen is the one that sticks.
    const msg = describeMediaError({ name: 'NotAllowedError' }, 'camera')
    expect(msg).toMatch(/Add to Home Screen/)
  })

  it('explains a camera already in use', () => {
    expect(describeMediaError({ name: 'NotReadableError' }, 'camera')).toMatch(/already in use/)
  })

  it('explains a missing device', () => {
    expect(describeMediaError({ name: 'NotFoundError' }, 'camera')).toMatch(/No camera was found/)
  })

  it('falls back to the underlying message rather than an empty string', () => {
    expect(describeMediaError(new Error('boom'), 'camera')).toMatch(/boom/)
  })
})

describe('toSquareJpeg', () => {
  // No canvas in node: a stand-in that records its size and what it drew.
  function fakeCanvas(encodes = true) {
    const canvas = {
      width: 0,
      height: 0,
      sizes: [] as number[],
      getContext: () => ({ drawImage: () => canvas.sizes.push(canvas.width) }),
      toBlob: (cb: (b: Blob | null) => void) => cb(encodes ? new Blob(['jpeg']) : null),
    }
    return canvas
  }
  function stub(canvases: ReturnType<typeof fakeCanvas>[]) {
    const bitmap = { width: 2000, height: 1500, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    let i = 0
    vi.stubGlobal('document', { createElement: () => canvases[i++] })
    return bitmap
  }
  afterEach(() => vi.unstubAllGlobals())

  it('releases the canvas pixels once encoded', async () => {
    // iOS frees a canvas lazily and caps the total, so forty photos in a
    // Bulk Add batch reloaded the page (India, 29 Nov).
    const canvas = fakeCanvas()
    const bitmap = stub([canvas])
    await toSquareJpeg(new Blob())
    expect(canvas.sizes).toEqual([IMAGE_TARGET_PX])
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('releases it when encoding fails too', async () => {
    const canvas = fakeCanvas(false)
    stub([canvas])
    await expect(toSquareJpeg(new Blob())).rejects.toThrow(/encode/)
    expect([canvas.width, canvas.height]).toEqual([0, 0])
  })

  it('uses a canvas of its own each call, sized to the target asked for', async () => {
    const a = fakeCanvas()
    const b = fakeCanvas()
    stub([a, b])
    await Promise.all([toSquareJpeg(new Blob()), toSquareJpeg(new Blob(), { target: 300, quality: 0.7 })])
    expect(a.sizes).toEqual([IMAGE_TARGET_PX])
    expect(b.sizes).toEqual([300])
  })

  it('refuses a photo that came back sideways to the preview, and frees it (6 Dec)', async () => {
    const canvas = fakeCanvas()
    const bitmap = stub([canvas]) // 2000x1500: landscape
    await expect(toSquareJpeg(new Blob(), { orientation: 'portrait' })).rejects.toThrow(/landscape/)
    expect(bitmap.close).toHaveBeenCalled()
    expect(canvas.sizes).toEqual([])
    await expect(toSquareJpeg(new Blob(), { orientation: 'landscape' })).resolves.toBeInstanceOf(Blob)
  })
})
