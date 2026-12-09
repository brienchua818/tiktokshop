import { addDays, sgDate } from './mock'

/**
 * The Live window: the Ads tab's fourth period (Brien, 9 Dec: "when we run
 * ads we only run for the period that we are live, and not the whole day").
 *
 * A window is two instants. `to` may be 'now', which follows the clock until
 * someone sets a time. Everything is Singapore time (UTC+8, no daylight
 * saving), the same as sgDate in mock.ts, whatever the phone's own zone is.
 */

export type WindowEnd = number | 'now'
export interface LiveWindow {
  /** Epoch ms, on a whole minute. */
  from: number
  to: WindowEnd
}

const SG_OFFSET = 8 * 3600_000
export const MINUTE = 60_000
export const HOUR = 3600_000
/** The longest window the tab reads: a week of hourly rows is plenty. */
export const MAX_SPAN_MS = 7 * 86_400_000
/** The chart draws hours up to this span, then whole days. */
export const HOURLY_CHART_MAX_MS = 48 * HOUR

/** The Singapore date and the hour and minute on the Singapore clock. */
export function sgParts(ms: number): { date: string; hour: number; minute: number } {
  const d = new Date(ms + SG_OFFSET)
  return { date: sgDate(ms), hour: d.getUTCHours(), minute: d.getUTCMinutes() }
}

/** The instant a Singapore date and clock time name. */
export function fromSgParts(date: string, hour: number, minute: number): number {
  return Date.parse(`${date}T00:00:00Z`) - SG_OFFSET + hour * HOUR + minute * MINUTE
}

/** Down to the whole minute. */
export const floorMinute = (ms: number) => Math.floor(ms / MINUTE) * MINUTE

/** The window's instants, with 'now' read off the clock. */
export function resolveWindow(w: LiveWindow, now: number): { from: number; to: number } {
  return { from: w.from, to: w.to === 'now' ? now : w.to }
}

/**
 * When first opened: today and the current time on From, To following the
 * clock. From equals now, so the owner scrolls back to when the live began;
 * Apply waits until they have.
 */
export function defaultWindow(now: number): LiveWindow {
  return { from: floorMinute(now), to: 'now' }
}

/** Why a window cannot be read, or null when it can. One sentence each. */
export function windowProblem(w: LiveWindow, now: number): string | null {
  const { from, to } = resolveWindow(w, now)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'Pick a start and an end.'
  // A fixed To may be the minute we are in (8:41 at 8:41:30), not a later one.
  if (w.to !== 'now' && to > floorMinute(now) + MINUTE - 1) return 'To can’t be in the future. Choose Now or an earlier time.'
  if (from > now) return 'From can’t be in the future.'
  if (to - from < MINUTE) return w.to === 'now' && from >= floorMinute(now) ? 'Scroll From back to when the live started.' : 'From must be before To.'
  if (to - from > MAX_SPAN_MS) return 'A live window can be 7 days at most.'
  return null
}

/** The quick picks. Each ends now. */
export type QuickPick = 'last2h' | 'last4h' | 'since6pm'
export const QUICK_PICKS: { id: QuickPick; label: string }[] = [
  { id: 'last2h', label: 'Last 2 h' },
  { id: 'last4h', label: 'Last 4 h' },
  { id: 'since6pm', label: 'Since 6 pm' },
]
export function quickWindow(pick: QuickPick, now: number): LiveWindow {
  const t = floorMinute(now)
  if (pick === 'last2h') return { from: t - 2 * HOUR, to: 'now' }
  if (pick === 'last4h') return { from: t - 4 * HOUR, to: 'now' }
  // 6 pm today; before 6 pm, last night's.
  const today = sgDate(now)
  const six = fromSgParts(today, 18, 0)
  return { from: six <= now ? six : fromSgParts(addDays(today, -1), 18, 0), to: 'now' }
}

/* ------------------------------------------------------------------ words */

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "8:00 pm" on the Singapore clock. */
export function clockLabel(ms: number): string {
  const { hour, minute } = sgParts(ms)
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`
}

/** "Wed 10 Dec" for a Singapore date. */
export function dateLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const wd = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()
  return `${DAYS[wd]} ${d} ${MONTHS[m! - 1]}`
}

/** "Wed 10 Dec · 8:00 pm". */
export function whenLabel(ms: number): string {
  return `${dateLabel(sgDate(ms))} · ${clockLabel(ms)}`
}

/** "2 h 15 m", "45 m", "3 d 2 h". */
export function spanLabel(ms: number): string {
  // Whole minutes gone: 2 h 15 m until the 16th minute is done.
  const mins = Math.max(0, Math.floor(ms / MINUTE))
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`
  if (h > 0) return m > 0 ? `${h} h ${m} m` : `${h} h`
  return `${m} m`
}

/**
 * The header's line: "Live · 8:00 pm – now, 2 h 15 m". The day is named
 * only when it is not today's ("Tue 9 Dec 10:00 pm – 1:15 am, 3 h 15 m").
 */
export function windowLabel(w: LiveWindow, now: number): string {
  const { from, to } = resolveWindow(w, now)
  const today = sgDate(now)
  const at = (ms: number) => (sgDate(ms) === today ? clockLabel(ms) : `${dateLabel(sgDate(ms))} ${clockLabel(ms)}`)
  const end = w.to === 'now' ? 'now' : sgDate(to) === sgDate(from) ? clockLabel(to) : at(to)
  return `Live · ${at(from)} – ${end}, ${spanLabel(to - from)}`
}

/* ------------------------------------------------------------ remembering */

export const LIVE_KEY = 'tikshop.ads.live'
/** A remembered window is offered again while its start is this recent. */
export const REMEMBER_MS = 24 * HOUR

/**
 * The last window applied on this phone, while it is recent and still
 * readable; otherwise null (and the sheet opens on today and now). Safe in a
 * private window or with storage blocked: then nothing is remembered.
 */
export function loadLiveWindow(now: number, storage: Pick<Storage, 'getItem'> | null = safeStorage()): LiveWindow | null {
  try {
    const raw = storage?.getItem(LIVE_KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as { from?: unknown; to?: unknown }
    if (typeof s.from !== 'number') return null
    const to: WindowEnd | null = s.to === 'now' ? 'now' : typeof s.to === 'number' ? s.to : null
    if (to === null) return null
    const w = { from: s.from, to }
    if (now - w.from > REMEMBER_MS || windowProblem(w, now)) return null
    return w
  } catch {
    return null
  }
}

export function saveLiveWindow(w: LiveWindow, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(LIVE_KEY, JSON.stringify(w))
  } catch {
    /* private mode or storage full: remembered for this visit only */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
