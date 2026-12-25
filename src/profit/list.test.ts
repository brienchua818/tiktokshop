import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseDelimited, readXlsx, readSheetFile, type Grid } from './sheet'
import { findHeader, guessCurrency, guessMapping, guessUnit, matchPainting, priceMy, priceSg, readItems, summarise, toCsv, type MySettings, type SgSettings } from './list'
import { DEFAULT_RATES, setRates, targetPrice, unitCosts, listPrice } from './calc'
import { MY_RATES, myCosts, myListPrice, myNet, type MyInput } from './calc-my'

// The hand-worked figures below use RM3.19 and CN¥5.2 per S$, the rates in force when they were worked (to 21 Dec 2026).
beforeAll(() => setRates({ ...DEFAULT_RATES, cnyPerSgd: 5.2 }))
afterAll(() => setRates(null))

// A small zip writer for the tests: stored (method 0) or deflated (method 8) entries.
async function makeZip(files: Record<string, string>, deflate = false): Promise<Uint8Array> {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text)
    const data = deflate
      ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
      : raw
    const n = enc.encode(name)
    const local = new Uint8Array(30 + n.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(8, deflate ? 8 : 0, true)
    lv.setUint32(18, data.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, n.length, true)
    local.set(n, 30)
    const cd = new Uint8Array(46 + n.length)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(10, deflate ? 8 : 0, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, n.length, true)
    cv.setUint32(42, offset, true)
    cd.set(n, 46)
    parts.push(local, data)
    central.push(cd)
    offset += local.length + data.length
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, central.length, true)
  ev.setUint16(10, central.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  const all = [...parts, ...central, end]
  const out = new Uint8Array(all.reduce((s, a) => s + a.length, 0))
  let p = 0
  for (const a of all) {
    out.set(a, p)
    p += a.length
  }
  return out
}

/** A supplier sheet shaped like the Manu furniture list: two heading rows, sizes in inches, terms under the table. */
const MANU_LIKE: Record<string, string> = {
  'xl/workbook.xml': '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml':
    '<sst><si><t>S,NO</t></si><si><t>DESCRIPTION</t></si><si><t>PRODUCT (In Inches)</t></si><si><t>CARTON SIZE</t></si>' +
    '<si><t>CBM</t></si><si><t>RATE</t></si><si><t>L</t></si><si><t>W</t></si><si><t>H</t></si>' +
    '<si><r><t>Sofa</t></r><r><t xml:space="preserve"> Table</t></r></si><si><t>TERMS AND CONDITION</t></si></sst>',
  'xl/worksheets/sheet1.xml':
    '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Address - somewhere &amp; co</t></is></c></row>' +
    '<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="F3" t="s"><v>3</v></c><c r="I3" t="s"><v>4</v></c><c r="J3" t="s"><v>5</v></c></row>' +
    '<row r="4"><c r="C4" t="s"><v>6</v></c><c r="D4" t="s"><v>7</v></c><c r="E4" t="s"><v>8</v></c><c r="F4" t="s"><v>6</v></c><c r="G4" t="s"><v>7</v></c><c r="H4" t="s"><v>8</v></c></row>' +
    '<row r="5"><c r="A5"><v>1</v></c><c r="B5" t="s"><v>9</v></c><c r="C5"><v>90</v></c><c r="D5"><v>16</v></c><c r="E5"><v>32</v></c><c r="F5"><f>C5+2</f><v>92</v></c><c r="G5"><v>18</v></c><c r="H5"><v>34</v></c><c r="I5"><v>0.907</v></c><c r="J5"><v>136</v></c></row>' +
    '<row r="6"><c r="A6"><v>2</v></c><c r="B6" t="str"><v>Console</v></c><c r="F6"><v>52</v></c><c r="G6"><v>15</v></c><c r="H6"><v>32</v></c><c r="J6"><v>68</v></c></row>' +
    '<row r="8"><c r="A8" t="s"><v>10</v></c></row>' +
    '</sheetData><mergeCells><mergeCell ref="C3:E3"/><mergeCell ref="F3:H3"/><mergeCell ref="A3:A4"/><mergeCell ref="A8:J8"/></mergeCells></worksheet>',
}

