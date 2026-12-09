import { useEffect, useState } from 'react'
import { api } from '../lib/api'

/**
 * The trip in force, shown wherever a listing gets its letter (docs/factory-
 * trips.md 7.2): a listing's "(A)" is read ONCE, through the active trip's
 * letters, and locked. Forgetting to switch from India before the China live
 * would lock every new "(A)" to Malani for good, silently — so the trip is on
 * the screen before anything locks.
 *
 * One read per app session (listingFactories with no ids: the cached truth,
 * nothing else), refreshed after two minutes or after a switch in this app.
 */

export interface ActiveTrip {
  /** False until the backend answered with trips set up; nothing is shown then. */
  known: boolean
  /** The active trip's name; '' when trips are set up and none is active. */
  name: string
}

const FRESH_MS = 2 * 60 * 1000
let cached: { at: number; value: ActiveTrip } | null = null
let inflight: Promise<ActiveTrip> | null = null
const listeners = new Set<(v: ActiveTrip) => void>()

function fetchActiveTrip(): Promise<ActiveTrip> {
  if (inflight) return inflight
  if (typeof api.listingFactories !== 'function') return Promise.resolve({ known: false, name: '' })
  inflight = api
    .listingFactories({ listing_ids: [] })
    .then((r) => {
      const value: ActiveTrip =
        r && r.source === 'truth' ? { known: true, name: r.active_trip ?? '' } : { known: false, name: '' }
      cached = { at: Date.now(), value }
      listeners.forEach((l) => l(value))
      return value
    })
    .catch(() => ({ known: false, name: '' }))
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** After a trip switch or a migration in this app: every pill asks again. */
export function forgetActiveTrip() {
  cached = null
  void fetchActiveTrip()
}

/** For tests. */
export function resetActiveTrip() {
  cached = null
  inflight = null
  listeners.clear()
}

export function useActiveTrip(): ActiveTrip {
  const [value, setValue] = useState<ActiveTrip>(() => cached?.value ?? { known: false, name: '' })
  useEffect(() => {
    let live = true
    const on = (v: ActiveTrip) => live && setValue(v)
    listeners.add(on)
    if (!cached || Date.now() - cached.at > FRESH_MS) void fetchActiveTrip().then(on)
    else setValue(cached.value)
    return () => {
      live = false
      listeners.delete(on)
    }
  }, [])
  return value
}

/**
 * "Trip: China Dec 2026", or an amber "No active trip". Nothing before the
 * backend has trips (not migrated, an older backend, offline): no guess.
 */
export function TripPill({ className = '' }: { className?: string }) {
  const trip = useActiveTrip()
  if (!trip.known) return null
  const none = !trip.name
  return (
    <span
      data-trip-pill={none ? 'none' : 'active'}
      title="A new listing's (letter) is read through this trip's letters, then locked"
      className={`inline-flex items-center min-w-0 max-w-full rounded-md border px-2 py-0.5 text-xs font-medium ${
        none ? 'bg-warn-tint border-warn-line text-warn' : 'bg-info-tint border-line text-info'
      } ${className}`}
    >
      <span className="break-words min-w-0">{none ? 'No active trip' : `Trip: ${trip.name}`}</span>
    </span>
  )
}
