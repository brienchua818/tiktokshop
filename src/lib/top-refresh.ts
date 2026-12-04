import { useSyncExternalStore } from 'react'

/**
 * The listing screen's "updated 20 s ago" and refresh, mirrored into the sticky top bar
 * (Brien, 4 Dec 2026: "another refresh button on the top right sticky bar so I can refresh
 * easily"). The screen that owns the read publishes here; the top bar only shows it and
 * calls back. Nothing is published on other tabs, so the bar shows nothing there.
 */
export type TopRefresh = {
  /** When TikTok was last read, on this phone's clock (0 = not yet). */
  at: number
  /** Turns the age to the warning colour after this long. */
  warnAfterMs: number
  /** A read is out right now (spins the icon). */
  checking: boolean
  /** This tap's own read is out (button off). */
  busy: boolean
  stale: boolean
  title: string
  refresh: () => void
}

let current: TopRefresh | null = null
const listeners = new Set<() => void>()

export function publishTopRefresh(value: TopRefresh | null): void {
  current = value
  listeners.forEach((l) => l())
}

export function useTopRefresh(): TopRefresh | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current,
    () => current,
  )
}
