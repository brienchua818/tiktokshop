import { useState } from 'react'

/**
 * Puts text on the clipboard. The clipboard API first; where it is missing or
 * refused (older iOS, no permission) the old way, a hidden textarea and
 * `execCommand('copy')`. True when either worked.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const t = document.createElement('textarea')
      t.value = text
      t.setAttribute('readonly', '')
      t.style.position = 'fixed'
      t.style.opacity = '0'
      document.body.appendChild(t)
      t.select()
      const ok = document.execCommand('copy')
      t.remove()
      return ok
    } catch {
      return false
    }
  }
}

/**
 * Copies an ID (Brien, 29 Nov on Live Listing; 9 Dec on Orders). For pasting
 * into Seller Center or a message without selecting a long number by hand.
 * Says "Copied" for a moment so a tap is seen to have worked.
 *
 * The tap stops here: the button sits inside rows whose own tap opens or ticks
 * them, and copying must do neither.
 *
 * `inline` is for an ID inside a line of text: the target is still 44px on a
 * phone, but negative margins keep it from making the line (and so the row)
 * any taller, and the word is drawn as a small chip so it reads as a button
 * among the dots and numbers around it.
 */
export default function CopyId({
  id,
  label = 'TikTok ID',
  inline = false,
  word: idle = 'Copy',
}: {
  id: string
  label?: string
  inline?: boolean
  /** The word on the button before it is pressed: "Copy ID", "Copy phone" where two sit together. */
  word?: string
}) {
  const [done, setDone] = useState(false)
  async function copy() {
    if (await copyText(id)) {
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    }
  }
  const word = done ? 'Copied' : idle
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        void copy()
      }}
      aria-label={done ? `Copied ${label} ${id}` : `Copy ${label} ${id}`}
      className={
        inline
          ? 'group shrink-0 min-h-11 min-w-11 -my-3.5 align-middle inline-flex items-center justify-center'
          : 'shrink-0 min-h-11 min-w-11 px-2.5 rounded-lg text-[11px] font-medium text-muted hover:text-fg hover:bg-chip2 inline-flex items-center justify-center'
      }
    >
      {inline ? (
        <span
          className={`ml-1.5 px-1.5 py-px rounded-md border text-[11px] font-medium leading-4 font-sans transition-colors ${
            done ? 'border-accent/50 text-accent' : 'border-line text-muted group-hover:text-fg group-hover:bg-chip2'
          }`}
        >
          {word}
        </span>
      ) : (
        word
      )}
    </button>
  )
}
