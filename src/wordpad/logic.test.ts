import { describe, it, expect } from 'vitest'
import {
  applyOps,
  chipInsert,
  cls,
  completions,
  contextTokens,
  defaultConfig,
  diffOps,
  emptyPad,
  isNum,
  learnCandidate,
  padBack,
  padBrackets,
  padDigit,
  padSpace,
  padText,
  padUnit,
  padWord,
  predict,
  pluralWord,
  singularWord,
  pluralOf,
  singularOf,
  wordForms,
  isCounted,
  usageOf,
  sameAs,
  stripIdentifier,
  tabOf,
  tokensOf,
  type PadState,
  type WordPadModel,
} from './logic'

const C = defaultConfig()
const keys = (st: PadState, ...presses: string[]) =>
  presses.reduce(
    (s, k) => (/^[\d.]+$/.test(k) ? padDigit(s, k) : k === '␣' ? padSpace(s) : k === '⌫' ? padBack(s) : padUnit(s, k)),
    st,
  )

describe('building a size on the pad: digits and unit keys glue', () => {
  it('40 x 40 cm, then (…), makes one bracketed size', () => {
    const st = keys(emptyPad(), '4', '0', 'x', '4', '0', 'cm')
    expect(st.toks).toEqual(['40x40cm'])
    expect(padBrackets(st).toks).toEqual(['(40x40cm)'])
    expect(padUnit(st, '( )').toks).toEqual(['(40x40cm)'])
  })

  it('x and * keep the number open for the next digits; a unit closes it', () => {
    expect(keys(emptyPad(), '2', '2', '0', '*', '2', '7', '0').toks).toEqual(['220*270'])
    const pcs = keys(emptyPad(), '3', 'pcs')
    expect([pcs.toks, pcs.building]).toEqual([['3pcs'], false])
    expect(keys(pcs, '5').toks).toEqual(['3pcs', '5'])
  })

  it('a unit after a word is its own token; "-" is always its own', () => {
    const st = padWord(emptyPad(), 'Bundle of')
    expect(keys(st, 'cm').toks).toEqual(['Bundle of', 'cm'])
    expect(keys(emptyPad(), '2', '-').toks).toEqual(['2', '-'])
  })

  it('space ends a number: the next digit starts a new one, and x no longer glues', () => {
    const st = keys(emptyPad(), '6', '␣')
    expect(st.spaced).toBe(true)
    expect(keys(st, '4').toks).toEqual(['6', '4'])
    expect(keys(st, 'x').toks).toEqual(['6', 'x'])
  })

  it('digits never join a bracketed size', () => {
    expect(keys({ ...emptyPad(['(40x40cm)']), building: true }, '5').toks).toEqual(['(40x40cm)', '5'])
  })

  it('(…) wraps the most recent bare number when the last word is not one; with none it changes nothing', () => {
    const st = padWord(keys(emptyPad(), '4', '5', 'x', '4', '5', 'cm'), 'Cushion')
    expect(padBrackets(st).toks).toEqual(['(45x45cm)', 'Cushion'])
    const none = padWord(emptyPad(), 'Rug')
    expect(padBrackets(none)).toBe(none)
    const wrapped = emptyPad(['(40x40cm)'])
    expect(padBrackets(wrapped)).toBe(wrapped)
  })

  it('⌫ removes a digit while typing a number, else the last word, else the selected word', () => {
    expect(keys(emptyPad(), '4', '0', '⌫').toks).toEqual(['4'])
    expect(padBack(padWord(emptyPad(['(40x40cm)']), 'Rug')).toks).toEqual(['(40x40cm)'])
    expect(padBack({ ...emptyPad(['(40x40cm)', 'Rug', 'blue']), sel: 1 }).toks).toEqual(['(40x40cm)', 'blue'])
    expect(padBack(emptyPad())).toEqual(emptyPad())
  })
})

