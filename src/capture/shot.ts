import { cameraConstraints, grabSquare, toSquareJpeg } from './camera'
import { sharpestIndex, sharpnessOf } from './sharpness'
import {
  SAME_SCENE,
  decodePhoto,
  encodeTurned,
  photoSquareSide,
  pickRotation,
  rotationsFor,
  thumbOf,
  type Rotation,
} from './still'
import { recordPush } from '../offline/pushlog'
import { jamsSession, markPhotoStuck, photoInFlight as inFlight } from './photoSession'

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
 * caught mid-refocus or mid-shake (single camera only: Bulk Add keeps the
 * frame at the tap, since the next item is on its way in).
 *
 * A photo that arrives is checked against the frame grabbed at the tap
 * before it is used (capture/still.ts): turned the right way up, cut to what
 * the preview square showed, and refused if it shows another scene. Each
 * shot's route (photo, turned photo, frame) is counted on
 * `globalThis.__tikshopCamera`, and a photo the camera could not deliver
 * usably goes to the backend Log with the push log's failures, so the first
 * real-device run shows whether real photos are being used.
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
/**
 * How long the shutter waits for the camera's photo sizes, which are asked
 * for as soon as the preview is up (renewStill), so this is normally 0.
 * Unknown sizes mean no photo this shot: asked no size, Safari picks its
 * smallest, which is worse than the frame.
 */
export const CAPS_WAIT_MS = 1000
/** Unusable photos (sideways with no way to tell, too small, undecodable, slow) before a camera is given up on. */
export const STILL_MAX_FAILURES = 2
/** Photos in a row that showed another scene than the tap before a camera is given up on: a systematic mismatch, not a swapped item. */
export const STILL_MAX_SCENE_MISSES = 3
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
    // One factor for both, so the size asked for keeps the camera's own
    // shape: capping each side on its own asks a 16:9 sensor for a size it
    // does not have, and the browser then picks some other one.
    const long = Math.max(w, h)
    const short = Math.min(w, h)
    const k = Math.min(1, STILL_MAX_W / long, STILL_MAX_H / short)
    out.imageWidth = Math.round(w * k)
    out.imageHeight = Math.round(h * k)
  }
  if (caps?.fillLightMode?.includes('off')) out.fillLightMode = 'off'
  return out
}

interface StillState {
  capture: ImageCaptureLike
  /** The camera's photo sizes: asked once per ImageCapture, when the preview comes up. */
  caps: Promise<PhotoCaps | null>
  failures: number
  sceneMisses: number
}
/**
 * One ImageCapture per camera track, rebuilt each time the camera is brought
 * up again (renewStill); `null` once this track has proved it cannot take
 * usable photos (until it is brought up again).
 */
const stills = new WeakMap<MediaStreamTrack, StillState | null>()
/*
 * inFlight (capture/photoSession.ts): a takePhoto is in progress on the
 * camera, settling when the camera's own call does, not when the shutter
 * stops waiting for it. Safari before mid-2026 rejects a second takePhoto
 * while one is pending, and that would count against a camera that was only
 * slow. Kept per TRACK, not per ImageCapture, so it holds across renewStill,
 * and shared with the warm camera, which does not keep a stream whose photo
 * has not settled.
 */

/** What timeout() rejects with, told apart from the promise's own rejection. */
const TIMED_OUT = new Error('timeout')

function timeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(TIMED_OUT), ms)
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

/** The routes shots took this page load, and why photos were not used. */
export interface ShotPaths {
  still: number
  turned: number
  frame: number
  problems: Record<string, number>
}
function paths(): ShotPaths {
  const g = globalThis as { __tikshopCamera?: ShotPaths }
  g.__tikshopCamera ??= { still: 0, turned: 0, frame: 0, problems: {} }
  return g.__tikshopCamera
}
/** This page load's shot routes (read by the UI audit, and by hand on a device). */
export function shotPaths(): ShotPaths {
  return paths()
}
const reported = new Set<string>()

