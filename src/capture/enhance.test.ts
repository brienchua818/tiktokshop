import { describe, it, expect } from 'vitest'
import { enhance } from './enhance'
import { BLUR_LIMIT, blurOfPixels, looksBlurry } from './sharpness'

/** RGBA pixels of width x height, `f(x, y)` giving [r, g, b]. */
function picture(w: number, h: number, f: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = f(x, y)
      const p = (y * w + x) * 4
      out[p] = r
      out[p + 1] = g
      out[p + 2] = b
      out[p + 3] = 255
    }
  return out
}

/** Mean of each channel. */
function means(px: Uint8ClampedArray): [number, number, number] {
  let r = 0
  let g = 0
  let b = 0
  const n = px.length / 4
  for (let p = 0; p < px.length; p += 4) {
    r += px[p]!
    g += px[p + 1]!
    b += px[p + 2]!
  }
  return [r / n, g / n, b / n]
}

let seed = 11
const noise = (amp: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % (2 * amp + 1)) - amp

/**
 * A stone floor with a quilt on it: grey floor with texture around a lighter
 * printed square in the middle, all under `cast` (multiplied per channel).
 */
function quiltOnFloor(n: number, cast: [number, number, number], lift = 1): Uint8ClampedArray {
  seed = 11
  return picture(n, n, (x, y) => {
    const inQuilt = x > n / 4 && x < (3 * n) / 4 && y > n / 4 && y < (3 * n) / 4
    const base = inQuilt ? (((x >> 3) + (y >> 3)) % 3 === 0 ? [200, 120, 140] : [225, 222, 215]) : [150, 150, 150]
    const t = noise(6)
    return [0, 1, 2].map((c) => Math.round((base[c]! + t) * cast[c]! * lift)) as [number, number, number]
  })
}

