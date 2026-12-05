/**
 * The word pad's rules, with no React and no storage, so each is tested on
 * its own (Brien approved the v3 prototype, 5 Dec).
 *
 * The pad builds a variant name from the team's own words: tap a size, then
 * an item, a material, a colour. These functions are the prototype's rules
 * carried over exactly — how digits and unit keys glue into one size, which
 * word gets a capital, what is predicted next and what is never suggested —
 * plus the client half of the backend's edit ops (WordPad.gs), so an edit
 * shows on this phone before the backend has answered.
 */

export interface WordPadTab {
  /** The tab's name. */
  n: string
  /** Its words, in the order they show. */
  w: string[]
}

export interface WordPadConfig {
  version: number
  tabs: WordPadTab[]
  /** The keys beside the numbers; the first nine show. */
  units: string[]
  sizes: string[]
  /** Jump to the likely next tab after a word (shared). */
  jump: boolean
}

/** Counts of what followed what, in the team's listed names. */
export interface WordPadModel {
  start: [string, number][]
  next: Record<string, [string, number][]>
  next2: Record<string, [string, number][]>
  /**
   * How often each pad word was used in names listed in the last 7 and 30
   * days, by the word in lower case: [7 days, 30 days]. Only the words the
   * backend counted are here, so a word added since says nothing rather than
   * "not used". Optional: an older backend sends none.
   */
  usage?: Record<string, [number, number]>
  /** Recently listed names, newest first, identifiers off: examples for the AI name. */
  recent?: string[]
}

/** A word's usage, or null when the backend did not count it. */
export function usageOf(model: WordPadModel, word: string): { week: number; month: number } | null {
  const u = model.usage
  if (!u || typeof u !== 'object') return null
  const k = lower(word.trim())
  if (!Object.prototype.hasOwnProperty.call(u, k)) return null
  const v = u[k]
  if (!Array.isArray(v) || typeof v[0] !== 'number' || typeof v[1] !== 'number') return null
  return { week: v[0], month: v[1] }
}

/**
 * An edit. `id` is this phone's own name for the op, so the backend can skip
 * a resend of one it already handled (WordPad.gs, WORDPAD_SEEN_PREFIX).
 */
export type WordPadOp = (
  | { op: 'addWord'; tab: string; word: string; to?: number }
  | { op: 'removeWord'; tab: string; word: string }
  | { op: 'moveWord'; tab: string; word: string; to: number }
  | { op: 'renameTab'; from: string; to: string }
  | { op: 'addTab'; name: string; to?: number }
  | { op: 'removeTab'; name: string }
  | { op: 'moveTab'; name: string; to: number }
  | { op: 'setList'; list: 'units' | 'sizes'; values: string[] }
  | { op: 'setJump'; value: boolean }
  | { op: 'reset' }
) & { id?: string }

/** The same limits as WORDPAD_LIMITS in WordPad.gs. */
export const LIMITS = {
  tabs: 10,
  wordsPerTab: 60,
  tabName: 20,
  word: 30,
  units: 12,
  unit: 8,
  sizes: 24,
  size: 20,
  ops: 50,
}

