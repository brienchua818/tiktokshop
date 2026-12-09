/**
 * Spoken (or AI-written) words, snapped to the team's own words and format.
 *
 * Deterministic and pure: no React, no storage, no network. Voice and AI name
 * both run their answer through `snapSpoken` in Studio before it lands in the
 * name field, so "forty by forty sit kushan velvet blue" becomes
 * "(40x40cm) Seat cushion velvet blue" — the way the team writes it, with the
 * team's own spellings from the shared word list.
 *
 * The steps, in order:
 *
 *   1. Tidy: punctuation and brackets off, "40x40cm" split into its parts,
 *      a spoken identifier at the start or the end ("A seven …") removed —
 *      but not "a seven piece knife set", where it is a count.
 *   2. Number words to digits: "forty five", "two hundred and twenty",
 *      "seventeen point five", and the colloquial "two seventy" (270) — but
 *      only as a side of a size whose other side is a hundred or more too,
 *      never after "set of"/"pack of" and never before a unit.
 *   3. Sizes: NUM by|x|into|cross|multiply NUM [unit] is one size, written
 *      "40x40cm" (the team's own form from the word list's sizes when one
 *      matches, orientation kept); a number with a unit is glued: "35L",
 *      "6pcs", "180cm".
 *   4. Fillers: hesitations ("um", "lah") anywhere; the spoken framing
 *      ("so the next one is") only before the first word kept; "size" and
 *      "colour" only just before a size or a colour ("Queen size" stays).
 *   5. Words: each span snapped to the longest word-list phrase it matches —
 *      exactly, as a plural, or fuzzily (edit distance, or the same
 *      accent-tolerant consonant skeleton with the spelling close too:
 *      kilt/quilt, turkois/turquoise, velwet/velvet; sit kushan/seat cushion
 *      inside a phrase). Conservative on purpose: short words never match
 *      fuzzily, the first sound must agree, and a common word that is not on
 *      the pad ("chrome", "style", "letter") is never bent into one that is.
 *      An unmatched word is kept as heard.
 *   6. Team casing (a capital on the first word, and on the first word after
 *      a leading bracketed size or unit count; acronyms kept), a size that
 *      opens the name bracketed: "(40x40cm)".
 *   7. Never longer than 50 with the identifier: "with" -> "w/", "and" ->
 *      "&", then the least informative words go (an article, then a tail
 *      clause with no pad word, then a style word, a word off the pad, a
 *      second colour, a material, a bed size; never the item, an offer or
 *      part of a pad phrase), then it is clipped at a word boundary; a
 *      joining word is never left at the end, nor pointing at the wrong
 *      thing.
 *
 * Voice also goes through voicePrep first: Singlish particles and framing,
 * "one" as the sentence-ender, "can or not", money, and the accent forms of
 * numbers and letters ("tree piece", "tirty five", "ex el").
 *
 * An AI answer takes a light pass of the same (`light`): see snapSpoken.
 */

import { VALUE_NAME_PROVEN } from '../lib/tiktok-rules'

/**
 * The snapper's and the AI's fit budget: the 50 characters TikTok has always
 * taken, not the 80 the app now tries (6 Dec), so a suggestion is certain to
 * go through whole.
 */
const NAME_FIT_BUDGET = VALUE_NAME_PROVEN
import type { VariantStyle } from '../lib/api'
import { stripIdentifier } from './identifier'
import {
  allWords,
  isNum,
  pluralOf,
  singularWord,
  pluralWord,
  tabOf,
  type WordPadConfig,
} from './logic'

export interface SnapResult {
  /** The name, in the team's format, within the length budget. */
  name: string
  /** Words bent onto the word list, for "Snapped: kushan → cushion". */
  snapped: { from: string; to: string }[]
  /** Words kept as heard: not on the word list. */
  unknown: string[]
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
  // th/t merged and dropped r, as Singapore speech-to-text writes them.
  tirteen: 13,
}
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  // th/t merged and dropped r: "tirty", "foty", "fotty" (and "fo-ty", joined by tidy).
  tirty: 30, foty: 40, fotty: 40,
}
/** A number word, for joining "fo-ty" and for "tree" read as three. */
const isNumberWord = (w: string | undefined): boolean =>
  w !== undefined && (DIGIT.test(w) || w in ONES || w in TENS)
const DIGIT = /^\d+(?:\.\d+)?$/

/** Between two numbers, these make a size. "buy"/"bye" are how "by" is often heard. */
const BY = new Set(['by', 'x', 'into', 'cross', 'multiply', 'multiplied', 'times', 'buy', 'bye'])

/** Spoken units, as the pad writes them. Only read straight after a number. */
const UNITS: Record<string, string> = {
  cm: 'cm', cms: 'cm', centimetre: 'cm', centimetres: 'cm', centimeter: 'cm', centimeters: 'cm',
  centi: 'cm', senti: 'cm', sentimeter: 'cm', sentimeters: 'cm', sentimetre: 'cm', sentimetres: 'cm',
  santimeter: 'cm',
  mm: 'mm', millimetre: 'mm', millimetres: 'mm', millimeter: 'mm', millimeters: 'mm',
  inch: 'inch', inches: 'inch', inchs: 'inch',
  // "foot" is a unit only on a size ("five by seven foot", see itemsOf):
  // after a lone number it is the product ("two foot rest", "foot stool").
  ft: 'ft', feet: 'ft',
  l: 'L', el: 'L', ltr: 'L', ltrs: 'L', litre: 'L', litres: 'L', liter: 'L', liters: 'L', leter: 'L',
  ml: 'ml', millilitre: 'ml', milliliter: 'ml', millilitres: 'ml', milliliters: 'ml',
  m: 'mtr', mtr: 'mtr', mtrs: 'mtr', metre: 'mtr', metres: 'mtr', meter: 'mtr', meters: 'mtr',
  pcs: 'pcs', pc: 'pcs', piece: 'pcs', pieces: 'pcs', pis: 'pcs', peace: 'pcs', peaces: 'pcs',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg',
}
/** Units a size may carry; anything else on a size is read as cm. */
const DIM_UNITS = new Set(['cm', 'mm', 'inch', 'mtr', 'ft'])

type Item =
  | { k: 'w'; t: string; orig: string }
  | { k: 'num'; v: string; single?: boolean; words?: boolean; lone?: boolean }
  | { k: 'unit'; u: string; orig: string }
  | { k: 'by'; orig: string }
  | { k: 'dim'; text: string; bare?: boolean }
  | { k: 'nu'; text: string }

/**
 * One number spoken as words (or digits) starting at `i`. Standard English
 * grammar only: "two seventy" stops after "two", and the caller decides
 * whether the pair is 270 (inside a size) or two numbers.
 */
function readNumber(
  toks: string[],
  i: number,
  light = false,
): { value: number; end: number; single: boolean; words: boolean; text?: string } | null {
  let total = 0
  let cur = 0
  let got = false
  let words = false
  let last: '' | 'digit' | 'one' | 'teen' | 'tens' | 'hundred' | 'thousand' = ''
  let j = i
  let count = 0
  // An AI answer writes its numbers: "Two tone vase" stays as written.
  if (light) {
    const w = toks[i]
    return w !== undefined && DIGIT.test(w) ? { value: Number(w), end: i + 1, single: false, words: false, text: w } : null
  }
  // "a hundred and twenty" is 120, as "one hundred and twenty" is.
  if (toks[i] === 'a' && (toks[i + 1] === 'hundred' || toks[i + 1] === 'thousand')) {
    cur = 1
    got = true
    words = true
    last = 'one'
    j++
    count++
  }
  while (j < toks.length) {
    const w = toks[j]!
    if (DIGIT.test(w)) {
      if (got) break
      cur = Number(w)
      got = true
      last = 'digit'
      j++
      count++
      continue
    }
    if (w in ONES) {
      const v = ONES[w]!
      if (got && !(last === 'tens' && v < 10) && last !== 'hundred' && last !== 'thousand') break
      cur += v
      got = true
      words = true
      last = v < 10 ? 'one' : 'teen'
      j++
      count++
      continue
    }
    if (w in TENS) {
      if (got && last !== 'hundred' && last !== 'thousand') break
      cur += TENS[w]!
      got = true
      words = true
      last = 'tens'
      j++
      count++
      continue
    }
    if (w === 'hundred' && got && cur > 0 && cur < 100 && (last === 'one' || last === 'teen' || last === 'digit')) {
      cur *= 100
      last = 'hundred'
      j++
      count++
      continue
    }
    if (w === 'thousand' && got && cur > 0 && last !== 'thousand') {
      total += cur * 1000
      cur = 0
      last = 'thousand'
      j++
      count++
      continue
    }
    if (w === 'and' && (last === 'hundred' || last === 'thousand')) {
      const n = toks[j + 1]
      if (n !== undefined && (n in ONES || n in TENS)) {
        j++
        continue
      }
      break
    }
    // "point seven five litre" is 0.75: a leading point before digit words.
    if (w === 'point' && ((got && last !== 'hundred') || j === i)) {
      let k = j + 1
      let frac = ''
      while (k < toks.length) {
        const d = toks[k]!
        if (d in ONES && ONES[d]! < 10) frac += String(ONES[d])
        else if (/^\d+$/.test(d) && !frac) frac += d
        else break
        k++
      }
      if (!frac) break
      const whole = total + cur
      return { value: Number(`${whole}.${frac}`), end: k, single: false, words: words || !got }
    }
    if (w === 'dozen') {
      cur = (got ? cur : 1) * 12
      got = true
      words = true
      last = 'teen'
      j++
      count++
      continue
    }
    break
  }
  if (!got) return null
  // Digits alone are kept as written: "007", "2.50", a long code.
  const text = count === 1 && last === 'digit' ? toks[i] : undefined
  return { value: total + cur, end: j, single: count === 1 && last === 'one', words, ...(text ? { text } : {}) }
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))))
/**
 * A measure's number in its plain form: "040" is 40, "2.0" is 2, "15.50" is
 * 15.5. Only for a side of a size or a number with its unit; a number alone
 * stays as written ("Code 007", a long code).
 */
const plainNum = (v: string) => (/^\d{1,9}(?:\.\d+)?$/.test(v) ? fmt(Number(v)) : v)

// ---------------------------------------------------------------------------
// Fuzzy matching
// ---------------------------------------------------------------------------

/** Lower case, accents off: "Café" -> "cafe". */
function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

function lev(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[n]!
}

/**
 * The consonants that survive an accent: ph/f/p, c/k/q, s/z/sh, v/w/b, th/t
 * fold together, vowels after the first letter go, doubles collapse.
 * "kushan" and "cushion" are both "ksn"; "sit" and "seat" both "st".
 */
function skeleton(w: string): string {
  let s = fold(w).replace(/[^a-z]/g, '')
  s = s
    .replace(/ph/g, 'f')
    .replace(/qu/g, 'k')
    .replace(/ck/g, 'k')
    .replace(/sh/g, 's')
    .replace(/th/g, 't')
    .replace(/x/g, 'ks')
  s = s.replace(/[cq]/g, 'k').replace(/z/g, 's').replace(/[vw]/g, 'b').replace(/p/g, 'f')
  if (!s) return ''
  const head = /[aeiouy]/.test(s[0]!) ? 'a' : s[0]!
  const rest = s.slice(1).replace(/[aeiouyh]/g, '')
  return (head + rest).replace(/(.)\1+/g, '$1')
}

/**
 * A word with its vowel spellings folded to one sound each (oo/ou, ee/ea,
 * ai/ay): two spellings of one sound match ("poof"/"pouf"); a different
 * vowel does not ("punk" is not "pink", "mine" not "mini").
 */
function vowelSound(w: string): string {
  return w
    .replace(/o[ou]/g, 'U')
    .replace(/e[ea]/g, 'I')
    .replace(/a[iy]/g, 'E')
}

/** The first vowel sound after the first letter ("qu" read as k): "salver" a, "silver" i, "quilt" i. */
function firstVowel(w: string): string {
  const m = /[aeiouy]/.exec(vowelSound(w.replace(/^qu/, 'k')).slice(1).replace(/[UIE]/g, (c) => c.toLowerCase()))
  return m ? m[0] : ''
}

/** The first sound, accent-tolerant: c/k/q, s/z, v/w/b, f/p, and any vowel. */
function firstSound(w: string): string {
  return skeleton(w)[0] ?? ''
}

