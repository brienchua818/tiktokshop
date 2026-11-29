import type { ReactNode } from 'react'
import Icon from '../ui/Icon'
import { useCamera } from './useCamera'
import { useSkin } from '../lib/skin'

/**
 * The photo square and the four actions beside it.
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
}: {
  preview: string | null
  busy: boolean
  onCapture: (blob: Blob) => void | Promise<void>
  voice: ReactNode
  aiName: ReactNode
}) {
  const camera = useCamera(onCapture)
  // Studio puts the photo first and big (Brien, 29 Nov: the photo is what the
  // operator checks, and a 112 px square was too small to see it). Classic
  // keeps every class below exactly as it was.
  const studio = useSkin() === 'studio'

  return (
    <div className="space-y-2">
      <div className={studio ? 'space-y-2' : 'flex gap-2.5'}>
        {/* The square: live view while shooting, the photo once taken, an
            empty frame before that. Tapping it opens the camera too, so the
            obvious target works as well as the labelled button. */}
        {camera.live ? (
          <div className={studio ? 'w-full space-y-1' : 'w-28 shrink-0 space-y-1'}>
            <div className="relative">
              <video
                ref={camera.videoRef}
                playsInline
                muted
                autoPlay
                className={studio ? 'w-full h-64 md:h-72 object-cover rounded-2xl bg-black' : 'w-28 h-28 object-cover rounded-xl bg-black'}
              />
              {/* Says why the square is black, rather than leaving it looking
                  broken for the second or so the camera takes to wake up. */}
              {!camera.ready && (
                <span className="absolute inset-0 flex items-center justify-center text-xs text-muted">
                  Starting…
                </span>
              )}
            </div>
          </div>
        ) : preview ? (
          <button
            onClick={camera.start}
            className={studio ? 'w-full h-64 md:h-72 relative rounded-2xl overflow-hidden bg-black' : 'w-28 h-28 shrink-0 relative rounded-xl overflow-hidden'}
            aria-label="Retake photo"
          >
            <img src={preview} alt="Product" className={studio ? 'w-full h-full object-cover' : 'w-28 h-28 object-cover'} />
            {studio && !busy && (
              <span className="absolute bottom-2 right-2 rounded-full bg-black/65 px-2.5 py-1 text-xs text-white">
                Tap to retake
              </span>
            )}
            {busy && (
              <span className="absolute inset-0 flex items-center justify-center bg-scrim text-xs text-white">
                Uploading…
              </span>
            )}
          </button>
        ) : (
          <button
            onClick={camera.start}
            className={
              studio
                ? 'w-full h-40 md:h-56 border border-dashed border-line3 rounded-2xl flex flex-col items-center justify-center gap-2 text-ghost hover:border-accent/50 hover:text-muted transition-colors'
                : 'w-28 h-28 shrink-0 border border-dashed border-line3 rounded-xl flex items-center justify-center text-ghost hover:border-accent/50 hover:text-muted transition-colors'
            }
            aria-label="Take a photo"
          >
            <Icon name="image" size={studio ? 32 : 28} />
            {studio && <span className="text-sm">Tap to take a photo</span>}
          </button>
        )}

        {/* Four buttons, two by two, filling the width beside the photo. While
            the camera is live the first two become Take and Cancel, in the
            same places — so the shutter is where the camera button was. */}
        <div className={studio ? 'grid grid-cols-4 gap-2 [&>*]:min-h-14' : 'grid grid-cols-2 gap-2 flex-1 min-w-0 [&>*]:min-h-13'}>
          {camera.live ? (
            <>
              <ActionButton onClick={() => void camera.shoot()} disabled={!camera.ready} tone="primary" icon="camera">
                Take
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

      {/*
        No `capture` attribute, on purpose. `capture` tells the phone to skip
        the library and open the camera, and iOS obeys it — so "Photos" opened
        the camera on every iPhone (Brien, 17 Oct). The Camera button is the
        in-app live camera and never used this input, so nothing is lost: an
        iPhone now offers its own menu with Photo Library first, and Android
        opens its picker.
      */}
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
  icon: 'camera' | 'mic' | 'image' | 'sparkle' | 'close'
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
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={
        studio
          ? `rounded-xl border flex flex-col items-center justify-center gap-1 px-1 text-[13px] leading-tight font-medium disabled:opacity-40 transition-colors ${tones[tone]}`
          : `rounded-xl border flex items-center justify-center gap-1.5 text-sm font-medium disabled:opacity-40 transition-colors ${tones[tone]}`
      }
    >
      <Icon name={icon} size={20} />
      {children}
    </button>
  )
}
