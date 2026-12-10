import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

/**
 * An iOS-style wheel ("scroller"), drawn by us so it looks and behaves the
 * same on an iPhone, an Android phone and an iPad (a native time input is a
 * different control on each).
 *
 * A column of 44 px rows in a scroll box with CSS scroll snap: the row that
 * comes to rest in the centre band is the value. Flick for momentum (the
 * browser's own), tap a row to pick it, or focus the column and use the
 * arrow keys. A screen reader meets one spin button per column, its value
 * read out ("8", "05", "PM"). The scroll is contained, so a flick at the end
 * of a column never scrolls the sheet or the page behind it.
 */

export const ROW = 44
const VISIBLE = 5
const PAD = ((VISIBLE - 1) / 2) * ROW
/** How long the scroll must be still before the row in the band is taken. */
export const SETTLE_MS = 120

export interface WheelItem<T> {
  value: T
  label: string
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  } catch {
    return false
  }
}

const clamp = (i: number, n: number) => Math.min(n - 1, Math.max(0, i))

export function Wheel<T extends string | number>({
  items,
  value,
  onChange,
  label,
  className = '',
}: {
  items: WheelItem<T>[]
  value: T
  onChange: (value: T) => void
  /** What the column is, for a screen reader: "From hour". */
  label: string
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const index = Math.max(0, items.findIndex((i) => i.value === value))
  // The row in the band right now, while a flick is still moving.
  const [shown, setShown] = useState(index)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A scroll we started (a tap or a key) and its row: the value is already
  // set, so the scroll catching up must not be fought.
  const heading = useRef<number | null>(null)
  const latest = useRef({ items, value, onChange })
  latest.current = { items, value, onChange }

  // Keep the column on the value when it changes from outside (a quick pick,
  // To following the clock). Instant: the person did not move this wheel.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (heading.current === index) return
    heading.current = null
    if (Math.abs(el.scrollTop - index * ROW) >= 1) el.scrollTop = index * ROW
    setShown(index)
  }, [index])

  const commit = useCallback(() => {
    const el = ref.current
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (!el) return
    const { items: list, value: current, onChange: change } = latest.current
    const i = clamp(Math.round(el.scrollTop / ROW), list.length)
    heading.current = null
    setShown(i)
    // Where snapping is not supported, finish the job ourselves.
    if (Math.abs(el.scrollTop - i * ROW) > 0.5) el.scrollTop = i * ROW
    if (list[i]!.value !== current) change(list[i]!.value)
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // A finger (or a mouse dragging the scroll bar) still on the column: a
    // slow drag that rests to line up a minute must not be snapped away or
    // saved mid-gesture. Settle only once it lets go.
    let touching = false
    const settleLater = () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(commit, SETTLE_MS)
    }
    const onScroll = () => {
      setShown(clamp(Math.round(el.scrollTop / ROW), latest.current.items.length))
      if (touching) {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
        return
      }
      settleLater()
    }
    // Where the browser says when a flick has finished, take it then.
    const onEnd = () => {
      if (!touching) commit()
    }
    const onDown = () => {
      touching = true
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
    const onUp = () => {
      if (!touching) return
      touching = false
      // The snap or the flick after the lift scrolls and restarts this;
      // when nothing moves, this takes the row in the band.
      settleLater()
    }
    // Touch events, not pointer events, for a finger: a touch that pans
    // gets pointercancel at once, long before the finger lifts.
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') onDown()
    }
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') onUp()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('scrollend', onEnd)
    el.addEventListener('touchstart', onDown, { passive: true })
    el.addEventListener('touchend', onUp, { passive: true })
    el.addEventListener('touchcancel', onUp, { passive: true })
    el.addEventListener('pointerdown', onPointerDown)
    // On the window: the mouse may be let go outside the column.
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('scrollend', onEnd)
      el.removeEventListener('touchstart', onDown)
      el.removeEventListener('touchend', onUp)
      el.removeEventListener('touchcancel', onUp)
      el.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [commit])

  /** Pick row i now, and glide the column to it. */
  const go = (i: number) => {
    const el = ref.current
    const next = clamp(i, items.length)
    if (next === index) return
    heading.current = next
    setShown(next)
    onChange(items[next]!.value)
    if (!el) return
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: next * ROW, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    else el.scrollTop = next * ROW
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 }
    if (e.key in step) go(index + step[e.key]!)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(items.length - 1)
    else return
    e.preventDefault()
  }

  const numeric = typeof value === 'number'
  const values = items.map((i) => i.value as number)
  return (
    <div
      ref={ref}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={numeric ? (value as number) : index}
      aria-valuetext={items[index]?.label}
      aria-valuemin={numeric ? Math.min(...values) : 0}
      aria-valuemax={numeric ? Math.max(...values) : items.length - 1}
      onKeyDown={onKeyDown}
      data-wheel={label}
      className={`wheel relative overflow-y-auto overscroll-contain snap-y snap-mandatory touch-pan-y outline-none rounded-lg focus-visible:ring-2 focus-visible:ring-accent ${className}`}
      style={{ height: ROW * VISIBLE }}
    >
      <div style={{ height: PAD }} aria-hidden="true" />
      {items.map((item, i) => (
        <div
          key={String(item.value)}
          aria-hidden="true"
          onClick={() => go(i)}
          className={`snap-center flex items-center justify-center select-none cursor-pointer tabular-nums text-[22px] transition-colors motion-reduce:transition-none ${
            i === shown ? 'text-fg font-semibold' : 'text-muted'
          }`}
          style={{ height: ROW }}
        >
          {item.label}
        </div>
      ))}
      <div style={{ height: PAD }} aria-hidden="true" />
    </div>
  )
}

const HOURS: WheelItem<number>[] = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))
const MINUTES: WheelItem<number>[] = Array.from({ length: 60 }, (_, i) => ({ value: i, label: String(i).padStart(2, '0') }))
const HALVES: WheelItem<'am' | 'pm'>[] = [
  { value: 'am', label: 'AM' },
  { value: 'pm', label: 'PM' },
]

/**
 * Hour (1 to 12), minute (00 to 59, every minute) and AM/PM, under one
 * selection band, as iOS draws its time wheel. `hour` is 0..23.
 */
export function TimeWheel({
  hour,
  minute,
  onChange,
  label,
}: {
  hour: number
  minute: number
  onChange: (hour: number, minute: number) => void
  /** "From" or "To": the columns read "From hour", "From minute", "From AM or PM". */
  label: string
}) {
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  const half = hour < 12 ? 'am' : 'pm'
  const to24 = (h: number, p: 'am' | 'pm') => (h % 12) + (p === 'pm' ? 12 : 0)
  return (
    <div className="relative mx-auto w-full max-w-[320px] select-none" role="group" aria-label={`${label} time`}>
      {/* The band the chosen row sits in, behind all three columns. */}
      <div className="pointer-events-none absolute inset-x-1 rounded-xl bg-chip2" style={{ top: PAD, height: ROW }} aria-hidden="true" />
      <div className="wheel-fade relative grid grid-cols-[1fr_1fr_0.9fr] gap-1">
        <Wheel items={HOURS} value={h12} onChange={(h) => onChange(to24(h, half), minute)} label={`${label} hour`} />
        <Wheel items={MINUTES} value={minute} onChange={(m) => onChange(hour, m)} label={`${label} minute`} />
        <Wheel items={HALVES} value={half} onChange={(p) => onChange(to24(h12, p), minute)} label={`${label} AM or PM`} />
      </div>
    </div>
  )
}
