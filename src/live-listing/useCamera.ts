import { useEffect, useRef, useState } from 'react'
import {
  canFocusAtPoint,
  describeMediaError,
  focusAtPoint,
  grabSquare,
  keepFocusing,
  stopStream,
  tapToFramePoint,
  toSquareJpeg,
  videoTrackOf,
  waitForFrame,
} from '../capture/camera'
import { acquire, develop, discard, renewStill } from '../capture/shot'
import { blurOfBlob, looksBlurry } from '../capture/sharpness'
import { parkCamera, takeCamera } from '../capture/warmCamera'

/** After a tap to focus, the shutter waits this long for the lens to get there. */
export const FOCUS_SETTLE_MS = 400
/** How long the focus ring stays on screen. */
const RING_MS = 900

/**
 * Photo capture, in-app — the logic, with no opinion about layout.
 *
 * Pulled out of the old CameraCapture component so the redesign could put the
 * preview square on the left and its two actions into the 2×2 button grid on
 * the right. Every fix that made the camera work on an iPhone lives here:
 *   - the stream is attached in an effect keyed on `live`, AFTER React has
 *     committed the <video>, not in requestAnimationFrame (which fired before
 *     the element existed and left the preview black);
 *   - `waitForFrame` decides when the shutter is armed, so "not ready yet" is
 *     a real state rather than a guess;
 *   - the stream is always released, or the phone's camera indicator stays lit
 *     and the battery drains through a three-hour stream;
 *   - but not after every shot: Chrome on iPhone shows "Camera access allowed"
 *     over the app each time a stream starts (Brien, 7 Dec), so a shot,
 *     Cancel, Done or leaving the screen parks the stream (capture/
 *     warmCamera.ts) and the next start takes it back. Parked streams are
 *     stopped after a few idle minutes, when the page is hidden, and when
 *     the listing screens are left, and never kept when its camera may hold
 *     an unfinished photo (WebKit then refuses every later photo on it:
 *     "Internal error", 7 Dec), so the next shot opens a new one.
 *
 * And the shutter takes a real photo, not a copy of the preview (Brien, 6 Dec:
 * "the photos all come out hazy"): ImageCapture.takePhoto() where the browser
 * has it (Safari 18.4+, Chrome on Android), else the sharpest of three
 * frames (capture/shot.ts). Tap to focus where the camera takes a point
 * (Chrome on Android; iOS gives a web page no focus control), and a hint,
 * never a block, when a shot looks blurry on its own (capture/sharpness.ts:
 * every SKU is a different product, so shots are not judged against each
 * other).
 *
 * Two routes on purpose. The live camera is the fast path with the product in
 * hand; the file input is the fallback, because some in-app browsers block
 * getUserMedia outright and losing the ability to photograph a product would
 * stop the whole job.
 */