/**
 * A photo the camera took but that could not be used, or a camera given up
 * on. Counted, and sent to the backend Log once per reason per page load
 * (through the push log's failure report: the Log tab is where Brien looks).
 */
function noteProblem(reason: string, message = `full photo not used: ${reason}`): void {
  const p = paths()
  p.problems[reason] = (p.problems[reason] ?? 0) + 1
  if (reported.has(reason)) return
  reported.add(reason)
  recordPush({
    t: Date.now(),
    action: 'camera',
    identifier: 'photo',
    ms: 0,
    outcome: 'error',
    probe: 'unknown',
    online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    visibility: typeof document === 'undefined' ? 'visible' : document.visibilityState,
    error: message,
  })
}

/** Count an unusable photo against its camera; enough of them and it is not asked again. */
function stillFailed(track: MediaStreamTrack | null, reason: string): void {
  noteProblem(reason)
  if (!track) return
  const state = stills.get(track)
  if (!state) return
  state.failures++
  if (state.failures >= STILL_MAX_FAILURES) {
    stills.set(track, null)
    noteProblem('camera given up')
  }
}

function stillWorked(track: MediaStreamTrack | null): void {
  const state = track ? stills.get(track) : null
  if (state) {
    state.failures = 0
    state.sceneMisses = 0
  }
}

function sceneMissed(track: MediaStreamTrack | null): void {
  noteProblem('another scene than the tap')
  const state = track ? stills.get(track) : null
  if (!state || !track) return
  state.sceneMisses++
  if (state.sceneMisses >= STILL_MAX_SCENE_MISSES) {
    stills.set(track, null)
    noteProblem('camera given up')
  }
}

function newState(IC: ImageCaptureCtor, track: MediaStreamTrack): StillState | null {
  let capture: ImageCaptureLike
  try {
    capture = new IC(track)
  } catch {
    return null
  }
  let caps: Promise<PhotoCaps | null>
  try {
    caps = timeout(Promise.resolve(capture.getPhotoCapabilities()), STILL_TIMEOUT_MS).catch(() => null)
  } catch {
    caps = Promise.resolve(null)
  }
  return { capture, caps, failures: 0, sceneMisses: 0 }
}

function imageCaptureCtor(): ImageCaptureCtor | undefined {
  return (globalThis as { ImageCapture?: ImageCaptureCtor }).ImageCapture
}

function stateFor(track: MediaStreamTrack | null): StillState | null {
  const IC = imageCaptureCtor()
  if (!IC || !track || track.readyState !== 'live') return null
  let state = stills.get(track)
  if (state === null) return null
  if (!state) {
    state = newState(IC, track)
    stills.set(track, state)
  }
  return state
}

/**
 * Get the camera ready to take photos as soon as the preview is up: the
 * photo sizes are asked for now, not at the shutter, so the first shot does
 * not wait for them. Never throws.
 */
export function prepareStill(track: MediaStreamTrack | null): void {
  stateFor(track)
}

/**
 * The camera has been brought up (again) on a preview: start it afresh, as a
 * newly opened camera would be. Since the warm camera (capture/warmCamera.ts,
 * 7 Dec) one track lives through many shots, each time parked with its
 * <video> paused and detached, then taken back, re-attached and its focus
 * re-applied. An ImageCapture made on the track's first preview is not
 * trusted across that: a new one is made, the photo sizes are asked again,
 * and the track's failure counts start from zero (before the warm camera
 * every shot had a new track, so a new ImageCapture and clean counts).
 *
 * A photo still in flight from the previous shot is let finish on the old
 * ImageCapture first: the new one is made when it settles, and until then
 * the shutter takes no photo on this track (takeStill), as before.
 * Never throws.
 */