/** The suggested set, as approved in the prototype. Mirrors wordPadDefault_. */
export function defaultConfig(): WordPadConfig {
  return {
    version: 0,
    units: ['x', 'cm', '-', '*', 'mtr', 'pcs', 'L', 'Ltr', '( )'],
    sizes: [
      '(40x40cm)',
      '(45x45cm)',
      '(50x50cm)',
      '(30x50cm)',
      '(60x60cm)',
      '(220x270cm)',
      '(270x220cm)',
      '(150x220cm)',
      '(60x90cm)',
      '(120x180cm)',
      '(40x40x10cm)',
    ],
    tabs: [
      {
        n: 'Items',
        w: [
          'Seat cushion',
          'Cushion',
          'Cushion with insert',
          'Kantha quilt',
          'Quilt',
          'Quilt cover',
          'Pouf',
          'Bedsheet',
          'Table cloth',
          'Rug',
          'Mat',
          'Table',
          'Side table',
          'Stool',
          'Chair',
          'Storage box',
          'Basket',
          'Tray',
          'Bowl',
          'Plate',
          'Glass',
          'Jar',
          'Pot',
          'Lamp',
          'Rack',
          'Organizer',
          'Coaster',
          'Chopping board',
          'Bag',
        ],
      },
      {
        n: 'Material',
        w: [
          'velvet',
          'cotton',
          'jute',
          'marble',
          'wood',
          'mango wood',
          'sheesham',
          'rattan',
          'copper',
          'brass',
          'glass',
          'ceramic',
          'cast iron',
          'stainless steel',
          'enamel',
          'plastic',
          'HDPE',
          'leather',
          'mother of pearl',
          'stone',
        ],
      },
      {
        n: 'Colour',
        w: [
          'white',
          'black',
          'grey',
          'green',
          'blue',
          'pink',
          'orange',
          'red',
          'yellow',
          'cream',
          'beige',
          'brown',
          'gold',
          'silver',
          'navy',
          'indigo',
          'mustard',
          'emerald',
          'turquoise',
          'floral',
          'assorted',
          'clear',
        ],
      },
      {
        n: 'Style',
        w: [
          'small',
          'medium',
          'large',
          'jumbo',
          'mini',
          'round',
          'square',
          'rectangle',
          'oval',
          'single',
          'double',
          'embroidered',
          'patchwork',
          'printed',
          'handmade',
          'foldable',
          'stackable',
          'with pompoms',
          'with tassels',
        ],
      },
      {
        n: 'Offer',
        w: [
          'Set of',
          'Bundle of',
          'with',
          'w/',
          'free gift',
          'w/ free gift',
          'as is',
          'display',
          'brand new',
          'random design',
          'each',
          'pair',
        ],
      },
    ],
    jump: true,
  }
}

export const EMPTY_MODEL: WordPadModel = { start: [], next: {}, next2: {} }

const lower = (s: string) => s.toLowerCase()
const clean = (s: unknown) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()

export function allWords(c: WordPadConfig): string[] {
  return c.tabs.flatMap((t) => t.w)
}

/** A number or a size: "40", "40x40cm", "(40x40cm)", "3pcs", "35L", "(5x7ft)". */
const NUMTOK = /^\(?\d[\d.]*(?:[x*]\d[\d.]*)*(?:cm|mm|mtr|m|L|Ltr|ml|kg|inch|ft|pcs|pc)?\)?$/i
export const isNum = (t: string): boolean => NUMTOK.test(t)

/** The class the model counts under: <DIM>, <NUM_UNIT>, <NUM>, or the word itself. */
export function cls(t: string): string {
  const s = t.replace(/[()]/g, '').toLowerCase()
  if (/^\d[\d.]*[x*]\d/.test(s)) return '<DIM>'
  if (/^\d[\d.]*[a-z]+$/.test(s)) return '<NUM_UNIT>'
  if (/^\d[\d.]*$/.test(s)) return '<NUM>'
  return s
}

/** A typed name back into pad tokens, keeping the pad's phrases ("Seat cushion") whole. */
export function tokensOf(s: string, c: WordPadConfig): string[] {
  const phrases = allWords(c)
    .filter((w) => w.includes(' '))
    .sort((a, b) => b.length - a.length)
    .map(lower)
  const out: string[] = []
  let rest = s.trim()
  while (rest) {
    const low = rest.toLowerCase()
    const hit = phrases.find((p) => low.startsWith(p + ' ') || low === p)
    if (hit) {
      out.push(rest.slice(0, hit.length))
      rest = rest.slice(hit.length).trim()
    } else {
      const m = /^\S+/.exec(rest)![0]
      out.push(m)
      rest = rest.slice(m.length).trim()
    }
  }
  return out
}

export { stripIdentifier } from './identifier'

// ---------------------------------------------------------------------------
// Building a name on the pad
// ---------------------------------------------------------------------------

export interface PadState {
  toks: string[]
  /** The token tapped to be swapped, or -1. */
  sel: number
  /** The last token is a number still being typed, so the next digit joins it. */
  building: boolean
  /** Space was pressed: the next digit starts a new number. */
  spaced: boolean
}

export const emptyPad = (toks: string[] = []): PadState => ({
  toks,
  sel: -1,
  building: false,
  spaced: false,
})

