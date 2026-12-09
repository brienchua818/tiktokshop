import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  api,
  ApiError,
  type FactoryRow,
  type FactoryTrips as TripsAnswer,
  type SheetLetter,
  type Trip,
  type WaitingListing,
  type TripMigration,
  type TripSwitch,
} from '../lib/api'
import type { SignedInUser } from '../types'
import Icon from '../ui/Icon'
import Sheet from '../factory/Sheet'
import { ListingFactorySheet } from '../factory/FactoryChip'
import { cleanLetter, letterErrors, letterSummary, whenText, type LetterDraft } from '../factory/lock'
import { forgetActiveTrip } from '../factory/ActiveTrip'
import WrapSelect from '../factory/WrapSelect'

/**
 * More → Factories & trips (docs/factory-trips.md 7.2).
 *
 * A listing title's "(A)" means a factory, but only on one trip: A is Malani
 * in India and a Chinese factory in China. So each trip has its own letter
 * map, exactly one trip is active, and a listing's factory is read ONCE
 * through the active trip's map and then locked onto the listing id. This
 * screen is where Brien keeps the Factory list, types a trip's letters and
 * sets it active before going live. Listers see it all, read-only.
 */
export default function FactoryTrips({ me }: { me: SignedInUser & { admin?: boolean } }) {
  const admin = !!me.admin
  const [data, setData] = useState<TripsAnswer | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [editTrip, setEditTrip] = useState<Trip | 'new' | null>(null)
  // "Add D to China Dec 2026" from an Unassigned listing: the editor opens with a D row ready.
  const [addLetter, setAddLetter] = useState('')
  const [activate, setActivate] = useState<Trip | null>(null)
  const [editFactory, setEditFactory] = useState<FactoryRow | 'new' | null>(null)
  const [conflict, setConflict] = useState<{ id: string; title: string } | null>(null)
  const [showConflicts, setShowConflicts] = useState(false)
  const [showWaiting, setShowWaiting] = useState(false)
  const [lookup, setLookup] = useState('')
  // Listings the migration wrote where tonight's AWB tools read another factory: kept on screen after the write.
  const [toCheck, setToCheck] = useState<TripMigration['verify_mismatches']>([])
  const openTrip = (t: Trip | 'new', letter = '') => {
    setAddLetter(letter)
    setEditTrip(t)
  }

  const load = useCallback(async () => {
    setError('')
    try {
      setData(await api.factoryTrips())
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const active = data?.trips.find((t) => t.trip_id === data.active_trip_id) ?? null
  const others = (data?.trips ?? []).filter((t) => t.trip_id !== data?.active_trip_id)
  const draftNext = others.find((t) => t.status === 'Draft') ?? null

  return (
    <div className="space-y-3" data-factory-trips>
      <Header />
      {note && <p className="text-xs text-ok bg-ok-tint border border-ok-line rounded-lg px-3 py-2 break-words">{note}</p>}
      {error && <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>}
      {!data && !error && <p className="text-sm text-faint py-8 text-center">Loading…</p>}

      {data && !data.migrated && data.unreadable && (
        // The tabs exist but a header was changed by hand. Migrate would be
        // refused (it never writes over a tab it cannot read), so it is not offered.
        <section className="bg-raised border border-bad-line rounded-xl p-3 space-y-2" aria-label="Trip tabs unreadable" data-trips-unreadable>
          <p className="text-sm text-fg font-medium">The factory trip tabs cannot be read</p>
          <p className="text-xs text-muted break-words">{data.why}</p>
          <p className="text-xs text-fg2 break-words">
            Until they are fixed, factories come from the old Factories table and nothing is locked. Put the column
            heading back as it was in the J&amp;T AWB sheet, then pull to refresh.
          </p>
          {data.sheet_url && (
            <a href={data.sheet_url} target="_blank" rel="noreferrer" className="min-h-11 inline-flex items-center px-4 rounded-lg border border-line text-sm text-fg2">
              Open the sheet
            </a>
          )}
        </section>
      )}

      {data && !data.migrated && !data.unreadable && (
        <Migrate data={data} admin={admin} onDone={(m, check) => { setNote(m); setToCheck(check); forgetActiveTrip(); void load() }} />
      )}

      {data?.migrated && (
        <>
          {toCheck.length > 0 && (
            <section className="bg-raised border border-bad-line rounded-xl p-3 space-y-2" aria-label="Listings to check" data-migration-check>
              <p className="text-sm text-fg font-medium">
                Check {toCheck.length} listing{toCheck.length === 1 ? '' : 's'}: the AWB tools may read another factory
              </p>
              <MismatchList items={toCheck} onOpen={(id) => setConflict({ id, title: '' })} />
              <button onClick={() => setToCheck([])} className="min-h-11 px-3 rounded-lg border border-line text-sm text-fg2">
                Done checking
              </button>
            </section>
          )}
          {/* The active trip, first: what every new listing's letter means right now. */}
          <section className="bg-raised border border-accent/40 rounded-xl p-3 space-y-2" aria-label="Active trip">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Active trip</p>
            {active ? (
              <>
                <div className="flex items-start gap-2 min-w-0">
                  <h2 className="text-lg font-semibold text-fg flex-1 min-w-0 break-words">{active.name}</h2>
                  <StatusPill status="Active" />
                </div>
                <p className="text-xs text-muted break-words">
                  Active since {whenText(active.activated_at) || '—'}
                  {active.activated_by ? ` by ${active.activated_by}` : ''}
                </p>
                <p className="text-sm text-fg2">
                  {active.letters.length} letter{active.letters.length === 1 ? '' : 's'} · {active.locked_count} listing
                  {active.locked_count === 1 ? '' : 's'} locked
                  {active.pinned_count ? ` · ${active.pinned_count} waiting for a letter` : ''}
                </p>
                <LetterGrid trip={active} />
                {admin && (
                  <div className="flex gap-2">
                    <button onClick={() => openTrip(active)} className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2 font-medium">
                      Edit letters
                    </button>
                    {/* The next step is a Draft (China's letters, ready to go live) or making one. Never a Closed
                        trip: during the China live this button must not lead back to India's letters. */}
                    <button
                      onClick={() => (draftNext ? setActivate(draftNext) : openTrip('new'))}
                      className="flex-1 min-h-11 rounded-lg bg-accent text-sm text-white font-semibold"
                    >
                      {draftNext ? 'Switch trip' : 'New trip'}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm text-warn">No trip is active: every new listing&rsquo;s letter is Unassigned until one is. Set a trip active below.</p>
            )}
          </section>

          {data.conflicts.length + (data.sheet_letters?.length ?? 0) > 0 && (
            <section className="bg-raised border border-bad-line rounded-xl overflow-hidden" aria-label="Conflicts">
              <button
                onClick={() => setShowConflicts((v) => !v)}
                aria-expanded={showConflicts}
                className="w-full min-h-14 flex items-center gap-3 px-3 text-left"
              >
                <Icon name="warning" className="text-bad shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-fg font-medium">
                    Conflicts ({data.conflicts.length + (data.sheet_letters?.length ?? 0)})
                  </span>
                  <span className="block text-xs text-faint">
                    {data.sheet_letters?.length
                      ? 'Letters changed on the Factories sheet, and titles that disagree with their lock'
                      : 'A title’s letter no longer matches its locked factory'}
                  </span>
                </span>
                <Icon name="chevron-down" size={16} className={`text-ghost shrink-0 ${showConflicts ? 'rotate-180' : ''}`} />
              </button>
              {showConflicts && (
                <ul className="divide-y divide-hair border-t border-hair">
                  {(data.sheet_letters ?? []).map((p) => (
                    <SheetLetterRow
                      key={`${p.trip_id}-${p.letter}`}
                      item={p}
                      admin={admin}
                      onDone={(m) => {
                        setNote(m)
                        void load()
                      }}
                      onError={setError}
                    />
                  ))}
                  {data.conflicts.map((c) => (
                    <li key={c.listing_id} className="px-3 py-2.5 space-y-1.5" data-conflict-row>
                      <p className="text-sm text-fg break-words">{c.title || c.listing_id}</p>
                      <p className="text-xs text-muted break-words">
                        Locked to {c.factory} ({c.trip}) ·{' '}
                        <span className="text-bad">
                          {c.source === 'sheet_edit' ? `the sheet says ${c.says_factory}` : `title says (${c.says_letter}) = ${c.says_factory}`}
                        </span>
                      </p>
                      <button
                        onClick={() => setConflict({ id: c.listing_id, title: c.title })}
                        className="min-h-11 px-3 rounded-lg border border-line text-sm text-fg2"
                      >
                        {admin ? `Keep ${c.factory} or change…` : 'See why'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {(data.waiting?.length ?? 0) > 0 && (
            <section className="bg-raised border border-warn-line rounded-xl overflow-hidden" aria-label="Unassigned" data-waiting>
              <button
                onClick={() => setShowWaiting((v) => !v)}
                aria-expanded={showWaiting}
                className="w-full min-h-14 flex items-center gap-3 px-3 text-left"
              >
                <Icon name="warning" className="text-warn shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-fg font-medium">Unassigned ({data.waiting!.length})</span>
                  <span className="block text-xs text-faint">Their letter is not on the trip they were first seen on</span>
                </span>
                <Icon name="chevron-down" size={16} className={`text-ghost shrink-0 ${showWaiting ? 'rotate-180' : ''}`} />
              </button>
              {showWaiting && (
                <ul className="divide-y divide-hair border-t border-hair">
                  {data.waiting!.map((w) => (
                    <WaitingRow
                      key={w.listing_id}
                      item={w}
                      trip={data.trips.find((t) => t.trip_id === w.trip_id) ?? null}
                      admin={admin}
                      onAdd={(t, letter) => openTrip(t, letter)}
                      onOpen={() => setConflict({ id: w.listing_id, title: w.title })}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}

          <section className="space-y-2" aria-label="Trips">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-semibold tracking-wide text-muted uppercase flex-1">Trips</h2>
              {admin && (
                <button onClick={() => openTrip('new')} className="min-h-11 px-3 rounded-lg bg-accent text-sm font-semibold text-white inline-flex items-center gap-1.5">
                  <Icon name="plus" size={16} />
                  New trip
                </button>
              )}
            </div>
            <ul className="space-y-2">
              {data.trips.map((t) => (
                <li key={t.trip_id} className="bg-raised border border-line2 rounded-xl p-3 space-y-1.5" data-trip={t.status}>
                  <div className="flex items-start gap-2 min-w-0">
                    <p className="text-[15px] font-semibold text-fg flex-1 min-w-0 break-words">{t.name}</p>
                    <StatusPill status={t.status} />
                  </div>
                  <p className="text-xs text-fg2 break-words">{letterSummary(t)}</p>
                  <p className="text-xs text-faint">
                    {t.locked_count} locked
                    {t.pinned_count ? ` · ${t.pinned_count} waiting for a letter` : ''}
                    {t.status === 'Closed' && t.closed_at ? ` · closed ${whenText(t.closed_at)}` : ''}
                  </p>
                  {admin && (
                    <div className="flex gap-2 pt-0.5">
                      <button onClick={() => openTrip(t)} className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2">
                        Edit
                      </button>
                      {t.status === 'Draft' && (
                        <button onClick={() => setActivate(t)} className="flex-1 min-h-11 rounded-lg border border-accent text-sm font-semibold text-accent">
                          Set active
                        </button>
                      )}
                      {/* A Closed trip can come back, but quietly: its letters (India's A = Malani) would read every new listing. */}
                      {t.status === 'Closed' && (
                        <button onClick={() => setActivate(t)} className="flex-1 min-h-11 rounded-lg border border-line text-sm text-muted">
                          Reopen…
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section className="bg-raised border border-line2 rounded-xl overflow-hidden" aria-label="Factory list">
            <div className="flex items-center gap-2 px-3 pt-2">
              <h2 className="text-xs font-semibold tracking-wide text-muted uppercase flex-1">Factory list ({data.factories.length})</h2>
              {admin && (
                <button onClick={() => setEditFactory('new')} className="min-h-11 px-2 -mr-1 text-sm font-semibold text-accent inline-flex items-center gap-1">
                  <Icon name="plus" size={16} />
                  Add factory
                </button>
              )}
            </div>
            <ul className="divide-y divide-hair">
              {data.factories.map((f) => {
                const row = (
                  <>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-fg break-words">{f.name}</span>
                      <span className="block text-xs text-faint break-words">
                        {[f.pickup || 'No pickup profile', `${f.locked_count ?? 0} locked`].join(' · ')}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 text-xs font-semibold rounded-md px-2 py-0.5 ${f.active ? 'bg-ok-tint text-ok' : 'bg-chip text-muted'}`}
                    >
                      {f.active ? 'Active' : 'Inactive'}
                    </span>
                  </>
                )
                return (
                  <li key={f.factory_id}>
                    {admin ? (
                      <button onClick={() => setEditFactory(f)} className="w-full min-h-14 px-3 py-2 flex items-center gap-3 text-left">
                        {row}
                        <Icon name="chevron-right" size={16} className="text-ghost shrink-0" />
                      </button>
                    ) : (
                      <div className="min-h-14 px-3 py-2 flex items-center gap-3">{row}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>

          {/* Any listing's factory by its id: where it is locked, its history and (admins) Change factory. */}
          <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2" aria-label="Look up a listing">
            <label htmlFor="listing-lookup" className="block text-xs font-semibold tracking-wide text-muted uppercase">
              A listing&rsquo;s factory
            </label>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                const id = lookup.replace(/[^0-9]/g, '')
                if (id) setConflict({ id, title: '' })
              }}
            >
              <input
                id="listing-lookup"
                value={lookup}
                onChange={(e) => setLookup(e.target.value)}
                inputMode="numeric"
                enterKeyHint="search"
                autoComplete="off"
                placeholder="Listing ID"
                className="flex-1 min-w-0 min-h-11 bg-sunken border border-line rounded-lg px-3 text-base text-fg font-mono outline-none focus:border-accent"
              />
              <button
                type="submit"
                disabled={!lookup.replace(/[^0-9]/g, '')}
                className="min-h-11 px-4 rounded-lg border border-line text-sm text-fg2 font-medium disabled:opacity-50 shrink-0"
              >
                Show
              </button>
            </form>
            <p className="text-xs text-faint break-words">
              Or tap the factory chip on a listing in Orders or Live listing.{admin ? ' Change factory is in there.' : ''}
            </p>
          </section>

          {admin && <Tools data={data} onNote={setNote} onError={setError} />}

          <p className="text-xs text-faint px-1">
            The &ldquo;Factories&rdquo; tab of the J&amp;T AWB sheet is kept from this screen for the AWB tools: the
            active trip&rsquo;s letters, and every locked listing under its factory. Edit here, not there.
          </p>
        </>
      )}

      {editTrip && data && (
        <TripEditor
          trip={editTrip === 'new' ? null : editTrip}
          addLetter={addLetter}
          trips={data.trips}
          factories={data.factories}
          onClose={() => setEditTrip(null)}
          onFactoryAdded={(f) => setData((d) => (d ? { ...d, factories: [...d.factories, f] } : d))}
          onSaved={(msg, activateNow) => {
            setEditTrip(null)
            setNote(msg)
            void load().then(() => {
              if (activateNow) setActivate(activateNow)
            })
          }}
        />
      )}
      {activate && data && (
        <SetActive
          trip={activate}
          trips={data.trips}
          activeTripId={data.active_trip_id}
          onPick={setActivate}
          onClose={() => setActivate(null)}
          onDone={(msg) => {
            setActivate(null)
            setNote(msg)
            void load()
          }}
        />
      )}
      {editFactory && (
        <FactoryEditor
          factory={editFactory === 'new' ? null : editFactory}
          onClose={() => setEditFactory(null)}
          onSaved={(f) => {
            setEditFactory(null)
            setNote(`${f.name} saved.`)
            void load()
          }}
        />
      )}
      {conflict && (
        <ListingFactorySheet
          listingId={conflict.id}
          title={conflict.title}
          onClose={() => setConflict(null)}
          onChanged={() => void load()}
        />
      )}
    </div>
  )
}

/**
 * A letter re-pointed or switched off on the Factories sheet (an AWB tool's
 * Manage factories, or a hand edit). Never applied by itself: a sheet saved
 * from a page loaded before a trip switch would otherwise rewrite the new
 * trip's letters. Apply changes that trip's letter (locks already made keep
 * their factory); Ignore keeps it.
 */
function SheetLetterRow({
  item,
  admin,
  onDone,
  onError,
}: {
  item: SheetLetter
  admin: boolean
  onDone: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [busy, setBusy] = useState(false)
  async function decide(decision: 'apply' | 'ignore') {
    setBusy(true)
    try {
      const r = await api.resolveSheetLetter({ trip_id: item.trip_id, letter: item.letter, decision })
      onDone(decision === 'apply' ? `Applied: ${r.said}.` : `Kept: ${r.said}.`)
    } catch (e: unknown) {
      onError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }
  const said = item.remove ? 'switched off' : `${item.to_factory}`
  return (
    <li className="px-3 py-2.5 space-y-1.5" data-sheet-letter-row>
      <p className="text-sm text-fg break-words">
        Sheet {item.added ? 'added' : 'changed'} letter <span className="font-mono font-semibold">{item.letter}</span> on {item.trip}
      </p>
      {item.added ? (
        <p className="text-xs text-muted break-words">
          Not on {item.trip} · <span className="text-bad">the sheet says {said}</span>, as on {item.seen_on || 'a closed trip'}.
          Most likely an old page saved that trip&apos;s table back, so it was not added by itself.
        </p>
      ) : (
        <p className="text-xs text-muted break-words">
          Now {item.from_factory} · <span className="text-bad">the sheet says {said}</span>. Listings already locked keep their
          factory either way.
        </p>
      )}
      {admin && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void decide('apply')}
            disabled={busy}
            className="min-h-11 px-3 rounded-lg border border-accent text-sm font-semibold text-accent disabled:opacity-50 whitespace-normal break-words text-left"
          >
            {item.remove ? `Remove ${item.letter}` : item.added ? `Add ${item.letter} = ${item.to_factory}` : `Apply: ${item.letter} = ${item.to_factory}`}
          </button>
          <button
            onClick={() => void decide('ignore')}
            disabled={busy}
            className="min-h-11 px-3 rounded-lg border border-line text-sm text-fg2 disabled:opacity-50 whitespace-normal break-words text-left"
          >
            {item.added ? `Don't add ${item.letter}` : `Keep ${item.from_factory}`}
          </button>
        </div>
      )}
    </li>
  )
}

/**
 * A listing pinned to a trip without its letter (3.3): Unassigned, never
 * guessed. Adding the letter to that trip resolves it; the next write path
 * that meets the listing locks it there.
 */
function WaitingRow({
  item,
  trip,
  admin,
  onAdd,
  onOpen,
}: {
  item: WaitingListing
  trip: Trip | null
  admin: boolean
  onAdd: (t: Trip, letter: string) => void
  onOpen: () => void
}) {
  return (
    <li className="px-3 py-2.5 space-y-1.5" data-waiting-row>
      <p className="text-sm text-fg break-words">{item.title || item.listing_id}</p>
      <p className="text-xs text-muted break-words">
        {item.letter ? (
          <>
            <span className="font-mono font-semibold text-warn">({item.letter})</span> is not a letter of {item.trip}
          </>
        ) : (
          `No letter in its title · first seen on ${item.trip}`
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {admin && trip && item.letter && (
          <button
            onClick={() => onAdd(trip, item.letter)}
            className="min-h-11 px-3 rounded-lg border border-accent text-sm font-semibold text-accent whitespace-normal break-words text-left"
          >
            Add {item.letter} to {trip.name}
          </button>
        )}
        <button onClick={onOpen} className="min-h-11 px-3 rounded-lg border border-line text-sm text-fg2">
          {admin ? 'Details or change' : 'Details'}
        </button>
      </div>
    </li>
  )
}

function Header() {
  return (
    <div className="flex items-center gap-2">
      <Link to="/more" className="min-h-11 min-w-11 -ml-2 inline-flex items-center justify-center text-muted" aria-label="Back to More">
        <Icon name="chevron-right" size={20} className="rotate-180" />
      </Link>
      <h1 className="text-base font-semibold text-fg">Factories &amp; trips</h1>
    </div>
  )
}

function StatusPill({ status }: { status: Trip['status'] }) {
  const cls =
    status === 'Active' ? 'bg-ok-tint text-ok' : status === 'Draft' ? 'bg-info-tint text-info' : 'bg-chip text-muted'
  return <span className={`shrink-0 text-xs font-semibold rounded-md px-2 py-0.5 ${cls}`}>{status}</span>
}

/** The active trip's letters as a grid of "A Malani" tiles: a letter is never cut, a long name wraps. */
function LetterGrid({ trip }: { trip: Trip }) {
  if (!trip.letters.length) return <p className="text-sm text-warn">No letters yet.</p>
  return (
    <ul className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
      {trip.letters.map((l) => (
        <li key={l.letter} className="flex items-start gap-2 rounded-lg bg-sunken border border-line2 px-2 py-1.5 min-w-0">
          <span className="shrink-0 min-w-7 text-center font-mono text-sm font-semibold text-accent">{l.letter}</span>
          <span className={`text-sm min-w-0 break-words ${l.active ? 'text-fg' : 'text-muted line-through'}`}>{l.factory}</span>
        </li>
      ))}
    </ul>
  )
}

/** Before migration: what it does, a dry run, then the write. */
/** "7100… locked to Malani · tonight's AWB tools read Samarth", each with a way to open the listing's factory. */
function MismatchList({ items, onOpen }: { items: TripMigration['verify_mismatches']; onOpen?: (id: string) => void }) {
  return (
    <ul className="divide-y divide-hair rounded-lg border border-line2 bg-sunken" data-mismatch-list>
      {items.map((m) => (
        <li key={m.listing_id} className="flex items-center gap-2 px-2.5 py-1.5 min-w-0">
          <span className="min-w-0 flex-1 text-xs text-fg2 break-words">
            <span className="font-mono text-fg break-all">{m.listing_id}</span> locked to <b className="text-fg">{m.lock}</b>
            {' · '}
            <span className="text-bad">tonight&rsquo;s AWB tools read {m.old_reader || 'Unassigned'}</span>
          </span>
          {onOpen && (
            <button onClick={() => onOpen(m.listing_id)} className="shrink-0 min-h-11 px-3 rounded-lg border border-line text-sm text-fg2">
              Open
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

function Migrate({
  data,
  admin,
  onDone,
}: {
  data: TripsAnswer
  admin: boolean
  onDone: (msg: string, toCheck: TripMigration['verify_mismatches']) => void
}) {
  const [plan, setPlan] = useState<TripMigration | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A dry run with disagreements: Write it waits until the list was looked at.
  const [checked, setChecked] = useState(false)
  async function run(dry: boolean) {
    setBusy(true)
    setError('')
    try {
      const r = await api.migrateFactoryTrips(dry)
      if (dry) {
        setPlan(r)
        setChecked(false)
      } else
        onDone(
          r.ok
            ? `Migrated: ${r.locks_added} listings locked to their factories.`
            : `Migrated with ${r.verify_mismatches.length} listing${r.verify_mismatches.length === 1 ? '' : 's'} to check (listed below).`,
          r.ok ? [] : r.verify_mismatches,
        )
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="bg-raised border border-warn-line rounded-xl p-3 space-y-2.5" aria-label="Migrate">
      <p className="text-sm text-fg">Factory trips are not set up yet.</p>
      <p className="text-xs text-muted break-words">
        Today the Factories table decides every listing&rsquo;s factory by its letter. Migrating makes that table the trip
        &ldquo;{data.migration_trip}&rdquo; and locks every current listing to the factory it has now, so India orders stay
        right when the next trip reuses the letters.
        {data.why ? ` (${data.why})` : ''}
      </p>
      {error && <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>}
      {plan && (
        <div className="rounded-lg bg-sunken border border-line2 p-2.5 text-xs text-fg2 space-y-1 break-words" data-migration-plan>
          <p>
            {plan.factories_created.length} factories, {plan.letters_added.length} letters on {data.migration_trip}
            {plan.activated ? ', set active' : ''}.
          </p>
          <p>
            {plan.locks_added} listings locked, {plan.pins_added} waiting for a letter, {plan.no_letter} without a letter,{' '}
            {plan.already_locked} already locked.
          </p>
          {plan.letters_conflicting.length > 0 && <p className="text-warn">Left as they are: {plan.letters_conflicting.join('; ')}</p>}
          {plan.verify_mismatches.length > 0 ? (
            <>
              <p className="text-bad">
                The AWB tools would read another factory for {plan.verify_mismatches.length} listing
                {plan.verify_mismatches.length === 1 ? '' : 's'}. Check {plan.verify_mismatches.length === 1 ? 'it' : 'them'} before writing:
              </p>
              <MismatchList items={plan.verify_mismatches} />
              {admin && (
                <label className="flex items-center gap-2.5 min-h-11 text-sm text-fg">
                  <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="w-5 h-5 shrink-0 accent-accent" />
                  <span className="min-w-0 break-words">I checked these; write the locks shown</span>
                </label>
              )}
            </>
          ) : (
            <p className="text-ok">Tonight&rsquo;s AWB tools will read the same factory for every listing.</p>
          )}
        </div>
      )}
      {admin ? (
        <button
          onClick={() => void run(!plan)}
          disabled={busy || (!!plan && plan.verify_mismatches.length > 0 && !checked)}
          className="w-full min-h-11 rounded-lg bg-accent disabled:opacity-50 text-sm font-semibold text-white"
        >
          {busy ? 'Working…' : plan ? 'Write it' : `Migrate ${data.migration_trip}`}
        </button>
      ) : (
        <p className="text-xs text-faint">An admin runs the migration.</p>
      )}
    </section>
  )
}

/** Rebuild the sheet view (admin). */
function Tools({ data, onNote, onError }: { data: TripsAnswer; onNote: (s: string) => void; onError: (s: string) => void }) {
  const [busy, setBusy] = useState(false)
  async function rebuild() {
    setBusy(true)
    try {
      const r = await api.rebuildFactoriesView()
      onNote(`Factories sheet rewritten: ${r.rows} rows${r.imported.length ? `; taken in from the sheet: ${r.imported.join('; ')}` : ''}.`)
    } catch (e: unknown) {
      onError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="bg-raised border border-line2 rounded-xl p-3 space-y-2" aria-label="Sheet view">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase">Factories sheet</p>
      <p className="text-xs text-faint break-words">
        {data.view?.fingerprint_ok === false
          ? 'Someone edited the Factories tab by hand; rebuilding takes their changes in, then rewrites it.'
          : data.view?.last_written
            ? `Last written ${whenText(data.view.last_written)}.`
            : 'Written after every change here.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button onClick={() => void rebuild()} disabled={busy} className="min-h-11 px-4 rounded-lg border border-line text-sm text-fg2 disabled:opacity-50">
          {busy ? 'Rebuilding…' : 'Rebuild sheet view'}
        </button>
        {data.sheet_url && (
          <a href={data.sheet_url} target="_blank" rel="noreferrer" className="min-h-11 inline-flex items-center px-4 rounded-lg border border-line text-sm text-fg2">
            Open the sheet
          </a>
        )}
      </div>
    </section>
  )
}

let keySeq = 0
const nextKey = () => `l${++keySeq}`

/**
 * New / Edit trip: the name, then the letter map as rows of [letter][factory]
 * [remove]. Copy letters from another trip, add a factory without leaving,
 * and on a Draft trip, save and set it active in one go.
 */
function TripEditor({
  trip,
  addLetter = '',
  trips,
  factories,
  onClose,
  onSaved,
  onFactoryAdded,
}: {
  trip: Trip | null
  /** A letter to add (from an Unassigned listing): a row with it, its factory select focused. */
  addLetter?: string
  trips: Trip[]
  factories: FactoryRow[]
  onClose: () => void
  onSaved: (msg: string, activateNow: Trip | null) => void
  onFactoryAdded: (f: FactoryRow) => void
}) {
  const [name, setName] = useState(trip?.name ?? '')
  // A new trip opens with three blank rows: a China map is typed in a hurry, just before the live.
  const [rows, setRows] = useState<LetterDraft[]>(() => {
    const base = trip?.letters.length
      ? trip.letters.map((l) => ({ key: nextKey(), letter: l.letter, factory_id: l.factory_id }))
      : [0, 1, 2].map(() => ({ key: nextKey(), letter: '', factory_id: '' }))
    const want = cleanLetter(addLetter)
    if (!want || base.some((r) => r.letter === want)) return base
    const filled = base.filter((r) => r.letter || r.factory_id)
    return [...filled, { key: nextKey(), letter: want, factory_id: '' }]
  })
  // Where the keyboard goes next: the new row's letter box after Add letter,
  // the row's factory after Enter on a letter, the name box after "+ New factory…".
  const letterRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const factoryRefs = useRef<Record<string, HTMLSelectElement | null>>({})
  const newNameRef = useRef<HTMLInputElement | null>(null)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  useEffect(() => {
    if (!focusKey) return
    letterRefs.current[focusKey]?.focus()
    setFocusKey(null)
  }, [focusKey, rows])
  // Opened to add a letter: its row is the last one; bring it into view, factory first.
  useEffect(() => {
    const want = cleanLetter(addLetter)
    const row = want ? rows.find((r) => r.letter === want && !r.factory_id) : undefined
    const el = row ? factoryRefs.current[row.key] : null
    el?.scrollIntoView?.({ block: 'center' })
    el?.focus()
    // Only when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tried, setTried] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [newPickup, setNewPickup] = useState('')
  useEffect(() => {
    if (adding) newNameRef.current?.focus()
  }, [adding])
  const [pendingKey] = useState(() => {
    const want = cleanLetter(addLetter)
    return want ? (rows.find((r) => r.letter === want && !r.factory_id)?.key ?? '') : ''
  })
  const errors = useMemo(() => letterErrors(rows, factories, trip?.letters ?? []), [rows, factories, trip])
  // A row with neither a letter nor a factory is dropped on save, so it is never marked wrong.
  const shown = Object.fromEntries(
    Object.entries(errors).filter(([k]) => {
      const r = rows.find((x) => x.key === k)
      if (!r || (!r.letter && !r.factory_id)) return false
      // The row opened for "Add D to …" is not wrong yet: it says so once the owner saves or picks.
      if (!tried && r.key === pendingKey && !r.factory_id) return false
      return tried || !!r.letter
    }),
  )

  function set(key: string, patch: Partial<LetterDraft>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }

  // Copy letters from another trip: rows already typed are only replaced after "Replace", and Undo brings them back.
  const [copyAsk, setCopyAsk] = useState<Trip | null>(null)
  const [undo, setUndo] = useState<{ rows: LetterDraft[]; from: string } | null>(null)
  function copyFrom(id: string) {
    const from = trips.find((t) => t.trip_id === id)
    if (!from) return
    if (rows.some((r) => r.letter || r.factory_id)) setCopyAsk(from)
    else doCopy(from)
  }
  function doCopy(from: Trip) {
    setUndo({ rows, from: from.name })
    setCopyAsk(null)
    setRows(from.letters.map((l) => ({ key: nextKey(), letter: l.letter, factory_id: l.factory_id })))
  }

  async function addFactory(forKey: string) {
    const n = newName.trim()
    if (!n) return
    setBusy(true)
    setError('')
    try {
      const pickup = newPickup.trim()
      const f = await api.saveFactory(pickup ? { name: n, pickup } : { name: n })
      onFactoryAdded(f)
      set(forKey, { factory_id: f.factory_id })
      setAdding(null)
      setNewName('')
      setNewPickup('')
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function save(andActivate: boolean) {
    setTried(true)
    if (!name.trim()) {
      setError('Give the trip a name, such as "China Dec 2026".')
      return
    }
    const filled = rows.filter((r) => r.letter || r.factory_id)
    if (Object.keys(letterErrors(filled, factories, trip?.letters ?? [])).length) {
      setError('Fix the letters marked below first.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const r = await api.saveTrip({
        trip_id: trip?.trip_id,
        name: name.trim(),
        letters: filled.map((x) => ({ letter: cleanLetter(x.letter), factory_id: x.factory_id })),
        expect_version: trip?.version,
      })
      const saved: Trip = {
        ...(trip ?? { activated_at: '', activated_by: '', closed_at: '', notes: '', locked_count: 0, pinned_count: 0, status: 'Draft' as const }),
        trip_id: r.trip_id,
        name: r.name,
        version: r.version,
        letters: [],
      }
      onSaved(`${r.name} saved with ${filled.length} letter${filled.length === 1 ? '' : 's'}.`, andActivate ? saved : null)
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }

  // Never offered on the ACTIVE trip: one mis-tap would put another trip's map (India's A = Malani) on the live one.
  const copyable = trip?.status === 'Active' ? [] : trips.filter((t) => t.trip_id !== trip?.trip_id && t.letters.length)
  const usable = (current: string) => factories.filter((f) => f.active || f.factory_id === current)
  const factoryLabel = (id: string) => {
    if (!id) return 'Choose a factory'
    const f = factories.find((x) => x.factory_id === id)
    return f ? `${f.name}${f.active ? '' : ' (inactive)'}` : id
  }
  const noPickup = (id: string) => {
    const f = id ? factories.find((x) => x.factory_id === id) : undefined
    return !!f && !f.pickup?.trim()
  }
  const draft = !trip || trip.status === 'Draft'

  return (
    <Sheet title={trip ? `Edit ${trip.name}` : 'New trip'} onClose={onClose} closeDisabled={busy} full label="Trip letters">
      <div className="space-y-3" data-trip-editor>
        <div className="space-y-1">
          <label htmlFor="trip-name" className="block text-xs text-muted">
            Trip name
          </label>
          <input
            id="trip-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              // "Give the trip a name" goes once there is one.
              if (e.target.value.trim()) setError((m) => (m.startsWith('Give the trip a name') ? '' : m))
            }}
            placeholder="China Dec 2026"
            className="w-full min-h-11 bg-sunken border border-line rounded-lg px-3 text-base text-fg outline-none focus:border-accent"
          />
        </div>

        <div className="flex items-end gap-2">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase flex-1">
            Letters ({rows.filter((r) => r.letter || r.factory_id).length})
          </p>
          {copyable.length > 0 && (
            <select
              aria-label="Copy letters from another trip"
              value=""
              onChange={(e) => copyFrom(e.target.value)}
              className="min-h-11 max-w-[60%] bg-sunken border border-line rounded-lg px-2 text-sm text-fg2"
            >
              <option value="">Copy letters from…</option>
              {copyable.map((t) => (
                <option key={t.trip_id} value={t.trip_id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {copyAsk && (
          <div className="rounded-lg border border-warn-line bg-sunken p-2.5 space-y-2" data-copy-ask>
            <p className="text-sm text-fg break-words">
              Replace the {rows.filter((r) => r.letter || r.factory_id).length} letter row(s) here with {copyAsk.name}&rsquo;s{' '}
              {copyAsk.letters.length}?
            </p>
            <div className="flex gap-2">
              <button onClick={() => setCopyAsk(null)} className="flex-1 min-h-11 rounded-lg border border-line text-sm text-fg2">
                Keep mine
              </button>
              <button onClick={() => doCopy(copyAsk)} className="flex-1 min-h-11 rounded-lg border border-warn-line text-sm font-semibold text-warn">
                Replace
              </button>
            </div>
          </div>
        )}
        {undo && !copyAsk && (
          <div className="flex items-center gap-2 rounded-lg bg-sunken border border-line2 px-2.5" data-copy-undo>
            <p className="flex-1 min-w-0 text-xs text-fg2 break-words py-2">Letters copied from {undo.from}.</p>
            <button
              onClick={() => {
                setRows(undo.rows)
                setUndo(null)
              }}
              className="shrink-0 min-h-11 px-3 text-sm font-semibold text-accent"
            >
              Undo
            </button>
          </div>
        )}

        <ul className="space-y-2">
          {rows.map((r, i) => (
            <li key={r.key} className="space-y-1" data-letter-row>
              <div className="flex items-center gap-2 min-w-0">
                <input
                  ref={(el) => {
                    letterRefs.current[r.key] = el
                  }}
                  aria-label={`Letter ${i + 1}`}
                  value={r.letter}
                  onChange={(e) => set(r.key, { letter: cleanLetter(e.target.value) })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      factoryRefs.current[r.key]?.focus()
                    }
                  }}
                  inputMode="text"
                  enterKeyHint="next"
                  autoCapitalize="characters"
                  autoComplete="off"
                  maxLength={4}
                  placeholder="–"
                  className={`w-16 shrink-0 min-h-11 bg-sunken border rounded-lg px-2 text-center font-mono text-base font-semibold text-fg uppercase outline-none focus:border-accent placeholder:font-normal placeholder:text-ghost ${
                    shown[r.key] ? 'border-bad-line' : 'border-line'
                  }`}
                />
                <WrapSelect
                  ref={(el) => {
                    factoryRefs.current[r.key] = el
                  }}
                  aria-label={`Factory for letter ${r.letter || i + 1}`}
                  value={r.factory_id}
                  onChange={(e) => {
                    if (e.target.value === '__new') {
                      setAdding(r.key)
                      return
                    }
                    set(r.key, { factory_id: e.target.value })
                  }}
                  boxClass="flex-1"
                  shown={factoryLabel(r.factory_id)}
                  empty={!r.factory_id}
                >
                  <option value="">Choose a factory</option>
                  {usable(r.factory_id).map((f) => (
                    <option key={f.factory_id} value={f.factory_id}>
                      {f.name}
                      {f.active ? '' : ' (inactive)'}
                    </option>
                  ))}
                  <option value="__new">+ New factory…</option>
                </WrapSelect>
                <button
                  onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : [{ key: nextKey(), letter: '', factory_id: '' }]))}
                  aria-label={`Remove letter ${r.letter || i + 1}`}
                  className="min-h-11 min-w-11 shrink-0 inline-flex items-center justify-center rounded-lg text-muted"
                >
                  <Icon name="trash" size={18} />
                </button>
              </div>
              {shown[r.key] && <p className="text-xs text-bad pl-1">{shown[r.key]}</p>}
              {/* The AWB tools need the factory's pickup profile to make its AWBs: say so where the letter is mapped. */}
              {!shown[r.key] && noPickup(r.factory_id) && (
                <p className="text-xs text-warn pl-[4.5rem] break-words" data-no-pickup>
                  No pickup profile yet: the AWB tools need one. Add it under Factory list.
                </p>
              )}
              {adding === r.key && (
                <div className="flex flex-wrap gap-2 pl-[4.5rem]">
                  <input
                    ref={newNameRef}
                    aria-label="New factory name"
                    enterKeyHint="done"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void addFactory(r.key)
                      }
                    }}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Factory name"
                    className="flex-1 basis-full min-w-0 min-h-11 bg-raised border border-line rounded-lg px-2.5 text-base text-fg"
                  />
                  <input
                    aria-label="Pickup profile (AWB tools)"
                    value={newPickup}
                    onChange={(e) => setNewPickup(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void addFactory(r.key)
                      }
                    }}
                    enterKeyHint="done"
                    placeholder="Pickup profile (AWB tools)"
                    className="flex-1 min-w-0 min-h-11 bg-raised border border-line rounded-lg px-2.5 text-base text-fg"
                  />
                  <button
                    onClick={() => void addFactory(r.key)}
                    disabled={busy || !newName.trim()}
                    className="min-h-11 px-3 rounded-lg bg-accent disabled:opacity-50 text-sm font-semibold text-white shrink-0"
                  >
                    Add
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>

        <button
          onClick={() => {
            const key = nextKey()
            setRows((rs) => [...rs, { key, letter: '', factory_id: '' }])
            setFocusKey(key)
          }}
          className="w-full min-h-11 rounded-lg border border-dashed border-line text-sm text-fg2 inline-flex items-center justify-center gap-1.5"
        >
          <Icon name="plus" size={16} />
          Add letter
        </button>

        {error && <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>}
        <p className="text-xs text-faint">
          A letter must match exactly: (AA) is AA, never A. Listings already locked keep their factory whatever you change here.
        </p>
        <div className="flex flex-col min-[400px]:flex-row gap-2 sticky -bottom-3 -mx-3 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-surface border-t border-line2">
          <button onClick={() => void save(false)} disabled={busy} className="flex-1 min-h-12 rounded-xl border border-line text-[15px] font-semibold text-fg disabled:opacity-50">
            {busy ? 'Saving…' : 'Save'}
          </button>
          {draft && (
            <button onClick={() => void save(true)} disabled={busy} className="flex-1 min-h-12 rounded-xl bg-accent text-[15px] font-semibold text-white disabled:opacity-50">
              Save and set active
            </button>
          )}
        </div>
      </div>
    </Sheet>
  )
}

/**
 * Set a trip active (3.6): the backend's figures first, in words, with
 * "Lock them to <old trip> first" on by default.
 */
function SetActive({
  trip,
  trips,
  activeTripId,
  onPick,
  onClose,
  onDone,
}: {
  trip: Trip
  trips: Trip[]
  activeTripId: string
  onPick: (t: Trip) => void
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const [figures, setFigures] = useState<TripSwitch | null>(null)
  const [lockFirst, setLockFirst] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choices = trips.filter((t) => t.trip_id !== activeTripId)

  useEffect(() => {
    let live = true
    setFigures(null)
    setError('')
    api
      .activateTrip({ trip_id: trip.trip_id, expect_active_trip_id: activeTripId, lock_previous: true, dry_run: true })
      .then((f) => live && setFigures(f))
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.display : String(e)))
    return () => {
      live = false
    }
  }, [trip.trip_id, activeTripId])

  async function go() {
    setBusy(true)
    setError('')
    try {
      const r = await api.activateTrip({ trip_id: trip.trip_id, expect_active_trip_id: activeTripId, lock_previous: lockFirst, dry_run: false })
      forgetActiveTrip()
      onDone(`${r.trip} is active.${r.locked_first ? ` ${r.locked_first} listing(s) were locked to ${r.old_trip} first.` : ''}`)
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }

  const old = figures?.old_trip || trips.find((t) => t.trip_id === activeTripId)?.name || ''
  return (
    <Sheet title={`Set ${trip.name} active`} onClose={onClose} closeDisabled={busy} label="Set active">
      <div className="space-y-3" data-set-active>
        {choices.length > 1 && (
          <select
            aria-label="Which trip"
            value={trip.trip_id}
            onChange={(e) => {
              const t = choices.find((x) => x.trip_id === e.target.value)
              if (t) onPick(t)
            }}
            className="w-full min-h-11 bg-sunken border border-line rounded-lg px-2.5 text-base text-fg"
          >
            {choices.map((t) => (
              <option key={t.trip_id} value={t.trip_id}>
                {t.name} ({t.status})
              </option>
            ))}
          </select>
        )}
        {trip.status === 'Closed' && (
          <p className="text-sm text-warn bg-warn-tint border border-warn-line rounded-lg px-3 py-2 break-words" data-reopen-warning>
            {trip.name} is closed. Reopening it brings its letters back for every new listing
            {trip.letters.length ? ` (${trip.letters.slice(0, 3).map((l) => `${l.letter} = ${l.factory}`).join(', ')})` : ''}.
          </p>
        )}
        {!figures && !error && <p className="text-sm text-faint">Counting…</p>}
        {error && <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>}
        {figures && (
          <>
            <ul className="text-sm text-fg2 space-y-1.5 list-disc pl-5 break-words">
              <li>
                From now on a new listing&rsquo;s letter means {trip.name}&rsquo;s factory:{' '}
                {figures.letters.map((l) => `${l.letter} ${l.factory}`).join(', ')}.
              </li>
              <li>
                {figures.locked} listing{figures.locked === 1 ? '' : 's'} already locked keep{figures.locked === 1 ? 's its' : ' their'}{' '}
                factory.
              </li>
              {old && (
                <li>
                  {figures.pinned_to_old} listing{figures.pinned_to_old === 1 ? '' : 's'} waiting for a letter keep
                  {figures.pinned_to_old === 1 ? 's' : ''} using {old}&rsquo;s letters.
                </li>
              )}
              {old && (
                <li>
                  {figures.unlocked_with_letter} listing{figures.unlocked_with_letter === 1 ? ' has' : 's have'} a letter but no lock
                  yet; without locking first, {figures.unlocked_with_letter === 1 ? 'it' : 'they'} would be read with {trip.name}&rsquo;s
                  letters.
                </li>
              )}
            </ul>
            {old && (
              <button
                role="switch"
                aria-checked={lockFirst}
                onClick={() => setLockFirst((v) => !v)}
                className="w-full min-h-12 flex items-center gap-3 rounded-lg border border-line2 bg-sunken px-3 text-left"
              >
                <span className="min-w-0 flex-1 text-sm text-fg break-words">Lock them to {old} first</span>
                <span className={`shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors ${lockFirst ? 'bg-accent' : 'bg-line'}`}>
                  <span className={`block w-5 h-5 rounded-full bg-raised transition-transform ${lockFirst ? 'translate-x-5' : ''}`} />
                </span>
              </button>
            )}
            <button
              onClick={() => void go()}
              disabled={busy}
              className="w-full min-h-12 rounded-xl bg-accent disabled:opacity-50 text-[15px] font-semibold text-white"
            >
              {busy ? 'Switching…' : `Set ${trip.name} active`}
            </button>
          </>
        )}
      </div>
    </Sheet>
  )
}

/** Add or edit a factory of the master list. Never deleted: made inactive. */
function FactoryEditor({ factory, onClose, onSaved }: { factory: FactoryRow | null; onClose: () => void; onSaved: (f: FactoryRow) => void }) {
  const [f, setF] = useState<FactoryRow>(
    factory ?? { factory_id: '', name: '', pickup: '', address: '', contact: '', phone: '', active: true, notes: '' },
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    setBusy(true)
    setError('')
    try {
      onSaved(await api.saveFactory(f))
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.display : String(e))
    } finally {
      setBusy(false)
    }
  }
  const field = (k: keyof FactoryRow, label: string, placeholder = '') => (
    <div className="space-y-1">
      <label htmlFor={`factory-${k}`} className="block text-xs text-muted">
        {label}
      </label>
      <input
        id={`factory-${k}`}
        value={String(f[k] ?? '')}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
        placeholder={placeholder}
        className="w-full min-h-11 bg-sunken border border-line rounded-lg px-3 text-base text-fg outline-none focus:border-accent"
      />
    </div>
  )
  return (
    <Sheet title={factory ? `Edit ${factory.name}` : 'Add factory'} onClose={onClose} closeDisabled={busy} label="Factory">
      <div className="space-y-2.5" data-factory-editor>
        {field('name', 'Name', 'Jade Kiln')}
        {field('pickup', 'Pickup profile (AWB tools)')}
        {field('address', 'Address')}
        {field('contact', 'Contact')}
        {field('phone', 'Phone')}
        {field('notes', 'Notes')}
        <div className="flex gap-1 p-1 rounded-xl bg-sunken border border-line2" role="group" aria-label="Active">
          {[true, false].map((on) => (
            <button
              key={String(on)}
              onClick={() => setF({ ...f, active: on })}
              aria-pressed={f.active === on}
              className={`flex-1 min-h-11 rounded-lg text-sm ${f.active === on ? 'bg-raised border border-line text-fg font-semibold' : 'text-faint'}`}
            >
              {on ? 'Active' : 'Inactive'}
            </button>
          ))}
        </div>
        {error && <p className="text-sm text-bad bg-bad-tint border border-bad-line rounded-lg px-3 py-2 break-words">{error}</p>}
        <button
          onClick={() => void save()}
          disabled={busy || !f.name.trim()}
          className="w-full min-h-12 rounded-xl bg-accent disabled:opacity-50 text-[15px] font-semibold text-white"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Sheet>
  )
}
