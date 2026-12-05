import { useEffect, useRef, useState } from 'react'
import {
  captureFrame,
  describeMediaError,
  openCamera,
  stopStream,
  toSquareJpeg,
  waitForFrame,
} from '../capture/camera'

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
 *     and the battery drains through a three-hour stream.
 *
 * Two routes on purpose. The live camera is the fast path with the product in
 * hand; the file input is the fallback, because some in-app browsers block
 * getUserMedia outright and losing the ability to photograph a product would
 * stop the whole job.
 */
export function useCamera(
  onCapture: (blob: Blob) => void | Promise<void>,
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

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      stopStream(streamRef.current)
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
      .then(() => !cancelled && setReady(true))
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : String(e))
      })

    return () => {
      cancelled = true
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
    if (starting.current) return
    starting.current = true
    setError('')
    setReady(false)
    if (continuous) setOpening(true)
    try {
      const stream = await openCamera()
      if (!alive.current) {
        stopStream(stream)
        return
      }
      stopStream(streamRef.current)
      streamRef.current = stream
      setLive(true)
    } catch (e: unknown) {
      if (!alive.current) return
      setError(e instanceof Error ? e.message : describeMediaError(e, 'camera'))
      setLive(false)
    } finally {
      starting.current = false
      if (continuous && alive.current) setOpening(false)
    }
  }

  function stop() {
    stopStream(streamRef.current)
    streamRef.current = null
    setLive(false)
    setReady(false)
  }

  async function shoot() {
    if (!videoRef.current) return
    if (continuous) {
      const video = videoRef.current
      const next = chain.current.then(async () => {
        try {
          const blob = await captureFrame(video)
          if (!alive.current) return
          await onCapture(blob)
        } catch (e: unknown) {
          if (alive.current) setError(e instanceof Error ? e.message : String(e))
        }
      })
      chain.current = next
      return next
    }
    try {
      const blob = await captureFrame(videoRef.current)
      stop()
      await onCapture(blob)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function fromFile(file: File | undefined) {
    if (!file) return
    setError('')
    try {
      // Re-encoded through the same square-crop path, so a gallery photo and a
      // live capture reach TikTok identically.
      await onCapture(await toSquareJpeg(file))
    } catch (e: unknown) {
      setError(`Could not read that image: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return { live, ready, opening, error, videoRef, fileRef, start, stop, shoot, fromFile }
}
