import { useSyncExternalStore } from 'react'
import { DEFAULT_RATES, setRates, type RateKey, type Rates } from './calc'

/**
 * The profit rates in force on this phone, from the master sheet.
 *
 * Owner decision, 19 Dec 2026: the "India Livestream Profit Calculator"
 * sheet's Settings tab is the master for every rate. The backend reads it
 * (Rates.gs) and answers `rates` without sign-in. This store asks on app
 * start and every ten minutes, puts the answer into calc.ts's RATES (so every
 * screen that prices anything uses it at once), and keeps the last good
 * answer in localStorage so a phone that starts offline is not back on the
 * built-in figures. With neither, the built-in DEFAULT_RATES stand, and the
 * Profit tab says so.
 *
 * A failed fetch never clears what is in force: the rates in hand are kept
 * and the next tick asks again.
 */

export const STORE_KEY = 'tikshop.rates'
export const REFRESH_MS = 10 * 60 * 1000
const TIMEOUT_MS = 15_000

/**
 * Where the rates came from. sheet: read from Settings just now (by the
 * backend, within its ten-minute cache). cache: the backend served a last good
 * value for at least one rate. default: at least one rate is the built-in
 * figure. stored: this phone's last good answer, the backend not reached yet.
 */
export type RatesSource = 'sheet' | 'cache' | 'default' | 'stored' | 'builtin'

export type RatesState = {
  rates: Rates
  source: RatesSource
  /** When the backend read them, ISO; null for the built-in figures. */
  asOf: string | null
  warnings: string[]
}

const BUILTIN: RatesState = { rates: { ...DEFAULT_RATES }, source: 'builtin', asOf: null, warnings: [] }

/** A backend answer (or a stored copy of one) as a state, or null when it is not one. */
export function parseRates(x: unknown): RatesState | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const r = o.rates as Record<string, unknown> | undefined
  if (!r || typeof r !== 'object') return null
  const rates = { ...DEFAULT_RATES } as Rates
  let any = false
  for (const k of Object.keys(DEFAULT_RATES) as RateKey[]) {
    const v = r[k]
    if (typeof v === 'number' && Number.isFinite(v)) {
      rates[k] = v
      any = true
    }
  }
  if (!any) return null
  const src = o.source
  const source: RatesSource = src === 'sheet' || src === 'cache' || src === 'default' ? src : 'default'
  const warnings = Array.isArray(o.warnings) ? o.warnings.filter((w): w is string => typeof w === 'string') : []
  return { rates, source, asOf: typeof o.asOf === 'string' ? o.asOf : null, warnings }
}

function readStoredRates(): RatesState | null {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    const parsed = raw ? parseRates(JSON.parse(raw)) : null
    return parsed ? { ...parsed, source: 'stored' } : null
  } catch {
    return null
  }
}

function writeStoredRates(s: RatesState): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ rates: s.rates, source: s.source, asOf: s.asOf, warnings: s.warnings }))
  } catch {
    /* private mode or full storage: the rates still apply, this phone just forgets them */
  }
}

let state: RatesState = BUILTIN
const listeners = new Set<() => void>()

function publish(next: RatesState): void {
  state = next
  setRates(next.rates)
  listeners.forEach((l) => l())
}

export function getRatesState(): RatesState {
  return state
}

export function subscribeRates(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The rates state, re-rendering the caller when it changes. */
export function useRates(): RatesState {
  return useSyncExternalStore(subscribeRates, getRatesState, getRatesState)
}

/** The backend's anonymous `rates` URL, or null when the app has no backend configured. */
function ratesUrl(): string | null {
  const base = import.meta.env.VITE_APPS_SCRIPT_URL as string | undefined
  if (!base) return null
  return `${base}${base.includes('?') ? '&' : '?'}action=rates`
}

/**
 * Asks the backend once. True when an answer was put in force. A plain GET
 * with no credential: `rates` is answered before sign-in, and a GET is a
 * "simple request", so no CORS preflight.
 */
export async function refreshRates(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const url = ratesUrl()
  if (!url) return false
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null
  try {
    const res = await fetchImpl(url, { method: 'GET', signal: ctrl?.signal })
    const body: unknown = await res.json()
    if (body && typeof body === 'object' && (body as { _status?: number })._status) return false
    const parsed = parseRates(body)
    if (!parsed) return false
    publish(parsed)
    writeStoredRates(parsed)
    return true
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

let started = false
let interval: ReturnType<typeof setInterval> | null = null

/** On app start: this phone's last good rates at once, then the backend's, then every ten minutes. */
export function startRates(fetchImpl: typeof fetch = fetch): () => void {
  if (started) return () => {}
  started = true
  const stored = readStoredRates()
  if (stored) publish(stored)
  void refreshRates(fetchImpl)
  interval = setInterval(() => void refreshRates(fetchImpl), REFRESH_MS)
  return stopRates
}

export function stopRates(): void {
  if (interval) clearInterval(interval)
  interval = null
  started = false
}

/** Tests only: back to the built-in rates, nothing running. */
export function resetRatesForTest(): void {
  stopRates()
  publish(BUILTIN)
}