describe('casing and swapping words', () => {
  it('the first word after a size takes a capital; later words keep their own casing', () => {
    let st = padWord(emptyPad(['(40x40cm)']), 'velvet')
    expect(st.toks).toEqual(['(40x40cm)', 'Velvet'])
    st = padWord(st, 'blue')
    expect(padText(st)).toBe('(40x40cm) Velvet blue')
    expect(padWord(emptyPad(), 'cushion').toks).toEqual(['Cushion'])
  })

  it('a word tapped while another is selected replaces it', () => {
    const st = padWord({ ...emptyPad(['(40x40cm)', 'Seat cushion', 'velvet', 'blue']), sel: 2 }, 'cotton')
    expect(st.toks).toEqual(['(40x40cm)', 'Seat cushion', 'cotton', 'blue'])
    expect(st.sel).toBe(-1)
  })
})

describe('tokens and classes', () => {
  it("splits a typed name back into the pad's words, phrases kept whole", () => {
    expect(tokensOf('(40x40cm) seat cushion velvet  blue', C)).toEqual(['(40x40cm)', 'seat cushion', 'velvet', 'blue'])
    expect(tokensOf('Bundle of 2 w/ free gift', C)).toEqual(['Bundle of', '2', 'w/ free gift'])
  })

  it('classes match the backend model: <DIM>, <NUM_UNIT>, <NUM>, or the word', () => {
    expect([cls('(40x40cm)'), cls('35L'), cls('6'), cls('Seat cushion')]).toEqual([
      '<DIM>',
      '<NUM_UNIT>',
      '<NUM>',
      'seat cushion',
    ])
    expect([isNum('(40x40cm)'), isNum('3pcs'), isNum('Rug')]).toEqual([true, true, false])
  })

  it('strips the identifier off a listed name', () => {
    expect(stripIdentifier('A12 Blue bowl', 'A12')).toBe('Blue bowl')
    expect(stripIdentifier('BRI7: Jute rug', 'BRI7')).toBe('Jute rug')
    expect(stripIdentifier('L11 Chrome Trolley')).toBe('Chrome Trolley')
    expect(stripIdentifier('Diatomite Absorbent Mat')).toBe('Diatomite Absorbent Mat')
    expect(stripIdentifier('A1', 'A1')).toBe('')
  })
})

describe('predictions', () => {
  const model: WordPadModel = {
    start: [
      ['Set of', 178],
      ['Crofton', 42],
      ['Kantha quilt', 1],
    ],
    next: {
      '<DIM>': [
        ['Seat cushion', 12],
        ['Kantha quilt', 3],
        ['Crofton', 9],
        ['Rug', 1],
      ],
      'seat cushion': [
        ['velvet', 9],
        ['cotton', 4],
        ['jute', 1],
      ],
      'set of': [
        ['6', 20],
        ['4', 12],
        ['Snapchef', 8],
      ],
      velvet: [
        ['(45x45cm)', 4],
        ['blue', 3],
      ],
      '<NUM>': [
        ['3', 5],
        ['kori', 3],
      ],
    },
    next2: {
      '<DIM> seat cushion': [
        ['jute', 12],
        ['velvet', 5],
      ],
    },
  }
  const earlier = [
    '(40x40cm) Seat cushion velvet blue',
    '(40x40cm) Seat cushion velvet green',
    '(40x40cm) Seat cushion cotton floral',
  ]
  const p = (name: string, n = 5, e: string[] = earlier) =>
    predict(tokensOf(name, C), { config: C, model, earlier: e, n })

  it("this listing's own earlier names come first", () => {
    expect(p('')[0]).toBe('(40x40cm)')
    expect(p('(40x40cm) Seat cushion').slice(0, 2)).toEqual(['velvet', 'cotton'])
  })

  it('history needs two sightings, and a history word must be on the pad (no stray brands)', () => {
    const names = p('(40x40cm)', 8, [])
    expect(names).toContain('Seat cushion')
    expect(names).toContain('Kantha quilt')
    expect(names).not.toContain('Crofton')
    expect(names).not.toContain('Rug')
    expect(p('', 8, [])).toEqual(['Set of'])
  })

  it('numbers and the linking words are allowed from history', () => {
    expect(p('Set of', 5, [])).toEqual(['6', '4'])
  })

  it('never a size once the name has one, and never a number straight after a number', () => {
    expect(p('(40x40cm) Seat cushion velvet', 5, [])).toEqual(['blue'])
    expect(p('Set of 6', 5, [])).not.toContain('3')
  })

  it('never a word the name already has', () => {
    expect(p('(40x40cm) Seat cushion velvet blue Seat cushion', 8)).not.toContain('velvet')
  })

  it('the two-word context counts more than the one-word one', () => {
    expect(p('(40x40cm) Seat cushion', 2, [])).toEqual(['jute', 'velvet'])
  })

  it('a word half typed is not context yet', () => {
    expect(contextTokens('(40x40cm) Seat cushion vel', C)).toEqual(['(40x40cm)', 'Seat cushion'])
    expect(contextTokens('(40x40cm) Seat cushion ', C)).toEqual(['(40x40cm)', 'Seat cushion'])
    expect(contextTokens('(40x40cm)', C)).toEqual(['(40x40cm)'])
  })

  it('completes a half-typed word from the pad and recent words, from two letters', () => {
    expect(completions('(40x40cm) ka', { config: C, recent: [], n: 3 })).toEqual(['Kantha quilt'])
    expect(completions('ko', { config: C, recent: ['kori'], n: 3 })).toEqual(['kori'])
    expect(completions('k', { config: C, recent: [], n: 3 })).toBeNull()
    expect(completions('velvet ', { config: C, recent: [], n: 3 })).toBeNull()
    expect(completions('(40x40cm)', { config: C, recent: [], n: 3 })).toBeNull()
  })
})

