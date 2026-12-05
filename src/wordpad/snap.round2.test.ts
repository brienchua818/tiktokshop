/**
 * Word pad tidy-up fixes, round 2: colloquial prices, Singlish "one" before
 * a number, the price and stock off before the name is fitted, "a hundred",
 * offers, paper and lamp-base codes, the Shorten chip's product noun and
 * two-word units, pack counts beside a size, and the brand 3M.
 */
import { describe, it, expect } from 'vitest'
import { defaultConfig } from './logic'
import { finishAiName, shortenStep, snapSpoken, withoutPriceAndStock } from './snap'

const config = defaultConfig()
const voice = (s: string, heard: { price?: string; stock?: number } = {}) =>
  snapSpoken(s, { config, identifier: 'A1', heard }).name
const ai = (s: string) => finishAiName(s, { config, identifier: 'A1' }).name
/** The Shorten chip pressed until the name fits 47, or it has nothing left. */
const shortened = (s: string) => {
  let t = s
  for (let i = 0; i < 12 && t.length > 47; i++) {
    const r = shortenStep(t, config)
    if (!r) return null
    t = r.text
  }
  return t
}

describe('a price said the colloquial way is taken whole', () => {
  it('"three fifty dollars" is 350, never a stray 3', () => {
    expect(voice('rug wool three fifty dollars', { price: '350' })).toBe('Rug wool')
    expect(voice('sofa velvet three ninety nine dollars', { price: '399' })).toBe('Sofa velvet')
    expect(voice('rug jute natural two ninety nine dollars', { price: '299' })).toBe('Rug jute natural')
    expect(voice('floor lamp linen shade one fifty nine dollars two units', { price: '159', stock: 2 })).toBe(
      'Floor lamp linen shade',
    )
    expect(voice('bedsheet queen two twenty dollars', { price: '220' })).toBe('Bedsheet queen')
    expect(voice('mirror sixty by ninety gold one fifty nine dollars two pieces', { price: '159', stock: 2 })).toBe(
      'Mirror 60x90cm gold',
    )
  })
  it('"one twenty dollars" leaves no stray "one"', () => {
    expect(voice('mirror gold one twenty dollars', { price: '120' })).toBe('Mirror gold')
    expect(voice('mirror arch gold one nineteen dollars only', { price: '119' })).toBe('Mirror arch gold only')
    expect(voice('curtain blackout grey one twenty five dollars per pair', { price: '125' })).toBe(
      'Curtain blackout grey per pair',
    )
    expect(voice('rug one sixty by two thirty wool one ninety nine dollars', { price: '199' })).toBe('Rug 160x230cm wool')
    expect(voice('towel set of three one twenty nine dollars', { price: '129' })).toBe('Towel set of 3')
  })
  it('still keeps a count or a side before the price', () => {
    expect(voice('towel set of three twenty five dollars five sets', { price: '25', stock: 5 })).toBe('Towel set of 3')
    expect(voice('coaster set of four four dollars', { price: '4' })).toBe('Coaster set of 4')
    expect(voice('curtain one forty by two thirty, forty five dollars', { price: '45' })).toBe('Curtain 140x230cm')
  })
})

describe('Singlish "one" before a number is the sentence-ender', () => {
  it('never becomes a hundred', () => {
    expect(voice('lamp the brass one, forty centimetre')).toBe('Lamp brass 40cm')
    expect(voice('mirror the round one sixty centimetre')).toBe('Mirror round 60cm')
    expect(voice('planter the big one fifty litre')).toBe('Planter big 50L')
    expect(voice('this one is the frame ah, the gold one, ten by fifteen, eight dollars', { price: '8' })).toBe(
      'Frame gold 10x15cm',
    )
    expect(voice('planter the white one twelve centimetre five dollars', { price: '5' })).toBe('Planter white 12cm')
    expect(voice('towel the thick one seventy by one forty')).toBe('Towel thick 70x140cm')
    expect(
      voice('bath towel wah very soft one, seventy by one forty grey ah, ten dollars, last five pieces only', {
        price: '10',
        stock: 5,
      }),
    ).toBe('Bath towel very soft 70x140cm grey')
  })
  it('goes before a price too', () => {
    expect(voice('mug nice one six dollars', { price: '6' })).toBe('Mug nice')
    expect(voice('rug very soft one twenty dollars', { price: '20' })).toBe('Rug very soft')
    expect(voice('lamp the gold one forty five dollars', { price: '45' })).toBe('Lamp gold')
    expect(voice('next item is the mug lah, the speckled one, six dollars', { price: '6' })).toBe('Mug speckled')
  })
  it('keeps "one" as a hundred elsewhere, and as a count', () => {
    expect(voice('rug one sixty by two thirty')).toBe('Rug 160x230cm')
    expect(voice('all in one storage rack')).toBe('All in one storage rack')
    expect(voice('one seater sofa the grey one')).toBe('1 seater sofa grey')
  })
})

