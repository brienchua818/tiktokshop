/**
 * Which build this screen is running, readable from a photo of it.
 *
 * Brien, 6 Dec: "include the version number on the top or somewhere that can
 * be seen, so when I take a photo or if I refresh, I can see what's the
 * version number". An iPad left in a Safari tab kept running a build from
 * before 5 Dec and nobody could tell, because nothing on screen said which
 * build it was.
 *
 * The stamp is the build's date and time in Singapore, plus the commit it was
 * built from: "v6 Dec 14:05 · f705a2a". The time is what a person compares
 * ("is this from after the fix this morning?"); the commit is what settles it
 * exactly. Both are fixed at build time (vite.config.ts `define`), so every
 * screen, the About page and `version.json` show the same value.
 *
 * Formatted by hand, not with Intl: Singapore has no daylight saving, so
 * UTC+8 is exact, and this way Node (tests, the build) and Safari cannot
 * disagree on a month name or a 24-hour clock.
 *
 * No DOM here: vite.config.ts imports this module.
 */
export interface BuildInfo {
  /** When the build ran, ISO 8601 UTC. Empty when unknown. */
  time: string
  /** Short commit hash, or "dev" when there is no git and no Netlify ref. */
  commit: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const SGT_OFFSET_MS = 8 * 3600_000

/** "6 Dec 14:05", in Singapore time. "unknown time" for a missing or bad stamp. */
export function buildStamp(iso: string): string {
  const ms = Date.parse(iso)
  if (!iso || Number.isNaN(ms)) return 'unknown time'
  const d = new Date(ms + SGT_OFFSET_MS)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hh}:${mm}`
}

/** "v6 Dec 14:05 · f705a2a": the full form, where there is room. */
export function versionLabel(info: BuildInfo): string {
  const stamp = buildStamp(info.time)
  return `${stamp === 'unknown time' ? 'unknown build' : `v${stamp}`} · ${info.commit || 'dev'}`
}

/** "6 Dec 14:05": the compact form, for a narrow phone's header. */
export function compactVersionLabel(info: BuildInfo): string {
  return buildStamp(info.time)
}

/** A short commit from whatever the build environment offers. */
export function shortCommit(ref: string | undefined): string {
  const clean = (ref ?? '').trim()
  return /^[0-9a-f]{7,40}$/i.test(clean) ? clean.slice(0, 7).toLowerCase() : ''
}

declare const __BUILD_TIME__: string | undefined
declare const __BUILD_COMMIT__: string | undefined

/** This build. Defined by vite.config.ts; "dev" values if somehow not. */
export const BUILD: BuildInfo = {
  time: typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '',
  commit: typeof __BUILD_COMMIT__ === 'string' && __BUILD_COMMIT__ ? __BUILD_COMMIT__ : 'dev',
}

/** Is this the shape `version.json` is written in? */
export function isBuildInfo(value: unknown): value is BuildInfo {
  const v = value as Partial<BuildInfo> | null
  return !!v && typeof v === 'object' && typeof v.time === 'string' && typeof v.commit === 'string'
}
