import { useEffect } from 'react'
import { createPortal } from 'react-dom'

/**
 * A photo shown fit to the screen (Brien, 4 Dec 2026: "the image to become fit to
 * screen full size when I click on it"). Tap anywhere or the close button to go back.
 *
 * Rendered into <body> so a sheet's scroll box cannot clip it. Escape is caught in the
 * capture phase and stopped, so it closes this viewer and not the sheet underneath,
 * whose own Escape handler (useDismiss) listens on the same document.
 */
export default function PhotoViewer({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = previous
    }
  }, [onClose])

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Photo: ${alt}`}
      onClick={onClose}
      className="fixed inset-0 z-[60] bg-black flex items-center justify-center p-[env(safe-area-inset-top)_0_env(safe-area-inset-bottom)]"
    >
      <img src={src} alt={alt} className="max-w-full max-h-full w-auto h-auto object-contain select-none" draggable={false} />
      <button
        type="button"
        onClick={onClose}
        aria-label="Close photo"
        className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 min-h-11 min-w-11 rounded-full bg-chip2 text-fg inline-flex items-center justify-center text-xl"
      >
        ×
      </button>
    </div>,
    document.body,
  )
}
