/**
 * Auto-enhance for a product photo: brighter, cleaner, truer colour, done on
 * the phone in the encode step, so it costs no extra upload, no server and
 * no edit on TikTok afterwards (editing a live product's image can send it
 * back to review, so the photo is enhanced BEFORE its first upload).
 *
 * Brien, 6 Dec: "make the photo we take nicer, more enhanced, brighter,
 * cleaned up ... without wasting or affecting the upload speed ... pick the
 * low hanging fruit to try first".
 *
 * Pure: in place on canvas RGBA pixels, integer maths per pixel, the same
 * answer every time, no libraries. Tuned in the scratchpad (6 Dec) on nine
 * real listing photos (quilts, sheet sets, pouches and patchwork on stone
 * floors under mixed indoor light) and six made-worse copies: none came out
 * worse. ~21 ms at 1080 x 1080 in desktop Chromium, ~106 ms at 4x CPU
 * throttle. Caveat carried from that run: the real photos were already the
 * phone's processed, once-compressed 1080 JPEGs; fresh stills were not tried.
 *
 * Steps, in order:
 *   1. White balance from near-neutral pixels (stone floor, white cotton),
 *      found against the current estimate of the light three times with
 *      tightening limits, so a strong tungsten cast is still found. The cast
 *      is split into temperature (limited ~±22%) and tint (~±4%), so a pink
 *      or green fabric is never "corrected" to grey, and it is only applied
 *      when enough of the picture is neutral (none below 12%, full from 35%).
 *   2. Levels: black point from each pixel's darkest channel (a maroon or
 *      navy is not pushed more saturated), white point from luma, never
 *      stretched from below 190 (at most x1.34), with a highlight shoulder
 *      that keeps white quilting from clipping.
 *   3. Midtone lift only when the photo is under-exposed (its brightest parts
 *      are dim too). A dark fabric in a well-exposed photo stays dark.
 *   4. Vibrance: weak colours boosted more than strong ones, fading out in
 *      near-whites and near-blacks.
 *   5. Clarity: gentle midtone local contrast against a ~14 px soft blur.
 *   6. Sharpening: off by default (the full photos are already sharp).
 *
 * Assumes a little-endian platform (every phone and tablet this runs on): the
 * full-size pass reads and writes one pixel as one Uint32. Anything else, or
 * pixels it cannot view that way, is left untouched and said so in the report.
 */

export interface EnhanceOptions {
  /** Share of the measured colour cast removed. */
  wbStrength: number
  /** Per-channel white-balance gain limit (and 1/x below). */
  wbMaxGain: number
  /** Largest amber/blue cast believed, log units (~±22%). */
  wbMaxTemp: number
  /** Largest green/magenta cast believed, log units (~±4%). */
  wbMaxTint: number
  /** Neutral share of the picture below which white balance is left alone ... */
  wbNeutralLo: number
  /** ... and from which it runs at full strength. */
  wbNeutralHi: number
  blackPct: number
  whitePct: number
  /** Never lift the black point above this (0-255). */
  maxBlack: number
  /** Never stretch the whites from below this (0-255). */
  minWhite: number
  /** Median luma aimed at when the photo is dark (0-1). */
  targetMid: number
  /** How far towards targetMid. */
  midPull: number
  /** Strongest midtone lift. */
  minGamma: number
  /** 99.5th percentile luma at or above this: exposed fine, no midtone lift. */
  exposedHi: number
  /** Where the highlight shoulder starts (0-1). */
  knee: number
  vibrance: number
  clarity: number
  /** Luma sharpening amount; 0 is off. */
  sharpen: number
  /** Differences under this many grey levels are not sharpened (noise). */
  sharpThresh: number
}

export const ENHANCE_DEFAULTS: Readonly<EnhanceOptions> = Object.freeze({
  wbStrength: 0.7,
  wbMaxGain: 1.15,
  wbMaxTemp: 0.2,
  wbMaxTint: 0.04,
  wbNeutralLo: 0.12,
  wbNeutralHi: 0.35,
  blackPct: 0.004,
  whitePct: 0.995,
  maxBlack: 32,
  minWhite: 190,
  targetMid: 0.5,
  midPull: 0.5,
  minGamma: 0.8,
  exposedHi: 225,
  knee: 0.93,
  vibrance: 0.22,
  clarity: 0.14,
  sharpen: 0,
  sharpThresh: 3,
})

