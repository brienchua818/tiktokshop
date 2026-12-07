import { cameraConstraints, openCamera, stopStream, videoTrackOf } from './camera'
import { photoPending, photoStuck } from './photoSession'

/**
 * Keep the camera warm between shots.
 *
 * Chrome on iPhone shows its own "Camera access allowed [Edit]" banner over
 * the top of the app every time a page STARTS a camera stream (Brien, 7 Dec:
 * it popped up at every picture). A web page cannot hide browser UI, so the
 * fix is not to start a stream per shot: after a shot, Cancel or Done the
 * stream is parked here instead of stopped, and the next camera to open (the
 * same screen, the next variation, or Bulk Add) takes it back without a
 * getUserMedia call.
 *
 * One parked stream at most, owned by nobody while parked: taking it removes
 * it from here, so two cameras never share a stream. Nothing plays it while
 * it is parked (useCamera detaches its <video>), but the camera itself stays
 * on, so the phone's camera light does too. That is why it is released:
 *   - after CAMERA_IDLE_MS with no shot;
 *   - when the page is hidden (app switched, screen locked) or unloaded;
 *   - when the listing screens are left (leaveCameraScreens).
 * A parked stream whose track has ended or is muted (iOS ends it when
 * another app takes the camera), or that was opened with other constraints,
 * is stopped and a fresh one opened.
 *
 * Nor is a stream kept whose camera may hold a photo that never completed
 * (7 Dec, "takePhoto failed (UnknownError: Internal error)" and "camera
 * given up" only after the warm camera): WebKit refuses every later photo
 * on that capture session, and only a new session clears it. A photo the
 * shutter abandoned at its timeout, or one refused with UnknownError, gets
 * the stream stopped instead of parked (one more banner, but a full photo
 * at the next shot); a photo still in flight when the stream is parked is
 * given PHOTO_SETTLE_MS to land, and the stream is stopped if it does not
 * or if it fails that way.
 */

/**
 * How long a parked camera stays on with nobody using it. Three minutes
 * covers the gap between variations of one product, or the next product,
 * mid-livestream; longer would keep the camera light on (and the battery
 * draining) through a pause that is not coming back to the camera.
 */
export const CAMERA_IDLE_MS = 3 * 60 * 1000
/** A photo in flight when its stream is parked has this long to land, or the stream is stopped. */
export const PHOTO_SETTLE_MS = 1500

interface Parked {
  stream: MediaStream
  key: string
  timer: ReturnType<typeof setTimeout>
}

let parked: Parked | null = null
/** What each stream was opened with, so a stream is reused only for the same request. */
const openedWith = new WeakMap<MediaStream, string>()
let listening = false

function keyOf(constraints: MediaStreamConstraints): string {
  return JSON.stringify(constraints)
}

function hidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/** Still delivering frames: a live, unmuted camera track. */
function usable(stream: MediaStream): boolean {
  const track = videoTrackOf(stream)
  return !!track && track.readyState === 'live' && track.muted !== true
}

/** No photo pending or possibly stuck in this stream's capture session. */
function photoClear(stream: MediaStream): boolean {
  const track = videoTrackOf(stream)
  return !photoStuck(track) && !photoPending(track)
}

function listen(): void {
  if (listening || typeof document === 'undefined') return
  listening = true
  document.addEventListener('visibilitychange', () => {
    if (hidden()) releaseParkedCamera()
  })
  if (typeof window !== 'undefined') window.addEventListener('pagehide', () => releaseParkedCamera())
}

/**
 * A camera stream: the parked one when it still works and was opened with
 * the same constraints, else a new one from getUserMedia (openCamera).
 */
export async function takeCamera(constraints: MediaStreamConstraints = cameraConstraints()): Promise<MediaStream> {
  const key = keyOf(constraints)
  const p = parked
  if (p) {
    parked = null
    clearTimeout(p.timer)
    if (p.key === key && usable(p.stream) && !hidden() && photoClear(p.stream)) return p.stream
    // Stopped before asking for another: some phones refuse a second camera
    // stream as busy (audit, 29 Nov).
    stopStream(p.stream)
  }
  const stream = await openCamera(constraints)
  openedWith.set(stream, key)
  return stream
}

/**
 * Done with this stream for now: keep it on for the next shot, for
 * CAMERA_IDLE_MS at most. A stream that no longer works, or a page that is
 * hidden, gets it stopped instead.
 */
export function parkCamera(stream: MediaStream | null): void {
  if (!stream || parked?.stream === stream) return
  const track = videoTrackOf(stream)
  if (!usable(stream) || hidden() || photoStuck(track)) {
    stopStream(stream)
    return
  }
  releaseParkedCamera()
  listen()
  const timer = setTimeout(releaseParkedCamera, CAMERA_IDLE_MS)
  const entry: Parked = { stream, key: openedWith.get(stream) ?? keyOf(cameraConstraints()), timer }
  parked = entry
  const pending = photoPending(track)
  if (!pending) return
  // A photo is still being taken (Done straight after a Bulk shot, Cancel
  // mid-photo): kept only if it lands, and lands cleanly, soon.
  const check = () => {
    if (parked === entry && !photoClear(stream)) releaseParkedCamera()
  }
  const settleTimer = setTimeout(check, PHOTO_SETTLE_MS)
  void pending.then(() => {
    clearTimeout(settleTimer)
    check()
  })
}

/** Stop the parked stream now, if there is one. */
export function releaseParkedCamera(): void {
  const p = parked
  if (!p) return
  parked = null
  clearTimeout(p.timer)
  stopStream(p.stream)
}

/**
 * The listing screens were left. Released on the next tick, not now: React
 * runs a parent's unmount cleanup before its children's, so the camera
 * below is parked only after this is called.
 */
export function leaveCameraScreens(): void {
  setTimeout(releaseParkedCamera, 0)
}

/** Is a stream parked? For tests and the UI audit. */
export function hasParkedCamera(): boolean {
  return parked !== null
}