describe('predictions never trip on built-in object names', () => {
  it('"constructor", "__proto__" and "toString" as the last word give no history words and do not throw', () => {
    for (const w of ['Constructor ', '__proto__ ', 'toString ', 'hasOwnProperty ']) {
      expect(() =>
        predict(contextTokens(w, C), { config: C, model: { start: [], next: {}, next2: {} }, earlier: [], n: 3 }),
      ).not.toThrow()
    }
    expect(() =>
      predict(['Rug', 'constructor'], { config: C, model: { start: [], next: {}, next2: {} }, earlier: [], n: 3 }),
    ).not.toThrow()
  })

  it('a malformed model entry is skipped, not thrown on', () => {
    const bad = { start: [['Rug', 5], 'junk'], next: { rug: 'nope', jute: [['rug', 4], null] }, next2: {} } as never
    expect(predict([], { config: C, model: bad, earlier: [], n: 3 })).toEqual(['Rug'])
    expect(predict(['Rug'], { config: C, model: bad, earlier: [], n: 3 })).toEqual([])
    expect(predict(['Jute'], { config: C, model: bad, earlier: [], n: 3 })).toEqual(['Rug'])
  })
})

describe('a chip into a typed name', () => {
  it('adds a space before and after, and capitalises the first word after a size', () => {
    expect(chipInsert('(40x40cm)', 9, 9, 'seat cushion', false)).toEqual({
      text: ' Seat cushion ',
      start: 9,
      end: 9,
    })
    expect(chipInsert('(40x40cm) Seat cushion ', 23, 23, 'velvet', false)).toEqual({
      text: 'velvet ',
      start: 23,
      end: 23,
    })
  })

  it('a completion replaces the half-typed word', () => {
    const v = '(40x40cm) ka'
    const ins = chipInsert(v, v.length, v.length, 'Kantha quilt', true)
    expect(v.slice(0, ins.start) + ins.text).toBe('(40x40cm) Kantha quilt ')
  })
})

describe('Same as the last variation', () => {
  it('copies the newest name and selects the word that changed between the last two', () => {
    const s = sameAs(
      [
        { identifier: 'A11', name: '(40x40cm) Seat cushion velvet green' },
        { identifier: 'A12', name: '(40x40cm) Seat cushion cotton floral' },
      ],
      C,
    )!
    expect(s.identifier).toBe('A12')
    expect(s.words).toEqual(['(40x40cm)', 'Seat cushion', 'cotton', 'floral'])
    expect(s.diff).toBe(2)
    expect(s.name.slice(s.start, s.end)).toBe('cotton')
  })

  it('with one earlier variation, the last word is selected; with none, nothing is offered', () => {
    const s = sameAs([{ identifier: 'A1', name: 'Jute rug   blue' }], C)!
    expect([s.name, s.name.slice(s.start, s.end)]).toEqual(['Jute rug blue', 'blue'])
    expect(sameAs([], C)).toBeNull()
  })
})

