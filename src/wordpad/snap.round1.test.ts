/**
 * Word pad tidy-up fixes, round 1: money said with a size or a count, "foot"
 * as a product word, sizes with the unit on one side, colloquial hundreds,
 * a count after a size, Singlish praise, feet and inches, count times a
 * volume, pack counts, compound items, the Shorten chip keeping the noun,
 * and Title Case after a hyphen or before a glued count.
 */
import { describe, it, expect } from 'vitest'
import { defaultConfig } from './logic'
import { finishAiName, shortenStep, snapSpoken, withoutPriceAndStock } from './snap'

const config = defaultConfig()
const voice = (s: string, heard: { price?: string; stock?: number } = {}) =>
  withoutPriceAndStock(snapSpoken(s, { config, identifier: 'A1' }).name, heard)
const ai = (s: string) => finishAiName(s, { config, identifier: 'A1' }).name

describe('money takes only the price, never a size side or a count', () => {
  it('keeps both sides of a size', () => {
    expect(voice('cushion forty by forty twenty dollars', { price: '20', stock: 5 })).toBe('Cushion 40x40cm')
    expect(voice('curtain one forty by two thirty, forty five dollars', { price: '45' })).toBe('Curtain 140x230cm')
    expect(voice('frame five by seven, nine dollars', { price: '9' })).toBe('Frame 5x7cm')
    expect(voice('mirror sixty by ninety one hundred twenty dollars', { price: '120' })).toBe('Mirror 60x90cm')
    expect(voice('rug two hundred by three hundred, two hundred dollars', { price: '200' })).toBe('Rug 200x300cm')
    expect(voice('rug one sixty by two thirty one hundred twenty nine dollars', { price: '129' })).toBe('Rug 160x230cm')
  })
  it('keeps the set count, and the stock never replaces it', () => {
    expect(voice('mug set of six thirty dollars', { price: '30', stock: 6 })).toBe('Mug set of 6')
    expect(voice('planter small set of two, twenty dollars', { price: '20' })).toBe('Planter small set of 2')
    expect(voice('coaster set of four four dollars', { price: '4' })).toBe('Coaster set of 4')
    expect(voice('towel set of three twenty five dollars five sets', { price: '25', stock: 5 })).toBe('Towel set of 3')
  })
  it('still takes off a price alone', () => {
    expect(voice('cushion twenty five dollars')).toBe('Cushion')
    expect(voice('cushion two hundred and fifty dollars')).toBe('Cushion')
    expect(voice('a hundred dollars cushion')).toBe('Cushion')
    expect(voice('hundred dollar bill frame')).toBe('Hundred dollar bill frame')
  })
})

describe('"foot" after a lone number is the product word', () => {
  it('keeps foot rest, foot massager, foot stool', () => {
    expect(voice('two foot rest')).toBe('2 foot rest')
    expect(voice('three foot massager')).toBe('3 foot massager')
    expect(voice('one foot spa')).toBe('One foot spa')
    expect(voice('velvet two foot stool')).toBe('Velvet 2 foot stool')
    expect(voice('set of two foot stools')).toBe('Set of 2 foot stools')
  })
  it('still reads feet, and foot on a size', () => {
    expect(voice('six feet table')).toBe('6ft Table')
    expect(voice('rug five by seven foot')).toBe('Rug 5x7ft')
  })
})

describe('a size with the unit on the first side only', () => {
  it('is still a size', () => {
    expect(voice('rug 120 cm x 180')).toBe('Rug 120x180cm')
    expect(voice('rug 160cm x 230 jute beige')).toBe('Rug 160x230cm jute beige')
    expect(voice('mirror 60cm × 90')).toBe('Mirror 60x90cm')
    expect(voice('cushion cover 45cm x 45 velvet')).toBe('Cushion cover 45x45cm velvet')
    expect(voice('table cloth 150cm x 220')).toBe('Table cloth 150x220cm')
    expect(voice('curtain 140cm x 230 beige two pcs', { price: '35', stock: 2 })).toBe('Curtain 140x230cm beige')
    expect(ai('Frame 5inch x 7')).toBe('(5x7inch) Frame')
  })
  it('but a small count after a measure stays a count', () => {
    expect(ai('Bowl 15cm x 4')).toBe('Bowl 15cm x 4')
    expect(ai('Bottle 1L x 2')).toBe('Bottle 1L x 2')
    expect(voice('cushion 40x40cm x 2')).toBe('Cushion 40x40cm x 2')
  })
})

describe('colloquial hundreds', () => {
  it('reads the second side of a size', () => {
    expect(voice('bath towel cotton white seventy by one forty')).toBe('Bath towel cotton white 70x140cm')
    expect(voice('table runner cotton thirty by one eighty')).toBe('Table runner cotton 30x180cm')
    expect(voice('mirror arch forty by one twenty')).toBe('Mirror arch 40x120cm')
    expect(voice('rug sixty by one twenty')).toBe('Rug 60x120cm')
  })
  it('reads "one fifty" and a volume', () => {
    expect(voice('ceramic mug three fifty ml blue lor')).toBe('Ceramic mug 350ml blue')
    expect(voice('bottle seven fifty ml')).toBe('Bottle 750ml')
    expect(voice('mug one fifty ml')).toBe('Mug 150ml')
    expect(voice('beach towel round one fifty cm')).toBe('Beach towel round 150cm')
    expect(voice('round jute rug one twenty')).toBe('Round jute rug 120')
    expect(voice('floor mirror one sixty by sixty')).toBe('Floor mirror 160x60cm')
    expect(voice('bedsheet set one fifty by two hundred grey')).toBe('Bedsheet set 150x200cm grey')
    expect(voice('mirror round eighty cm one fifty nine', { price: '159', stock: 1 })).toBe('Mirror round 80cm')
  })
  it('still keeps a count before a size', () => {
    expect(voice('two forty by forty cushions')).toBe('2 (40x40cm) Cushions')
    expect(voice('pack of three fifty by fifty')).toBe('Pack of 3 50x50cm')
    expect(voice('set of four twelve inch plates')).toBe('Set of 4 12inch plates')
  })
})