export const padText = (st: PadState): string => st.toks.join(' ')

/** The first word after a size (or at the start) takes a capital, as the team writes it. */
export function cased(toks: string[], at: number, w: string): string {
  const before = toks.slice(0, at)
  const first = before.every(isNum)
  return first && /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w
}

export function padWord(st: PadState, w: string): PadState {
  const toks = st.toks.slice()
  if (st.sel >= 0 && st.sel < toks.length) toks[st.sel] = cased(toks, st.sel, w)
  else toks.push(cased(toks, toks.length, w))
  return { toks, sel: -1, building: false, spaced: false }
}

export function padDigit(st: PadState, d: string): PadState {
  const toks = st.toks.slice()
  const last = toks[toks.length - 1]
  if (st.building && !st.spaced && last != null && !/\)$/.test(last)) toks[toks.length - 1] = last + d
  else toks.push(d)
  return { toks, sel: -1, building: true, spaced: false }
}

const GLUE = /^(cm|mm|mtr|L|Ltr|pcs|ml|kg|inch)$/

/** A unit key: glued onto the number before it ("40" + "x" + "40" + "cm" = "40x40cm"). */
export function padUnit(st: PadState, u: string): PadState {
  if (u === '( )') return padBrackets(st)
  const toks = st.toks.slice()
  const last = toks[toks.length - 1]
  if (u === '-') {
    toks.push('-')
    return { toks, sel: -1, building: false, spaced: false }
  }
  if (last != null && !st.spaced && /[\d.]$/.test(last) && (u === 'x' || u === '*' || GLUE.test(u))) {
    toks[toks.length - 1] = last + u
    return { toks, sel: -1, building: u === 'x' || u === '*', spaced: false }
  }
  toks.push(u)
  return { toks, sel: -1, building: false, spaced: false }
}

/**
 * (…): wraps the size just typed, "40x40cm" -> "(40x40cm)". When the last
 * word is not a number, the most recent unwrapped number is wrapped instead;
 * with none, nothing changes (the caller says so).
 */
export function padBrackets(st: PadState): PadState {
  const toks = st.toks.slice()
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]!
    if (/^\d/.test(t) && !t.startsWith('(')) {
      toks[i] = '(' + t + ')'
      return { toks, sel: -1, building: false, spaced: false }
    }
    if (i === toks.length - 1 && /^\(\d/.test(t)) break
  }
  return st
}

/** ⌫: the selected word, or the last character of a number being typed, or the last word. */
export function padBack(st: PadState): PadState {
  const toks = st.toks.slice()
  if (st.sel >= 0 && st.sel < toks.length) {
    toks.splice(st.sel, 1)
    return { toks, sel: -1, building: false, spaced: false }
  }
  if (st.spaced) return { ...st, spaced: false }
  const i = toks.length - 1
  if (i < 0) return st
  if (st.building && toks[i]!.length > 1) {
    toks[i] = toks[i]!.slice(0, -1)
    return { toks, sel: -1, building: true, spaced: false }
  }
  toks.pop()
  return { toks, sel: -1, building: false, spaced: false }
}

export function padSpace(st: PadState): PadState {
  return { ...st, sel: -1, building: false, spaced: st.toks.length > 0 }
}

// ---------------------------------------------------------------------------
// Predictions
// ---------------------------------------------------------------------------

/** A history word in the casing the pad has it, else as the team wrote it. */
export function pretty(w: string, c: WordPadConfig): string {
  const k = lower(w)
  const hit = allWords(c).find((x) => lower(x) === k)
  if (hit) return hit
  return w === w.toUpperCase() ? w : w[0]! + w.slice(1).toLowerCase()
}

/**
 * The tokens to predict from: a word still being typed is not one yet. A
 * number or size at the end is, though — "(40x40cm)" with no space after it
 * is finished, and what follows it is the useful guess.
 */
export function contextTokens(value: string, c: WordPadConfig): string[] {
  const tail = /(\S+)$/.exec(value)?.[1]
  const done = /\s$/.test(value) || (tail !== undefined && isNum(tail))
  return tokensOf(done ? value : value.replace(/\S+$/, ''), c)
}

