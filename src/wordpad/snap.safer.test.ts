/**
 * The safer voice and AI name tidy-up (5 Dec, verified defects): counts kept,
 * codes kept whole, numbers as written, feet and inches, the listing's own
 * identifier only, and real words never bent onto pad words.
 */
import { describe, it, expect } from 'vitest'
import { defaultConfig, learnCandidate } from './logic'
import { finishAiName, snapSpoken, withoutPriceAndStock } from './snap'
import { stripIdentifier } from './identifier'

const config = defaultConfig()
const voice = (s: string, identifier = '') => snapSpoken(s, { config, identifier }).name
const ai = (s: string, identifier = 'A3') => finishAiName(s, { config, identifier }).name

describe('a stock heard is not taken off a count that is part of the name', () => {
  it('keeps the number after of/x/by/plus/size', () => {
    expect(voice('bowls set of four')).toBe('Bowls set of 4')
    expect(withoutPriceAndStock('Bowls set of 4', { stock: 4, price: '20' })).toBe('Bowls set of 4')
    expect(withoutPriceAndStock('Cushion pack of 2', { stock: 2 })).toBe('Cushion pack of 2')
    expect(withoutPriceAndStock('Plate x 2', { stock: 2 })).toBe('Plate x 2')
    expect(withoutPriceAndStock('Bowls set of 12', { price: '12' })).toBe('Bowls set of 12')
  })
  it('still takes off the price and stock left on the end', () => {
    expect(withoutPriceAndStock('Seat cushion velvet blue 4pcs', { stock: 4, price: '25' })).toBe('Seat cushion velvet blue')
    expect(withoutPriceAndStock('Seat cushion velvet blue 25 4pcs', { stock: 4, price: '25' })).toBe('Seat cushion velvet blue')
    expect(withoutPriceAndStock('3pcs Knife set', { stock: 3 })).toBe('3pcs Knife set')
  })
})

describe('numbers as written', () => {
  it('joins thousands, reads a decimal comma and a leading dot', () => {
    expect(voice('1,200 by 800')).toBe('(1200x800cm)')
    expect(ai('Rug 1,200 x 800 cm')).toBe('(1200x800cm) Rug')
    expect(ai('Ceramic bowl .75L')).toBe('Ceramic bowl 0.75L')
    expect(ai('Tray 30,5x20,5cm')).toBe('(30.5x20.5cm) Tray')
    // A list of sizes is not a decimal: "40,45" stays two numbers.
    expect(voice('cushion 40,45')).toBe('Cushion 40 45')
  })
  it('keeps digits as written: no 1.23e+58, no leading zeros lost', () => {
    const long = '12345678901234567890123456789012345678901234567890123456789'
    expect(voice(long)).toBe(long.slice(0, 50))
    expect(ai(long, '')).not.toMatch(/e\+/)
    expect(voice('007')).toBe('007')
    expect(ai('Bowl 007')).toBe('Bowl 007')
    expect(ai('Ceramic bowl 2.50')).toBe('Ceramic bowl 2.50')
  })
})

describe('feet and inches', () => {
  it("reads ' and \" after a number, ft/feet/foot, and a written \"in\"", () => {
    expect(ai("Rug 5'x7'")).toBe('(5x7ft) Rug')
    expect(ai('Rug 5x7 ft')).toBe('(5x7ft) Rug')
    expect(ai("4'x6' Rug jute")).toBe('(4x6ft) Rug jute')
    expect(ai('6ft Table')).toBe('6ft Table')
    expect(ai('Rug 5x7in')).toBe('(5x7inch) Rug')
    expect(ai('Rug 5x7"')).toBe('(5x7inch) Rug')
    expect(ai('Ceramic bowl 2.5"')).toBe('Ceramic bowl 2.5inch')
    expect(voice('six feet table')).toBe('6ft Table')
  })
  it('only defaults to cm when no unit was given; "in" between numbers is not inches', () => {
    expect(ai('Rug 120x180')).toBe('(120x180cm) Rug')
    expect(ai('2in1 Organizer')).toBe('2in1 organizer')
    expect(ai('3 in 1 Organizer')).toBe('3 in 1 organizer')
    expect(ai("90's style lamp")).toBe("90's style lamp")
    expect(ai('Rock’n’roll mug')).toBe("Rock'n'roll mug")
  })
})

