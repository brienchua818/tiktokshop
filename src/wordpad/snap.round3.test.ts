/**
 * Word pad tidy-up fixes, round 3: a colloquial price after a colloquial
 * side (by the price heard, or a pause), Singlish "one" before a pause, the
 * stock and a cents price said at the end, the bed size kept when a name is
 * fitted, the product noun and two-word units in the Shorten chip, no joining
 * word left pointing at the wrong thing, counts that are not a size, and a
 * second size taking the inch unit already stated.
 */
import { describe, it, expect } from 'vitest'
import { defaultConfig } from './logic'
import { finishAiName, shortenStep, snapSpoken } from './snap'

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

describe('a colloquial price after a colloquial side', () => {
  it('takes the price heard, never a side of 231', () => {
    expect(voice('rug one sixty by two thirty, one ninety nine dollars', { price: '199' })).toBe('Rug 160x230cm')
    expect(voice('curtain one forty by two sixty, one twenty dollars', { price: '120' })).toBe('Curtain 140x260cm')
    expect(voice('mirror standing, sixty by one sixty, one forty nine dollars', { price: '149' })).toBe(
      'Mirror standing 60x160cm',
    )
    expect(voice('mat sixty by ninety, one twenty dollars', { price: '120' })).toBe('Mat 60x90cm')
    expect(voice('towel seventy by one forty, one fifty dollars', { price: '150' })).toBe('Towel 70x140cm')
    expect(voice('frame thirty by forty, one ten dollars', { price: '110' })).toBe('Frame 30x40cm')
  })
  it('"two ninety nine" and "two hundred" too, with the stock after', () => {
    expect(
      voice('rug wool grey, one sixty by two thirty, two ninety nine dollars, three pieces', { price: '299', stock: 3 }),
    ).toBe('Rug wool grey 160x230cm')
    expect(voice('rug one fifty by two hundred, two hundred dollars, two left', { price: '200', stock: 2 })).toBe(
      'Rug 150x200cm',
    )
    expect(
      voice('quilt cover two seventy by two twenty, one twenty nine dollars, two pieces', { price: '129', stock: 2 }),
    ).toBe('Quilt cover 270x220cm')
  })
  it('a pause before the price says where the side ends, with no price heard', () => {
    expect(voice('rug one sixty by two thirty, one ninety nine dollars')).toBe('Rug 160x230cm')
  })
  it('still keeps a side said in full', () => {
    expect(voice('cushion forty five by forty five, twenty dollars', { price: '20' })).toBe('Cushion 45x45cm')
    expect(voice('cushion forty five by forty five twenty dollars')).toBe('Cushion 45x45cm')
  })
})

describe('Singlish "one" with a pause after it', () => {
  it('is the sentence-ender, never a hundred', () => {
    expect(voice('lamp brass one, fifty centimetre')).toBe('Lamp brass 50cm')
    expect(voice('lamp ceramic one, thirty centimetre')).toBe('Lamp ceramic 30cm')
    expect(voice('lamp white one, forty five centimetre')).toBe('Lamp white 45cm')
    expect(voice('planter grey one, twenty centimetre')).toBe('Planter grey 20cm')
    expect(voice('vase blue one, thirty centimetre tall')).toBe('Vase blue 30cm tall')
    expect(voice('mirror can hang can stand one, sixty by one sixty, one forty nine dollars', { price: '149' })).toBe(
      'Mirror can hang can stand 60x160cm',
    )
  })
  it('without the pause "one fifty" may still be 150', () => {
    expect(voice('lamp brass one fifty centimetre')).toBe('Lamp brass 150cm')
  })
})

describe('numbers said aloud', () => {
  it('the second measure after a big first is one number', () => {
    expect(voice('curtain one forty wide, two forty long, beige, thirty five dollars', { price: '35' })).toBe(
      'Curtain 140 wide 240 long beige',
    )
  })
  it('"the one by one point five" is a size', () => {
    expect(voice('rug the one by one point five metre, grey, fifty nine dollars', { price: '59' })).toBe(
      'Rug 1x1.5mtr grey',
    )
  })
})

describe('the price and stock heard, said at the end', () => {
  it('a price in dollars and cents', () => {
    expect(voice('the mushroom lamp, cream colour, thirty nine ninety', { price: '39.90' })).toBe('Mushroom lamp cream')
    expect(voice('bowl twelve centimetre, three ninety', { price: '3.90' })).toBe('Bowl 12cm')
    expect(voice('mug three fifty ml, one dollar fifty', { price: '1.50' })).toBe('Mug 350ml')
  })
  it('the stock as packs, "one left" or "last one only"', () => {
    expect(voice('face towel bamboo, pack of six, twelve dollars, four packs', { price: '12', stock: 4 })).toBe(
      'Face towel bamboo pack of 6',
    )
    expect(voice('three seater sofa linen grey, eight ninety nine dollars, one left', { price: '899', stock: 1 })).toBe(
      '3 seater sofa linen grey',
    )
    expect(voice('basket large, last one only, twenty dollars', { price: '20', stock: 1 })).toBe('Basket large')
  })
  it('each is taken once, and the name keeps its own count', () => {
    expect(voice('mug six pieces six dollars six sets', { price: '6', stock: 6 })).toBe('Mug 6pcs')
    expect(voice('towel set of three, twenty five dollars, five sets', { price: '25', stock: 5 })).toBe('Towel set of 3')
    expect(voice('mirror arch gold one nineteen dollars only', { price: '119' })).toBe('Mirror arch gold only')
  })
})

