import type { ReactNode } from 'react'
import Icon from '../ui/Icon'
import { useCamera } from './useCamera'
import FocusTap from './FocusTap'
import { useSkin } from '../lib/skin'

/**
 * The photo square and the four actions beside it (Classic), or laid over
 * it (Studio, see StudioPhotoBlock).
 *
 * The layout is the point: a 112 px preview on the left, and Camera, Voice,
 * Photos and AI name as four 52 px buttons filling the right half of the
 * screen — where a right thumb already rests. Before this the two AI actions
 * were stacked in a narrow column beside the photo and the whole block was
 * 420 px tall; it is now 292 px, which is what put the SKU queue back on
 * screen while adding a SKU.
 *
 * `voice` and `aiName` are passed in rather than built here because they are
 * the caller's business — one records audio and fills three fields, the other
 * needs the encoded photo.
 */
export default function PhotoBlock({
  preview,
  busy,
  onCapture,
  voice,
  aiName,
  identifier,
}: {
  preview: string | null
  busy: boolean
  onCapture: (blob: Blob) => void | Promise<void>
  voice: ReactNode
  aiName: ReactNode
  /** The SKU this photo will become, for Studio's "Next BRI38" pill. */
  identifier?: string
}) {
  const camera = useCamera(onCapture)
  // Studio puts the photo first and big (Brien, 29 Nov: the photo is what the
  // operator checks, and a 112 px square was too small to see it). Its layout
  // is a separate component, so Classic below keeps every class exactly as it
  // was.
  const studio = useSkin() === 'studio'
  if (studio) {
    return (
      <StudioPhotoBlock
        camera={camera}
        preview={preview}
        busy={busy}
        voice={voice}
        aiName={aiName}
        identifier={identifier}
      />
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2.5">
        {/* The square: live view while shooting, the photo once taken, an
            empty frame before that. Tapping it opens the camera too, so the
            obvious target works as well as the labelled button. */}
        {camera.live ? (
          <div className="w-28 shrink-0 space-y-1">
            <div className="relative">
              <video
                ref={camera.videoRef}
                playsInline
                muted
                autoPlay
                className="w-28 h-28 object-cover rounded-xl bg-black"
              />
              {/* Says why the square is black, rather than leaving it looking
                  broken for the second or so the camera takes to wake up. */}
              {!camera.ready && (
                <span className="absolute inset-0 flex items-center justify-center text-xs text-muted">
                  Starting…
                </span>
              )}
              {/* Tap to focus: Chrome on Android only, nothing on iOS. */}
              <FocusTap camera={camera} ring={32} />
            </div>
          </div>
        ) : preview ? (
          <button
            onClick={camera.start}
            className="w-28 h-28 shrink-0 relative rounded-xl overflow-hidden"
            aria-label="Retake photo"
          >
            <img src={preview} alt="Product" className="w-28 h-28 object-cover" />
            {busy && (
              <span className="absolute inset-0 flex items-center justify-center bg-scrim text-xs text-white">
                Uploading…
              </span>
            )}
            {/* A hint, never a block: the photo is already kept. On the photo,
                not a line under it, so the form below does not jump while
                the name is being typed; tapping the photo retakes it. */}
            {camera.blurry && (
              <span
                role="status"
                className="pointer-events-none absolute inset-x-0 bottom-0 px-1 py-0.5 bg-scrim text-[11px] leading-tight text-warn"
              >
                {BLURRY_HINT}
              </span>
            )}
          </button>
        ) : (
          <button
            onClick={camera.start}
            className="w-28 h-28 shrink-0 border border-dashed border-line3 rounded-xl flex items-center justify-center text-ghost hover:border-accent/50 hover:text-muted transition-colors"
            aria-label="Take a photo"
          >
            <Icon name="image" size={28} />
          </button>
        )}

        {/* Four buttons, two by two, filling the width beside the photo. While
            the camera is live the first two become Take and Cancel, in the
            same places — so the shutter is where the camera button was. */}
        <div className="grid grid-cols-2 gap-2 flex-1 min-w-0 [&>*]:min-h-13">
          {camera.live ? (
            <>
              <ActionButton
                onClick={() => void camera.shoot()}
                disabled={!camera.ready || camera.busy}
                tone="primary"
                icon="camera"
              >
                {camera.busy ? HOLD_STILL : 'Take'}
              </ActionButton>
              <ActionButton onClick={camera.stop} tone="plain" icon="close">
                Cancel
              </ActionButton>
            </>
          ) : (
            <>
              <ActionButton onClick={camera.start} tone="primary" icon="camera">
                Camera
              </ActionButton>
              {voice}
            </>
          )}
          <ActionButton
            onClick={() => camera.fileRef.current?.click()}
            tone="plain"
            icon="image"
          >
            Photos
          </ActionButton>
          {aiName}
        </div>
      </div>

      <LibraryInput camera={camera} />

      {camera.error && <p className="text-xs text-bad">{camera.error}</p>}
    </div>
  )
}

/** The blurry-shot hint, one wording everywhere (useCamera's `blurry`). */
export const BLURRY_HINT = 'Looks blurry — retake?'
/** Take's label while a full photo is being taken (it can take a second). */
export const HOLD_STILL = 'Hold still…'

type Camera = ReturnType<typeof useCamera>

/**
 * The photo library input, shared by both layouts.
 *
 * No `capture` attribute, on purpose. `capture` tells the phone to skip the
 * library and open the camera, and iOS obeys it — so "Photos" opened the
 * camera on every iPhone (Brien, 17 Oct). The Camera button is the in-app live
 * camera and never used this input, so nothing is lost: an iPhone now offers
 * its own menu with Photo Library first, and Android opens its picker.
 */
function LibraryInput({ camera }: { camera: Camera }) {
  return (
    <input
      ref={camera.fileRef}
      type="file"
      accept="image/*"
      hidden
      data-testid="photo-library-input"
      onChange={(e) => {
        void camera.fromFile(e.target.files?.[0])
        e.target.value = ''
      }}
    />
  )
}

/**
 * Studio: one big square with the four actions laid over its bottom edge.
 *
 * Brien, 29 Nov: "the photo taken should be a square… the camera, voice,
 * photo, ai name buttons could appear as an overlay button over the taken
 * photo… allow the photo to be big, be square, and not take up more screen
 * space". Square because TikTok's photo is square (toSquareJpeg), so what is
 * on screen is exactly what buyers get — a 16:9 preview showed edges that
 * were then cropped away. The buttons ride on the photo rather than under it,
 * so the photo is the full width of the column and costs no extra height.
 *
 * The tap-to-shoot area stops above the button strip instead of sitting under
 * it: two controls stacked on the same pixels is a mis-tap waiting to happen,
 * and the audit counts it as an overlap.
 */
function StudioPhotoBlock({
  camera,
  preview,
  busy,
  voice,
  aiName,
  identifier,
}: {
  camera: Camera
  preview: string | null
  busy: boolean
  voice: ReactNode
  aiName: ReactNode
  identifier?: string | undefined
}) {
  // Above the 52 px button strip and its 12 px margin, with 8 px to spare.
  const tapArea = 'absolute inset-x-0 top-0 bottom-[4.5rem]'
  return (
    <div className="space-y-2">
      {/* `studio-photo-square`: beside the list on a landscape iPad the
          square is capped by the screen's height, so the fields and List fit
          under it without scrolling (index.css, Studio iPad, 30 Nov). */}
      <div
        className={`studio-photo-square relative w-full aspect-square overflow-hidden rounded-[28px] border bg-sunken ${
          preview || camera.live ? 'border-line2' : 'border-dashed border-line3'
        }`}
      >
        {camera.live ? (
          <>
            <video
              ref={camera.videoRef}
              playsInline
              muted
              autoPlay
              className="absolute inset-0 w-full h-full object-cover bg-black"
            />
            {/* Says why the square is black, rather than leaving it looking
                broken for the second or so the camera takes to wake up. */}
            {!camera.ready && (
              <span className={`${tapArea} flex items-center justify-center text-xs text-white/80`}>
                Starting…
              </span>
            )}
            {/* Tap to focus, above the button strip (Chrome on Android). */}
            <FocusTap camera={camera} className={tapArea} />
          </>
        ) : preview ? (
          <>
            <img src={preview} alt="Product" className="absolute inset-0 w-full h-full object-cover" />
            <button onClick={camera.start} className={tapArea} aria-label="Retake photo">
              {busy && (
                <span className="absolute inset-0 flex items-center justify-center bg-scrim text-xs text-white">
                  Uploading…
                </span>
              )}
            </button>
          </>
        ) : (
          // Tapping the empty square opens the camera too, so the obvious
          // target works as well as the labelled button.
          <button
            onClick={camera.start}
            className={`${tapArea} flex flex-col items-center justify-center gap-2 text-ghost hover:text-muted transition-colors`}
            aria-label="Take a photo"
          >
            <Icon name="image" size={32} />
            <span className="text-sm">Tap to take a photo</span>
          </button>
        )}

        {/* Which SKU this photo becomes, where the eye already is. Not a
            control: taps go through it to the square underneath. */}
        {identifier && (
          <span className="pointer-events-none absolute top-3 left-3 h-[30px] px-3 rounded-full bg-ink/80 border border-line3 font-mono text-xs flex items-center gap-1.5">
            <span className="text-muted">Next</span>
            <span className="text-identifier font-semibold">{identifier}</span>
          </span>
        )}

        {/* The shot looks blurry (capture/sharpness.ts). A hint over the
            photo, where the eye is; Retake is right below it. Not a control. */}
        {camera.blurry && preview && !camera.live && (
          <span
            role="status"
            className="pointer-events-none absolute top-3 right-3 h-[30px] px-3 rounded-full bg-ink/80 border border-warn-line text-xs text-warn whitespace-nowrap flex items-center"
          >
            {BLURRY_HINT}
          </span>
        )}

        {/* The four, along the bottom edge, in Brien's order (29 Nov): Voice,
            AI name, Photos, Camera — Camera at the right, under the thumb.
            While the camera is live, Voice's place becomes Cancel and
            Camera's becomes Take, so the shutter is where the camera button
            was. With a photo, Camera reads Retake: that is what it does now. */}
        <div className="absolute left-3 right-3 bottom-3 grid grid-cols-4 gap-2 [&>*]:h-[3.25rem]">
          {camera.live ? (
            <ActionButton onClick={camera.stop} tone="plain" icon="close">
              Cancel
            </ActionButton>
          ) : (
            voice
          )}
          {aiName}
          <ActionButton onClick={() => camera.fileRef.current?.click()} tone="plain" icon="image">
            Photos
          </ActionButton>
          {camera.live ? (
            <ActionButton
              onClick={() => void camera.shoot()}
              disabled={!camera.ready || camera.busy}
              tone="primary"
              icon="camera"
            >
              {camera.busy ? HOLD_STILL : 'Take'}
            </ActionButton>
          ) : (
            <ActionButton onClick={camera.start} tone={preview ? 'plain' : 'primary'} icon="camera">
              {preview ? 'Retake' : 'Camera'}
            </ActionButton>
          )}
        </div>
      </div>

      <LibraryInput camera={camera} />

      {camera.error && <p className="text-xs text-bad">{camera.error}</p>}
    </div>
  )
}

/**
 * One of the four. Exported so Voice and AI name look identical to Camera and
 * Photos — four buttons that differ in colour would read as four kinds of
 * thing, when they are all "give this SKU its details".
 */
export function ActionButton({
  onClick,
  disabled = false,
  tone,
  icon,
  children,
}: {
  onClick: () => void
  disabled?: boolean
  tone: 'primary' | 'voice' | 'plain' | 'stop'
  icon: 'camera' | 'mic' | 'image' | 'sparkle' | 'close' | 'check'
  children: ReactNode
}) {
  const studio = useSkin() === 'studio'
  const tones = {
    primary: 'bg-accent hover:bg-accent-hover text-white border-accent',
    voice: 'bg-voice hover:bg-voice-hover text-white border-voice',
    plain: 'bg-sunken hover:border-accent/40 text-fg2 border-line',
    // Recording. Red because it is the one button here that is mid-action and
    // needs to be found without looking.
    stop: 'bg-bad-solid hover:bg-bad-solid-hover text-white border-bad-solid',
  }
  // Studio's buttons sit on the photo, so the plain ones are translucent dark
  // pills that read on any picture (29 Nov). Camera stays the one lime
  // action, Voice keeps its purple and Stop its red, so the three kinds still
  // tell apart at a glance.
  const studioTones = {
    primary: 'bg-accent hover:bg-accent-hover text-white',
    voice: 'bg-voice hover:bg-voice-hover text-white',
    plain: 'bg-black/70 hover:bg-black/80 backdrop-blur-md text-white',
    stop: 'bg-bad-solid hover:bg-bad-solid-hover text-white',
  }
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={
        studio
          ? `rounded-[16px] flex flex-col items-center justify-center gap-0.5 px-1 min-w-0 text-[12px] leading-tight font-semibold disabled:opacity-40 transition-colors ${studioTones[tone]}`
          : `rounded-xl border flex items-center justify-center gap-1.5 text-sm font-medium disabled:opacity-40 transition-colors ${tones[tone]}`
      }
    >
      <Icon name={icon} size={20} />
      {children}
    </button>
  )
}