const LINKS = /^(set of|bundle of|with|w\/)$/i

/**
 * A context's counts, only if the model really has that key: the context is
 * a typed word, and a plain object answers "constructor" or "__proto__" with
 * its own built-ins, which crashed the screen mid-form.
 */
function entries(m: Record<string, [string, number][]>, k: string): [string, number][] {
  if (!m || !Object.prototype.hasOwnProperty.call(m, k)) return []
  const v = m[k]
  return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'number') : []
}

/**
 * The next words, strongest first.
 *
 *  1. This listing's own earlier names: the word that came after the same
 *     kind of word there. The strongest signal by far.
 *  2. The team's history, only for a word that followed this context at
 *     least twice, and only if it is on the pad (or a number, a size, or a
 *     linking word): no stray catalogue brands.
 *
 * Never a word already in the name, never a size when the name has one, and
 * never a number straight after a number.
 */
export function predict(
  tokens: string[],
  opts: {
    config: WordPadConfig
    model: WordPadModel
    earlier: readonly string[]
    n: number
  },
): string[] {
  const { config, model, earlier, n } = opts
  const a = tokens.length > 1 ? cls(tokens[tokens.length - 2]!) : null
  const b = tokens.length ? cls(tokens[tokens.length - 1]!) : null
  const score = new Map<string, { w: string; s: number }>()
  const have = new Set(tokens.map(lower))
  const known = new Set([...allWords(config), ...config.sizes].map(lower))
  const hasDim = tokens.some((x) => cls(x) === '<DIM>')
  const add = (w: string, s: number, fromModel: boolean) => {
    if (!w || have.has(lower(w))) return
    if (isNum(w) && (hasDim || (b && /^<(NUM|DIM)/.test(b)))) return
    if (hasDim && cls(w) === '<DIM>') return
    if (fromModel && !known.has(lower(w)) && !isNum(w) && !LINKS.test(w)) return
    const k = lower(w)
    const was = score.get(k)
    score.set(k, { w: was?.w ?? pretty(w, config), s: (was?.s ?? 0) + s })
  }
  for (const nm of earlier) {
    const e = tokensOf(nm, config)
    for (let i = 0; i < e.length; i++) {
      const prev = i ? cls(e[i - 1]!) : null
      if (prev === b || (!b && i === 0)) add(e[i]!, 8, false)
    }
  }
  if (!b) {
    ;(Array.isArray(model.start) ? model.start : []).forEach(
      (x) => Array.isArray(x) && typeof x[0] === 'string' && x[1] >= 2 && add(x[0], x[1] / 40, true),
    )
  } else {
    if (a) entries(model.next2, a + ' ' + b).forEach(([w, c]) => c >= 2 && add(w, c / 5, true))
    entries(model.next, b).forEach(([w, c]) => c >= 2 && add(w, c / 10, true))
  }
  return [...score.values()]
    .sort((x, y) => y.s - x.s)
    .slice(0, n)
    .map((x) => x.w)
}

/**
 * Completing a word half typed on the keyboard (two letters or more), from
 * the pad's words and this phone's recent ones. Null when no word is half
 * typed, so the caller shows predictions instead.
 */
export function completions(
  value: string,
  opts: { config: WordPadConfig; recent: readonly string[]; n: number },
): string[] | null {
  const m = /(\S+)$/.exec(value)
  if (!m || /\s$/.test(value) || m[1]!.length < 2 || !/^[a-z]/i.test(m[1]!)) return null
  const p = lower(m[1]!)
  const pool = [...new Set([...opts.recent, ...allWords(opts.config)].map((w) => pretty(w, opts.config)))]
  return pool.filter((w) => lower(w).startsWith(p) && lower(w) !== p).slice(0, opts.n)
}

/**
 * Inserting a chip into a typed name: replaces a half-typed word it
 * completes, puts a space before it if needed and one after, and capitalises
 * the first word after a size. Returns what `setRangeText` needs.
 */
