import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import Icon from '../ui/Icon'
import { addDays } from './mock'

/**
 * An iOS-style month calendar, drawn by us so it is the same on every phone
 * and iPad. Today is ringed, the chosen day filled; days after `max` (today:
 * a live cannot be in the future) and before `min` cannot be picked. Change
 * month with the arrows or a sideways swipe; arrow keys move the day.
 * Dates are Singapore dates, "YYYY-MM-DD".
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const monthOf = (date: string) => date.slice(0, 7)
function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y!, m! - 1 + by, 1))
  return d.toISOString().slice(0, 7)
}
function daysIn(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate()
}
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

export default function Calendar({
  value,
  today,
  max = today,
  min,
  onChange,
  label,
}: {
  value: string
  today: string
  max?: string
  min?: string
  onChange: (date: string) => void
  /** "From date": names the grid for a screen reader. */
  label: string
}) {
  const [month, setMonth] = useState(monthOf(value))
  const grid = useRef<HTMLDivElement>(null)
  const swipe = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)
  const focusNext = useRef<string | null>(null)

  // Show the chosen day's month when the day is changed from outside.
  useEffect(() => setMonth(monthOf(value)), [value])

  useEffect(() => {
    if (!focusNext.current) return
    grid.current?.querySelector<HTMLButtonElement>(`[data-date="${focusNext.current}"]`)?.focus()
    focusNext.current = null
  })

  const canPrev = !min || shiftMonth(month, -1) >= monthOf(min)
  const canNext = shiftMonth(month, 1) <= monthOf(max)
  const go = (by: number) => {
    if (by < 0 ? canPrev : canNext) setMonth(shiftMonth(month, by))
  }
  const allowed = (d: string) => d <= max && (!min || d >= min)

  const onPointerDown = (e: PointerEvent) => {
    swipe.current = { x: e.clientX, y: e.clientY }
    swiped.current = false
  }
  const onPointerUp = (e: PointerEvent) => {
    const s = swipe.current
    swipe.current = null
    if (!s) return
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped.current = true
      go(dx < 0 ? 1 : -1)
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (!(e.key in step)) return
    e.preventDefault()
    // Move from the day that has focus (after the month arrows it need not be
    // the chosen one).
    const from = (e.target as HTMLElement).dataset?.date ?? value
    const next = addDays(from, step[e.key]!)
    if (!allowed(next)) return
    focusNext.current = next
    // Show the new day's month in this same render, so the focus effect below
    // finds its button; otherwise the month changes one render later, the
    // button that had focus unmounts and focus falls to <body>.
    setMonth(monthOf(next))
    onChange(next)
  }

  const [y, m] = month.split('-').map(Number)
  const first = `${month}-01`
  const lead = weekday(first)
  const cells: (string | null)[] = [...Array<null>(lead).fill(null)]
  for (let d = 1; d <= daysIn(month); d++) cells.push(`${month}-${String(d).padStart(2, '0')}`)
  while (cells.length % 7) cells.push(null)
  // The one day Tab lands on: the chosen day when it is in this month, else
  // today, else the first day that can be picked, so the grid can always be
  // reached by keyboard after the month arrows or a swipe.
  const days = cells.filter((d): d is string => !!d)
  const tabStop = [value, today].find((d) => days.includes(d) && allowed(d)) ?? days.find(allowed)

  return (
    <div className="w-full max-w-[340px] mx-auto select-none" role="group" aria-label={label}>
      <div className="flex items-center gap-1 pl-2">
        <p className="flex-1 min-w-0 text-[17px] font-semibold text-fg truncate" aria-live="polite">
          {MONTHS[m! - 1]} {y}
        </p>
        <button
          type="button"
          onClick={() => go(-1)}
          disabled={!canPrev}
          aria-label="Previous month"
          className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-full text-accent disabled:text-ghost disabled:opacity-50"
        >
          <Icon name="chevron-right" size={22} className="rotate-180" />
        </button>
        <button
          type="button"
          onClick={() => go(1)}
          disabled={!canNext}
          aria-label="Next month"
          className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-full text-accent disabled:text-ghost disabled:opacity-50"
        >
          <Icon name="chevron-right" size={22} />
        </button>
      </div>
      <div className="mt-1 grid grid-cols-7 text-center text-[11px] font-semibold tracking-wide text-faint" aria-hidden="true">
        {WEEKDAYS.map((d) => (
          <span key={d} className="py-1">
            {d}
          </span>
        ))}
      </div>
      <div
        ref={grid}
        className="grid grid-cols-7"
        // Inline, not the touch-pan-y utility: index.css gives every element
        // `touch-action: manipulation` unlayered, which beats any utility. With
        // `manipulation` the browser takes the sideways pan and cancels the
        // pointer, so a swipe never changed the month on a touch screen.
        style={{ touchAction: 'pan-y' }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (swipe.current = null)}
        onClickCapture={(e) => {
          // The lift at the end of a swipe is not a tap on a day.
          if (swiped.current) {
            swiped.current = false
            e.stopPropagation()
            e.preventDefault()
          }
        }}
        onKeyDown={onKeyDown}
      >
        {cells.map((d, i) => {
          if (!d) return <span key={`blank-${i}`} aria-hidden="true" />
          const day = Number(d.slice(8))
          const selected = d === value
          const isToday = d === today
          const ok = allowed(d)
          return (
            <span key={d} className="flex items-center justify-center">
              <button
                type="button"
                data-date={d}
                disabled={!ok}
                tabIndex={d === tabStop ? 0 : -1}
                aria-pressed={selected}
                aria-current={isToday ? 'date' : undefined}
                aria-label={`${WEEKDAY_NAMES[weekday(d)]} ${day} ${MONTHS[m! - 1]} ${y}${isToday ? ', today' : ''}`}
                onClick={() => onChange(d)}
                className={`h-11 w-11 rounded-full text-[17px] tabular-nums inline-flex items-center justify-center transition-colors motion-reduce:transition-none ${
                  selected
                    ? 'bg-accent text-white font-semibold'
                    : isToday
                      ? 'text-accent font-semibold ring-2 ring-inset ring-accent'
                      : ok
                        ? 'text-fg'
                        : 'text-ghost opacity-50'
                }`}
              >
                {day}
              </button>
            </span>
          )
        })}
      </div>
    </div>
  )
}
