import { IMAGE_TARGET_PX, IMAGE_MIN_PX, IMAGE_MAX_PX } from '../lib/tiktok-rules'
import { autoEnhanceOn, encodeUploadJpeg, isMarkedEnhanced } from './autoEnhance'

/**
 * In-app photo capture.
 *
 * The photo is taken inside the app rather than picked from the gallery, which
 * means we control its size and format. That matters three times over:
 *
 *   - Netlify Functions cap request payloads at 6 MB and it cannot be raised.
 *     A raw phone photo can exceed that; a 1200px JPEG is a few hundred KB.
 *   - TikTok requires MAIN_IMAGE between 300x300 and 4000x4000.
 *   - Encoding to JPEG ourselves sidesteps iPhone HEIC entirely, so there is
 *     no format negotiation to get wrong on a factory floor.
 *
 * TikTok also auto-converts anything outside a 3:4 to 4:3 aspect ratio to 1:1,
 * so cropping square up front means what the operator sees is what gets
 * listed.
 */

export interface CropRect {
  sx: number
  sy: number
  size: number
  out: number
}

/**
 * Centre-square crop geometry for a source image.
 *
 * Pure so it can be tested without a canvas — the off-by-one that silently
 * shifts every product photo off centre is exactly the kind of thing that
 * needs a test rather than an eyeball.
 *
 * @param target desired output edge length in pixels
 */
export function squareCropRect(
  width: number,
  height: number,
  target: number = IMAGE_TARGET_PX,
): CropRect {
  if (width <= 0 || height <= 0) {
    throw new Error(`Cannot crop an image of ${width}x${height}`)
  }

  // The largest centred square that fits.
  const size = Math.min(width, height)
  const sx = Math.floor((width - size) / 2)
  const sy = Math.floor((height - size) / 2)

  // Never upscale: enlarging a small photo adds no detail and only inflates
  // the upload. Clamp into TikTok's accepted window.
  let out = Math.min(size, target)
  out = Math.min(out, IMAGE_MAX_PX)
  out = Math.max(out, Math.min(size, IMAGE_MIN_PX))

  return { sx, sy, size, out: Math.floor(out) }
}

/** True when the source is too small for TikTok to accept as a main image. */
export function isTooSmall(width: number, height: number): boolean {
  return Math.min(width, height) < IMAGE_MIN_PX
}

/**
 * Crop an image source to a centred square JPEG.
 *
 * Quality 0.82 is the same figure the previous app settled on, and it holds up:
 * product photos stay clean and files stay small enough to upload over a
 * factory connection. An auto-enhanced photo is encoded at the same quality
 * (capture/autoEnhance.ts).
 *
 * `enhance`: auto-enhance before encoding. Defaults to this device's switch;
 * false for a copy of a photo that was already enhanced (Bulk Add's tile). A
 * gallery file this app already enhanced (it carries the marker) is not
 * enhanced again.
 */
export async function toSquareJpeg(
  source: ImageBitmapSource,
  opts: { target?: number; quality?: number; enhance?: boolean } = {},
): Promise<Blob> {
  let enhance = opts.enhance ?? autoEnhanceOn()
  if (enhance && typeof Blob !== 'undefined' && source instanceof Blob && (await isMarkedEnhanced(source))) enhance = false
  // EXIF orientation applied, said rather than left to the default, so a
  // gallery photo taken sideways is listed the right way up.
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  // Declared out here so the finally can reach it. One per call rather than
  // one shared: calls overlap (a live capture while a Bulk Add batch is still
  // being read), and a shared canvas would let one draw over the other.
  const canvas = document.createElement('canvas')
  try {
    const { sx, sy, size, out } = squareCropRect(bitmap.width, bitmap.height, opts.target)

    canvas.width = out
    canvas.height = out
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not get a 2D canvas context.')

    // Better downscaling than the default, which matters because the AI reads
    // this image to write the title.
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, sx, sy, size, size, 0, 0, out, out)

    // Auto-enhanced here, in this canvas, before the one encode: no extra
    // canvas and no extra upload (capture/autoEnhance.ts).
    return await encodeUploadJpeg(canvas, ctx, { enhance, quality: opts.quality })
  } finally {
    bitmap.close()
    // Release the backing store now. A 1200 px canvas is ~6 MB of pixels,
    // and iOS Safari frees it lazily and caps the total: forty in a Bulk Add
    // batch is how a phone ends up reloading the page (India, 29 Nov).
    canvas.width = 0
    canvas.height = 0
  }
}

