/**
 * The snapper, on what people actually say into the phone and what the
 * speech model hands back: Indian, Filipino and Singaporean English, with
 * the mishearings that come with them. Each expected name is the one the
 * team writes (skus.json conventions: size first in brackets, sentence case).
 */
import { describe, it, expect } from 'vitest'
import { defaultConfig, isNum, cls, type WordPadConfig } from './logic'
import {
  snapSpoken,
  abbreviate,
  leastInformative,
  fitName,
  shortenStep,
  teamStyle,
  finishAiName,
  AI_EXAMPLES_MAX,
} from './snap'

const config = defaultConfig()
const snap = (s: string, identifier?: string, c: WordPadConfig = config) => snapSpoken(s, { config: c, identifier }).name

describe('snapSpoken: realistic transcripts', () => {
  const cases: [string, string][] = [
    // Sizes, spoken every way
    ['forty by forty seat cushion velvet blue', '(40x40cm) Seat cushion velvet blue'],
    ['Forty by forty sit cushion, velvet, blue', '(40x40cm) Seat cushion velvet blue'],
    ['40 x 40 seat kushan velvet blue', '(40x40cm) Seat cushion velvet blue'],
    ['40x40 seat cushion velvet blue', '(40x40cm) Seat cushion velvet blue'],
    ['40×40cm Seat Cushion Velvet Blue', '(40x40cm) Seat cushion velvet blue'],
    ['forty into forty seat cushion velwet blue', '(40x40cm) Seat cushion velvet blue'],
    ['forty cross forty cushion cotton white', '(40x40cm) Cushion cotton white'],
    ['forty multiply forty seat cushion green', '(40x40cm) Seat cushion green'],
    ['forty buy forty seat cushion pink', '(40x40cm) Seat cushion pink'],
    ['forty five by forty five cushion with insert mustard', '(45x45cm) Cushion with insert mustard'],
    ['fourty five by fourty five cushion with insert mustered', '(45x45cm) Cushion with insert mustard'],
    ['um next one is 45 by 45 cm cushion with insert mustard', '(45x45cm) Cushion with insert mustard'],
    ['next one twenty by twenty plate', '(20x20cm) Plate'],
    ['sea grass basket', 'Sea grass basket'],
    ['forty centimetre by forty centimetre cushion', '(40x40cm) Cushion'],
    ['fifty by fifty cms cushion indigo', '(50x50cm) Cushion indigo'],
    ['sixty by ninety sentimeter jute rug', '(60x90cm) Jute rug'],
    ['sixty by ninety centimeter jute rug', '(60x90cm) Jute rug'],
    ['220 into 270 centimetre Kantha kilt', '(220x270cm) Kantha quilt'],
    ['two twenty by two seventy kantha quilt', '(220x270cm) Kantha quilt'],
    ['two seventy by two twenty quilt cover turquoise', '(270x220cm) Quilt cover turquoise'],
    ['two seventy by two twenty quilt cover turkois', '(270x220cm) Quilt cover turquoise'],
    ['two hundred and twenty by two hundred and seventy kantha quilt', '(220x270cm) Kantha quilt'],
    ['two hundred twenty by two seventy kantha quilt', '(220x270cm) Kantha quilt'],
    ['one fifty by two twenty bedsheet cotton floral', '(150x220cm) Bedsheet cotton floral'],
    ['one twenty by one eighty rug jute', '(120x180cm) Rug jute'],
    ['forty by forty by ten pouf leather brown', '(40x40x10cm) Pouf leather brown'],
    ['twelve by twelve inch tray mango wood', '(12x12inch) Tray mango wood'],
    ['seventeen point five centimetre bowl ceramic', '17.5cm Bowl ceramic'],
    // Counts and volumes, glued to the number
    ['thirty five litre storage box', '35L Storage box'],
    ['thirty five liter storage box grey', '35L Storage box grey'],
    ['ten ltr storage box', '10L Storage box'],
    ['six pieces marble coaster', '6pcs Marble coaster'],
    ['six piece marble coasters', '6pcs Marble coasters'],
    ['two metre table cloth', '2mtr Table cloth'],
    ['two meter table cloth white', '2mtr Table cloth white'],
    // Set of / Bundle of kept, sentence case after them
    ['set of six kori plates', 'Set of 6 kori plates'],
    ['Set Of Six Kori Plates', 'Set of 6 kori plates'],
    ['bundle of two bowls ceramic white', 'Bundle of 2 bowls ceramic white'],
    ['set of four glasses clear', 'Set of 4 glasses clear'],
    ['set of twelve coasters marble', 'Set of 12 coasters marble'],
    // Mishearings: Indian / Filipino / Singlish
    ['forty by forty seat cushion welwet blue', '(40x40cm) Seat cushion velvet blue'],
    ['sheesham wood side table', 'Sheesham wood side table'],
    ['shisham side table', 'Sheesham side table'],
    ['mango wud chopping board', 'Mango wood chopping board'],
    ['ratan basket large', 'Rattan basket large'],
    ['brass lamp lah', 'Brass lamp'],
    ['okay this one is copper tray po', 'Copper tray'],
    ['emrald cushion velvet', 'Emerald cushion velvet'],
    ['the stool rattan', 'Stool rattan'],
    ['stainless steel rack', 'Stainless steel rack'],
    ['mother of pearl tray', 'Mother of pearl tray'],
    ['forty by forty seat cushion with pompoms velvet', '(40x40cm) Seat cushion with pompoms velvet'],
    // Things that must NOT snap
    ['slate grey tray', 'Slate grey tray'],
    ['blue glue jar', 'Blue glue jar'],
    ['steel bowl', 'Steel bowl'],
    ['ball vase gold', 'Ball vase gold'],
    ['mug blue', 'Mug blue'],
    ['peacock cushion kori', 'Peacock cushion kori'],
    // Identifier said at the start
    ['A seven forty by forty cushion', '(40x40cm) Cushion'],
    // An AI name in Title Case comes back in the team's case
    ['Blue Reactive Glaze Mug', 'Blue reactive glaze mug'],
    ['(40x40cm) Seat Cushion Velvet Blue', '(40x40cm) Seat cushion velvet blue'],
    ['HDPE storage box', 'HDPE storage box'],
    // A translated (Mandarin) transcript snaps the same way
    ['Forty by forty centimetres seat cushion, velvet, blue.', '(40x40cm) Seat cushion velvet blue'],
  ]
  it(`has at least 40 transcripts (${cases.length})`, () => {
    expect(cases.length).toBeGreaterThanOrEqual(40)
  })
  for (const [heard, want] of cases) {
    it(`"${heard}"`, () => {
      expect(snap(heard, heard.startsWith('A seven') ? 'A7' : undefined)).toBe(want)
    })
  }
})

