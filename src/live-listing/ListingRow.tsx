import { memo, useRef } from 'react'
import type { Listing } from '../types'
import Icon from '../ui/Icon'
import CopyId from '../ui/CopyId'

/**
 * One row of the Live Listing list, in each of its three modes (9 Dec):
 *
 *  - `open`: as it always was. A tap opens the listing; × removes it from the
 *    list. A long press (touch) starts selecting, with this row selected.
 *  - `select`: a tick box on the left; a tap anywhere ticks or unticks.
 *  - `arrange`: a drag handle on the left, and Move to top / up / down on the
 *    right for anyone who cannot or would rather not drag. A tap does nothing.
 *
 * One component for every mode, so the three cannot drift apart ("One row,
 * one component", CLAUDE.md). Memoised: the list re-renders on every tick and
 * every save, and only the rows whose props changed should redraw.
 */
export type RowMode = 'open' | 'select' | 'arrange'

/** How long a finger must rest on a row before it starts selecting. */
export const LONG_PRESS_MS = 500
const SLOP_PX = 10

export interface RowActions {
  open: (listing: Listing) => void
  askHide: (listing: Listing) => void
  toggle: (id: string) => void
  longPress: (id: string) => void
  dragStart: (e: React.PointerEvent<HTMLElement>, id: string) => void
  move: (id: string, to: 'top' | 'up' | 'down') => void
}

