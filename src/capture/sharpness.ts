/**
 * How sharp a photo is, two ways.
 *
 * 1. `sharpnessOf`: the variance of the Laplacian of the luminance at
 *    SCORE_PX square. An edge-energy measure that falls steeply with blur but
 *    also with how much the scene has in it, so it only ranks frames of the
 *    SAME scene: the shutter's few frames a fraction of a second apart
 *    (capture/shot.ts), where one caught mid-refocus or mid-shake loses.
 *
 * 2. `blurOf` / `looksBlurry`: is this one photo blurry, on its own? For the
 *    "Looks blurry — retake?" hint. Judging a shot against other shots does
 *    not work here: every SKU is a different product, and a sharp plain
 *    bedsheet has a fraction of a printed quilt's edges (review, 6 Dec: a
 *    session median flagged every plain item after a few quilts, and a fixed
 *    floor flagged a sharp plain sheet on its first shot). So the photo is
 *    compared with a blurred copy of itself (Crete-Roffet et al., "The blur
 *    effect", SPIE 2007): blurring a sharp photo removes a lot of its
 *    neighbour-to-neighbour variation, blurring a blurry one removes little.
 *    The ratio does not depend on how much the scene has in it, and sensor
 *    noise on a plain sheet reads as sharp, so a plain sheet is not flagged.
 *    A scene with almost no variation at all (a smooth, denoised sheet) is
 *    not judged: no hint beats a wrong one.
 *
 *    Measured (scratchpad, 6 Dec, at BLUR_PX on the 1080 upload): the real
 *    live sample 0.21; after a Gaussian blur of radius 1 / 2 / 3 / 5 px
 *    0.25 / 0.35 / 0.48 / 0.70; 9 / 15 px of motion blur 0.38 / 0.49. A sharp
 *    plain sheet filling the frame 0.28, a sharp coarse stripe 0.26, a
 *    printed card 0.29 (0.65 at blur radius 3). Smooth denoised folds 0.63
 *    but activity 0.28, under the gate.
 */

/** Edge length `sharpnessOf` scores at. */
export const SCORE_PX = 256
/** Edge length `blurOf` judges at: fine enough to see a 1-2 px smear at 1080. */
export const BLUR_PX = 512
/** The re-blur: a box this many pixels long, each way (the paper's 9). */
export const BLUR_BOX = 9
/** At or above this blur a shot is flagged: a smear, not a soft frame. */
export const BLUR_LIMIT = 0.5
/**
 * The limit for an auto-enhanced photo (capture/enhance.ts). Its levels
 * stretch scales the blurred copy's differences with the photo's own, which
 * leaves the ratio alone, but its clarity adds a little midtone contrast at a
 * coarser scale, which reads as slightly sharper. Measured (scratchpad, 6 Dec,
 * the nine real listing photos at Gaussian blur radius 0/1/2/3/5 px): the
 * measure fell by 0.001-0.011 after enhancing, most near the limit (0.535 to
 * 0.524, 0.502 to 0.496). So the limit falls by the most it moved, and a
 * photo that would have been flagged before enhancing still is.
 */
export const BLUR_LIMIT_ENHANCED = 0.49
/** Mean neighbour difference (grey levels) a scene needs before it is judged at all. */
export const BLUR_MIN_ACTIVITY = 1

/** Rec. 601 luma of RGBA pixels, one number per pixel. */
export function lumaOf(rgba: ArrayLike<number>, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height)
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = 0.299 * (rgba[p] ?? 0) + 0.587 * (rgba[p + 1] ?? 0) + 0.114 * (rgba[p + 2] ?? 0)
  }
  return out
}

/**
 * Variance of the 4-neighbour Laplacian over the interior pixels.
 * NaN for an image too small to have an interior.
 */
export function laplacianVariance(luma: ArrayLike<number>, width: number, height: number): number {
  if (width < 3 || height < 3) return NaN
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    for (let x = 1; x < width - 1; x++) {
      const i = row + x
      const v =
        4 * (luma[i] as number) -
        (luma[i - 1] as number) -
        (luma[i + 1] as number) -
        (luma[i - width] as number) -
        (luma[i + width] as number)
      sum += v
      sumSq += v * v
      n++
    }
  }
  const mean = sum / n
  return sumSq / n - mean * mean
}

/** Sharpness of RGBA pixels: see the module comment. */
export function sharpnessOfPixels(rgba: ArrayLike<number>, width: number, height: number): number {
  return laplacianVariance(lumaOf(rgba, width, height), width, height)
}

let scratch: HTMLCanvasElement | null = null

/**
 * Sharpness of an image source (a grabbed square, a decoded photo), drawn
 * down to SCORE_PX. NaN when this browser cannot read pixels back, so a
 * caller can tell "no score" from "blurry".
 *
 * One small shared canvas (256 KB), reused: it is filled and read in one
 * synchronous step, so calls cannot interleave, and it never adds to the
 * canvas memory iOS caps.
 */