describe('codes kept whole; the identifier at the end removed', () => {
  it('an AI answer keeps letter-digit codes', () => {
    expect(ai('3D printed vase white')).toBe('3D printed vase white')
    expect(ai('Galaxy S24 case')).toBe('Galaxy S24 case')
    expect(ai('4K frame')).toBe('4K frame')
    expect(ai('Lamp E14 bulb')).toBe('Lamp E14 bulb')
    expect(ai('Bulb GU10')).toBe('Bulb GU10')
    expect(ai('Vase H30cm')).toBe('Vase H30cm')
    // A number and a known unit still come apart and join the team's way.
    expect(ai('Coaster 6pc marble')).toBe('Coaster 6pcs marble')
    expect(ai('Jar 500ml')).toBe('Jar 500ml')
  })
  it("drops this listing's identifier at the end of an AI answer", () => {
    expect(ai('Cushion blue A7', 'A7')).toBe('Cushion blue')
    expect(ai('Seat cushion velvet blue (A3)')).toBe('Seat cushion velvet blue')
    expect(ai('(40x40cm) Seat cushion velvet blue A3')).toBe('(40x40cm) Seat cushion velvet blue')
    // Another code at the end is part of the name.
    expect(ai('Lamp holder E27')).toBe('Lamp holder E27')
  })
  it('voice keeps a code that is not the identifier', () => {
    expect(voice('B12 vitamin jar', 'A3')).toBe('B12 vitamin jar')
    expect(voice('E27 lamp holder', 'A3')).toBe('E27 lamp holder')
    expect(voice('cushion blue A7', 'A7')).toBe('Cushion blue')
    expect(voice('A3 forty by forty cushion', 'A3')).toBe('(40x40cm) Cushion')
  })
})

describe("stripIdentifier takes off only this listing's identifier", () => {
  it('keeps any other leading code', () => {
    expect(ai('E27 Lamp brass')).toBe('E27 lamp brass')
    expect(ai('A4 Paper tray')).toBe('A4 Paper tray')
    expect(ai('B7 Bowl ceramic')).toBe('B7 bowl ceramic')
    expect(ai('A4 Paper tray', 'A4')).toBe('Paper tray')
    expect(stripIdentifier('E27 Lamp', 'A3')).toBe('E27 Lamp')
    expect(stripIdentifier('B12 Vitamin jar', 'A3')).toBe('B12 Vitamin jar')
    expect(stripIdentifier('A4 Paper tray', 'A3')).toBe('A4 Paper tray')
    expect(stripIdentifier('A12 Seat cushion', 'A1')).toBe('A12 Seat cushion')
    expect(stripIdentifier('A1 Seat cushion', 'A12')).toBe('A1 Seat cushion')
  })
  it('takes the identifier off in any case or padding; with none given, any leading code as before', () => {
    expect(stripIdentifier('a3 Seat cushion', 'A3')).toBe('Seat cushion')
    expect(stripIdentifier('A03 Seat cushion', 'A3')).toBe('Seat cushion')
    expect(stripIdentifier('A3: Seat cushion', 'A3')).toBe('Seat cushion')
    expect(stripIdentifier('A3 (40x40cm) Seat cushion', 'A3')).toBe('(40x40cm) Seat cushion')
    expect(stripIdentifier('A3', 'A3')).toBe('')
    expect(stripIdentifier('L11 Chrome Trolley')).toBe('Chrome Trolley')
  })
})

