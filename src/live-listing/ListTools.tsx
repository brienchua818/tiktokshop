import { useEffect } from 'react'
import type { Listing } from '../types'
import Icon from '../ui/Icon'
import { useDismiss } from '../ui/useDismiss'
import { SORTS, sortLabel, type SortMode } from './listOrder'

/**
 * The Live Listing list's tools (Brien, 9 Dec): sort, Arrange, Select, the bar
 * that acts on a selection, the one question before hiding several, and the
 * Undo afterwards. The rows themselves are ListingRow.
 */

const chip =
  'min-h-11 px-3 inline-flex items-center gap-1.5 rounded-lg border border-line2 bg-raised text-xs text-fg2 hover:text-fg hover:border-line3 disabled:opacity-50 whitespace-nowrap'

/** Sort · Arrange · Select, above the list. */
export function ListToolbar({
  sort,
  onSort,
  onArrange,
  onSelect,
  disabled,
}: {
  sort: SortMode
  onSort: () => void
  onArrange: () => void
  onSelect: () => void
  disabled: boolean
}) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <button type="button" onClick={onSort} disabled={disabled} aria-label={`Sort: ${sortLabel(sort)}`} className={`${chip} min-w-0`}>
        <Icon name="sort" size={16} />
        <span className="truncate">{sortLabel(sort)}</span>
        <Icon name="chevron-down" size={14} className="text-faint" />
      </button>
      <span className="flex-1" />
      <button type="button" onClick={onArrange} disabled={disabled} className={chip}>
        <Icon name="grip" size={16} />
        Arrange
      </button>
      <button type="button" onClick={onSelect} disabled={disabled} className={chip}>
        <Icon name="check" size={16} />
        Select
      </button>
    </div>
  )
}

/** What replaces the toolbar while arranging: how it works, and Done. */
export function ArrangeHeader({ onDone }: { onDone: () => void }) {
  return (
    <div className="flex items-center gap-2 min-w-0 rounded-xl border border-accent/40 bg-raised px-3 py-1">
      <p className="flex-1 min-w-0 text-xs text-fg2 leading-snug">
        Drag <Icon name="grip" size={14} className="inline-block align-[-2px] text-faint" /> or use the arrows.{' '}
        <span className="text-muted" data-testid="arrange-local">Only on this phone — everyone can arrange their own.</span>
      </p>
      <button
        type="button"
        onClick={onDone}
        className="shrink-0 min-h-11 px-4 rounded-lg bg-accent hover:bg-accent-hover text-sm font-medium text-white"
      >
        Done
      </button>
    </div>
  )
}