describe('snapSpoken: rules', () => {
  it('reports what it bent onto the word list, and what it did not know', () => {
    const r = snapSpoken('forty by forty seat kushan velvet blue peacock', { config })
    expect(r.snapped).toEqual([{ from: 'seat kushan', to: 'seat cushion' }])
    expect(r.unknown).toEqual(['peacock'])
  })

  it('every size it writes is one the pad and the model read as a size', () => {
    for (const s of ['forty by forty cushion', 'thirty five litre box', 'six pieces coaster', 'twelve by twelve inch tray']) {
      const first = snap(s).split(' ')[0]!
      expect(isNum(first)).toBe(true)
      expect(['<DIM>', '<NUM_UNIT>']).toContain(cls(first))
    }
  })

  it('uses the list size exactly as written, orientation kept', () => {
    const c = { ...config, sizes: ['(270x220cm)', '(220x270cm)'] }
    expect(snap('two seventy by two twenty quilt', undefined, c)).toBe('(270x220cm) Quilt')
    expect(snap('two twenty by two seventy quilt', undefined, c)).toBe('(220x270cm) Quilt')
  })

  it('a size later in the name is not bracketed, and nothing is reordered', () => {
    expect(snap('seat cushion forty by forty velvet')).toBe('Seat cushion 40x40cm velvet')
  })

  it('"two seventy" on its own, with no size word, stays two numbers (a bare count is not a size: no capital)', () => {
    expect(snap('two seventy cushions')).toBe('2 70 cushions')
  })

  it('never longer than 50 with the identifier: abbreviations, then the least informative word', () => {
    const long = 'forty five by forty five cushion with insert velvet mustard embroidered handmade'
    const r = snapSpoken(long, { config, identifier: 'BRI17' })
    expect(`BRI17 ${r.name}`.length).toBeLessThanOrEqual(50)
    expect(r.name.startsWith('(45x45cm) Cushion w/ insert')).toBe(true)
    expect(r.name).not.toContain('handmade')
  })

  it('an empty or filler-only transcript gives an empty name', () => {
    expect(snap('')).toBe('')
    expect(snap('um uh okay')).toBe('')
  })

  it('the identifier is only removed when it is the one being named', () => {
    expect(snap('a seat cushion', 'A7')).toBe('Seat cushion')
    expect(snap('A7 velvet cushion', 'A7')).toBe('Velvet cushion')
  })
})