export function chipInsert(
  value: string,
  selStart: number,
  selEnd: number,
  w: string,
  completing: boolean,
): { text: string; start: number; end: number } {
  let s = selStart
  if (completing) {
    const m = /(\S+)$/.exec(value.slice(0, s))
    if (m) s -= m[1]!.length
  }
  const before = value.slice(0, s)
  const first = !before.replace(/\(?[\d.x*]+\w*\)?\s*/g, '').trim()
  const word = first && /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w
  const text = (before && !/\s$/.test(before) ? ' ' : '') + word + ' '
  return { text, start: s, end: Math.max(s, selEnd) }
}

/**
 * "↻ Same as A13": the newest variation's name, and the word that changed
 * between the last two (the one most likely to change again), with its
 * character range for a keyboard selection. Null with no earlier variation.
 */
export function sameAs(
  earlier: readonly { identifier: string; name: string }[],
  c: WordPadConfig,
): {
  identifier: string
  name: string
  words: string[]
  diff: number
  start: number
  end: number
} | null {
  const last = earlier[earlier.length - 1]
  if (!last || !last.name.trim()) return null
  const words = tokensOf(last.name, c)
  if (!words.length) return null
  const prevName = earlier[earlier.length - 2]?.name
  const prev = prevName ? tokensOf(prevName, c) : []
  let diff = words.findIndex((w, i) => prev[i] !== undefined && lower(prev[i]!) !== lower(w))
  if (diff < 0) diff = words.length - 1
  const name = words.join(' ')
  const start = words.slice(0, diff).join(' ').length + (diff ? 1 : 0)
  return {
    identifier: last.identifier,
    name,
    words,
    diff,
    start,
    end: start + words[diff]!.length,
  }
}

/** The tab a word is on, or -1. */
export function tabOf(c: WordPadConfig, word: string): number {
  const k = lower(word)
  return c.tabs.findIndex((t) => t.w.some((x) => lower(x) === k))
}

/**
 * A word typed on the keyboard that the pad does not know, to offer adding:
 * letters only, three or more, not part of a phrase, not asked about already.
 */
export function learnCandidate(name: string, c: WordPadConfig, asked: ReadonlySet<string>): string | null {
  const known = new Set(allWords(c).map(lower))
  const parts = new Set(allWords(c).flatMap((p) => lower(p).split(' ')))
  for (const w of name.split(/\s+/)) {
    // Over the pad's word limit, the backend would refuse it: never offered.
    if (!/^[a-z]{3,}$/i.test(w) || w.length > LIMITS.word) continue
    const k = lower(w)
    if (known.has(k) || parts.has(k) || asked.has(k)) continue
    return w
  }
  return null
}

// ---------------------------------------------------------------------------
// Word forms: the long-press menu on a pad key or a name token
// ---------------------------------------------------------------------------

/** Plurals English does not make with -s or -es. Lower case, both ways round. */
const IRREGULAR: Record<string, string> = {
  knife: 'knives',
  leaf: 'leaves',
  shelf: 'shelves',
  half: 'halves',
  loaf: 'loaves',
  life: 'lives',
  wife: 'wives',
  wolf: 'wolves',
  child: 'children',
  person: 'people',
  man: 'men',
  woman: 'women',
  foot: 'feet',
  tooth: 'teeth',
  mouse: 'mice',
  goose: 'geese',
  glass: 'glasses',
  box: 'boxes',
  dish: 'dishes',
  potato: 'potatoes',
  tomato: 'tomatoes',
}
const IRREGULAR_BACK: Record<string, string> = Object.fromEntries(Object.entries(IRREGULAR).map(([s, p]) => [p, s]))
/** The same either way, or plural-only: never offered a plural or a singular. */
const UNCOUNTED = new Set([
  'sheep', 'fish', 'series', 'species', 'scissors', 'tongs', 'jeans', 'trousers', 'cutlery', 'furniture',
  'decor', 'canvas', 'gas', 'bus', 'yes', 'as', 'is', 'was', 'this', 'his', 'its', 'us', 'plus', 'with', 'w/', 'of', 'and',
  // Singular words that end like plurals, and plural-only ones.
  'christmas', 'xmas', 'lens', 'atlas', 'alias', 'bias', 'pajamas', 'pyjamas', 'pants', 'shorts', 'leggings', 'news',
  'mathematics', 'chess', 'tongs', 'pliers', 'binoculars', 'goggles', 'clothes', 'thanks', 'texas',
])
/** Nouns ending in -ie: "cookies" is "cookie", not "cooky". */
const IE_NOUNS = new Set([
  'cookie', 'pie', 'hoodie', 'movie', 'tie', 'lie', 'die', 'brownie', 'beanie', 'selfie', 'rookie', 'smoothie',
  'zombie', 'onesie', 'bootie', 'nightie', 'goalie', 'magpie', 'calorie', 'genie', 'pixie', 'auntie', 'bowtie',
])