/**
 * What openCamera asks for. Pure, so the request is tested rather than
 * remembered.
 *
 * - `environment`, ideal not exact: the product is in front of the person,
 *   and a device with one camera still opens it.
 * - No deviceId. Since iOS 16.4 WebKit already answers `environment` with the
 *   back multi-camera ("Back Triple Camera", "Back Dual Wide Camera") where
 *   the phone has one, which switches lens for a close subject as the Camera
 *   app does (WebKit 253186, 262416). Picking it by label would only repeat
 *   that, and labels are translated, so it would break in other languages.
 * - 4:3 at 1920x1440: the sensor's own shape, so the preview, the frame grab
 *   and a full photo (takePhoto, 4:3 on every phone) all frame the same
 *   square. It is what iPhones already gave for the old 1920x1920; Android
 *   gave 16:9, whose centre square showed less than the photo will.
 */
export function cameraConstraints(): MediaStreamConstraints {
  return {
    video: {
      facingMode: { ideal: 'environment' },
      aspectRatio: { ideal: 4 / 3 },
      width: { ideal: 1920 },
      height: { ideal: 1440 },
    },
    audio: false,
  }
}

/**
 * Open the rear camera.
 *
 * `environment` rather than `user`: the product is in front of the person, not
 * behind them. Falls back to any camera if the device has only one.
 */
export async function openCamera(constraints: MediaStreamConstraints = cameraConstraints()): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('This device or browser does not support in-app camera capture.')
  }
  try {
    return await navigator.mediaDevices.getUserMedia(constraints)
  } catch (cause) {
    throw new Error(describeMediaError(cause, 'camera'))
  }
}

/** The camera track of a stream, if it has one. */
export function videoTrackOf(stream: MediaStream | null): MediaStreamTrack | null {
  return stream?.getVideoTracks?.()[0] ?? null
}

/** Focus and light controls a track may offer (W3C Image Capture; Chrome on Android). */
interface FocusCapabilities {
  focusMode?: string[]
}

function capabilitiesOf(track: MediaStreamTrack): FocusCapabilities {
  try {
    return (track.getCapabilities?.() ?? {}) as FocusCapabilities
  } catch {
    return {}
  }
}

/**
 * Can this camera be told where to focus? True on Chrome for Android, which
 * maps a point to the camera's focus, exposure and white-balance regions.
 * False on every iPhone and iPad: WebKit offers no focus control at all
 * (focusMode and pointsOfInterest are unimplemented), so no tap target is
 * shown there rather than one that does nothing.
 */
export function canFocusAtPoint(track: MediaStreamTrack | null): boolean {
  if (!track) return false
  const supported = (navigator.mediaDevices?.getSupportedConstraints?.() ?? {}) as Record<string, boolean>
  if (!supported.pointsOfInterest) return false
  return capabilitiesOf(track).focusMode?.includes('continuous') === true
}

/**
 * Keep the camera focusing continuously, where it can be asked. Chrome on
 * Android already starts that way; this makes it explicit for any camera that
 * starts in another mode. Best effort: a refusal leaves the camera as it was.
 */
export async function keepFocusing(track: MediaStreamTrack | null): Promise<void> {
  if (!track || capabilitiesOf(track).focusMode?.includes('continuous') !== true) return
  try {
    await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
  } catch {
    /* the camera keeps its own focus mode */
  }
}

/**
 * Focus (and expose) on a point of the frame, 0..1 each way. 'continuous'
 * with a point, not 'single-shot': Chrome lists single-shot but never sends
 * the camera its focus trigger, so it does nothing.
 */
export async function focusAtPoint(track: MediaStreamTrack, x: number, y: number): Promise<boolean> {
  try {
    await track.applyConstraints({
      advanced: [{ focusMode: 'continuous', pointsOfInterest: [{ x, y }] } as MediaTrackConstraintSet],
    })
    return true
  } catch {
    return false
  }
}

/**
 * Where in the video frame a tap on its element landed, 0..1 each way.
 *
 * The element shows the frame `object-fit: cover`, so the frame is scaled to
 * fill it and the overflow is cut off equally on both sides: a tap at the
 * element's edge is not the frame's edge.
 */
