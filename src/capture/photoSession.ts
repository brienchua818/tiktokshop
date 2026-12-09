/**
 * What the camera's capture session is doing with photos, per track. Written
 * by the shutter (capture/shot.ts), read by the warm camera
 * (capture/warmCamera.ts) to decide whether a stream may be kept for the
 * next shot.
 *
 * Why (7 Dec, live log after the warm camera): WebKit's camera refuses
 * takePhoto with UnknownError "Internal error" while an earlier photo is
 * still pending in its capture session. Before the warm camera every shot
 * stopped its stream, so a photo that never completed died with it; a
 * parked stream keeps the session, and the stuck photo with it, so every
 * later takePhoto on it failed. A new ImageCapture on the same track cannot
 * clear that; only a new capture session (stop, then getUserMedia) can.
 */

/**
 * A takePhoto is in progress on the camera: settles when the camera's own
 * call does, not when the shutter stops waiting for it.
 */
export const photoInFlight = new WeakMap<MediaStreamTrack, Promise<void>>()

/**
 * Tracks whose capture session may still hold a photo that will never
 * complete: one was abandoned at the shutter's timeout, or takePhoto was
 * refused with UnknownError / OperationError. Such a stream is stopped,
 * never kept warm.
 */
const stuck = new WeakSet<MediaStreamTrack>()

export function markPhotoStuck(track: MediaStreamTrack): void {
  stuck.add(track)
}

/** A photo is in flight on this track: the promise settles when it does. */
export function photoPending(track: MediaStreamTrack | null): Promise<void> | undefined {
  return track ? photoInFlight.get(track) : undefined
}

/** This track's capture session may hold a stuck photo: do not keep it. */
export function photoStuck(track: MediaStreamTrack | null): boolean {
  return !!track && stuck.has(track)
}

/** The errors WebKit gives when its photo output is jammed (and the spec's generic failure). */
export function jamsSession(e: unknown): boolean {
  const name = typeof e === 'object' && e !== null && 'name' in e ? (e as { name?: unknown }).name : undefined
  return name === 'UnknownError' || name === 'OperationError'
}