describe('learning a typed word', () => {
  it('offers a word the pad does not know, once', () => {
    expect(learnCandidate('Set of 6 kori plates', C, new Set())).toBe('kori')
    expect(learnCandidate('Set of 6 kori plates', C, new Set(['kori']))).toBe('plates')
    expect(learnCandidate('Seat cushion velvet', C, new Set())).toBeNull()
    expect(learnCandidate('w/ 2x', C, new Set())).toBeNull()
  })
})

describe('edit ops (the client mirror of WordPad.gs)', () => {
  it("two phones' ops from the same version both apply, merged by intent", () => {
    const a = applyOps(C, [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }]).config
    const b = applyOps(a, [
      { op: 'addWord', tab: 'Colour', word: 'peach' },
      { op: 'removeWord', tab: 'Items', word: 'Rug' },
    ]).config
    expect(b.tabs[0]!.w).toContain('Kori plate')
    expect(b.tabs[0]!.w).not.toContain('Rug')
    expect(b.tabs[2]!.w).toContain('peach')
    expect(b.version).toBe(2)
  })

  it('an op that no longer applies is ignored and the version does not move', () => {
    const r = applyOps(C, [
      { op: 'removeWord', tab: 'Items', word: 'not there' },
      { op: 'addWord', tab: 'Style', word: 'VELVET' },
      { op: 'addWord', tab: 'Gone', word: 'x' },
      { op: 'renameTab', from: 'Style', to: 'items' },
    ])
    expect([r.applied, r.config.version]).toEqual([0, 0])
  })

  it('moves, renames, adds and removes tabs; the last tab stays', () => {
    let c = applyOps(C, [
      { op: 'addTab', name: 'Glassware', to: 0 },
      { op: 'renameTab', from: 'Colour', to: 'Colours' },
      { op: 'moveWord', tab: 'Items', word: 'rug', to: 0 },
      { op: 'moveTab', name: 'Offer', to: 1 },
    ]).config
    expect(c.tabs.map((t) => t.n)).toEqual(['Glassware', 'Offer', 'Items', 'Material', 'Colours', 'Style'])
    expect(c.tabs[2]!.w[0]).toBe('Rug')
    c = applyOps(
      c,
      c.tabs.map((t) => ({ op: 'removeTab' as const, name: t.n })),
    ).config
    expect(c.tabs).toHaveLength(1)
  })

  it('refuses what the backend would: an overlong word, a bad list', () => {
    const r = applyOps(C, [
      { op: 'addWord', tab: 'Items', word: 'x'.repeat(31) },
      { op: 'setList', list: 'units', values: ['ok', 'far too long a key'] },
    ])
    expect(r.applied).toBe(0)
  })

  it('reset puts the suggested set back, and diffOps undoes it exactly', () => {
    const mine = applyOps(C, [
      { op: 'addWord', tab: 'Items', word: 'Kori plate' },
      { op: 'removeTab', name: 'Style' },
      { op: 'addTab', name: 'Glass' },
      { op: 'addWord', tab: 'Glass', word: 'tumbler' },
      { op: 'setJump', value: false },
      { op: 'setList', list: 'units', values: ['x', 'cm'] },
      { op: 'moveWord', tab: 'Colour', word: 'clear', to: 0 },
    ]).config
    const after = applyOps(mine, [{ op: 'reset' }]).config
    expect(after.tabs.map((t) => t.n)).toEqual(C.tabs.map((t) => t.n))
    const back = applyOps(after, diffOps(after, mine)).config
    expect({ ...back, version: 0 }).toEqual({ ...mine, version: 0 })
  })

  it('Undo after Reset keeps a word the team had moved to an earlier tab', () => {
    const mine = applyOps(C, [
      { op: 'removeWord', tab: 'Material', word: 'velvet' },
      { op: 'addWord', tab: 'Items', word: 'velvet' },
    ]).config
    const after = applyOps(mine, [{ op: 'reset' }]).config
    const back = applyOps(after, diffOps(after, mine)).config
    expect(back.tabs[0]!.w).toContain('velvet')
    expect({ ...back, version: 0 }).toEqual({ ...mine, version: 0 })
  })

  it('tabOf finds a word on any tab, case-insensitively', () => {
    expect(tabOf(C, 'VELVET')).toBe(1)
    expect(tabOf(C, 'kori')).toBe(-1)
  })
})