describe('framing, fitting and the price and stock', () => {
  it('drops "guys this one" framing, never a real word', () => {
    expect(
      voice('eh guys this one ah cushion cover forty five by forty five linen mustard six dollars can', { price: '6' }),
    ).toBe('Cushion cover 45x45cm linen mustard')
  })
  it('takes the price and stock off before fitting the name', () => {
    expect(
      voice('planter ah, set of three, small medium large, white, twenty nine dollars, eight sets', {
        price: '29',
        stock: 8,
      }),
    ).toBe('Planter set of 3 small medium large white')
  })
  it('takes each heard number once', () => {
    expect(voice('mug six pieces six dollars six sets', { price: '6', stock: 6 })).toBe('Mug 6pcs')
    expect(withoutPriceAndStock('Mug 6pcs 6 sets', { price: '6', stock: 6 })).toBe('Mug 6pcs')
    expect(withoutPriceAndStock('Tea set 15 10', { price: '15', stock: 10 })).toBe('Tea set')
    expect(withoutPriceAndStock('Bath towel grey last 5pcs only', { stock: 5 })).toBe('Bath towel grey')
  })
})

describe('numbers, offers and codes said aloud', () => {
  it('reads "a hundred and twenty"', () => {
    expect(voice('rug a hundred and twenty by one eighty grey')).toBe('Rug 120x180cm grey')
  })
  it('keeps "for" in an offer', () => {
    expect(voice('towel grey five for ten dollars', { price: '10' })).toBe('Towel grey 5 for')
    expect(voice('mugs two for nine dollars', { price: '9' })).toBe('Mugs 2 for')
    expect(voice('cushion for twenty dollars')).toBe('Cushion')
  })
  it('writes paper sizes and lamp bases as codes', () => {
    expect(voice('picture frame a four size black five dollars', { price: '5' })).toBe('Picture frame A4 black')
    expect(voice('poster frame a three black seven dollars', { price: '7' })).toBe('Poster frame A3 black')
    expect(voice('lamp e twenty seven bulb warm white two dollars', { price: '2' })).toBe('Lamp E27 bulb warm white')
  })
  it('keeps a count a count', () => {
    expect(voice('a four seater sofa')).toBe('4 seater sofa')
    expect(voice('frame a three piece set')).toBe('Frame a 3pcs set')
  })
})

