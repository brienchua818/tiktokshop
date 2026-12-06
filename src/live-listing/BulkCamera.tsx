import { useEffect, useRef, useState } from 'react'
import { useCamera } from './useCamera'
import { ActionButton } from './PhotoBlock'
import FocusTap from './FocusTap'

/**
 * Studio Bulk Add's camera: the single listing's viewfinder, shooting a batch.
 *
 * Brien, 5 Dec: "the bulk add photo taking opens the full iPad screen. Why
 * doesn't it kinda follow the layout and feel of the individ variant listing".
 * Bulk Add's "Take photo" was a file input with `capture`, which on an iPad
 * hands the whole screen to the system camera, one shot at a time. This is
 * the same square, frame, buttons and square crop as the single listing
 * (useCamera, StudioPhotoBlock), inside the Bulk Add sheet, and it stays open:
 * every Take adds a photo to the batch, and Done closes it.
 *
 * Owns the two pick buttons too, so the camera is started inside the tap
 * itself, as the single listing's Camera button does.
 *
 * The phone's own camera (`onFallback`, the old capture input) is still there
 * for a browser with no in-app camera, opened in the same tap, and offered
 * after a refusal, with describeMediaError's instructions above it.
 *
 * The square is `object-cover` in an aspect-square box, so turning the iPad
 * keeps it square in either orientation; nothing here touches the viewport
 * or the zoom lock (lib/rotation.ts, main.tsx).
 */
/** Taps on Take closer together than this are one tap. */
export const SHUTTER_GAP_MS = 400

