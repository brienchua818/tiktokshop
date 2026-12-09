import type { ExportBatch, ExportStep, OrderSummary } from '../lib/api'

/**
 * One purchase order per factory (Brien, 9 Dec): the pure parts, so they are
 * tested without a screen. Which factory a listing is for is decided by the
 * backend (Factories.gs) from the shared Factories table; this only groups
 * what it said.
 */

export const UNASSIGNED = 'Unassigned'

export interface FactoryGroup {
  name: string
  /** Listings with an id, so ones a file can be built from. */
  listing_ids: string[]
  /** Units sold in the window across them. */
  units: number
}

/**
 * The window's listings by factory: the table's order first, then any other
 * name the backend sent, and "Unassigned" last. A listing with no id cannot
 * be in any factory's file (it has no sheet), so it is counted apart, in
 * `loose`. Null when the backend sends no factories (older than 9 Dec).
 */
export function factoryGroups(summary: OrderSummary | null): { groups: FactoryGroup[]; loose: number } | null {
  if (!summary || !summary.listings.some((l) => typeof l.factory === 'string')) return null
  const by = new Map<string, FactoryGroup>()
  let loose = 0
  for (const l of summary.listings) {
    if (!l.listing_id) {
      loose += 1
      continue
    }
    const name = l.factory || UNASSIGNED
    const g = by.get(name) ?? { name, listing_ids: [], units: 0 }
    g.listing_ids.push(l.listing_id)
    g.units += Number.isFinite(l.units) ? l.units : 0
    by.set(name, g)
  }
  const order = summary.factories?.names ?? []
  const rank = (n: string) => (n === UNASSIGNED ? 1e6 : order.includes(n) ? order.indexOf(n) : 1e5)
  const groups = [...by.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
  return { groups, loose }
}

/** "Export 3 factories → 3 files" */
export function exportFactoriesLabel(n: number): string {
  if (n <= 0) return 'Choose factories to export'
  return `Export ${n} factor${n === 1 ? 'y' : 'ies'} → ${n} file${n === 1 ? '' : 's'}`
}

/**
 * The batch in one line, as Brien asked for it: "Factory 3 of 8: Arawali ✓ 2
 * done" while one is building; what it came to once none is.
 */
export function progressText(b: ExportBatch): string {
  const running = b.jobs.find((j) => j.status === 'running')
  const failed = b.failed ? ` · ${b.failed} failed` : ''
  if (running) return `Factory ${running.index + 1} of ${b.total}: ${running.factory} ✓ ${b.done} done${failed}`
  if (!b.finished) {
    const next = b.jobs.find((j) => j.status === 'queued')
    return `Waiting to build ${next ? next.factory : 'the next file'} · ✓ ${b.done} of ${b.total} done${failed}`
  }
  return `${b.done} of ${b.total} file${b.total === 1 ? '' : 's'} saved${failed}`
}

/** "54s", "2m 10s" */
export function secondsText(s: number | null | undefined): string {
  if (typeof s !== 'number' || !Number.isFinite(s)) return ''
  if (s < 60) return `${Math.round(s)}s`
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`
}

/** How long the phone waits before asking again while another run holds the job. */
export const BUSY_POLL_MS = 8_000
/** After a reply was lost: the backend may still be building, so ask, never resend blind. */
export const LOST_REPLY_WAIT_MS = 5_000
/** Lost replies in a row before the phone stops and leaves the batch to the backend's timer. */
export const MAX_LOST_REPLIES = 4
/**
 * A job "running" for longer than this was killed (Apps Script ends a run at
 * six minutes): the backend's EXPORT_JOB_STALE_MS. Only a claim puts such a
 * job back, so the phone claims rather than waiting on it for ever when the
 * backend's timer is not there to do it.
 */
export const STALE_RUN_MS = 7 * 60 * 1000

/** True when every running job of the batch started long enough ago to be dead. */
export function onlyDeadRunning(b: ExportBatch, nowMs: number): boolean {
  const running = b.jobs.filter((j) => j.status === 'running')
  if (!running.length) return false
  return running.every((j) => {
    const t = Date.parse(j.started_at)
    return Number.isFinite(t) && nowMs - t > STALE_RUN_MS
  })
}

export interface DrainDeps {
  run: (batchId: string) => Promise<ExportStep>
  status: (batchId: string) => Promise<{ batch: ExportBatch | null }>
  onBatch: (b: ExportBatch) => void
  /** False once the screen has gone: the loop stops at the next step. */
  alive: () => boolean
  wait: (ms: number) => Promise<void>
  /** Said when replies are lost, so the screen can show it. */
  onNote?: (note: string) => void
  /** The clock, for telling a dead run from a live one (tests pass their own). */
  now?: () => number
}

/**
 * Build the batch's files back to back while the screen is open.
 *
 * Each `run` is one Apps Script execution building one factory's file. 'busy'
 * means another run holds the job (the backend's timer, or a second phone):
 * the phone then only reads the status, which takes no lock, until nothing is
 * running, and goes back to claiming. A lost reply is an unknown outcome —
 * the file may well be saving — so the phone asks the status rather than
 * assuming, and after MAX_LOST_REPLIES in a row stops and says so; the
 * backend's one-minute timer carries on without it.
 *
 * Returns why it stopped: 'finished', 'gone' (the screen closed) or 'lost'.
 */
export async function drainBatch(batchId: string, d: DrainDeps): Promise<'finished' | 'gone' | 'lost'> {
  let lost = 0
  while (d.alive()) {
    let step: ExportStep
    try {
      step = await d.run(batchId)
      lost = 0
    } catch {
      lost += 1
      if (lost >= MAX_LOST_REPLIES) {
        d.onNote?.('Lost touch with the backend. Its timer keeps building the files; reopen this screen to see them.')
        return 'lost'
      }
      d.onNote?.('No reply from the last file. Checking what the backend has…')
      await d.wait(LOST_REPLY_WAIT_MS)
      try {
        const s = await d.status(batchId)
        if (s.batch) {
          d.onBatch(s.batch)
          if (s.batch.finished) return 'finished'
        }
      } catch {
        /* asked again on the next turn */
      }
      continue
    }
    d.onNote?.('')
    // An answer with no state is not one this loop understands: stop, rather
    // than claim in a tight loop.
    if (!step || !step.state) return 'finished'
    if (step.batch) d.onBatch(step.batch)
    if (step.state === 'ran') continue
    if (step.state === 'empty') return 'finished'
    // Busy: watch without claiming until the other run is done.
    while (d.alive()) {
      await d.wait(BUSY_POLL_MS)
      if (!d.alive()) return 'gone'
      try {
        const s = await d.status(batchId)
        if (!s.batch) return 'finished'
        d.onBatch(s.batch)
        if (s.batch.finished) return 'finished'
        if (s.batch.running === 0) break
        // Only a dead run is left: claiming is what puts it back in the queue.
        if (onlyDeadRunning(s.batch, (d.now ?? Date.now)())) break
      } catch {
        /* keep watching */
      }
    }
  }
  return 'gone'
}