describe('word forms (the long-press menu)', () => {
  it('plural: +s, +es after s/x/ch/sh, consonant+y -> ies, and the irregular ones', () => {
    expect(['Plate', 'bowl', 'glass', 'box', 'dish', 'bench', 'tray', 'story', 'knife', 'shelf', 'leaf'].map(pluralWord)).toEqual([
      'Plates', 'bowls', 'glasses', 'boxes', 'dishes', 'benches', 'trays', 'stories', 'knives', 'shelves', 'leaves',
    ])
  })
  it('singular undoes it, and leaves a word that is not plural alone', () => {
    expect(['Plates', 'glasses', 'boxes', 'dishes', 'benches', 'trays', 'stories', 'knives', 'shelves', 'glass', 'canvas', 'brass'].map(singularWord)).toEqual([
      'Plate', 'glass', 'box', 'dish', 'bench', 'tray', 'story', 'knife', 'shelf', 'glass', 'canvas', 'brass',
    ])
  })
  it('a phrase changes its head word', () => {
    expect(pluralOf('Seat cushion')).toBe('Seat cushions')
    expect(pluralOf('Cushion with insert')).toBe('Cushions with insert')
    expect(pluralOf('w/ free gift')).toBe('w/ free gifts')
    expect(singularOf('Seat cushions')).toBe('Seat cushion')
    expect(pluralOf('Set of')).toBe('Set of')
  })
  it('wordForms: the other number and the other case; nothing for a size, a number or an acronym', () => {
    expect(wordForms('Plate')).toEqual([
      { label: 'Plural', value: 'Plates' },
      { label: 'Lower case', value: 'plate' },
    ])
    expect(wordForms('glasses')).toEqual([
      { label: 'Singular', value: 'glass' },
      { label: 'Capitalise', value: 'Glasses' },
    ])
    expect(wordForms('(40x40cm)')).toEqual([])
    expect(wordForms('35L')).toEqual([])
    expect(wordForms('HDPE')).toEqual([])
  })
  it('wordForms: no plural for colours, materials, styles or offers; no case for w/; no false singulars', () => {
    const c = defaultConfig()
    const forms = (w: string) => wordForms(w, { number: isCounted(c, w) }).map((f) => f.value)
    for (const w of ['navy', 'large', 'handmade', 'assorted', 'brand new', 'each', 'w/ free gift', 'velvet']) {
      expect(forms(w).some((v) => v.toLowerCase() !== w.toLowerCase()), w).toBe(false)
    }
    expect(forms('Plate')).toContain('Plates')
    expect(forms('knife')).toContain('knives')
    expect(forms('peacock')).toContain('peacocks')
    expect(wordForms('w/')).toEqual([])
    expect(wordForms('&')).toEqual([])
    for (const [w, want] of [
      ['Christmas', 'Christmas'],
      ['Lens', 'Lens'],
      ['Pants', 'Pants'],
      ['Atlas', 'Atlas'],
      ['Cookies', 'Cookie'],
      ['Pies', 'Pie'],
      ['Hoodies', 'Hoodie'],
      ['Berries', 'Berry'],
      ['Plates', 'Plate'],
    ] as const) {
      expect(singularWord(w), w).toBe(want)
    }
  })
  it('usageOf reads [7 days, 30 days] by the word in lower case, and null when not counted', () => {
    const m = { start: [], next: {}, next2: {}, usage: { 'seat cushion': [12, 40] as [number, number], rug: [0, 0] as [number, number] } }
    expect(usageOf(m, 'Seat cushion')).toEqual({ week: 12, month: 40 })
    expect(usageOf(m, 'Rug')).toEqual({ week: 0, month: 0 })
    expect(usageOf(m, 'kori')).toBe(null)
    expect(usageOf({ start: [], next: {}, next2: {} }, 'Rug')).toBe(null)
    expect(usageOf({ ...m, usage: { constructor: 'x' } as never }, 'constructor')).toBe(null)
  })
})