describe('the Shorten chip and the fit keep the product noun', () => {
  it('stops the opening run at a wood, a colour or a bed size', () => {
    expect(shortened('(30x40cm) Wooden picture frame walnut set of 3 glass front')).toMatch(/^\(30x40cm\) Wooden picture frame /)
    expect(shortened('Wooden photo frame walnut set of 3 w/ glass front 30x40cm black')).toMatch(/^Wooden photo frame /)
    expect(ai('Wooden Photo Frame, Walnut, Set of 3, 30 x 40 cm, with Glass Front')).toBe('(30x40cm) Wooden photo frame set of 3')
    expect(shortened('Linen duvet cover king 220x240cm rust with 2 pillowcases')).toBe(
      'Linen duvet cover 220x240cm w/ 2 pillowcases',
    )
    expect(ai('Linen Duvet Cover King 220 x 240 cm Rust with 2 Pillowcases')).toBe(
      '(220x240cm) Linen duvet cover w/ 2 pillowcases',
    )
  })
  it('never leaves half of a two-word unit', () => {
    expect(ai('Kitchen Storage Container 1.5L x 3 Clear Airtight Lid BPA Free')).toBe(
      'Kitchen storage container 1.5L x 3 clear lid',
    )
    expect(ai('Arched Full Length Mirror, Oak Frame, 50 x 150 cm, Wall Mounted')).toBe(
      '(50x150cm) Arched full length mirror oak frame',
    )
    expect(ai('Round wall mirror 60cm gold metal frame for living room bathroom')).toBe(
      'Round wall mirror 60cm gold for living room',
    )
    expect(ai('Stainless Steel Water Bottle 750ml Double Wall Insulated Blue')).toBe(
      'Stainless steel water bottle 750ml blue',
    )
  })
  it('a style word after a count may go, the accessory stays', () => {
    expect(shortened('Terracotta plant pot with saucer 15cm set of 3 small medium')).toBe(
      'Terracotta plant pot w/ saucer 15cm set of 3',
    )
  })
  it('always gets within the limit when a word can go', () => {
    expect(shortened('Makeup organizer acrylic 3 tier clear rotating 360 degree')).toMatch(/^Makeup organizer .*3 tier/)
    expect(shortened('Double wall glass coffee mugs 2 pack 350ml clear borosilicate')).toMatch(/mugs 2 pack 350ml/)
    expect(shortened('(35cm) Lamp shade linen white drum shape for table lamp E27 fitting')).toMatch(/^\(35cm\) Lamp shade/)
  })
})

describe('AI answers: counts beside a size, and codes', () => {
  it('keeps a thickness a side, and never a count of 1', () => {
    expect(ai('Foam Mattress 5 x 90 x 190 cm')).toBe('(5x90x190cm) Foam mattress')
    expect(ai('Rug 200 x 300 x 1 Grey')).toBe('(200x300x1cm) Rug grey')
    expect(ai('Shelf 80 x 60 x 2 Oak')).toBe('(80x60x2cm) Shelf oak')
    expect(ai('Mirror 50 x 70 x 3 Gold')).toBe('(50x70x3cm) Mirror gold')
    expect(ai('Towel 70 x 140 x 2 White')).toBe('(70x140cm) Towel x2 white')
    expect(ai('Curtains 2 x 140 x 260 cm')).toBe('(140x260cm) Curtains x2')
  })
  it('keeps a count times one measure as written', () => {
    expect(ai('Plates 4 x 27cm White')).toBe('Plates 4 x 27cm white')
    expect(ai('Bowls 6 x 15cm')).toBe('Bowls 6 x 15cm')
    expect(ai('Lamps 2 x 30cm')).toBe('Lamps 2 x 30cm')
    expect(ai('Plates 4pcs x 27cm')).toBe('Plates 4pcs x 27cm')
    expect(ai('Mug Cup Ceramic 330ml x 4pcs')).toBe('Mug cup ceramic 330ml x 4pcs')
    expect(ai('Tray 30 x 20cm')).toBe('(30x20cm) Tray')
    expect(ai('Frame 5 x 7 inch')).toBe('(5x7inch) Frame')
  })
  it('reads a count before a size written whole as a pack', () => {
    expect(ai('Cushion Cover 2 x 45x45cm')).toBe('(45x45cm) Cushion cover x2')
    expect(ai('Towels 4 x 30x30cm')).toBe('(30x30cm) Towels x4')
    expect(ai('Frames 3 x 10x15cm Black')).toBe('(10x15cm) Frames x3 black')
    expect(ai('Cushion 45 x 45 x 2')).toBe('(45x45cm) Cushion x2')
  })
  it('keeps the brand 3M', () => {
    expect(ai('Hooks 3M Adhesive 10 pcs')).toBe('Hooks 3M adhesive 10pcs')
    expect(ai('Cable 3M Black')).toBe('Cable 3mtr black')
  })
})
