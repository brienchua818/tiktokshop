import { flushSync } from 'react-dom'
import type { RefObject } from 'react'
import type { EarlierName } from '../wordpad/WordPad'
import { stripIdentifier } from '../wordpad/identifier'
import Icon from '../ui/Icon'

/**
 * "Same as the last one" for the single-variant form (Brien, 6 Dec): "a
 * button, without using even more screen space, that allows us to repeat the
 * description of the previous variation created."
 *
 * A run of one product in several colours is typed as the same words again
 * and again, with only the colour changed. The button lives inside the
 * Variant name box, in its right padding, so the form is exactly as tall as
 * before.
 */

/** A variation as this form saved it: its identifier, and the name typed. */
export interface SavedName {
  identifier: string
  name: string
}

/** One space between words, none at the ends. */
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * A name without the variation's own identifier: "OA27 220x270cm - Quilt" on
 * OA27 is "220x270cm - Quilt". Only that identifier goes, so a name that
 * starts with digits ("220x270cm") or another code ("E27 Lamp holder") keeps
 * them. With no identifier (a variation made in Seller Center) the name is
 * left as it is.
 */
export function bareName(name: string, identifier: string): string {
  return tidy(identifier.trim() ? stripIdentifier(name, identifier) : name)
}

/**
 * The name the button offers, or '' for none.
 *
 * The last variation saved from this form in this session wins: it is what
 * the operator just did. Before the first save, the newest variation on the
 * listing — `earlier` is oldest first (ListingDetail's earlierNames), so the
 * last one with a name. earlierNames leaves out variations with no
 * identifier (made in Seller Center), so those are never offered.
 */
export function previousName(session: SavedName | null, earlier: readonly EarlierName[]): string {
  const mine = session ? bareName(session.name, session.identifier) : ''
  if (mine) return mine
  for (let i = earlier.length - 1; i >= 0; i--) {
    const e = earlier[i]!
    const name = bareName(e.name, e.identifier)
    if (name) return name
  }
  return ''
}

/**
 * Shown only when there is a name to offer and the box is empty or holds the
 * start of that name. Once the box holds the whole name, or anything else
 * (" Blue" added after a tap, or words of their own), it stays hidden, so a
 * second tap can never wipe what the operator typed.
 */
export function offerRepeat(previous: string, typed: string): boolean {
  if (!previous) return false
  const now = tidy(typed).toLowerCase()
  const want = previous.toLowerCase()
  return now !== want && want.startsWith(now)
}

/** Right padding the box takes while the button shows, so typing never runs under it. */
export const REPEAT_PAD = '5rem'

/**
 * The button, laid over the right end of the box. The whole box height is the
 * tap target (52 px in Studio, 44 in Classic); the visible part is a small
 * chip. Tapping fills the box and leaves the cursor at the end, ready for a
 * colour, without saving or touching any other field.
 */
export function RepeatNameButton({
  name,
  input,
  onFill,
  tone,
}: {
  name: string
  /** The Variant name box, refocused after the fill. */
  input: RefObject<HTMLInputElement | null>
  onFill: (name: string) => void
  tone: 'studio' | 'classic'
}) {
  return (
    <button
      type="button"
      aria-label={`Repeat previous name: ${name}`}
      title={name}
      // Keeps the focus (and an iPhone's keyboard) on the box while tapping.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        // Rendered before the caret is placed, so it lands after the new text.
        flushSync(() => onFill(name))
        const el = input.current
        if (!el) return
        el.focus()
        try {
          el.setSelectionRange(el.value.length, el.value.length)
        } catch {
          // Some input types refuse a selection; the fill itself has happened.
        }
      }}
      className="absolute inset-y-0 right-0 min-w-11 px-1.5 flex items-center justify-center"
    >
      <span
        className={
          tone === 'studio'
            ? 'inline-flex items-center gap-1 h-8 px-2.5 rounded-full bg-chip text-xs font-semibold text-fg2'
            : 'inline-flex items-center gap-1 h-7 px-2 rounded-md bg-chip text-xs font-medium text-muted'
        }
      >
        <Icon name="repeat" size={14} />
        Same
      </span>
    </button>
  )
}
