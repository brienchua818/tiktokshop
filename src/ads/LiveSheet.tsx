import { useEffect, useState } from 'react'
import Sheet from './Sheet'
import Calendar from './Calendar'
import { TimeWheel } from './Wheel'
import { addDays, sgDate } from './mock'
import {
  clockLabel,
  dateLabel,
  floorMinute,
  fromSgParts,
  QUICK_PICKS,
  quickWindow,
  resolveWindow,
  sgParts,
  windowLabel,
  windowProblem,
  type LiveWindow,
} from './window'

/**
 * "Live session": the window the Ads tab reads when Period is Live.
 *
 * Two rows, From and To, each a date and a time, as iOS's own date pickers
 * are. Tap the date for a calendar, the time for the wheel; on an iPad both
 * show side by side. To starts as Now and follows the clock until a time is
 * set. Apply waits until the window is one that can be read, and says why
 * when it is not.
 */

type Edge = 'from' | 'to'
type Part = 'date' | 'time'

/** How far back the calendar goes. */
const HISTORY_DAYS = 60

export const PILL = 'min-h-11 px-3 rounded-xl text-[15px] tabular-nums whitespace-nowrap transition-colors motion-reduce:transition-none'

export default function LiveSheet({
  initial,
  onApply,
  onClose,
  clock = Date.now,
}: {
  initial: LiveWindow
  onApply: (w: LiveWindow) => void
  onClose: () => void
  /** The clock, for tests. */
  clock?: () => number
}) {
  const [draft, setDraft] = useState<LiveWindow>(initial)
  const [edge, setEdge] = useState<Edge>('from')
  const [part, setPart] = useState<Part>('time')
  const [now, setNow] = useState(clock)

  // Now moves on while the sheet is open: To follows it, and "in the future"
  // is judged against it.
  useEffect(() => {
    const t = setInterval(() => setNow(clock()), 15_000)
    return () => clearInterval(t)
  }, [clock])

  const today = sgDate(now)
  const { from, to } = resolveWindow(draft, now)
  const problem = windowProblem(draft, now)
  const editing = edge === 'from' ? from : to
  const at = sgParts(editing)

  /** Set the edge being edited to a date and clock time. To stops following the clock. */
  const set = (date: string, hour: number, minute: number) => {
    const ms = fromSgParts(date, hour, minute)
    setDraft((d) => (edge === 'from' ? { ...d, from: ms } : { ...d, to: ms }))
  }

  const pick = (e: Edge, p: Part) => {
    setEdge(e)
    setPart(p)
  }

  // On a phone on its side the line and Apply share one row, to leave the
  // wheel its height.
  const footer = (
    <div className="space-y-2 landscape-phone:space-y-0 landscape-phone:flex landscape-phone:items-center landscape-phone:gap-3">
      {problem ? (
        <p className="landscape-phone:flex-1 min-w-0 text-sm text-warn bg-warn-tint border border-warn-line rounded-lg px-3 py-2" role="alert">
          {problem}
        </p>
      ) : (
        <p className="landscape-phone:flex-1 min-w-0 text-sm text-fg2 px-1" aria-live="polite">
          {windowLabel(draft, now)}
        </p>
      )}
      <button
        type="button"
        disabled={!!problem}
        onClick={() => onApply(draft.to === 'now' ? draft : { from: draft.from, to: floorMinute(draft.to) })}
        className="w-full landscape-phone:w-44 landscape-phone:shrink-0 min-h-12 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-sm font-bold text-white"
      >
        Apply
      </button>
    </div>
  )

  return (
    <Sheet title="Live session" onClose={onClose} footer={footer} wide>
      {/* A phone on its side: these controls on the left, the picker in use
          on the right, so the wheel is on screen whole (index.css). */}
      <div className="space-y-3 landscape-phone:grid landscape-phone:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] landscape-phone:gap-4 landscape-phone:items-start landscape-phone:space-y-0">
      <div className="space-y-3">
      <p className="text-xs text-muted -mt-1">Figures for just the time you were live. Singapore time.</p>

      <div className="flex gap-2" role="group" aria-label="Quick picks">
        {QUICK_PICKS.map((q) => {
          const w = quickWindow(q.id, now)
          const on = draft.to === 'now' && draft.from === w.from
          return (
            <button
              key={q.id}
              type="button"
              aria-pressed={on}
              onClick={() => setDraft(w)}
              className={`flex-1 min-w-0 min-h-11 px-2 rounded-xl text-sm truncate border ${on ? 'bg-chip2 border-line3 text-fg font-semibold' : 'border-line text-fg2'}`}
            >
              {q.label}
            </button>
          )
        })}
      </div>

      <div className="rounded-[18px] bg-raised border border-line2 divide-y divide-hair">
        <EdgeRow
          name="From"
          ms={from}
          active={edge === 'from'}
          part={part}
          onPick={(p) => pick('from', p)}
        />
        <EdgeRow
          name="To"
          ms={to}
          active={edge === 'to'}
          part={part}
          onPick={(p) => pick('to', p)}
          now={draft.to === 'now'}
          onNow={() => {
            setDraft((d) => ({ ...d, to: 'now' }))
            setEdge('to')
          }}
        />
      </div>
      </div>

      <div className="tablet:grid tablet:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] tablet:gap-6 tablet:items-center pt-1 landscape-phone:pt-0">
        <div className={part === 'date' ? '' : 'hidden tablet:block'}>
          <Calendar
            value={at.date}
            today={today}
            min={addDays(today, -HISTORY_DAYS)}
            onChange={(d) => set(d, at.hour, at.minute)}
            label={`${edge === 'from' ? 'From' : 'To'} date`}
          />
        </div>
        <div className={part === 'time' ? '' : 'hidden tablet:block'}>
          <TimeWheel hour={at.hour} minute={at.minute} onChange={(h, m) => set(at.date, h, m)} label={edge === 'from' ? 'From' : 'To'} />
        </div>
      </div>
      </div>
    </Sheet>
  )
}

/** One row: its name, and its date and time as two pills to tap. */
function EdgeRow({
  name,
  ms,
  active,
  part,
  onPick,
  now,
  onNow,
}: {
  name: 'From' | 'To'
  ms: number
  active: boolean
  part: Part
  onPick: (p: Part) => void
  now?: boolean
  onNow?: () => void
}) {
  const pill = (on: boolean) => `${PILL} ${on ? 'bg-chip2 text-accent font-semibold' : 'bg-chip text-fg'}`
  return (
    <div className={`flex items-center gap-1.5 pl-3.5 pr-2 py-1.5 min-h-14`}>
      <p className={`flex-1 min-w-0 text-[15px] truncate ${active ? 'text-fg font-semibold' : 'text-fg2'}`}>{name}</p>
      {onNow && (
        <button
          type="button"
          aria-pressed={!!now}
          onClick={onNow}
          aria-label={now ? 'To follows the clock (Now)' : 'Set To to now'}
          className={`${PILL} ${now ? 'bg-accent text-white font-semibold' : 'border border-line text-fg2'}`}
        >
          Now
        </button>
      )}
      <button
        type="button"
        aria-pressed={active && part === 'date'}
        onClick={() => onPick('date')}
        aria-label={`${name} date, ${dateLabel(sgDate(ms))}`}
        className={pill(active && part === 'date')}
      >
        {dateLabel(sgDate(ms))}
      </button>
      <button
        type="button"
        aria-pressed={active && part === 'time'}
        onClick={() => onPick('time')}
        aria-label={`${name} time, ${clockLabel(ms)}`}
        className={pill(active && part === 'time')}
      >
        {clockLabel(ms)}
      </button>
    </div>
  )
}