describe('shorten', () => {
  it('abbreviates: with -> w/, and -> &, centimetre -> cm, pieces -> pcs, single spaces', () => {
    expect(abbreviate('Cushion with insert  black and white 6 pieces 40 centimetre')).toBe(
      'Cushion w/ insert black & white 6pcs 40cm',
    )
  })

  it('the least informative word: style, then a second colour, then material; never size, item or offer', () => {
    expect(leastInformative('(40x40cm) Seat cushion velvet blue handmade', config)).toBe('handmade')
    expect(leastInformative('(40x40cm) Seat cushion velvet blue green', config)).toBe('green')
    expect(leastInformative('(40x40cm) Seat cushion velvet blue', config)).toBe('velvet')
    expect(leastInformative('(40x40cm) Seat cushion w/ free gift', config)).toBe(null)
  })

  it('fitName applies them in turn until it fits', () => {
    const s = fitName('(45x45cm) Cushion with insert velvet mustard embroidered handmade', config, 40)
    expect(s.length).toBeLessThanOrEqual(40)
    expect(s.startsWith('(45x45cm) Cushion w/ insert')).toBe(true)
  })

  it('shortenStep offers the abbreviations first, then one word to drop', () => {
    expect(shortenStep('(45x45cm) Cushion with insert blue', config)).toEqual({
      kind: 'abbreviate',
      text: '(45x45cm) Cushion w/ insert blue',
    })
    expect(shortenStep('(45x45cm) Cushion w/ insert blue large', config)).toEqual({
      kind: 'drop',
      word: 'large',
      text: '(45x45cm) Cushion w/ insert blue',
    })
    expect(shortenStep('(45x45cm) Seat cushion', config)).toBe(null)
  })
})

describe('the AI name in team style', () => {
  const earlier = [
    { identifier: 'A1', name: '(40x40cm) Seat cushion velvet green' },
    { identifier: 'A2', name: '(40x40cm) Seat cushion velvet blue' },
    { identifier: 'A3', name: '(40x40cm) seat cushion velvet BLUE' },
  ]

  it("sends this listing's names first, newest first and once each, then the team's, at most 15", () => {
    const recent = Array.from({ length: 30 }, (_, i) => `Team name ${i}`)
    const st = teamStyle({ identifier: 'A4', earlier, typed: '(40x40cm)', config, model: { recent } })
    expect(st.examples).toEqual(['(40x40cm) seat cushion velvet BLUE', '(40x40cm) Seat cushion velvet green'])
    expect(st.team_examples![0]).toBe('Team name 0')
    expect(st.examples!.length + st.team_examples!.length).toBe(AI_EXAMPLES_MAX)
    expect(st.identifier).toBe('A4')
    expect(st.max_len).toBe(47)
    expect(st.typed).toBe('(40x40cm)')
    expect(st.vocab!.tabs.map((t) => t.n)).toEqual(config.tabs.map((t) => t.n))
    expect(st.vocab!.sizes).toEqual(config.sizes)
  })

  it('caps and cleans what it sends: control characters out, long names cut', () => {
    const st = teamStyle({
      identifier: 'A4',
      earlier: [{ identifier: 'A1', name: 'Bad\u0007name ' + 'x'.repeat(100) }],
      config,
      model: {},
    })
    expect(st.examples![0]).not.toMatch(/[\u0000-\u001f]/)
    expect(st.examples![0]!.length).toBeLessThanOrEqual(60)
    expect(st.team_examples).toEqual([])
  })

  it('the answer is snapped to team format within the budget', () => {
    // Team order (fix pass, 5 Dec): size first, then item, material, colour.
    expect(finishAiName('Blue Velvet Seat Cushion 40x40cm', { config, identifier: 'A4' }).name).toBe(
      '(40x40cm) Seat cushion velvet blue',
    )
    expect(finishAiName('40 x 40 cm Seat Cushion, Velvet, Blue', { config, identifier: 'A4' }).name).toBe(
      '(40x40cm) Seat cushion velvet blue',
    )
    const long = finishAiName('Large Handmade Embroidered Cushion With Insert Velvet Mustard Yellow', {
      config,
      identifier: 'BRI100',
    }).name
    expect(`BRI100 ${long}`.length).toBeLessThanOrEqual(50)
  })

  it('an answer that snaps to nothing is kept as the model wrote it', () => {
    expect(finishAiName('The', { config, identifier: 'A4' }).name).toBe('The')
  })
})