export function renewStill(track: MediaStreamTrack | null): void {
  if (!track) return
  const pending = inFlight.get(track)
  if (pending) {
    void pending.then(() => {
      if (!inFlight.has(track)) renewStill(track)
    })
    return
  }
  stills.delete(track)
  stateFor(track)
}

/** How long after a photo settles the preview's shape and the page's zoom are looked at. */
export const AFTER_PHOTO_CHECK_MS = 600

/** A track's current frame size, from its settings; null when it does not say. */
function shapeOf(track: MediaStreamTrack): { width: number; height: number } | null {
  try {
    const s = track.getSettings?.()
    return s && s.width && s.height ? { width: s.width, height: s.height } : null
  } catch {
    return null
  }
}

/**
 * Did the preview change shape across a photo? Pure. Long side over short
 * side, so turning the iPad meanwhile (which swaps width and height) is not
 * a change; 2% either way is rounding.
 */
export function reshaped(
  before: { width: number; height: number } | null,
  after: { width: number; height: number } | null,
): boolean {
  if (!before || !after) return false
  const r = (s: { width: number; height: number }) => Math.max(s.width, s.height) / Math.min(s.width, s.height)
  return Math.abs(r(after) / r(before) - 1) > 0.02
}

/**
 * Looked at once a photo has settled (iPad, 7 Dec: "after it takes the photo
 * the screen seems to zoom in"). WebKit takes a full photo by switching the
 * camera to its photo format, muted, and back (RealtimeVideoCaptureSource::
 * dispatchNextOperation). Read from WebKit's source, the preview comes back in
 * its own format and zoom, so nothing should change; this checks that on the
 * device instead of trusting it. A preview that came back another shape is
 * framed tighter by the square (object-fit: cover), which looks zoomed, and
 * on a warm camera it would stay so: it is asked for the shape it was opened
 * with, once, and the change goes to the Log. A page left zoomed after a shot
 * goes to the Log too, so a real iPad says which of the two it was.
 */
function afterPhoto(track: MediaStreamTrack, before: { width: number; height: number } | null): void {
  setTimeout(() => {
    if (track.readyState !== 'live') return
    // While the next photo is being taken (Bulk add, quick shots) WebKit
    // reports the photo format's size and the track is muted: that is not
    // the preview's shape, and must neither be logged as a reshape nor
    // "corrected" (which would switch the camera's format again mid-shoot).
    const busy = inFlight.has(track) || track.muted === true
    const after = busy ? null : shapeOf(track)
    if (reshaped(before, after)) {
      const reason = `preview reshaped by a photo (${before!.width}x${before!.height} to ${after!.width}x${after!.height})`
      noteProblem(reason, reason)
      const asked = cameraConstraints().video
      if (asked && typeof asked === 'object') {
        // The shape and size it was opened with, not the facing mode: the
        // same camera, in the same format, as when the preview first came up.
        const { aspectRatio, width, height } = asked
        void Promise.resolve()
          .then(() => track.applyConstraints({ aspectRatio, width, height }))
          .catch(() => {
            /* the preview keeps its shape; the Log has it */
          })
      }
    }
    const scale = typeof window !== 'undefined' ? window.visualViewport?.scale : undefined
    if (scale && scale > 1.02) {
      const reason = `page zoomed in after a shot (x${scale.toFixed(2)})`
      noteProblem('page zoomed in after a shot', reason)
    }
  }, AFTER_PHOTO_CHECK_MS)
}

/**
 * A full photo from the camera, or null for "use a video frame instead":
 * no ImageCapture here, the track has ended, a photo is already being taken
 * on this track (Safari before mid-2026 rejects a second one), the photo
 * sizes are not known yet, or it failed or took longer than `timeoutMs`.
 * Never throws.
 *
 * A takePhoto that is refused is asked once more on a NEW ImageCapture for
 * the same track, within the same `timeoutMs`: an ImageCapture can go stale
 * on a camera kept warm across shots (7 Dec, "takePhoto failed" twice from a
 * reused track, never before), and a fresh one costs nothing.
 *
 * Failures count against the track when the camera's own call settles: a
 * rejection (of the retry too), or a photo that came only after the shutter
 * gave up on it. STILL_MAX_FAILURES and the track is not asked again until
 * it is brought up again (renewStill), so a camera that cannot take photos
 * costs one or two slow shots, not every shot.
 */
