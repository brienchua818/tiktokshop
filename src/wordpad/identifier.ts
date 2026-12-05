/**
 * Kept apart from the rest of the word pad so the listing screen can use it
 * without pulling the pad's code into the main bundle: the pad itself is
 * loaded only when Studio shows it (ListingDetail's lazy import).
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The identifier off the front of a listed name: "A12 Blue bowl" -> "Blue bowl".
 *
 * With an identifier given, only that identifier is taken off (any case, and
 * "A03" for "A3"): another code at the front is part of the name ("E27 Lamp
 * holder", "A4 Paper tray" on A3). With none given, any leading code that
 * looks like one ("L11 Chrome Trolley") goes, as before.
 */
export function stripIdentifier(name: string, identifier?: string | null): string {
  const n = String(name ?? '').trim()
  const id = String(identifier ?? '').trim()
  if (id) {
    const m = /^([A-Za-z]{1,4})(\d{1,4})([A-Za-z]?)$/.exec(id)
    const re = m
      ? new RegExp(`^${escape(m[1]!)}0*${Number(m[2])}${escape(m[3]!)}(?=[\\s:\\-(]|$)[\\s:-]*`, 'i')
      : new RegExp(`^${escape(id)}(?=[\\s:\\-(]|$)[\\s:-]*`, 'i')
    return n.replace(re, '').trim()
  }
  return n.replace(/^\s*[A-Z]{1,4}\d{1,3}[A-Z]?(?=[\s:\-(]|$)[\s:-]*/, '').trim()
}