export interface EnhanceReport {
  /** False when the pixels were left exactly as they were, with why. */
  applied: boolean
  skipped?: string
  /** The light's colour as estimated, relative to green. */
  light?: [number, number, number]
  /** Share of sampled pixels taken as neutral (0-1). */
  neutralShare?: number
  /** White-balance gains applied, R G B. */
  gains?: [number, number, number]
  levels?: { lo: number; hi: number; med: number; black: number; white: number; gamma: number }
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

const round3 = (v: number) => Math.round(v * 1000) / 1000

/**
 * Enhance RGBA pixels in place (canvas ImageData order). Alpha is kept.
 * Never throws for an empty, uniform or odd-sized picture; a buffer shorter
 * than width x height x 4 is a caller's mistake and is refused unchanged.
 */
export function enhance(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: Partial<EnhanceOptions> = {},
): EnhanceReport {
  const o: EnhanceOptions = { ...ENHANCE_DEFAULTS, ...options }
  const w = Math.floor(width)
  const h = Math.floor(height)
  const n = w * h
  if (!(w > 0 && h > 0)) return { applied: false, skipped: 'empty' }
  if (data.length < n * 4) return { applied: false, skipped: 'short buffer' }
  if (!LITTLE_ENDIAN) return { applied: false, skipped: 'big-endian' }
  if (data.byteOffset % 4 !== 0) return { applied: false, skipped: 'unaligned' }

  // ---- 1. White balance, from near-neutral pixels sampled 1 in 9 ----
  const step = 3
  const ns = Math.ceil(h / step) * Math.ceil(w / step)
  const SR = new Uint8Array(ns)
  const SG = new Uint8Array(ns)
  const SB = new Uint8Array(ns)
  let cnt = 0
  for (let y = 0; y < h; y += step) {
    for (let x = 0, i = y * w * 4; x < w; x += step, i += 4 * step) {
      SR[cnt] = data[i] as number
      SG[cnt] = data[i + 1] as number
      SB[cnt] = data[i + 2] as number
      cnt++
    }
  }
  let eR = 1
  let eB = 1
  let neutralShare = 0
  for (const thr of [0.3, 0.2, 0.13]) {
    let sR = 0
    let sG = 0
    let sB = 0
    let nN = 0
    for (let k = 0; k < cnt; k++) {
      const R0 = SR[k] as number
      const G0 = SG[k] as number
      const B0 = SB[k] as number
      // Neutral against the light as estimated so far.
      const r = R0 / eR
      const g = G0
      const b = B0 / eB
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b
      if (mx < 50 || R0 > 250 || G0 > 250 || B0 > 250) continue // too dark, or clipped
      if (mx - mn > mx * thr) continue // coloured
      // Brighter neutrals count more.
      sR += R0 * mx
      sG += G0 * mx
      sB += B0 * mx
      nN++
    }
    neutralShare = nN / cnt
    if (nN < cnt * 0.005 || sG <= 0 || sR <= 0 || sB <= 0) {
      eR = 1
      eB = 1
      break
    }
    // The cast as temperature (amber+ / blue-) and tint (magenta+ / green-), each limited.
    const lr = Math.log(sR / sG)
    const lb = Math.log(sB / sG)
    const t = Math.max(-o.wbMaxTemp, Math.min(o.wbMaxTemp, (lr - lb) / 2))
    const m = Math.max(-o.wbMaxTint, Math.min(o.wbMaxTint, (lr + lb) / 2))
    eR = Math.exp(t + m)
    eB = Math.exp(m - t)
  }
  // Remove part of the cast; none when too little of the picture is neutral to trust it.
  const span = o.wbNeutralHi - o.wbNeutralLo
  const trust = span > 0 ? Math.max(0, Math.min(1, (neutralShare - o.wbNeutralLo) / span)) : neutralShare >= o.wbNeutralLo ? 1 : 0
  const kWB = o.wbStrength * trust
  const limit = (v: number) => Math.min(o.wbMaxGain, Math.max(1 / o.wbMaxGain, v))
  let gR = limit(Math.pow(eR, -kWB))
  let gG = 1
  let gB = limit(Math.pow(eB, -kWB))
  // Keep the brightness: luma-weighted mean gain of 1.
  const mean = 0.299 * gR + 0.587 * gG + 0.114 * gB
  gR /= mean
  gG /= mean
  gB /= mean

  // ---- 2. Levels from the white-balanced samples ----
  const hist = new Uint32Array(256)
  const hMin = new Uint32Array(256)
  for (let k = 0; k < cnt; k++) {
    const r = Math.min(255, (SR[k] as number) * gR)
    const g = Math.min(255, (SG[k] as number) * gG)
    const b = Math.min(255, (SB[k] as number) * gB)
    ;(hist[(0.299 * r + 0.587 * g + 0.114 * b) | 0] as number)++
    ;(hMin[Math.min(r, g, b) | 0] as number)++
  }
  const pct = (hg: Uint32Array, p: number) => {
    const target = p * cnt
    let a = 0
    for (let v = 0; v < 256; v++) {
      a += hg[v] as number
      if (a >= target) return v
    }
    return 255
  }
  const lo = pct(hMin, o.blackPct)
  const hi = pct(hist, o.whitePct)
  const med = pct(hist, 0.5)
  const black = Math.max(0, Math.min(o.maxBlack, lo - 2))
  const white = Math.min(255, Math.max(o.minWhite, hi + 1))
  const range = Math.max(1, white - black)
  const mid = Math.min(1, Math.max(0.01, (med - black) / range))
  // ---- 3. Midtone lift, only for an under-exposed photo ----
  let gamma = 1
  const under = Math.max(0, Math.min(1, (o.exposedHi - hi) / 40))
  if (mid < o.targetMid && under > 0 && mid < 1) {
    const t = mid + (o.targetMid - mid) * o.midPull * under
    gamma = Math.max(o.minGamma, Math.log(t) / Math.log(mid))
  }

  // Tone curve, shared by the channels after their gain, as three lookup tables.
  const knee = o.knee
  const tone = (v: number) => {
    let x = (v - black) / range
    if (x <= 0) return 0
    // Above the white point the shoulder still rolls off below 1 (tanh), so nothing wraps.
    x = Math.pow(x, gamma)
    if (x > knee && knee < 1) x = knee + (1 - knee) * Math.tanh((x - knee) / (1 - knee))
    return x * 255
  }
  const lutR = new Uint8Array(256)
  const lutG = new Uint8Array(256)
  const lutB = new Uint8Array(256)
  for (let v = 0; v < 256; v++) {
    lutR[v] = Math.round(tone(Math.min(255, v * gR)))
    lutG[v] = Math.round(tone(Math.min(255, v * gG)))
    lutB[v] = Math.round(tone(Math.min(255, v * gB)))
  }

  // ---- 5. Clarity base: toned luma point-sampled at 1/4 size, blurred twice ----
  const cw = (w + 3) >> 2
  const ch = (h + 3) >> 2
  const base16 = new Int32Array(cw * ch)
  const CLW = new Int32Array(256)
  if (o.clarity > 0) {
    const f = new Float32Array(cw * ch)
    for (let cy = 0; cy < ch; cy++) {
      const yy = Math.min(h - 1, cy * 4 + 2)
      for (let cx = 0; cx < cw; cx++) {
        const i = (yy * w + Math.min(w - 1, cx * 4 + 2)) * 4
        f[cy * cw + cx] =
          0.299 * (lutR[data[i] as number] as number) +
          0.587 * (lutG[data[i + 1] as number] as number) +
          0.114 * (lutB[data[i + 2] as number] as number)
      }
    }
    const blurred = boxBlur(boxBlur(f, cw, ch, 6), cw, ch, 6)
    for (let q = 0; q < blurred.length; q++) base16[q] = Math.round((blurred[q] as number) * 16)
    // Weight by luma (x256): midtones only, so whites and blacks keep their ends.
    for (let v = 0; v < 256; v++) CLW[v] = Math.round(o.clarity * 4 * (v / 255) * (1 - v / 255) * 256)
  }

  // ---- 4. Vibrance table ----
  const VK = vibranceTable(o.vibrance)

  // ---- The full-size pass: one load and one store per pixel ----
  const px32 = new Uint32Array(data.buffer, data.byteOffset, n)
  const SH = Math.round(o.sharpen * 256)
  if (SH > 0) {
    const L = new Uint8Array(n)
    toneLuma(px32, n, lutR, lutG, lutB, L)
    const H = new Uint16Array(n)
    for (let y = 0; y < h; y++) {
      const row = y * w
      if (w === 1) {
        H[row] = 4 * (L[row] as number)
        continue
      }
      H[row] = 3 * (L[row] as number) + (L[row + 1] as number)
      for (let p = row + 1, e = row + w - 1; p < e; p++) H[p] = (L[p - 1] as number) + 2 * (L[p] as number) + (L[p + 1] as number)
      H[row + w - 1] = (L[row + w - 2] as number) + 3 * (L[row + w - 1] as number)
    }
    finishSharp(px32, w, h, L, H, base16, CLW, VK, cw, SH, Math.round(o.sharpThresh * 16))
  } else {
    finishOne(px32, w, h, lutR, lutG, lutB, base16, CLW, VK, cw)
  }

  return {
    applied: true,
    light: [round3(eR), 1, round3(eB)],
    neutralShare: round3(neutralShare),
    gains: [round3(gR), round3(gG), round3(gB)],
    levels: { lo, hi, med, black, white, gamma: round3(gamma) },
  }
}

let vibCache: { vib: number; table: Int32Array } | null = null

/**
 * Vibrance factor (x65536/3) by (max << 8 | max - min): muted colours are
 * boosted more than vivid ones, fading out in near-whites (paper-white cotton
 * stays white) and near-blacks. 256 KB, built once per amount.
 */
function vibranceTable(vib: number): Int32Array {
  if (vibCache && vibCache.vib === vib) return vibCache.table
  const VK = new Int32Array(65536)
  if (vib) {
    for (let mx = 1; mx < 256; mx++) {
      const lv = mx / 255
      const fade = Math.min(1, lv * 4) * Math.min(1, (1 - lv) * 6 + 0.15)
      for (let c = 0; c <= mx; c++) {
        const sat = c / mx
        VK[(mx << 8) | c] = Math.round((vib * (1 - sat) * (1 - sat) * fade * 65536) / 3)
      }
    }
  }
  vibCache = { vib, table: VK }
  return VK
}

function toneLuma(px32: Uint32Array, n: number, lutR: Uint8Array, lutG: Uint8Array, lutB: Uint8Array, L: Uint8Array) {
  for (let p = 0; p < n; p++) {
    const v = px32[p] as number
    const r = lutR[v & 255] as number
    const g = lutG[(v >>> 8) & 255] as number
    const b = lutB[(v >>> 16) & 255] as number
    px32[p] = ((v & 0xff000000) | (b << 16) | (g << 8) | r) >>> 0
    L[p] = (77 * r + 150 * g + 29 * b + 128) >> 8
  }
}

/** Tone + vibrance + clarity in one pass (no sharpening). */
function finishOne(
  px32: Uint32Array,
  w: number,
  h: number,
  lutR: Uint8Array,
  lutG: Uint8Array,
  lutB: Uint8Array,
  base16: Int32Array,
  CLW: Int32Array,
  VK: Int32Array,
  cw: number,
) {
  for (let y = 0, p = 0; y < h; y++) {
    const srow = (y >> 2) * cw
    for (let x = 0; x < w; x++, p++) {
      const v = px32[p] as number
      const r = lutR[v & 255] as number
      const g = lutG[(v >>> 8) & 255] as number
      const b = lutB[(v >>> 16) & 255] as number
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b
      const k = VK[(mx << 8) | (mx - mn)] as number
      const l = (77 * r + 150 * g + 29 * b + 128) >> 8
      const d = (((l << 4) - (base16[srow + (x >> 2)] as number)) * (CLW[l] as number) + 2048) >> 12
      const sum = r + g + b
      let R = r + d + (((3 * r - sum) * k) >> 16)
      let G = g + d + (((3 * g - sum) * k) >> 16)
      let B = b + d + (((3 * b - sum) * k) >> 16)
      R = R < 0 ? 0 : R > 255 ? 255 : R
      G = G < 0 ? 0 : G > 255 ? 255 : G
      B = B < 0 ? 0 : B > 255 ? 255 : B
      px32[p] = ((v & 0xff000000) | (B << 16) | (G << 8) | R) >>> 0
    }
  }
}

/** Vibrance + luma sharpening + clarity on already-toned pixels. */
function finishSharp(
  px32: Uint32Array,
  w: number,
  h: number,
  L: Uint8Array,
  H: Uint16Array,
  base16: Int32Array,
  CLW: Int32Array,
  VK: Int32Array,
  cw: number,
  SH: number,
  TH: number,
) {
  for (let y = 0; y < h; y++) {
    const up = y > 0 ? -w : 0
    const dn = y < h - 1 ? w : 0
    const srow = (y >> 2) * cw
    for (let x = 0, p = y * w; x < w; x++, p++) {
      const v = px32[p] as number
      const r = v & 255
      const g = (v >>> 8) & 255
      const b = (v >>> 16) & 255
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b
      const k = VK[(mx << 8) | (mx - mn)] as number
      const l = L[p] as number
      const l16 = l << 4
      let e = l16 - ((H[p + up] as number) + 2 * (H[p] as number) + (H[p + dn] as number))
      e = e > TH ? e - TH : e < -TH ? e + TH : 0
      const d = (e * SH + (l16 - (base16[srow + (x >> 2)] as number)) * (CLW[l] as number) + 2048) >> 12
      const sum = r + g + b
      let R = r + d + (((3 * r - sum) * k) >> 16)
      let G = g + d + (((3 * g - sum) * k) >> 16)
      let B = b + d + (((3 * b - sum) * k) >> 16)
      R = R < 0 ? 0 : R > 255 ? 255 : R
      G = G < 0 ? 0 : G > 255 ? 255 : G
      B = B < 0 ? 0 : B > 255 ? 255 : B
      px32[p] = ((v & 0xff000000) | (B << 16) | (G << 8) | R) >>> 0
    }
  }
}

/** Box blur of radius r, rows then columns, edges clamped. */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const span = 2 * r + 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let acc = 0
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))] as number
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / span
      acc += (src[row + Math.min(w - 1, x + r + 1)] as number) - (src[row + Math.max(0, x - r)] as number)
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x] as number
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / span
      acc += (tmp[Math.min(h - 1, y + r + 1) * w + x] as number) - (tmp[Math.max(0, y - r) * w + x] as number)
    }
  }
  return out
}
