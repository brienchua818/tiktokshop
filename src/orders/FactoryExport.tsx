import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, type DateWindow, type ExportBatch, type ExportJob, type OrderSummary } from '../lib/api'
import type { Shop } from '../types'
import Icon from '../ui/Icon'
import { usePageVisible } from '../hooks/usePageVisible'
import {
  UNASSIGNED,
  drainBatch,
  exportFactoriesLabel,
  factoryGroups,
  progressText,
  secondsText,
} from './factories'
import { reasonText } from '../factory/lock'

/**
 * Export by factory (Brien, 9 Dec): one purchase-order file per factory, in
 * one press.
 *
 * The chips are the window's listings grouped by the shared Factories table
 * (the backend decides which factory a listing is for). Pressing Export queues
 * one job per chosen factory on the backend; this screen then builds them back
 * to back, one Apps Script run each, and the backend's one-minute timer
 * carries on if the phone sleeps. The ticked-listing export above is
 * untouched: this is a second way to export, not a replacement.
 *
 * Shown only when the backend places listings in factories (9 Dec or later),
 * so an older backend is never asked for actions it does not have.
 */
export default function FactoryExport({
  shop,
  summary,
  win,
  studio,
}: {
  shop: Shop
  summary: OrderSummary | null
  win: DateWindow
  studio: boolean
}) {
  const grouped = useMemo(() => factoryGroups(summary), [summary])
  const enabled = grouped !== null
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [batch, setBatch] = useState<ExportBatch | null>(null)
  const [hidden, setHidden] = useState(false)
  const [queuing, setQueuing] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const alive = useRef(true)
  const draining = useRef(false)
  const visible = usePageVisible()

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const show = useCallback((b: ExportBatch | null) => {
    if (!alive.current) return
    setBatch(b)
    if (b && !b.finished) setHidden(false)
  }, [])

  const drain = useCallback(
    (batchId: string) => {
      if (draining.current) return
      draining.current = true
      void drainBatch(batchId, {
        run: (id) => api.runNextExportJob(id),
        status: (id) => api.exportBatchStatus({ batch_id: id }),
        onBatch: show,
        onNote: (n) => alive.current && setNote(n),
        alive: () => alive.current,
        wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      }).finally(() => {
        draining.current = false
      })
    },
    [show],
  )

  /**
   * What the backend has for this shop, on opening the screen and on coming
   * back to it: a batch left building (the phone slept, or another phone
   * started it) is shown and picked up again.
   */
  const shopId = shop.shop_id
  useEffect(() => {
    if (!enabled || !visible) return
    let cancelled = false
    api
      .exportBatchStatus({ shop_id: shopId })
      .then((r) => {
        if (cancelled || !alive.current) return
        show(r.batch)
        if (r.batch && !r.batch.finished) drain(r.batch.batch_id)
      })
      .catch(() => {
        /* the chips still work; the next visit asks again */
      })
    return () => {
      cancelled = true
    }
  }, [enabled, visible, shopId, show, drain])

  // A factory no longer in the window cannot be exported from it.
  useEffect(() => {
    if (!grouped) return
    const names = new Set(grouped.groups.map((g) => g.name))
    setPicked((was) => {
      const kept = new Set([...was].filter((n) => names.has(n)))
      return kept.size === was.size ? was : kept
    })
  }, [grouped])

  if (!grouped || grouped.groups.length === 0) return null
  const { groups, loose } = grouped

  const pending = !!batch && !batch.finished
  // Factory trips: listings placed by the active trip's letters but not
  // locked yet (pressing Export locks them), and why each Unassigned one is.
  const listed = (summary?.listings ?? []).filter((l) => l.listing_id)
  const provisional = listed.filter((l) => l.factory_via === 'provisional' || (l.lock === 'pinned' && l.factory_id)).length
  const unassignedWhy = listed
    .filter((l) => (l.factory || UNASSIGNED) === UNASSIGNED && l.unassigned_reason)
    .map((l) => ({ id: l.listing_id, name: l.product_name || l.listing_id, reason: l.unassigned_reason }))
  const allOn = groups.length > 0 && groups.every((g) => picked.has(g.name))

  function toggle(name: string) {
    setPicked((was) => {
      const next = new Set(was)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  async function queue() {
    setQueuing(true)
    setError('')
    setHidden(false)
    // In the order the chips show them, so the files are built in that order.
    const factories = groups.map((g) => g.name).filter((n) => picked.has(n))
    try {
      const b = await api.queueFactoryExports({ shop_id: shopId, ...win, factories })
      show(b)
      setPicked(new Set())
      if (b.skipped && b.skipped.length) setNote(`No orders in this window for ${b.skipped.join(', ')}.`)
      drain(b.batch_id)
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
      // A lost reply may have queued it all the same: ask rather than guess.
      try {
        const r = await api.exportBatchStatus({ shop_id: shopId })
        if (r.batch && !r.batch.finished) {
          show(r.batch)
          drain(r.batch.batch_id)
        }
      } catch {
        /* the error above stands */
      }
    } finally {
      if (alive.current) setQueuing(false)
    }
  }

  async function retry(factories?: string[]) {
    if (!batch) return
    setRetrying(true)
    setError('')
    try {
      const b = await api.retryExportJobs(batch.batch_id, factories)
      show(b)
      drain(b.batch_id)
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      if (alive.current) setRetrying(false)
    }
  }

  const card = studio ? 'rounded-[18px] p-3.5' : 'rounded-xl p-3'
  const n = picked.size

  return (
    <section aria-label="Export by factory" data-factory-export className={`bg-raised border border-line2 space-y-2.5 ${card}`}>
      <div className="flex items-baseline gap-2 min-w-0">
        <h2 className={`${studio ? 'text-[15px]' : 'text-sm'} font-semibold text-fg shrink-0`}>Export by factory</h2>
        <p className="text-xs text-faint truncate min-w-0">one file per factory</p>
      </div>
      {summary?.factories?.source === 'defaults' && (
        <p className="text-xs text-warn break-words">
          The shared Factories table could not be read, so the built-in list is used.
          {summary.factories.error ? ` (${summary.factories.error})` : ''}
        </p>
      )}
      {summary?.factories?.locks === 'legacy' && summary.factories.source !== 'defaults' && (
        <p className="text-xs text-faint break-words">Factory locks unavailable — showing the Factories table.</p>
      )}
      {summary?.factories?.source === 'truth' && (
        <p className="text-xs text-faint break-words" data-trip-line>
          {summary.factories.active_trip ? `Letters of ${summary.factories.active_trip}` : 'No trip is active'}
          {provisional > 0
            ? ` · ${provisional} listing${provisional === 1 ? '' : 's'} not locked yet: exporting locks ${provisional === 1 ? 'it' : 'them'}`
            : ''}
        </p>
      )}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Factories">
        <button
          onClick={() => setPicked(allOn ? new Set() : new Set(groups.map((g) => g.name)))}
          aria-pressed={allOn}
          className={chipClass(allOn, false)}
        >
          <span className="block text-[13px] font-semibold truncate">All</span>
          <span className={`block text-[11px] truncate ${allOn ? 'opacity-80' : 'text-muted'}`}>
            {groups.length} factor{groups.length === 1 ? 'y' : 'ies'}
          </span>
        </button>
        {groups.map((g) => {
          const on = picked.has(g.name)
          const unassigned = g.name === UNASSIGNED
          return (
            <button
              key={g.name}
              onClick={() => toggle(g.name)}
              aria-pressed={on}
              aria-label={`${unassigned ? `Unassigned (${g.listing_ids.length})` : g.name}: ${g.listing_ids.length} listing${g.listing_ids.length === 1 ? '' : 's'}, ${g.units} unit${g.units === 1 ? '' : 's'}`}
              className={chipClass(on, unassigned)}
            >
              <span className="block text-[13px] font-semibold truncate">
                {unassigned ? `Unassigned (${g.listing_ids.length})` : g.name}
              </span>
              <span className={`block text-[11px] truncate ${on ? 'opacity-80' : unassigned ? 'text-warn' : 'text-muted'}`}>
                {g.listing_ids.length} listing{g.listing_ids.length === 1 ? '' : 's'} · {g.units} unit{g.units === 1 ? '' : 's'}
              </span>
            </button>
          )
        })}
      </div>

      {unassignedWhy.length > 0 && (
        <details className="text-xs text-warn" data-unassigned-why>
          <summary className="min-h-11 flex items-center cursor-pointer">
            Why {unassignedWhy.length === 1 ? 'one listing is' : `${unassignedWhy.length} listings are`} Unassigned
          </summary>
          <ul className="space-y-1 pb-1">
            {unassignedWhy.map((u) => (
              <li key={u.id} className="break-words">
                <span className="text-fg2">{u.name}</span> — {reasonText(u.reason) || 'no factory'}
              </li>
            ))}
          </ul>
        </details>
      )}

      {loose > 0 && (
        <p className="text-xs text-faint">
          {loose} line{loose === 1 ? ' has' : 's have'} no listing id, so {loose === 1 ? 'it is' : 'they are'} in no
          factory&rsquo;s file (the ticked-listing export above shows {loose === 1 ? 'it' : 'them'} on its Summary).
        </p>
      )}

      <button
        onClick={() => void queue()}
        disabled={n === 0 || queuing || pending}
        className={`w-full min-h-11 px-4 rounded-lg bg-ok-solid disabled:opacity-50 text-on-ok ${studio ? 'text-[15px]' : 'text-sm'} font-semibold flex items-center justify-center gap-2`}
      >
        <Icon name="download" size={18} />
        <span className="truncate">
          {queuing ? 'Checking against TikTok…' : pending ? 'Building the files below…' : exportFactoriesLabel(n)}
        </span>
      </button>

      {error && (
        <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>
      )}
      {note && <p className="text-xs text-muted break-words">{note}</p>}

      {batch && !hidden && (
        <BatchPanel
          batch={batch}
          studio={studio}
          retrying={retrying}
          onRetryFailed={() => void retry()}
          onRebuild={(factory) => void retry([factory])}
          onClose={() => setHidden(true)}
        />
      )}
    </section>
  )
}

function chipClass(on: boolean, unassigned: boolean): string {
  const base = 'min-h-11 max-w-full min-w-0 px-3 py-1.5 rounded-lg border text-left'
  if (on) return `${base} bg-accent border-accent text-white`
  return `${base} bg-sunken ${unassigned ? 'border-warn-line text-warn' : 'border-line text-fg2'}`
}

/** The batch: one line of progress, then each factory's file. */
function BatchPanel({
  batch,
  studio,
  retrying,
  onRetryFailed,
  onRebuild,
  onClose,
}: {
  batch: ExportBatch
  studio: boolean
  retrying: boolean
  onRetryFailed: () => void
  onRebuild: (factory: string) => void
  onClose: () => void
}) {
  const r = batch.reconciliation
  return (
    <div data-export-progress className={`border border-line2 bg-sunken space-y-2 ${studio ? 'rounded-2xl p-3' : 'rounded-lg p-2.5'}`}>
      <div className="flex items-center gap-2 min-w-0">
        {!batch.finished ? (
          <Icon name="sync" size={16} className="text-accent animate-spin shrink-0" />
        ) : batch.failed ? (
          <Icon name="warning" size={16} className="text-warn shrink-0" />
        ) : (
          <Icon name="check" size={16} className="text-ok shrink-0" />
        )}
        <p role="status" className="text-[13px] font-semibold text-fg flex-1 min-w-0 break-words">
          {progressText(batch)}
        </p>
        {batch.finished && (
          <button
            onClick={onClose}
            aria-label="Close the export progress"
            className="min-h-11 min-w-11 -mr-1 inline-flex items-center justify-center text-muted shrink-0"
          >
            <Icon name="close" size={18} />
          </button>
        )}
      </div>
      {r && (r.error || r.missing_count > 0) && (
        <p className="text-xs text-warn break-words">
          {r.error
            ? 'Not checked against TikTok: every file says so on its Summary.'
            : `Check before paying: ${r.missing_count} recorded order${r.missing_count === 1 ? ' is' : 's are'} not in TikTok's list for this window (named on each file's Summary).`}
        </p>
      )}

      <ul className="divide-y divide-line2">
        {batch.jobs.map((j) => (
          <JobRow key={j.index} job={j} retrying={retrying} onRebuild={() => onRebuild(j.factory)} />
        ))}
      </ul>

      <div className="flex flex-wrap gap-2 pt-0.5">
        {batch.failed > 0 && (
          <button
            onClick={onRetryFailed}
            disabled={retrying}
            className="min-h-11 px-4 rounded-lg bg-accent disabled:opacity-50 text-white font-semibold"
          >
            {/* In a span: the global 16px button floor (index.css) outranks a
                utility on the button itself, so the size is set here to match
                "Open the folder" beside it. */}
            <span className="text-sm">Retry {batch.failed} failed</span>
          </button>
        )}
        {batch.folder_url && (
          <a
            href={batch.folder_url}
            target="_blank"
            rel="noreferrer"
            className="min-h-11 inline-flex items-center px-4 rounded-lg border border-line text-fg2 text-sm"
          >
            Open the folder
          </a>
        )}
      </div>
    </div>
  )
}

function JobRow({ job, retrying, onRebuild }: { job: ExportJob; retrying: boolean; onRebuild: () => void }) {
  const skipped = job.photos_skipped ?? 0
  const detail =
    job.status === 'done'
      ? [
          'Saved',
          job.listings != null ? `${job.listings} listing${job.listings === 1 ? '' : 's'}` : '',
          job.units != null ? `${job.units} unit${job.units === 1 ? '' : 's'}` : '',
          job.listings_added ? `${job.listings_added} new since the press` : '',
          secondsText(job.elapsed_s),
        ]
          .filter(Boolean)
          .join(' · ')
      : job.status === 'running'
        ? 'Building…'
        : job.status === 'queued'
          ? `Waiting · ${job.listing_ids.length} listing${job.listing_ids.length === 1 ? '' : 's'}`
          : `Failed${job.code ? ` [${job.code}]` : ''}${job.error ? `: ${job.error}` : ''}`
  return (
    <li data-job={job.status} className="py-1.5 flex items-start gap-2 min-w-0">
      <span className="mt-0.5 shrink-0">
        {job.status === 'done' ? (
          <Icon name="check" size={16} className="text-ok" />
        ) : job.status === 'running' ? (
          <Icon name="sync" size={16} className="text-accent animate-spin" />
        ) : job.status === 'failed' ? (
          <Icon name="warning" size={16} className="text-bad" />
        ) : (
          <Icon name="dots" size={16} className="text-faint" />
        )}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-fg font-medium truncate">{job.factory}</p>
        <p className={`text-xs break-words ${job.status === 'failed' ? 'text-bad' : 'text-muted'}`}>{detail}</p>
        {job.status === 'done' && skipped > 0 && (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <p className="text-xs text-warn">
              {skipped} photo{skipped === 1 ? '' : 's'} skipped to save in time
            </p>
            <button
              onClick={onRebuild}
              disabled={retrying}
              aria-label={`Rebuild ${job.factory}`}
              className="min-h-11 -mx-1 px-1 font-semibold text-accent disabled:opacity-50"
            >
              {/* In a span so it is the size of the line it belongs to, not
                  the 16px button floor; -mx-1 keeps its words on the text edge. */}
              <span className="text-xs">Rebuild this one</span>
            </button>
          </div>
        )}
      </div>
      {job.status === 'done' && job.url && (
        <a
          href={job.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${job.factory}'s file`}
          className="min-h-11 inline-flex items-center px-3 rounded-lg border border-line text-fg2 text-xs shrink-0"
        >
          Open
        </a>
      )}
    </li>
  )
}