/** Keep the word's own case pattern on a changed ending ("Plate" -> "Plates", "HDPE" stays as it is). */
function sameCase(model: string, out: string): string {
  if (model === model.toUpperCase() && /[A-Z]/.test(model)) return out.toUpperCase()
  if (/^[A-Z]/.test(model)) return out[0]!.toUpperCase() + out.slice(1)
  return out
}

/** One word's plural: +s, +es after s/x/z/ch/sh, consonant+y -> ies, and the irregular ones. */
export function pluralWord(w: string): string {
  const k = lower(w)
  if (!/^[a-z]+$/i.test(w) || w.length < 2 || UNCOUNTED.has(k)) return w
  if (IRREGULAR[k]) return sameCase(w, IRREGULAR[k]!)
  if (IRREGULAR_BACK[k]) return w
  if (/(s|x|z|ch|sh)$/.test(k)) return w + (w === w.toUpperCase() ? 'ES' : 'es')
  if (/[^aeiou]y$/.test(k)) return w.slice(0, -1) + (w === w.toUpperCase() ? 'IES' : 'ies')
  return w + (w === w.toUpperCase() ? 'S' : 's')
}

/** One word's singular, or the word itself when it does not look plural. */
export function singularWord(w: string): string {
  const k = lower(w)
  if (!/^[a-z]+$/i.test(w) || w.length < 3 || UNCOUNTED.has(k)) return w
  if (IRREGULAR_BACK[k]) return sameCase(w, IRREGULAR_BACK[k]!)
  if (IRREGULAR[k]) return w
  if (IE_NOUNS.has(k.slice(0, -1))) return w.slice(0, -1)
  if (/[^aeiou]ies$/.test(k) && k.length - 3 >= 3) return w.slice(0, -3) + (w === w.toUpperCase() ? 'Y' : 'y')
  if (/ies$/.test(k)) return w
  if (/(ss|x|z|ch|sh)es$/.test(k)) return w.slice(0, -2)
  if (/(ss|us|is)$/.test(k)) return w
  if (/s$/.test(k) && !/ss$/.test(k)) return w.slice(0, -1)
  return w
}

/**
 * The word of a phrase that takes the number: the one before "with"/"of"
 * ("Cushions with insert"), else the last ("Seat cushions").
 */
function headIndex(parts: string[]): number {
  const link = parts.findIndex((p, i) => i > 0 && /^(with|w\/|for|and)$/i.test(p))
  return link > 0 ? link - 1 : parts.length - 1
}

/** A word or a phrase, plural. Unchanged when it already is, or never has one. */
export function pluralOf(phrase: string): string {
  const parts = phrase.split(' ')
  const h = headIndex(parts)
  if (singularWord(parts[h]!) !== parts[h]) return phrase
  parts[h] = pluralWord(parts[h]!)
  return parts.join(' ')
}

/** A word or a phrase, singular. Unchanged when it is not plural. */
export function singularOf(phrase: string): string {
  const parts = phrase.split(' ')
  const h = headIndex(parts)
  parts[h] = singularWord(parts[h]!)
  return parts.join(' ')
}

/** Whether a word is counted (plural/singular apply): on the Items tab, or on no tab at all. */
export function isCounted(c: WordPadConfig, w: string): boolean {
  const t = tabOf(c, w)
  return t < 0 || /^items?$/i.test(c.tabs[t]!.n.trim())
}

/**
 * What the long-press menu offers for a word: its other number (plural or
 * singular, whichever it is not) and its other case. Nothing for a size or a
 * number, and nothing that would come out the same.
 */