/** The sort choices: a sheet on a phone, a centred card on an iPad. */
export function SortSheet({
  sort,
  onPick,
  onClose,
}: {
  sort: SortMode
  onPick: (mode: SortMode) => void
  onClose: () => void
}) {
  useDismiss(onClose)
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-scrim px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-0"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sort the list"
        className="w-full max-w-sm bg-surface border border-line2 rounded-2xl p-2"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-3 pt-1">
          <p className="flex-1 text-sm font-semibold text-fg">Sort the list</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted hover:text-fg"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <p className="px-3 pb-2 text-xs text-faint" data-testid="sort-local">Only on this phone — everyone can sort their own.</p>
        <ul>
          {SORTS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                aria-pressed={s.id === sort}
                onClick={() => onPick(s.id)}
                className={`w-full min-h-12 flex items-center gap-3 px-3 py-2 rounded-xl text-left ${
                  s.id === sort ? 'bg-raised' : 'hover:bg-raised'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-fg">{s.label}</span>
                  <span className="block text-xs text-faint">{s.hint}</span>
                </span>
                <span className={`w-5 shrink-0 ${s.id === sort ? 'text-accent' : 'text-transparent'}`}>
                  <Icon name="check" size={18} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/**
 * Fixed at the bottom while selecting: above the tab bar on a phone, floating
 * on an iPad. The screen reserves its height (see BAR_SPACER).
 */
export function SelectionBar({
  count,
  allSelected,
  onAll,
  onHide,
  onCancel,
  busy,
}: {
  count: number
  allSelected: boolean
  onAll: () => void
  onHide: () => void
  onCancel: () => void
  busy: boolean
}) {
  return (
    <div
      className="fixed left-0 right-0 z-30 px-3 md:px-4 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] md:bottom-[calc(1rem+env(safe-area-inset-bottom))]"
      data-testid="selection-bar"
    >
      <div className="max-w-5xl md:max-w-xl mx-auto flex items-center gap-1.5 bg-surface border border-line2 md:border-line3 rounded-xl md:rounded-2xl px-1.5 py-1.5 shadow-lg">
        <button
          type="button"
          onClick={onAll}
          aria-pressed={allSelected}
          aria-label={allSelected ? 'Clear the selection' : 'Select all shown'}
          className="shrink-0 min-h-11 px-2.5 rounded-lg text-xs text-fg2 hover:text-fg hover:bg-raised whitespace-nowrap"
        >
          {allSelected ? 'Clear' : 'Select all'}
        </button>
        <p className="flex-1 min-w-0 text-sm text-fg font-medium truncate tabular-nums" aria-live="polite">
          {count} selected
        </p>
        <button
          type="button"
          onClick={onCancel}
          className="shrink-0 min-h-11 px-3 rounded-lg border border-line3 text-sm text-fg"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onHide}
          disabled={count === 0 || busy}
          className="shrink-0 min-h-11 px-4 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-40 text-sm font-medium text-white"
        >
          Hide
        </button>
      </div>
    </div>
  )
}

/** Height kept free at the end of the list while a bottom bar is up, on every width. */
export function BarSpace() {
  return <div className="h-20 shrink-0" aria-hidden />
}

/** One question before hiding several (not a deletion, so no red). */
export function HideManyDialog({
  listings,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  listings: Listing[]
  busy: boolean
  error: string
  onCancel: () => void
  onConfirm: () => void
}) {
  useDismiss(busy ? () => {} : onCancel)
  const n = listings.length
  const names = listings.slice(0, 3).map((l) => l.product_name || l.listing_id)
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-scrim px-4 pb-6 sm:pb-0"
      onClick={busy ? undefined : onCancel}
    >
      <div
        className="w-full max-w-sm bg-surface border border-line2 rounded-2xl p-5 space-y-3"
        role="dialog"
        aria-modal="true"
        aria-label={`Hide ${n} listings`}
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-sm font-semibold text-fg">
          Hide {n} listing{n === 1 ? '' : 's'} from this list? They stay on TikTok.
        </p>
        <ul className="text-xs text-muted -mt-1 space-y-0.5">
          {names.map((name, i) => (
            <li key={i} className="truncate">{name}</li>
          ))}
          {n > names.length && <li className="text-faint">and {n - names.length} more</li>}
        </ul>
        <ul className="text-xs text-fg2 space-y-1.5 list-disc pl-4">
          <li>The products stay on TikTok, and buyers can still buy them.</li>
          <li>Their orders and exports are not affected.</li>
          <li>Hidden for everyone using the app. Undo, or put any back from Removed.</li>
        </ul>
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        <div className="flex gap-2 pt-1">
          <button
            onClick={onCancel}
            disabled={busy}
            className="flex-1 min-h-11 rounded-lg border border-line3 text-sm text-fg"
          >
            Keep them
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className="flex-1 min-h-11 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-sm text-white font-medium"
          >
            {busy ? 'Hiding…' : `Hide ${n}`}
          </button>
        </div>
      </div>
    </div>
  )
}

/** How long the Undo stays up. */
export const UNDO_MS = 10_000

/**
 * "5 hidden · Undo", above the tab bar (and above the selection bar, when
 * that is still up for listings that could not be hidden). Goes by itself.
 */
export function UndoToast({
  text,
  detail,
  onUndo,
  onClose,
  busy,
  raised,
}: {
  text: string
  detail: string
  onUndo: (() => void) | null
  onClose: () => void
  busy: boolean
  /** The selection bar is up too: sit above it. */
  raised: boolean
}) {
  useEffect(() => {
    if (busy) return
    const t = window.setTimeout(onClose, UNDO_MS)
    return () => window.clearTimeout(t)
  }, [busy, onClose])
  return (
    <div
      className={`fixed left-0 right-0 z-30 px-3 md:px-4 ${
        raised
          ? 'bottom-[calc(8rem+env(safe-area-inset-bottom))] md:bottom-[calc(5.5rem+env(safe-area-inset-bottom))]'
          : 'bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-[calc(1rem+env(safe-area-inset-bottom))]'
      }`}
      data-testid="undo-toast"
    >
      <div
        role="status"
        className="max-w-5xl md:max-w-xl mx-auto flex items-center gap-2 bg-surface border border-line3 text-fg rounded-xl pl-4 pr-1.5 py-1.5 shadow-lg"
      >
        <div className="flex-1 min-w-0 py-1">
          <p className="text-sm font-medium truncate">{text}</p>
          {detail && <p className="text-xs text-muted line-clamp-2">{detail}</p>}
        </div>
        {onUndo && (
          <button
            type="button"
            onClick={onUndo}
            disabled={busy}
            className="shrink-0 min-h-11 px-4 rounded-lg bg-accent hover:bg-accent-hover text-sm font-semibold text-white disabled:opacity-60"
          >
            {busy ? 'Undoing…' : 'Undo'}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label="Dismiss"
          className="shrink-0 min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-muted hover:text-fg"
        >
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  )
}
