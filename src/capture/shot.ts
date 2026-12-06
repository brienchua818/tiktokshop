import { grabSquare, toSquareJpeg } from './camera'
import { sharpestIndex, sharpnessOf } from './sharpness'

/**
 * The shutter: a real photo where the browser can take one, else the
 * sharpest of a few video frames.
 *
 * Why the photos were hazy (Brien, 6 Dec). The shutter copied the live
 * preview's current frame. A phone processes its video for smooth motion,
 * not detail: heavy noise reduction, no multi-frame photo processing, and
 * 1920x1440 at most, so fine weave and print come out smeared and flat. A
 * real photo goes through the phone's still-photo processing at full sensor
 * size (12 MP on an iPhone) and is then scaled down to the upload size, so it
 * keeps the detail. ImageCapture.takePhoto() asks for exactly that: Safari
 * 18.4+ on iPhone and iPad (an AVCapturePhotoOutput JPEG at quality 1) and
 * Chrome on Android (a still-capture request at the sensor's JPEG size).
 *
 * Where there is no takePhoto, or it fails or stalls, the shutter takes three
 * video frames over about 300 ms and keeps the sharpest, which drops the ones
 * caught mid-refocus or mid-shake.
 *
 * Canvases: every square grabbed here is released (width and height 0) as
 * soon as it is not the one kept, and the kept one by develop(); iOS frees
 * canvas memory lazily and caps the total (Bulk Add, 29 Nov and 5 Dec).
 */

/** The photo size asked for: 12 MP is ample for a 1080 px square, and more only costs time. */
export const STILL_MAX_W = 4032
export const STILL_MAX_H = 3024
/** A still that has not arrived by then is given up; the frame is used instead. */
export const STILL_TIMEOUT_MS = 4000
/** Frames in a burst, the one at the tap included, and the gap between them. */
export const BURST_FRAMES = 3
export const BURST_GAP_MS = 150

interface Range {
  min?: number
  max?: number
}
/** The part of PhotoCapabilities used here (W3C Image Capture). */
export interface PhotoCaps {
  imageWidth?: Range
  imageHeight?: Range
  fillLightMode?: string[]
}
interface ImageCaptureLike {
  getPhotoCapabilities(): Promise<PhotoCaps>
  takePhoto(settings?: Record<string, unknown>): Promise<Blob>
}
type ImageCaptureCtor = new (track: MediaStreamTrack) => ImageCaptureLike

/**
 * The settings for takePhoto. Pure.
 *
 * Size: as big as the camera offers, capped at 12 MP. It must be asked for:
 * Safari, asked nothing, picks the smallest photo size the camera has.
 * Flash off where it can be said: a flash on shiny packaging is glare, and
 * a surprise mid-stream.
 */
export function photoSettings(caps: PhotoCaps | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const w = caps?.imageWidth?.max
  const h = caps?.imageHeight?.max
  if (w && h && w > 0 && h > 0) {
    out.imageWidth = Math.min(w, STILL_MAX_W)
    out.imageHeight = Math.min(h, STILL_MAX_H)
  }
  if (caps?.fillLightMode?.includes('off')) out.fillLightMode = 'off'
  return out
}

interface StillState {
  capture: ImageCaptureLike
  caps: PhotoCaps | null
  busy: boolean
  failures: number
}
/** One ImageCapture per camera track; `null` once this track has proved it cannot take photos. */
const stills = new WeakMap<MediaStreamTrack, StillState | null>()

function timeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

/**
 * A full photo from the camera, or null for "use a video frame instead":
 * no ImageCapture here, the track has ended, a photo is already being taken
 * on this track (Safari before mid-2026 rejects a second one), or it failed
 * or took longer than STILL_TIMEOUT_MS. Never throws.
 *
 * Two failures on a track and it stops trying for that track, so a camera
 * that cannot take photos costs one or two slow shots, not every shot.
 */