describe('a spoken identifier never eats a count before a counted noun', () => {
  it.each([
    ['a four seater sofa', 'A4', '4 seater sofa'],
    ['a three seater sofa grey', 'A3', '3 seater sofa grey'],
    ['a two tier rack', 'A2', '2 tier rack'],
    ['a three drawer chest', 'A3', '3 drawer chest'],
    ['a three layer cake stand', 'A3', '3 layer cake stand'],
    ['a five star hotel towel', 'A5', '5 star hotel towel'],
    ['a six pack', 'A6', '6 pack'],
    ['a two door cabinet', 'A2', '2 door cabinet'],
    ['a three step ladder', 'A3', '3 step ladder'],
    ['a two way plug', 'A2', '2 way plug'],
  ])('%s on %s', (said, id, name) => {
    expect(voice(said, id)).toBe(name)
  })
  it('still drops the identifier itself', () => {
    expect(voice('a seven cushion blue', 'A7')).toBe('Cushion blue')
    expect(voice('rug a four', 'A4')).toBe('Rug')
    expect(voice('a seven piece knife set', 'A7')).toBe('7pcs Knife set')
  })
})

describe('a trailing "one" after a joiner or an offer is kept', () => {
  it('keeps a size side and an offer', () => {
    expect(voice('twenty five by twenty five by one')).toBe('(25x25x1cm)')
    expect(voice('set of two plus one')).toBe('Set of 2 plus one')
    expect(voice('buy two get one')).toBe('Buy 2 get one')
    expect(voice('buy one get one')).toBe('Buy one get one')
  })
  it('still drops "one" as the sentence-ender', () => {
    expect(voice('the blue one')).toBe('Blue')
    expect(voice('blue cushion one')).toBe('Blue cushion')
  })
})

describe('fuzzy snapping never turns a real word into a pad word', () => {
  it.each([
    ['gas stove', 'Gas stove'],
    ['metal chain', 'Metal chain'],
    ['chain', 'Chain'],
    ['spool', 'Spool'],
    ['quiet cushion', 'Quiet cushion'],
    ['char grill', 'Char grill'],
    ['salver', 'Salver'],
    ['scone plate', 'Scone plate'],
    ['orang utan toy', 'Orang utan toy'],
  ])('%s', (said, name) => {
    expect(voice(said)).toBe(name)
  })
  it('still snaps what was misheard', () => {
    expect(voice('forty by forty sit kushan velvet blue')).toBe('(40x40cm) Seat cushion velvet blue')
    expect(voice('kilt cover')).toBe('Quilt cover')
    expect(voice('turkois cushion')).toBe('Turquoise cushion')
    expect(voice('velwet cushion')).toBe('Velvet cushion')
    expect(voice('ratan basket')).toBe('Rattan basket')
    expect(voice('marvel coaster')).toBe('Marble coaster')
    expect(voice('bag organiser')).toBe('Bag organizer')
  })
})

describe('fillers', () => {
  it('drops "la" and "po" only at the end', () => {
    expect(voice('la la land')).toBe('La la land')
    expect(voice('po box')).toBe('Po box')
    expect(voice('rattan basket la')).toBe('Rattan basket')
    expect(voice('rattan basket po')).toBe('Rattan basket')
  })
  it('money said with hundred or thousand goes whole', () => {
    expect(voice('cushion one hundred dollars')).toBe('Cushion')
    expect(voice('cushion two thousand dollars')).toBe('Cushion')
    expect(voice('cushion one hundred and twenty dollars')).toBe('Cushion')
    expect(voice('twenty five dollars cushion')).toBe('Cushion')
  })
})

describe('learning a word', () => {
  it('never offers a word over the pad limit (the backend would refuse it)', () => {
    expect(learnCandidate('Supercalifragilisticexpialidocious cushion', config, new Set())).toBeNull()
    expect(learnCandidate('Supercalifragilisticexpialidocious kori', config, new Set())).toBe('kori')
  })
})

