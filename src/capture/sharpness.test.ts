import { describe, it, expect } from 'vitest'
import {
  BLUR_LIMIT,
  BLUR_MIN_ACTIVITY,
  blurOfPixels,
  laplacianVariance,
  looksBlurry,
  lumaOf,
  sharpestIndex,
  sharpnessOfPixels,
} from './sharpness'

/** A square greyscale test card as RGBA: `f(x, y)` gives the grey level. */
function card(n: number, f: (x: number, y: number) => number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(n * n * 4)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const v = f(x, y)
      const p = (y * n + x) * 4
      out[p] = out[p + 1] = out[p + 2] = v
      out[p + 3] = 255
    }
  return out
}

/** A box blur of radius r, as a lens out of focus or a shaken hand would smear. */
function boxBlur(rgba: Uint8ClampedArray, n: number, r: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let sum = 0
      let k = 0
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const xx = Math.min(n - 1, Math.max(0, x + dx))
          const yy = Math.min(n - 1, Math.max(0, y + dy))
          sum += rgba[(yy * n + xx) * 4]!
          k++
        }
      const p = (y * n + x) * 4
      out[p] = out[p + 1] = out[p + 2] = sum / k
      out[p + 3] = 255
    }
  return out
}

describe('sharpness', () => {
  const N = 64
  // A woven-looking pattern: stripes and a check, like a printed quilt.
  const weave = card(N, (x, y) => (((x >> 1) + (y >> 2)) % 2 ? 200 : 40))

  it('luma weights green most, as the eye does', () => {
    const l = lumaOf([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255], 3, 1)
    expect(l[1]).toBeGreaterThan(l[0]!)
    expect(l[0]).toBeGreaterThan(l[2]!)
  })

  it('a flat grey has no edges at all', () => {
    expect(sharpnessOfPixels(card(N, () => 128), N, N)).toBe(0)
  })

  it('falls steadily as the same scene gets blurrier', () => {
    const s0 = sharpnessOfPixels(weave, N, N)
    const s1 = sharpnessOfPixels(boxBlur(weave, N, 1), N, N)
    const s2 = sharpnessOfPixels(boxBlur(weave, N, 2), N, N)
    expect(s0).toBeGreaterThan(s1)
    expect(s1).toBeGreaterThan(s2)
    expect(s2).toBeGreaterThan(0)
  })

  it('has no answer for an image with no interior', () => {
    expect(laplacianVariance([1, 2, 3, 4], 2, 2)).toBeNaN()
  })

  it('picks the sharpest, and an unscored frame never wins', () => {
    expect(sharpestIndex([10, 30, 20])).toBe(1)
    expect(sharpestIndex([NaN, 5, NaN])).toBe(1)
    expect(sharpestIndex([NaN, NaN])).toBe(0)
    expect(sharpestIndex([])).toBe(0)
  })

  describe('blur of one photo, on its own (review, 6 Dec)', () => {
    const M = 128
    // A printed quilt: blocks of colour with hard edges.
    const print = card(M, (x, y) => ((((x / 9) | 0) * 7 + ((y / 13) | 0) * 3) % 5) * 50)
    // A plain sheet: one colour, sensor noise (deterministic).
    let seed = 7
    const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) % 5) - 2
    const plain = card(M, () => 150 + noise())
    // Smooth, noiseless folds: almost nothing to judge.
    const folds = card(M, (x) => 140 + 20 * Math.sin(x / 20))

    it('rises steadily as the same photo gets blurrier', () => {
      const b0 = blurOfPixels(print, M, M).blur
      const b1 = blurOfPixels(boxBlur(print, M, 1), M, M).blur
      const b3 = blurOfPixels(boxBlur(print, M, 3), M, M).blur
      expect(b0).toBeLessThan(b1)
      expect(b1).toBeLessThan(b3)
    })

    it('a sharp print is not flagged; a smeared one is', () => {
      expect(looksBlurry(blurOfPixels(print, M, M))).toBe(false)
      expect(looksBlurry(blurOfPixels(boxBlur(print, M, 4), M, M))).toBe(true)
    })

    it('a sharp plain sheet is never flagged: no other product is the yardstick', () => {
      const m = blurOfPixels(plain, M, M)
      expect(m.blur).toBeLessThan(BLUR_LIMIT)
      expect(looksBlurry(m)).toBe(false)
    })

    it('a scene with almost nothing in it is not judged at all', () => {
      const m = blurOfPixels(folds, M, M)
      expect(m.activity).toBeLessThan(BLUR_MIN_ACTIVITY)
      expect(looksBlurry(m)).toBe(false)
    })

    it('never flags an unknown measure', () => {
      expect(looksBlurry(null)).toBe(false)
      expect(looksBlurry({ blur: NaN, activity: 10 })).toBe(false)
    })
  })
})