describe('review fixes (5 Dec): what the snapper must not do', () => {
  it('everyday words a consonant skeleton away from a pad word are kept as said', () => {
    const cases: [string, string][] = [
      ['chrome towel rack', 'Chrome towel rack'],
      ['Stainless steel rack, chrome', 'Stainless steel rack chrome'],
      ['Scandinavian style lamp', 'Scandinavian style lamp'],
      ['IKEA style stool', 'IKEA style stool'],
      ['cooler bag blue', 'Cooler bag blue'],
      ['letter board wood', 'Letter board wood'],
      ['animal print cushion', 'Animal print cushion'],
      ['caster wheels storage box', 'Caster wheels storage box'],
      ['rounded tray', 'Rounded tray'],
      ['limp', 'Limp'],
      ['lump', 'Lump'],
      ['Multi colour cushion', 'Multi colour cushion'],
    ]
    for (const [heard, want] of cases) expect(snap(heard), heard).toBe(want)
  })

  it('still snaps the accent mishearings it is for', () => {
    expect(snap('kantha kilt')).toBe('Kantha quilt')
    expect(snap('seat kushan blue')).toBe('Seat cushion blue')
    expect(snap('quilt cover turkois')).toBe('Quilt cover turquoise')
    expect(snap('velwet cushion')).toBe('Velvet cushion')
  })

  it('a count before a size or a unit number is never merged into it', () => {
    expect(snap('set of four twelve inch plates')).toBe('Set of 4 12inch plates')
    expect(snap('four twelve inch plates')).toBe('4 12inch Plates')
    expect(snap('set of two forty by forty cushions')).toBe('Set of 2 (40x40cm) Cushions')
    expect(snap('pack of three fifty by fifty cushion covers')).toBe('Pack of 3 50x50cm cushion covers')
    // …while both sides of a big size still read as hundreds.
    expect(snap('two seventy by two twenty quilt')).toBe('(270x220cm) Quilt')
    expect(snap('two hundred twenty by two seventy quilt')).toBe('(220x270cm) Quilt')
  })

  it('meaningful words are not dropped as fillers', () => {
    expect(snap('Queen size bedsheet cotton white')).toBe('Queen size bedsheet cotton white')
    expect(snap('King size quilt')).toBe('King size quilt')
    expect(snap('Grade A teak')).toBe('Grade A teak')
    expect(snap('All in one storage rack')).toBe('All in one storage rack')
    // Kept, as a count: written as the team writes "3 seater sofa" (fix pass, 5 Dec).
    expect(snap('one seater sofa')).toBe('1 seater sofa')
    expect(snap('Size M tee')).toBe('Size M tee')
    // The framing and the hesitations still go.
    expect(snap('cushion colour blue')).toBe('Cushion blue')
    expect(snap('cushion size forty by forty')).toBe('Cushion 40x40cm')
    expect(snap('so the next one is forty by forty cushion lah')).toBe('(40x40cm) Cushion')
  })

  it('casing: a capital after a bracketed size or a unit count, not after a bare count', () => {
    expect(snap('Bundle of 2 (40x40cm) Cushion cover')).toBe('Bundle of 2 (40x40cm) Cushion cover')
    expect(snap('three seater sofa')).toBe('3 seater sofa')
    expect(snap('six pieces marble coaster')).toBe('6pcs Marble coaster')
  })

  it('the identifier: removed at the end too; a count after the article is kept', () => {
    expect(snap('velvet cushion blue A7', 'A7')).toBe('Velvet cushion blue')
    expect(snap('velvet cushion blue a seven', 'A7')).toBe('Velvet cushion blue')
    expect(snap('a seven piece knife set', 'A7')).toBe('7pcs Knife set')
  })

  it('over the budget: a pad phrase stays whole when abbreviated, and nothing ends on a joining word', () => {
    const r = snapSpoken('forty by forty cushion with insert mustard and free gift and tassels handmade embroidered', {
      config,
      identifier: 'A7',
    }).name
    expect(`A7 ${r}`.length).toBeLessThanOrEqual(50)
    expect(r).toContain('Cushion w/ insert')
    expect(r).not.toMatch(/(&|w\/|with|and|of|-)$/)
  })
})