function ListingRow({
  listing,
  mode,
  studio,
  selected,
  busy,
  first,
  last,
  figure,
  actions,
}: {
  listing: Listing
  mode: RowMode
  studio: boolean
  selected: boolean
  busy: boolean
  first: boolean
  last: boolean
  /** A figure for the current sort ("12 sold", "3 of 9 low"), or ''. */
  figure: string
  actions: RowActions
}) {
  const name = listing.product_name || listing.listing_id
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null)

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer)
  }

  const body = (
    <>
      {studio ? (
        <>
          <span className={`block text-base text-fg font-semibold leading-snug ${mode === 'arrange' ? 'line-clamp-2 break-words' : ''}`}>
            {name}
          </span>
          {listing.supplier && <span className="block text-[13px] text-muted mt-0.5 truncate">{listing.supplier}</span>}
        </>
      ) : (
        <>
          {listing.product_name ? (
            <span className={`block text-sm text-fg font-medium mt-0.5 ${mode === 'arrange' ? 'line-clamp-2 break-words' : ''}`}>
              {listing.product_name}
            </span>
          ) : (
            <span className="sr-only">Open {listing.listing_id}</span>
          )}
          {listing.supplier && <span className="block text-xs text-faint mt-0.5 truncate">{listing.supplier}</span>}
        </>
      )}
    </>
  )

  const idLine = studio ? (
    <div className="flex items-center gap-2 mt-1 min-w-0">
      <p className="text-[11px] font-mono text-faint truncate">TikTok ID {listing.listing_id}</p>
      {mode === 'open' && <CopyId id={listing.listing_id} />}
    </div>
  ) : (
    <div className="flex items-center gap-2 min-w-0">
      <p className="text-xs font-mono text-ref truncate">{listing.listing_id}</p>
      {mode === 'open' && <CopyId id={listing.listing_id} />}
    </div>
  )

  const figureLine = figure ? (
    <p className={`${studio ? 'text-[12px]' : 'text-[11px]'} text-muted mt-0.5 tabular-nums`} data-testid="row-figure">
      {figure}
    </p>
  ) : null

  const moveButton = (to: 'top' | 'up' | 'down', icon: 'to-top' | 'arrow-up' | 'arrow-down', label: string, disabled: boolean) => (
    <button
      type="button"
      onClick={() => actions.move(listing.listing_id, to)}
      disabled={disabled || busy}
      aria-label={`${label}: ${name}`}
      className="w-11 min-h-11 shrink-0 flex items-center justify-center text-muted hover:text-fg disabled:opacity-30"
    >
      <Icon name={icon} size={18} />
    </button>
  )

  return (
    <li
      data-arrange-id={listing.listing_id}
      className={`flex items-stretch bg-raised border rounded-xl transition-colors ${
        selected ? 'border-accent' : 'border-line2 hover:border-accent/50'
      } ${mode === 'open' ? '' : 'select-none [-webkit-touch-callout:none]'}`}
    >
      {mode === 'select' && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${name}`}
          onClick={() => actions.toggle(listing.listing_id)}
          className="w-12 shrink-0 min-h-11 flex items-center justify-center"
        >
          <span
            className={`w-6 h-6 rounded-md border-2 flex items-center justify-center ${
              selected ? 'bg-accent border-accent text-white' : 'border-line3 text-transparent'
            }`}
          >
            <Icon name="check" size={16} />
          </span>
        </button>
      )}
      {mode === 'arrange' && (
        // The drag handle. Not a button: dragging is the pointer's way, and the
        // Move buttons beside it are the way for a keyboard or a screen reader,
        // so this is hidden from those rather than being a control that does
        // nothing when pressed.
        <div
          aria-hidden="true"
          data-drag-handle
          onPointerDown={(e) => actions.dragStart(e, listing.listing_id)}
          // Inline, not the `touch-none` class: index.css gives every element
          // `touch-action: manipulation` unlayered, which beats any Tailwind
          // utility. With it the browser took a drag on the handle as a page
          // scroll and cancelled the pointer, so no row could be dragged by
          // touch on a phone or iPad.
          style={{ touchAction: 'none' }}
          className="w-11 shrink-0 min-h-11 flex items-center justify-center text-faint cursor-grab active:cursor-grabbing"
        >
          <Icon name="grip" size={20} />
        </div>
      )}
      {/* The whole card opens the listing (or ticks it): a tap anywhere bubbles
          to this div, the name is the real button for keyboards and screen
          readers, and only Copy stops the tap. */}
      <div
        onClick={() => {
          if (press.current?.fired) {
            // The long press already acted; this is its finger lifting. The
            // page swallows that click (LiveListing, afterLongPress), whichever
            // row it lands on; this is the same guard for this row.
            press.current = null
            return
          }
          if (mode === 'open') actions.open(listing)
          else if (mode === 'select') actions.toggle(listing.listing_id)
        }}
        onPointerDown={(e) => {
          if (mode !== 'open' || e.pointerType !== 'touch') return
          cancelPress()
          const at = { timer: 0, x: e.clientX, y: e.clientY, fired: false }
          at.timer = window.setTimeout(() => {
            at.fired = true
            actions.longPress(listing.listing_id)
          }, LONG_PRESS_MS)
          press.current = at
        }}
        onPointerMove={(e) => {
          const p = press.current
          if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP_PX) {
            cancelPress()
            press.current = null
          }
        }}
        onPointerUp={() => {
          const p = press.current
          if (!p) return
          if (!p.fired) {
            cancelPress()
            press.current = null
          } else {
            // The click that follows a long press is swallowed above; if the
            // browser sends none, the next real tap must not be.
            window.setTimeout(() => {
              if (press.current === p) press.current = null
            }, 400)
          }
        }}
        onPointerCancel={() => {
          cancelPress()
          press.current = null
        }}
        // Android's long-press menu, and iOS's, would cover the row.
        onContextMenu={(e) => {
          if (mode !== 'open' || press.current) e.preventDefault()
        }}
        className={`flex-1 min-w-0 text-left ${mode === 'select' ? 'pl-1 pr-4' : mode === 'arrange' ? 'pl-1 pr-2' : 'px-4'} py-3 ${
          mode === 'arrange' ? '' : 'cursor-pointer'
        }`}
      >
        {studio ? (
          <>
            {mode === 'arrange' ? <div className="min-w-0">{body}</div> : (
              <button type="button" tabIndex={mode === 'open' ? 0 : -1} className="block w-full text-left">
                {body}
              </button>
            )}
            {figureLine}
            {mode !== 'arrange' && idLine}
          </>
        ) : (
          <>
            {mode !== 'arrange' && idLine}
            {mode === 'arrange' ? <div className="min-w-0">{body}</div> : (
              <button type="button" tabIndex={mode === 'open' ? 0 : -1} className="block w-full text-left">
                {body}
              </button>
            )}
            {figureLine}
          </>
        )}
      </div>
      {mode === 'open' && (
        <button
          onClick={() => actions.askHide(listing)}
          disabled={busy}
          aria-label={`Remove ${name} from this list`}
          className={`shrink-0 ${studio ? 'w-16 flex-col gap-0.5 text-[11px]' : 'w-12'} min-h-11 flex items-center justify-center text-faint hover:text-fg border-l border-line2 disabled:opacity-50`}
        >
          <Icon name="close" />
          {studio && <span>Hide</span>}
        </button>
      )}
      {mode === 'arrange' && (
        <div className="shrink-0 flex items-center border-l border-line2">
          {moveButton('top', 'to-top', 'Move to top', first)}
          {moveButton('up', 'arrow-up', 'Move up', first)}
          {moveButton('down', 'arrow-down', 'Move down', last)}
        </div>
      )}
    </li>
  )
}

export default memo(ListingRow)