export function wordForms(w: string, opts: { number?: boolean } = {}): { label: string; value: string }[] {
  const t = w.trim()
  if (!t || isNum(t) || !/[a-z]/i.test(t)) return []
  // An acronym or a code ("HDPE") is left as the team wrote it.
  if (t === t.toUpperCase() && t.replace(/[^a-z]/gi, '').length > 1) return []
  const out: { label: string; value: string }[] = []
  // Plural and singular only for things that are counted: the caller says
  // (Items, or a word not on the pad). Colours, materials, styles and
  // offers never get one ("navies", "brand news").
  if (opts.number !== false) {
    const sing = singularOf(t)
    if (sing !== t) out.push({ label: 'Singular', value: sing })
    else {
      const plur = pluralOf(t)
      if (plur !== t) out.push({ label: 'Plural', value: plur })
    }
  }
  const acronym = t === t.toUpperCase()
  // Case only for a plain word or phrase: not "w/" or "&".
  if (!/^[a-z][a-z' -]*$/i.test(t)) return out
  if (!acronym && /^[a-z]/.test(t)) out.push({ label: 'Capitalise', value: t[0]!.toUpperCase() + t.slice(1) })
  else if (!acronym && /^[A-Z]/.test(t)) out.push({ label: 'Lower case', value: t[0]!.toLowerCase() + t.slice(1) })
  return out
}

// ---------------------------------------------------------------------------
// Edits: the client half of WordPad.gs's ops, so a change shows at once
// ---------------------------------------------------------------------------

const clamp = (to: unknown, len: number) => {
  let n = Math.floor(Number(to))
  if (!Number.isFinite(n)) n = len
  return Math.max(0, Math.min(len, n))
}

const tabIndex = (c: WordPadConfig, name: string) => {
  const k = lower(clean(name))
  return c.tabs.findIndex((t) => lower(t.n) === k)
}

function find(c: WordPadConfig, word: string): { tab: number; at: number } | null {
  const k = lower(clean(word))
  for (let i = 0; i < c.tabs.length; i++) {
    const j = c.tabs[i]!.w.findIndex((w) => lower(w) === k)
    if (j >= 0) return { tab: i, at: j }
  }
  return null
}

const okText = (s: unknown, max: number) => {
  const v = clean(s)
  return v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : null
}

/**
 * Apply ops as the backend does: each to the config as it is now, and an op
 * that no longer applies is ignored. An op the backend would refuse (too
 * long, over a limit) is ignored here too, so the screen never shows what
 * cannot be saved.
 */
export function applyOps(config: WordPadConfig, ops: readonly WordPadOp[]): { config: WordPadConfig; applied: number } {
  let c: WordPadConfig = JSON.parse(JSON.stringify(config))
  let applied = 0
  for (const op of ops) {
    let ran = false
    switch (op.op) {
      case 'addWord': {
        const word = okText(op.word, LIMITS.word)
        const t = tabIndex(c, op.tab)
        if (word && t >= 0 && !find(c, word) && c.tabs[t]!.w.length < LIMITS.wordsPerTab) {
          const at = op.to === undefined ? c.tabs[t]!.w.length : clamp(op.to, c.tabs[t]!.w.length)
          c.tabs[t]!.w.splice(at, 0, word)
          ran = true
        }
        break
      }
      case 'removeWord': {
        const t = tabIndex(c, op.tab)
        const f = find(c, op.word)
        if (t >= 0 && f && f.tab === t) {
          c.tabs[t]!.w.splice(f.at, 1)
          ran = true
        }
        break
      }
      case 'moveWord': {
        const t = tabIndex(c, op.tab)
        const f = find(c, op.word)
        if (t >= 0 && f && f.tab === t) {
          const [w] = c.tabs[t]!.w.splice(f.at, 1)
          c.tabs[t]!.w.splice(clamp(op.to, c.tabs[t]!.w.length), 0, w!)
          ran = true
        }
        break
      }
      case 'renameTab': {
        const to = okText(op.to, LIMITS.tabName)
        const t = tabIndex(c, op.from)
        const i = to ? tabIndex(c, to) : -1
        if (to && t >= 0 && (i < 0 || i === t)) {
          c.tabs[t]!.n = to
          ran = true
        }
        break
      }
      case 'addTab': {
        const name = okText(op.name, LIMITS.tabName)
        if (name && tabIndex(c, name) < 0 && c.tabs.length < LIMITS.tabs) {
          c.tabs.splice(op.to === undefined ? c.tabs.length : clamp(op.to, c.tabs.length), 0, { n: name, w: [] })
          ran = true
        }
        break
      }
      case 'removeTab': {
        const t = tabIndex(c, op.name)
        if (t >= 0 && c.tabs.length > 1) {
          c.tabs.splice(t, 1)
          ran = true
        }
        break
      }
      case 'moveTab': {
        const t = tabIndex(c, op.name)
        if (t >= 0) {
          const [tab] = c.tabs.splice(t, 1)
          c.tabs.splice(clamp(op.to, c.tabs.length), 0, tab!)
          ran = true
        }
        break
      }
      case 'setList': {
        const max = op.list === 'units' ? LIMITS.units : LIMITS.sizes
        const each = op.list === 'units' ? LIMITS.unit : LIMITS.size
        const values = op.values.map((v) => okText(v, each))
        if ((op.list === 'units' || op.list === 'sizes') && values.length <= max && values.every(Boolean)) {
          c[op.list] = values as string[]
          ran = true
        }
        break
      }
      case 'setJump':
        c.jump = op.value === true
        ran = true
        break
      case 'reset': {
        const fresh = defaultConfig()
        fresh.version = c.version
        c = fresh
        ran = true
        break
      }
    }
    if (ran) applied++
  }
  if (applied > 0) c.version = Number(c.version || 0) + 1
  return { config: c, applied }
}

/**
 * The ops that turn one config into another: for Undo after a reset, where
 * the old words have to be put back one by one.
 */
export function diffOps(from: WordPadConfig, to: WordPadConfig): WordPadOp[] {
  const ops: WordPadOp[] = []
  const has = (c: WordPadConfig, n: string) => c.tabs.some((t) => lower(t.n) === lower(n))
  to.tabs.forEach((t, i) => {
    if (!has(from, t.n)) ops.push({ op: 'addTab', name: t.n, to: i })
  })
  for (const t of from.tabs) if (!has(to, t.n)) ops.push({ op: 'removeTab', name: t.n })
  // Every removal before any addition: a word that moved tabs (Material to
  // Items) must leave its old tab first, or the add is ignored as "already on
  // the pad" and the removal that follows loses it.
  for (const t of to.tabs) {
    const old = from.tabs.find((x) => lower(x.n) === lower(t.n))
    for (const w of old?.w ?? [])
      if (!t.w.some((x) => lower(x) === lower(w))) ops.push({ op: 'removeWord', tab: t.n, word: w })
  }
  for (const t of to.tabs) {
    const old = from.tabs.find((x) => lower(x.n) === lower(t.n))
    t.w.forEach((w, i) => {
      if (!(old?.w ?? []).some((x) => lower(x) === lower(w))) ops.push({ op: 'addWord', tab: t.n, word: w, to: i })
      else ops.push({ op: 'moveWord', tab: t.n, word: w, to: i })
    })
  }
  to.tabs.forEach((t, i) => ops.push({ op: 'moveTab', name: t.n, to: i }))
  ops.push({ op: 'setList', list: 'units', values: to.units.slice() })
  ops.push({ op: 'setList', list: 'sizes', values: to.sizes.slice() })
  ops.push({ op: 'setJump', value: to.jump })
  return ops
}

/** Is this a config, as the backend or this phone's cache gave it? */
export function isConfig(x: unknown): x is WordPadConfig {
  const c = x as WordPadConfig
  return (
    !!c &&
    typeof c === 'object' &&
    Array.isArray(c.tabs) &&
    c.tabs.length > 0 &&
    c.tabs.every(
      (t) => t && typeof t.n === 'string' && Array.isArray(t.w) && t.w.every((w) => typeof w === 'string'),
    ) &&
    Array.isArray(c.units) &&
    Array.isArray(c.sizes)
  )
}

export function isModel(x: unknown): x is WordPadModel {
  const m = x as WordPadModel
  return !!m && typeof m === 'object' && Array.isArray(m.start) && !!m.next && typeof m.next === 'object' && !!m.next2
}