describe('enhance (capture/enhance.ts)', () => {
  it('takes most of a warm cast off a grey floor', () => {
    const px = quiltOnFloor(96, [1.12, 1, 0.82])
    const [r0, , b0] = means(px)
    const rep = enhance(px, 96, 96)
    const [r1, , b1] = means(px)
    expect(rep.applied).toBe(true)
    // Blue raised, red lowered: the red/blue ratio moves most of the way back towards 1.
    expect(rep.gains![2]).toBeGreaterThan(1.05)
    expect(rep.gains![0]).toBeLessThan(1)
    const before = Math.abs(Math.log(r0 / b0))
    const after = Math.abs(Math.log(r1 / b1))
    expect(after).toBeLessThan(before * 0.6)
  })

  it('takes a cool cast off too', () => {
    const px = quiltOnFloor(96, [0.88, 1, 1.12])
    const rep = enhance(px, 96, 96)
    expect(rep.gains![0]).toBeGreaterThan(1.03)
    expect(rep.gains![2]).toBeLessThan(0.97)
  })

  it('leaves a saturated red fabric red: no white balance without enough neutral to trust', () => {
    seed = 3
    // A red pouch filling the frame, with a pink print: almost nothing neutral.
    const px = picture(80, 80, (x, y) => {
      const t = noise(5)
      return ((x >> 2) + (y >> 2)) % 4 === 0 ? [235 + t, 150 + t, 160 + t] : [170 + t, 25 + t, 30 + t]
    })
    const [r0, g0, b0] = means(px)
    const rep = enhance(px, 80, 80)
    const [r1, g1, b1] = means(px)
    expect(rep.neutralShare!).toBeLessThan(0.12)
    expect(rep.gains![0]).toBeCloseTo(1, 2)
    expect(rep.gains![2]).toBeCloseTo(1, 2)
    // Still red, and no redder in hue: red's lead over blue barely moves.
    expect(r1).toBeGreaterThan(g1 * 2)
    expect(r1 / b1).toBeGreaterThan((r0 / b0) * 0.9)
    expect(r1 / b1).toBeLessThan((r0 / b0) * 1.25)
    expect(Math.abs(g1 - g0)).toBeLessThan(20)
  })

  it('brightens a dark, flat photo without blowing out the whites', () => {
    const px = quiltOnFloor(96, [1, 1, 1], 0.62)
    const before = means(px)
    const rep = enhance(px, 96, 96)
    const after = means(px)
    expect(after[1]).toBeGreaterThan(before[1] * 1.15)
    expect(rep.levels!.gamma).toBeLessThan(1)
    let clipped = 0
    for (let p = 0; p < px.length; p += 4) if (px[p] === 255 && px[p + 1] === 255 && px[p + 2] === 255) clipped++
    expect(clipped / (96 * 96)).toBeLessThan(0.01)
  })

  it('does not lift a dark fabric in a well-exposed photo', () => {
    // Navy cloth with a bright white label: exposed fine, so no midtone lift.
    const px = picture(60, 60, (x, y) => (x < 10 && y < 10 ? [245, 245, 245] : [30, 40, 90]))
    const rep = enhance(px, 60, 60)
    expect(rep.levels!.gamma).toBe(1)
  })

  it('survives a picture of one colour', () => {
    for (const v of [0, 128, 255]) {
      const px = picture(32, 32, () => [v, v, v])
      const rep = enhance(px, 32, 32)
      expect(rep.applied).toBe(true)
      for (const x of px) expect(Number.isFinite(x)).toBe(true)
      // Every pixel still the same as every other.
      for (let p = 4; p < px.length; p += 4) expect([px[p], px[p + 1], px[p + 2]]).toEqual([px[0], px[1], px[2]])
    }
  })

  it('works on a picture that is not square, or one pixel', () => {
    const px = quiltOnFloor(64, [1.1, 1, 0.9]).subarray(0, 37 * 23 * 4)
    expect(enhance(px, 37, 23).applied).toBe(true)
    const one = new Uint8ClampedArray([120, 80, 60, 255])
    expect(enhance(one, 1, 1).applied).toBe(true)
    const tall = picture(3, 50, (_x, y) => [y * 5, 100, 200 - y * 3])
    expect(enhance(tall, 3, 50, { sharpen: 0.35 }).applied).toBe(true)
  })

  it('refuses, unchanged, what it cannot work on', () => {
    expect(enhance(new Uint8ClampedArray(0), 0, 0)).toEqual({ applied: false, skipped: 'empty' })
    const short = new Uint8ClampedArray(10 * 10 * 4 - 4).fill(90)
    expect(enhance(short, 10, 10)).toEqual({ applied: false, skipped: 'short buffer' })
    expect(short.every((v) => v === 90)).toBe(true)
  })

  it('keeps alpha, and gives the same answer every time', () => {
    const a = quiltOnFloor(48, [1.05, 1, 0.9])
    for (let p = 3; p < a.length; p += 4) a[p] = p % 7 === 0 ? 0 : 200
    const b = new Uint8ClampedArray(a)
    const alpha = a.filter((_, i) => i % 4 === 3)
    enhance(a, 48, 48)
    enhance(b, 48, 48)
    expect(a).toEqual(b)
    expect(a.filter((_, i) => i % 4 === 3)).toEqual(alpha)
  })

  it('works on a buffer that starts part-way into a larger one', () => {
    const whole = new Uint8ClampedArray(8 + 20 * 20 * 4)
    const view = whole.subarray(8)
    view.set(quiltOnFloor(20, [1, 1, 1]))
    const copy = new Uint8ClampedArray(view)
    enhance(view, 20, 20)
    enhance(copy, 20, 20)
    expect(view).toEqual(copy)
    expect(whole.subarray(0, 8).every((v) => v === 0)).toBe(true)
  })

  it('a photo that was blurry before enhancing is still flagged after it, at the enhanced limit', () => {
    // A printed quilt, smeared by degrees, as the blur hint would judge it.
    const M = 128
    const print = picture(M, M, (x, y) => {
      const v = ((((x / 9) | 0) * 7 + ((y / 13) | 0) * 3) % 5) * 50
      return [v, v, v]
    })
    const smear = (src: Uint8ClampedArray, r: number) => {
      const out = new Uint8ClampedArray(src.length)
      for (let y = 0; y < M; y++)
        for (let x = 0; x < M; x++) {
          let s = 0
          let k = 0
          for (let dy = -r; dy <= r; dy++)
            for (let dx = -r; dx <= r; dx++) {
              s += src[(Math.min(M - 1, Math.max(0, y + dy)) * M + Math.min(M - 1, Math.max(0, x + dx))) * 4]!
              k++
            }
          const p = (y * M + x) * 4
          out[p] = out[p + 1] = out[p + 2] = s / k
          out[p + 3] = 255
        }
      return out
    }
    for (const r of [0, 1, 2, 3, 4, 6]) {
      const raw = r ? smear(print, r) : print
      const before = blurOfPixels(raw, M, M)
      const done = new Uint8ClampedArray(raw)
      enhance(done, M, M)
      const after = blurOfPixels(done, M, M)
      // Never judged blurrier than it was, and never let off a flag it had.
      if (looksBlurry(before)) expect(looksBlurry(after, true)).toBe(true)
      if (before.blur < BLUR_LIMIT - 0.05) expect(looksBlurry(after, true)).toBe(false)
    }
  })
})