describe('review fixes (5 Dec): the AI answer gets a light pass', () => {
  const ai = (s: string) => finishAiName(s, { config, identifier: 'A4' }).name
  it('no fuzzy bending, no filler dropping, hyphens, slashes and number words kept', () => {
    expect(ai('Scandinavian style lamp')).toBe('Scandinavian style lamp')
    expect(ai('Anti-slip bath mat')).toBe('Anti-slip bath mat')
    expect(ai('Non-stick frying pan')).toBe('Non-stick frying pan')
    expect(ai('Black/White stripe rug')).toBe('Black/White stripe rug')
    expect(ai('2 peace lily artificial plant')).toBe('2 peace lily artificial plant')
    expect(ai('Two tone vase')).toBe('Two tone vase')
    expect(ai("Men's tote bag")).toBe("Men's tote bag")
  })
  it("the model's own capitals on words off the list are kept, unless the whole answer is Title Case", () => {
    expect(ai('Le Creuset cast iron pot')).toBe('Le Creuset cast iron pot')
    expect(ai('Blue Velvet Seat Cushion 40x40cm')).toBe('(40x40cm) Seat cushion velvet blue')
  })
})

describe('review fixes (5 Dec): Shorten', () => {
  it('drops the word and the joining word it would leave hanging', () => {
    expect(shortenStep('Kantha quilt cover Navy Red Cotton w/ lid & embroidered', config)).toEqual({
      kind: 'drop',
      word: 'embroidered',
      text: 'Kantha quilt cover Navy Red Cotton w/ lid',
    })
    const r = shortenStep('Ceramic Plate Navy Blue w/ gold rim & handmade large', config)
    expect(r && r.text).not.toMatch(/(&|w\/)$/)
  })
  it('never an offer word, never the item after a count', () => {
    const r = shortenStep('Set of 6 Glass tumbler w/ gift box & free coaster', config)
    expect(r === null || (r.kind === 'drop' && !/^(free|gift|box|tumbler|glass)$/i.test(r.word))).toBe(true)
    const k = shortenStep('Set of 6pcs knives w/ wooden handle & gift box', config)
    expect(k).toEqual({ kind: 'drop', word: 'wooden', text: 'Set of 6pcs knives w/ handle & gift box' })
  })
  it('drops the word it names, not an earlier one with the same spelling', () => {
    const r = shortenStep('(40x40cm) Cushion blue green red blue', config)
    expect(r).toEqual({ kind: 'drop', word: 'blue', text: '(40x40cm) Cushion blue green red' })
  })
})

