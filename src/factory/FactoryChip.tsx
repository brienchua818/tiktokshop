import { useEffect, useState } from 'react'
import WrapSelect from './WrapSelect'
import { api, ApiError, type FactoryRow, type ListingFactory } from '../lib/api'
import { useIsAdmin } from '../lib/admin'
import Sheet from './Sheet'
import { chipView, reasonText, sourceText, whenText, type ChipInfo } from './lock'

/**
 * A listing's factory, as a chip (docs/factory-trips.md 7.2 item 4):
 *
 *   locked        solid "Arawali"
 *   manual        solid "Arawali · by hand"
 *   provisional   dashed "Arawali · not locked yet"
 *   Unassigned    dashed amber "Unassigned"
 *   conflict      the chip plus a red "(B)?" badge
 *
 * The whole thing is one 44 px button; the chip inside it is drawn smaller.
 * Tapping opens the listing's factory sheet: where the answer came from, its
 * history, and (admins) Change factory. Renders nothing for an answer that
 * carries no factory (an older backend).
 */
export default function FactoryChip({
  listingId,
  info,
  title,
  onChanged,
  compact = false,
}: {
  listingId: string
  info: ChipInfo | null | undefined
  /** The listing's name, for the sheet's heading. */
  title?: string
  /** After a Change factory landed: the screen reloads its figures. */
  onChanged?: (next: ListingFactory) => void
  /** Smaller text, for a dense row. */
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const view = chipView(info)
  if (!view) return null
  const style =
    view.kind === 'locked' || view.kind === 'manual'
      ? 'bg-chip border-line text-fg2 border-solid'
      : view.kind === 'unassigned'
        ? 'bg-warn-tint border-warn-line text-warn border-dashed'
        : view.kind === 'provisional'
          ? 'bg-sunken border-line text-fg2 border-dashed'
          : 'bg-chip border-line text-fg2 border-solid'
  const clickable = !!listingId
  const inner = (
    <>
      <span
        data-chip={view.kind}
        className={`inline-block min-w-0 max-w-full rounded-md border px-2 py-0.5 ${compact ? 'text-[11px]' : 'text-xs'} font-medium ${style}`}
      >
        <ChipLabel label={view.label} />
      </span>
      {view.badge && (
        <span
          data-conflict
          className={`shrink-0 inline-flex items-center rounded-md border border-bad-line bg-bad-tint text-bad px-1.5 py-0.5 ${compact ? 'text-[11px]' : 'text-xs'} font-semibold`}
        >
          {view.badge}
        </span>
      )}
    </>
  )
  const name = `Factory: ${view.label}${view.badge ? `, title says ${view.badge}` : ''}`
  return (
    <>
      {clickable ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={name}
          data-factory-chip
          className="min-h-11 max-w-full min-w-0 inline-flex items-center gap-1 text-left"
        >
          {inner}
        </button>
      ) : (
        <span className="max-w-full min-w-0 inline-flex items-center gap-1" aria-label={name} data-factory-chip>
          {inner}
        </span>
      )}
      {open && (
        <ListingFactorySheet
          listingId={listingId}
          title={title}
          fallback={info}
          onClose={() => setOpen(false)}
          onChanged={(next) => {
            onChanged?.(next)
          }}
        />
      )}
    </>
  )
}

/**
 * One listing's factory, in full: the factory, trip, letter, how and when it
 * was locked and by whom; the conflict in words; every ledger row; and for
 * admins, Change factory (a select, a note, then a confirm that says what
 * changes and what does not).
 */
