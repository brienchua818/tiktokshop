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
 * floors under mixed indoor light), made-worse copies of them, and, after
 * the review, fabrics of one colour filling the frame (pastel, cream, navy,
 * maroon, grey, mustard, red print), a backlit and a noisy dim photo. ~20-90
 * ms at 1080 x 1080 in desktop Chromium. Caveat: the real photos were
 * already the phone's processed, once-compressed 1080 JPEGs; fresh stills
 * were not tried.
 *
 * Its rule: when it cannot tell, it leaves the photo as shot. A listing
 * photo that misstates the product's colour is a returns risk; one a little
 * less bright than it could be is not.
 *
 * Steps, in order:
 *   1. White balance only from pixels near-grey AS SHOT (stone floor, white
 *      cotton), refined twice against the light as estimated. A stronger
 *      cast looks exactly like a cream or pastel fabric, so it is left (the
 *      phone's own white balance has removed most of it). The cast is split
 *      into temperature (limited ~±8%) and tint (~±4%), half of it removed,
 *      and only when enough of the picture is neutral (none below 3%, full
 *      from 15%); less when "neutral" is most of a flat frame (a pale fabric).
 *   2. Levels: black point from each pixel's darkest channel, only from real
 *      shadows (none for a photo without them); white point from luma and
 *      the brightest channel together (a mustard or red is not pushed past
 *      white in one channel), never stretched from below 190, with a
 *      highlight shoulder that keeps white quilting from clipping. Blown
 *      pixels (a window) are left out of the measure. A frame with a narrow
 *      range of light (one fabric filling it) is not stretched at all.
 *   3. Midtone lift only when the photo is under-exposed (its brightest
 *      unblown parts are dim too), and not for one fabric filling the frame.
 *   4. Vibrance: weak colours boosted more than strong ones, fading out in
 *      near-whites and near-blacks; less when no neutral vouches for the
 *      colours.
 *   5. Clarity: gentle midtone local contrast against a ~16 px soft blur,
 *      its difference capped so strong edges get no halo, and less when the
 *      photo was lifted (it would lift the noise too).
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
  /** Largest amber/blue cast believed, log units (~±8%). */
  wbMaxTemp: number
  /** Largest green/magenta cast believed, log units (~±4%). */
  wbMaxTint: number
  /**
   * How grey a pixel must be, as shot, to count as neutral: (max - min) / max
   * at most this. Strict, so a pastel or cream FABRIC is not taken for a grey
   * lit by coloured light (review, 6 Dec: pink went lilac, beige went white).
   */
  wbNeutralThresh: number
  /** Neutral share of the picture below which white balance is left alone ... */
  wbNeutralLo: number
  /** ... and from which it runs at full strength. */
  wbNeutralHi: number
  /**
   * When neutrals cover more than this share of a flat picture (one fabric
   * filling the frame, see flatRange), they may be a pale fabric rather than
   * greys, and are trusted less, down to none when they cover all of it.
   */
  wbDominant: number
  blackPct: number
  whitePct: number
  /** Most the black point is lifted; it fades back to 0 as the darkest parts get lighter (0-255). */
  maxBlack: number
  /** Never stretch the whites from below this (0-255). */
  minWhite: number
  /**
   * Luma range (99.5th - 0.5th percentile) under which a photo is taken to be
   * one fabric filling the frame and is not stretched or lifted at all, ...
   */
  flatRange: number
  /** ... and from which the full stretch and lift apply. */
  fullRange: number
  /** Median luma aimed at when the photo is dark (0-1). */
  targetMid: number
  /** How far towards targetMid. */
  midPull: number
  /** Strongest midtone lift. */
  minGamma: number
  /** 99.5th percentile luma (blown pixels left out) at or above this: exposed fine, no midtone lift. */
  exposedHi: number
  /** Where the highlight shoulder starts (0-1). */
  knee: number
  vibrance: number
  clarity: number
  /** Largest local difference (grey levels) clarity works on, so strong edges get no halo. */
  clarityClamp: number
  /** Luma sharpening amount; 0 is off. */
  sharpen: number
  /** Differences under this many grey levels are not sharpened (noise). */
  sharpThresh: number
}