describe('the bed size is kept when a name is fitted', () => {
  it('in a spoken name', () => {
    expect(
      voice('bedsheet ah, queen size, got four pieces, pillow case included, sixty nine dollars', { price: '69' }),
    ).toBe('Bedsheet queen size got 4pcs pillow case')
    expect(
      voice('quilt cover queen size, cotton, floral, two pillow case included, ninety nine dollars', { price: '99' }),
    ).toBe('Quilt cover queen size floral 2 pillow case')
  })
  it('in an AI answer', () => {
    expect(ai('Comforter Set King Size Reversible Microfibre Grey')).toBe('Comforter set king size microfibre grey')
    expect(ai('Mattress Protector Queen Waterproof Quilted White')).toBe('Mattress protector queen waterproof white')
    expect(ai('Duvet Cover Set Queen 210x210cm Ivory Washed Cotton')).toBe('(210x210cm) Duvet cover set queen ivory cotton')
    expect(ai('Super Single Bedsheet Set Cotton Floral Pink White Fitted')).toMatch(/^Super single bedsheet set /)
  })
  it('by the Shorten chip', () => {
    expect(shortened('Bedsheet set queen floral print 4 in 1 microfiber soft pink white')).toMatch(/^Bedsheet set queen /)
    expect(shortened('Flannel bedsheet set queen dusty pink warm winter fleece soft')).toMatch(/^Flannel bedsheet set queen /)
    expect(shortened('Bed skirt queen 15inch drop pleated ruffle white cotton')).toMatch(/^Bed skirt queen 15inch /)
    expect(shortened('Fitted sheet king bamboo cooling deep pocket sage green 40cm')).toMatch(/^Fitted sheet king /)
    expect(shortenStep('Bedsheet set queen floral print 4 in 1 microfiber soft pink white', config)).toMatchObject({
      kind: 'drop',
      word: 'soft',
    })
  })
})

describe('the fit and the Shorten chip', () => {
  it('a style word outlasts "colour" after a colour', () => {
    expect(voice('coffee mug handmade, assorted colour, random design, ten dollars each', { price: '10' })).toBe(
      'Coffee mug handmade assorted random design each',
    )
  })
  it('keep the product noun after a plural in the opening words', () => {
    expect(ai('Kids Room Blackout Curtains, Star Pattern, Blue, 2 Panels, 132x160cm')).toBe(
      '(132x160cm) Kids room curtains blue 2 panels',
    )
    expect(shortened('Kids room curtains star pattern blue 2pcs blackout eyelet top')).toMatch(/^Kids room curtains /)
  })
  it('drop a two-word unit whole', () => {
    expect(shortened('(70x140cm) Bath towel 100% cotton quick dry charcoal grey')).toBe(
      '(70x140cm) Bath towel 100% cotton grey',
    )
    expect(shortened('(30x30cm) Waffle face towel white pack of 6 quick dry cotton')).toBe(
      '(30x30cm) Waffle face towel white pack of 6',
    )
  })
  it('never leave a joining word pointing at the wrong thing', () => {
    expect(shortened('Stoneware coffee mug 350ml speckled white with handle set of 4')).toBe(
      'Stoneware coffee mug 350ml white set of 4',
    )
    expect(shortened('(140x260cm) Sheer voile curtain white with rod pocket set of 2')).toBe(
      '(140x260cm) Sheer voile curtain white set of 2',
    )
    expect(shortened('Set of 3 ceramic planters with drainage hole and saucer matte white')).not.toMatch(/(w\/|&) white/)
    expect(shortened('Terracotta plant pot with saucer 15cm set of 3 small medium large')).not.toMatch(/w\/ 15cm/)
  })
})

describe('AI answers: counts and units', () => {
  it('counts after "of" are never a size', () => {
    expect(ai('Pack of 2 x 3 Hooks')).toBe('Pack of 2 x 3 hooks')
  })
  it('a second size takes the inch unit already stated', () => {
    expect(ai('Picture Frame 8x10 Inch with Mat for 5x7 Photo, Black')).toBe(
      'Picture frame 8x10inch w/ mat for 5x7inch black',
    )
    expect(ai('Picture Frame 11x14 inch Matted to 8x10, Black')).toContain('8x10inch')
    expect(ai('Cushion Cover 45x45cm and Insert 40x40')).toContain('40x40cm')
  })
})