export function ListingFactorySheet({
  listingId,
  title,
  fallback,
  onClose,
  onChanged,
}: {
  listingId: string
  title?: string
  fallback?: ChipInfo | null
  onClose: () => void
  onChanged: (next: ListingFactory) => void
}) {
  const admin = useIsAdmin()
  const [state, setState] = useState<ListingFactory | null>(null)
  const [legacy, setLegacy] = useState('')
  const [error, setError] = useState('')
  const [factories, setFactories] = useState<FactoryRow[] | null>(null)
  const [changing, setChanging] = useState(false)
  const [target, setTarget] = useState('')
  const [note, setNote] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')

  useEffect(() => {
    let live = true
    api
      .listingFactories({ listing_ids: [listingId] })
      .then((r) => {
        if (!live) return
        if (r.source !== 'truth') setLegacy(r.why || 'Factory locks are not set up yet.')
        setState(r.listings[0] ?? null)
      })
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.display : String(e)))
    return () => {
      live = false
    }
  }, [listingId])

  useEffect(() => {
    if (!changing || factories) return
    api
      .factoryTrips()
      .then((t) => setFactories(t.factories))
      .catch((e: unknown) => setError(e instanceof ApiError ? e.display : String(e)))
  }, [changing, factories])

  const view = chipView(state ?? fallback)
  const currentId = state?.factory_id ?? fallback?.factory_id ?? ''
  const currentName = state?.factory ?? fallback?.factory ?? ''
  const targetName = factories?.find((f) => f.factory_id === target)?.name ?? state?.conflict?.says_factory ?? ''

  function startChange(to = '') {
    setChanging(true)
    setTarget(to)
    setConfirming(!!to)
    setDone('')
  }

  async function apply() {
    if (!target) return
    setBusy(true)
    setError('')
    try {
      const next = await api.changeListingFactory({ listing_id: listingId, factory_id: target, expect_factory_id: currentId, note })
      setState({ ...next, history: [...(state?.history ?? []), { factory_id: next.factory_id, factory: next.factory, trip: next.trip, letter: next.letter, source: 'manual', locked_at: new Date().toISOString(), by: 'you', note }] })
      setDone(`Now ${next.factory}. Future exports and new AWBs use it.`)
      setChanging(false)
      setConfirming(false)
      onChanged(next)
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }

  const facts: [string, string][] = state
    ? [
        ['Factory', state.factory],
        ['Trip', state.trip || '—'],
        ['Letter', state.letter ? `(${state.letter})` : '—'],
        ['How', state.state === 'unlocked' ? 'not locked yet' : sourceText(state.source)],
        ['When', whenText(state.locked_at) || '—'],
        ['By', state.by || '—'],
      ]
    : []

  return (
    <Sheet title={title ? `Factory · ${title}` : 'Listing factory'} onClose={onClose} closeDisabled={busy} label="Listing factory">
      <div className="space-y-3" data-listing-factory>
        {view && (
          <div className="flex flex-wrap items-center gap-2">
            <FactoryChipStatic info={state ?? fallback} />
            <span className="text-xs text-faint font-mono break-all">{listingId}</span>
          </div>
        )}
        {legacy && <p className="text-xs text-warn break-words">{legacy} The Factories table decides for now.</p>}
        {error && <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>}
        {done && <p className="text-xs text-ok bg-ok-tint border border-ok-line rounded-lg px-3 py-2">{done}</p>}
        {!state && !error && !legacy && <p className="text-sm text-faint">Loading…</p>}

        {state && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="text-fg min-w-0 break-words">{v}</dd>
              </div>
            ))}
          </dl>
        )}

        {state?.unassigned_reason && <p className="text-sm text-warn break-words">{reasonText(state.unassigned_reason)}</p>}

        {state?.conflict && (
          <div className="rounded-lg border border-bad-line bg-bad-tint px-3 py-2 space-y-2">
            <p className="text-sm text-bad break-words">
              {state.conflict.source === 'sheet_edit'
                ? `The Factories sheet was edited to say ${state.conflict.says_factory}. It stays ${state.factory} until you choose.`
                : `The title now says (${state.conflict.letter}), which on ${state.trip} is ${state.conflict.says_factory}. It stays ${state.factory} until you choose.`}
            </p>
            {admin && (
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => startChange(state.factory_id)}
                  className="min-h-11 px-3 py-1.5 rounded-lg border border-line bg-raised text-sm text-fg2 max-w-full min-w-0 inline-flex items-center text-left"
                >
                  <span className="block whitespace-normal break-words min-w-0">Keep {state.factory}</span>
                </button>
                <button
                  onClick={() => startChange(state.conflict!.says_factory_id)}
                  className="min-h-11 px-3 py-1.5 rounded-lg bg-accent text-sm font-semibold text-white max-w-full min-w-0 inline-flex items-center text-left"
                >
                  <span className="block whitespace-normal break-words min-w-0">Change to {state.conflict.says_factory}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {admin && state && !changing && !legacy && (
          <button
            onClick={() => startChange('')}
            className="w-full min-h-11 rounded-lg border border-line text-sm font-medium text-fg2"
          >
            Change factory
          </button>
        )}

        {changing && !confirming && (
          <div className="space-y-2 rounded-lg border border-line2 bg-sunken p-3">
            <label className="block text-xs text-muted" htmlFor="change-factory">
              New factory
            </label>
            <WrapSelect
              id="change-factory"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              tone="raised"
              shown={(target && (factories ?? []).find((f) => f.factory_id === target)?.name) || (factories ? 'Choose a factory' : 'Loading…')}
              empty={!target}
            >
              <option value="">{factories ? 'Choose a factory' : 'Loading…'}</option>
              {(factories ?? [])
                .filter((f) => f.active || f.factory_id === currentId)
                .map((f) => (
                  <option key={f.factory_id} value={f.factory_id}>
                    {f.name}
                  </option>
                ))}
            </WrapSelect>
            <label className="block text-xs text-muted" htmlFor="change-note">
              Why (optional)
            </label>
            <input
              id="change-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Wrong letter on the title"
              className="w-full min-h-11 bg-raised border border-line rounded-lg px-2.5 text-sm text-fg"
            />
            <div className="flex gap-2">
              <button onClick={() => setChanging(false)} className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2">
                Cancel
              </button>
              <button
                onClick={() => setConfirming(true)}
                disabled={!target}
                className="flex-1 min-h-11 rounded-lg bg-accent disabled:opacity-50 text-sm font-semibold text-white"
              >
                Next
              </button>
            </div>
          </div>
        )}

        {changing && confirming && (
          <div className="space-y-2 rounded-lg border border-accent/40 bg-sunken p-3" data-change-confirm>
            <p className="text-sm text-fg break-words">
              {target === currentId
                ? `Keep ${currentName}. Recorded by hand, so the title's letter no longer flags it.`
                : `Future exports and new AWBs use ${targetName}. Files and AWBs already made keep ${currentName}.`}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => {
                  setConfirming(false)
                  if (target === currentId) setChanging(false)
                }}
                disabled={busy}
                className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2"
              >
                Back
              </button>
              <button
                onClick={() => void apply()}
                disabled={busy}
                className="flex-1 min-h-11 rounded-lg bg-accent disabled:opacity-50 text-sm font-semibold text-white"
              >
                {busy ? 'Saving…' : target === currentId ? `Keep ${currentName}` : `Change to ${targetName}`}
              </button>
            </div>
          </div>
        )}

        {state?.history && state.history.length > 0 && (
          <section className="space-y-1">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">History</p>
            <ul className="divide-y divide-hair rounded-lg border border-line2">
              {state.history.map((h, i) => (
                <li key={i} className="px-3 py-2 text-xs">
                  <p className="text-fg break-words">
                    {h.factory || 'Pinned to ' + h.trip}
                    {h.letter ? ` · (${h.letter})` : ''} · {sourceText(h.source)}
                  </p>
                  <p className="text-faint break-words">
                    {[h.trip, whenText(h.locked_at), h.by, h.note].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Sheet>
  )
}

/**
 * The chip's words. A long factory name wraps (never cut, spec 7.2), and the
 * state words ("· not locked yet", "· by hand") never break apart, so a
 * provisional chip can never read like a locked one at 320 px.
 */
function ChipLabel({ label }: { label: string }) {
  const at = label.indexOf(' · ')
  if (at < 0) return <span className="break-words">{label}</span>
  return (
    <span className="break-words">
      {label.slice(0, at)}{' '}
      <span className="whitespace-nowrap" data-chip-state>
        {label.slice(at + 1)}
      </span>
    </span>
  )
}

/** The chip without a button, for inside the sheet. */
function FactoryChipStatic({ info }: { info: ChipInfo | null | undefined }) {
  const view = chipView(info)
  if (!view) return null
  const style =
    view.kind === 'unassigned'
      ? 'bg-warn-tint border-warn-line text-warn border-dashed'
      : view.kind === 'provisional'
        ? 'bg-sunken border-line text-fg2 border-dashed'
        : 'bg-chip border-line text-fg2'
  return (
    <span className="inline-flex items-center gap-1 min-w-0 max-w-full">
      <span className={`inline-block min-w-0 max-w-full rounded-md border px-2 py-0.5 text-sm font-medium ${style}`}>
        <ChipLabel label={view.label} />
      </span>
      {view.badge && (
        <span className="shrink-0 rounded-md border border-bad-line bg-bad-tint text-bad px-1.5 py-0.5 text-sm font-semibold">{view.badge}</span>
      )}
    </span>
  )
}