export async function takeStill(track: MediaStreamTrack | null, timeoutMs = STILL_TIMEOUT_MS): Promise<Blob | null> {
  const state = stateFor(track)
  if (!state || !track || inFlight.has(track)) return null
  // Held from here: a second tap while the sizes are awaited gets null too.
  let settle!: () => void
  const held = new Promise<void>((r) => (settle = r))
  inFlight.set(track, held)
  const free = () => {
    if (inFlight.get(track) === held) inFlight.delete(track)
    settle()
  }
  let caps: PhotoCaps | null | undefined
  try {
    caps = await Promise.race([state.caps, wait(CAPS_WAIT_MS).then(() => undefined)])
  } catch {
    caps = null
  }
  if (caps === undefined) {
    free()
    return null
  }
  const settings = photoSettings(caps)
  const shapeBefore = shapeOf(track)
  const ask = (capture: ImageCaptureLike): Promise<Blob> => {
    try {
      return Promise.resolve(capture.takePhoto(settings))
    } catch (e: unknown) {
      return Promise.reject(e)
    }
  }
  let gaveUp = false
  let firstError: unknown = null
  const native = ask(state.capture).catch((e: unknown) => {
    // Refused: once more on a new ImageCapture, if the shutter still waits.
    const IC = imageCaptureCtor()
    if (gaveUp || !IC || track.readyState !== 'live' || stills.get(track) !== state) throw e
    let capture: ImageCaptureLike
    try {
      capture = new IC(track)
    } catch {
      throw e
    }
    firstError = e
    // Later shots use it too; the sizes are the ones already known.
    state.capture = capture
    return ask(capture)
  })
  native.then(
    () => {
      free()
      afterPhoto(track, shapeBefore)
      if (gaveUp) stillFailed(track, 'slow')
      else if (firstError) noteProblem(`takePhoto failed once, retry worked (${errorName(firstError)})`)
    },
    (e: unknown) => {
      // WebKit's "Internal error": its capture session holds a photo that
      // never completed. Only a new session clears that, so this stream is
      // stopped rather than kept warm (capture/warmCamera.ts).
      if (jamsSession(e)) markPhotoStuck(track)
      free()
      stillFailed(track, `takePhoto failed (${errorName(e)})`)
    },
  )
  try {
    const blob = await timeout(native, timeoutMs)
    if (!(blob instanceof Blob) || blob.size === 0) {
      stillFailed(track, 'empty photo')
      return null
    }
    return blob
  } catch (e: unknown) {
    gaveUp = true
    // Abandoned at the timeout: the camera may never finish it, and a
    // session holding it refuses every later photo. Not kept warm, whatever
    // happens next. (A refusal was dealt with above.)
    if (e === TIMED_OUT) markPhotoStuck(track)
    return null
  }
}