export function useCamera(
  /**
   * Gets each shot. What it returns (or resolves to) is kept as `blurryShot`
   * when that shot looks blurry, so Bulk Add can offer to remove that photo.
   */
  onCapture: (blob: Blob) => unknown,
  /**
   * `continuous` (Studio Bulk Add, 5 Dec): the shutter leaves the camera on
   * for the next shot instead of closing it, shots are delivered in the order
   * they were taken, and the stream is stopped when the app goes to the
   * background. Off by default, so the single-variant camera is unchanged.
   */
  opts: { continuous?: boolean } = {},
) {
  const continuous = opts.continuous === true
  const [live, setLive] = useState(false)
  /** getUserMedia is in flight: the frame shows "Starting…" before there is a stream. */
  const [opening, setOpening] = useState(false)
  /** Has the video produced a frame? Until it has, there is nothing to shoot. */
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  /** A getUserMedia call is in flight; a second tap must not open a second stream. */
  const starting = useRef(false)
  /** Still mounted. A stream that arrives after Back is stopped, not kept. */
  const alive = useRef(true)
  /** Continuous mode: shots run one after another, so tiles keep shutter order. */
  const chain = useRef<Promise<void>>(Promise.resolve())
  /**
   * Continuous mode: the operator still wants the camera. Cleared by stop(),
   * so a stream that arrives after Done (tapped while "Starting…") is stopped
   * at once rather than kept running behind a closed viewfinder (review, 5 Dec).
   */
  const wanted = useRef(false)
  /**
   * Continuous mode: shots taken but not yet in the batch. The frame is
   * grabbed at the tap; the encode follows. Lets "Next" and the count move on
   * with each tap instead of lagging behind the encodes.
   */
  const [pending, setPending] = useState(0)
  /**
   * The last camera shot looks blurry (capture/sharpness.ts). A hint only
   * ("Looks blurry — retake?"): the photo is kept either way, and the next
   * shot or a library photo clears it. `blurryShot` is what onCapture gave
   * back for that shot.
   */
  const [blurry, setBlurry] = useState(false)
  const [blurryShot, setBlurryShot] = useState<unknown>(undefined)
  /** This camera takes a tap to focus (Chrome on Android; never iOS). */
  const [focusable, setFocusable] = useState(false)
  /** Where the last tap to focus landed, in % of the preview, for its ring. */
  const [focusRing, setFocusRing] = useState<{ x: number; y: number; key: number } | null>(null)
  const focusedAt = useRef(-Infinity)
  /** Scores in flight belong to the shot that started them; a newer shot wins. */
  const shotSeq = useRef(0)
  /**
   * Single mode: a shot is being taken. A full photo can take a second, and a
   * second tap on Take meanwhile must not add a second photo. Also state, so
   * Take can say "Hold still…" meanwhile: the operator who sees nothing
   * happen moves the phone, and the photo is taken mid-move (review, 6 Dec).
   */
  const shooting = useRef(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!focusRing) return
    const t = setTimeout(() => setFocusRing(null), RING_MS)
    return () => clearTimeout(t)
  }, [focusRing])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      // Parked, not stopped: the next variation's camera takes it back.
      // (Its <video> is let go by the attach effect's cleanup.)
      parkCamera(streamRef.current)
      streamRef.current = null
    }
  }, [])

  // Continuous mode only: a camera left on behind a backgrounded app keeps the
  // phone's camera light on and the battery draining, and iOS freezes the
  // feed anyway. Back in the app, the operator taps the camera again.
  useEffect(() => {
    if (!continuous) return
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && streamRef.current) {
        stopStream(streamRef.current)
        streamRef.current = null
        setLive(false)
        setReady(false)
        setFocusable(false)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [continuous])

  useEffect(() => {
    const video = videoRef.current
    const stream = streamRef.current
    if (!live || !video || !stream) return

    let cancelled = false
    video.srcObject = stream
    // Muted and playsInline, so iOS allows this without a fresh user gesture.
    void video.play().catch(() => {
      /* play() rejects if the element is torn down first; waitForFrame decides. */
    })

    waitForFrame(video)
      .then(() => {
        if (cancelled) return
        setReady(true)
        const track = videoTrackOf(stream)
        setFocusable(canFocusAtPoint(track))
        void keepFocusing(track)
        // The photo sizes now, not at the first Take, on a new ImageCapture
        // with clean failure counts: a warm camera's track comes back here
        // after being parked, and its old ImageCapture is not trusted.
        renewStill(track)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : String(e))
      })

    return () => {
      cancelled = true
      // The screen closed with the camera up: React has already cleared
      // videoRef, so stop()'s detach could not reach this element, and it
      // would go on holding the parked stream (review, 7 Dec).
      if (video.srcObject === stream) detach(video)
    }
  }, [live])

  /**
   * Open the camera, once.
   *
   * A double tap opened two streams and only the second was ever stopped, and
   * a stream that arrived after Back (during the permission prompt) was never
   * stopped at all: the camera light stayed on through the stream and some
   * phones then refused the next getUserMedia as busy (audit, 29 Nov).
   */
  async function start() {
    if (continuous) wanted.current = true
    if (starting.current) {
      // Done then Take photo again while the first request is still out: that
      // request's stream is wanted again, so show "Starting…" for it.
      if (continuous) setOpening(true)
      return
    }
    starting.current = true
    setError('')
    setBlurry(false)
    setReady(false)
    setFocusable(false)
    if (continuous) setOpening(true)
    try {
      const stream = await takeCamera()
      // Back while "Starting…": nobody will show this stream, so it is
      // stopped, not parked.
      if (!alive.current) {
        stopStream(stream)
        return
      }
      // Continuous mode: Done was tapped while it started, or the app went to
      // the background meanwhile (the visibility handler had no stream to
      // stop yet). Either way nothing would show it or stop it later.
      if (continuous && (!wanted.current || document.visibilityState === 'hidden')) {
        stopStream(stream)
        return
      }
      if (streamRef.current !== stream) stopStream(streamRef.current)
      streamRef.current = stream
      setLive(true)
    } catch (e: unknown) {
      if (!alive.current) return
      // Nobody is waiting for it any more: no error for a closed viewfinder.
      if (continuous && !wanted.current) return
      setError(e instanceof Error ? e.message : describeMediaError(e, 'camera'))
      setLive(false)
    } finally {
      starting.current = false
      if (continuous && alive.current) setOpening(false)
    }
  }

  /**
   * Take the stream off the preview, so a parked camera plays into no
   * <video> (the element is about to go, but not before this render).
   */
  function detach(video: HTMLVideoElement | null = videoRef.current) {
    if (!video) return
    try {
      video.pause()
      video.srcObject = null
    } catch {
      /* a torn-down element has nothing to detach */
    }
  }

  function stop() {
    if (continuous) {
      wanted.current = false
      setOpening(false)
    }
    // Parked for the next shot rather than stopped (capture/warmCamera.ts).
    detach()
    parkCamera(streamRef.current)
    streamRef.current = null
    setLive(false)
    setReady(false)
    setFocusable(false)
    setFocusRing(null)
  }

  /**
   * Judge the shot just handed over, without holding anything up. Only the
   * newest shot's verdict is shown.
   */
  function judge(blob: Blob, seq: number, result: unknown) {
    void blurOfBlob(blob).then((m) => {
      if (!alive.current || seq !== shotSeq.current) return
      // One limit, enhanced or not (capture/sharpness.ts, looksBlurry).
      const verdict = looksBlurry(m)
      setBlurry(verdict)
      setBlurryShot(verdict ? result : undefined)
    })
  }

  /** The hint was acted on (Bulk Add removed that photo): take it down. */
  function dismissBlurry() {
    shotSeq.current++
    setBlurry(false)
    setBlurryShot(undefined)
  }

  /**
   * A tap on the live preview: focus there, where the camera can be told
   * (Chrome on Android). `box` is the tapped element's rectangle, for the
   * ring. The point is worked out against the VIDEO's own rectangle, which
   * it fills object-fit: cover: in Studio and Bulk Add the tap area stops
   * 4.5rem above the video's bottom (the button strip), and measuring
   * against that shorter box aimed the focus up to a fifth of the frame
   * below the tap (review, 6 Dec).
   */
  function focusAt(clientX: number, clientY: number, box: DOMRect) {
    const video = videoRef.current
    const track = videoTrackOf(streamRef.current)
    if (!focusable || !video || !track) return
    const frame = video.getBoundingClientRect()
    const point = tapToFramePoint(clientX - frame.left, clientY - frame.top, frame, {
      width: video.videoWidth,
      height: video.videoHeight,
    })
    const tapX = clientX - box.left
    const tapY = clientY - box.top
    focusedAt.current = Date.now()
    setFocusRing({ x: (tapX / box.width) * 100, y: (tapY / box.height) * 100, key: focusedAt.current })
    void focusAtPoint(track, point.x, point.y)
  }

  async function shoot() {
    const video = videoRef.current
    if (!video) return
    const seq = ++shotSeq.current
    setBlurry(false)
    setBlurryShot(undefined)
    const stream = streamRef.current
    const track = videoTrackOf(stream)
    // The burst stops when this stream does (Done, Cancel, backgrounded).
    const live = () => streamRef.current === stream && stream !== null
    if (continuous) {
      // The frame is taken now, at the tap, not when the shots before it have
      // finished encoding: by then the next item may be in front of the lens,
      // or Done may have stopped the stream (review, 5 Dec). The full photo
      // (or the sharper frames) is started at once too; only the encode and
      // the hand-over wait their turn, so tiles keep shutter order. No burst
      // of later frames if there is no photo, and a photo that no longer
      // shows what the tap's frame shows is not used (capture/still.ts): the
      // next item may be coming into view by then (review, 6 Dec).
      let square: HTMLCanvasElement
      try {
        square = grabSquare(video)
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e))
        return
      }
      setPending((n) => n + 1)
      const shot = acquire(video, track, square, { live, burst: false })
      const next = chain.current.then(async () => {
        try {
          const blob = await develop(await shot)
          if (!alive.current) return
          judge(blob, seq, await onCapture(blob))
        } catch (e: unknown) {
          if (alive.current) setError(e instanceof Error ? e.message : String(e))
        } finally {
          if (alive.current) setPending((n) => n - 1)
        }
      })
      chain.current = next
      return next
    }
    if (shooting.current) return
    shooting.current = true
    setBusy(true)
    try {
      // Waits rather than refusing. Being half a second early is not a
      // mistake worth making someone repeat mid-broadcast.
      await waitForFrame(video)
      // Just tapped to focus: give the lens its moment first.
      const settle = focusedAt.current + FOCUS_SETTLE_MS - Date.now()
      if (settle > 0) await new Promise((r) => setTimeout(r, settle))
      const shot = await acquire(video, track, grabSquare(video), { live })
      // Cancel (or Back) while the photo was being taken: it is not wanted.
      if (!live()) {
        discard(shot)
        return
      }
      const blob = await develop(shot)
      // And Cancel while it was being made into the square.
      if (!live()) return
      stop()
      judge(blob, seq, await onCapture(blob))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      shooting.current = false
      if (alive.current) setBusy(false)
    }
  }

  async function fromFile(file: File | undefined) {
    if (!file) return
    setError('')
    // A library photo is the operator's own choice: no verdict on it.
    shotSeq.current++
    setBlurry(false)
    setBlurryShot(undefined)
    try {
      // Re-encoded through the same square-crop path, so a gallery photo and a
      // live capture reach TikTok identically.
      await onCapture(await toSquareJpeg(file))
    } catch (e: unknown) {
      setError(`Could not read that image: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return {
    live,
    ready,
    opening,
    pending,
    error,
    /** Single mode: a shot is being taken ("Hold still…"). */
    busy,
    blurry,
    blurryShot,
    dismissBlurry,
    focusable,
    focusRing,
    videoRef,
    fileRef,
    start,
    stop,
    shoot,
    focusAt,
    fromFile,
  }
}
