import { allDrafts, needsAttention, pendingCount, type QueuedDraft } from '../offline/queue'

/**
 * "We moved": the app's old address handing its phones to the new one.
 *
 * Brien, 19 Dec 2026: the app moves from sheldon-tikshop.netlify.app to
 * livestreambuddy.netlify.app. The old address then serves a BRIDGE build of
 * this same code with `VITE_MOVED_TO` set to the new address.
 *
 * The one thing a move must not do is strand drafts. The queue lives in
 * IndexedDB, and IndexedDB belongs to an origin: a SKU typed on the old
 * address and not yet sent is invisible to the new one. So a phone is moved
 * at once only when nothing on it is unsent; otherwise it keeps the app here,
 * sends what it holds, says why it is still here, and moves the moment the
 * count reaches 0.
 *
 * Unset (every normal build, including main before the rename) this is off
 * entirely: no read, no banner, no redirect. That matters because before the
 * rename the real app still lives on the old address, and a guard that was on
 * there would send phones to an address that is not yet the app.
 */

/** The new origin, from the build, or '' when this build has not moved. */
export function parseMovedTo(raw: string | undefined): string {
  if (!raw) return ''
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return url.origin
  } catch {
    return ''
  }
}

/**
 * The UI audit's stand-in (tools/ui-audit.mjs, AUDIT_ONLY=moved): only in the
 * audit build, whose sign-in client is the placeholder below, so no real build
 * can be steered by a value in localStorage.
 */
function auditMovedTo(): string {
  if (import.meta.env.VITE_GOOGLE_CLIENT_ID !== 'audit.apps.googleusercontent.com') return ''
  try {
    return parseMovedTo(localStorage.getItem('tikshop.audit.movedTo') ?? undefined)
  } catch {
    return ''
  }
}

export const MOVED_TO: string = parseMovedTo(import.meta.env.VITE_MOVED_TO as string | undefined)

/** Where this page should go, or '' when it should stay (off, or already there). */
export function movedTarget(
  movedTo: string,
  here: Pick<Location, 'origin' | 'pathname' | 'search' | 'hash'>,
): string {
  if (!movedTo || movedTo === here.origin) return ''
  return `${movedTo}${here.pathname}${here.search}${here.hash}`
}

/** The new origin this page is being moved to, or '' (the normal case). */
export function activeMove(here: Pick<Location, 'origin'> = window.location): string {
  const to = MOVED_TO || auditMovedTo()
  return to && to !== here.origin ? to : ''
}

export interface QueueHold {
  /** Unsent drafts: everything not yet handed to the backend, stuck ones included. */
  unsent: number
  /** Of those, how many have stopped and need a person to fix or remove them. */
  needYou: number
}

/** What is keeping this phone here. Both 0 means nothing is: move. */
export function queueHold(drafts: readonly QueuedDraft[]): QueueHold {
  return { unsent: pendingCount(drafts), needYou: needsAttention(drafts).length }
}

/**
 * What the start-up check decided.
 *
 *   move     nothing unsent, or the queue cannot be read at all (a private
 *            window has none to strand): go now, before the app draws
 *   stay     drafts are unsent: draw the app, with the banner
 *   unknown  the read did not answer in time: draw the app, with the banner,
 *            which keeps asking
 */
export type StartDecision = { kind: 'move' } | { kind: 'stay'; hold: QueueHold } | { kind: 'unknown' }

export async function decideAtStart(
  read: () => Promise<readonly QueuedDraft[]> = allDrafts,
  timeoutMs = 4000,
): Promise<StartDecision> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), timeoutMs)
  })
  try {
    const drafts = await Promise.race([read(), late])
    if (drafts === 'late') return { kind: 'unknown' }
    const hold = queueHold(drafts)
    return hold.unsent === 0 ? { kind: 'move' } : { kind: 'stay', hold }
  } catch {
    // IndexedDB unreadable: there is no queue here to lose.
    return { kind: 'move' }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** The page's own navigation, behind a seam so tests can see it without leaving. */
export const nav = {
  replace(url: string): void {
    window.location.replace(url)
  },
}

/** Move this page to the same screen on the new address. */
export function goToNewAddress(movedTo: string, here: Location = window.location): void {
  const url = movedTarget(movedTo, here)
  if (url) nav.replace(url)
}

/** The new address without the scheme, as people read it: "livestreambuddy.netlify.app". */
export function shownHost(movedTo: string): string {
  try {
    return new URL(movedTo).host
  } catch {
    return movedTo
  }
}