describe('reading a list', () => {
  it('splits CSV with quoted commas, and pasted tab-separated cells', () => {
    expect(parseDelimited('Name,Price\n"Vase, tall",12.5\r\n"Say ""hi""",3')).toEqual([
      ['Name', 'Price'],
      ['Vase, tall', '12.5'],
      ['Say "hi"', '3'],
    ])
    expect(parseDelimited('SKU\tCost\nA1\t$4.20\n')).toEqual([
      ['SKU', 'Cost'],
      ['A1', '$4.20'],
    ])
  })

  it('reads an .xlsx sheet, stored or compressed, filling merged headings across their columns', async () => {
    for (const deflate of [false, true]) {
      const grid = await readXlsx(await makeZip(MANU_LIKE, deflate))
      expect(grid[0]![0]).toBe('Address - somewhere & co')
      expect(grid[2]!.slice(0, 10)).toEqual(['S,NO', 'DESCRIPTION', 'PRODUCT (In Inches)', 'PRODUCT (In Inches)', 'PRODUCT (In Inches)', 'CARTON SIZE', 'CARTON SIZE', 'CARTON SIZE', 'CBM', 'RATE'])
      expect(grid[3]![0]).toBe('S,NO') // merged down
      expect(grid[4]![1]).toBe('Sofa Table') // rich text runs joined
      expect(grid[4]![5]).toBe('92') // the cached value, not the formula
      expect(grid[5]![1]).toBe('Console')
    }
  })

  it('tells an old .xls apart and reads CSV by content', async () => {
    await expect(readSheetFile('list.xls', new Uint8Array([0xd0, 0xcf, 0x11]).buffer)).rejects.toThrow('old-xls')
    expect(await readSheetFile('list.csv', new TextEncoder().encode('a,b\n1,2').buffer)).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })
})

describe('finding the columns', () => {
  it('joins the two heading rows, prefers the carton sizes, reads inches and leaves the terms out', async () => {
    const grid = await readXlsx(await makeZip(MANU_LIKE))
    const h = findHeader(grid)!
    expect(h.row).toBe(2)
    expect(h.rows).toBe(2)
    expect(h.labels[5]).toBe('CARTON SIZE L')
    const m = guessMapping(h.labels)
    expect(m).toMatchObject({ name: 1, cost: 9, cbm: 8, l: 5, w: 6, h: 7, price: -1 })
    expect(guessUnit(grid, h, m)).toBe('in')
    const { items, skipped } = readItems(grid, h, m, 'in')
    expect(items.map((i) => i.name)).toEqual(['Sofa Table', 'Console'])
    expect(items[0]!.dims).toEqual([233.68, 45.72, 86.36]) // 92 × 18 × 34 inches in cm
    expect(items[0]!.cost).toBe(136)
    expect(skipped).toBe(1)
  })

  it('reads a plain supplier CSV with a currency in the heading and a selling price', () => {
    const grid: Grid = parseDelimited(
      'Item code,Product name,Unit price (RMB),Carton L (cm),Carton W (cm),Carton H (cm),G.W (kg),Selling price\n' +
        'WA-01,Gold frame 60x60,100,62.5,62.5,6,5,170\n' +
        'WA-02,Gold frame 160x60,160,162.5,62.5,6,9,\n' +
        'Total,,,,,,,',
    )
    const h = findHeader(grid)!
    const m = guessMapping(h.labels)
    expect(m).toMatchObject({ sku: 0, name: 1, cost: 2, l: 3, w: 4, h: 5, kg: 6, price: 7 })
    expect(guessCurrency(grid, h, m)).toBe('CNY')
    expect(guessUnit(grid, h, m)).toBe('cm')
    const { items, skipped } = readItems(grid, h, m, 'cm')
    expect(items).toHaveLength(2)
    expect(skipped).toBe(1)
    expect(items[1]!.price).toBeNull()
  })
})

