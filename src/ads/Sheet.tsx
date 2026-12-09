import type { ReactNode } from 'react'
import Icon from '../ui/Icon'
import { useDismiss } from '../ui/useDismiss'

/**
 * The Ads tab's sheet: up from the bottom on a phone, centred on an iPad.
 * Closes on Escape and on the scrim, and locks the page behind it (useDismiss).
 * One shell for every sheet here, so they cannot drift apart.
 *
 * `footer` holds the sheet's action (and any reason it is refused). It sits
 * outside the scrolling body, pinned to the bottom, so on a short phone (an
 * iPhone SE) the button and its error are on screen without scrolling.
 */
export default function Sheet({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /**
   * The Live sheet: on an iPad (`tablet`, wide and tall) a wider panel for the
   * calendar and wheel side by side; on a phone on its side (`landscape-phone`)
   * a wider and taller panel, two columns, so the wheel fits on screen.
   */
  wide?: boolean
}) {
  useDismiss(onClose)
  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button className="absolute inset-0 bg-scrim" onClick={onClose} aria-label="Close" />
      <div
        className={`relative w-full sm:max-w-md ${wide ? 'tablet:max-w-[720px] landscape-phone:max-w-[760px] landscape-phone:max-h-[calc(100dvh-1rem)]' : ''} max-h-[88dvh] flex flex-col bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-2xl pt-3`}
        style={{ paddingLeft: 'max(0.75rem, env(safe-area-inset-left))', paddingRight: 'max(0.75rem, env(safe-area-inset-right))' }}
      >
        <div className="flex items-center gap-2 shrink-0">
          <h2 className="text-base font-semibold text-fg flex-1 min-w-0 truncate">{title}</h2>
          <button onClick={onClose} className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted" aria-label="Close">
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain space-y-3 pt-1 ${footer ? 'pb-3' : 'pb-[max(0.75rem,env(safe-area-inset-bottom))]'}`}>
          {children}
        </div>
        {footer && <div className="shrink-0 space-y-2 border-t border-hair pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>
  )
}