export function sharpnessOf(source: CanvasImageSource): number {
  try {
    scratch ??= document.createElement('canvas')
    scratch.width = SCORE_PX
    scratch.height = SCORE_PX
    const ctx = scratch.getContext('2d', { willReadFrequently: true })
    if (!ctx || typeof ctx.getImageData !== 'function') return NaN
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'medium'
    ctx.drawImage(source, 0, 0, SCORE_PX, SCORE_PX)
    const { data } = ctx.getImageData(0, 0, SCORE_PX, SCORE_PX)
    return sharpnessOfPixels(data, SCORE_PX, SCORE_PX)
  } catch {
    return NaN
  }
}

/** Index of the sharpest score; NaN scores lose to any number. 0 if none scored. */
export function sharpestIndex(scores: readonly number[]): number {
  let best = 0
  let bestScore = -Infinity
  scores.forEach((s, i) => {
    if (Number.isFinite(s) && s > bestScore) {
      best = i
      bestScore = s
    }
  })
  return best
}

/** Box blur of `len` along one axis (edges clamped), into a new array. */
function boxAlong(src: Float32Array, width: number, height: number, len: number, horizontal: boolean): Float32Array {
  const out = new Float32Array(src.length)
  const half = len >> 1
  const lines = horizontal ? height : width
  const n = horizontal ? width : height
  const step = horizontal ? 1 : width
  for (let line = 0; line < lines; line++) {
    const base = horizontal ? line * width : line
    // Running sum over the window, clamped at both ends.
    let sum = 0
    for (let k = -half; k <= half; k++) sum += src[base + Math.min(n - 1, Math.max(0, k)) * step] as number
    for (let i = 0; i < n; i++) {
      out[base + i * step] = sum / len
      const drop = Math.max(0, i - half)
      const add = Math.min(n - 1, i + half + 1)
      sum += (src[base + add * step] as number) - (src[base + drop * step] as number)
    }
  }
  return out
}

/**
 * Blur of a greyscale image, 0 (sharp) to 1 (as blurry as its re-blurred
 * copy), the worse of the two axes, and its activity (mean absolute
 * neighbour difference, the lower of the two axes). See the module comment.
 */
export function blurOfLuma(
  luma: Float32Array,
  width: number,
  height: number,
  box: number = BLUR_BOX,
): { blur: number; activity: number } {
  if (width < 2 || height < 2) return { blur: NaN, activity: 0 }
  let blur = 0
  let activity = Infinity
  for (const horizontal of [true, false]) {
    const b = boxAlong(luma, width, height, box, horizontal)
    const step = horizontal ? 1 : width
    let sumF = 0
    let sumV = 0
    let n = 0
    for (let y = horizontal ? 0 : 1; y < height; y++) {
      for (let x = horizontal ? 1 : 0; x < width; x++) {
        const i = y * width + x
        const dF = Math.abs((luma[i] as number) - (luma[i - step] as number))
        const dB = Math.abs((b[i] as number) - (b[i - step] as number))
        sumF += dF
        sumV += Math.max(0, dF - dB)
        n++
      }
    }
    blur = Math.max(blur, sumF > 0 ? (sumF - sumV) / sumF : 1)
    activity = Math.min(activity, sumF / n)
  }
  return { blur, activity }
}

/** Blur of RGBA pixels: see blurOfLuma. */
export function blurOfPixels(rgba: ArrayLike<number>, width: number, height: number): { blur: number; activity: number } {
  return blurOfLuma(lumaOf(rgba, width, height), width, height)
}

/**
 * Does this photo look blurry, on its own? Never for an unknown measure or a
 * scene with too little in it to tell: no hint beats a wrong one. `enhanced`:
 * the photo was auto-enhanced before encoding (BLUR_LIMIT_ENHANCED).
 */
export function looksBlurry(
  m: { blur: number; activity: number } | null | undefined,
  enhanced = false,
): boolean {
  if (!m || !Number.isFinite(m.blur) || !Number.isFinite(m.activity)) return false
  if (m.activity < BLUR_MIN_ACTIVITY) return false
  return m.blur >= (enhanced ? BLUR_LIMIT_ENHANCED : BLUR_LIMIT)
}

/** Blur of an encoded photo at BLUR_PX, or null if it cannot be decoded and read here. */
export async function blurOfBlob(blob: Blob): Promise<{ blur: number; activity: number } | null> {
  if (typeof createImageBitmap !== 'function') return null
  let bitmap: ImageBitmap | null = null
  const canvas = document.createElement('canvas')
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    canvas.width = BLUR_PX
    canvas.height = BLUR_PX
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx || typeof ctx.getImageData !== 'function') return null
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, BLUR_PX, BLUR_PX)
    const { data } = ctx.getImageData(0, 0, BLUR_PX, BLUR_PX)
    return blurOfPixels(data, BLUR_PX, BLUR_PX)
  } catch {
    return null
  } finally {
    bitmap?.close()
    canvas.width = 0
    canvas.height = 0
  }
}
