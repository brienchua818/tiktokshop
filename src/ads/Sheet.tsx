import type { ReactNode } from 'react'
import Icon from '../ui/Icon'
import { useDismiss } from '../ui/useDismiss'

/**
 * The Ads tab's sheet: up from the bottom on a phone, centred on an iPad.
 * Closes on Escape and on the scrim, and locks the page behind it (useDismiss).
 * One shell for every sheet here, so they cannot drift apart.
 */
export default function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useDismiss(onClose)
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button className="absolute inset-0 bg-scrim" onClick={onClose} aria-label="Close" />
      <div
        className="relative w-full sm:max-w-md max-h-[88dvh] overflow-y-auto overscroll-contain bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-3"
        style={{ paddingLeft: 'max(0.75rem, env(safe-area-inset-left))', paddingRight: 'max(0.75rem, env(safe-area-inset-right))' }}
      >
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-fg flex-1 min-w-0 truncate">{title}</h2>
          <button onClick={onClose} className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted" aria-label="Close">
            <Icon name="close" size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