export function tapToFramePoint(
  tapX: number,
  tapY: number,
  box: { width: number; height: number },
  frame: { width: number; height: number },
): { x: number; y: number } {
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  if (!(box.width > 0 && box.height > 0 && frame.width > 0 && frame.height > 0)) {
    return { x: 0.5, y: 0.5 }
  }
  const scale = Math.max(box.width / frame.width, box.height / frame.height)
  const shownW = frame.width * scale
  const shownH = frame.height * scale
  return {
    x: clamp((tapX + (shownW - box.width) / 2) / shownW),
    y: clamp((tapY + (shownH - box.height) / 2) / shownH),
  }
}

/**
 * Wait until a video element actually has a frame to read.
 *
 * `play()` resolving does not mean there are pixels. On iOS the dimensions
 * arrive with `loadedmetadata`, which can be a few hundred milliseconds after
 * the element is attached — so anyone quick enough to tap the shutter straight
 * away used to get "The camera is not ready yet." and a black square.
 */
export function waitForFrame(video: HTMLVideoElement, timeoutMs = 5000): Promise<void> {
  if (video.videoWidth && video.videoHeight) return Promise.resolve()

  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      video.removeEventListener('loadedmetadata', check)
      video.removeEventListener('loadeddata', check)
      video.removeEventListener('canplay', check)
    }
    function check() {
      if (!video.videoWidth || !video.videoHeight) return
      done()
      resolve()
    }
    // Which of these fires first differs between browsers, so all three are
    // listened for and the check is idempotent.
    video.addEventListener('loadedmetadata', check)
    video.addEventListener('loadeddata', check)
    video.addEventListener('canplay', check)

    const timer = setTimeout(() => {
      done()
      reject(new Error('The camera did not start. Close any other app using it, then try again.'))
    }, timeoutMs)

    check()
  })
}

/**
 * The centre square of a video's current frame, drawn now, at full size up to
 * the upload target, into a canvas of its own.
 *
 * Synchronous, so Bulk Add's shutter keeps the frame that was in view at the
 * tap. Straight from the video into the square, with no full-frame canvas in
 * between: that one was never released, ~11 MB a shot at 1920x1440, and iOS
 * caps canvas memory, so thirty quick Bulk Add shots ran out (review, 5 Dec).
 * The caller sets the returned canvas's width and height to 0 once encoded.
 */
export function grabSquare(video: HTMLVideoElement): HTMLCanvasElement {
  if (!video.videoWidth || !video.videoHeight) throw new Error('The camera is not ready yet.')
  const { sx, sy, size, out } = squareCropRect(video.videoWidth, video.videoHeight)
  const canvas = document.createElement('canvas')
  canvas.width = out
  canvas.height = out
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.width = 0
    canvas.height = 0
    throw new Error('Could not get a 2D canvas context.')
  }
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(video, sx, sy, size, size, 0, 0, out, out)
  return canvas
}

/** Grab a still from a live video element and encode it. */
export async function captureFrame(video: HTMLVideoElement): Promise<Blob> {
  // Waits rather than refusing. Being half a second early is not a mistake
  // worth making someone repeat mid-broadcast.
  await waitForFrame(video)
  const canvas = grabSquare(video)
  try {
    // Already square and at size, so this only encodes.
    return await toSquareJpeg(canvas)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop())
}

/**
 * Turn a getUserMedia rejection into something a person can act on.
 *
 * A bare "NotAllowedError" in the middle of a livestream tells the operator
 * nothing about what to do next.
 */
export function describeMediaError(cause: unknown, device: 'camera' | 'microphone'): string {
  const name = (cause as { name?: string } | null)?.name ?? ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      // Naming the exact menu matters more than usual here, because iOS grants
      // this per browsing session by default: the permission is not broken,
      // it has simply lapsed again, and "allow it in site settings" does not
      // say how to stop being asked tomorrow.
      return (
        `${device === 'camera' ? 'Camera' : 'Microphone'} access was blocked. ` +
        'On iPhone: tap "ᴀA" in the address bar → Website Settings → ' +
        `${device === 'camera' ? 'Camera' : 'Microphone'} → Allow. ` +
        'To stop being asked every time, add this app to your Home Screen ' +
        '(Share → Add to Home Screen) and open it from there.'
      )
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `No ${device} was found on this device.`
    case 'NotReadableError':
      return `The ${device} is already in use by another app. Close the other app and try again.`
    default:
      return `Could not start the ${device}: ${(cause as Error)?.message || name || 'unknown error'}`
  }
}
