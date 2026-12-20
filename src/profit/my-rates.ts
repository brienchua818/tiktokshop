import { useSyncExternalStore } from 'react'
import { getMyOverrides, myOverrideOk, mySheetValue, setMyOverrides, type MyOverrideKey, type MyOverrides } from './calc-my'

/**
 * Malaysia rates typed over on this device.
 *
 * Owner, 20 Dec 2026: "it can follow the settings-my by default, but also
 * allow the user to overwrite and make changes on the app itself to calculate
 * possibly other items. example i wanna use it to calculate storage boxes, or
 * different storage rate, different carton box prices etc".
 *
 * So every Malaysia rate opens at the Settings - MY figure, and any one can be
 * typed over. An override is kept in this device's localStorage only: it
 * never reaches the sheet, the backend or another phone. Untouched rates keep
 * following the sheet when it changes; an override keeps the typed value
 * until it is reset. A value typed equal to the sheet's is not an override.
 */

export const OVERRIDES_KEY = 'tikshop.profit.my.rates'

const listeners = new Set<() => void>()
let version = 0

function read(): MyOverrides {
  try {
    const raw = localStorage.getItem(OVERRIDES_KEY)
    const o = raw ? (JSON.parse(raw) as unknown) : null
    return o && typeof o === 'object' ? (o as MyOverrides) : {}
  } catch {
    return {}
  }
}

function write(o: MyOverrides): void {
  try {
    if (Object.keys(o).length) localStorage.setItem(OVERRIDES_KEY, JSON.stringify(o))
    else localStorage.removeItem(OVERRIDES_KEY)
  } catch {
    /* private mode or full storage: the override still applies until the app closes */
  }
}

function emit(): void {
  version++
  listeners.forEach((l) => l())
}

/** Loads this device's overrides into force. Called on import, and again by tests after they change storage. */
export function loadMyOverrides(): void {
  setMyOverrides(read())
  emit()
}
loadMyOverrides()

/**
 * Types over one rate, or puts it back to the sheet (null, or equal to the
 * sheet's figure). A value that cannot stand (0 for a divisor, a 100% target)
 * is ignored, so the rate in force does not change.
 */
export function setMyOverride(k: MyOverrideKey, v: number | null): void {
  if (v != null && !myOverrideOk(k, v)) return
  const o = getMyOverrides()
  if (v == null || Math.abs(v - mySheetValue(k)) < 1e-9) delete o[k]
  else o[k] = v
  setMyOverrides(o)
  write(getMyOverrides())
  emit()
}

/** Every rate back to Settings - MY. */
export function resetMyOverrides(): void {
  setMyOverrides({})
  write({})
  emit()
}

/**
 * The keys typed over that still differ from the sheet. An override the sheet
 * has since caught up with is no change, so it is not counted.
 */
export function editedKeys(): MyOverrideKey[] {
  const o = getMyOverrides()
  return (Object.keys(o) as MyOverrideKey[]).filter((k) => Math.abs((o[k] as number) - mySheetValue(k)) > 1e-9)
}

export function subscribeMyOverrides(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Re-renders the caller when an override changes; returns a counter that changes with them. */
export function useMyOverrides(): number {
  return useSyncExternalStore(subscribeMyOverrides, () => version, () => version)
}
