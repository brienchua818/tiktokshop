import type { FactoryConflict, FactoryRow, LockState, Trip } from '../lib/api'

/**
 * Factory trips (docs/factory-trips.md), the pure parts: how a listing's
 * factory chip reads, why a listing is Unassigned, and the trip editor's
 * checks. The backend decides; this only words what it said.
 */

export const UNASSIGNED = 'Unassigned'

/** What the chip needs, from an orderSummary listing or a listingFactories answer. */
export interface ChipInfo {
  factory?: string
  factory_id?: string
  lock?: LockState
  state?: LockState
  factory_via?: string
  via?: string
  conflict?: FactoryConflict | null
  unassigned_reason?: string
  trip?: string
}

export type ChipKind = 'locked' | 'manual' | 'provisional' | 'unassigned' | 'legacy'

export interface ChipView {
  kind: ChipKind
  /** The words on the chip: "Arawali", "Arawali · by hand", "Arawali · not locked yet", "Unassigned". */
  label: string
  /** "(B)?" when the title's letter disagrees with the lock; "Sheet?" for a clash imported from the sheet. */
  badge: string
}

/**
 * The chip's four states (7.2 item 4), plus 'legacy' for an answer from the
 * old Factories table (an older backend, or the locks unreadable): the name
 * alone, as before. Null when the answer carries no factory at all.
 */
export function chipView(info: ChipInfo | null | undefined): ChipView | null {
  if (!info || typeof info.factory !== 'string') return null
  const state = info.lock ?? info.state
  const name = info.factory || UNASSIGNED
  const badge = info.conflict
    ? info.conflict.letter
      ? `(${info.conflict.letter})?`
      : 'Sheet?'
    : ''
  if (!state) {
    return name === UNASSIGNED
      ? { kind: 'unassigned', label: UNASSIGNED, badge: '' }
      : { kind: 'legacy', label: name, badge: '' }
  }
  if (name === UNASSIGNED || !info.factory_id) return { kind: 'unassigned', label: UNASSIGNED, badge }
  if (state === 'manual') return { kind: 'manual', label: `${name} · by hand`, badge }
  if (state === 'locked') return { kind: 'locked', label: name, badge }
  // Pinned and resolving, or unlocked with a letter on the active trip: the
  // answer can still change, so it says so.
  return { kind: 'provisional', label: `${name} · not locked yet`, badge }
}

/** Why a listing is Unassigned, in words. */
export function reasonText(reason: string | undefined): string {
  if (!reason) return ''
  if (reason === 'no_letter') return 'Its title does not start with a letter in brackets, such as (A).'
  if (reason === 'no_active_trip') return 'No trip is active, so no letter means a factory yet.'
  const m = /^letter_not_in_trip:([A-Z]{1,4})@(.*)$/.exec(reason)
  if (m) return `(${m[1]}) is not one of ${m[2]}'s letters. Add it to that trip, or change the factory by hand.`
  return reason
}

/** "A Malani · B Samarth · …" */
export function letterSummary(trip: Pick<Trip, 'letters'>): string {
  if (!trip.letters.length) return 'No letters yet'
  return trip.letters.map((l) => `${l.letter} ${l.factory}`).join(' · ')
}

/** One row of the trip editor. */
export interface LetterDraft {
  key: string
  letter: string
  factory_id: string
}

/** A letter as stored: 1–4 letters A–Z, upper case, brackets and spaces dropped. */
export function cleanLetter(raw: string): string {
  return raw.replace(/[()\s]/g, '').toUpperCase().slice(0, 4)
}

/**
 * The editor's checks, per row, before anything is sent (the backend checks
 * again): 1–4 letters A–Z, no letter twice, a factory chosen, and an inactive
 * factory only where the trip already had it.
 */
export function letterErrors(
  rows: LetterDraft[],
  factories: Pick<FactoryRow, 'factory_id' | 'name' | 'active'>[],
  had: { letter: string; factory_id: string }[] = [],
): Record<string, string> {
  const out: Record<string, string> = {}
  const seen = new Map<string, string>()
  for (const r of rows) {
    const letter = cleanLetter(r.letter)
    if (!/^[A-Z]{1,4}$/.test(letter)) {
      out[r.key] = '1 to 4 letters, A to Z'
      continue
    }
    if (seen.has(letter)) {
      out[r.key] = `${letter} is there twice`
      continue
    }
    seen.set(letter, r.key)
    const f = factories.find((x) => x.factory_id === r.factory_id)
    if (!f) {
      out[r.key] = 'Choose a factory'
      continue
    }
    if (!f.active && !had.some((h) => h.letter === letter && h.factory_id === f.factory_id)) {
      out[r.key] = `${f.name} is inactive`
    }
  }
  return out
}

/** "9 Dec 2026, 21:05" in Singapore time. */
export function whenText(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Singapore',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(t))
}

/** What a ledger source means, for the history sheet. */
export function sourceText(source: string): string {
  const map: Record<string, string> = {
    created: 'created by the app',
    added: 'added to the app',
    orders: 'first seen in orders',
    export: 'locked on Export by factory',
    migration: 'migrated from the Factories table',
    sheet: 'from the Factories sheet',
    awb: 'locked by an AWB tool',
    pin: 'first seen (letter not on the trip)',
    manual: 'set by hand',
  }
  return map[source] ?? source
}
