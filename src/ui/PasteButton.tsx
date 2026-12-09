import { useState } from 'react'
import Icon from './Icon'

/**
 * A Paste button beside a text box (Brien, 9 Dec: "on mobile, I am not able
 * to long press and paste into this field").
 *
 * The phone's own long-press Paste is the first way in, and the CSS no longer
 * gets in its way (index.css, "Text boxes keep the phone's own long press").
 * But that menu is the phone's, not the app's: on iOS it is dismissed by the
 * page moving under the finger as the keyboard comes up, and some Android
 * keyboards only offer it from their own clipboard strip. One tap here reads
 * the clipboard with navigator.clipboard.readText(). iOS answers that with
 * its own small "Paste" bubble, which is the permission; Chrome asks once.
 *
 * A refusal, or a browser with no clipboard reading at all, is said in words
 * through onError, never thrown: the box is still there to type or long-press.
 */
export const PASTE_DENIED =
  'Paste was not allowed. Tap Paste again and choose Allow, or long-press the box and choose Paste.'
export const PASTE_UNSUPPORTED =
  'This browser cannot paste from a button. Long-press the box and choose Paste.'
export const PASTE_EMPTY = 'Nothing to paste: copy the text first.'

/** What readText gave, or the words to show instead. */
export async function readClipboard(): Promise<{ text: string } | { error: string }> {
  const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clip || typeof clip.readText !== 'function') return { error: PASTE_UNSUPPORTED }
  try {
    const text = (await clip.readText()) ?? ''
    if (!text.trim()) return { error: PASTE_EMPTY }
    return { text }
  } catch {
    return { error: PASTE_DENIED }
  }
}

export default function PasteButton({
  onPaste,
  onError,
  label = 'Paste',
  disabled = false,
}: {
  /** The clipboard's text, untouched; the caller trims or picks from it. */
  onPaste: (text: string) => void
  onError: (message: string) => void
  /** The accessible name, e.g. "Paste a listing ID". The button says Paste. */
  label?: string
  disabled?: boolean
}) {
  const [busy, setBusy] = useState(false)
  async function paste() {
    setBusy(true)
    try {
      const got = await readClipboard()
      if ('text' in got) onPaste(got.text)
      else onError(got.error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled || busy}
      // The box beside it keeps its keyboard: a press here must not blur it
      // first (that would drop the keyboard and bounce the sheet).
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation()
        void paste()
      }}
      className="shrink-0 min-h-11 min-w-11 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-raised text-xs font-medium text-fg2 hover:text-fg hover:border-accent/50 disabled:opacity-50 transition-colors"
    >
      <Icon name="paste" size={16} />
      <span>Paste</span>
    </button>
  )
}

/**
 * A TikTok listing ID out of whatever was copied: the bare number, or a
 * product link (shop.tiktok.com/view/product/1734906684322056174?...) or a
 * Seller Center page with the number in it. The longest run of 6+ digits;
 * otherwise the text trimmed, so the box's own check can say what is wrong.
 */
export function listingIdFrom(text: string): string {
  const runs = text.match(/\d{6,}/g)
  if (!runs) return text.trim()
  return runs.reduce((a, b) => (b.length > a.length ? b : a))
}
