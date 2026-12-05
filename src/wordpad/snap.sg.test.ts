/**
 * The snapper on Singaporean English: what a speech-to-text engine actually
 * hands back when the team speaks a name into the phone the way people talk
 * in Singapore. Singlish sentence particles (lah, leh, lor, meh, hor, sia,
 * mah, ah, "one" as an ender, "can", "can or not", "liddat"), th/t merging
 * ("tree" for three, "tirty" for thirty), dropped final consonants
 * ("cushin", "velve"), non-rhotic endings ("coasta", "organisa"), letters said
 * as names ("el" for L, "ex el" for XL), and Malay / Hokkien / Mandarin nouns
 * that are the product itself and must be kept as said.
 *
 * Each expected name is what the team would write (skus.json conventions:
 * size first in brackets, units glued to the count, sentence case, the
 * word list's own spellings). It is decided from the team format, not from
 * what the code does today. Identifier A3 throughout (budget 50 - 3 - 1 = 46).
 */
import { describe, it, expect } from 'vitest'
import { defaultConfig } from './logic'
import { snapSpoken } from './snap'

const config = defaultConfig()
const snap = (s: string) => snapSpoken(s, { config, identifier: 'A3' }).name

describe('snapSpoken: Singaporean English', () => {
  const cases: [string, string][] = [
    // Particles at the end: lah / leh / lor / meh / hor / sia / mah
    ['forty by forty cushion lah', '(40x40cm) Cushion'],
    ['brass lamp leh', 'Brass lamp'],
    ['rattan basket lor', 'Rattan basket'],
    ['marble coaster meh', 'Marble coaster'],
    ['copper tray hor', 'Copper tray'],
    ['velvet cushion pink sia', 'Velvet cushion pink'],
    ['jute rug mah', 'Jute rug'],
    ['floral cushion lor', 'Floral cushion'],
    ['two seventy by two twenty quilt cover turquoise lah', '(270x220cm) Quilt cover turquoise'],
    ['forty by forty by ten pouf leather brown lah', '(40x40x10cm) Pouf leather brown'],
    ['mango wood chopping board lah', 'Mango wood chopping board'],
    ['sheesham side table hor', 'Sheesham side table'],

    // "ah" as a pause, at the start and in the middle
    ['ah velvet cushion pink', 'Velvet cushion pink'],
    ['cushion ah velvet ah blue', 'Cushion velvet blue'],
    ['eh this one forty by forty seat cushion velvet blue ah', '(40x40cm) Seat cushion velvet blue'],

    // "one" as the Singlish sentence-ender
    ['the blue one', 'Blue'],
    ['seat cushion velvet blue one', 'Seat cushion velvet blue'],
    ['got free gift one', 'Free gift'],
    ['cushion velvet brand new one lor', 'Cushion velvet brand new'],
    ['eh this one ah forty by forty velvet cushion blue colour one', '(40x40cm) Velvet cushion blue'],

    // "can", "can do", "can or not", "liddat", "abit"
    ['seat cushion velvet blue can do free gift', 'Seat cushion velvet blue free gift'],
    ['cushion velvet blue can or not', 'Cushion velvet blue'],
    ['cushion blue can', 'Cushion blue'],
    ['storage box grey liddat', 'Storage box grey'],
    ['storage box grey like that', 'Storage box grey'],
    ['basket rattan abit small', 'Basket rattan small'],
    ['basket rattan a bit small', 'Basket rattan small'],

    // Framing said before the item
    ['got two piece coaster marble', '2pcs Coaster marble'],
    ['this one forty by forty cushion cotton white', '(40x40cm) Cushion cotton white'],
    ['ok next one rattan tray round', 'Rattan tray round'],
    ['ok next one', ''],
    ['same same but pink', 'Pink'],
    ['den next one is rattan tray', 'Rattan tray'],
    ['dis one brass lamp', 'Brass lamp'],
    ['dat one copper tray', 'Copper tray'],
    ['wah brass lamp gold', 'Brass lamp gold'],
    ['aiyah rattan basket large', 'Rattan basket large'],

    // Counts: "piece" with no s, "one set", "tree" for three
    ['two piece coaster marble', '2pcs Coaster marble'],
    ['two piece knife set', '2pcs Knife set'],
    ['tree piece knife set', '3pcs Knife set'],
    ['tree piece coaster marble', '3pcs Coaster marble'],
    ['one set six piece coaster marble', '6pcs Coaster marble'],
    ['one set of four bowl ceramic', 'Set of 4 bowl ceramic'],
    ['set of tree bowl ceramic white', 'Set of 3 bowl ceramic white'],
    ['set of six kori plate lah', 'Set of 6 kori plate'],
    ['bundle of two cushion', 'Bundle of 2 cushion'],

    // th/t merging and other number mishearings in sizes and volumes
    ['fo-ty by fo-ty cushion', '(40x40cm) Cushion'],
    ['foty by foty seat cushion velvet blue', '(40x40cm) Seat cushion velvet blue'],
    ['fotty five by fotty five cushion with insert mustard', '(45x45cm) Cushion with insert mustard'],
    ['tirty by fifty cushion', '(30x50cm) Cushion'],
    ['tirty five litre storage box', '35L Storage box'],
    ['fifty by fifty cushion wif insert', '(50x50cm) Cushion with insert'],

    // Units the Singapore way: "sentimetre", "centi", "el" for L
    ['sixty by ninety sentimetre jute rug', '(60x90cm) Jute rug'],
    ['forty centi by forty centi cushion', '(40x40cm) Cushion'],
    ['sixty by sixty centi jute rug', '(60x60cm) Jute rug'],
    ['thirty five el storage box grey', '35L Storage box grey'],
    ['ten el storage box', '10L Storage box'],
    ['basket rattan ex el', 'Basket rattan XL'],

    // Dropped final consonants and non-rhotic endings
    ['cushin cotton white', 'Cushion cotton white'],
    ['velve cushion blue', 'Velvet cushion blue'],
    ['seat cushin velve blue', 'Seat cushion velvet blue'],
    ['marble coasta', 'Marble coaster'],
    ['rattan organisa', 'Rattan organizer'],
    ['mango wood chopping bod', 'Mango wood chopping board'],
    ['cass iron pot', 'Cast iron pot'],
    ['poof leather brown', 'Pouf leather brown'],

    // "colour" after the colour: the team writes the colour alone
    ['storage box grey colour', 'Storage box grey'],

    // Spoken identifier: "A3" heard as "a tree"
    ['a tree forty by forty seat cushion', '(40x40cm) Seat cushion'],
    ['A3 forty by forty cushion lah', '(40x40cm) Cushion'],

    // Malay / Hokkien / Mandarin nouns: the product, kept as said
    ['sarong batik cotton lah', 'Sarong batik cotton'],
    ['batik table cloth', 'Batik table cloth'],
    ['cushion velvet kopi colour', 'Cushion velvet kopi colour'],
    ['tingkat enamel three tier', 'Tingkat enamel 3 tier'],
    ['kueh tray brass', 'Kueh tray brass'],
    ['angpao packet gold', 'Angpao packet gold'],
    ['pandan green cushion', 'Pandan green cushion'],
    ['kebaya cotton floral', 'Kebaya cotton floral'],
    ['peranakan plate ceramic', 'Peranakan plate ceramic'],
    ['kopitiam cup white', 'Kopitiam cup white'],

    // Must not damage: real words that look like fillers or near pad words
    ['one seater sofa rattan', '1 seater sofa rattan'],
    ['three seater sofa', '3 seater sofa'],
    ['all in one storage rack', 'All in one storage rack'],
    ['lahore cotton bedsheet', 'Lahore cotton bedsheet'],
    ['canvas bag', 'Canvas bag'],
    ['watering can copper', 'Watering can copper'],
    ['tree pattern cushion', 'Tree pattern cushion'],
    ['horn bowl', 'Horn bowl'],
    ['tick cotton rug', 'Tick cotton rug'],
  ]

  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => {
      expect(snap(input)).toBe(expected)
    })
  }

  it('has at least 60 cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(60)
  })

  it('never bends a code-switch noun onto a pad word', () => {
    for (const w of ['kopi', 'batik', 'sarong', 'tingkat', 'kueh', 'angpao', 'pandan', 'kebaya']) {
      const r = snapSpoken(`${w} cushion`, { config, identifier: 'A3' })
      expect(r.snapped.map((s) => s.from)).not.toContain(w)
    }
  })
})
