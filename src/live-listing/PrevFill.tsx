import { flushSync } from 'react-dom'
import type { RefObject } from 'react'
import { COST_SYMBOL, costCurrencyOf, type CostCurrency } from '../lib/tiktok-rules'
import { offerRepeat } from './RepeatName'
import Icon from '../ui/Icon'

/**
 * "Use the previous one" for price, stock and cost (Brien, 9 Dec): "allow the
 * price field, stock field, and cost field to have a small icon that we can
 * press that will fill in the field with the previous variant listing data."
 *
 * The same idea, look and data source as "Same" on the Variant name box
 * (RepeatName.tsx): a chip inside the right end of the box, the whole box
 * height its tap target, shown only while the box is empty or holds the start
 * of the value it offers. The chip shows the value itself, so the operator
 * knows what a tap puts in before tapping.
 */

/** What the previous variation was listed with, as text the boxes take. */
export interface PrevDetails {
  identifier: string
  price: string
  stock: string
  /** '' when it had no cost. */
  cost: string
  /** The cost's currency, as the backend reads it (blank is SGD). */
  currency: CostCurrency
}

/** A variation's figures as the listing holds them: a draft, or a live row. */
export interface DetailsSource {
  identifier: string
  price?: string | number | null
  stock?: string | number | null
  cost?: string | number | null
  cost_currency?: string | null
}

const text = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v).trim())

export function detailsOf(x: DetailsSource): PrevDetails {
  const cost = text(x.cost)
  return {
    identifier: x.identifier,
    price: text(x.price),
    stock: text(x.stock),
    cost,
    currency: costCurrencyOf(x.cost_currency),
  }
}

/**
 * The variation the buttons copy, or null for none.
 *
 * As for "Same": the last one saved from this form in this session wins (it is
 * what the operator just did); before that, the newest on the listing.
 * `earlier` is oldest first. One variation, not a mix: when it had no cost,
 * there is no cost to copy, even if an older one had.
 */
export function previousDetails(session: PrevDetails | null, earlier: readonly PrevDetails[]): PrevDetails | null {
  if (session) return session
  return earlier.length ? earlier[earlier.length - 1]! : null
}

/** Shown while the box is empty or holds the start of `previous`, as "Same" is. */
export const offerFill = offerRepeat

/**
 * The cost button: as offerFill on the amount, and also when the amount
 * matches but the currency does not (a tap then copies the currency). Never
 * for a currency the picker does not offer: the amount would be saved in
 * another one.
 */
export function offerCostFill(
  prev: PrevDetails | null,
  typed: string,
  currency: CostCurrency,
  offered: readonly CostCurrency[],
): boolean {
  if (!prev?.cost || !offered.includes(prev.currency)) return false
  if (offerFill(prev.cost, typed)) return true
  return typed.trim() === prev.cost && currency !== prev.currency
}

/** "S$18.90", "US$2", as the cost chip and its spoken name say it. */
export const costHint = (p: PrevDetails) => `${COST_SYMBOL[p.currency]}${p.cost}`

/**
 * Right padding the box takes while the chip shows, so typing never runs
 * under it: the icon and the chip's own padding, and the figure at about
 * 0.45rem a character (text-xs, tabular). Once something is typed the chip
 * is the icon alone (see PrevFillButton), and the box gets its room back.
 */
export function fillPad(hint: string, typed = ''): string {
  return typed.trim() ? '2.75rem' : `${2.5 + hint.length * 0.45}rem`
}

/**
 * The button, laid over the right end of its box, like RepeatNameButton. A
 * tap fills the box, gives it the focus with the caret at the end, and saves
 * nothing. Editing the box is the undo.
 */
export function PrevFillButton({
  hint,
  label,
  input,
  onFill,
  tone,
  typed = '',
}: {
  /** The value as the chip shows it, e.g. "18.90" or "US$2". */
  hint: string
  /**
   * What the box holds. While it is empty the chip shows the figure; once
   * the start of it is typed, only the icon, so a narrow box (Studio's three
   * in a row on a phone) keeps room for the typing. The spoken name and the
   * tooltip still say the figure.
   */
  typed?: string
  /** The spoken name, e.g. "Use previous price S$18.90". */
  label: string
  input: RefObject<HTMLInputElement | null>
  onFill: () => void
  tone: 'studio' | 'classic'
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-prevfill
      // Keeps the focus (and a phone's keyboard) where it is while tapping.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        flushSync(onFill)
        const el = input.current
        if (!el) return
        el.focus()
        try {
          el.setSelectionRange(el.value.length, el.value.length)
        } catch {
          // Some input types refuse a selection; the fill itself has happened.
        }
      }}
      className="absolute inset-y-0 right-0 min-w-11 px-1 flex items-center justify-center"
    >
      <span
        className={
          tone === 'studio'
            ? 'inline-flex items-center gap-0.5 h-8 px-2 rounded-full bg-chip text-xs font-semibold text-fg2 tabular-nums whitespace-nowrap'
            : 'inline-flex items-center gap-0.5 h-7 px-1.5 rounded-md bg-chip text-xs font-medium text-muted tabular-nums whitespace-nowrap'
        }
      >
        <Icon name="repeat" size={13} />
        {typed.trim() ? null : hint}
      </span>
    </button>
  )
}