export async function takeStill(track: MediaStreamTrack | null, timeoutMs = STILL_TIMEOUT_MS): Promise<Blob | null> {
  const IC = (globalThis as { ImageCapture?: ImageCaptureCtor }).ImageCapture
  if (!IC || !track || track.readyState !== 'live') return null
  let state = stills.get(track)
  if (state === null) return null
  if (!state) {
    try {
      state = { capture: new IC(track), caps: null, busy: false, failures: 0 }
    } catch {
      stills.set(track, null)
      return null
    }
    stills.set(track, state)
  }
  if (state.busy) return null
  state.busy = true
  try {
    state.caps ??= await timeout(state.capture.getPhotoCapabilities(), timeoutMs).catch(() => null)
    const blob = await timeout(state.capture.takePhoto(photoSettings(state.caps)), timeoutMs)
    if (!(blob instanceof Blob) || blob.size === 0) throw new Error('empty photo')
    state.failures = 0
    return blob
  } catch {
    state.failures++
    if (state.failures >= 2) stills.set(track, null)
    return null
  } finally {
    state.busy = false
  }
}

function release(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * The sharpest of `first` and up to BURST_FRAMES - 1 later frames. Every
 * other canvas is released. Stops early when the video stops (Done, the app
 * backgrounded) and skips the burst entirely where pixels cannot be read
 * back to score, since unscored frames cannot be ranked.
 */
export async function sharpestFrame(
  video: HTMLVideoElement,
  first: HTMLCanvasElement,
  opts: { frames?: number; gapMs?: number; live?: () => boolean } = {},
): Promise<{ canvas: HTMLCanvasElement; score: number }> {
  const frames = opts.frames ?? BURST_FRAMES
  const gapMs = opts.gapMs ?? BURST_GAP_MS
  const live = opts.live ?? (() => true)
  let best = first
  let bestScore = sharpnessOf(first)
  if (!Number.isFinite(bestScore)) return { canvas: best, score: bestScore }
  for (let i = 1; i < frames; i++) {
    await wait(gapMs)
    if (!live() || !video.videoWidth || !video.videoHeight) break
    let next: HTMLCanvasElement
    try {
      next = grabSquare(video)
    } catch {
      break
    }
    const score = sharpnessOf(next)
    if (sharpestIndex([bestScore, score]) === 1) {
      release(best)
      best = next
      bestScore = score
    } else {
      release(next)
    }
  }
  return { canvas: best, score: bestScore }
}

/** What the shutter got: a full photo (with the tap's frame kept as a spare), or a frame. */
export type Acquired =
  | { kind: 'still'; still: Blob; spare: HTMLCanvasElement; orientation?: 'portrait' | 'landscape' }
  | { kind: 'frame'; canvas: HTMLCanvasElement }

/**
 * Take the shot. `first` is the square grabbed at the tap: it is kept as the
 * spare while the photo is taken, so a photo that never comes still leaves
 * the frame that was in view at the tap.
 */
export async function acquire(
  video: HTMLVideoElement,
  track: MediaStreamTrack | null,
  first: HTMLCanvasElement,
  opts: { live?: () => boolean } = {},
): Promise<Acquired> {
  // The preview's shape at the tap: the photo must come back the same way up.
  const w = video.videoWidth
  const h = video.videoHeight
  const orientation = w && h && w !== h ? (h > w ? 'portrait' : 'landscape') : undefined
  const still = await takeStill(track)
  if (still) return { kind: 'still', still, spare: first, orientation }
  const { canvas } = await sharpestFrame(video, first, opts)
  return { kind: 'frame', canvas }
}

/** Drop a shot nobody wants any more (Cancel while it was being taken), freeing its canvases. */
export function discard(shot: Acquired): void {
  release(shot.kind === 'still' ? shot.spare : shot.canvas)
}

/**
 * Encode what acquire() got as the upload's square JPEG, and release its
 * canvases. A photo that will not decode falls back to the spare frame.
 */
export async function develop(shot: Acquired): Promise<Blob> {
  if (shot.kind === 'still') {
    try {
      // The full photo is decoded once, cropped to its centre square and
      // scaled down to the upload size in one draw (toSquareJpeg); the
      // decoded bitmap is closed straight after. A photo that came back
      // sideways to the preview (orientation not applied) is refused, and
      // the frame from the tap is used instead.
      return await toSquareJpeg(shot.still, shot.orientation ? { orientation: shot.orientation } : {})
    } catch {
      return await develop({ kind: 'frame', canvas: shot.spare })
    } finally {
      release(shot.spare)
    }
  }
  try {
    return await toSquareJpeg(shot.canvas)
  } finally {
    release(shot.canvas)
  }
}
