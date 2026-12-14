/**
 * Reads a supplier's SKU list into plain rows of text: an Excel file (.xlsx),
 * a CSV, or cells copied from Google Sheets or Excel and pasted (tab
 * separated).
 *
 * Brien, 13 Dec 2026: "Can I upload a list and it reads and outputs all in a
 * meaningful way." No library: an .xlsx file is a zip of XML files, and the
 * browser's own DecompressionStream unzips it, so nothing new is installed and
 * nothing leaves the phone. Only the first sheet is read, values as last
 * calculated by Excel (formulas are not re-run), pictures are ignored.
 */

export type Grid = string[][]

/** Splits CSV or tab-separated text into rows, honouring "quoted, cells". */
export function parseDelimited(text: string): Grid {
  const src = text.replace(/^﻿/, '')
  const firstLine = src.split(/\r?\n/, 1)[0] ?? ''
  const count = (ch: string) => firstLine.split(ch).length - 1
  const sep = count('\t') > 0 ? '\t' : count(';') > count(',') ? ';' : ','
  const rows: Grid = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"' && cell === '') quoted = true
    else if (c === sep) {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.map((r) => r.map((v) => v.trim()))
}

/** Column letters to a 0-based index: A → 0, Z → 25, AA → 26. */
export function colIndex(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return XML_ENTITIES[e] ?? m
  })
}

/** The text of every <t> inside an XML fragment, joined (rich text comes in runs). */
function textOf(xml: string): string {
  let out = ''
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1]
  return unescapeXml(out)
}

type ZipEntry = { name: string; method: number; size: number; offset: number }

function zipEntries(buf: Uint8Array): ZipEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  // End of central directory: signature 0x06054b50, searched from the end (a comment may follow it).
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a zip')
  const total = view.getUint16(eocd + 10, true)
  let p = view.getUint32(eocd + 16, true)
  const dec = new TextDecoder()
  const out: ZipEntry[] = []
  for (let n = 0; n < total; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('bad zip directory')
    const method = view.getUint16(p + 10, true)
    const size = view.getUint32(p + 20, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const local = view.getUint32(p + 42, true)
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen))
    // The data starts after the local header, whose own name and extra lengths can differ.
    const lName = view.getUint16(local + 26, true)
    const lExtra = view.getUint16(local + 28, true)
    out.push({ name, method, size, offset: local + 30 + lName + lExtra })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function zipText(buf: Uint8Array, entries: ZipEntry[], name: string): Promise<string | null> {
  const e = entries.find((x) => x.name === name)
  if (!e) return null
  const raw = buf.subarray(e.offset, e.offset + e.size)
  const bytes = e.method === 0 ? raw : e.method === 8 ? await inflate(raw) : null
  if (!bytes) throw new Error('unsupported zip compression')
  return new TextDecoder().decode(bytes)
}

/**
 * The first sheet of an .xlsx workbook as rows of text. Merged cells are
 * filled across their range, so a heading such as "CARTON SIZE" over L, W and
 * H reaches all three columns.
 */
export async function readXlsx(file: ArrayBuffer | Uint8Array): Promise<Grid> {
  const buf = file instanceof Uint8Array ? file : new Uint8Array(file)
  const entries = zipEntries(buf)
  const shared: string[] = []
  const ss = await zipText(buf, entries, 'xl/sharedStrings.xml')
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1] ?? ''))

  // The first sheet in the workbook's own order, through its relationship id.
  let sheetPath = 'xl/worksheets/sheet1.xml'
  const wb = await zipText(buf, entries, 'xl/workbook.xml')
  const rels = await zipText(buf, entries, 'xl/_rels/workbook.xml.rels')
  const rid = wb?.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1]
  if (rid && rels) {
    const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${rid}"`))
    const target = rel?.match(/Target="([^"]+)"/)?.[1]
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
  }
  const sheet = await zipText(buf, entries, sheetPath)
  if (!sheet) throw new Error('no worksheet')

  const grid: Grid = []
  for (const rm of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number((rm[1] ?? '').match(/\br="(\d+)"/)?.[1] ?? grid.length + 1) - 1
    const row: string[] = (grid[r] = grid[r] ?? [])
    let next = 0
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] ?? ''
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1]
      const c = ref ? colIndex(ref) : next
      next = c + 1
      const type = attrs.match(/\bt="(\w+)"/)?.[1]
      const inner = cm[2] ?? ''
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1]
      let value = ''
      if (type === 's') value = v != null ? (shared[Number(v)] ?? '') : ''
      else if (type === 'inlineStr') value = textOf(inner)
      else if (type === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : ''
      else if (v != null) value = unescapeXml(v)
      row[c] = value.trim()
    }
  }
  for (let r = 0; r < grid.length; r++) {
    const row = (grid[r] = grid[r] ?? [])
    for (let c = 0; c < row.length; c++) row[c] = row[c] ?? ''
  }
  for (const m of sheet.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const [c1, r1, c2, r2] = [colIndex(m[1] ?? 'A'), Number(m[2]) - 1, colIndex(m[3] ?? 'A'), Number(m[4]) - 1]
    const v = grid[r1]?.[c1] ?? ''
    if (!v) continue
    for (let r = r1; r <= r2; r++) {
      const row = (grid[r] = grid[r] ?? [])
      for (let c = c1; c <= c2; c++) if (!row[c]) row[c] = v
    }
  }
  return grid
}

/** Any supported file, by its name and first bytes. */
export async function readSheetFile(name: string, data: ArrayBuffer): Promise<Grid> {
  const bytes = new Uint8Array(data)
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b
  if (isZip) return readXlsx(bytes)
  if (/\.xls$/i.test(name) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw new Error('old-xls')
  return parseDelimited(new TextDecoder().decode(bytes))
}