describe('second pass (5 Dec): what the first pass broke or missed', () => {
  it('reads a double prime as inches', () => {
    expect(ai('Frame 8″×10″')).toBe('(8x10inch) Frame')
    expect(ai('Tray 10″')).toBe('Tray 10inch')
    expect(ai('Frame 8″ black')).toBe('Frame 8inch black')
    expect(voice('tray 10″')).toBe('Tray 10inch')
    expect(ai('Rug 6′')).toBe('Rug 6ft')
  })
  it('keeps a comma list a list; thousands and decimal commas only where they are plainly that', () => {
    expect(ai('Sizes 100,200,300cm')).toBe('Sizes 100 200 300cm')
    expect(ai('Bowls 300,500,700ml set')).toBe('Bowls 300 500 700ml set')
    expect(ai('Sizes 20,30,40cm')).toBe('Sizes 20 30 40cm')
    expect(ai('Pot 20,24cm set')).toBe('Pot 20 24cm set')
    expect(ai('Plates 8,10inch')).toBe('Plates 8 10inch')
    expect(ai('Power bank 10,000mAh')).toBe('Power bank 10000mAh')
    expect(ai('Price 12,500')).toBe('Price 12500')
    expect(ai('Pot 1,5 L white')).toBe('Pot 1.5L white')
    expect(ai('Rug 1,2 x 1,6 m')).toBe('(1.2x1.6mtr) Rug')
    expect(voice('bowl 1,5 L')).toBe('Bowl 1.5L')
  })
  it('reads "in" as inches only glued to a number or after a size', () => {
    expect(ai('Hooks 6 in a pack')).toBe('Hooks 6 in a pack')
    expect(ai('Bowls 4 in box')).toBe('Bowls 4 in box')
    expect(ai('Organiser 3 in white')).toBe('Organiser 3 in white')
    expect(ai('Set of 3 in gift box')).toBe('Set of 3 in gift box')
    expect(ai('Set of 6 in box')).toBe('Set of 6 in box')
    expect(ai('Bowls 4 in a set')).toBe('Bowls 4 in a set')
    expect(ai('Cushion 2 in pack')).toBe('Cushion 2 in pack')
    expect(ai('Cushion pack of 2 in blue')).toBe('Cushion pack of 2 in blue')
    expect(ai('Frame 8in black')).toBe('Frame 8inch black')
    expect(ai('Frame 5x7 in')).toBe('(5x7inch) Frame')
    expect(ai('2 in 1 mop')).toBe('2 in 1 mop')
  })
  it('writes a measure plainly: no trailing or leading zeros', () => {
    expect(ai('Rug 2.0x3.0m')).toBe('(2x3mtr) Rug')
    expect(ai('Cushion 40.0x40.0cm velvet blue')).toBe('(40x40cm) Cushion velvet blue')
    expect(ai('Cushion 040x040cm')).toBe('(40x40cm) Cushion')
    expect(ai('Bowl 15.50cm')).toBe('Bowl 15.5cm')
    expect(voice('bowl 15.50 cm')).toBe('Bowl 15.5cm')
    expect(ai('Code 007 box')).toBe('Code 007 box')
  })
  it('reads a leading "point" as a decimal', () => {
    expect(voice('bottle point seven five litre', 'A3')).toBe('Bottle 0.75L')
    expect(voice('five point star lamp')).toBe('5 point star lamp')
    expect(voice('cushion point blue')).toBe('Cushion point blue')
  })
  it('keeps X codes whole and a count after a measure a count', () => {
    expect(ai('Model X1 lamp')).toBe('Model X1 lamp')
    expect(ai('Lamp X5')).toBe('Lamp X5')
    expect(ai('X2 Organizer')).toBe('X2 organizer')
    expect(ai('Mug 350ml x2')).toBe('Mug 350ml x2')
    expect(ai('Cushion 40x40cm x2')).toBe('(40x40cm) Cushion x2')
    expect(ai('Bowl 15cm x 4')).toBe('Bowl 15cm x 4')
    expect(ai('Rug 40cm x 40cm')).toBe('(40x40cm) Rug')
  })
  it.each([
    ['a three door mat', 'A3', 'Door mat'],
    ['a three cup holder', 'A3', 'Cup holder'],
    ['a four shelf liner', 'A4', 'Shelf liner'],
    ['a three set of two plus one', 'A3', 'Set of 2 plus one'],
    ['a three set of bowls', 'A3', 'Set of bowls'],
    ['a three sets of bowls', 'A3', 'Set of bowls'],
    ['okay a three set of bowls', 'A3', 'Set of bowls'],
    ['a three set of four bowls', 'A3', 'Set of 4 bowls'],
    ['a three set of two cushion', 'A3', 'Set of 2 cushion'],
    ['a three pair of socks', 'A3', 'Pair of socks'],
    ['a three pair of cushion cover', 'A3', 'Pair of cushion cover'],
    ['a three pack of four cushions', 'A3', 'Pack of 4 cushions'],
    ['a three set cushion', 'A3', 'Seat cushion'],
    ['a three in one mop', 'A3', '3 in one mop'],
  ])('drops the spoken identifier before a name: %s on %s', (said, id, name) => {
    expect(voice(said, id)).toBe(name)
  })
  it.each([
    ['okay la seat cushion velvet blue', '', 'Seat cushion velvet blue'],
    ['ah la cushion blue', '', 'Cushion blue'],
    ['this one la seat cushion velvet blue', '', 'Seat cushion velvet blue'],
    ['next item la seat cushion velvet blue', '', 'Seat cushion velvet blue'],
    ['ok la next one seat cushion velvet blue', '', 'Seat cushion velvet blue'],
    ['ok po basket', '', 'Basket'],
    ['a three la seat cushion velvet blue', 'A3', 'Seat cushion velvet blue'],
    ['A3 la seat cushion', 'A3', 'Seat cushion'],
    ['a three po seat cushion', 'A3', 'Seat cushion'],
    ['seat cushion la velvet blue', '', 'Seat cushion velvet blue'],
    ['the cushion la blue one', '', 'Cushion blue'],
    ['seat cushion blue la', '', 'Seat cushion blue'],
    ['la la land poster', '', 'La la land poster'],
    ['PO box organiser', '', 'PO box organizer'],
    ['po box organiser', '', 'Po box organizer'],
  ])('drops "la" and "po" wherever said: %s', (said, id, name) => {
    expect(voice(said, id)).toBe(name)
  })
  it('takes a price off whole, word before it included, but not "hundred" alone', () => {
    expect(voice('cushion a hundred dollars')).toBe('Cushion')
    expect(voice('basket a thousand dollars')).toBe('Basket')
    expect(voice('cushion at one hundred dollars')).toBe('Cushion')
    expect(voice('cushion for one hundred dollars')).toBe('Cushion')
    expect(voice('cushion for twenty dollars')).toBe('Cushion')
    expect(voice('hundred dollar bill frame')).toBe('Hundred dollar bill frame')
    expect(voice('dollar store basket')).toBe('Dollar store basket')
  })
  it.each([
    ['tea set fifteen ten', { price: '15', stock: 10 }, 'Tea set'],
    ['gift box ten twelve', { price: '10', stock: 12 }, 'Gift box'],
    ['cushion set twenty five four', { price: '25', stock: 4 }, 'Cushion set'],
    ['knife set thirty', { price: '30' }, 'Knife set'],
    ['knife set four', { stock: 4 }, 'Knife set'],
    ['knife set four pcs', { stock: 4 }, 'Knife set'],
    ['socks pair five', { stock: 5 }, 'Socks pair'],
    ['candle holder gold box six', { stock: 6 }, 'Candle holder gold box'],
    ['shoe number four', { stock: 4 }, 'Shoe number'],
    ['bowls set of four', { stock: 4 }, 'Bowls set of 4'],
    ['bowls set of four twenty', { price: '20', stock: 4 }, 'Bowls set of 4'],
  ])('voice end to end: %s with %o is %s', (said, heard, name) => {
    expect(withoutPriceAndStock(voice(said), heard)).toBe(name)
  })
})
