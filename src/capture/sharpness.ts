/**
 * How sharp a photo is, as one number, and whether a shot looks blurry.
 *
 * Brien, 6 Dec: "the photos all come out hazy". The camera keeps refocusing
 * and the hand keeps moving, so of a few frames a fraction of a second apart
 * one is usually crisper than the rest. This scores them so the shutter can
 * keep the best, and flags a shot that is still well below the others.
 *
 * The score is the variance of the Laplacian of the luminance, at SCORE_PX
 * square: an edge-energy measure that falls steeply with blur. Measured on
 * a real live shot (scratchpad, 6 Dec): 1696 as taken, 1190 / 489 / 175 / 34
 * after a Gaussian blur of radius 1 / 2 / 3 / 5 px at 1080. Small enough to
 * cost a few milliseconds a frame on a phone.
 *
 * A plain bedsheet scores low because it has few edges, not because it is
 * blurry, so the score is only ever compared with other shots of the same
 * session (or frames of the same shot), never against a fixed bar, except a
 * floor so low that only a smear reaches it.
 */

/** Edge length the score is taken at. */
export const SCORE_PX = 256
/** Below this a shot is a smear whatever it shows (radius-5 blur scored 34). */
export const BLUR_FLOOR = 25
/** Below this fraction of the session's median a shot is flagged. */
export const BLUR_RATIO = 0.35
/** Shots a session needs before the ratio applies. */
export const BLUR_MIN_HISTORY = 3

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

/** Sharpness of an encoded photo, or NaN if it cannot be decoded here. */
export async function sharpnessOfBlob(blob: Blob): Promise<number> {
  if (typeof createImageBitmap !== 'function') return NaN
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(blob)
    return sharpnessOf(bitmap)
  } catch {
    return NaN
  } finally {
    bitmap?.close()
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

function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b)
  const mid = v.length >> 1
  return v.length % 2 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2
}

/**
 * Does this shot look blurry, given the session's earlier scores?
 * Never true for an unknown score: no hint beats a wrong one.
 */
export function looksBlurry(score: number, history: readonly number[]): boolean {
  if (!Number.isFinite(score)) return false
  if (score < BLUR_FLOOR) return true
  const known = history.filter(Number.isFinite)
  if (known.length < BLUR_MIN_HISTORY) return false
  return score < BLUR_RATIO * median(known)
}