describe('fix pass (5 Dec, blind test and Singapore suite)', () => {
  it('drops emoji from a spoken or written name', () => {
    expect(snap('seat cushion 🔥 velvet blue')).toBe('Seat cushion velvet blue')
    expect(finishAiName('Seat cushion 🔥 velvet blue', { config, identifier: 'A3' }).name).toBe('Seat cushion velvet blue')
  })
  it('an AI answer of spaces or emoji alone is empty, not kept as it came', () => {
    expect(finishAiName('   ', { config, identifier: 'A3' }).name).toBe('')
    expect(finishAiName('🔥🔥', { config, identifier: 'A3' }).name).toBe('')
  })
  it('AI answer: the size first, then item, material, colour; "w/" is not capitalised', () => {
    const ai = (s: string) => finishAiName(s, { config, identifier: 'A3' }).name
    expect(ai('Quilt cover turquoise (270x220cm)')).toBe('(270x220cm) Quilt cover turquoise')
    expect(ai('Velvet Seat Cushion 40x40cm, Blue')).toBe('(40x40cm) Seat cushion velvet blue')
    expect(ai('Set of 2 cushion 40x40cm')).toBe('Set of 2 (40x40cm) Cushion')
    expect(ai('w/ tassels seat cushion')).toBe('w/ tassels seat cushion')
    // Sentence case is the team's own style: kept ("Rattan basket" is how the team writes it).
    expect(ai('Rattan basket large')).toBe('Rattan basket large')
    expect(ai('Velvet cushion blue')).toBe('Velvet cushion blue')
    // Words off the pad keep their place: nothing is moved on a guess.
    expect(ai('Velvet and cotton cushion')).toBe('Velvet and cotton cushion')
    expect(ai('Le Creuset cast iron pot')).toBe('Le Creuset cast iron pot')
  })
  it('what was said keeps its order: only an AI answer is reordered', () => {
    expect(snap('velvet cushion pink')).toBe('Velvet cushion pink')
    expect(snap('cushion size forty by forty')).toBe('Cushion 40x40cm')
  })
  it('shortening keeps the item, material and colour, and drops a tail clause with no pad word whole', () => {
    expect(
      finishAiName('Seat cushion velvet blue with tassels and extra long fringe and more words', { config, identifier: 'A3' }).name,
    ).toBe('Seat cushion velvet blue w/ tassels')
    expect(snap('seat cushion velvet blue with tassels and a very long extra fringe on all sides')).toBe(
      'Seat cushion velvet blue w/ tassels',
    )
    expect(shortenStep('Seat cushion velvet blue w/ tassels & extra long fringe & more words', config)).toEqual({
      kind: 'drop',
      word: 'more words',
      text: 'Seat cushion velvet blue w/ tassels & extra long fringe',
    })
    // An article goes before anything that says something.
    expect(leastInformative('Seat cushion velvet blue & a fringe', config)).toBe('a')
    // A clause with a pad word in it is not a tail to drop whole.
    expect(leastInformative('(40x40cm) Basket & lid rattan handmade', config)).toBe('handmade')
  })
  it('never bends a real word onto a pad word, nor drops one that looks like a particle', () => {
    expect(snap('punk cushion')).toBe('Punk cushion')
    expect(snap('cushion mine')).toBe('Cushion mine')
    expect(snap('mah jong set')).toBe('Mah jong set')
    expect(snap('copper watering can')).toBe('Copper watering can')
    expect(snap('a tree pattern cushion', 'A3')).toBe('Tree pattern cushion')
    expect(snap('two in one rack')).toBe('2 in one rack')
    expect(snap('bowl ceramic size one')).toBe('Bowl ceramic size one')
    expect(snap('cushion forty one')).toBe('Cushion 41')
    expect(snap('sofa cushion')).toBe('Sofa cushion')
    expect(snap('pasta bowl')).toBe('Pasta bowl')
    expect(snap('cushion el shape')).toBe('Cushion el shape')
    expect(snap('lamp a bit')).toBe('Lamp a bit')
  })
  it('the price said with the name goes; a word said twice is said once', () => {
    expect(snap('seat cushion velvet blue twenty five dollars')).toBe('Seat cushion velvet blue')
    expect(snap('rattan basket large large')).toBe('Rattan basket large')
    expect(snap('tray ex el')).toBe('Tray XL')
    expect(snap('tray double ex el')).toBe('Tray XXL')
  })
})