/**
 * Common words that are NOT on the pad and must never be bent into one that
 * is: "steel" is not "Stool", "grain" not "green", "ball" not "Bowl".
 */
const PROTECTED = new Set([
  'steel', 'grain', 'ball', 'slate', 'glue', 'wide', 'tablet', 'sheet', 'seat', 'set', 'sit', 'pillow', 'cover',
  'plain', 'plant', 'paint', 'print', 'pan', 'fan', 'tea', 'cup', 'mug', 'vase', 'candle', 'frame', 'mirror',
  'clock', 'towel', 'napkin', 'spoon', 'fork', 'bottle', 'bin', 'tin', 'tile', 'sofa', 'bed', 'desk', 'hook',
  'holder', 'stand', 'light', 'bulb', 'gold', 'cold', 'bold', 'old', 'new', 'blow', 'flow', 'brown', 'crown',
  'tree', 'three', 'free', 'great', 'grate', 'plate', 'place', 'black', 'block', 'back', 'pack', 'rack', 'track',
  'white', 'wait', 'weight', 'red', 'read', 'reed', 'mat', 'matt', 'matte', 'jug', 'bag', 'box', 'boxes', 'shelf',
  // Finishes and materials the pad may not have, each a consonant skeleton
  // away from one it does ("glaze" is not "glass", "satin" not "stone").
  'glaze', 'glazed', 'gloss', 'glossy', 'satin', 'silk', 'linen', 'wool', 'resin', 'iron', 'metal', 'cane',
  'wicker', 'bamboo', 'acrylic', 'porcelain', 'stoneware', 'crystal', 'terracotta', 'class', 'close', 'cloth',
  'base', 'bass', 'case', 'basin', 'bucket', 'pail', 'planter', 'tumbler', 'saucer', 'platter', 'dinner',
  'grass', 'seagrass', 'cork', 'felt', 'foam', 'lid', 'tub',
  // Everyday words a skeleton away from a pad word: "chrome" is not "cream",
  // "style" not "stool", "letter" not "leather", "caster" not "coaster".
  'chrome', 'style', 'styled', 'colour', 'color', 'colours', 'colors', 'cooler', 'collar', 'letter', 'litter',
  'animal', 'caster', 'castor', 'rounded', 'limp', 'lump', 'lamb', 'clean', 'clay', 'claire', 'storey', 'story',
  'store', 'stall', 'still', 'steal', 'stole', 'steel', 'boil', 'bell', 'bill', 'belt', 'ball', 'bowling', 'plait',
  'plated', 'plating', 'potted', 'patio', 'pet', 'pit', 'put', 'jar', 'mate', 'meat', 'mitt', 'rag', 'rug', 'rock',
  'rattle', 'brush', 'brass', 'grace', 'grey', 'gray', 'green', 'greens', 'cotton', 'button', 'bottom', 'carton',
  'cartoon', 'canton', 'kitten', 'mitten', 'beach', 'bench', 'beech', 'birch', 'peach', 'patch', 'pouch', 'puff',
  'pump', 'pomp', 'tasty', 'tassel', 'stable', 'stackable', 'suitable', 'single', 'jungle', 'jingle', 'angle',
  'angel', 'ankle', 'oval', 'evil', 'navel', 'novel', 'naval', 'medal', 'model', 'middle', 'mini', 'many', 'money',
  'mono', 'menu', 'rectangular', 'square', 'squared', 'squire', 'sphere', 'spare', 'super', 'paper', 'pepper',
  'proper', 'copper', 'cover', 'clover', 'glover', 'glove', 'gloves', 'globe', 'punk', 'pond', 'poke',
  // Real words a letter from a pad word: "gas stove" is not "Gas stone",
  // "metal chain" not "Metal chair", "scone" not "Stone".
  'stove', 'stoves', 'chain', 'chains', 'spool', 'spools', 'quiet', 'quite', 'char', 'salver', 'salvers', 'scone',
  'scones', 'orang', 'spoil', 'spill', 'chin', 'charm', 'chart', 'shore', 'shower', 'flower', 'flour', 'floor',
  // (Pad words are here too: a word said exactly is never bent onto another.)
])

type Quality = 0 | 1 | 2 | 3 // 3 exact, 2 plural, 1 fuzzy, 0 none

/** How a heard word matches a list word, and whether the heard one was plural. */
function wordMatch(h: string, t: string, inPhrase: boolean): { q: Quality; plural: boolean } {
  if (h === t) return { q: 3, plural: false }
  if (/^[a-z]+$/.test(h) && /^[a-z]+$/.test(t) && (singularWord(h) === t || pluralWord(t) === h)) return { q: 2, plural: true }
  if (!/^[a-z]+$/.test(h) || !/^[a-z]/.test(t)) return { q: 0, plural: false }
  // A protected word is never bent on its own, and inside a phrase only to
  // a word of the same consonant skeleton (an accent: "sit kushan" is "seat
  // cushion"), never across a consonant ("metal chain" is not "metal chair").
  if (PROTECTED.has(h) && (!inPhrase || skeleton(h) !== skeleton(t))) return { q: 0, plural: false }
  if (firstSound(h) !== firstSound(t)) return { q: 0, plural: false }
  const fh = fold(h)
  const ft = fold(t)
  const d = lev(fh, ft)
  // On its own, one letter swapped for another is a different word unless
  // the two sound alike ("velwet"/"velvet", "organiser"/"organizer"):
  // "stove" is not "stone", "spool" not "stool", "quiet" not "quilt".
  const swapOk = inPhrase || fh.length !== ft.length || skeleton(fh) === skeleton(ft)
  if (ft.length >= 5 && d <= (ft.length >= 8 ? 2 : 1) && swapOk) return { q: 1, plural: false }
  // The same word spelt another way for the same sound: "poof"/"pouf".
  if (fh.length >= 4 && vowelSound(fh) === vowelSound(ft)) return { q: 1, plural: false }
  // A non-rhotic ending: "coasta" is "coaster", "organisa" "organizer".
  if (ft.length >= 6 && /[aeo]r$/.test(ft) && /[^aeiou]a$/.test(fh) && lev(fh.slice(0, -1) + 'er', ft) <= 1) {
    return { q: 1, plural: false }
  }
  const sh = skeleton(h)
  const st = skeleton(t)
  // Inside a phrase the other words vouch for a dropped "r" or final t/d:
  // "chopping bod" is "chopping board", "cass iron" is "cast iron".
  if (inPhrase && sh !== st && fh.length >= 3 && d <= 2) {
    const loose = [skeleton(ft.replace(/([aeiou])r(?![aeiou])/g, '$1')), skeleton(ft.replace(/[td]$/, ''))]
    if (loose.some((x) => x.length >= 2 && x === sh)) return { q: 1, plural: false }
  }
  if (sh !== st || Math.abs(fh.length - ft.length) > 3) return { q: 0, plural: false }
  // The same skeleton is a clue, not proof: "chrome" and "cream" share one.
  // On its own a word needs the spelling close too (one edit), or a long
  // skeleton (four sounds: "turkois"/"turquoise") with at most three edits.
  // Inside a phrase the other words vouch for it: "sit kushan" is "seat
  // cushion" at three edits.
  // On its own the first vowel must agree too: "salver" is not "silver".
  const ok = inPhrase
    ? (st.length >= 2 && d <= 2) || (st.length >= 3 && d <= 3)
    : ((st.length >= 3 && d <= 1) || (st.length >= 4 && d <= 3)) && firstVowel(fh) === firstVowel(ft)
  return ok ? { q: 1, plural: false } : { q: 0, plural: false }
}

interface Vocab {
  /** As the list has it. */
  text: string
  parts: string[]
}

function vocabOf(config: WordPadConfig): Vocab[] {
  const seen = new Set<string>()
  const out: Vocab[] = []
  for (const w of [...allWords(config), 'Set of', 'Bundle of']) {
    const k = w.toLowerCase().replace(/\s+/g, ' ').trim()
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push({ text: w.trim(), parts: k.split(' ') })
  }
  return out
}