describe('a count said after a size is not added to its side', () => {
  it('splits it off before a counted word', () => {
    expect(voice('curtain one forty by two thirty two pcs', { price: '40', stock: 2 })).toBe('Curtain 140x230cm')
    expect(voice('curtain one forty by two sixty two panels', { stock: 2 })).toBe('Curtain 140x260cm 2 panels')
    expect(voice('bedsheet one sixty by two hundred two pillow case')).toBe('Bedsheet 160x200cm 2 pillow case')
    expect(voice('frame thirty by forty, two pcs', { stock: 2 })).toBe('Frame 30x40cm')
  })
  it('keeps a side like 45', () => {
    expect(voice('forty five by forty five velvet cushion')).toBe('(45x45cm) Velvet cushion')
  })
})

describe('Singlish praise and a false start', () => {
  it('drops them', () => {
    expect(voice('mug wah very nice one ceramic')).toBe('Mug ceramic')
    expect(voice('aiyah sorry ceramic mug green')).toBe('Ceramic mug green')
  })
})

describe('AI answers', () => {
  it('keeps feet and inches as written, never new numbers', () => {
    expect(ai(`Rug 5'3" x 7'6" Grey`)).toBe('Rug 5ft3 x 7ft6 grey')
    expect(ai(`Rug 7'10" x 10'2"`)).toBe('Rug 7ft10 x 10ft2')
    expect(ai(`Runner Rug 2'6" x 8' Beige`)).toBe('Runner rug 2ft6 x 8ft beige')
    expect(ai("Rug 5'x7'")).toBe('(5x7ft) Rug')
  })
  it('keeps a count times a volume, never a cm size', () => {
    expect(ai('Mug 2 x 350ml Blue')).toBe('Mug 2 x 350ml blue')
    expect(ai('Glasses 6 x 250ml')).toBe('Glasses 6 x 250ml')
    expect(ai('Glass Set 6 x 300 ml Clear')).toBe('Glass set 6 x 300ml clear')
    expect(ai('Cups 4x 250ml')).toBe('Cups 4 x 250ml')
  })
  it('reads a pack count beside a big size, but keeps a real third side', () => {
    expect(ai('Towel 70 x 140 x 2 White')).toBe('(70x140cm) Towel x2 white')
    expect(ai('Curtains 2 x 140 x 260 cm')).toBe('(140x260cm) Curtains x2')
    expect(ai('Cushion 40 x 40 x 10 cm')).toBe('(40x40x10cm) Cushion')
    expect(ai('Chopping Board 40 x 30 x 2 cm')).toBe('(40x30x2cm) Chopping board')
  })
  it('never splits a compound item when reordering', () => {
    expect(ai('Rattan Table Lamp')).toBe('Rattan table lamp')
    expect(ai('Brass Table Lamp Gold')).toBe('Brass table lamp gold')
    expect(ai('Rattan Table Lamp, Natural, 45cm')).toBe('Rattan table lamp natural 45cm')
    expect(ai('Blue Velvet Seat Cushion')).toBe('Seat cushion velvet blue')
  })
  it('lowers Title Case after a hyphen and before a glued count; codes kept', () => {
    expect(ai('Touch Lamp 3-Way Dimmable Silver')).toBe('Touch lamp 3-way dimmable silver')
    expect(ai('Bath Towel 2-Pack Navy')).toBe('Bath towel 2-pack navy')
    expect(ai('Rack 4-Tier 80cm Chrome')).toBe('Rack 4-tier 80cm chrome')
    expect(ai('Glass Mug Double Wall 250ml x2')).toBe('Glass mug double wall 250ml x2')
    expect(ai('Kitchen Towels x3 Floral')).toBe('Kitchen towels x3 floral')
    expect(ai('E27 Lamp Holder')).toBe('E27 lamp holder')
    expect(ai('3D Wall Art')).toBe('3D wall art')
  })
})

describe('the Shorten chip keeps the product noun', () => {
  const firstDrop = (s: string) => {
    const r = shortenStep(s, config)
    return r && r.kind === 'drop' ? r.word : r?.kind
  }
  it('drops describing words first', () => {
    expect(firstDrop('(140x260cm) Blackout curtain thermal insulated eyelet pair grey')).toBe('insulated')
    // "colours" after a colour says nothing more, then the describing word (round 3).
    expect(firstDrop('Set of 6 stoneware mugs speckled assorted colours 350ml each')).toBe('colours')
    expect(firstDrop('Set of 6 stoneware mugs speckled assorted 350ml each')).toBe('speckled')
    expect(firstDrop('Picture frame 8x10inch black matte w/ mat for 5x7inch photo')).toBe('matte')
    expect(firstDrop('Bamboo drawer organiser 6 compartments adjustable natural wood')).toBe('natural')
  })
  it('never drops the noun or leaves a bare number', () => {
    let t = '(60x90cm) Wall mirror arched with gold metal frame and hook'
    let t2 = 'Bamboo drawer organiser 6 compartments adjustable natural wood'
    for (let i = 0; i < 8; i++) {
      const a = shortenStep(t, config)
      if (a) t = a.text
      const b = shortenStep(t2, config)
      if (b) t2 = b.text
      expect(t).toMatch(/Wall mirror/)
      expect(t2).toMatch(/organiser 6 compartments/)
    }
  })
})