describe('pricing every row with the one-item maths', () => {
  const sg: SgSettings = { currency: 'USD', delivery: 'bulky', freeDelivery: false, agentFee: true }

  it('gives each Singapore row the same prices as the one-item calculator', async () => {
    const grid = await readXlsx(await makeZip(MANU_LIKE))
    const h = findHeader(grid)!
    const m = guessMapping(h.labels)
    const { items } = readItems(grid, h, m, 'in')
    const r = priceSg(items[0]!, sg)
    const c = unitCosts({ cost: 136, currency: 'USD', cbm: null, kg: null, delivery: 'bulky', dims: [233.68, 45.72, 86.36], freeDelivery: false, agentFee: true })!
    expect(r.cost).toBeCloseTo(c.total, 6)
    expect(r.host).toBe(targetPrice(c.total, false))
    expect(r.aff).toBe(targetPrice(c.total, true))
    expect(r.hostEven).toBe(listPrice(c.total, 0, false))
    expect(r.flags).toEqual([])
    expect(priceSg({ ...items[0]!, cost: null }, sg).flags[0]!.text).toBe('No cost')
    expect(priceSg({ ...items[0]!, dims: [null, null, null], cbm: null }, sg).flags[0]!.text).toMatch(/No size/)
  })

  const myBase: MyInput = {
    cost: 100,
    currency: 'CNY',
    agentFee: true,
    myrPerSgd: 3.19,
    kg: 5,
    dims: [null, null, null],
    zone: 'west',
    freeShipping: false,
    shippingOverride: null,
    freightOverride: null,
    warehouse: null,
    carton: 2,
    returns: null,
    bxp: false,
    agency: null,
    affiliateRate: 0.17,
    importTax: 0.1,
    importDuty: 0,
  }
  const { cost: _c, dims: _d, ...my } = myBase
  void _c
  void _d
  const mySettings: MySettings = my

  it('uses the painting size carton when a Malaysia row matches one, and flags the oversize one', () => {
    const grid = parseDelimited(
      'SKU,Name,Cost,Carton L,Carton W,Carton H,Weight kg,Selling price\nA,Sixty,100,62.5,62.5,6,5,170\nB,Long,160,62.5,162.5,6,9,\nC,Odd,90,50,40,5,,',
    )
    const h = findHeader(grid)!
    const { items } = readItems(grid, h, guessMapping(h.labels), 'cm')
    expect(matchPainting(items[0]!.dims)?.name).toBe('60×60')
    expect(matchPainting(items[1]!.dims)?.name).toBe('160×60') // either way round

    const a = priceMy(items[0]!, mySettings)
    const direct = myCosts({ ...myBase, dims: items[0]!.dims, stock: [61, 61, 4], carton: matchPainting(items[0]!.dims)!.carton })!
    expect(a.cost).toBeCloseTo(direct.fixed, 6)
    expect(a.host).toBe(myListPrice(direct, MY_RATES.target, false))
    // An affiliate type picked on the one-item screen (here 17%, TAP) adds its prices beside ours (20 Dec 2026).
    expect(a.aff).toBe(myListPrice(direct, MY_RATES.target, true))
    expect(a.netAff).toBeCloseTo(myNet(170, direct, true), 6)
    // With no affiliate picked, one price per item (Isis runs every sale): no affiliate figures.
    const none = priceMy(items[0]!, { ...mySettings, affiliateRate: 0 })
    expect([none.aff, none.affEven, none.netAff]).toEqual([null, null, null])
    expect(a.netHost).toBeCloseTo(myNet(170, direct, false), 6)
    expect(a.verdict).toBe(a.netHost! / 170 >= 0.35 ? 'ok' : a.netHost! > 0 ? 'thin' : 'loss')
    const csv = toCsv(h, [a], 'RM', ['Market: Malaysia'], true)
    expect(csv.split('\r\n')[0]).toContain('Break-even (RM),35% price (RM),Net at your price (RM),Margin at your price')
    expect(csv).not.toContain('Affiliate')

    expect(priceMy(items[1]!, mySettings).flags.map((f) => f.text)).toContain('Over TikTok size limit')
    // No preset: the one-item carton figure, and the default weight with a warning.
    const c = priceMy(items[2]!, mySettings)
    expect(c.flags.map((f) => f.text)).toContain('No weight: 5 kg used')
    expect(c.cost).toBeCloseTo(myCosts({ ...myBase, cost: 90, dims: [50, 40, 5] })!.fixed, 6)
  })

  it('counts the verdicts and writes the supplier sheet back with the answers and the settings', () => {
    const grid = parseDelimited('Name,Cost,CBM,Weight kg,Selling price\nCheap,1,0.01,1,19.88\nDear,50,0.02,2,19.88')
    const h = findHeader(grid)!
    const { items } = readItems(grid, h, guessMapping(h.labels), 'cm')
    const results = items.map((i) => priceSg(i, { ...sg, delivery: 'jnt' }))
    const s = summarise(results)
    expect(s).toMatchObject({ items: 2, priced: 2, ok: 1, loss: 1 })
    const csv = toCsv(h, results, 'S$', ['Market: Singapore'])
    const lines = csv.trim().split('\r\n')
    expect(lines[0]!).toMatch(/^Name,Cost,CBM,Weight kg,Selling price,Cost to cover \(S\$\),/)
    expect(lines[1]!.startsWith('Cheap,1,0.01,1,19.88,')).toBe(true)
    expect(lines[2]!).toMatch(/Loses money at your price/)
    expect(lines.slice(-2)).toEqual(['Settings used', 'Market: Singapore'])
  })
})

describe('Malaysian sales tax and duty at import', () => {
  it('charges sales tax on cost plus freight plus duty, and nothing when both are 0', () => {
    const base: MyInput = {
      cost: 100,
      currency: 'CNY',
      agentFee: true,
      myrPerSgd: 3.19,
      kg: 5,
      dims: [null, null, null],
      zone: 'west',
      freeShipping: false,
      shippingOverride: null,
      freightOverride: null,
      warehouse: null,
      carton: null,
      returns: null,
      bxp: false,
      agency: null,
      affiliateRate: 0.17,
    }
    const none = myCosts(base)!
    expect(none.importTax).toBe(0)
    const cif = (100 * 3.19) / 5.2 // agent fee is not part of the customs value
    const taxed = myCosts({ ...base, importTax: 0.1 })!
    expect(taxed.importTax).toBeCloseTo(cif * 0.1, 6)
    expect(taxed.fixed - none.fixed).toBeCloseTo(cif * 0.1, 6)
    const dutied = myCosts({ ...base, importTax: 0.1, importDuty: 0.2, freightOverride: 5 })!
    expect(dutied.importTax).toBeCloseTo((cif + 5) * 0.2 + (cif + 5) * 1.2 * 0.1, 6)
  })
})