export const ENHANCE_DEFAULTS: Readonly<EnhanceOptions> = Object.freeze({
  wbStrength: 0.5,
  wbMaxGain: 1.15,
  wbMaxTemp: 0.08,
  wbMaxTint: 0.04,
  wbNeutralThresh: 0.12,
  wbNeutralLo: 0.03,
  wbNeutralHi: 0.15,
  wbDominant: 0.6,
  blackPct: 0.004,
  whitePct: 0.995,
  maxBlack: 18,
  minWhite: 190,
  flatRange: 50,
  fullRange: 100,
  targetMid: 0.5,
  midPull: 0.5,
  minGamma: 0.8,
  exposedHi: 225,
  knee: 0.93,
  vibrance: 0.22,
  clarity: 0.14,
  clarityClamp: 24,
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
  /** How far the white balance was trusted (0-1). */
  wbTrust?: number
  /** White-balance gains applied, R G B. */
  gains?: [number, number, number]
  levels?: {
    lo: number
    hi: number
    med: number
    black: number
    white: number
    gamma: number
    /** 0 (one flat fabric: levels left alone) to 1 (full stretch). */
    stretch: number
  }
  /** Clarity and vibrance as used, after the photo's own limits. */
  clarity?: number
  vibrance?: number
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

const round3 = (v: number) => Math.round(v * 1000) / 1000
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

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
  const plan = planEnhance(data, width, height, options)
  plan.run?.(0, Math.floor(height))
  return plan.report
}

/** What planEnhance measured, and the full-size pass to run over rows [y0, y1). */
export interface EnhancePlan {
  report: EnhanceReport
  /** Absent when nothing is to be done (report.applied false). Rows may be run in any bands, each once. */
  run?: (y0: number, y1: number) => void
}

/**
 * The measuring half of enhance(): everything but the full-size pass, which
 * is handed back to run in row bands, so a caller on the main thread can let
 * a tap in between bands (review, 6 Dec: Bulk Add's shutter waited for it).
 * The pixels must not change between this and the last band. With
 * sharpening on, the tone curve is applied here already.
 */
export function planEnhance(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: Partial<EnhanceOptions> = {},
): EnhancePlan {
  const o: EnhanceOptions = { ...ENHANCE_DEFAULTS, ...options }
  const w = Math.floor(width)
  const h = Math.floor(height)
  const n = w * h
  if (!(w > 0 && h > 0)) return { report: { applied: false, skipped: 'empty' } }
  if (data.length < n * 4) return { report: { applied: false, skipped: 'short buffer' } }
  if (!LITTLE_ENDIAN) return { report: { applied: false, skipped: 'big-endian' } }
  if (data.byteOffset % 4 !== 0) return { report: { applied: false, skipped: 'unaligned' } }

  // ---- 1. White balance, from near-grey pixels sampled 1 in 9 ----
  const step = 3
  const ns = Math.ceil(h / step) * Math.ceil(w / step)
  const SR = new Uint8Array(ns)
  const SG = new Uint8Array(ns)
  const SB = new Uint8Array(ns)
  const rawHist = new Uint32Array(256)
  let cnt = 0
  for (let y = 0; y < h; y += step) {
    for (let x = 0, i = y * w * 4; x < w; x += step, i += 4 * step) {
      const r = data[i] as number
      const g = data[i + 1] as number
      const b = data[i + 2] as number
      SR[cnt] = r
      SG[cnt] = g
      SB[cnt] = b
      ;(rawHist[(77 * r + 150 * g + 29 * b) >> 8] as number)++
      cnt++
    }
  }
  const pct = (hg: Uint32Array, p: number, total: number) => {
    const target = p * total
    let a = 0
    for (let v = 0; v < 256; v++) {
      a += hg[v] as number
      if (a >= target) return v
    }
    return 255
  }
  // One fabric filling the frame (navy, maroon, a grey or pastel sheet) has a
  // narrow range of light however well it is exposed; a scene has light and
  // dark in it. 0 (flat) to 1 (a full scene).
  const sceneOf = (range: number) =>
    o.fullRange > o.flatRange ? clamp01((range - o.flatRange) / (o.fullRange - o.flatRange)) : range >= o.flatRange ? 1 : 0
  const rawScene = sceneOf(pct(rawHist, o.whitePct, cnt) - pct(rawHist, 1 - o.whitePct, cnt))
  // Only pixels grey AS SHOT count. A stronger cast and a cream or pastel
  // fabric look the same to a camera, and calling the product's own colour a
  // cast misstates it (a returns risk), so a frame with nothing near-grey in
  // it keeps its colour; the phone's own white balance has already removed
  // most of any cast. Then refined twice against the light as estimated.
  let eR = 1
  let eB = 1
  let neutralShare = 0
  for (const thr of [o.wbNeutralThresh, o.wbNeutralThresh * 0.85, o.wbNeutralThresh * 0.7]) {
    let sR = 0
    let sG = 0
    let sB = 0
    let nN = 0
    for (let k = 0; k < cnt; k++) {
      const R0 = SR[k] as number
      const G0 = SG[k] as number
      const B0 = SB[k] as number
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
  let trust = span > 0 ? clamp01((neutralShare - o.wbNeutralLo) / span) : neutralShare >= o.wbNeutralLo ? 1 : 0
  // Most of a flat frame "neutral": likely one pale fabric filling it (a
  // pale pink went white), so believe it less.
  if (neutralShare > o.wbDominant) {
    const dominance = clamp01((neutralShare - o.wbDominant) / (1 - o.wbDominant + 1e-9))
    trust *= 1 - dominance * (1 - rawScene)
  }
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
  // Blown pixels (a window, a lamp) are left out of the measure when there is
  // enough else, so a bright window does not hide that the product is dim.
  const hist = new Uint32Array(256)
  const hMin = new Uint32Array(256)
  const hMax = new Uint32Array(256)
  let unblown = 0
  for (let k = 0; k < cnt; k++) if ((SR[k] as number) < 250 && (SG[k] as number) < 250 && (SB[k] as number) < 250) unblown++
  const dropBlown = unblown >= cnt * 0.2
  let counted = 0
  for (let k = 0; k < cnt; k++) {
    const R0 = SR[k] as number
    const G0 = SG[k] as number
    const B0 = SB[k] as number
    if (dropBlown && (R0 >= 250 || G0 >= 250 || B0 >= 250)) continue
    const r = Math.min(255, R0 * gR)
    const g = Math.min(255, G0 * gG)
    const b = Math.min(255, B0 * gB)
    ;(hist[(0.299 * r + 0.587 * g + 0.114 * b) | 0] as number)++
    ;(hMin[Math.min(r, g, b) | 0] as number)++
    ;(hMax[Math.max(r, g, b) | 0] as number)++
    counted++
  }
  const lo = pct(hMin, o.blackPct, counted)
  const hi = pct(hist, o.whitePct, counted)
  const hiMax = pct(hMax, o.whitePct, counted)
  const med = pct(hist, 0.5, counted)
  const lumaLo = pct(hist, 1 - o.whitePct, counted)
  // Stretching one fabric filling the frame would misstate its colour (navy
  // went royal blue, a grey sheet went white): full levels only for a scene
  // with both light and dark in it.
  const stretch = sceneOf(hi - lumaLo)
  // Black point: lift only real shadows; a photo with none is not hazy, and a
  // charcoal product on a white sheet stays charcoal.
  const black0 = lo <= o.maxBlack + 2 ? Math.max(0, lo - 2) : Math.max(0, 2 * o.maxBlack + 2 - lo)
  // White point from luma AND the brightest channel, so a saturated mustard or
  // red is not pushed past white in its strongest channel.
  const white0 = Math.min(255, Math.max(o.minWhite, hi + 1, hiMax))
  const black = Math.round(black0 * stretch)
  const white = Math.round(255 - (255 - white0) * stretch)
  const range = Math.max(1, white - black)
  const mid = Math.min(1, Math.max(0.01, (med - black) / range))
  // ---- 3. Midtone lift, only for an under-exposed photo ----
  let gamma = 1
  const under = clamp01((o.exposedHi - hi) / 40) * stretch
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

  // ---- 5. Clarity, less where the photo was lifted (it would lift noise too) ----
  const gainUp = 255 / range
  const clarity = o.clarity * Math.max(0.35, Math.min(1, 1 - 2 * Math.max(0, gainUp - 1.15) - 2 * (1 - gamma)))
  // Base: toned luma point-sampled at 1/4 size, one box blur (~16 px).
  const cw = (w + 3) >> 2
  const ch = (h + 3) >> 2
  const base16 = new Int32Array(cw * ch)
  const CLW = new Int32Array(256)
  if (clarity > 0) {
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
    const blurred = boxBlur(f, cw, ch, 4)
    for (let q = 0; q < blurred.length; q++) base16[q] = Math.round((blurred[q] as number) * 16)
    // Weight by luma (x256): midtones only, so whites and blacks keep their ends.
    for (let v = 0; v < 256; v++) CLW[v] = Math.round(clarity * 4 * (v / 255) * (1 - v / 255) * 256)
  }
  const CL = Math.max(0, Math.round(o.clarityClamp * 16))

  // ---- 4. Vibrance, less when no neutral was found to vouch for the colours ----
  const vibScale = 0.4 + 0.6 * clamp01(neutralShare / Math.max(1e-9, o.wbNeutralLo))
  const vibrance = o.vibrance * vibScale
  // The table is built once for the set amount (256 KB) and scaled per photo.
  const VK = vibranceTable(o.vibrance)
  const VS = Math.round(vibScale * 256)

  // ---- The full-size pass: one load and one store per pixel ----
  const px32 = new Uint32Array(data.buffer, data.byteOffset, n)
  const SH = Math.round(o.sharpen * 256)
  let run: (y0: number, y1: number) => void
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
    const TH = Math.round(o.sharpThresh * 16)
    run = (y0, y1) => finishSharp(px32, w, h, L, H, base16, CLW, CL, VK, VS, cw, SH, TH, Math.max(0, y0), Math.min(h, y1))
  } else {
    run = (y0, y1) => finishOne(px32, w, lutR, lutG, lutB, base16, CLW, CL, VK, VS, cw, Math.max(0, y0), Math.min(h, y1))
  }

  return {
    report: {
      applied: true,
      light: [round3(eR), 1, round3(eB)],
      neutralShare: round3(neutralShare),
      wbTrust: round3(trust),
      gains: [round3(gR), round3(gG), round3(gB)],
      levels: { lo, hi, med, black, white, gamma: round3(gamma), stretch: round3(stretch) },
      clarity: round3(clarity),
      vibrance: round3(vibrance),
    },
    run,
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
  lutR: Uint8Array,
  lutG: Uint8Array,
  lutB: Uint8Array,
  base16: Int32Array,
  CLW: Int32Array,
  CL: number,
  VK: Int32Array,
  VS: number,
  cw: number,
  y0: number,
  y1: number,
) {
  for (let y = y0, p = y0 * w; y < y1; y++) {
    const srow = (y >> 2) * cw
    for (let x = 0; x < w; x++, p++) {
      const v = px32[p] as number
      const r = lutR[v & 255] as number
      const g = lutG[(v >>> 8) & 255] as number
      const b = lutB[(v >>> 16) & 255] as number
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b
      const k = ((VK[(mx << 8) | (mx - mn)] as number) * VS) >> 8
      const l = (77 * r + 150 * g + 29 * b + 128) >> 8
      let c = (l << 4) - (base16[srow + (x >> 2)] as number)
      c = c > CL ? CL : c < -CL ? -CL : c
      const d = (c * (CLW[l] as number) + 2048) >> 12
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
  CL: number,
  VK: Int32Array,
  VS: number,
  cw: number,
  SH: number,
  TH: number,
  y0: number,
  y1: number,
) {
  for (let y = y0; y < y1; y++) {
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
      const k = ((VK[(mx << 8) | (mx - mn)] as number) * VS) >> 8
      const l = L[p] as number
      const l16 = l << 4
      let e = l16 - ((H[p + up] as number) + 2 * (H[p] as number) + (H[p + dn] as number))
      e = e > TH ? e - TH : e < -TH ? e + TH : 0
      let c = l16 - (base16[srow + (x >> 2)] as number)
      c = c > CL ? CL : c < -CL ? -CL : c
      const d = (e * SH + c * (CLW[l] as number) + 2048) >> 12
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