/** The best list phrase starting at word `i`, longest first, exact before fuzzy. */
function bestPhrase(
  words: string[],
  i: number,
  vocab: Vocab[],
  exactOnly = false,
): { v: Vocab; n: number; q: Quality; plural: boolean } | null {
  let best: { v: Vocab; n: number; q: Quality; plural: boolean; d: number } | null = null
  for (const v of vocab) {
    const n = v.parts.length
    if (i + n > words.length) continue
    let q: Quality = 3
    let plural = false
    let d = 0
    for (let k = 0; k < n; k++) {
      const m = wordMatch(words[i + k]!, v.parts[k]!, n > 1)
      if (m.q === 0 || (exactOnly && m.q === 1)) {
        q = 0
        break
      }
      if (m.plural) plural = true
      d += lev(words[i + k]!, v.parts[k]!)
      q = Math.min(q, m.q) as Quality
    }
    if (q === 0) continue
    // A phrase snapped fuzzily needs enough of itself to be sure: "sit
    // kushan" is "seat cushion"; "w/" alone is not a reason to bend a word.
    if (n > 1 && q === 1 && v.parts.join('').length < 7) continue
    if (n > 1 && q === 1 && v.parts.filter((p, k) => p === words[i + k]).length === 0 && n > 2) continue
    if (
      !best ||
      n > best.n ||
      (n === best.n && q > best.q) ||
      (n === best.n && q === best.q && d < best.d)
    ) {
      best = { v, n, q, plural, d }
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// The snapper
// ---------------------------------------------------------------------------

/** Hesitations and tags: dropped wherever they are said. */
const HESITATIONS = new Set([
  'uh', 'um', 'umm', 'uhm', 'er', 'erm', 'ah', 'eh', 'hmm', 'okay', 'ok', 'lah', 'leh', 'ji', 'haan',
  // Singlish particles and exclamations: never a word of a name.
  'lor', 'meh', 'hor', 'sia', 'wah', 'walao', 'aiyah', 'aiya', 'aiyo', 'aiyoh', 'alamak', 'liddat', 'abit',
])
/**
 * Said at the very end and dropped there only (repeatedly, so "brand new one
 * lor" loses both): "mah" may start a word pair elsewhere ("mah jong").
 */
const TRAIL_PARTICLES = new Set(['mah', 'la', 'po'])
/**
 * Singlish particles that are also the start of a few names: dropped
 * wherever said ("okay la seat cushion", "seat cushion la velvet blue"),
 * but kept when written as an acronym ("PO box"), doubled ("la la land") or
 * as "po box".
 */
function isParticle(t: string[], o: string[], i: number): boolean {
  const w = t[i]
  if (w !== 'la' && w !== 'po') return false
  if (isAcronym(o[i] ?? '')) return false
  if (t[i - 1] === w || t[i + 1] === w) return false
  return !(w === 'po' && t[i + 1] === 'box')
}
/**
 * Words before a trailing "one" that make it part of the name: "All in one",
 * "Size one", "41", a size side ("25 by 25 by one") and an offer ("set of
 * two plus one", "buy two get one").
 */
const ONE_KEEPS = new Set([
  'in', 'of', 'no', 'number', 'size', 'type', 'grade', 'part', 'model', 'version', 'and', 'or', 'any', 'every',
  'by', 'x', 'into', 'cross', 'multiply', 'multiplied', 'times', 'bye', 'plus', 'get', 'buy',
])
/**
 * Words a spoken number counts and that never start a name on their own: "a
 * four seater sofa" on A4 is a 4 seater sofa, not the identifier, as "a
 * seven piece knife set" is 7pcs.
 */
const COUNT_NOUNS = new Set([
  'seater', 'seaters', 'tier', 'tiers', 'layer', 'layers', 'piece', 'pieces', 'pcs', 'ply', 'burner', 'burners',
  'tone', 'way', 'ways', 'compartment', 'compartments', 'slot', 'slots', 'speed', 'speeds',
])
/**
 * Words a number may count ("a two door cabinet", "a three step ladder", "a
 * six pack") but that also start names: after the spoken identifier they are
 * the name when "of" or a word that makes them a thing of their own follows
 * ("a three door mat", "a three cup holder", "a four shelf liner", "a three
 * pack of four cushions"). "Set", "sets" and "pair" are always the name ("a
 * three set of bowls", "a three pair of socks").
 */
const MAYBE_COUNT_NOUNS = new Set([
  'door', 'doors', 'drawer', 'drawers', 'star', 'stars', 'step', 'steps', 'shelf', 'shelves', 'hook', 'hooks',
  'pocket', 'pockets', 'level', 'levels', 'cup', 'cups', 'pack', 'packs',
])
const NAME_AFTER_COUNT_NOUN = new Set([
  'of', 'mat', 'mats', 'holder', 'holders', 'liner', 'liners', 'stop', 'stops', 'stopper', 'stoppers', 'hanger',
  'hangers', 'organiser', 'organisers', 'organizer', 'organizers', 'stool', 'stools', 'knob', 'knobs', 'handle',
  'handles', 'bracket', 'brackets', 'divider', 'dividers', 'insert', 'inserts', 'lid', 'lids', 'saucer', 'saucers',
  'sign', 'signs', 'curtain', 'curtains', 'cover', 'covers', 'runner', 'runners', 'light', 'lights', 'lamp', 'lamps',
  'sticker', 'stickers', 'rail', 'rails', 'tray', 'trays', 'cake', 'cakes', 'bag', 'bags', 'box', 'boxes',
])
/**
 * The spoken framing before the item ("so the next item is …"): dropped only
 * before the first word that stays. Later in the name they are words: "All
 * in one storage rack", "Grade A teak".
 */
const LEAD_FILLERS = new Set([
  'so', 'like', 'the', 'a', 'an', 'is', 'this', 'that', 'it', 'its', 'next', 'item', 'please', 'product', 'also',
  'then', 'called', 'here', 'we', 'have', 'got', 'now',
  // Singlish framing: "den next one is", "dis one", "dat one", "same same but".
  'den', 'dis', 'dat', 'same', 'but',
  // A false start: "aiyah sorry ceramic mug green".
  'sorry',
  // Talking to the viewers: "eh guys this one ah cushion cover".
  'guys',
])
/**
 * Singlish "one" as the sentence-ender, said in the middle: after "the" and
 * a describing word ("the brass one, forty centimetre"), after an
 * intensifier and a word ("very soft one, seventy by one forty"), or after
 * praise ("nice one, six dollars"). Before a number it is never a hundred.
 */
const INTENSIFIERS = /^(very|so|super|really|damn)$/
const PRAISE = /^(nice|beautiful|pretty|chio|shiok|lovely|cute)$/
/** "a four" is the paper size A4 after one of these, or before "size"/"paper": "poster frame a three". */
const PAPER_BEFORE = /^(frame|frames|poster|posters|paper|print|prints|canvas|folder|folders|notebook|notebooks|binder|binders|envelope|envelopes|file|files)$/
/** "e twenty seven" is the lamp base E27: only these sizes. */
const LAMP_BASES = new Set([10, 11, 12, 14, 17, 26, 27, 40])
/** After these, "one" is the framing ("next one is"), not a count. */
const ONE_AFTER = new Set(['next', 'this', 'that', 'another', 'which', 'the', 'dis', 'dat'])
/** Words a lone "one" counts: "one seater sofa" is "1 seater", as "three seater" is "3 seater". */
const COUNTED = new Set(['seater', 'seaters', 'tier', 'tiers', 'door', 'doors', 'drawer', 'drawers', 'layer', 'layers', 'burner', 'burners'])
/** What follows the stock said at the end: "two left", "four packs", "last one only". */
const STOCK_AFTER = /^(pcs|pc|piece|pieces|peace|pis|unit|units|sets|packs|boxes|pairs|nos|left|only|stock|stocks|available|remaining)$/
/** Money said with the name: "twenty five dollars" is the price, not part of the name. */
const MONEY = new Set(['dollar', 'dollars', 'bucks', 'sgd', 'cents', 'cent'])
/** "Queen size", "king size": the size word belongs to the name. */
const SIZE_NAMES = new Set(['king', 'queen', 'single', 'double', 'twin', 'super', 'full', 'half', 'travel', 'plus', 'free', 'one'])

const isAcronym = (s: string) => s.length >= 2 && /[A-Z]/.test(s) && s === s.toUpperCase() && /^[A-Z0-9&/-]+$/.test(s)

/** The pad's word, in the team's casing: lower case, but an acronym as it is. */
function teamCase(w: string): string {
  return isAcronym(w) ? w : w.toLowerCase()
}

/**
 * Strip a spoken identifier ("A seven", "AA twenty five", "B12") off the
 * front or the end. Not when what follows makes it a count ("a seven piece
 * knife set") or a size, and not when nothing else was said.
 */
function dropIdentifier(toks: string[], identifier: string | undefined): { start: number; end: number } {
  const all = { start: 0, end: toks.length }
  if (!identifier) return all
  const m = /^([A-Za-z]{1,4})(\d{1,4})[A-Za-z]?$/.exec(identifier.trim())
  if (!m) return all
  const prefix = m[1]!.toLowerCase()
  const seq = Number(m[2])
  const at = (i: number): number => {
    // Written whole by the speech model: "A3", "a03".
    if (toks[i] !== undefined && /\d/.test(toks[i]!) && stripIdentifier(toks[i]!, identifier) === '') return i + 1
    let k = i
    if (toks[k] === prefix) k += 1
    else if (prefix.length > 1 && toks.slice(k, k + prefix.length).join('') === prefix) k += prefix.length
    else return -1
    // "A3" heard as "a tree": only with a number straight after ("a tree
    // forty by forty"), never "a tree pattern cushion".
    if (seq === 3 && toks[k] === 'tree') return isNumberWord(toks[k + 1]) ? k + 1 : -1
    const num = readNumber(toks, k, false)
    return num && num.value === seq ? num.end : -1
  }
  // At the front, after any hesitation said first ("okay a three …").
  let s0 = 0
  while (s0 < toks.length - 1 && s0 < 4 && at(s0) < 0 && (HESITATIONS.has(toks[s0]!) || isParticle(toks, toks, s0))) s0++
  const e = at(s0)
  if (e > 0 && e < toks.length) {
    const nxt = toks[e]!
    // "a three in one mop" on A3 is a 3 in 1 mop.
    const inOne = nxt === 'in' && (isNumberWord(toks[e + 1]) || DIGIT.test(toks[e + 1] ?? ''))
    const counts = COUNT_NOUNS.has(nxt) || (MAYBE_COUNT_NOUNS.has(nxt) && !NAME_AFTER_COUNT_NOUN.has(toks[e + 1] ?? ''))
    if (!Object.prototype.hasOwnProperty.call(UNITS, nxt) && !BY.has(nxt) && !counts && !inOne) {
      return { start: e, end: toks.length }
    }
  }
  for (let i = Math.max(1, toks.length - 6); i < toks.length; i++) {
    if (at(i) === toks.length) return { start: 0, end: i }
  }
  return all
}

/**
 * Voice only, before numbers are read: what Singapore speech puts around a
 * name that is not part of it, and the accent forms of numbers and letters.
 * Each rule is narrow on purpose: a real word is never dropped or bent.
 *
 *   - "wif" is "with"; "ex el" is "XL" ("double ex el" "XXL").
 *   - "tree" is three only as a count: before a unit or a size word and
 *     number ("tree piece", "tree by tree"), or after "set of"/"pack of".
 *   - "one set" before a count is framing: "one set six piece" is "6pcs",
 *     "one set of four" is "Set of 4".
 *   - "can do" and "a bit" (a hedge before a word) go anywhere; a word said
 *     twice in a row ("large large") is said once.
 *   - At the end, repeatedly: particles ("mah"), "can or not", "like that",
 *     a "can" after a colour or style word, "colour" after a colour, money
 *     ("twenty five dollars"), and "one" as the sentence-ender ("the blue
 *     one") — but not "all in one", "size one" or a number ("forty one").
 *   - "one" as the sentence-ender before a number ("the brass one, forty
 *     centimetre", "very soft one, seventy by one forty"): never a hundred.
 *   - A price said the colloquial way is one number: "three fifty dollars".
 *   - "a four" by a frame or before "size" is A4; "e twenty seven" is E27.
 */
function voicePrep(
  toks: string[],
  orig: string[],
  config: WordPadConfig,
  pause: boolean[] = [],
  heard: { price?: string; stock?: number } = {},
): { toks: string[]; orig: string[]; took: { price: boolean; stock: boolean } } {
  const t: string[] = []
  const o: string[] = []
  /** A pause heard after each word kept. */
  const pz: boolean[] = []
  let src = 0
  const push = (a: string, b: string) => {
    t.push(a)
    o.push(b)
    pz.push(!!pause[src])
  }
  const del = (at: number, n: number) => {
    t.splice(at, n)
    o.splice(at, n)
    pz.splice(at, n)
  }
  const hp = heard.price !== undefined && heard.price !== '' ? Number(heard.price) : NaN
  const heardPrice = Number.isFinite(hp) && hp > 0 ? hp : null
  const heardStock = heard.stock !== undefined && Number.isFinite(heard.stock) && heard.stock >= 0 ? heard.stock : null
  // Each was said once, so each is taken once (see withoutPriceAndStock).
  const took = { price: false, stock: false }
  const tabWords = (re: RegExp) =>
    new Set(config.tabs.filter((x) => re.test(x.n)).flatMap((x) => x.w.map((w) => w.toLowerCase())))
  const colours = tabWords(/^colou?r/i)
  const styles = tabWords(/^(style|offer)/i)
  const countWord = (w: string | undefined) => w === 'set' || w === 'pack' || w === 'bundle' || w === 'lot' || w === 'box'
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i]!
    const n1 = toks[i + 1]
    src = i
    if (w === 'wif') {
      push('with', 'with')
      continue
    }
    if ((w === 'ex' || w === 'double') && n1 === 'ex' && toks[i + 2] === 'el') {
      push('xxl', 'XXL')
      i += 2
      continue
    }
    if (w === 'ex' && n1 === 'el' && !isNumberWord(toks[i - 1])) {
      push('xl', 'XL')
      i += 1
      continue
    }
    if (w === 'tree') {
      const unitNext = n1 !== undefined && Object.prototype.hasOwnProperty.call(UNITS, n1) && n1 !== 'l' && n1 !== 'm'
      const sizeNext = n1 !== undefined && BY.has(n1) && isNumberWord(toks[i + 2])
      const counted = toks[i - 1] === 'of' && countWord(toks[i - 2])
      if (unitNext || sizeNext || counted) {
        push('three', 'three')
        continue
      }
    }
    if (w === 'one' && (n1 === undefined || isNumberWord(n1))) {
      // The sentence-ender before a number or at the end: "the brass one,
      // forty centimetre" is 40cm brass, never 140cm.
      const word = (x: string | undefined) =>
        x !== undefined &&
        /^[a-z]{3,}$/.test(x) &&
        !isNumberWord(x) &&
        !ONE_KEEPS.has(x) &&
        !ONE_AFTER.has(x) &&
        !LEAD_FILLERS.has(x) &&
        !HESITATIONS.has(x) &&
        !MONEY.has(x)
      const n = t.length
      const theAt =
        t[n - 2] === 'the' && word(t[n - 1]) ? n - 2 : t[n - 3] === 'the' && word(t[n - 2]) && word(t[n - 1]) ? n - 3 : -1
      if (theAt >= 0) {
        // "the gold one" is "gold": the article goes with it.
        del(theAt, 1)
        continue
      }
      if (word(t[n - 1]) && (INTENSIFIERS.test(t[n - 2] ?? '') || PRAISE.test(t[n - 1]!))) continue
      // A pause straight after it: "lamp brass one, fifty centimetre" is a
      // 50cm brass lamp. Without the pause "one fifty" may be 150.
      if (pause[i] && n1 !== undefined && word(t[n - 1])) continue
    }
    // "rug the one by one point five metre": the first side, not "the one".
    if (w === 'the' && n1 === 'one' && BY.has(toks[i + 2] ?? '') && isNumberWord(toks[i + 3])) continue
    // Paper sizes and lamp bases said as a letter and a number: "poster
    // frame a three" is A3, "e twenty seven bulb" E27. A count stays a count:
    // "a three piece set", "a two by three".
    if (w === 'a' && n1 !== undefined) {
      const v = n1 in ONES ? ONES[n1]! : /^\d$/.test(n1) ? Number(n1) : -1
      const n2 = toks[i + 2]
      const counts = n2 !== undefined && (Object.prototype.hasOwnProperty.call(UNITS, n2) || BY.has(n2) || COUNT_NOUNS.has(n2) || MAYBE_COUNT_NOUNS.has(n2) || isNumberWord(n2))
      if (v >= 0 && v <= 6 && !counts && (PAPER_BEFORE.test(toks[i - 1] ?? '') || n2 === 'size' || n2 === 'paper')) {
        push(`a${v}`, `A${v}`)
        i += n2 === 'size' ? 2 : 1
        continue
      }
    }
    if (w === 'e' && isNumberWord(n1)) {
      const r = readNumber(toks, i + 1)
      if (r && LAMP_BASES.has(r.value) && !Object.prototype.hasOwnProperty.call(UNITS, toks[r.end] ?? '') && !BY.has(toks[r.end] ?? '')) {
        push(`e${r.value}`, `E${r.value}`)
        i = r.end - 1
        continue
      }
    }
    if (w === 'one' && n1 === 'set' && !isNumberWord(toks[i - 1])) {
      const n2 = toks[i + 2]
      if (n2 === 'of') continue
      if (isNumberWord(n2)) {
        i += 1
        continue
      }
    }
    // Praise after an exclamation is not the name: "mug wah very nice one
    // ceramic" is a ceramic mug. Only straight after "wah", "sia", "walao"
    // or "wow": "nice" elsewhere is said as heard.
    if (/^(wah|sia|walao|wow)$/.test(w)) {
      let k = i + 1
      if (/^(very|so|damn|super|really)$/.test(toks[k] ?? '')) k++
      if (/^(nice|beautiful|pretty|chio|shiok|lovely)$/.test(toks[k] ?? '')) {
        k++
        if (toks[k] === 'one') k++
        i = k - 1
        continue
      }
    }
    if (w === 'can' && n1 === 'do') {
      i += 1
      continue
    }
    if (w === 'a' && n1 === 'bit' && toks[i + 2] !== undefined && i > 0) {
      i += 1
      continue
    }
    if (t.length > 0 && w === t[t.length - 1] && /^[a-z]{3,}$/.test(w) && !isNumberWord(w)) continue
    if (isParticle(toks, orig, i)) continue
    push(w, orig[i] ?? w)
  }
  // The end of what was said: before the money, and again after it ("mug
  // nice one six dollars" ends on "one" once the price is gone).
  const tidyEnd = () => {
    for (let guard = 0; guard < 12 && t.length > 1; guard++) {
      const n = t.length
      const last = t[n - 1]!
      const prev = t[n - 2]!
      let cut = 0
      if (TRAIL_PARTICLES.has(last) || HESITATIONS.has(last)) cut = 1
      else if (n > 3 && last === 'not' && prev === 'or' && t[n - 3] === 'can') cut = 3
      else if (n > 2 && last === 'that' && prev === 'like') cut = 2
      else if (last === 'can' && (colours.has(prev) || styles.has(prev))) cut = 1
      else if ((last === 'colour' || last === 'color') && colours.has(prev)) cut = 1
      else if (last === 'one' && !isNumberWord(prev) && !ONE_KEEPS.has(prev) && !ONE_AFTER.has(prev) && !LEAD_FILLERS.has(prev)) cut = 1
      if (!cut) break
      del(n - cut, cut)
    }
  }
  // The stock and price the AI heard, said at the end in a form the money
  // rule below does not take: "two left", "four packs", "last one only",
  // "thirty nine ninety" (39.90), "one dollar fifty" (1.50). Only the very
  // values heard, and only at the end.
  const heardEnd = () => {
    for (let guard = 0; guard < 4; guard++) {
      if (heardStock !== null && !took.stock) {
        let e = t.length
        while (e > 1 && STOCK_AFTER.test(t[e - 1]!)) e--
        let gone = false
        for (let s = e - 1; s >= Math.max(1, e - 4); s--) {
          const r = readNumber(t, s)
          if (!r || r.end !== e || r.value !== heardStock) continue
          const from = t[s - 1] === 'last' && s > 1 ? s - 1 : s
          // A stock word after it, or "last" before: a bare number may be the name's.
          if (e === t.length && from === s) break
          // The name's own count stays: "set of four", "pack of six".
          if (/^(of|x|by|plus|size|set|pack|bundle)$/.test(t[from - 1]!)) break
          del(from, t.length - from)
          gone = took.stock = true
          break
        }
        if (gone) continue
      }
      const before = t.length
      tidyEnd()
      if (t.length < before) continue
      if (heardPrice !== null && !took.price) {
        let gone = false
        for (let s = Math.max(1, t.length - 6); s < t.length - 1 && !gone; s++) {
          const r1 = readNumber(t, s)
          if (!r1 || DIGIT.test(t[s]!)) continue
          let m = r1.end
          if (t[m] === 'dollar' || t[m] === 'dollars') m++
          const r2 = readNumber(t, m)
          if (!r2 || DIGIT.test(t[m] ?? '') || r2.value < 10 || r2.value > 99) continue
          const end = t[r2.end] === 'cents' || t[r2.end] === 'cent' ? r2.end + 1 : r2.end
          if (end !== t.length || Math.abs(r1.value + r2.value / 100 - heardPrice) > 1e-9) continue
          if (BY.has(t[s - 1]!) || /^(of|x|plus|size)$/.test(t[s - 1]!)) continue
          del(s, t.length - s)
          gone = took.price = true
        }
        if (gone) continue
      }
      break
    }
  }
  heardEnd()
  // Money, anywhere: a number then "dollars" (the number and the word go),
  // with "a" before "a hundred", and a price word left before it at the end
  // ("cushion for twenty dollars"). "Hundred" alone is not a price: "hundred
  // dollar bill frame" stays.
  // The price is one number ending at "dollars", and only that: "forty by
  // forty twenty dollars" keeps its size, "set of six thirty dollars" its
  // count. Of the readings that end there, the longest that leaves a size
  // its side ("sixty by ninety one hundred twenty dollars" is 120, not
  // 9120) and puts no tens before "hundred" ("two thirty one hundred
  // twenty nine dollars" is 129, after a side of 230).
  for (let i = t.length - 1; i > 0; i--) {
    if (!MONEY.has(t[i]!)) continue
    let from = i
    while (from > 0 && (isNumberWord(t[from - 1]) || /^(and|point|hundred|thousand)$/.test(t[from - 1]!))) from--
    let k = i
    const afterSide = (s: number) => s > 1 && BY.has(t[s - 1]!) && isNumberWord(t[s - 2])
    // The price the AI heard, when one reading of the words is that very
    // number: "two thirty, one ninety nine dollars" (199) leaves the side
    // 230, "two hundred, two hundred dollars" the side 200.
    let known = false
    if (heardPrice !== null && !took.price) {
      for (let s = from; s < i && !known; s++) {
        if (afterSide(s)) continue
        const r = readNumber(t, s)
        if (r && r.end === i && r.value === heardPrice) {
          k = s
          known = true
          break
        }
        const h = t[s]! in ONES ? ONES[t[s]!]! : 0
        const r2 = h >= 1 && h <= 9 && !DIGIT.test(t[s + 1] ?? '') ? readNumber(t, s + 1) : null
        if (r2 && r2.end === i && r2.value >= 10 && r2.value <= 99 && h * 100 + r2.value === heardPrice) {
          k = s
          known = true
        }
      }
    }
    for (let s = from; s < i && !known; s++) {
      if (afterSide(s)) continue
      if (t[s]! in TENS && t.slice(s, i).some((w) => w === 'hundred' || w === 'thousand')) continue
      const r = readNumber(t, s)
      if (r && r.end === i) {
        k = s
        break
      }
    }
    if (!known && k === i && i > 1 && /^(hundred|thousand)$/.test(t[i - 1]!) && t[i - 2] === 'a') k = i - 2
    // A price said the colloquial way: "three fifty dollars" is 350, "one
    // nineteen dollars" 119. Not a count ("set of three twenty dollars"), a
    // side ("by two twenty dollars") or a number's own ones ("forty two"),
    // unless a pause comes between ("by two thirty, one ninety nine dollars").
    if (!known && k < i && k > 0) {
      const r = readNumber(t, k)
      const p = t[k - 1]!
      const before = t[k - 2]
      if (
        r &&
        r.value >= 10 &&
        r.value <= 99 &&
        !DIGIT.test(t[k]!) &&
        p in ONES &&
        ONES[p]! >= 1 &&
        ONES[p]! <= 9 &&
        !(
          before !== undefined &&
          ((before in TENS && !pz[k - 2]) || BY.has(before) || /^(of|pack|packs|set|sets|pair|pairs|lot|bundle)$/.test(before))
        )
      ) {
        k--
      }
    }
    if (k < i) {
      const end = i === t.length - 1
      if (known) took.price = true
      del(k, i - k + 1)
      // "for" stays in an offer: "five for ten dollars".
      if (end && k > 1 && /^(at|for|only|price|is|@)$/.test(t[k - 1]!) && !(t[k - 1] === 'for' && isNumberWord(t[k - 2]))) {
        del(k - 1, 1)
        k--
      }
      i = k
    }
  }
  heardEnd()
  tidyEnd()
  return { toks: t, orig: o, took }
}

/**
 * Tidy the raw text into lower-case tokens, keeping what each was. Light
 * (an AI answer) keeps hyphens, slashes and apostrophes as written:
 * "Anti-slip", "Black/White", "Men's".
 */
function tidy(raw: string, light: boolean): { toks: string[]; orig: string[]; pause: boolean[] } {
  let s = String(raw ?? '')
    .normalize('NFKC')
    // Emoji never belong in a name (TikTok refuses them): dropped.
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, ' ')
  if (light) {
    // A count spaced before a size written whole is a pack of that size:
    // "Cushion Cover 2 x 45x45cm" is two 45x45cm covers, never a 2x45x45cm
    // size.
    s = s.replace(
      /(^|[\s,(])([2-9])\s*[x×]\s+(\d+(?:\.\d+)?[x×]\d+(?:\.\d+)?(?:[x×]\d+(?:\.\d+)?)?(?:cm|mm|inch|in|m)?)(?![\w.])/gi,
      '$1$3 x$2',
    )
  }
  s = s
    .replace(/[×✕✖]/g, ' x ')
    // Feet and inches together, 5'3", are one side kept as written ("5ft3"):
    // never read as a side of 3 and another of 5ft.
    .replace(/(\d+)\s*['’′]\s*(\d{1,2})\s*(?:"|”|''|″|′′)/g, ' $1ft$2 ')
    // Feet and inch marks straight after a number: 5'x7' is 5x7ft, 10.5" is
    // 10.5 inch. Not an apostrophe in a word ("90's", "Rock'n'roll"). NFKC
    // has already made a double prime (″) two primes (′′): inches too.
    .replace(/(\d)\s*(?:"|”|''|″|′′)(?!(?!x\s*\d)[a-z])/gi, '$1 inch ')
    .replace(/(\d)\s*['’′](?!(?!x\s*\d)[a-z])/gi, '$1 ft ')
    .replace(/(\s(?:inch|ft)\s+)x(?=\s*\d)/gi, '$1x ')
    .replace(/[“”"‘`]/g, ' ')
  s = light ? s.replace(/’/g, "'") : s.replace(/[’']/g, '')
  s = s
    // Numbers as written: "1,200" is 1200, "30,5x20,5cm" is 30.5x20.5cm and
    // ".75L" is 0.75L, before commas and stray dots become spaces. A list
    // stays a list: "100,200,300cm" and "300,500ml" are three and two sizes
    // (a thousands group starts with one or two digits, or is all zeros:
    // "1,200", "10,000mAh", "120,000"), and a decimal comma has one digit
    // after it, on a number not in a list, before its unit or a size's x
    // ("1,5L", "1,5 L", "1,2 x 1,6 m"; "20,24cm" and "8,10inch" are lists).
    .replace(/(^|[^\d.,])(\d{1,3})((?:,\d{3})+)(?![\d,])/g, (m, a: string, h: string, g: string) =>
      h.length < 3 || /^(?:,000)+$/.test(g) ? a + h + g.replace(/,/g, '') : m,
    )
    .replace(/(?<![\d.,])(\d+),(\d)(?![\d,])(?=[a-z×*]|\s*[x×*]\s*\d|\s*(?:cm|mm|m|mtr|l|ltr|ml|kg|inch|ft)\b)/gi, '$1.$2')
    .replace(/(^|[\s(x*])\.(\d)/gi, '$10.$2')
    // A comma or semicolon in what was heard is a pause (voice only): kept
    // as a mark, so "brass one, fifty centimetre" is not 150cm.
    .replace(/[,;]/g, light ? ' ' : ` ${PAUSE} `)
    .replace(/[,;:!?()[\]{}|]/g, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/(\d)\s*[x*]\s*(?=\.?\d)/gi, '$1 x ')
  // A number and its unit come apart ("40cm" is 40 cm, "6pcs" 6 pcs). Any
  // other mix of letters and digits is a code, kept whole as written: "3D",
  // "S24", "4K", "E27", "B12", "2in1" (a spoken identifier, "A3", is
  // dropped whole by dropIdentifier).
  s = s
    .replace(/(^|[^a-z\d.])(\d+(?:\.\d+)?)([a-z]+)(?![a-z\d])/gi, (m, a: string, n: string, u: string, at: number, all: string) =>
      // The brand 3M is not three metres: "Hooks 3M Adhesive", "3M tape".
      light && n === '3' && u === 'M' && /^\s+(?:adhesive|command|tape|tapes|strips?|sticky|double|mounting|hooks?|scotch|brand)\b/i.test(all.slice(at + m.length))
        ? m
        : Object.prototype.hasOwnProperty.call(UNITS, u.toLowerCase()) || /^ft$/i.test(u)
        ? `${a}${n} ${u}`
        : // Written "8in" is 8 inch ("2in1" is a code, and a spaced "6 in a
          // pack" is the word "in").
          /^in$/i.test(u)
          ? `${a}${n} inch`
          : m,
    )
    // "x2" stays as written (a count: "Mug 350ml x2") and "X1" is a code
    // ("Model X1 lamp"): neither is split into a size.
    .replace(/(^|\s)-+(?=\s|$)/g, ' ')
  // "fo-ty" is one number word said in two beats: joined, not split.
  if (!light) {
    s = s
      .replace(/\b([a-z]+)-([a-z]+)\b/gi, (m, a: string, b: string) => (isNumberWord((a + b).toLowerCase()) ? a + b : m))
      .replace(/([a-z])-([a-z])/gi, '$1 $2')
  }
  const orig = s.split(/\s+/).filter(Boolean)
  // "w / free gift" and "w/" stay whole; any other slash splits (voice only).
  const out: string[] = []
  const keep: string[] = []
  const pause: boolean[] = []
  for (const o of orig) {
    if (o === PAUSE) {
      if (pause.length > 0) pause[pause.length - 1] = true
      continue
    }
    if (light || /^w\/$/i.test(o) || !o.includes('/')) {
      out.push(o.toLowerCase())
      keep.push(o)
      pause.push(false)
    } else {
      for (const p of o.split('/').filter(Boolean)) {
        out.push(p.toLowerCase())
        keep.push(p)
        pause.push(false)
      }
    }
  }
  return { toks: out, orig: keep, pause }
}

/** A pause heard (a comma in the transcript): a mark between words, never a word. */
const PAUSE = '\u241f'

/** Words a count after a size counts: "… by two thirty two pcs", "two panels", "two pillow case". */
const COUNTED_AFTER_SIZE = new Set([
  'pcs', 'pc', 'piece', 'pieces', 'peace', 'pis', 'set', 'sets', 'pack', 'packs', 'panel', 'panels', 'pair', 'pairs',
  'pillow', 'pillows', 'pillowcase', 'pillowcases', 'unit', 'units', 'nos',
])

/** Things sold in packs, where "2 x 140 x 260" may be two of them. */
const TEXTILES = new Set([
  'towel', 'towels', 'curtain', 'curtains', 'panel', 'panels', 'sheet', 'sheets', 'bedsheet', 'bedsheets', 'napkin',
  'napkins', 'cover', 'covers', 'pillowcase', 'pillowcases', 'cushion', 'cushions', 'pillow', 'pillows', 'blind',
  'blinds', 'drape', 'drapes', 'quilt', 'quilts', 'blanket', 'blankets', 'throw', 'throws',
])

/** Units a speech model mishears into: read as units in voice, never in an AI answer ("2 peace lily"). */
const MISHEARD_UNITS = new Set([
  'centi', 'senti', 'sentimeter', 'sentimeters', 'sentimetre', 'sentimetres', 'santimeter', 'inchs', 'leter', 'pis',
  'peace', 'peaces', 'el',
])

/**
 * Words, numbers, units and size words, with numbers read and "two seventy"
 * made 270 where it is plainly one side of a big size.
 */
function itemsOf(toks: string[], orig: string[], light: boolean): Item[] {
  const items: Item[] = []
  let i = 0
  while (i < toks.length) {
    const n = readNumber(toks, i, light)
    if (n) {
      // The last side of a size, then a count said in words: "one forty by
      // two thirty two pcs" is 140x230cm and 2pcs, "thirty by forty, two
      // pcs" 30x40cm and 2pcs, never a side of 232 or 42. Only before a
      // word that is counted, so "forty five by forty five" stays 45.
      const tail = toks[n.end - 1]!
      const ones = n.end - i >= 2 && tail in ONES && ONES[tail]! < 10 ? ONES[tail]! : 0
      const prevW = (at: number) => (items[at]?.k === 'w' ? (items[at] as { t: string }).t : '')
      const p1 = items.length - 1
      const sideOfSize =
        (BY.has(prevW(p1)) && items[p1 - 1]?.k === 'num') ||
        (items[p1]?.k === 'num' && BY.has(prevW(p1 - 1)) && items[p1 - 2]?.k === 'num')
      const prevTok = toks[n.end - 2]!
      if (ones && sideOfSize && (prevTok in TENS || prevTok === 'hundred' || prevTok === 'and') && COUNTED_AFTER_SIZE.has(toks[n.end] ?? '')) {
        items.push({ k: 'num', v: fmt(n.value - ones), single: false, words: true })
        items.push({ k: 'num', v: String(ones), single: false, words: true })
        i = n.end
        continue
      }
      items.push({ k: 'num', v: n.text ?? fmt(n.value), single: n.single, words: n.words, lone: n.end - i === 1 && toks[i] === 'one' })
      i = n.end
      continue
    }
    const t = toks[i]!
    items.push({ k: 'w', t, orig: orig[i] ?? t })
    i++
  }
  const isUnit = (t: string) => Object.prototype.hasOwnProperty.call(UNITS, t) && !(light && MISHEARD_UNITS.has(t))
  const byWord = (t: string) => (light ? t === 'x' || t === 'by' : BY.has(t))
  // Size words and units, now that the numbers are known.
  const isNumAt = (j: number) => items[j]?.k === 'num'
  for (let j = 0; j < items.length; j++) {
    const it = items[j]!
    if (it.k !== 'w') continue
    if (byWord(it.t) && j > 0 && (isNumAt(j - 1) || items[j - 1]?.k === 'unit')) {
      const after = it.t === 'multiplied' && (items[j + 1] as { t?: string })?.t === 'by' ? j + 2 : j + 1
      if (isNumAt(after)) {
        if (after === j + 2) items.splice(j + 1, 1)
        items[j] = { k: 'by', orig: it.orig }
        continue
      }
    }
    if (j > 0 && isNumAt(j - 1) && isUnit(it.t)) {
      items[j] = { k: 'unit', u: UNITS[it.t]!, orig: it.orig }
    } else if (it.t === 'foot' && j > 1 && isNumAt(j - 1) && items[j - 2]?.k === 'by') {
      items[j] = { k: 'unit', u: 'ft', orig: it.orig }
    } else if (light && it.t === 'in' && j > 1 && isNumAt(j - 1) && items[j - 2]?.k === 'by' && !isNumAt(j + 1)) {
      // A written size "5x7 in" is inches ("8in" was made "8 inch" by tidy).
      // After a lone number it is the word: "6 in a pack", "Set of 3 in
      // gift box", "2 in 1".
      items[j] = { k: 'unit', u: 'inch', orig: it.orig }
    }
  }
  // A lone "one" is a number only beside a size word or a unit: "next one is
  // 45 by 45" has no 1 in it. After "next" or "this" it is never a number.
  for (let j = 0; j < items.length; j++) {
    const it = items[j]!
    const prev = items[j - 1]
    if (it.k === 'num' && it.lone && prev?.k === 'w' && ONE_AFTER.has(prev.t)) {
      items[j] = { k: 'w', t: 'one', orig: 'one' }
    }
  }
  for (let j = 0; j < items.length; j++) {
    const it = items[j]!
    const next = items[j + 1]?.k
    const counts = items[j + 1]?.k === 'w' && COUNTED.has((items[j + 1] as { t: string }).t)
    if (it.k === 'num' && it.lone && !counts && next !== 'by' && next !== 'unit' && next !== 'num' && items[j - 1]?.k !== 'by') {
      items[j] = { k: 'w', t: 'one', orig: 'one' }
    }
  }
  // "two seventy by two twenty": a lone ONES word straight before a 10-99
  // said in words is hundreds when it is one side of a size whose other
  // side is a hundred or more too, the second side of a size ("seventy by
  // one forty"), "one" ("one fifty ml", "one sixty by sixty": nobody says a
  // count of one), or a volume ("three fifty ml"). "Set of four twelve inch
  // plates", "two forty by forty cushions" and "pack of three fifty by
  // fifty" are a count and a number, and stay two.
  const pairAt = (j: number): boolean => {
    const a = items[j]
    const b = items[j + 1]
    if (a?.k !== 'num' || b?.k !== 'num' || !a.single || !b.words) return false
    const bv = Number(b.v)
    if (!(bv >= 10 && bv <= 99)) return false
    const before = items[j - 1]
    return !(before?.k === 'w' && /^(of|pack|bundle|lot|pair|pairs|x)$/.test(before.t))
  }
  const big = (j: number): boolean => {
    const it = items[j]
    return it?.k === 'num' && Number(it.v) >= 100
  }
  for (let j = 0; j + 1 < items.length; j++) {
    if (!pairAt(j)) continue
    const after = items[j + 2]
    const before = items[j - 1]
    const rightBig = after?.k === 'by' && (big(j + 3) || pairAt(j + 3))
    const leftBig = before?.k === 'by' && big(j - 2)
    const secondSide = before?.k === 'by' && isNumAt(j - 2)
    const one = Number((items[j] as { v: string }).v) === 1
    const volume = after?.k === 'unit' && after.u === 'ml'
    // "one forty wide, two forty long": the second measure after a big first.
    const measure = (x: Item | undefined) => x?.k === 'w' && MEASURE_WORDS.test(x.t)
    const nextMeasure = measure(after) && measure(before) && big(j - 2)
    if (rightBig || leftBig || secondSide || one || volume || nextMeasure) {
      const a = items[j] as { v: string }
      const b = items[j + 1] as { v: string }
      items.splice(j, 2, { k: 'num', v: String(Number(a.v) * 100 + Number(b.v)), words: true })
    }
  }
  // Sizes.
  const out: Item[] = []
  // What comes in packs of two or more: a small number beside its size may
  // be the count.
  const textile = toks.some((t) => TEXTILES.has(t))
  const isCount = (n: number, most: number) => Number.isInteger(n) && n >= 2 && n <= most
  for (let j = 0; j < items.length; ) {
    const it = items[j]!
    if (it.k !== 'num') {
      // A size word or unit left over (no number beside it) is a word again.
      if (it.k === 'by') out.push({ k: 'w', t: it.orig.toLowerCase(), orig: it.orig })
      else if (it.k === 'unit') out.push({ k: 'w', t: it.orig.toLowerCase(), orig: it.orig })
      else out.push(it)
      j++
      continue
    }
    const nums = [it.v]
    let unit: string | null = null
    let k = j + 1
    if (items[k]?.k === 'unit') unit = (items[k++] as { u: string }).u
    const firstUnit = unit
    // Once a side carried its unit, a small number after an "x" (or
    // "times") without one is a count: "Bowl 15cm x 4" and "40x40cm x 2".
    // A side like the first is still a side: "120 cm x 180", "60cm x 90",
    // "Frame 5inch x 7", and "Ten mm by ten" is a size.
    const countAfter = (at: number) => {
      // A number of pieces is never a side: "Plates 4pcs x 27cm", "330ml x 4pcs".
      if (unit === 'pcs' || (items[at + 2] as { u?: string } | undefined)?.u === 'pcs') return true
      if (!unit || items[at + 2]?.k === 'unit') return false
      if (!/^(x|\*|times|multiply|multiplied)$/i.test((items[at] as { orig: string }).orig)) return false
      const n = Number((items[at + 1] as { v: string }).v)
      // After a volume or a weight it is always a count: "Bottle 1L x 2".
      return nums.length > 1 || !DIM_UNITS.has(unit) || (n < 10 && n * 2 < Number(nums[0]))
    }
    while (items[k]?.k === 'by' && items[k + 1]?.k === 'num' && !countAfter(k)) {
      nums.push((items[k + 1] as { v: string }).v)
      k += 2
      if (items[k]?.k === 'unit') unit = (items[k++] as { u: string }).u
    }
    const sides = nums.map(Number)
    if (nums.length > 1 && unit && unit !== 'pcs' && !DIM_UNITS.has(unit)) {
      // A count times a measure that is not a length: "2 x 350ml" is two
      // mugs of 350ml, never a 2x350cm size. Kept as written.
      nums.forEach((v, i) => {
        if (i > 0) out.push({ k: 'w', t: 'x', orig: 'x' })
        if (i < nums.length - 1) out.push({ k: 'num', v })
      })
      out.push({ k: 'nu', text: plainNum(nums[nums.length - 1]!) + unit })
    } else if (nums.length === 3 && textile && isCount(sides[0]!, 9) && sides[1]! >= 50 && sides[2]! >= 50) {
      // A pack count before a big size, on what comes in packs: "Curtains 2
      // x 140 x 260 cm" is a pair of 140x260cm curtains, not a third side.
      // Elsewhere it is a side: "Foam Mattress 5 x 90 x 190 cm" is 5cm thick.
      out.push({ k: 'dim', text: nums.slice(1).map(plainNum).join('x') + (unit && DIM_UNITS.has(unit) ? unit : 'cm') })
      out.push({ k: 'w', t: `x${plainNum(nums[0]!)}`, orig: `x${plainNum(nums[0]!)}` })
    } else if (nums.length === 3 && textile && !unit && isCount(sides[2]!, 4) && sides[0]! >= 30 && sides[1]! >= 30) {
      // ... or after one written with no unit: "Towel 70 x 140 x 2",
      // "Cushion 45 x 45 x 2". Not "Shelf 80 x 60 x 2" (2cm thick), and
      // never a count of 1.
      out.push({ k: 'dim', text: nums.slice(0, 2).map(plainNum).join('x') + 'cm' })
      out.push({ k: 'w', t: `x${plainNum(nums[2]!)}`, orig: `x${plainNum(nums[2]!)}` })
    } else if (
      light &&
      nums.length === 2 &&
      !firstUnit &&
      unit &&
      DIM_UNITS.has(unit) &&
      isCount(sides[0]!, 9) &&
      sides[0]! * 2 < sides[1]!
    ) {
      // A count times one measure, written: "Plates 4 x 27cm" is four 27cm
      // plates, never a 4x27cm size. Kept as written.
      out.push({ k: 'num', v: nums[0]! })
      out.push({ k: 'w', t: 'x', orig: 'x' })
      out.push({ k: 'nu', text: plainNum(nums[1]!) + unit })
    } else if (
      nums.length === 2 &&
      !unit &&
      out[out.length - 1]?.k === 'w' &&
      (out[out.length - 1] as { t: string }).t === 'of' &&
      sides.every((n) => Number.isInteger(n) && n <= 24)
    ) {
      // Counts, not a size: "Pack of 2 x 3 hooks" is never a 2x3cm size.
      out.push({ k: 'num', v: nums[0]! })
      out.push({ k: 'w', t: 'x', orig: 'x' })
      out.push({ k: 'num', v: nums[1]! })
    } else if (nums.length > 1) {
      const dimUnit = !!unit && DIM_UNITS.has(unit)
      out.push({ k: 'dim', text: nums.map(plainNum).join('x') + (dimUnit ? unit : 'cm'), ...(dimUnit ? {} : { bare: true }) })
    } else if (unit) {
      out.push({ k: 'nu', text: plainNum(nums[0]!) + unit })
    } else {
      out.push({ k: 'num', v: nums[0]! })
    }
    j = k
  }
  // A size written without its unit after (or before) one in inches or feet
  // takes that unit: "Frame 11x14 inch matted to 8x10" is 8x10inch, never cm.
  const stated = out.filter((x): x is { k: 'dim'; text: string; bare?: boolean } => x.k === 'dim' && !x.bare)
  const unitOf = (d: { text: string }) => /(inch|ft)$/.exec(d.text)?.[1] ?? ''
  const u0 = stated[0] ? unitOf(stated[0]) : ''
  if (u0 && stated.every((d) => unitOf(d) === u0)) {
    for (const x of out) if (x.k === 'dim' && x.bare) x.text = x.text.replace(/cm$/, u0)
  }
  return out
}

/** Words that name a measure after its number: "one forty wide, two forty long". */
const MEASURE_WORDS = /^(wide|long|high|tall|deep|width|length|height|depth)$/

/** The word list's own form of a size, orientation kept: "(270x220cm)". */
function listSize(text: string, config: WordPadConfig): string | null {
  const k = text.toLowerCase()
  return config.sizes.find((s) => s.replace(/[()\s]/g, '').toLowerCase() === k) ?? null
}

/**
 * Snap spoken or written words to the team's words and format. Never throws;
 * an empty input gives an empty name.
 *
 * `light` is for an AI answer, which is already written, not heard: sizes
 * and units are normalised and the list's own words take the team's casing,
 * but nothing is bent fuzzily, no word is dropped as a filler, number words
 * stay words ("Two tone vase"), and hyphens, slashes and the model's own
 * capitals on words not on the list ("Le Creuset") are kept.
 */
export function snapSpoken(
  raw: string,
  opts: {
    config: WordPadConfig
    identifier?: string
    max?: number
    light?: boolean
    /** The price and stock heard with the words: off the end before the name is fitted (see withoutPriceAndStock). */
    heard?: { price?: string; stock?: number }
  },
): SnapResult {
  const { config } = opts
  const light = !!opts.light
  const snapped: { from: string; to: string }[] = []
  const unknown: string[] = []
  const text = stripIdentifier(String(raw ?? ''), opts.identifier)
  const tidied = tidy(text, light)
  let toks = tidied.toks
  let orig = tidied.orig
  let heard = opts.heard
  if (light && toks.length > 1 && opts.identifier && stripIdentifier(orig[orig.length - 1]!, opts.identifier) === '') {
    // An AI answer that put the identifier at the end: "Cushion blue A7".
    toks = toks.slice(0, -1)
    orig = orig.slice(0, -1)
  }
  if (!light) {
    const { start, end } = dropIdentifier(toks, opts.identifier)
    const prepped = voicePrep(toks.slice(start, end), orig.slice(start, end), config, tidied.pause.slice(start, end), opts.heard)
    toks = prepped.toks
    orig = prepped.orig
    if (heard) {
      heard = {
        ...(prepped.took.price ? {} : { price: heard.price }),
        ...(prepped.took.stock ? {} : { stock: heard.stock }),
      }
    }
  }
  const items = itemsOf(toks, orig, light)
  // An answer in Title Case ("Blue Velvet Seat Cushion") is not the model's
  // own casing to keep; anything else is.
  // Units and size letters ("x", "cm") are not words: "40 x 40 cm" does not
  // stop "Velvet Seat Cushion 40 x 40 cm, Blue" from being Title Case.
  // Nor is a glued count: "Glass Mug Double Wall 250ml x2".
  // Nor are the small joining words Title Case leaves in lower case: "Set
  // of 3", "with Glass Front".
  const letters = orig.filter(
    (o) =>
      /^[a-z]/i.test(o) &&
      !Object.prototype.hasOwnProperty.call(UNITS, o.toLowerCase()) &&
      !/^(x|by|x\d+)$/i.test(o) &&
      !/^(of|with|w\/|and|for|in|on|to|or|the|a|an)$/.test(o),
  )
  const titleCase = letters.length >= 2 && letters.every((o) => /^[A-Z]/.test(o))

  // Words, phrase by phrase, between the numbers.
  const vocab = vocabOf(config)
  const colourWords = new Set(
    config.tabs.filter((t) => /^colou?r/i.test(t.n)).flatMap((t) => t.w.map((w) => w.toLowerCase())),
  )
  const parts: { text: string; kind: 'dim' | 'num' | 'word'; known?: boolean }[] = []
  let lastDropped = ''
  for (let j = 0; j < items.length; ) {
    const it = items[j]!
    if (it.k === 'dim') {
      parts.push({ text: it.text, kind: 'dim' })
      j++
      continue
    }
    if (it.k === 'nu') {
      parts.push({ text: it.text, kind: 'num' })
      j++
      continue
    }
    if (it.k === 'num') {
      parts.push({ text: it.v, kind: 'num' })
      j++
      continue
    }
    // A run of words.
    let e = j
    while (e < items.length && items[e]!.k === 'w') e++
    const run = items.slice(j, e) as { k: 'w'; t: string; orig: string }[]
    const words = run.map((r) => r.t)
    const numberNext = e < items.length
    for (let i = 0; i < words.length; ) {
      const w = words[i]!
      if (!light) {
        // Fillers first, so a filler is never bent onto a pad word.
        const lead = parts.length === 0
        const drop =
          HESITATIONS.has(w) ||
          (lead && LEAD_FILLERS.has(w)) ||
          (lead && w === 'one' && ONE_AFTER.has(lastDropped)) ||
          // "cushion size forty by forty": the word before a size.
          (w === 'size' && i === words.length - 1 && numberNext && !SIZE_NAMES.has(words[i - 1] ?? '')) ||
          // "cushion colour blue": the word before a colour.
          ((w === 'colour' || w === 'color') && i > 0 && colourWords.has(words[i + 1] ?? '') && !/^(multi|two|dual|tri)$/.test(words[i - 1]!))
        if (drop) {
          lastDropped = w
          i++
          continue
        }
      }
      const hit = bestPhrase(words, i, vocab, light)
      if (hit) {
        let out = hit.v.text
        if (hit.plural) out = pluralOf(out)
        out = out
          .split(' ')
          .map((p) => teamCase(p))
          .join(' ')
        const heard = words.slice(i, i + hit.n).join(' ')
        if (hit.q === 1) snapped.push({ from: heard, to: out })
        parts.push({ text: out, kind: 'word', known: true })
        i += hit.n
        continue
      }
      const o = run[i]!.orig
      const keepCase =
        isAcronym(o) ||
        (light && !titleCase) ||
        (/^[A-Z]$/.test(o) && parts.length > 0) ||
        // A code ("E27", "3D", "S24"), not a Title Case word after a count ("3-Way", "2-Pack").
        (/\d/.test(o) && /[A-Z]/.test(o) && !/[A-Z][a-z]/.test(o))
      parts.push({ text: keepCase ? o : w, kind: 'word', known: false })
      if (/^[a-z]{3,}$/i.test(w)) unknown.push(w)
      i++
    }
    j = e
  }

  // An AI answer in another order is put in the team's: the size first
  // ("Quilt cover turquoise (270x220cm)" -> "(270x220cm) Quilt cover
  // turquoise"), and, in a Title Case answer, the item before the material
  // and colour put ahead of it ("Blue Velvet Seat Cushion" -> "Seat cushion
  // velvet blue"). Only one size, only pad words; what was said aloud keeps
  // its order.
  if (light) {
    const opener = (q: (typeof parts)[number]) => q.kind === 'num' || /^(set of|bundle of)$/i.test(q.text)
    let lead = 0
    while (lead < parts.length && opener(parts[lead]!)) lead++
    const dims = parts.map((q, i) => (q.kind === 'dim' ? i : -1)).filter((i) => i >= 0)
    if (dims.length === 1 && dims[0]! > lead) {
      const [d] = parts.splice(dims[0]!, 1)
      parts.splice(lead, 0, d!)
    }
    let at = lead
    while (at < parts.length && parts[at]!.kind === 'dim') at++
    const tabNameOf = (q: (typeof parts)[number] | undefined) =>
      q && q.kind === 'word' && q.known ? (config.tabs[tabOf(config, q.text)]?.n.toLowerCase() ?? '') : ''
    const describes = (n: string) => n === 'material' || n === 'colour' || n === 'color'
    let m = at
    while (m < parts.length && describes(tabNameOf(parts[m]))) m++
    // Only for an answer in Title Case ("Velvet Seat Cushion"): one already
    // in sentence case follows the team's own style, and "Rattan basket
    // large" is how the team writes it.
    // Not when the item starts a compound ("Rattan Table Lamp" is a table
    // lamp, not a table): only an item with nothing after it but a colour,
    // a material or a number.
    const tail = parts[m + 1]
    const itemEnds = !tail || tail.kind !== 'word' || describes(tabNameOf(tail))
    if (titleCase && m > at && tabNameOf(parts[m]) === 'items' && itemEnds) {
      const run = parts.slice(at, m)
      const ordered = [
        parts[m]!,
        ...run.filter((q) => tabNameOf(q) === 'material'),
        ...run.filter((q) => tabNameOf(q) !== 'material'),
      ]
      parts.splice(at, m - at + 1, ...ordered)
    }
  }

  // A size opens the name when only numbers, counts or "Set of" come before it.
  const toksOut: string[] = []
  let sizeLead = false
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    if (p.kind === 'dim') {
      const opens = parts.slice(0, i).every((q) => q.kind === 'num' || /^(set of|bundle of)$/i.test(q.text))
      const own = listSize(p.text, config)
      if (opens) sizeLead = true
      toksOut.push(opens ? (own ?? `(${p.text})`) : (own ? own.replace(/[()]/g, '') : p.text))
    } else {
      toksOut.push(p.text)
    }
  }
  // Team casing: "Set of"/"Bundle of" and the name's first word take a
  // capital, and so does the first word after a size or a unit count that
  // leads ("(40x40cm) Seat cushion", "6pcs Marble coaster", "Bundle of 2
  // (40x40cm) Cushion cover"). A bare count is not a size: "3 seater sofa".
  // Not an abbreviation: "w/ tassels" stays "w/".
  const capital = (w: string) => (/^[a-z]/.test(w) && !/^w\/$/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)
  if (toksOut.length > 0 && !isNum(toksOut[0]!)) toksOut[0] = capital(toksOut[0]!)
  let at = 0
  // After "Set of N" only a bracketed size counts: "Set of 6 kori plates".
  const counted = /^(set of|bundle of)$/i.test(toksOut[0] ?? '')
  if (counted) at = 1
  let sized = sizeLead
  while (at < toksOut.length && isNum(toksOut[at]!)) {
    if (!counted && /[a-z]/i.test(toksOut[at]!)) sized = true
    at++
  }
  if (sized && at > 0 && at < toksOut.length) toksOut[at] = capital(toksOut[at]!)
  let name = toksOut.join(' ').replace(/\s+/g, ' ').trim()
  // The price and stock go before the name is fitted, so they never cost a
  // real word ("… small medium large white 8 sets" keeps "large").
  if (heard) name = withoutPriceAndStock(name, heard)

  const budget = opts.max ?? NAME_FIT_BUDGET - (opts.identifier ? opts.identifier.trim().length + 1 : 0)
  if (name.length > budget) name = fitName(name, config, budget)
  return { name, snapped, unknown }
}

/**
 * A snapped spoken name without the price and stock the AI also heard, when
 * they were left on its end: "Seat cushion velvet blue 25 4pcs" with price
 * 25 and stock 4 is "Seat cushion velvet blue". Only at the end, only the
 * very numbers heard, and never a count that is part of the name: "3pcs
 * Knife set", "6pcs" with a stock of 4, and "Bowls set of 4" with a stock
 * of 4 all stay.
 */
export function withoutPriceAndStock(name: string, heard: { price?: string; stock?: number }): string {
  let out = name.trim()
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // A number straight after one of these is the name's own count.
  // Only words that make the number a count for certain: after "set", "box",
  // "pair" or "number" the AI's own price or stock still goes ("Tea set 15
  // 10" with price 15 and stock 10 is "Tea set").
  const counted = /(?:^|\s)(?:of|x|by|plus|size)$/i
  const cut = (re: RegExp): boolean => {
    const m = re.exec(out)
    if (!m) return false
    const before = out.slice(0, m.index)
    if (counted.test(before)) return false
    out = before
    return true
  }
  // Each was said once, so each goes once: "Mug 6pcs" with a stock of 6
  // keeps its 6pcs once "6 sets" is gone.
  let stockGone = !(heard.stock !== undefined && Number.isFinite(heard.stock))
  const p = heard.price ? Number(heard.price) : NaN
  let priceGone = !(Number.isFinite(p) && p > 0)
  for (let guard = 0; guard < 2; guard++) {
    if (!stockGone) {
      // "… last 5pcs only", "5 left" too.
      stockGone = cut(new RegExp(`\\s+(?:last\\s+)?${heard.stock}\\s*(?:pcs|units?|stocks?|sets?)?(?:\\s+(?:only|left))?$`, 'i'))
    }
    if (!priceGone) {
      const forms = [...new Set([heard.price!, String(p), p.toFixed(2)])].map(esc).join('|')
      priceGone = cut(new RegExp(`\\s+(?:\\$\\s*)?(?:${forms})(?:\\s*(?:dollars?|sgd))?$`, 'i'))
    }
  }
  return out.trim()
}

// ---------------------------------------------------------------------------
// Shorter: the Shorten chip, and the snapper's own length budget
// ---------------------------------------------------------------------------

/** The house abbreviations: with -> w/, and -> &, centimetre -> cm, pieces -> pcs; spaces tidied. */
export function abbreviate(text: string): string {
  return text
    .replace(/\bwith\b/gi, 'w/')
    .replace(/\band\b/gi, '&')
    .replace(/\b(centimetres?|centimeters?|cms)\b/gi, 'cm')
    .replace(/\b(pieces|piece)\b/gi, 'pcs')
    .replace(/(\d)\s+(cm|pcs)\b/gi, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A word or phrase with the house abbreviations, for matching only: "Cushion with insert" ~ "cushion w/ insert". */
export function houseForm(s: string): string {
  return s
    .toLowerCase()
    .replace(/\bwith\b/g, 'w/')
    .replace(/\band\b/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Words that join others: never dropped on their own, never left at the end. */
const CONNECTOR = /^(w\/|with|&|and|of|for|-|\+)$/i
/** An offer is never dropped, nor any word of one. */
const NEVER_DROP = /^(free|gift|gifts|each|pair|pairs|set|bundle|pack|display|new|bonus)$/i

/**
 * The name as units: the pad's phrases kept whole even when abbreviated
 * ("Cushion w/ insert" is the pad's "Cushion with insert"), every other word
 * on its own.
 */
function unitsOf(text: string, config: WordPadConfig): string[] {
  const phrases = [...allWords(config), 'Set of', 'Bundle of', ...COMPOUNDS]
    .filter((w) => w.trim().includes(' '))
    .map((w) => houseForm(w).split(' '))
    .sort((a, b) => b.length - a.length)
  const words = text.split(/\s+/).filter(Boolean)
  const out: string[] = []
  for (let i = 0; i < words.length; ) {
    const hit = phrases.find((p) => p.every((x, k) => words[i + k] !== undefined && houseForm(words[i + k]!) === x))
    const n = hit ? hit.length : 1
    // "BPA free" is one thing: never "free" left on its own as if a gift.
    if (!hit && words[i + 1] !== undefined && /^free$/i.test(words[i + 1]!) && !/^gifts?$/i.test(words[i + 2] ?? '') && (isAcronym(words[i]!) || FREE_OF.test(words[i]!))) {
      out.push(words.slice(i, i + 2).join(' '))
      i += 2
      continue
    }
    out.push(words.slice(i, i + n).join(' '))
    i += n
  }
  return out
}

/**
 * Two words that say one thing, dropped together or not at all: never
 * "full" without "length", "wall" without "mounted", "room" without
 * "living".
 */
const COMPOUNDS = [
  'full length', 'wall mounted', 'wall mount', 'double wall', 'living room', 'dining room', 'non slip', 'anti slip',
  'heavy duty', 'extra large', 'extra long', 'extra wide', 'quick dry', 'touch control', 'tie back', 'tie backs',
  'pillow case', 'pillow cases', 'deep pocket', 'rod pocket', 'king size', 'queen size', 'twin size', 'super single',
]
/** What a thing can be free of: "BPA free", "lead free". */
const FREE_OF = /^(lead|toxin|toxic|plastic|pvc|phthalate|latex|sugar|gluten|rust|odour|odor|dust|cruelty|maintenance|tangle|scratch|stain|wrinkle|chemical|cadmium|nickel)$/i
/**
 * Words that describe the thing named before them: the opening run of plain
 * words stops here, so the noun before is kept ("Wooden picture frame
 * walnut", "Linen duvet cover king", "Makeup organizer acrylic").
 */
const MATERIAL_WORDS = new Set([
  'walnut', 'oak', 'teak', 'pine', 'acacia', 'beech', 'birch', 'maple', 'cherry', 'mahogany', 'bamboo', 'rattan',
  'wicker', 'cane', 'sheesham', 'linen', 'wool', 'woollen', 'silk', 'satin', 'acrylic', 'borosilicate', 'metal',
  'iron', 'steel', 'resin', 'felt', 'foam', 'leather', 'cotton', 'velvet', 'ceramic', 'porcelain', 'stoneware',
])
/** Colours the pad may not have: they stop the run too ("Linen duvet cover rust"). */
const COLOUR_WORDS = new Set([
  'rust', 'charcoal', 'sage', 'olive', 'taupe', 'ivory', 'natural', 'teal', 'maroon', 'burgundy', 'lilac', 'lavender',
  'coral', 'mint', 'khaki', 'camel', 'ochre', 'mauve', 'plum', 'bronze', 'champagne', 'blush', 'ecru', 'oatmeal',
])
const runStop = (u: string) => {
  const k = u.toLowerCase()
  return MATERIAL_WORDS.has(k) || COLOUR_WORDS.has(k) || SIZE_WORDS.test(k) || BED_SIZE.test(k)
}
/** "Super" (super single, super soft): says as little as a style word. */
const SIZE_WORDS = /^super$/i
/**
 * A bed size is the variant's own spec ("Bedsheet queen", "Comforter set king
 * size"): it outlasts the describing words, the words off the pad and the
 * material.
 */
const BED_SIZE = /^(king|queen|twin|super single)(?: size)?$/i
/** A plural noun: the product in "Kids room curtains star pattern". Not "glass", "canvas", "lotus". */
const PLURAL_NOUN = /^[a-z]{2,}[^aisu]s$/i

/** The tab a unit is on, by its house form; -1 when it is on none. */
function tabAt(config: WordPadConfig, unit: string): number {
  const k = houseForm(unit)
  const direct = tabOf(config, unit)
  if (direct >= 0) return direct
  return config.tabs.findIndex((t) => t.w.some((w) => houseForm(w) === k || houseForm(singularWord(unit)) === houseForm(w)))
}

/** Words that only point or stress: "a", "the", "very". The first to go, never the first word. */
const SLIGHT = /^(a|an|the|very|really|quite|some)$/i
/** Joining words that start a clause of their own: "… & extra long fringe". */
const CLAUSE_JOIN = /^(&|and|\+)$/i

/**
 * The units that say least, as [from, to): an article or intensifier ("a",
 * "very"); then a whole trailing clause with no pad word, number or offer in
 * it ("& more words", "& long fringe on all sides"); then a style word
 * ("handmade", "large"); then a word not on the pad (a modifier before
 * another such word first: "wooden handle" loses "wooden"); then a second
 * colour; then a material. Never a size or number, the item (the first word
 * after a leading size or count, and a word straight after a pad item), an
 * offer, a joining word, or the first word. Null when nothing can go.
 *
 * The item, its material and its colour are the team's name ("Seat cushion
 * velvet blue"), so they outlast every other word.
 */
function leastRange(units: string[], config: WordPadConfig): [number, number] | null {
  const tabName = (u: string) => config.tabs[tabAt(config, u)]?.n.toLowerCase() ?? ''
  let lead = 0
  if (/^(set of|bundle of)$/i.test(units[0] ?? '')) lead = 1
  while (lead < units.length && isNum(units[lead]!)) lead++
  for (let i = units.length - 1; i > lead; i--) {
    if (SLIGHT.test(units[i]!)) return [i, i + 1]
    // "assorted colour": the word "colour" after a colour says nothing more.
    if (/^colou?rs?$/i.test(units[i]!) && /^colou?r$/.test(tabName(units[i - 1]!))) return [i, i + 1]
  }
  for (let i = units.length - 2; i > lead; i--) {
    if (!CLAUSE_JOIN.test(units[i]!)) continue
    const tail = units.slice(i + 1)
    if (tail.every((u) => tabAt(config, u) < 0 && !isNum(u) && !NEVER_DROP.test(u) && !CONNECTOR.test(u))) {
      return [i, units.length]
    }
    break
  }
  // The product noun: the last word of the name's opening run of plain
  // words ("Blackout curtain", "Wall mirror", "Bamboo drawer organiser"),
  // which ends at a number, a describing word, a material or a bed size
  // ("Wooden picture frame walnut", "Linen duvet cover king"), or a pad word
  // that is not an item. Kept like the item, and so is the run's second
  // word (a name is often two words: "Blackout curtain eyelet" keeps
  // "curtain"). A plural noun ends the run too: "Kids room curtains star
  // pattern" keeps "curtains".
  const compound = (u: string) => /^[a-z]+(?: [a-z]+)+$/i.test(u) && tabName(u) === '' && !/^(set of|bundle of)$/i.test(u)
  const word = (u: string) => /^[a-z]{3,}$/i.test(u) || compound(u)
  const plain = (u: string) =>
    word(u) && !NEVER_DROP.test(u) && !CONNECTOR.test(u) && !DESCRIBING.test(u) && !DESCRIBING_WORDS.has(u.toLowerCase())
  let head = lead
  while (
    head + 1 < units.length &&
    plain(units[head + 1]!) &&
    !runStop(units[head + 1]!) &&
    ['', 'items'].includes(tabName(units[head + 1]!))
  ) {
    head++
    if (head > lead && PLURAL_NOUN.test(units[head]!)) break
  }
  let best: { from: number; to: number; rank: number; mod: boolean } | null = null
  const consider = (from: number, to: number, rank: number, mod = false) => {
    const b = best
    // Lower rank first; among words off the pad a modifier first (the
    // first one); otherwise the last of its rank.
    const better =
      !b || rank < b.rank || (rank === b.rank && (rank === 2 && mod !== b.mod ? mod : !(rank === 2 && mod)))
    if (better) best = { from, to, rank, mod }
  }
  let colours = 0
  const forAt = units.findIndex((u, i) => i > lead && /^for$/i.test(u))
  units.forEach((t, i) => {
    if (i === 0 || i === lead || i === head || (i === lead + 1 && head > lead) || isNum(t) || /^(set of|bundle of)$/i.test(t) || CONNECTOR.test(t) || NEVER_DROP.test(t)) return
    const tab = tabName(t)
    let rank = 0
    let mod = false
    if (tab === 'colour' || tab === 'color') {
      colours++
      // The one colour goes last of all, and only when nothing else can.
      rank = colours > 1 ? 3 : 11
    } else if (tab === '' && BED_SIZE.test(t)) rank = 5
    else if (tab === 'style' || (tab === '' && SIZE_WORDS.test(t))) rank = 1
    else if (tab === 'material') rank = 4
    else if (tab === '' && word(t)) {
      if (DESCRIBING.test(t) || DESCRIBING_WORDS.has(t.toLowerCase())) rank = 1.5
      else rank = 2
      const nxt = units[i + 1] ?? ''
      // Not a material or a two-word unit: "oak frame" keeps its order of
      // going with the rest ("… mirror oak frame wall mounted" loses "wall
      // mounted" first).
      mod =
        !compound(t) &&
        !MATERIAL_WORDS.has(t.toLowerCase()) &&
        nxt !== '' &&
        tabName(nxt) === '' &&
        /^[a-z]{3,}$/i.test(nxt) &&
        !NEVER_DROP.test(nxt)
      // What it is for outlasts how it looks: "… metal frame for living room
      // bathroom" loses "frame" and "metal" before "bathroom".
      if (forAt >= 0 && i > forAt) {
        rank = 2.5
        mod = false
      }
    }
    const prev = units[i - 1] ?? ''
    // What a bare number counts stays with it: "6 compartments". Not a
    // style or colour: "set of 3 small" may lose "small".
    // A count after "of" in the middle is the pack's own: "… pack of 6 quick
    // dry" may lose "quick dry".
    const packCount = i - 2 > lead && /^of$/i.test(units[i - 2] ?? '')
    if (i > lead && /^\d+$/.test(prev) && !packCount && rank !== 1 && rank !== 3 && rank !== 11) return
    if (rank !== 1 && rank !== 3 && rank !== 11 && NEVER_DROP.test(prev)) return
    // A word straight after a pad item stays unless nothing else can go.
    if (rank === 2 || rank === 2.5 || rank === 1.5 || rank === 4) {
      if (tabName(prev) === 'items') {
        rank = 10
        mod = false
      }
    }
    if (rank) consider(i, i + 1, rank, mod)
  })
  // Nothing else: a trailing "w/ …" with no number or offer in it ("w/
  // glass front"), before a word kept for its place.
  for (let i = units.length - 2; i > Math.max(lead, head); i--) {
    if (!/^(w\/|with)$/i.test(units[i]!)) continue
    const tail = units.slice(i + 1)
    if (tail.length <= 3 && tail.every((u) => word(u) && !NEVER_DROP.test(u) && tabName(u) !== 'colour')) consider(i, units.length, 9)
    break
  }
  const b = best as { from: number; to: number } | null
  if (!b) return null
  // A joining word is never left pointing at the wrong thing: the last word
  // of what "w/" or "&" joins goes with it and its own modifiers ("… white
  // w/ handle set of 4" loses "w/ handle", "w/ bamboo lids" never becomes
  // "w/ bamboo").
  const joined = (u: string | undefined) =>
      u !== undefined && word(u) && !NEVER_DROP.test(u) && !CONNECTOR.test(u) && !/^(set of|bundle of)$/i.test(u)
    const noun = (u: string | undefined) =>
      joined(u) && !DESCRIBING.test(u!) && !DESCRIBING_WORDS.has(u!.toLowerCase()) && !runStop(u!) && ['', 'items'].includes(tabName(u!))
  if (b.to === b.from + 1 && noun(units[b.from])) {
    let c = b.from - 1
    while (c > lead && joined(units[c])) c--
    if (c > Math.max(lead, head) && /^(w\/|with|&|and|\+)$/i.test(units[c]!) && !noun(units[b.to])) return [c, b.to]
  }
  return [b.from, b.to]
}

/** Words that look like they describe rather than name: "thermal", "insulated", "adjustable", "speckled". */
const DESCRIBING = /^[a-z]{4,}(?:ed|able|ible|al|ive|ous|ful|less|ish)$/i
const DESCRIBING_WORDS = new Set([
  'matte', 'matt', 'glossy', 'shiny', 'modern', 'vintage', 'classic', 'nordic', 'elegant', 'luxury', 'premium',
  'cute', 'simple', 'soft', 'thick', 'thin', 'extra', 'heavy', 'durable', 'portable', 'stylish',
])

/** Joining words left with nothing to join: at the end, or two in a row ("lid &", "w/ & tassels"). */
function tidyJoins(units: string[]): string[] {
  const out: string[] = []
  for (const u of units) {
    if (CONNECTOR.test(u) && out.length > 0 && CONNECTOR.test(out[out.length - 1]!)) continue
    out.push(u)
  }
  while (out.length > 1 && CONNECTOR.test(out[out.length - 1]!)) out.pop()
  return out
}

/** The words that say least (see leastRange), or null when nothing can go. */
export function leastInformative(text: string, config: WordPadConfig): string | null {
  const units = unitsOf(text, config)
  const r = leastRange(units, config)
  return r ? units.slice(r[0], r[1]).join(' ') : null
}

/** Drop the units in [from, to), and any joining word left hanging. */
function dropAt(units: string[], r: [number, number]): string {
  return tidyJoins(units.filter((_, i) => i < r[0] || i >= r[1])).join(' ')
}

/** Drop one word (its first whole-word occurrence after the first word), and a joining word left hanging. */
export function dropWord(text: string, word: string): string {
  const esc = word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  const re = new RegExp(`(\\s)${esc}(?=\\s|$)`, 'i')
  return tidyJoins(text.replace(re, '').split(/\s+/).filter(Boolean)).join(' ')
}

/** Within `max` characters: abbreviations, then the least informative words, then a word-boundary clip. */
export function fitName(text: string, config: WordPadConfig, max: number): string {
  let s = abbreviate(text)
  for (let guard = 0; s.length > max && guard < 12; guard++) {
    const units = unitsOf(s, config)
    const r = leastRange(units, config)
    if (!r) break
    const next = dropAt(units, r)
    if (next === s) break
    s = next
  }
  if (s.length <= max) return s
  const clipped = s.slice(0, max)
  const sp = clipped.lastIndexOf(' ')
  const cut = (sp > max * 0.6 ? clipped.slice(0, sp) : clipped).trim()
  return tidyJoins(cut.split(/\s+/).filter(Boolean)).join(' ')
}

/**
 * The Shorten chip, for a name over the limit: the abbreviations if they
 * change anything, else the least informative word to drop. Null when
 * neither would help.
 */
export function shortenStep(
  text: string,
  config: WordPadConfig,
): { kind: 'abbreviate'; text: string } | { kind: 'drop'; word: string; text: string } | null {
  const a = abbreviate(text)
  if (a !== text.replace(/\s+/g, ' ').trim()) return { kind: 'abbreviate', text: a }
  const units = unitsOf(a, config)
  const r = leastRange(units, config)
  if (!r) return null
  // The words dropped, a leading joining word left out: Drop "more words".
  const word = units.slice(r[0], r[1]).filter((u, k) => !(k === 0 && CONNECTOR.test(u))).join(' ')
  return { kind: 'drop', word, text: dropAt(units, r) }
}

// ---------------------------------------------------------------------------
// The AI name in team style: what goes with the photo, and what comes back
// ---------------------------------------------------------------------------

/** The most names sent as examples, this listing's first. */
export const AI_EXAMPLES_MAX = 15

const cleanLine = (s: unknown, max: number) =>
  String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

/**
 * The style sent with an AI name request: the identifier and its length
 * budget, the shared words (compact, capped), and up to 15 names to copy —
 * this listing's own first, newest first, then the team's recent ones.
 */
export function teamStyle(opts: {
  identifier: string
  earlier: readonly { identifier: string; name: string }[]
  typed?: string
  config: WordPadConfig
  model: { recent?: string[] }
}): VariantStyle {
  const seen = new Set<string>()
  const take = (names: readonly string[], room: number) => {
    const out: string[] = []
    for (const n of names) {
      if (out.length >= room) break
      const v = cleanLine(n, 60)
      const k = v.toLowerCase()
      if (!v || seen.has(k)) continue
      seen.add(k)
      out.push(v)
    }
    return out
  }
  const examples = take(
    opts.earlier
      .slice()
      .reverse()
      .map((e) => e.name),
    AI_EXAMPLES_MAX,
  )
  const team = take(Array.isArray(opts.model.recent) ? opts.model.recent : [], AI_EXAMPLES_MAX - examples.length)
  const identifier = cleanLine(opts.identifier, 12)
  const typed = cleanLine(opts.typed, 60)
  return {
    identifier,
    max_len: Math.max(10, NAME_FIT_BUDGET - (identifier ? identifier.length + 1 : 0)),
    examples,
    team_examples: team,
    vocab: {
      tabs: opts.config.tabs.slice(0, 10).map((t) => ({
        n: cleanLine(t.n, 20),
        w: t.w.slice(0, 60).map((w) => cleanLine(w, 30)).filter(Boolean),
      })),
      sizes: opts.config.sizes.slice(0, 24).map((s) => cleanLine(s, 20)).filter(Boolean),
    },
    ...(typed ? { typed } : {}),
  }
}

/**
 * The AI's answer in team format, with a light hand: sizes and units
 * normalised and bracketed, the list's own words in the team's casing,
 * within the budget. Nothing bent fuzzily, nothing dropped as a filler,
 * hyphens, slashes and number words kept (see snapSpoken's `light`); the
 * size moved first and the item before its material and colour. The answer
 * itself when that leaves nothing, unless it had no letter or digit at all.
 */
export function finishAiName(raw: string, opts: { config: WordPadConfig; identifier: string }): SnapResult {
  const r = snapSpoken(raw, { config: opts.config, identifier: opts.identifier, light: true })
  if (r.name) return r
  // Nothing left: the answer itself, unless it was only emoji and spaces.
  const plain = String(raw ?? '').trim()
  return { name: /[\p{L}\p{N}]/u.test(plain) ? plain : '', snapped: [], unknown: [] }
}