/** A short, low-variety label for a rejection, for the Log: its DOMException name and message. */
function errorName(e: unknown): string {
  if (e instanceof Error || (typeof e === 'object' && e !== null && 'name' in e)) {
    const { name, message } = e as { name?: unknown; message?: unknown }
    const msg = typeof message === 'string' ? message.slice(0, 60) : ''
    return [typeof name === 'string' ? name : 'Error', msg].filter(Boolean).join(': ')
  }
  return String(e).slice(0, 60)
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
  | {
      kind: 'still'
      still: Blob
      spare: HTMLCanvasElement
      /** The camera it came from, to count a photo that proves unusable. */
      track: MediaStreamTrack | null
      /** The video's size at the tap: the photo is framed to match it. */
      video: { width: number; height: number } | null
    }
  | { kind: 'frame'; canvas: HTMLCanvasElement }

/**
 * Take the shot. `first` is the square grabbed at the tap: it is kept as the
 * spare while the photo is taken, so a photo that never comes (or shows
 * something else) still leaves the frame that was in view at the tap.
 *
 * `burst: false` (Bulk Add): no later frames if there is no photo. The next
 * item may be coming into view, and a later frame of it would be listed
 * under this item's number.
 */
export async function acquire(
  video: HTMLVideoElement,
  track: MediaStreamTrack | null,
  first: HTMLCanvasElement,
  opts: { live?: () => boolean; burst?: boolean } = {},
): Promise<Acquired> {
  const w = video.videoWidth
  const h = video.videoHeight
  const size = w > 0 && h > 0 ? { width: w, height: h } : null
  const still = await takeStill(track)
  if (still) return { kind: 'still', still, spare: first, track, video: size }
  if (opts.burst === false) return { kind: 'frame', canvas: first }
  const { canvas } = await sharpestFrame(video, first, opts)
  return { kind: 'frame', canvas }
}

/** Drop a shot nobody wants any more (Cancel while it was being taken), freeing its canvases. */
export function discard(shot: Acquired): void {
  release(shot.kind === 'still' ? shot.spare : shot.canvas)
}

async function developFrame(canvas: HTMLCanvasElement): Promise<Blob> {
  try {
    const blob = await toSquareJpeg(canvas)
    paths().frame++
    return blob
  } finally {
    release(canvas)
  }
}

/**
 * Encode what acquire() got as the upload's square JPEG, and release its
 * canvases.
 *
 * A full photo is decoded once (its EXIF orientation applied), turned to
 * match the tap's frame, cut to what the preview square showed, and drawn
 * straight into the 1080 square; the decoded photo is closed straight after.
 * It falls back to the tap's frame when it will not decode, comes back
 * smaller than the frame, cannot be told the right way up, or shows another
 * scene; all but the last count against the camera.
 */
export async function develop(shot: Acquired): Promise<Blob> {
  if (shot.kind === 'frame') return developFrame(shot.canvas)
  const { spare, track, video } = shot
  let bitmap: ImageBitmap
  try {
    bitmap = await decodePhoto(shot.still)
  } catch {
    stillFailed(track, 'would not decode')
    return developFrame(spare)
  }
  try {
    const photo = { width: bitmap.width, height: bitmap.height }
    const order = rotationsFor(photo, video)
    const spareThumb = thumbOf(spare, spare.width, spare.height, Math.min(spare.width, spare.height))
    let rotation: Rotation | null = null
    const best = spareThumb
      ? pickRotation(
          spareThumb,
          order.map((r) => ({ rotation: r, thumb: thumbOf(bitmap, photo.width, photo.height, photoSquareSide(photo, r, video), r) })),
        )
      : null
    if (best) {
      if (best.match < SAME_SCENE) {
        sceneMissed(track)
        return await developFrame(spare)
      }
      rotation = best.rotation
    } else if (order[0] === 0) {
      // No pixels to compare here: trust the shape, which matches.
      rotation = 0
    }
    if (rotation === null) {
      stillFailed(track, 'sideways')
      return await developFrame(spare)
    }
    const side = photoSquareSide(photo, rotation, video)
    if (side < Math.min(spare.width, spare.height)) {
      stillFailed(track, `too small (${photo.width}x${photo.height})`)
      return await developFrame(spare)
    }
    const blob = await encodeTurned(bitmap, side, rotation)
    stillWorked(track)
    if (rotation) paths().turned++
    else paths().still++
    return blob
  } catch {
    stillFailed(track, 'would not encode')
    return await developFrame(spare)
  } finally {
    bitmap.close()
    release(spare)
  }
}
