/**
 * Kept apart from the rest of the word pad so the listing screen can use it
 * without pulling the pad's code into the main bundle: the pad itself is
 * loaded only when Studio shows it (ListingDetail's lazy import).
 */

/** The identifier off the front of a listed name: "A12 Blue bowl" -> "Blue bowl". */
export function stripIdentifier(name: string, identifier?: string | null): string {
  const n = String(name ?? '').trim()
  if (identifier) {
    const id = identifier.trim()
    if (id && n.toUpperCase().startsWith(id.toUpperCase())) {
      const rest = n.slice(id.length)
      if (rest === '' || /^[\s:\-(]/.test(rest)) return rest.replace(/^[\s:-]+/, '').trim()
    }
  }
  return n.replace(/^\s*[A-Z]{1,4}\d{1,3}[A-Z]?(?=[\s:\-(]|$)[\s:-]*/, '').trim()
}
