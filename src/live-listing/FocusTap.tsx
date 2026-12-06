import type { useCamera } from './useCamera'

type Camera = ReturnType<typeof useCamera>

/**
 * Tap the live preview to focus there, with a small ring where the tap
 * landed. Rendered only where the camera can actually be told where to focus
 * (Chrome on Android): an iPhone or iPad offers a web page no focus control,
 * so there it renders nothing and the preview looks and behaves as before.
 *
 * Not a button: it is a pointer shortcut on top of the picture, and the
 * shutter works the same without it. `className` places it, so it can stop
 * short of the button strip laid over a Studio square instead of sitting
 * under the buttons.
 */
export default function FocusTap({
  camera,
  className = 'absolute inset-0',
  ring = 56,
}: {
  camera: Camera
  className?: string
  /** Ring diameter in px: smaller in Classic's 112 px square. */
  ring?: number
}) {
  if (!camera.live || !camera.ready || !camera.focusable) return null
  const r = camera.focusRing
  return (
    <div
      aria-hidden="true"
      data-testid="focus-tap"
      className={className}
      onPointerDown={(e) => camera.focusAt(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
    >
      {r && (
        <span
          key={r.key}
          className="focus-ring pointer-events-none absolute rounded-full border-2 border-accent"
          style={{ left: `${r.x}%`, top: `${r.y}%`, width: ring, height: ring }}
        />
      )}
    </div>
  )
}
