import { useEffect, useState } from 'react'
import { usePageVisible } from '../hooks/usePageVisible'

/**
 * How long ago TikTok was last read, as an age rather than a clock time.
 *
 * "checked 14:02" asks the reader to know what time it is now, mid-broadcast;
 * "checked 2 min ago" does not. Counted from when the answer reached this
 * phone, on this phone's clock — the backend's `checked_at` is on Google's,
 * and the two need not agree. It turns to the warning colour once it is older
 * than two polls, which means reads have stopped landing.
 */
export function CheckedAge({
  at,
  warnAfterMs,
  short,
  title,
  word = 'checked',
}: {
  at: number
  warnAfterMs: number
  /** Without "checked", for when the two tabs share the strip. */
  short: boolean
  title: string
  /** The word before the age: Studio says "updated 20 s ago", as in its design. */
  word?: string
}) {
  const visible = usePageVisible()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!visible) return
    setNow(Date.now())
    // An interval is fine here, unlike for the reads: this only redraws a
    // label, so a late tick cannot pile up behind a slow one.
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [visible])
  const age = Math.max(0, now - at)
  return (
    <span
      className={`text-xs whitespace-nowrap shrink-0 ${age > warnAfterMs ? 'text-warn' : 'text-faint'}`}
      title={title}
    >
      {short ? ageText(age) : `${word} ${ageText(age)}`}
    </span>
  )
}

export function ageText(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 5) return 'just now'
  if (s < 60) return `${s} s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ago`
  return `${Math.floor(m / 60)} h ago`
}