export default function BulkCamera({
  onShot,
  onChoose,
  onFallback,
  count,
  thumbs,
  identifierAt,
  disabled,
  onOpenChange,
  onRemove,
}: {
  /** A square JPEG from the shutter. Resolves to its photo's id once its tile is in the batch. */
  onShot: (blob: Blob) => Promise<number | null | void>
  /** "Choose photos": the gallery, several at once. */
  onChoose: () => void
  /** The phone's own camera, for when the in-app one cannot run. */
  onFallback: () => void
  /** Photos in the batch so far. */
  count: number
  /** The most recent photos' previews, newest last. */
  thumbs: readonly { id: number; url: string }[]
  /** The identifier the photo at this place in the batch gets, for the "Next" pill. */
  identifierAt: (index: number) => string
  /** Saving or reading photos: no new photos meanwhile. */
  disabled: boolean
  /** The viewfinder opened or closed. */
  onOpenChange?: (open: boolean) => void
  /** Take one photo out of the batch (the blurry hint's "Remove it"; undoable in the strip). */
  onRemove?: (id: number) => void
}) {
  const camera = useCamera(onShot, { continuous: true })
  const [open, setOpen] = useState(false)
  const [flash, setFlash] = useState(0)
  const strip = useRef<HTMLDivElement | null>(null)
  const frame = useRef<HTMLDivElement | null>(null)
  /** When the shutter last fired, to drop the second half of a double tap. */
  const lastShot = useRef(-Infinity)
  // Shots taken but still encoding count already: "Next" and the count move
  // on at the tap, so the box in front of the lens gets the right number.
  const taken = count + camera.pending
  // The photo the blurry hint is about, while it is still in the batch.
  const blurryId = camera.blurry && typeof camera.blurryShot === 'number' ? camera.blurryShot : null
  const blurryInBatch = blurryId !== null && thumbs.some((t) => t.id === blurryId)

  // Opened from below the name: the whole square, Take included, in view.
  useEffect(() => {
    if (open) frame.current?.scrollIntoView?.({ block: 'nearest' })
    onOpenChange?.(open)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // The newest shot in view at the end of the strip.
  useEffect(() => {
    const el = strip.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [thumbs.length])

  // A short white flash per shot: the sound is off on most iPads in a studio.
  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(0), 160)
    return () => clearTimeout(t)
  }, [flash])

  function takePhoto() {
    // No in-app camera at all: the phone's own, inside this same tap (iOS
    // opens a file picker only from a tap).
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onFallback()
      return
    }
    setOpen(true)
    void camera.start()
  }

  function done() {
    camera.stop()
    setOpen(false)
  }

  function shutter() {
    // A firm or double tap on an iPad is two clicks: without this it added
    // two near-identical photos, two SKUs (review, 5 Dec). Swapping in the
    // next item takes far longer than this.
    const now = Date.now()
    if (now - lastShot.current < SHUTTER_GAP_MS) return
    lastShot.current = now
    setFlash((n) => n + 1)
    void camera.shoot()
  }

  // Backgrounded: useCamera stopped the stream. The frame stays, with a tap
  // to start again, rather than vanishing from under the operator.
  const stopped = open && !camera.live && !camera.opening

  return (
    <div className="space-y-2">
      {/* While the viewfinder is open its own Done and Photos do these jobs:
          one set of camera controls, as on the single listing. */}
      {!open && (
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={takePhoto}
          disabled={disabled}
          className="min-h-11 text-xs px-3 py-2 bg-chip2 hover:bg-chip2 text-fg rounded-lg transition-colors disabled:opacity-40"
        >
          Take photo
        </button>
        <button
          onClick={onChoose}
          disabled={disabled}
          className="min-h-11 text-xs px-3 py-2 bg-chip2 hover:bg-chip2 text-fg rounded-lg transition-colors disabled:opacity-40"
        >
          Choose photos
        </button>
      </div>
      )}
      {/* A shot that failed after Done still says so. */}
      {!open && camera.error && <p className="text-xs text-bad">{camera.error}</p>}

      {open && (
        <div className="space-y-2" data-testid="bulk-viewfinder">
          {/* Capped by height too (bulk-camera-square, index.css): in a
              phone held sideways the sheet is ~330 px tall, and Take sits
              at the bottom of the square. */}
          <div
            ref={frame}
            className="bulk-camera-square relative w-full mx-auto aspect-square overflow-hidden rounded-[28px] border border-line2 bg-sunken"
          >
            {camera.live && (
              <video
                ref={camera.videoRef}
                playsInline
                muted
                autoPlay
                className="absolute inset-0 w-full h-full object-cover bg-black"
              />
            )}
            {/* Tap to focus, above the buttons (Chrome on Android only). */}
            <FocusTap camera={camera} className="absolute inset-x-0 top-0 bottom-[4.5rem]" />
            {(camera.opening || (camera.live && !camera.ready)) && (
              <span className="absolute inset-x-0 top-0 bottom-[4.5rem] flex items-center justify-center text-xs text-white/80">
                Starting…
              </span>
            )}
            {stopped && !camera.error && (
              <button
                onClick={() => void camera.start()}
                className="absolute inset-x-0 top-0 bottom-[4.5rem] flex items-center justify-center text-sm text-muted"
              >
                Camera paused. Tap to start it again.
              </button>
            )}
            {stopped && camera.error && (
              <div className="absolute inset-x-0 top-0 bottom-[4.5rem] flex flex-col items-center justify-center gap-2 p-4 text-center">
                <p className="text-xs text-bad">{camera.error}</p>
                <button
                  onClick={onFallback}
                  className="min-h-11 px-3 text-xs bg-chip2 text-fg rounded-lg"
                >
                  Use the phone’s camera instead
                </button>
              </div>
            )}
            {flash > 0 && <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-fg/40" />}

            {/* Which SKU the next shot becomes, and how many are in, where the
                eye already is. Not controls: taps go through them. */}
            <span className="pointer-events-none absolute top-3 left-3 h-[30px] px-3 rounded-full bg-ink/80 border border-line3 font-mono text-xs flex items-center gap-1.5">
              <span className="text-muted">Next</span>
              <span className="text-identifier font-semibold">{identifierAt(taken)}</span>
            </span>
            <span
              role="status"
              className="pointer-events-none absolute top-3 right-3 h-[30px] px-3 rounded-full bg-ink/80 border border-line3 text-xs text-white flex items-center"
            >
              {taken} in batch
            </span>

            {/* Done, Photos, Take: the shutter at the right, under the thumb,
                where the single listing's Take is. */}
            <div className="absolute left-3 right-3 bottom-3 grid grid-cols-3 gap-2 [&>*]:h-[3.25rem]">
              <ActionButton onClick={done} tone="plain" icon="check">
                Done
              </ActionButton>
              <ActionButton onClick={onChoose} tone="plain" icon="image" disabled={disabled}>
                Photos
              </ActionButton>
              <ActionButton
                onClick={shutter}
                disabled={!camera.live || !camera.ready || disabled}
                tone="primary"
                icon="camera"
              >
                Take
              </ActionButton>
            </div>
          </div>

          {/* The batch so far, newest at the right: the last shot is checked
              without closing the camera. Pictures only, nothing to tap. */}
          {thumbs.length > 0 && (
            <div
              ref={strip}
              className="bulk-camera-square flex gap-1.5 overflow-x-auto mx-auto"
              aria-label={`${count} photos in this batch`}
            >
              {thumbs.map(({ id, url }, i) => (
                <img
                  key={url}
                  src={url}
                  alt=""
                  decoding="async"
                  data-blurry={id === blurryId ? 'true' : undefined}
                  className={`w-12 h-12 shrink-0 rounded-md object-cover ${
                    id === blurryId ? 'ring-2 ring-warn' : i === thumbs.length - 1 ? 'ring-2 ring-accent' : ''
                  }`}
                />
              ))}
            </div>
          )}
          {camera.live && camera.error && <p className="text-xs text-bad">{camera.error}</p>}
          {/* The last shot looks blurry. A hint: it is in the batch either
              way, and the next shot clears it. Taking another adds another,
              so the hint offers to take this one out first (review, 6 Dec):
              the strip's Undo brings it back. */}
          {camera.blurry && (
            <p className="bulk-camera-square mx-auto text-xs text-warn flex items-center gap-2 flex-wrap">
              <span role="status">Last photo looks blurry.</span>
              {blurryInBatch && onRemove ? (
                <button
                  onClick={() => {
                    onRemove(blurryId)
                    camera.dismissBlurry()
                  }}
                  className="min-h-11 px-3 rounded-lg bg-chip2 text-fg text-xs"
                >
                  Remove it
                </button>
              ) : null}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
