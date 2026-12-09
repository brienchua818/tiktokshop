import type { ReactNode } from 'react'
import Icon from '../ui/Icon'
import { useDismiss } from '../ui/useDismiss'

/**
 * The factory screens' sheet: from the bottom on a phone, centred on an iPad,
 * closes on Escape and on the scrim, locks the page behind it (useDismiss).
 * `full` is the trip editor's: the whole height on a phone, so sixteen
 * letter rows are a scroll, not a squeeze.
 */
export default function Sheet({
  title,
  onClose,
  closeDisabled = false,
  full = false,
  children,
  label,
}: {
  title: string
  onClose: () => void
  closeDisabled?: boolean
  full?: boolean
  children: ReactNode
  /** For the audit and screen readers: what this sheet is. */
  label?: string
}) {
  useDismiss(onClose)
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center" role="dialog" aria-label={label ?? title}>
      <button className="absolute inset-0 bg-scrim" onClick={onClose} disabled={closeDisabled} aria-label="Close" />
      <div
        className={`relative w-full sm:max-w-lg overflow-y-auto overflow-x-hidden bg-surface border-t sm:border border-line sm:rounded-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${
          // Full height on a phone reaches under the status bar (the app runs
          // edge to edge, viewport-fit=cover): the title and Close start below it.
          full
            ? 'h-[100dvh] pt-[max(0.75rem,env(safe-area-inset-top))] sm:pt-3 sm:h-auto sm:max-h-[90dvh] rounded-none'
            : 'max-h-[85dvh] rounded-t-2xl'
        }`}
      >
        <div className="flex items-center gap-2 mb-2.5">
          <h2 className="text-base font-semibold text-fg flex-1 min-w-0 break-words">{title}</h2>
          <button
            onClick={onClose}
            disabled={closeDisabled}
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted disabled:opacity-40 shrink-0"
            aria-label="Close"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
