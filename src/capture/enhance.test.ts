import { describe, it, expect } from 'vitest'
import { enhance, planEnhance } from './enhance'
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

/** A shadow along the left edge (under a table, a fold): a real room's darks. */
function withShadow(px: Uint8ClampedArray, n: number): Uint8ClampedArray {
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n / 8; x++) {
      const p = (y * n + x) * 4
      for (let c = 0; c < 3; c++) px[p + c] = px[p + c]! * 0.3
    }
  return px
}

describe('enhance (capture/enhance.ts)', () => {
  it('takes much of a mild warm cast off a grey floor (what a phone\'s own white balance leaves)', () => {
    const px = quiltOnFloor(96, [1.04, 1, 0.94])
    const [r0, , b0] = means(px)
    const rep = enhance(px, 96, 96)
    const [r1, , b1] = means(px)
    expect(rep.applied).toBe(true)
    // Blue raised, red lowered: the red/blue ratio moves most of the way back towards 1.
    expect(rep.gains![2]).toBeGreaterThan(1.01)
    expect(rep.gains![0]).toBeLessThan(1)
    const before = Math.abs(Math.log(r0 / b0))
    const after = Math.abs(Math.log(r1 / b1))
    expect(after).toBeLessThan(before * 0.75)
  })

  it('takes a cool cast off too', () => {
    const px = quiltOnFloor(96, [0.95, 1, 1.06])
    const rep = enhance(px, 96, 96)
    expect(rep.gains![0]).toBeGreaterThan(1.01)
    expect(rep.gains![2]).toBeLessThan(0.99)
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

  it('brightens a dark photo without blowing out the whites', () => {
    const px = withShadow(quiltOnFloor(96, [1, 1, 1], 0.62), 96)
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

  it('enhancing never makes a sharp photo read as blurry (the hint is judged on the pixels before it anyway)', () => {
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
      // Never judged blurrier than it was; and it moves the measure only a little.
      if (before.blur < BLUR_LIMIT - 0.05) expect(looksBlurry(after)).toBe(false)
      expect(Math.abs(after.blur - before.blur)).toBeLessThan(0.05)
    }
  })

  it('run in row bands, it gives exactly what one pass gives', () => {
    const a = quiltOnFloor(70, [1.05, 1, 0.92], 0.8)
    const b = new Uint8ClampedArray(a)
    enhance(a, 70, 70)
    const plan = planEnhance(b, 70, 70)
    for (const [y0, y1] of [
      [0, 17],
      [17, 18],
      [18, 69],
      [69, 500],
    ] as const)
      plan.run!(y0, y1)
    expect(b).toEqual(a)
  })
})

/** CIE L*, chroma and hue of an sRGB colour. */
function lch([r, g, b]: [number, number, number]) {
  const f = (c: number) => {
    c /= 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const R = f(r)
  const G = f(g)
  const B = f(b)
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116)
  const X = t((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047)
  const Y = t(0.2126 * R + 0.7152 * G + 0.0722 * B)
  const Z = t((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883)
  const A = 500 * (X - Y)
  const Bb = 200 * (Y - Z)
  return { L: 116 * Y - 16, C: Math.hypot(A, Bb), h: ((Math.atan2(Bb, A) * 180) / Math.PI + 360) % 360 }
}

const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))

/**
 * One fabric filling the frame: its colour with quilting lines, a soft
 * fall-off of the light and a little sensor noise, as a phone shows it.
 */
function fabricFill(n: number, rgb: [number, number, number], quilt = 0.18): Uint8ClampedArray {
  seed = 5
  return picture(n, n, (x, y) => {
    const d = Math.min(Math.abs(((x + y) % 24) - 12), Math.abs(((x - y + 2400) % 24) - 12))
    let f = 1 - 0.1 * (((x - n / 2) ** 2 + (y - n / 2) ** 2) / (n * n))
    if (d < 2) f *= 1 - quilt
    const t = noise(3)
    return rgb.map((c) => Math.round(c * f + t)) as [number, number, number]
  })
}

/** Share of pixels with a channel at 254 or above. */
function clipped(px: Uint8ClampedArray): number {
  let c = 0
  for (let p = 0; p < px.length; p += 4) if (px[p]! >= 254 || px[p + 1]! >= 254 || px[p + 2]! >= 254) c++
  return c / (px.length / 4)
}

describe('enhance keeps the product its own colour (review, 6 Dec)', () => {
  const N = 96
  it.each([
    ['pastel pink', [238, 196, 204]],
    ['pale pink', [246, 226, 230]],
    ['beige', [222, 200, 165]],
    ['sky blue', [184, 206, 232]],
    ['mint', [190, 222, 200]],
  ] as const)('a %s fabric filling the frame is not "corrected" towards white', (_name, rgb) => {
    const px = fabricFill(N, [...rgb])
    const before = lch(means(px))
    enhance(px, N, N)
    const after = lch(means(px))
    expect(hueGap(before.h, after.h)).toBeLessThan(5)
    expect(after.C).toBeGreaterThan(before.C * 0.85)
    expect(clipped(px)).toBeLessThan(0.01)
  })

  it.each([
    ['navy', [26, 34, 74]],
    ['maroon', [96, 22, 36]],
    ['mid grey', [168, 168, 168]],
    ['mustard', [204, 160, 52]],
  ] as const)('a %s fabric filling the frame keeps its lightness and colour', (_name, rgb) => {
    const px = fabricFill(N, [...rgb], 0.25)
    const before = lch(means(px))
    const rep = enhance(px, N, N)
    const after = lch(means(px))
    expect(Math.abs(after.L - before.L)).toBeLessThan(3)
    expect(Math.abs(after.C - before.C)).toBeLessThan(Math.max(1, before.C * 0.1))
    expect(rep.levels!.gamma).toBe(1)
    expect(clipped(px)).toBeLessThan(0.01)
  })

  it('a saturated red and mustard print with cream motifs is not pushed past white in one channel', () => {
    seed = 9
    const px = picture(120, 120, (x, y) => {
      const t = noise(3)
      const cx = (x % 40) - 20
      const cy = (y % 40) - 20
      if (cx * cx + cy * cy < 60) return [232 + t, 214 + t, 178 + t]
      return ((x / 40) | 0) % 2 ? [196 + t, 28 + t, 38 + t] : [204 + t, 160 + t, 52 + t]
    })
    const before = clipped(px)
    enhance(px, 120, 120)
    expect(clipped(px) - before).toBeLessThan(0.01)
  })

  it('a charcoal quilt on a white sheet stays charcoal (no black point without shadows)', () => {
    seed = 2
    const px = picture(100, 100, (x, y) => {
      const t = noise(3)
      return x > 25 && x < 75 && y > 25 && y < 75 ? [70 + t, 70 + t, 72 + t] : [238 + t, 236 + t, 232 + t]
    })
    const inner = (p: Uint8ClampedArray) => {
      const q = new Uint8ClampedArray(30 * 30 * 4)
      for (let y = 0; y < 30; y++) q.set(p.subarray(((35 + y) * 100 + 35) * 4, ((35 + y) * 100 + 65) * 4), y * 30 * 4)
      return lch(means(q)).L
    }
    const before = inner(px)
    enhance(px, 100, 100)
    expect(Math.abs(inner(px) - before)).toBeLessThan(3)
  })

  it('a dim photo with a blown window in it is still brightened', () => {
    const px = withShadow(quiltOnFloor(96, [1, 1, 1], 0.45), 96)
    for (let y = 0; y < 30; y++)
      for (let x = 66; x < 96; x++) {
        const p = (y * 96 + x) * 4
        px[p] = px[p + 1] = px[p + 2] = 255
      }
    const before = means(px)
    const rep = enhance(px, 96, 96)
    expect(rep.levels!.gamma).toBeLessThan(1)
    expect(means(px)[1]).toBeGreaterThan(before[1] * 1.1)
  })

  it('a cast too strong to tell from the fabric is left alone, not made stronger', () => {
    // Every grey shot strongly amber: no pixel near-grey as shot.
    const px = quiltOnFloor(96, [1.2, 1, 0.7])
    const before = lch(means(px))
    const rep = enhance(px, 96, 96)
    const after = lch(means(px))
    expect(rep.gains).toEqual([1, 1, 1])
    expect(after.C).toBeLessThan(before.C * 1.1)
  })
})
