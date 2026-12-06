import { squareCropRect } from './camera'
import { lumaOf } from './sharpness'

/**
 * A full photo from the camera made into the upload's square, framed as the
 * preview square was.
 *
 * Three things can make a full photo differ from what the operator framed,
 * and each is checked here rather than assumed (review, 6 Dec):
 *
 *   - Rotation. The preview is portrait on a phone held upright, but a photo
 *     can come back sensor-landscape (an EXIF tag the decoder did not apply,
 *     or none at all), or upside down when the phone points straight at the
 *     floor and cannot tell which way is up. The photo is tried at 0, 90, 180
 *     and 270 degrees against the frame grabbed at the tap and turned to the
 *     best match.
 *   - Field of view. The preview square is the centre square of the VIDEO,
 *     and a 16:9 video is the 4:3 sensor cut down on its short side. The
 *     photo is cut to the video's shape first, so its square shows what the
 *     preview square showed, not 1.33x more floor.
 *   - Timing. The photo is exposed a moment after the tap. In Bulk Add the
 *     next item may be on its way in by then; a photo that no longer matches
 *     the tap's frame is not used (the tap's frame is).
 *
 * The comparison is a normalised cross-correlation of THUMB_PX greyscale
 * thumbnails, which ignores the photo being brighter or punchier than the
 * video. Measured on the real live sample (scratchpad, 6 Dec, 32 px): the
 * same scene 1.00 (0.99 with exposure changed, 0.94 / 0.84 / 0.72 shifted by
 * 3 / 6 / 10% of the frame), turned 90 degrees 0.26, 180 degrees 0.53,
 * mirrored 0.52, zoomed 1.33x 0.47, a different part of the floor 0.11-0.14.
 */

/** Edge length of the comparison thumbnails. */
export const THUMB_PX = 32
/** Below this the photo is not the scene the tap's frame shows. */
export const SAME_SCENE = 0.6
/**
 * A thumbnail with less spread than this (grey levels, standard deviation)
 * has nothing to compare: a plain sheet filling the frame is flat at 32 px,
 * and its correlation would be noise. Such a comparison is not made; the
 * photo's shape decides instead.
 */
export const MIN_SPREAD = 3

export type Rotation = 0 | 90 | 180 | 270

/**
 * Side of the square, in photo pixels, that shows what the preview square
 * showed: the photo (as turned) cut to the video's shape, then its centre
 * square. Pure. The square is centred, so it is the same centred square of
 * the photo whichever way the photo is turned.
 */
export function photoSquareSide(
  photo: { width: number; height: number },
  rotation: Rotation,
  video: { width: number; height: number } | null,
): number {
  const turned = rotation === 90 || rotation === 270
  const w = turned ? photo.height : photo.width
  const h = turned ? photo.width : photo.height
  let side = Math.min(w, h)
  if (video && video.width > 0 && video.height > 0) {
    const a = video.width / video.height
    side = Math.min(side, h * a, w / a)
  }
  return Math.floor(side)
}

/** Normalised cross-correlation of two equal-length samples, -1..1; 0 for a flat one. */
export function correlation(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length)
  if (!n) return 0
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i++) {
    ma += a[i] as number
    mb += b[i] as number
  }
  ma /= n
  mb /= n
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < n; i++) {
    const da = (a[i] as number) - ma
    const db = (b[i] as number) - mb
    ab += da * db
    aa += da * da
    bb += db * db
  }
  const d = Math.sqrt(aa * bb)
  return d > 0 ? ab / d : 0
}

/**
 * The rotations worth trying, likeliest first: the one that keeps the
 * preview's shape before the ones that turn it. All four for a square photo
 * or preview, where shape says nothing.
 */
export function rotationsFor(
  photo: { width: number; height: number },
  video: { width: number; height: number } | null,
): Rotation[] {
  if (!video || video.width === video.height || photo.width === photo.height) return [0, 90, 180, 270]
  const sameShape = photo.width > photo.height === video.width > video.height
  return sameShape ? [0, 180, 90, 270] : [90, 270, 0, 180]
}

/** Standard deviation of a sample. */
export function spread(a: ArrayLike<number>): number {
  const n = a.length
  if (!n) return 0
  let m = 0
  for (let i = 0; i < n; i++) m += a[i] as number
  m /= n
  let v = 0
  for (let i = 0; i < n; i++) v += ((a[i] as number) - m) ** 2
  return Math.sqrt(v / n)
}

/**
 * The best-matching rotation and how well it matched; null when nothing can
 * be compared (no pixels, or a flat picture either side: MIN_SPREAD). Pure.
 */
export function pickRotation(
  spare: ArrayLike<number>,
  candidates: readonly { rotation: Rotation; thumb: ArrayLike<number> | null }[],
): { rotation: Rotation; match: number } | null {
  if (spread(spare) < MIN_SPREAD) return null
  let best: { rotation: Rotation; match: number } | null = null
  for (const c of candidates) {
    if (!c.thumb || spread(c.thumb) < MIN_SPREAD) continue
    const match = correlation(spare, c.thumb)
    if (!best || match > best.match) best = { rotation: c.rotation, match }
  }
  return best
}

/** Draw the centred `side` square of `source`, turned by `rotation`, filling a `out` x `out` context. */
function drawTurned(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  side: number,
  rotation: Rotation,
  out: number,
) {
  const sx = (srcW - side) / 2
  const sy = (srcH - side) / 2
  ctx.save()
  ctx.translate(out / 2, out / 2)
  ctx.rotate((rotation * Math.PI) / 180)
  ctx.drawImage(source, sx, sy, side, side, -out / 2, -out / 2, out, out)
  ctx.restore()
}

let scratch: HTMLCanvasElement | null = null

/**
 * A THUMB_PX greyscale thumbnail of the centred `side` square of `source`,
 * turned by `rotation`; null where pixels cannot be read back. One shared
 * 4 KB canvas, filled and read in one synchronous step.
 */
export function thumbOf(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  side: number,
  rotation: Rotation = 0,
): Float32Array | null {
  try {
    scratch ??= document.createElement('canvas')
    scratch.width = THUMB_PX
    scratch.height = THUMB_PX
    const ctx = scratch.getContext('2d', { willReadFrequently: true })
    if (!ctx || typeof ctx.getImageData !== 'function') return null
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    drawTurned(ctx, source, srcW, srcH, side, rotation, THUMB_PX)
    return lumaOf(ctx.getImageData(0, 0, THUMB_PX, THUMB_PX).data, THUMB_PX, THUMB_PX)
  } catch {
    return null
  }
}

/** Decode a camera photo, with its EXIF orientation applied (said, not left to the default). */
export function decodePhoto(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob, { imageOrientation: 'from-image' })
}

/**
 * Encode the centred `side` square of a decoded photo, turned by `rotation`,
 * as the upload JPEG: one draw from the full photo straight into the upload
 * square (never a full-size canvas), and the canvas released after.
 */
export async function encodeTurned(
  bitmap: ImageBitmap,
  side: number,
  rotation: Rotation,
  quality = 0.82,
): Promise<Blob> {
  const { out } = squareCropRect(side, side)
  const canvas = document.createElement('canvas')
  try {
    canvas.width = out
    canvas.height = out
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not get a 2D canvas context.')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    drawTurned(ctx, bitmap, bitmap.width, bitmap.height, side, rotation, out)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode the photo as JPEG.'))),
        'image/jpeg',
        quality,
      )
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
