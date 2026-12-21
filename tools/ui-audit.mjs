/**
 * Every control on every screen, in a real browser.
 *
 * Brien's requirement, verbatim: "ensure you check all the buttons and no dead
 * links". Unit tests cannot see a button that renders but goes nowhere, or a
 * link whose href is `#`, or a control that ends up 30 px tall on a phone. So
 * this walks the built app across the device classes it is used on, enumerates
 * every button, link and select, and asserts the things that would ship broken:
 *
 *   dead        a link with no href, `#`, or `javascript:`
 *   unnamed     a control with no accessible name — unreachable by voice or
 *               screen reader, and unlabelled in a screenshot
 *   small       under 44x44 on a touch screen (Apple's floor; Material's is 48)
 *   overlap     two controls drawn on top of each other, so both are unreadable
 *   spill       text wider than its own box with nothing clipping it, so it
 *               paints over its neighbour
 *   overflow    the page scrolls sideways, or something escapes the right edge
 *   dead        clicking a control produces no request, no navigation and no
 *               visible change, so it looks live and is not
 *   crash       clicking a control throws, or logs an error
 *   version     the build's version label is missing, wrong, cut off, off
 *               the top of the screen, or drawn over a control or text
 *
 * It clicks everything that is safe to click. Anything that would spend money,
 * push to TikTok or delete a variation is named in DESTRUCTIVE and checked for
 * shape only — an audit that lists 200 products on a live shop is not an audit.
 *
 *   node tools/ui-audit.mjs           every device
 *   node tools/ui-audit.mjs --shots   and write screenshots to dist/ui-audit
 *   node tools/ui-audit.mjs --rotation-only   only the iPad rotation check
 *   AUDIT_PORT=4179 node tools/ui-audit.mjs   serve on another port (default 4178)
 *   AUDIT_ONLY=repeat node tools/ui-audit.mjs  only the "Same" name check
 *   AUDIT_ONLY=cny node tools/ui-audit.mjs     only the CNY cost currency check (CNY_SHOTS=<dir> for screenshots)
 *   AUDIT_ONLY=rates node tools/ui-audit.mjs   only the Profit tab's rates line (RATES_SHOTS=<dir> for screenshots)
 *   AUDIT_ONLY=factory node tools/ui-audit.mjs only the Export by factory chips and progress
 *   AUDIT_ONLY=trips node tools/ui-audit.mjs   only Factories & trips, the letter editor, Set active and the listing factory chips (TRIPS_SHOTS=<dir> for screenshots)
 *   AUDIT_ONLY=guard node tools/ui-audit.mjs   only the cost currency question and mixed-currency warning (GUARD_SHOTS=<dir>)
 *   AUDIT_ONLY=paste node tools/ui-audit.mjs   only the paste into text boxes check (PASTE_SHOTS=<dir>)
 *   AUDIT_ONLY=listorder node tools/ui-audit.mjs  only the list's Select/Undo/Arrange/sort walk (LISTORDER_SHOTS=<dir>)
 *   AUDIT_ONLY=listing-prevfill node tools/ui-audit.mjs  only "use previous" on price, stock and cost (PREVFILL_SHOTS=<dir>)
 *   AUDIT_ONLY=moved node tools/ui-audit.mjs   only the old address's "we moved" banner and hand-over (MOVED_SHOTS=<dir>)
 *   AUDIT_ONLY=profit-list node tools/ui-audit.mjs  only the Profit tab's Whole list: target labels follow the sheet, fit at 320/393 (PLIST_SHOTS=<dir>)
 *   AUDIT_ONLY=my node tools/ui-audit.mjs      only the Malaysia Profit tab: T1, typed price, every control, Adjust rates (MY_SHOTS=<dir>)
 */
import { chromium } from 'playwright'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { doubleTapZoomable } from './double-tap-zoom.mjs'

const SHOTS = process.argv.includes('--shots')
const ROTATION_ONLY = process.argv.includes('--rotation-only')
// AUDIT_ONLY=<screen id>: sweep that one screen, for checking a fix quickly.
const ONLY = process.env.AUDIT_ONLY || ''
const OUT = new URL('../dist/ui-audit', import.meta.url).pathname
if (SHOTS) fs.mkdirSync(OUT, { recursive: true })

const DIST = new URL('../dist', import.meta.url).pathname
/**
 * The word pad's one switch (src/wordpad/flag.ts), read from the source the
 * build was made from. Off, its screens are not swept, and the Studio screens
 * that had it are checked to have none of it.
 */
const WORDPAD_ON = /WORDPAD_ON\s*(?::\s*boolean\s*)?=\s*true\b/.test(
  fs.readFileSync(new URL('../src/wordpad/flag.ts', import.meta.url), 'utf8'),
)
/**
 * The version every screen must show (Brien, 6 Dec), as the build wrote it.
 * Under 400 px the header shows the compact form, the time without the commit.
 */
const VERSION = JSON.parse(fs.readFileSync(path.join(DIST, 'version.json'), 'utf8'))
const VERSION_COMPACT = VERSION.label.slice(1, VERSION.label.lastIndexOf(' · '))
const versionWanted = (width) => (width >= 400 ? VERSION.label : VERSION_COMPACT)

/**
 * The Ads tab's switch (src/ads/flag.ts). On, its screens are swept in Studio
 * as an admin; Classic is checked to have no trace of it either way.
 */
const ADS_ON = /ADS_ON\s*(?::\s*boolean\s*)?=\s*true\b/.test(
  fs.readFileSync(new URL('../src/ads/flag.ts', import.meta.url), 'utf8'),
)
const TYPES = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.json':'application/json', '.webmanifest':'application/manifest+json', '.png':'image/png' }

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0]
  let file = path.join(DIST, url === '/' ? 'index.html' : url)
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html')
  res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream')
  res.end(fs.readFileSync(file))
})
// AUDIT_PORT (or UI_AUDIT_PORT): another port, so two worktrees can audit at once.
const PORT = Number(process.env.AUDIT_PORT || process.env.UI_AUDIT_PORT) || 4178
await new Promise((r) => server.listen(PORT, r))

/** A session token the app will accept: base64url payload, 12 hours out. */
const session = (() => {
  const body = Buffer.from(JSON.stringify({ e: 'brienchua@sheldonglobal.com', n: 'Brien Chua', x: Date.now() + 12 * 3600_000 })).toString('base64url')
  return `${body}.stub`
})()

const LINKS = {
  sheet: 'https://docs.google.com/spreadsheets/d/SHEET/edit',
  log: 'https://docs.google.com/spreadsheets/d/SHEET/edit#gid=0',
  exports: 'https://drive.google.com/drive/folders/EXPORTS',
  photos: 'https://drive.google.com/drive/folders/PHOTOS',
  root: 'https://drive.google.com/drive/folders/ROOT',
}

const variant = (over = {}) => ({
  identifier: 'A1', variant: 'A1 Ceramic Serving Bowl', price: '18.90', status: 'pushed',
  external: false, tiktok_sku_id: '9001', image_url: '', created_at: '2026-09-07T01:00:00Z',
  created_by: 'Brien Chua', on_tiktok: true, under_review: false, unaccounted: false,
  removed: false, stock_set: 50, stock_available: 48, sold: 2, cancelled: 0,
  // The cost on record (6 Dec: editable after listing), so the stock sheet
  // draws its cost editor and the audit reaches it.
  cost: '4.20', cost_currency: 'SGD', ...over,
})

/**
 * Factory trips (docs/factory-trips.md): eight factories, India active with
 * its sixteen letters, China as a Draft, one conflict. Made-up listing ids.
 */
const TRIP_FACTORIES = ['Malani', 'Samarth', 'Natural Fibres', 'Arawali', 'KhatriTex', 'Natural Fibres + Marble Supplier', 'Jodhpur Furniture Supplier', 'Door Knob']
  .map((name, i) => ({ factory_id: `F00${i + 1}`, name, pickup: i % 3 === 0 ? `${name} pickup` : '', address: '', contact: '', phone: '', active: i !== 6, notes: '', locked_count: 3 + i }))
const tripLetter = (letter, i) => ({ letter, factory_id: `F00${i + 1}`, factory: TRIP_FACTORIES[i].name, active: TRIP_FACTORIES[i].active })
const TRIPS = {
  source: 'truth', migrated: true, why: '', sheet_url: 'https://docs.google.com/spreadsheets/d/FACTORIES/edit', migration_trip: 'India Dec 2026',
  view: { fingerprint_ok: true, last_written: '2026-12-09T10:00:00.000Z' }, warnings: [],
  active_trip_id: 'T001',
  factories: TRIP_FACTORIES,
  trips: [
    { trip_id: 'T001', name: 'India Dec 2026', status: 'Active', activated_at: '2026-12-01T02:00:00.000Z', activated_by: 'Brien Chua', closed_at: '', notes: '', version: 'v1', locked_count: 214, pinned_count: 3,
      letters: [['A', 0], ['AA', 0], ['B', 1], ['C', 2], ['D', 2], ['Q', 2], ['E', 3], ['G', 3], ['M', 3], ['N', 4], ['O', 4], ['OA', 4], ['F', 5], ['J', 6], ['P', 6], ['K', 7]].map(([l, i]) => tripLetter(l, i)) },
    { trip_id: 'T002', name: 'China Dec 2026', status: 'Draft', activated_at: '', activated_by: '', closed_at: '', notes: '', version: 'v2', locked_count: 0, pinned_count: 0,
      letters: [tripLetter('A', 1), tripLetter('B', 2), tripLetter('C', 5)] },
  ],
  conflicts: [
    { listing_id: '1734903629786286062', title: '(B) HOUZE x Table Matters - I12 Clearance Sale', factory_id: 'F006', factory: 'Natural Fibres + Marble Supplier', trip: 'India Dec 2026', letter: 'F', says_factory_id: 'F002', says_factory: 'Samarth', says_letter: 'B', source: 'title' },
  ],
  // Pinned to India without its letter: Unassigned until Z is added to India (3.3).
  waiting: [
    { listing_id: '1734900000000000014', title: '(Z) Bowl with an unknown letter', letter: 'Z', trip_id: 'T001', trip: 'India Dec 2026', pinned_at: '2026-12-09T10:00:00.000Z', reason: 'letter_not_in_trip:Z@India Dec 2026' },
  ],
  // A letter re-pointed on the Factories sheet, waiting for an admin (5.3).
  sheet_letters: [
    { trip_id: 'T001', trip: 'India Dec 2026', letter: 'F', from_factory_id: 'F006', from_factory: 'Natural Fibres + Marble Supplier', to_factory: 'Jodhpur Furniture Supplier', remove: false, seen_at: '2026-12-09T10:00:00.000Z' },
    // A NEW letter held back: a closed trip maps it to the same factory (second review, 9 Dec).
    { trip_id: 'T001', trip: 'India Dec 2026', letter: 'OA', from_factory_id: '', from_factory: '', to_factory: 'Natural Fibres + Marble Supplier', remove: false, added: true, seen_on: 'China Nov 2026 (closed)', seen_at: '2026-12-09T10:00:00.000Z' },
  ],
}
const LISTING_FACTORY = {
  listing_id: '1734903629786286062', state: 'locked', factory_id: 'F006', factory: 'Natural Fibres + Marble Supplier', trip_id: 'T001', trip: 'India Dec 2026',
  letter: 'F', source: 'migration', locked_at: '2026-12-09T10:00:00.000Z', by: 'Brien Chua', via: 'lock', unassigned_reason: '',
  conflict: { letter: 'B', says_factory_id: 'F002', says_factory: 'Samarth', source: 'title' },
  history: [{ factory_id: 'F006', factory: 'Natural Fibres + Marble Supplier', trip: 'India Dec 2026', letter: 'F', source: 'migration', locked_at: '2026-12-09T10:00:00.000Z', by: 'Brien Chua', note: '' }],
}

/** The backend, as far as the app can tell. Keyed by `?action=`. */
/**
 * A window's totals as the backend sends them (summary.totals, Orders.gs
 * addLine_), built in whole cents so gross minus every bucket is exactly net:
 * realistic shares of gross for cancelled (part never paid), refunded, return
 * pending, on hold and unknown. Used by the sweep's fixture and by the
 * net-sales check's magnitudes.
 */
function totalsFor(net, netUnits) {
  const n = Math.round(net * 100)
  const gross = Math.round(n / 0.866)
  const share = (f) => Math.round(gross * f)
  const c = { cancelled: share(0.073), unpaid: share(0.009), refunded: share(0.036), at_risk: share(0.015), held: share(0.008) }
  const unknown = gross - n - c.cancelled - c.refunded - c.at_risk - c.held
  const u = (f) => Math.round(netUnits * f)
  const units = { cancelled: u(0.085), unpaid: u(0.011), refunded: u(0.04), at_risk: u(0.017), held: u(0.008), unknown: u(0.004) }
  const ordered = netUnits + units.cancelled + units.refunded + units.at_risk + units.held + units.unknown
  return {
    ordered_units: ordered, ordered_value: gross / 100,
    sold_units: netUnits, sold_value: n / 100,
    cancelled_units: units.cancelled, cancelled_value: c.cancelled / 100,
    unpaid_units: units.unpaid, unpaid_value: c.unpaid / 100,
    refunded_units: units.refunded, refunded_value: c.refunded / 100,
    at_risk_units: units.at_risk, at_risk_value: c.at_risk / 100,
    held_units: units.held, held_value: c.held / 100,
    unknown_units: units.unknown, unknown_value: unknown / 100,
  }
}

const REPLIES = {
  ping: { ok: true, time: '2026-09-07T04:00:00Z' },
  whoami: {
    email: 'brienchua@sheldonglobal.com', name: 'Brien Chua', role: 'admin',
    approved: true, admin: true, session_token: session,
    session_expires_at: new Date(Date.now() + 12 * 3600_000).toISOString(), links: LINKS,
  },
  shops: [
    { shop_id: 'HZ', brand: 'HOUZE', tiktok_handle: '@houze.com.sg', entity: 'Sheldon Global Pte Ltd', shop_cipher: 'c', authorised: true, daily_listing_cap: 1000, listings_used_today: 12 },
    { shop_id: 'TM', brand: 'Table Matters', tiktok_handle: '@tablematterssg', entity: 'Audrey Global Pte Ltd', shop_cipher: 'c', authorised: true, daily_listing_cap: 1000, listings_used_today: 0 },
  ],
  listings: [
    { listing_id: '1734903629786286062', shop_id: 'HZ', brand: 'HOUZE', product_name: 'HOUZE x Table Matters - I12 Clearance Sale', supplier: 'Katrin BJ', created_at: '2026-09-06T06:43:29Z' },
    { listing_id: '1734901671510509550', shop_id: 'HZ', brand: 'HOUZE', product_name: 'Table Matters - Assorted 7-inch Ramen Bowl', supplier: null, created_at: '2026-09-04T02:00:00Z' },
    // Taken off the list (29 Nov), so the Removed section and Put back are audited too.
    { listing_id: '1734900000000000001', shop_id: 'HZ', brand: 'HOUZE', product_name: 'HOUZE @ HomeTeamNS Khatib Live Stream', supplier: null, created_at: '2026-09-01T02:00:00Z', hidden_at: '2026-11-29T02:00:00Z', hidden_by: 'Judy' },
    // Factory letters (9 Dec), so the sort, the selection and Arrange have a
    // list worth sorting: (A) < (B2) < (B10) by letter, and a long name that
    // must wrap rather than spill. The order is each phone's own (localStorage).
    { listing_id: '1734900000000000010', shop_id: 'HZ', brand: 'HOUZE', product_name: '(B10) Brass door knobs and cabinet pulls, antique finish, assorted', supplier: 'Arawali', created_at: '2026-08-20T02:00:00Z' },
    { listing_id: '1734900000000000011', shop_id: 'HZ', brand: 'HOUZE', product_name: '(B2) Marble tableware', supplier: null, created_at: '2026-08-21T02:00:00Z' },
    { listing_id: '1734900000000000012', shop_id: 'HZ', brand: 'HOUZE', product_name: '(A) Rattan baskets', supplier: 'Natural Fibres', created_at: '2026-08-22T02:00:00Z' },
  ],
  // TikTok's current names and stock (9 Dec, "Low stock"): the names as saved.
  listingNames: {
    names: [],
    stock: [
      { listing_id: '1734903629786286062', left: 120, variations: 12, low: 1, out: 0 },
      { listing_id: '1734901671510509550', left: 3, variations: 3, low: 2, out: 1 },
      { listing_id: '1734900000000000010', left: 40, variations: 20, low: 9, out: 4 },
    ],
    stock_low_at: 2,
    checked_at: '2026-09-07T04:00:00Z',
  },
  // Hide several (9 Dec): every id asked for, hidden now. See replyFor.
  hideListings: (body) => ({
    results: String(body.listing_ids || '').split(',').filter(Boolean).map((id) => ({
      listing_id: id, ok: true, hidden_at: body.hidden === 'false' ? '' : '2026-12-09T03:00:00Z', hidden_by: body.hidden === 'false' ? '' : 'Brien',
    })),
    changed: String(body.listing_ids || '').split(',').filter(Boolean).length,
    failed: 0,
  }),
  skus: [{ seller_sku: 'A1', title: 'Ceramic Serving Bowl White Glaze' }],
  allowance: { used: 88, cap: 1000, remaining: 912, tracked: true },
  listingState: {
    listing_id: '1734903629786286062', title: 'HOUZE x Table Matters - I12 Clearance Sale',
    product_status: 'ACTIVATE', audit_reasons: [], variations_on_tiktok: 3, max_skus: 100, removed_count: 1, cost_supported: true, cost_currencies: ['SGD', 'USD', 'CNY'],
    checked_at: new Date().toISOString(),
    variants: [
      variant(),
      variant({ identifier: 'L11', variant: 'L11 Chrome Trolley', tiktok_sku_id: '9002', created_by: 'Judy', created_at: '2026-09-07T05:50:00Z' }),
      variant({ identifier: '', variant: 'Diatomite Absorbent Mat', external: true, tiktok_sku_id: '9003', created_at: '', created_by: '', stock_set: null, sold: null }),
      // Sold out, so the red label renders and gets audited.
      variant({ identifier: 'L12', variant: 'L12 Rattan Basket Large', tiktok_sku_id: '9004', created_by: 'Liz Liu', created_at: '2026-09-07T05:55:00Z', stock_set: 2, stock_available: 0, sold: 2 }),
      // Stock raised in Seller Center beyond what the app listed. Brien's B15:
      // this used to render "11 left of 1".
      // No cost typed when it was listed: the cost the editor exists to add.
      variant({ identifier: 'B15', variant: 'B15 Showroom Floor Lamp', tiktok_sku_id: '9006', created_by: 'Brien Chua', created_at: '2026-09-08T00:30:00Z', stock_set: 1, stock_available: 11, sold: 0, cancelled: 0, cost: '', cost_currency: '' }),
      // Removed, so the second tab exists and its button is clicked.
      variant({ identifier: 'B1', variant: 'B1 Oval Storage Ottoman', tiktok_sku_id: '9005', created_by: 'Liz Liu', created_at: '2026-09-07T00:30:00Z', on_tiktok: false, removed: true, stock_available: 0, sold: null }),
    ],
  },
  orderSummary: {
    from: '2026-09-04 00:00', to: '2026-09-07 23:59', total_orders: 50, total_units: 59, total_revenue: 2394.05,
    // Gross to net (6 Dec), so the sweep draws and clicks the breakdown too.
    totals: totalsFor(2394.05, 59),
    listings: [
      // Each in a factory (9 Dec), so the factory chips and their export are
      // drawn and clicked: the longest real name, and one Unassigned.
      { listing_id: '1734903629786286062', product_name: 'HOUZE x Table Matters - I12 Clearance Sale', order_count: 43, units: 50, unsold_units: 7, revenue: 2114.75, ordered_value: 2412.45, latest_order_sgt: '2026-09-04 14:48', factory: 'Natural Fibres + Marble Supplier', factory_via: 'prefix',
        // Where the 7 cancelled were (10 Dec): five SKUs, so a phone shows "+2 more".
        cancelled_skus: [['F20', 2], ['F38', 2], ['F44', 1], ['F51', 1], ['F60', 1]] },
      { listing_id: '1734901671510509550', product_name: 'Table Matters - Assorted 7-inch Ramen Bowl', order_count: 1, units: 1, unsold_units: 0, revenue: 9.79, latest_order_sgt: '2026-09-04 15:22', factory: 'Unassigned', factory_via: '' },
    ],
    factories: { names: ['Malani', 'Natural Fibres + Marble Supplier'], source: 'sheet', sheet_url: 'https://docs.google.com/spreadsheets/d/FACTORIES/edit' },
  },
  listingOrders: {
    listing_id: '1734903629786286062', from: '2026-09-04 00:00', to: '2026-09-07 23:59',
    order_count: 43, total_units: 50, total_revenue: 2114.75,
    // The per-SKU summary (9 Dec): a USD cost, a CNY cost, none typed, and
    // cancelled, refunded and awaiting-payment units, so every column and the
    // "no cost" and "pending" states are drawn. Invented figures.
    variations: [
      { sku_id: '1', key: '1', seller_sku: 'F20', variation: 'F20-Segretto cast iron RED', sku_image: '', units: 8, unsold_units: 2, revenue: 696, price: '87',
        ordered_units: 12, ordered_value: 1044, sold_units: 8, sold_value: 696, cancelled_units: 2, cancelled_value: 174, unpaid_units: 1, unpaid_value: 87,
        refunded_units: 1, refunded_value: 87, at_risk_units: 1, at_risk_value: 87, held_units: 0, held_value: 0, unknown_units: 0, unknown_value: 0,
        sold_prices: [[87, 8]], unit_cost: 24.5, unit_cost_currency: 'USD' },
      { sku_id: '2', key: '2', seller_sku: 'F21', variation: 'F21-Segretto cast iron Marble White with lid, extra large', sku_image: '', units: 30, unsold_units: 0, revenue: 1258.75, price: '42',
        ordered_units: 30, ordered_value: 1258.75, sold_units: 30, sold_value: 1258.75, cancelled_units: 0, cancelled_value: 0, unpaid_units: 0, unpaid_value: 0,
        refunded_units: 0, refunded_value: 0, at_risk_units: 0, at_risk_value: 0, held_units: 0, held_value: 0, unknown_units: 0, unknown_value: 0,
        sold_prices: [[39.88, 10], [42.88, 20]], unit_cost: 61.6, unit_cost_currency: 'CNY' },
      { sku_id: '3', key: '3', seller_sku: 'F22', variation: 'F22-Trivet', sku_image: '', units: 12, unsold_units: 0, revenue: 160, price: '13.33',
        ordered_units: 12, ordered_value: 160, sold_units: 12, sold_value: 160, cancelled_units: 0, cancelled_value: 0, unpaid_units: 0, unpaid_value: 0,
        refunded_units: 0, refunded_value: 0, at_risk_units: 0, at_risk_value: 0, held_units: 0, held_value: 0, unknown_units: 0, unknown_value: 0,
        sold_prices: [[13.33, 12]], unit_cost: null, unit_cost_currency: '' },
    ],
  },
  // The orders behind a SKU, as an admin sees them: invented buyers, one
  // masked by TikTok and one with nothing returned.
  skuOrders: {
    listing_id: '1734903629786286062', key: '1', buyers: 'shown',
    orders: [
      { order_id: '580000000000000201', created_at_sgt: '2026-09-04 14:48', created_epoch: 3, qty: 2, value: 174, status: 'AWAITING_SHIPMENT', outcomes: { sold: 2 },
        buyer: { name: 'Audit Buyer Alpha', username: 'audit_buyer_alpha', phone: '(+65)9000-0001' } },
      { order_id: '580000000000000202', created_at_sgt: '2026-09-04 14:30', created_epoch: 2, qty: 1, value: 87, status: 'DELIVERED', outcomes: { refunded: 1 },
        buyer: { name: 'A***a', username: 'audit_b', phone: '(+65)9***01' } },
      { order_id: '580000000000000203', created_at_sgt: '2026-09-04 14:10', created_epoch: 1, qty: 1, value: 87, status: 'UNPAID', outcomes: { 'awaiting payment': 1 },
        buyer: { name: '', username: '', phone: '' } },
    ],
  },
  syncOrders: { orders: 50, items: 59, from: '2026-09-04', to: '2026-09-07' },
  // The live sales pill in the header (29 Nov): this phone's LIVE, another
  // phone's LIVE and the sales outside any LIVE, so the pill and its sheet
  // render on every screen and get audited.
  liveSales: {
    room_ids_seen: true,
    checked_at: new Date().toISOString(),
    rooms: [
      { room_id: '7441', sales: 1388.72, units: 47, orders: 40, cancelled: 2, first_at: '2026-09-07 19:02', last_at: '2026-09-07 21:58', listings: [{ listing_id: '1734903629786286062', units: 47 }], listers: ['Brien Chua'] },
      { room_id: '7442', sales: 812.5, units: 20, orders: 18, cancelled: 0, first_at: '2026-09-07 19:30', last_at: '2026-09-07 21:40', listings: [{ listing_id: '1734901671510509550', units: 20 }], listers: ['Ela'] },
      { room_id: '', sales: 45, units: 2, orders: 2, cancelled: 0, first_at: '2026-09-07 12:00', last_at: '2026-09-07 15:00', listings: [{ listing_id: '1734903629786286062', units: 2 }], listers: [] },
    ],
  },
  users: [
    { email: 'brienchua@sheldonglobal.com', name: 'Brien Chua', role: 'admin', first_seen: '2026-09-05T03:57:15Z', last_seen: '2026-09-07T04:56:09Z', approved_by: 'system', note: 'Seeded owner' },
    { email: 'judy@sheldonglobal.com', name: 'Judy', role: 'pending', first_seen: '2026-09-07T05:00:00Z', last_seen: '2026-09-07T05:00:00Z', approved_by: '', note: 'Awaiting approval' },
    // A row whose role can actually be changed. Without one the only user in
    // the list was the owner, whose current role is the disabled segment and
    // whose other two are refused by the backend anyway, so the audit pressed
    // nothing that a real admin presses.
    { email: 'liz@sheldonglobal.com', name: 'Liz Liu', role: 'lister', first_seen: '2026-09-06T01:00:00Z', last_seen: '2026-09-07T04:00:00Z', approved_by: 'brienchua@sheldonglobal.com', note: '' },
    // Role recorded with a capital letter, as a person typing in the Sheet
    // writes it. The backend lowercases before comparing; the app did not.
    { email: 'franze@sheldonglobal.com', name: 'Franze.S', role: 'Lister', first_seen: '2026-09-06T02:00:00Z', last_seen: '2026-09-07T03:00:00Z', approved_by: 'brienchua@sheldonglobal.com', note: '' },
  ],
  setRole: { email: 'judy@sheldonglobal.com', role: 'lister' },
  setStock: { identifier: 'A1', before: 48, after: 58, requested: 58 },
  hideListing: { listing_id: '1734901671510509550', hidden_at: '2026-11-29T03:00:00Z', hidden_by: 'Brien' },
  setPrice: { identifier: 'A1', tiktok_sku_id: '9001', before: '18.90', after: '17.90', requested: '17.90', pending_price: false, currency: 'SGD' },
  setCost: { identifier: 'A1', before_cost: '4.20', before_currency: 'SGD', cost: '5.10', cost_currency: 'SGD' },
  reserveIdentifier: { identifier: 'A2', prefix: 'A', seq: 2 },
  removedVariations: {
    listing_id: '1734903629786286062',
    variants: [
      { identifier: 'B1', variant: 'B1 Oval Storage Ottoman', price: '18.90', status: 'removed', external: false, tiktok_sku_id: '9005', image_url: '', created_at: '2026-09-07T00:30:00Z', created_by: 'Liz Liu', on_tiktok: false, under_review: false, unaccounted: false, removed: true, stock_set: 2, stock_available: null, sold: null, cancelled: null },
    ],
    checked_at: new Date().toISOString(),
  },
  // Factory trips (9 Dec).
  factoryTrips: TRIPS,
  listingFactories: { source: 'truth', active_trip_id: 'T001', active_trip: 'India Dec 2026', listings: [LISTING_FACTORY] },
  resolveSheetLetter: { applied: true, said: 'F on India Dec 2026: Natural Fibres + Marble Supplier -> Jodhpur Furniture Supplier' },
  saveTrip: { trip_id: 'T002', name: 'China Dec 2026', status: 'Draft', version: 'v3' },
  saveFactory: TRIP_FACTORIES[0],
  activateTrip: { dry_run: true, trip_id: 'T002', trip: 'China Dec 2026', old_trip_id: 'T001', old_trip: 'India Dec 2026', letters: TRIPS.trips[1].letters, locked: 214, pinned_to_old: 3, unlocked_with_letter: 12 },
  changeListingFactory: { ...LISTING_FACTORY, state: 'manual', via: 'manual', conflict: null },
  rebuildFactoriesView: { rows: 18, imported: [], fingerprint: 'x' },
  lockListings: { results: [], locked: 0, pinned: 0 },
  migrateFactoryTrips: { dry_run: true, ok: true, factories_created: [], factories_reused: [], trip_id: 'T001', trip_created: false, letters_added: [], letters_conflicting: [], activated: false, active_other: '', locks_added: 0, pins_added: 0, already_locked: 0, no_letter: 0, candidates: 0, verify_mismatches: [] },
  tiktokProducts: { products: [{ id: '1734903629786286062', title: 'HOUZE x Table Matters - I12 Clearance Sale', status: 'ACTIVATE', sku_count: 3 }], next_page_token: '' },
  // The word pad (Studio, 5 Dec): the shared words and a small model, so the
  // pad's strip has predictions to show.
  wordPad: {
    config: {
      version: 3, jump: true,
      units: ['x', 'cm', '-', '*', 'mtr', 'pcs', 'L', 'Ltr', '( )'],
      sizes: ['(40x40cm)', '(45x45cm)', '(60x90cm)'],
      tabs: [
        { n: 'Items', w: ['Seat cushion', 'Cushion', 'Kantha quilt', 'Rug', 'Basket', 'Tray', 'Bowl', 'Plate', 'Lamp', 'Chopping board with handle'] },
        { n: 'Material', w: ['velvet', 'cotton', 'jute', 'rattan', 'ceramic', 'stainless steel', 'mother of pearl'] },
        { n: 'Colour', w: ['white', 'black', 'blue', 'green', 'floral', 'assorted'] },
        { n: 'Style', w: ['small', 'large', 'round', 'with tassels'] },
        { n: 'Offer', w: ['Set of', 'Bundle of', 'with', 'w/', 'free gift'] },
      ],
    },
    model: {
      start: [['Set of', 40], ['Rattan', 3]],
      next: { rattan: [['Basket', 6]], basket: [['Large', 4], ['small', 3]], 'seat cushion': [['velvet', 5], ['cotton', 3]] },
      next2: {},
      // How often each word was used (5 Dec): the Customise rows show it, and
      // two unused Items words bring up "Remove unused".
      usage: { 'seat cushion': [12, 40], cushion: [0, 6], rug: [0, 0], lamp: [0, 0], velvet: [3, 9] },
      recent: ['(40x40cm) Seat cushion velvet blue', 'Rattan basket large'],
    },
  },
  wordPadEdit: { config: null, applied: 0, ignored: [] },
  exportOrders: { url: 'https://docs.google.com/x', name: 'HOUZE - Purchase order.xlsx', folder: 'Exports/2026/2026-09/2026-09-07', folder_url: LINKS.exports, listings: 2, units: 59, revenue: 2394.05, photos_placed: 25, photos_missing: 0 },
  // Export by factory (9 Dec): the shop's last batch, finished with one file
  // saved (photos skipped, so "Rebuild this one" shows) and one failed (so
  // "Retry 1 failed" shows); a new press queues and the next step is empty.
  exportBatchStatus: { batch: null },
  queueFactoryExports: null,
  runNextExportJob: null,
  retryExportJobs: null,
}

function auditJob(i, factory, status, over = {}) {
  return {
    index: i, factory, listing_ids: ['1734903629786286062'], status, attempts: 1,
    name: `${factory} - HOUZE - Purchase order 2026-09-04 to 2026-09-07.xlsx`,
    url: status === 'done' ? `https://drive.google.com/file/d/F${i}/view` : '', error: '', code: '',
    elapsed_s: status === 'done' ? 134 : null, photos_placed: status === 'done' ? 22 : null, photos_missing: 0,
    photos_skipped: 0, listings: 1, units: 50, started_at: '', finished_at: '', ...over,
  }
}
function auditBatch(jobs) {
  const n = (st) => jobs.filter((j) => j.status === st).length
  return {
    batch_id: 'BAUDIT', shop_id: 'HZ', window: { from_date: '2026-09-04', from_time: '00:00', to_date: '2026-09-07', to_time: '23:59' },
    requester: 'Brien Chua (brienchua@sheldonglobal.com)', created_at: '2026-09-07T04:00:00Z', folder_url: LINKS.exports,
    folder: 'Exports/2026/2026-09/2026-09-07/Purchase orders 2026-09-04 to 2026-09-07',
    reconciliation: { checked: 59, missing: ['578000000000000001', '578000000000000002'], missing_count: 2, units: 2 },
    total: jobs.length, done: n('done'), failed: n('failed'), queued: n('queued'), running: n('running'),
    finished: !jobs.some((j) => j.status === 'queued' || j.status === 'running'), jobs,
  }
}
const AUDIT_BATCH_FINISHED = auditBatch([
  auditJob(0, 'Natural Fibres + Marble Supplier', 'done', { photos_skipped: 4 }),
  auditJob(1, 'Unassigned', 'failed', { code: 'TS-EXP-04', error: 'No orders in that window for those listings.', listing_ids: ['1734901671510509550'] }),
])
REPLIES.exportBatchStatus = { batch: AUDIT_BATCH_FINISHED }
REPLIES.queueFactoryExports = auditBatch([auditJob(0, 'Natural Fibres + Marble Supplier', 'queued'), auditJob(1, 'Unassigned', 'queued')])
REPLIES.runNextExportJob = { state: 'empty', batch: AUDIT_BATCH_FINISHED }
REPLIES.retryExportJobs = AUDIT_BATCH_FINISHED
// The profit rates from the Profit Calculator sheet (Rates.gs), answered without sign-in.
REPLIES.rates = {
  rates: { fx: 1.3, cnyPerSgd: 5.2, agent: 0.05, freightPerCbm: 4000 / 68, commission: 0.07085, liveXtra: 0.0327, transaction: 0.0327, cashback: 0.0545, cashbackCap: 30, affiliate: 0.17, gst: 0.09, target: 0.35, targetLow: 0.35 },
  asOf: '2026-12-19T09:30:00.000Z', source: 'sheet', warnings: [],
}

/**
 * A mock's answer. Most are fixed; a few (hideListings) answer from what the
 * request carried, so a test of "these three were hidden" is read off what
 * the page actually sent.
 */
function replyFor(action, request, table = REPLIES) {
  const reply = table[action]
  if (typeof reply !== 'function') return reply
  let body = {}
  try { body = JSON.parse(request.postData() || '{}') } catch { body = {} }
  const url = new URL(request.url())
  url.searchParams.forEach((v, k) => { if (body[k] === undefined) body[k] = v })
  return reply(body)
}

/**
 * The Live Listing list's Select, Arrange and sort (9 Dec), each checked to
 * DO its job, not only to render: three ticked reads "3 selected" in the bar;
 * the question names the count and says the listings stay on TikTok; every
 * row in Arrange has a 44px handle and its Move buttons, and a drag of the
 * first handle by a pointer moves that listing, sends nothing to the backend
 * and keeps the order in this phone's storage (each phone arranges its own);
 * the sort sheet offers the six sorts with "My order" chosen, and both say
 * they are this phone's only.
 */
async function listOrderCheck(page, id, device, asked, issues) {
  if (id === 'listing-select') {
    const bar = await page.locator('[data-testid="selection-bar"]').textContent().catch(() => '')
    if (!/3 selected/.test(bar || '')) issues.push(`select: the bar reads "${bar}", not "3 selected"`)
    const ticked = await page.locator('[role="checkbox"][aria-checked="true"]').count()
    if (ticked !== 3) issues.push(`select: ${ticked} rows ticked, not 3`)
  }
  if (id === 'listing-hide-confirm') {
    const text = await page.locator('[role="dialog"]').textContent().catch(() => '')
    if (!/Hide 3 listings from this list\? They stay on TikTok\./.test(text || '')) issues.push(`hide: the question reads "${(text || '').slice(0, 80)}"`)
  }
  if (id === 'listing-arrange') {
    const got = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-arrange-id]')]
      return {
        rows: rows.length,
        handles: rows.map((r) => r.querySelector('[data-drag-handle]')?.getBoundingClientRect()).map((b) => (b ? [Math.round(b.width), Math.round(b.height)] : null)),
        moves: rows.map((r) => r.querySelectorAll('button[aria-label^="Move "]').length),
        order: rows.map((r) => r.getAttribute('data-arrange-id')),
      }
    })
    if (got.rows < 3) issues.push(`arrange: only ${got.rows} rows`)
    got.handles.forEach((h, i) => {
      if (!h) issues.push(`arrange: row ${i + 1} has no drag handle`)
      else if (device.touch && (h[0] < 44 || h[1] < 44)) issues.push(`arrange: row ${i + 1}'s handle is ${h[0]}x${h[1]}, under 44px`)
    })
    got.moves.forEach((n, i) => { if (n !== 3) issues.push(`arrange: row ${i + 1} has ${n} Move buttons, not 3`) })
    const local = await page.locator('[data-testid="arrange-local"]').textContent().catch(() => '')
    if (!/Only on this phone/.test(local || '')) issues.push(`arrange: the header says "${local}", not that the order is this phone's only`)
    // A real drag: the first row's handle, down past the next two rows.
    const handle = page.locator('[data-drag-handle]').first()
    const box = await handle.boundingBox()
    const rowH = await page.locator('[data-arrange-id]').first().evaluate((r) => r.getBoundingClientRect().height + 8)
    if (box) {
      const askedBefore = asked.length
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      for (let k = 1; k <= 8; k++) await page.mouse.move(x, y + (rowH * 2.2 * k) / 8)
      await page.mouse.up()
      await page.waitForTimeout(300)
      const order = await page.evaluate(() => [...document.querySelectorAll('[data-arrange-id]')].map((r) => r.getAttribute('data-arrange-id')))
      if (order[2] !== got.order[0]) issues.push(`arrange: dragging row 1 down two rows left it at ${order.indexOf(got.order[0]) + 1}`)
      // This phone's order only: nothing at all goes to the backend, and the
      // order is in this browser's storage for the shop.
      const sent = asked.slice(askedBefore)
      if (sent.length) issues.push(`arrange: a drag asked the backend for ${sent.join(', ')}; the order is this phone's only`)
      const kept = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('tikshop.listOrder.HZ') || 'null') } catch { return null } })
      const shownNow = (kept || []).filter((x) => order.includes(x))
      if (shownNow.join() !== order.join()) issues.push(`arrange: this phone kept ${JSON.stringify(kept)}, not the order on screen`)
      const stuck = await page.evaluate(() => [...document.querySelectorAll('[data-arrange-id]')].filter((r) => r.style.transform).length)
      if (stuck) issues.push(`arrange: ${stuck} rows still shifted after the drop`)
    }
  }
  if (id === 'listing-sort') {
    const opts = await page.locator('[role="dialog"] button[aria-pressed]').allTextContents()
    if (opts.length !== 6) issues.push(`sort: ${opts.length} choices, not 6`)
    const on = await page.locator('[role="dialog"] button[aria-pressed="true"]').textContent().catch(() => '')
    if (!/^My order/.test((on || '').trim())) issues.push(`sort: "${on}" is chosen, not My order`)
    const local = await page.locator('[data-testid="sort-local"]').textContent().catch(() => '')
    if (!/Only on this phone/.test(local || '')) issues.push(`sort: the sheet says "${local}", not that the sort is this phone's only`)
  }
}

/**
 * Controls we look at but never click.
 *
 * Not because they are broken — because clicking them in an audit would push a
 * SKU to a live shop, delete a variation buyers can see, or take the camera.
 * Their shape, name and size are still checked.
 */
const DESTRUCTIVE = [
  /^list /i, /^remove/i, /^delete/i, /^sign out$/i, /^camera$/i, /^voice$/i, /^take$/i,
  /^photos$/i, /^ai name$/i,
  // Bulk Add's pickers open the camera or the photo library, as Camera and
  // Photos do (Studio Bulk Add is swept since 5 Dec).
  /^take photo$/i, /^choose photos$/i,
  /^export purchase order$/i, /^start continuation/i, /^retry/i, /^bulk add$/i,
  // The Ads tab's top-up pages (6 Dec): they open TikTok's payment site in a
  // new tab, which is spending money. Their URLs are checked below instead.
  /^open tiktok/i,
]
const isDestructive = (name) => DESTRUCTIVE.some((re) => re.test(name.trim()))

/**
 * Controls for which "nothing happened" is the correct outcome.
 *
 * Kept deliberately short. Every entry here is a control the dead-button check
 * cannot judge, and each one is a place a real dead button could hide, so a
 * name goes in only with a reason.
 */
const INERT = [
  // Dismisses a banner that may not be showing on this device.
  /^dismiss$/i,
  // The tab you are already on. Pressing it is a no-op by design and the app
  // is right not to redraw. Handled by name rather than by `aria-current`
  // because the router marks the active link, not the button.
  /^listing$/i, /^orders$/i, /^more$/i,
]

const DEVICES = [
  { name: 'iPhone SE',        width: 375,  height: 667,  dpr: 2,   touch: true },
  { name: 'iPhone 15',        width: 393,  height: 852,  dpr: 3,   touch: true },
  { name: 'Pixel 8',          width: 412,  height: 915,  dpr: 2.6, touch: true },
  { name: 'iPad Pro 11',      width: 834,  height: 1194, dpr: 2,   touch: true },
  { name: 'iPad Pro 11 land', width: 1194, height: 834,  dpr: 2,   touch: true },
]

/**
 * The listing with a newest variation that has all three figures (B16:
 * S$24.50, 6 in all, a US$3.20 cost), so "use previous" offers price, stock
 * and cost (Brien, 9 Dec). The shared listing's newest (B15) has no cost.
 */
const PREVFILL_REPLIES = {
  ...REPLIES,
  listingState: {
    ...REPLIES.listingState,
    variants: [
      ...REPLIES.listingState.variants,
      variant({ identifier: 'B16', variant: 'B16 Rattan Floor Lamp', tiktok_sku_id: '9007', created_at: '2026-09-09T00:30:00Z', price: '24.50', stock_available: 4, stock_total: 6, sold: 2, cost: '3.20', cost_currency: 'USD' }),
    ],
  },
}

/** Bulk Add's shared name: Studio's label, or Classic's. */
const BULK_NAME = /^Variant name — (shared by|used for) every photo$/

/** The screens, and how to get to each one. */
const SCREENS = [
  { id: 'listing-picker', path: '/live-listing', setup: async () => {} },
  {
    // Select mode (9 Dec): three listings ticked, the bar up. The sweep then
    // presses everything, Hide included (it only asks; the question is swept
    // in listing-hide-confirm).
    id: 'listing-select',
    path: '/live-listing',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Select', exact: true }).click()
      const boxes = page.locator('[role="checkbox"][aria-label^="Select "]')
      for (let i = 0; i < 3; i++) await boxes.nth(i).click()
      await page.waitForTimeout(150)
    },
  },
  {
    // The one question before hiding several, over the selection.
    id: 'listing-hide-confirm',
    path: '/live-listing',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Select', exact: true }).click()
      const boxes = page.locator('[role="checkbox"][aria-label^="Select "]')
      for (let i = 0; i < 3; i++) await boxes.nth(i).click()
      await page.getByRole('button', { name: 'Hide', exact: true }).click()
      await page.waitForTimeout(150)
    },
  },
  {
    // Arrange (9 Dec): handles and the Move buttons on every row.
    id: 'listing-arrange',
    path: '/live-listing',
    setup: async (page) => {
      await page.getByRole('button', { name: 'Arrange', exact: true }).click()
      await page.waitForTimeout(150)
    },
  },
  {
    // The sort choices, open.
    id: 'listing-sort',
    path: '/live-listing',
    setup: async (page) => {
      await page.locator('button[aria-label^="Sort: "]').click()
      await page.waitForTimeout(150)
    },
  },
  {
    id: 'listing-detail',
    path: '/live-listing',
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
    },
  },
  {
    // The stock sheet, open. An overlay that is only reachable by two clicks
    // never gets screenshotted otherwise, and a sheet is exactly where a
    // cramped layout or an unreachable control hides.
    id: 'listing-stock',
    path: '/live-listing',
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
      const stock = page.getByRole('button', { name: /Stock and price for/ }).first()
      if (await stock.count()) await stock.click()
      await page.waitForTimeout(300)
    },
  },
  {
    // The word pad, open (Studio only, 5 Dec). The sweep is scoped to the pad:
    // a tap anywhere else puts it away, as a keyboard goes, so sweeping the
    // page first would close it before a single key was pressed.
    id: 'listing-wordpad',
    path: '/live-listing',
    skins: ['studio'],
    wordpad: true,
    surface: '.wp-pad',
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
      const toggle = page.getByRole('button', { name: 'Switch to word pad' })
      // The pad's code is loaded on demand (Studio only), so wait for it.
      await toggle.waitFor({ timeout: 5000 }).catch(() => {})
      if (await toggle.count()) await toggle.click()
      // The pad settles over 650 ms, as the keyboard animation does on iOS.
      await page.waitForTimeout(800)
    },
  },
  {
    // Its customise sheet, from ✎ Edit.
    id: 'listing-wordpad-edit',
    path: '/live-listing',
    skins: ['studio'],
    wordpad: true,
    surface: '[data-wp-sheet-main]',
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
      const toggle = page.getByRole('button', { name: 'Switch to word pad' })
      // The pad's code is loaded on demand (Studio only), so wait for it.
      await toggle.waitFor({ timeout: 5000 }).catch(() => {})
      if (await toggle.count()) await toggle.click()
      await page.waitForTimeout(400)
      const edit = page.locator('.wp-pad').getByRole('button', { name: '✎ Edit' })
      if (await edit.count()) await edit.click()
      await page.waitForTimeout(300)
    },
  },
  {
    // Bulk Add with four photos picked and the shared name set (Studio, 5
    // Dec): the per-photo design strip, the tab chooser and the word chips,
    // on a phone and on the iPad. The sheet is the surface swept. Classic
    // too since 7 Dec (each photo its own row, design and qty), on the
    // phone and the iPad both ways.
    id: 'listing-bulk',
    path: '/live-listing',
    skins: ['studio', 'classic'],
    classicDevices: ['iPhone 15', 'iPad Pro 11', 'iPad Pro 11 land'],
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
      const open = page.getByRole('button', { name: 'Bulk add', exact: true }).first()
      if (await open.count()) await open.click()
      await page.waitForTimeout(300)
      // Four real images, drawn here, through the same picker a person uses.
      const png = await page.evaluate(() => {
        const c = document.createElement('canvas')
        c.width = 320
        c.height = 320
        const x = c.getContext('2d')
        x.fillStyle = '#b5651d'
        x.fillRect(0, 0, 320, 320)
        x.fillStyle = '#f5deb3'
        x.fillRect(60, 60, 200, 200)
        return c.toDataURL('image/png').split(',')[1]
      })
      const input = page.locator('input[type=file][multiple]').first()
      if (await input.count()) {
        await input.setInputFiles(
          [1, 2, 3, 4].map((i) => ({ name: `bulk-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })),
        )
      }
      if (WORDPAD_ON) await page.locator('[aria-label^="Design words for"]').first().waitFor({ timeout: 5000 }).catch(() => {})
      else await page.waitForFunction(() => document.querySelectorAll('input[aria-label^="Design for"]').length >= 4, null, { timeout: 5000 }).catch(() => {})
      // Studio's label, or Classic's.
      const name = page.getByLabel(BULK_NAME)
      if (await name.count()) await name.fill('(40x40cm) Seat cushion')
      await page.waitForTimeout(300)
    },
  },
  {
    // Bulk Add's in-app camera (Studio, 5 Dec; Classic, 7 Dec): Chromium's
    // fake camera, two shots, the viewfinder still open inside the sheet, and
    // a quantity under each photo. Run in its own browser (fakeCamera) so no
    // other screen's camera starts.
    id: 'listing-bulk-camera',
    path: '/live-listing',
    skins: ['studio', 'classic'],
    classicDevices: ['iPhone 15', 'iPad Pro 11', 'iPad Pro 11 land'],
    fakeCamera: true,
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
      const open = page.getByRole('button', { name: 'Bulk add', exact: true }).first()
      if (await open.count()) await open.click()
      await page.waitForTimeout(300)
      // The general description first, as Brien writes it, then the shots:
      // the name sits above the camera, so Take stays in view (review, 5 Dec).
      const name = page.getByLabel(BULK_NAME)
      if (await name.count()) await name.fill('Storage box w wheel')
      const take = page.getByRole('button', { name: 'Take photo', exact: true }).first()
      if (await take.count()) await take.click()
      // With the word pad on, leaving the name asks once whether to learn its
      // new word, in a toast over the lower screen for 9 s (WordPad).
      // Answered, as the operator would, so it is not read as a bar hiding the
      // page behind the sheet. (Off, there is no toast and this finds none.)
      const notNow = page.getByRole('button', { name: 'No', exact: true })
      await notNow.first().waitFor({ timeout: 1500 }).catch(() => {})
      if (await notNow.count()) await notNow.first().click().catch(() => {})
      const shutter = page.locator('[data-testid="bulk-viewfinder"]').getByRole('button', { name: 'Take', exact: true })
      await shutter.waitFor({ timeout: 5000 }).catch(() => {})
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll('[data-testid="bulk-viewfinder"] button')].find((x) => x.textContent?.trim() === 'Take')
        return b && !b.disabled
      }, null, { timeout: 8000 }).catch(() => {})
      for (let i = 0; i < 2; i++) {
        // Clicked without Playwright scrolling it into view: the operator
        // cannot scroll mid-batch either, and the check below needs it seen.
        await shutter.dispatchEvent('click').catch(() => {})
        // Further apart than a double tap (BulkCamera SHUTTER_GAP_MS, 400).
        await page.waitForTimeout(600)
      }
      await page.waitForFunction(() => document.querySelectorAll('input[aria-label^="Qty for"]').length >= 2, null, { timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  // The Ads tab (GMV Max prototype on test data, 6 Dec): Studio, admin only.
  // The mock answers after a deliberate delay, so each setup waits for the
  // campaigns to be drawn, then opens the sheet it is about.
  { id: 'ads', path: '/ads', skins: ['studio'], ads: true, setup: async (page) => adsReady(page) },
  {
    // A campaign's detail sheet: budget and ROI target, TikTok's recommendation.
    id: 'ads-campaign', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('button', { name: /^Open HOUZE · All products/ }).first().click().catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  {
    // The same sheet one step on: the confirm, after raising the budget S$5.
    id: 'ads-review', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('button', { name: /^Open HOUZE · All products/ }).first().click().catch(() => {})
      await page.waitForTimeout(200)
      await page.getByRole('button', { name: 'Raise Daily budget in S$' }).click().catch(() => {})
      await page.getByRole('button', { name: 'Review change' }).click().catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  {
    // The on/off confirm, from a campaign's switch.
    id: 'ads-toggle', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('button', { name: 'HOUZE · Factory LIVE: on' }).first().click().catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  {
    // Top up: TikTok's web payment pages only, never the app (Apple's ~30%).
    id: 'ads-topup', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('button', { name: 'Top up HOUZE' }).first().click().catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  {
    // Period: Live (9 Dec, "we only run for the period that we are live"):
    // the Live session sheet as it opens, From's time on the iOS-style wheel.
    id: 'ads-live-wheel', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Live', exact: true }).click().catch(() => {})
      await page.waitForTimeout(400)
    },
  },
  {
    // The same sheet with From's date on the iOS-style calendar.
    id: 'ads-live', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Live', exact: true }).click().catch(() => {})
      await page.waitForTimeout(200)
      await page.getByRole('button', { name: /^From date/ }).click().catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  {
    // Live applied: "Last 2 h", and the tab's figures for just that window.
    id: 'ads-live-figures', path: '/ads', skins: ['studio'], ads: true,
    setup: async (page) => {
      await adsReady(page)
      await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Live', exact: true }).click().catch(() => {})
      await page.waitForTimeout(200)
      await page.getByRole('button', { name: 'Last 2 h', exact: true }).click().catch(() => {})
      await page.getByRole('button', { name: 'Apply', exact: true }).click().catch(() => {})
      await page.getByRole('button', { name: /Change the live window$/ }).waitFor({ timeout: 8000 }).catch(() => {})
      await page.waitForFunction(() => document.body.textContent.includes('Spend vs GMV · by hour'), null, { timeout: 8000 }).catch(() => {})
      await page.waitForTimeout(200)
    },
  },
  {
    // The single listing's in-app camera, both styles (6 Dec, "the photos all
    // come out hazy"): Camera, Take, and the photo is in the square. The
    // shutter must take a full photo (Chromium's fake camera can), not a copy
    // of the preview. Its own browser (fakeCamera), as Bulk Add's.
    id: 'listing-camera',
    path: '/live-listing',
    fakeCamera: true,
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.waitForTimeout(500)
      // Three shots in a row (the next variations): the camera is kept warm
      // between them, so the page asks for it once (7 Dec, Chrome on iPhone
      // showed "Camera access allowed" over the app at every picture).
      for (let shot = 0; shot < 3; shot++) {
        const camera = page.getByRole('button', { name: /^(Camera|Retake)$/ }).first()
        if (await camera.count()) await camera.click()
        await page.waitForFunction(() => {
          const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === 'Take')
          return b && !b.disabled
        }, null, { timeout: 8000 }).catch(() => {})
        const take = page.getByRole('button', { name: 'Take', exact: true }).first()
        if (await take.count()) await take.dispatchEvent('click').catch(() => {})
        await page.locator('img[alt="Product"]').first().waitFor({ timeout: 8000 }).catch(() => {})
        await page.waitForFunction(() => !document.querySelector('video'), null, { timeout: 8000 }).catch(() => {})
        await page.waitForTimeout(300)
      }
    },
  },
  {
    // The single form with "use previous" on price, stock and cost (Brien,
    // 9 Dec): the listing's newest has all three, so all three chips show.
    id: 'listing-prevfill',
    path: '/live-listing',
    replies: PREVFILL_REPLIES,
    setup: async (page) => {
      const row = page.locator('text=I12 Clearance Sale').first()
      if (await row.count()) await row.click()
      await page.locator('button[aria-label^="Use previous cost"]').first().waitFor({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(300)
    },
  },
  { id: 'orders', path: '/orders', setup: async (page) => page.waitForTimeout(500) },
  { id: 'profit', path: '/profit', setup: async (page) => page.waitForTimeout(300) },
  { id: 'more', path: '/more', setup: async (page) => page.waitForTimeout(300) },
  { id: 'more-users', path: '/more/users', setup: async (page) => page.waitForTimeout(300) },
  { id: 'more-about', path: '/more/about', setup: async (page) => page.waitForTimeout(300) },
  { id: 'more-factories', path: '/more/factories', setup: async (page) => page.waitForTimeout(400) },
]

/** The Ads screen has drawn its test data (the mock answers after ~1 s). */
async function adsReady(page) {
  await page.getByRole('heading', { name: 'Campaigns' }).waitFor({ timeout: 8000 }).catch(() => {})
  await page.waitForTimeout(200)
}

/** Enumerate every visible control and report what is wrong with it. */
const INSPECT = () => {
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01
  }
  const nameOf = (el) =>
    (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim()

  const controls = []
  const controlEls = []
  const dead = []
  const unnamed = []
  const small = []

  for (const el of document.querySelectorAll('button, a, select, [role="button"]')) {
    if (!visible(el)) continue
    const r = el.getBoundingClientRect()
    const name = nameOf(el)
    const tag = el.tagName.toLowerCase()
    const entry = { tag, name, w: Math.round(r.width), h: Math.round(r.height) }
    controls.push(entry)
    controlEls.push({ el, r, name })

    if (tag === 'a') {
      const href = el.getAttribute('href')
      if (!href || href === '#' || href.startsWith('javascript:')) dead.push({ ...entry, href })
    }
    // A control with no name is unusable by voice, unreadable by a screen
    // reader, and unidentifiable in a screenshot. An <a> wrapping content
    // counts as named by that content, which nameOf already picks up.
    if (!name) unnamed.push(entry)
    if (r.height < 43.5 || r.width < 43.5) small.push(entry)
  }

  /**
   * Two controls drawn on top of each other.
   *
   * The check that was missing. Adding a second tab to the listing header made
   * the row exceed 375px, and flex collapsed the text boxes below their
   * content width rather than overflowing, so "ON LISTING" and "REMOVED" were
   * painted over one another. Nothing escaped the right edge and nothing
   * scrolled sideways, so every existing check passed and only a screenshot
   * showed it.
   *
   * Two things are legitimately allowed to overlap and are excluded:
   *
   *   Nesting — a button inside a label, an icon inside a button.
   *   Different layers — a fixed bottom bar is SUPPOSED to sit over the page
   *     content scrolling beneath it. Comparing across layers reported the
   *     List button over every row behind it, which is the design working.
   *
   * So a fault is two controls in the SAME layer, neither containing the
   * other, still sharing pixels. The 4px floor allows for a shared border.
   */
  const layerOf = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const pos = getComputedStyle(n).position
      if (pos === 'fixed' || pos === 'sticky') return n
    }
    return null
  }
  /**
   * The part of a control actually drawn: its box cut by every ancestor that
   * SCROLLS. A tab scrolled out of view inside its own sideways strip still
   * reports its full box, which ran under the "✎ Edit" button pinned beside
   * the word pad's tab strip (5 Dec) — not drawn there, so not an overlap.
   * Only scrolling parents count: a control cut off by an overflow-hidden
   * card is a fault the audit must keep finding, in either skin.
   */
  const scrolls = (v) => v === 'auto' || v === 'scroll'
  const shownRect = (el, r) => {
    let left = r.left, top = r.top, right = r.right, bottom = r.bottom
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n)
      if (!scrolls(cs.overflowX) && !scrolls(cs.overflowY)) continue
      const b = n.getBoundingClientRect()
      if (scrolls(cs.overflowX)) { left = Math.max(left, b.left); right = Math.min(right, b.right) }
      if (scrolls(cs.overflowY)) { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom) }
    }
    return { left, top, right, bottom }
  }
  /**
   * A sheet's backdrop: the full-size scrim behind the panel, a button so a
   * tap outside closes it (Bulk Add's sheet, swept since 5 Dec). The panel is
   * drawn over it on purpose, so it overlaps every control in the sheet by
   * design and is left out of this check.
   */
  const backdrop = (el) => {
    const r = el.getBoundingClientRect()
    return el.classList.contains('bg-scrim') && r.width >= window.innerWidth * 0.9 && r.height >= window.innerHeight * 0.5
  }
  const overlapping = []
  for (let i = 0; i < controlEls.length; i++) {
    for (let j = i + 1; j < controlEls.length; j++) {
      const a = controlEls[i], b = controlEls[j]
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue
      if (backdrop(a.el) || backdrop(b.el)) continue
      if (layerOf(a.el) !== layerOf(b.el)) continue
      const ar = shownRect(a.el, a.r), br = shownRect(b.el, b.r)
      const w = Math.min(ar.right, br.right) - Math.max(ar.left, br.left)
      const h = Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top)
      if (w > 4 && h > 4) {
        overlapping.push({
          a: a.name || `<${a.el.tagName.toLowerCase()}>`,
          b: b.name || `<${b.el.tagName.toLowerCase()}>`,
          by: `${Math.round(w)}x${Math.round(h)}px`,
        })
      }
    }
  }

  /**
   * Text painted outside the box it belongs to.
   *
   * This is what actually went wrong, and why the overlap check above did not
   * see it: flex shrank the two tab buttons below their content width, so the
   * BUTTON rectangles stayed neatly side by side while the WORDS inside them
   * spilled out and drew over each other. "ON LISTING" and "REMOVED" were
   * illegible; every rectangle-based check passed.
   *
   * An element whose content is wider than its box is only a fault when
   * nothing clips it. With `overflow: hidden` or a truncate rule the text is
   * cut off, which is ugly but honest and readable. With `overflow: visible`
   * it is painted over whatever is next to it.
   */
  const spilling = []
  for (const el of document.querySelectorAll('button, a, select, [role="button"], span, p, h1, h2, h3, label')) {
    if (!visible(el)) continue
    const over = el.scrollWidth - el.clientWidth
    if (over <= 1) continue
    const cs = getComputedStyle(el)
    if (cs.overflowX !== 'visible') continue
    // A one-line box with no wrapping is the shape that spills sideways.
    // Something set to wrap is taller than its content, not wider.
    if (cs.whiteSpace !== 'nowrap' && cs.whiteSpace !== 'pre') continue
    spilling.push({
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 32),
      by: Math.round(over),
      box: Math.round(el.clientWidth),
    })
  }

  const doc = document.documentElement
  const escaped = []
  // Inside a strip that SCROLLS sideways on purpose, whose own box ends on
  // screen, so the rest is a swipe away. Not overflow hidden or clip: a
  // control pushed out of a clipping card is invisible, and still reported.
  const inStrip = (el) => {
    for (let n = el.parentElement; n && n !== document.body && n !== doc; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX
      if ((ox === 'auto' || ox === 'scroll') && n.getBoundingClientRect().right <= window.innerWidth + 1) return true
    }
    return false
  }
  for (const el of document.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.right > window.innerWidth + 1 && !inStrip(el)) {
      escaped.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 50), right: Math.round(r.right) })
    }
  }
  return { controls, dead, unnamed, small, overlapping: overlapping.slice(0, 4), spilling: spilling.slice(0, 4), escaped: escaped.slice(0, 4), overflow: doc.scrollWidth - window.innerWidth }
}

/**
 * The version label: there, right, whole, at the top, and over nothing.
 *
 * Brien needs to read the build off a photo of any screen (6 Dec), so on
 * every audited screen the label must exist, read exactly what the build
 * stamped, sit inside the viewport near the top (no scrolling to find it),
 * not be cut off, and not be drawn over a control or over text. It takes no
 * taps, so "over" is judged by rectangles, with the same 4 px floor the
 * control-overlap check uses for a shared edge: the label straddles the
 * header's bottom line, and the header's full-height tap areas end on it.
 * Text gets a 2 px floor, since text has no tap area to excuse.
 *
 * Page content is judged where it sits with the page at the top: what
 * scrolls under the header scrolls under the label too, as under any fixed
 * bar, and is not a finding; what the label covers at the top could never be
 * scrolled free, and is.
 *
 * Sheets sit above it on purpose (VersionLabel.tsx): what a sheet draws is
 * over the label, not under it, so it is not an overlap. Whether the label
 * can be SEEN is asked separately, at its centre: with no sheet open nothing
 * may cover it; with one open it may be behind the scrim, as the header is,
 * and on a tall screen (an iPad, a phone upright) not behind the sheet itself.
 */
const VERSION_INSPECT = (wanted) => {
  // The header's label, or the screen's while the header is off screen
  // (VersionLabel.tsx): whichever is in view. Two in view is a fault.
  const all = [...document.querySelectorAll('[data-testid="app-version"]')]
  const inView = all.filter((l) => {
    const b = l.getBoundingClientRect()
    return b.bottom > 0 && b.top < window.innerHeight && b.width > 0
  })
  const label = inView[0] ?? all[0]
  if (!label) return { issues: ['version label is missing'] }
  if (inView.length > 1) return { issues: [`${inView.length} version labels are on screen at once`] }
  const issues = []
  const r = label.getBoundingClientRect()
  const cs = getComputedStyle(label)
  const shownPart = [...label.children].find((c) => getComputedStyle(c).display !== 'none')
  const text = (shownPart?.textContent ?? '').trim()
  const geo = `at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} in ${window.innerWidth}x${window.innerHeight}`
  if (text !== wanted) issues.push(`version label reads "${text}", expected "${wanted}"`)
  if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) issues.push(`version label is not visible (${geo})`)
  // Installed to the home screen, the body is padded by the status bar and
  // notch (the safe-area pass below stands in for it), and the top strip with it.
  const inset = Number.parseFloat(getComputedStyle(document.body).paddingTop) || 0
  if (r.top < inset || r.bottom > 64 + inset || r.left < 0 || r.right > window.innerWidth) issues.push(`version label is not in the top strip of the screen (${geo}, inset ${inset})`)
  // With the app's header on screen, the label hangs off its bottom line,
  // inside its width: never in the header's middle row, never above it.
  const header = label.closest('header')
  if (header) {
    const hb = header.getBoundingClientRect()
    if (!(r.top < hb.bottom && r.bottom > hb.bottom - 1 && r.top >= hb.bottom - 8)) issues.push(`version label is not on the header's bottom line: label ${Math.round(r.top)}-${Math.round(r.bottom)}, header ${Math.round(hb.top)}-${Math.round(hb.bottom)} (${geo})`)
    if (r.left < hb.left || r.right > hb.right) issues.push(`version label is outside the header's width: header ${Math.round(hb.left)}-${Math.round(hb.right)} (${geo})`)
  }
  if (label.scrollWidth > label.clientWidth + 1) issues.push(`version label is cut off: needs ${label.scrollWidth}px, has ${label.clientWidth}px`)
  const overlap = (b) => {
    const w = Math.min(r.right, b.right) - Math.max(r.left, b.left)
    const h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)
    return { w, h }
  }
  const visible = (el) => {
    const b = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01
  }
  const nameOf = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)
  // The label's own layer, and whether an element is painted in a higher one.
  const zOf = (n) => Number.parseInt(getComputedStyle(n).zIndex, 10) || 0
  const layer = label.closest('header') ?? label.closest('.fixed')
  const labelZ = layer ? zOf(layer) : 0
  /**
   * Where an element is when the page is at the top. Content in the page's
   * flow scrolls under the header, and under the label with it, as it does
   * under any fixed bar (a different layer, not a finding); what matters is
   * what the label covers where scrolling cannot free it, at the top. A
   * fixed or sticky thing (the header, a sheet) is where it is drawn.
   */
  const pinned = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const pos = getComputedStyle(n).position
      if (pos === 'fixed' || pos === 'sticky') return true
    }
    return false
  }
  const atTop = (el) => {
    const b = el.getBoundingClientRect()
    if (pinned(el)) return b
    return { left: b.left + window.scrollX, right: b.right + window.scrollX, top: b.top + window.scrollY, bottom: b.bottom + window.scrollY }
  }
  const above = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      if (n === layer) return false
      if (getComputedStyle(n).position === 'fixed' && zOf(n) > labelZ) return true
    }
    return false
  }
  // Can it be seen? Hit-test its centre with taps briefly let through to it.
  const sheet = [...document.querySelectorAll('.fixed.inset-0')].find(visible)
  label.style.pointerEvents = 'auto'
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  label.style.pointerEvents = ''
  if (top && !label.contains(top)) {
    const what = `<${top.tagName.toLowerCase()} class="${String(top.className).slice(0, 60)}">`
    const scrim = top.classList.contains('bg-scrim')
    if (!sheet) issues.push(`version label is hidden behind ${what} (${geo})`)
    else if (!scrim && window.innerHeight >= 700) issues.push(`version label is hidden behind the open sheet itself, not just its scrim: ${what} (${geo})`)
  }
  for (const el of document.querySelectorAll('button, a, select, input, textarea, [role="button"]')) {
    if (label.contains(el) || !visible(el) || above(el)) continue
    const { w, h } = overlap(atTop(el))
    if (w > 4 && h > 4) issues.push(`version label is drawn over the control "${nameOf(el)}" by ${Math.round(w)}x${Math.round(h)}px (${geo})`)
  }
  for (const el of document.querySelectorAll('p, span, h1, h2, h3, label, li, td, th, div')) {
    if (label.contains(el) || el.children.length > 0 || !(el.textContent || '').trim() || !visible(el) || above(el)) continue
    const { w, h } = overlap(atTop(el))
    if (w > 2 && h > 2) issues.push(`version label is drawn over the text "${nameOf(el)}" by ${Math.round(w)}x${Math.round(h)}px (${geo})`)
  }
  return { issues: issues.slice(0, 4) }
}

/**
 * Content a fixed bottom bar hides and scrolling cannot free.
 *
 * The shell pads the page by the tab bar's height. A screen that adds a second
 * fixed bar above it — the List button, the export bar — eats another ~56px
 * that nothing accounts for, so at maximum scroll the last row of the page
 * still sits under it and can never be read. On the listing screen that is the
 * newest variation in the queue, which is the row that matters most.
 *
 * Scrolls to the bottom, finds the highest bar pinned to the viewport floor,
 * and reports any text the bar covers there. Static analysis cannot see this
 * and a screenshot only shows it if someone looks closely.
 */
const TRAPPED = () => {
  const el = document.scrollingElement || document.documentElement
  el.scrollTop = el.scrollHeight

  // Every wide fixed bar in the lower part of the viewport — not just the one
  // touching the floor. The bug this exists to catch is precisely a *second*
  // bar stacked above the tab bar, so a floor-only test would miss it.
  const bars = []
  for (const node of document.querySelectorAll('*')) {
    if (getComputedStyle(node).position !== 'fixed') continue
    const r = node.getBoundingClientRect()
    if (r.height === 0 || r.width < window.innerWidth * 0.5) continue
    if (r.bottom < window.innerHeight * 0.6) continue
    // A full-height overlay is a sheet, not a bar; it is meant to cover.
    if (r.height > window.innerHeight * 0.5) continue
    bars.push({ node, top: r.top })
  }
  if (bars.length === 0) return { barTop: null, trapped: [], geometry: null }
  const barTop = Math.min(...bars.map((b) => b.top))
  const inBar = (node) => bars.some((b) => b.node.contains(node))

  // Leaf text only: a container's box may legitimately extend under a bar as
  // long as nothing readable sits down there.
  /**
   * The element's own scroller, if it sits inside one.
   *
   * Needed because a row scrolled out of view inside a `max-h` list still
   * reports its real position, which can be below the list's visible box. This
   * check read that as "hidden behind the bottom bar" and failed the listing
   * screen the moment a sixth variation was added to the fixtures — a false
   * positive, and one that would have sent somebody looking for a layout bug
   * that was not there. Such a row is hidden by its own list and is reachable
   * by scrolling that list, which is the design working.
   */
  const clippedByOwnScroller = (node, r) => {
    for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n)
      if (!/auto|scroll|hidden/.test(cs.overflowY)) continue
      const box = n.getBoundingClientRect()
      if (r.top >= box.bottom - 1 || r.bottom <= box.top + 1) return true
    }
    return false
  }

  /**
   * Inside a sheet drawn OVER the bar: a full-height fixed overlay stacked
   * above it. Its text is on top of the bar, not under it. This was only
   * passing by accident before: the sheet happened to sit inside a list card
   * with `overflow: hidden`, which the scroller check above mistook for a
   * clip. Studio's phone list has no card (29 Nov), and the stock sheet's
   * Price row was reported as hidden behind the List bar it covers.
   */
  const zOf = (n) => Number.parseInt(getComputedStyle(n).zIndex, 10) || 0
  const barZ = Math.max(...bars.map((b) => zOf(b.node)))
  const inSheetAboveBar = (node) => {
    for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).position !== 'fixed') continue
      if (n.getBoundingClientRect().height > window.innerHeight * 0.5 && zOf(n) > barZ) return true
    }
    return false
  }

  const trapped = []
  for (const node of document.querySelectorAll('p, span, h1, h2, h3, td, th, li, label, button, a, div')) {
    if (node.children.length > 0) continue
    const text = (node.textContent || '').trim()
    if (!text) continue
    if (inBar(node)) continue
    if (inSheetAboveBar(node)) continue
    if (getComputedStyle(node).visibility === 'hidden') continue
    // Inside a closed <details> (not its summary): nobody can read it, but
    // Chromium still gives the hidden content a box. The Profit tab's closed
    // "How this is worked out" and breakdown were reported as trapped (19 Dec).
    if (node.closest('details:not([open])') && !node.closest('summary')) continue
    const r = node.getBoundingClientRect()
    if (r.height === 0 || r.width === 0) continue
    if (clippedByOwnScroller(node, r)) continue
    // Above the bar, or scrolled off the top: either way not trapped.
    if (r.bottom <= barTop + 1 || r.top >= window.innerHeight) continue
    trapped.push({ text: text.slice(0, 40), bottom: Math.round(r.bottom) })
  }
  // Enough to diagnose a finding without a second run: whether the page could
  // scroll at all, and how much room was actually reserved below the content.
  const main = document.querySelector('main')
  return {
    barTop: Math.round(barTop),
    trapped: trapped.slice(0, 3),
    geometry: {
      vh: window.innerHeight,
      scrolled: Math.round(el.scrollTop),
      scrollable: Math.round(el.scrollHeight - el.clientHeight),
      mainBottom: main ? Math.round(main.getBoundingClientRect().bottom) : null,
      mainPadBottom: main ? getComputedStyle(main).paddingBottom : null,
      spacerCount: document.querySelectorAll('main .h-14').length,
      innerScrollers: [...document.querySelectorAll('main *')]
        .filter((n) => /auto|scroll/.test(getComputedStyle(n).overflowY))
        .map((n) => {
          const r = n.getBoundingClientRect()
          return `${n.tagName.toLowerCase()} bottom=${Math.round(r.bottom)} h=${Math.round(r.height)} maxH=${getComputedStyle(n).maxHeight}`
        })
        .slice(0, 3),
    },
  }
}

/**
 * Orders: the per-SKU summary under an opened listing (Brien, 9 Dec).
 * From 768px a table of nine columns that fits without scrolling sideways
 * (iPad 834 portrait included); below it a card per SKU with seven figures.
 * No figure cut off, 44px targets on a touch screen. Opening a SKU asks the
 * backend once (skuOrders) and shows its orders, each with Copy ID, Copy
 * phone where TikTok gave a phone, and "hidden by TikTok" where it gave
 * nothing; no two controls overlap. Run in the sweep and at 320 and 744.
 */
async function skuSummaryCheck(page, device, asked, issues, shot) {
    const opener = page.locator('li:has([role="checkbox"]) button[aria-expanded]').first()
    await opener.click()
    await page.waitForSelector('[data-sku-summary]', { timeout: 5000 }).catch(() => {})
    const sum = await page.evaluate((touch) => {
      const found = []
      const root = document.querySelector('[data-sku-summary]')
      if (!root) return { issues: ['the listing opened with no per-SKU summary'] }
      const wide = window.innerWidth >= 768
      const table = root.querySelector('[data-sku-table]')
      const cards = root.querySelector('[data-sku-cards]')
      if (wide && !table) found.push(`no per-SKU table at ${window.innerWidth}px`)
      if (!wide && !cards) found.push(`no per-SKU cards at ${window.innerWidth}px`)
      if (table && cards) found.push('table and cards both drawn')
      if (document.documentElement.scrollWidth > window.innerWidth + 1) found.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${window.innerWidth})`)
      const cut = (n) => n.scrollWidth > n.clientWidth + 1
      if (table) {
        const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim())
        const want = ['SKU', 'Cost S$', 'Total', 'Cxl | Ret', 'Net', 'Price', 'Revenue S$', 'Profit S$*', 'Orders']
        if (heads.join('|') !== want.join('|')) found.push(`table heads ${JSON.stringify(heads)}`)
        for (const th of table.querySelectorAll('thead th[scope="col"]')) if (!th.getAttribute('title')) found.push(`column "${th.textContent}" has no explanation`)
        const box = table.parentElement.getBoundingClientRect()
        const t = table.getBoundingClientRect()
        if (t.right > box.right + 1 || t.right > window.innerWidth) found.push(`the table is wider than its card (${Math.round(t.right)} > ${Math.round(box.right)})`)
        for (const td of table.querySelectorAll('tbody tr[data-sku-row] td, tfoot td')) {
          if (cut(td) || [...td.querySelectorAll('span')].some((x) => getComputedStyle(x).textOverflow !== 'ellipsis' && cut(x))) found.push(`table figure cut off: "${td.textContent}"`)
        }
        if (table.querySelectorAll('tbody tr[data-sku-row]').length < 3) found.push('fewer table rows than variations')
        if (!table.querySelector('tfoot [data-sku-totals]')) found.push('no totals line')
      }
      if (cards) {
        for (const c of cards.querySelectorAll('[data-sku-row]')) {
          const cells = c.querySelectorAll('dl > div')
          if (cells.length !== 7) found.push(`a SKU card has ${cells.length} figures, not 7`)
          for (const dd of c.querySelectorAll('dd')) if (cut(dd)) found.push(`card figure cut off: "${dd.textContent}" (${dd.scrollWidth} > ${dd.clientWidth})`)
          const r = c.getBoundingClientRect()
          if (r.right > window.innerWidth) found.push('a SKU card runs off screen')
        }
        if (!cards.querySelector('[data-sku-totals]')) found.push('no totals card')
      }
      for (const b of root.querySelectorAll('button[aria-label^="Orders for "]')) {
        const r = b.getBoundingClientRect()
        if (touch && r.height < 43.5) found.push(`"${b.getAttribute('aria-label')}" is ${Math.round(r.height)}px tall, under 44`)
      }
      if (!root.querySelector('[data-sku-legend]')) found.push('no legend for the columns')
      // Said on screen, not in a tooltip a touch screen never shows (review, 9 Dec).
      const note = root.querySelector('[data-freight-note]')
      if (!note || note.closest('details') || !/before freight and delivery/.test(note.textContent) || note.getBoundingClientRect().height < 1) found.push('profit does not say on screen that it is before freight and delivery')
      const tot = root.querySelector('[data-sku-totals]')
      if (!tot || !/total cost/i.test(tot.textContent)) found.push('the Total line\'s cost is not labelled "total cost" on screen')
      // Cancelled easy to spot (10 Dec): a summary line first, the SKUs with
      // anything cancelled or returned on top, their Cxl | Ret a pill.
      const top = root.querySelector('[data-sku-topline]')
      if (!top || root.firstElementChild !== top) found.push('no summary line above the table')
      else {
        if (!/\d+ cancelled/.test(top.textContent) || !/\d+ returned/.test(top.textContent)) found.push(`the summary line does not say cancelled and returned: "${top.textContent}"`)
        if (top.getBoundingClientRect().right > window.innerWidth + 0.5 || [...top.querySelectorAll('span')].some(cut)) found.push('the summary line runs off or cuts a figure')
      }
      const rows = [...root.querySelectorAll('[data-sku-row]')]
      const lost = rows.map((r) => !!r.querySelector('[data-lost]'))
      if (!lost[0]) found.push('the SKU with cancellations is not first')
      if (lost.indexOf(false) !== -1 && lost.slice(lost.indexOf(false)).some(Boolean)) found.push(`a SKU with cancellations sits below one without: ${lost.join(',')}`)
      for (const p of root.querySelectorAll('[data-lost]')) {
        const bg = getComputedStyle(p).backgroundColor
        if (!bg || bg === 'rgba(0, 0, 0, 0)') found.push(`the Cxl | Ret pill "${p.textContent}" has no fill`)
        if (cut(p)) found.push(`the Cxl | Ret pill "${p.textContent}" is cut`)
      }
      // The listing card names the cancelled SKUs; a phone stops at three.
      const pill = document.querySelector('[data-cancelled]')
      if (!pill) found.push('the listing card does not show its cancelled units as a pill')
      else {
        const said = [...pill.querySelectorAll('span')].filter((x) => x.getBoundingClientRect().width > 0).map((x) => x.textContent).join('')
        const want = window.innerWidth >= 768 ? ' (F20 ×2, F38 ×2, F44, F51, F60)' : ' (F20 ×2, F38 ×2, F44, +2 more)'
        if (said !== want) found.push(`the card names the cancelled SKUs as "${said}", not "${want}"`)
        const pr = pill.getBoundingClientRect()
        if (pr.right > window.innerWidth + 0.5 || pr.left < 0) found.push('the cancelled pill runs off the screen')
      }
      return { issues: found }
    }, device.touch)
    sum.issues.forEach((i) => issues.push(`Orders per-SKU: ${i}`))
    // The opened listing alone (its card and the per-SKU table), for looking at.
    if (shot) await page.locator('li:has([data-sku-summary])').first().screenshot({ path: shot.replace(/\.png$/, '-card.png') }).catch(() => {})

    const askedBefore = asked.length
    await page.locator('[data-sku-summary] button[aria-label^="Orders for "]').first().click()
    await page.waitForSelector('[data-sku-orders]', { timeout: 5000 }).catch(() => {})
    const skuAsks = asked.slice(askedBefore).filter((a) => a === 'skuOrders').length
    if (skuAsks !== 1) issues.push(`Orders per-SKU: opening a SKU asked skuOrders ${skuAsks} times, not once`)
    const ord = await page.evaluate((touch) => {
      const found = []
      const panel = document.querySelector('[data-sku-orders]')
      if (!panel) return { issues: ['a SKU opened with no orders'] }
      const lines = [...panel.querySelectorAll('[data-order]')]
      if (lines.length !== 3) found.push(`${lines.length} order lines, not 3`)
      const ids = panel.querySelectorAll('button[aria-label^="Copy order ID "]')
      const phones = panel.querySelectorAll('button[aria-label^="Copy phone "]')
      if (ids.length !== 3) found.push(`${ids.length} Copy ID buttons for 3 orders`)
      // Three buyers: a whole phone, a masked one ("(+65)9***01": nothing to copy) and none.
      if (phones.length !== 1) found.push(`${phones.length} Copy phone buttons for 1 unmasked phone`)
      for (const b of phones) if (b.getAttribute('aria-label').includes('*')) found.push(`Copy offered for a masked phone: ${b.getAttribute('aria-label')}`)
      if (!/hidden by TikTok/.test(panel.textContent)) found.push('a blank buyer field does not say "hidden by TikTok"')
      const buttons = [...panel.querySelectorAll('button')]
      const rects = buttons.map((b) => b.getBoundingClientRect())
      rects.forEach((r, i) => {
        if (touch && (r.width < 43.5 || r.height < 43.5)) found.push(`"${buttons[i].textContent}" is ${Math.round(r.width)}x${Math.round(r.height)}, under 44px`)
        if (r.right > window.innerWidth + 0.5 || r.left < 0) found.push(`"${buttons[i].textContent}" is off screen`)
        for (let j = i + 1; j < rects.length; j++) {
          const o = rects[j]
          if (r.left < o.right - 0.5 && o.left < r.right - 0.5 && r.top < o.bottom - 0.5 && o.top < r.bottom - 0.5) found.push(`"${buttons[i].textContent}" overlaps "${buttons[j].textContent}"`)
        }
      })
      for (const line of lines) {
        const r = line.getBoundingClientRect()
        if (r.right > window.innerWidth + 0.5) found.push(`order ${line.getAttribute('data-order')} runs off screen`)
        const id = line.querySelector('.font-mono')
        const ir = id?.getBoundingClientRect()
        for (const b of line.querySelectorAll('button')) {
          const br = b.getBoundingClientRect()
          if (ir && ir.right > br.left + 0.5 && br.right > ir.left + 0.5 && ir.bottom > br.top + 0.5 && br.bottom > ir.top + 0.5) found.push(`order ID ${id.textContent} is drawn under "${b.textContent}"`)
        }
        if (id && (id.scrollWidth > id.clientWidth + 1 || id.textContent !== line.getAttribute('data-order'))) found.push(`order ID ${line.getAttribute('data-order')} is cut short`)
        // The outcome (sold, cancelled, refunded, awaiting payment) whole: an
        // ellipsis is allowed elsewhere, not on the word that says what happened.
        const meta = line.querySelector('[data-order-meta]')
        const out = line.querySelector('[data-outcome]')
        if (!meta || !out) found.push(`order ${line.getAttribute('data-order')} shows no outcome`)
        else {
          const mr = meta.getBoundingClientRect()
          const or = out.getBoundingClientRect()
          if (meta.scrollWidth > meta.clientWidth + 1 || getComputedStyle(meta).textOverflow === 'ellipsis' || or.right > mr.right + 0.5 || or.width < 1) found.push(`order ${line.getAttribute('data-order')}: outcome "${out.textContent}" is cut off`)
        }
      }
      return { issues: found }
    }, device.touch)
    ord.issues.forEach((i) => issues.push(`Orders per-SKU: ${i}`))
    if (shot) await page.screenshot({ path: shot, fullPage: true }).catch(() => {})
    // Closed again, so the sweep below starts from the page as it loaded.
    await page.locator('[data-sku-summary] button[aria-label^="Orders for "]').first().click()
    await opener.click()
    await page.waitForTimeout(200)
}

let failures = 0
let clicked = 0
let checked = 0
const seenControls = new Set()

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })
// Only for screens marked fakeCamera: a camera that grants itself and draws
// Chromium's test pattern, so Bulk Add's viewfinder is swept live.
let camBrowser = null
const browserFor = async (screen) => {
  if (!screen.fakeCamera) return browser
  camBrowser ??= await chromium.launch({
    executablePath: '/opt/pw-browsers/chromium',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  })
  return camBrowser
}

// Classic in both themes, then Studio (the new display style, 29 Nov) in
// dark on the smallest phone, a usual phone and the iPad both ways: Studio
// changes layout, so it needs the narrow and the wide case swept too.
const PASSES = [
  { theme: 'dark', skin: 'classic' },
  { theme: 'day', skin: 'classic' },
  { theme: 'dark', skin: 'studio' },
]
for (const { theme, skin } of ROTATION_ONLY ? [] : PASSES) {
  for (const device of DEVICES) {
    // Only sweep every device in dark; day is about colour, not layout, so one
    // phone and one tablet prove it without quintupling the run.
    if (theme === 'day' && !['iPhone 15', 'iPad Pro 11 land'].includes(device.name)) continue
    if (skin === 'studio' && !['iPhone SE', 'iPhone 15', 'iPad Pro 11', 'iPad Pro 11 land'].includes(device.name)) continue

    for (const screen of SCREENS) {
      if (ONLY && screen.id !== ONLY) continue
      if (screen.skins && !screen.skins.includes(skin)) continue
      // A Classic sweep of a screen named for only some devices.
      if (skin === 'classic' && screen.classicDevices && !screen.classicDevices.includes(device.name)) continue
      // The word pad's own screens, only while it is switched on.
      if (screen.wordpad && !WORDPAD_ON) continue
      if (screen.ads && !ADS_ON) continue
      const context = await (await browserFor(screen)).newContext({
        viewport: { width: device.width, height: device.height },
        deviceScaleFactor: device.dpr,
        hasTouch: device.touch,
        isMobile: device.touch,
      })
      // Copy buttons write to the clipboard; Chromium refuses that unasked.
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://localhost:${PORT}` }).catch(() => {})

      // Every backend action the page asked for, in order. Used to tell a
      // control that DID something from one that merely looked like it might.
      const asked = []

      // The backend, and only the backend. Anything else the page reaches for
      // is a finding in itself, so it is left to fail loudly.
      await context.route('**script.google.com/**', (route) => {
        const url = new URL(route.request().url())
        const action = url.searchParams.get('action') ?? ''
        asked.push(action)
        const body = replyFor(action, route.request(), screen.replies ?? REPLIES)
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(body === undefined ? { _status: 400, error: `audit: no mock for "${action}"` } : body),
        })
      })
      await context.addInitScript(
        ([tok, mode, look]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          // The listing this phone streams on, so the live sales pill shows
          // its LIVE rather than only the other rooms.
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.theme', mode)
          localStorage.setItem('tikshop.skin', look)
        },
        [session, theme, skin],
      )
      /**
       * Copies, counted. A Copy button's effect is on the clipboard, not on
       * the page or the backend, so without this the "did nothing" check below
       * can only see its "Copied" label — and when one row's label turns back
       * to Copy in the same moment another's turns to Copied, the page is the
       * same length and a working button is reported dead (Orders, 9 Dec).
       * Only a copy that went through counts, by either route the app uses.
       */
      await context.addInitScript(() => {
        window.__auditCopies = []
        const clip = navigator.clipboard
        const write = clip?.writeText?.bind(clip)
        if (write) clip.writeText = async (t) => {
          await write(t)
          window.__auditCopies.push(String(t))
        }
        const exec = document.execCommand.bind(document)
        document.execCommand = (cmd, ...rest) => {
          const ok = exec(cmd, ...rest)
          if (ok && String(cmd).toLowerCase() === 'copy') {
            window.__auditCopies.push(document.activeElement?.value ?? String(window.getSelection() ?? ''))
          }
          return ok
        }
      })

      // The in-app camera's shutter takes a full photo where the browser can
      // (6 Dec, "the photos all come out hazy"), not a copy of the preview.
      // Counted, so a shutter that quietly fell back to the frame is a finding.
      if (screen.fakeCamera) {
        await context.addInitScript(() => {
          window.__auditPhotos = { asked: 0, got: 0 }
          // Every camera stream the page starts: each one is a "Camera access
          // allowed" banner on Chrome for iPhone.
          window.__auditStreams = 0
          const md = navigator.mediaDevices
          const gum = md?.getUserMedia?.bind(md)
          // And their camera tracks, to check a parked camera really goes off.
          window.__auditTracks = []
          if (gum) md.getUserMedia = async (c) => {
            if (c?.video) window.__auditStreams++
            const s = await gum(c)
            window.__auditTracks.push(...s.getVideoTracks())
            return s
          }
          const take = globalThis.ImageCapture?.prototype?.takePhoto
          if (!take) return
          globalThis.ImageCapture.prototype.takePhoto = async function (...a) {
            window.__auditPhotos.asked++
            const blob = await take.apply(this, a)
            window.__auditPhotos.got++
            return blob
          }
        })
      }

      const page = await context.newPage()
      const noise = []
      page.on('console', (m) => {
        if (m.type() !== 'error') return
        const text = m.text()
        // Google Identity Services is not loaded in the audit, and the service
        // worker has no origin to register against. Neither is the app.
        if (/gsi|accounts\.google|service ?worker|Failed to load resource/i.test(text)) return
        noise.push(text)
      })
      page.on('pageerror', (e) => noise.push(`pageerror: ${e.message}`))
      // A confirm or alert is the app answering a click ("Discard 4
      // photos?"): counted, then dismissed, so the guard keeps what it guards.
      let dialogs = 0
      page.on('dialog', (d) => {
        dialogs++
        d.dismiss().catch(() => {})
      })
      // A file picker opening is the control doing its job ("Upload Excel or
      // CSV"): the phone's own chooser is the answer, not a change on the page.
      page.on('filechooser', () => {
        dialogs++
      })

      await page.goto(`http://localhost:${PORT}${screen.path}`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(250)
      await screen.setup(page)

      // The screenshot is taken here, before anything is clicked. Taken
      // after the sweep it shows whatever the last click left behind — a
      // day-mode run screenshotted in dark because the sweep pressed the
      // theme buttons. A shot of the screen as it loads is the reviewable one.
      const look = skin === 'studio' ? 'studio-' : ''
      if (SHOTS) await page.screenshot({ path: `${OUT}/${look}${theme}-${device.name.replace(/\s+/g, '-')}-${screen.id}.png`, fullPage: process.env.SHOTS_FULL === '1' })

      const label = `${look}${theme}/${device.name}/${screen.id}`
      const report = await page.evaluate(INSPECT)
      checked += report.controls.length
      report.controls.forEach((c) => seenControls.add(`${screen.id}:${c.name || '(unnamed)'}`))

      const issues = []
      // A screen with nothing on it means the app never rendered — which is
      // exactly the kind of silence an audit must not report as a pass.
      if (report.controls.length === 0) issues.push('no controls rendered at all — the screen did not load')
      if (report.overflow > 0) issues.push(`page scrolls sideways by ${report.overflow}px`)
      report.escaped.forEach((e) => issues.push(`escapes right edge: <${e.tag}> ${e.cls} → ${e.right}px`))
      report.dead.forEach((d) => issues.push(`dead link: "${d.name}" href=${JSON.stringify(d.href)}`))
      report.unnamed.forEach((u) => issues.push(`unnamed ${u.tag} ${u.w}x${u.h}`))
      report.overlapping.forEach((o) => issues.push(`controls drawn over each other: "${o.a}" and "${o.b}" share ${o.by}`))
      report.spilling.forEach((t) => issues.push(`text painted outside its box, nothing clipping it: <${t.tag}> "${t.text}" needs ${t.by}px more than its ${t.box}px`))
      if (device.touch) report.small.forEach((s) => issues.push(`small target: <${s.tag}> "${s.name}" ${s.w}x${s.h}`))

      // The build's version, readable on this screen without scrolling.
      ;(await page.evaluate(VERSION_INSPECT, versionWanted(device.width))).issues.forEach((i) => issues.push(i))
      /**
       * Orders: Copy beside every listing ID (Brien, 9 Dec), in both looks.
       * One per listing with an ID; a 44px target on a touch screen; its chip
       * drawn whole, inside its card and the screen, after the ID and on the
       * ID's own line rather than wrapped away from it. A tap copies that
       * listing's ID and nothing else: the row's export tick stays as it was
       * and no drill-down is fetched.
       */
      if (screen.id === 'orders') {
        const copy = await page.evaluate((touch) => {
          const found = []
          const listed = document.querySelectorAll('[role="checkbox"][aria-label^="Export "]').length
          const buttons = [...document.querySelectorAll('button[aria-label^="Copy listing ID "]')]
          const out = { listed, count: buttons.length, issues: found, first: null }
          for (const b of buttons) {
            const id = b.getAttribute('aria-label').replace('Copy listing ID ', '')
            const r = b.getBoundingClientRect()
            const chip = (b.firstElementChild ?? b).getBoundingClientRect()
            const card = b.closest('li')?.getBoundingClientRect()
            // The ID's own text node: the nearest element before Copy that reads exactly the ID.
            const idEl = [...(b.closest('li')?.querySelectorAll('p, span') ?? [])].find((n) => n.textContent === id && !n.contains(b))
            const t = idEl?.getBoundingClientRect()
            if (touch && (r.width < 43.5 || r.height < 43.5)) found.push(`Copy for ${id} is ${Math.round(r.width)}x${Math.round(r.height)}, under 44px`)
            if (chip.left < 0 || chip.right > window.innerWidth + 0.5) found.push(`Copy for ${id} is drawn off screen (${Math.round(chip.left)}-${Math.round(chip.right)}px)`)
            if (card && (chip.left < card.left || chip.right > card.right || chip.top < card.top || chip.bottom > card.bottom)) found.push(`Copy for ${id} is drawn outside its card`)
            if (!t) found.push(`Copy for ${id}: the ID itself is not shown beside it`)
            else {
              if (chip.left < t.right - 0.5) found.push(`Copy for ${id} is drawn over or before the ID (${Math.round(chip.left)} < ${Math.round(t.right)})`)
              const mid = (chip.top + chip.bottom) / 2
              if (mid < t.top || mid > t.bottom) found.push(`Copy for ${id} is not on the ID's line`)
              if (t.width > 0 && idEl.scrollWidth > idEl.clientWidth + 1 && getComputedStyle(idEl).textOverflow !== 'ellipsis') found.push(`the ID ${id} is cut off`)
            }
            if (!out.first) out.first = id
          }
          return out
        }, device.touch)
        if (copy.count === 0) issues.push('Orders: no Copy beside any listing ID')
        else if (copy.count !== copy.listed) issues.push(`Orders: ${copy.count} Copy buttons for ${copy.listed} listings with an ID`)
        copy.issues.forEach((i) => issues.push(`Orders: ${i}`))
        if (copy.first) {
          const tick = page.locator('[role="checkbox"][aria-label^="Export "]').first()
          const tickBefore = await tick.getAttribute('aria-checked')
          const askedBefore = asked.length
          const copiesBefore = await page.evaluate(() => window.__auditCopies.length)
          // The first row's Copy belongs to the first row's tick.
          await page.locator(`button[aria-label="Copy listing ID ${copy.first}"]`).click()
          await page.waitForTimeout(150)
          const got = await page.evaluate((n) => window.__auditCopies.slice(n), copiesBefore)
          if (got.length !== 1 || got[0] !== copy.first) issues.push(`Orders: Copy put ${JSON.stringify(got)} on the clipboard, not "${copy.first}"`)
          const said = await page.locator(`button[aria-label="Copied listing ID ${copy.first}"]`).count()
          if (!said) issues.push('Orders: Copy did not say Copied')
          if ((await tick.getAttribute('aria-checked')) !== tickBefore) issues.push('Orders: Copy ticked or unticked the row for export')
          if (asked.length !== askedBefore) issues.push(`Orders: Copy also asked the backend for ${asked.slice(askedBefore).join(', ')} (opened the row)`)
          // Back to how it loaded, so the sweep below starts from the same page.
          await page.waitForTimeout(1600)
        }
      }

      if (screen.id.startsWith('listing-') && ['listing-select', 'listing-hide-confirm', 'listing-arrange', 'listing-sort'].includes(screen.id)) {
        await listOrderCheck(page, screen.id, device, asked, issues)
      }

      if (screen.id === 'orders') await skuSummaryCheck(page, device, asked, issues, SHOTS ? `${OUT}/orders-sku-${look}${theme}-${device.name.replace(/\s+/g, '-')}.png` : '')

      if (screen.id === 'more-about') {
        const about = await page.locator('[data-testid="about-version"]').textContent().catch(() => null)
        if (about?.trim() !== VERSION.label) issues.push(`About shows the version as "${about}", expected "${VERSION.label}"`)
      }

      // The word pad must never cover the name it is building: the field (and
      // the row under it) sits wholly above the pad, and inside the viewport.
      if (screen.surface === '.wp-pad') {
        const cover = await page.evaluate(() => {
          const pad = document.querySelector('.wp-pad')
          const field = document.querySelector('[aria-label="Variant name, built with the word pad"]')
          if (!pad || !field) return { missing: !pad ? 'the pad did not open' : 'no token field' }
          const p = pad.getBoundingClientRect()
          const f = field.getBoundingClientRect()
          return { padTop: Math.round(p.top), fieldTop: Math.round(f.top), fieldBottom: Math.round(f.bottom), vh: window.innerHeight }
        })
        if (cover.missing) issues.push(`word pad: ${cover.missing}`)
        else if (cover.fieldBottom > cover.padTop || cover.fieldTop < 0) {
          issues.push(`word pad covers the name field: field ${cover.fieldTop}-${cover.fieldBottom}px, pad top ${cover.padTop}px, viewport ${cover.vh}px`)
        }
      }

      // Bulk Add in Studio must have drawn its photos and the design strip,
      // or the sweep below would pass an empty sheet.
      if (screen.id === 'listing-bulk') {
        const got = await page.evaluate(() => ({
          strip: !!document.querySelector('[aria-label^="Design words for"]'),
          tiles: document.querySelectorAll('input[aria-label^="Design for"]').length,
          chips: document.querySelectorAll('[aria-label^="Design words for"] [aria-label="Words"] button').length,
        }))
        if (got.tiles !== 4) issues.push(`bulk add: expected 4 photos, found ${got.tiles}`)
        if (WORDPAD_ON && skin === 'studio') {
          if (!got.strip) issues.push('bulk add: the design strip did not appear')
          else if (got.chips === 0) issues.push('bulk add: the design strip has no words')
        } else {
          // Word pad off: no strip, and each row its own Qty and remove.
          if (got.strip) issues.push('bulk add: the design strip is showing with the word pad off')
          const rows = await page.evaluate(() => ({
            qty: document.querySelectorAll('input[aria-label^="Qty for"]').length,
            remove: document.querySelectorAll('button[aria-label^="Remove photo"]').length,
          }))
          if (rows.qty !== 4) issues.push(`bulk add: expected a Qty for each of 4 photos, found ${rows.qty}`)
          if (rows.remove !== 4) issues.push(`bulk add: expected a remove for each of 4 photos, found ${rows.remove}`)
        }
      }

      // The Ads tab: only in Studio (the audit signs in as an admin), never in
      // Classic, and only while its flag is on.
      {
        const tab = await page.evaluate(() => document.querySelectorAll('a[href="/ads"]').length)
        const want = ADS_ON && skin === 'studio'
        if (want && tab === 0) issues.push('ads: the Ads tab is missing for an admin in Studio')
        if (!want && tab > 0) issues.push(`ads: an Ads tab is showing ${skin === 'classic' ? 'in Classic' : 'with the flag off'}`)
      }
      if (screen.ads) {
        const got = await page.evaluate(() => ({
          banner: document.body.textContent.includes('Prototype — test data, not your real ads.'),
          campaigns: document.querySelectorAll('button[aria-label^="Open "]').length,
          dialog: !!document.querySelector('[role="dialog"]'),
          topup: [...document.querySelectorAll('[data-topup-url]')].map((b) => b.getAttribute('data-topup-url')),
          tiktokLinks: [...document.querySelectorAll('a[href*="tiktok"]')].map((a) => a.getAttribute('href')),
        }))
        if (!got.banner) issues.push('ads: the "Prototype — test data" banner is not showing')
        if (got.campaigns === 0) issues.push('ads: no campaigns drawn')
        const sheetless = ['ads', 'ads-live-figures']
        if (!sheetless.includes(screen.id) && !got.dialog) issues.push(`ads: the sheet for ${screen.id} did not open`)
        if (screen.id.startsWith('ads-live')) {
          const live = await page.evaluate(() => ({
            wheels: document.querySelectorAll('[role="spinbutton"]').length,
            calendar: [...document.querySelectorAll('[aria-current="date"]')].filter((el) => el.getBoundingClientRect().width > 0).length,
            header: [...document.querySelectorAll('button[aria-label$="Change the live window"]')].map((b) => b.textContent.trim()),
            chart: document.body.textContent.includes('Spend vs GMV · by hour'),
            // A wheel row in the band, read back: the wheel is on a real value.
            valueText: document.querySelector('[role="spinbutton"]')?.getAttribute('aria-valuetext') ?? '',
          }))
          if (screen.id === 'ads-live-wheel' && (live.wheels !== 3 || !live.valueText)) issues.push(`ads live: expected 3 time wheels with a value, found ${live.wheels}`)
          if (screen.id === 'ads-live' && live.calendar !== 1) issues.push(`ads live: the calendar is not showing today (found ${live.calendar})`)
          if (screen.id === 'ads-live-figures') {
            if (!/^Live · .+ – now, 2 h/.test(live.header[0] ?? '')) issues.push(`ads live: the header reads ${JSON.stringify(live.header[0] ?? 'nothing')}, not "Live · … – now, 2 h"`)
            if (!live.chart) issues.push('ads live: the chart is not by hour')
            if (got.dialog) issues.push('ads live: the sheet stayed open after Apply')
          }
        }
        got.tiktokLinks.forEach((h) => issues.push(`ads: a link to TikTok the phone could hand to its app: ${h}`))
        if (screen.id === 'ads-topup') {
          if (got.topup.length !== 2) issues.push(`ads: expected 2 top-up pages, found ${got.topup.length}`)
          for (const u of got.topup) {
            const host = (() => { try { return new URL(u).hostname } catch { return '' } })()
            if (!['ads.tiktok.com', 'business.tiktok.com'].includes(host)) issues.push(`ads: top-up opens ${u}, not TikTok's web payment page`)
          }
        }
      }

      // Word pad off: none of it on any Studio screen.
      if (!WORDPAD_ON && skin === 'studio') {
        const pad = await page.evaluate(() =>
          [
            document.querySelector('.wp-pad') && 'the pad',
            document.querySelector('[aria-label^="Design words for"]') && 'the design strip',
            [...document.querySelectorAll('button')].some((b) =>
              /^(Switch to word pad|✎ Edit|\+ Add word)$/.test((b.getAttribute('aria-label') || b.textContent || '').trim()),
            ) && 'a word pad button',
          ].filter(Boolean),
        )
        pad.forEach((what) => issues.push(`word pad is off, but ${what} is showing`))
      }

      // Bulk Add's camera: live, inside the sheet (not the whole screen), still
      // open after two shots, and each shot a row with its own quantity.
      if (screen.id === 'listing-bulk-camera') {
        const got = await page.evaluate(() => {
          const finder = document.querySelector('[data-testid="bulk-viewfinder"]')
          const video = finder?.querySelector('video')
          const r = finder?.getBoundingClientRect()
          return {
            finder: !!finder,
            playing: !!video && video.videoWidth > 0,
            width: r ? Math.round(r.width) : 0,
            vw: window.innerWidth,
            vh: window.innerHeight,
            height: r ? Math.round(r.height) : 0,
            qty: document.querySelectorAll('input[aria-label^="Qty for"]').length,
            // Take, under the thumb, inside the visible part of the sheet.
            shutter: (() => {
              const b = [...(finder?.querySelectorAll('button') ?? [])].find((x) => x.textContent?.trim() === 'Take')
              if (!b) return null
              const t = b.getBoundingClientRect()
              let box = { top: 0, bottom: window.innerHeight }
              for (let p = b.parentElement; p; p = p.parentElement) {
                const o = getComputedStyle(p).overflowY
                if (o === 'auto' || o === 'scroll') {
                  const pr = p.getBoundingClientRect()
                  box = { top: Math.max(box.top, pr.top), bottom: Math.min(box.bottom, pr.bottom) }
                }
              }
              // Nothing laid over Take takes its taps: the tap-to-focus layer
              // (FocusTap, 6 Dec) stops above the button strip.
              const hit = document.elementFromPoint((t.left + t.right) / 2, (t.top + t.bottom) / 2)
              const onTop = !hit || hit === b || b.contains(hit)
              return { top: Math.round(t.top), bottom: Math.round(t.bottom), boxTop: Math.round(box.top), boxBottom: Math.round(box.bottom), onTop, hit: hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 60)}` : '' }
            })(),
            count: finder?.querySelector('[role="status"]')?.textContent?.match(/(\d+) in batch/)?.[1] ?? null,
            photos: window.__auditPhotos ?? null,
            used: window.__tikshopCamera ?? null,
          }
        })
        if (!got.finder) issues.push('bulk camera: the in-app viewfinder did not open')
        else {
          // Classic draws it in Classic's look (7 Dec): its square beside its
          // own bordered buttons, never Studio's pills laid over the picture.
          if (skin === 'classic') {
            const look = await page.evaluate(() => {
              const finder = document.querySelector('[data-testid="bulk-viewfinder"]')
              const square = finder?.querySelector('.bulk-camera-classic')
              const take = [...(finder?.querySelectorAll('button') ?? [])].find((x) => x.textContent?.trim() === 'Take')
              const sr = square?.getBoundingClientRect()
              const tr = take?.getBoundingClientRect()
              return {
                square: !!square,
                studio: !!finder?.querySelector('.bulk-camera-square, .rounded-\\[28px\\]'),
                takeInSquare: !!(sr && tr && tr.left < sr.right && tr.top < sr.bottom && tr.bottom > sr.top),
                takeBordered: !!take && getComputedStyle(take).borderTopWidth !== '0px',
              }
            })
            if (!look.square) issues.push('bulk camera (classic): no Classic square in the viewfinder')
            if (look.studio) issues.push('bulk camera (classic): Studio\'s viewfinder drawn in Classic')
            if (look.takeInSquare) issues.push('bulk camera (classic): Take is laid over the picture, not beside it')
            if (!look.takeBordered) issues.push('bulk camera (classic): Take is not Classic\'s bordered button')
          }
          if (!got.playing) issues.push('bulk camera: the viewfinder shows no picture')
          if (got.width >= got.vw && got.height >= got.vh) issues.push(`bulk camera: viewfinder fills the screen (${got.width}x${got.height})`)
          if (got.qty !== 2) issues.push(`bulk camera: expected 2 photos with a quantity after two shots, found ${got.qty}`)
          if (got.count !== '2') issues.push(`bulk camera: the count reads ${got.count ?? 'nothing'}, expected 2`)
          // Chromium's fake camera takes photos, so both shots must be photos.
          if (!got.photos || got.photos.got < 2)
            issues.push(`bulk camera: the shutter took ${got.photos?.got ?? 0} full photos of 2 shots (asked ${got.photos?.asked ?? 0}); it fell back to copying the preview`)
          // And used them: a photo taken but then refused (sideways, too
          // small, another scene) is the preview copy again (review, 6 Dec).
          else if (!got.used || got.used.still + got.used.turned < 2)
            issues.push(`bulk camera: ${got.used ? got.used.still + got.used.turned : 0} of 2 shots used the full photo (${JSON.stringify(got.used?.problems ?? {})}); the rest were the preview copy`)
          const s = got.shutter
          if (!s) issues.push('bulk camera: no Take button in the viewfinder')
          else if (s.top < s.boxTop - 1 || s.bottom > s.boxBottom + 1)
            issues.push(`bulk camera: Take is out of view after the shots (y ${s.top}–${s.bottom}, visible ${s.boxTop}–${s.boxBottom})`)
          else if (!s.onTop) issues.push(`bulk camera: something covers Take and takes its taps (${s.hit})`)
        }
      }

      // No control a double tap would zoom (iPad, 7 Dec: "after it takes the
      // photo the screen seems to zoom in"). html's touch-action stops at the
      // first box that scrolls, and both iPad cameras sit in one; with pinch
      // locked a zoomed page cannot be pinched back (tools/double-tap-zoom.mjs).
      {
        const zoomable = await page.evaluate(doubleTapZoomable).catch(() => [])
        if (zoomable.length) issues.push(`double tap zooms the page on: ${zoomable.map((z) => `"${z}"`).join(', ')}`)
      }

      // The single listing's camera: the shot is in the square, the camera
      // closed, and it was a full photo.
      if (screen.id === 'listing-camera') {
        const got = await page.evaluate(() => ({
          photo: !!document.querySelector('img[alt="Product"]'),
          video: !!document.querySelector('video'),
          photos: window.__auditPhotos ?? null,
          streams: window.__auditStreams ?? null,
          used: window.__tikshopCamera ?? null,
          enhance: window.__tikshopEnhance ? JSON.parse(JSON.stringify(window.__tikshopEnhance)) : null,
        }))
        if (!got.photo) issues.push('single camera: no photo in the square after Take')
        // The shot went through auto-enhance (on by default), without an error.
        if (!got.enhance || got.enhance.done < 1)
          issues.push(`single camera: the shot was not auto-enhanced (${JSON.stringify(got.enhance)})`)
        else if (got.enhance.errors) issues.push(`single camera: auto-enhance failed (${JSON.stringify(got.enhance.problems)})`)
        if (got.video) issues.push('single camera: the camera is still live after Take')
        if (got.photos?.asked >= 3 && got.streams !== 1)
          issues.push(`single camera: 3 shots in a row started the camera ${got.streams} times, not once (each start is a "Camera access allowed" banner on Chrome for iPhone)`)
        else if (!got.photos || got.photos.asked < 3)
          issues.push(`single camera: 3 shots in a row were not all taken (${got.photos?.asked ?? 0} asked)`)
        // A reused camera keeps taking full photos (its ImageCapture is kept per track).
        if (got.photos?.asked >= 3 && got.photos.got < 3)
          issues.push(`single camera: ${got.photos.got} of 3 shots on the reused camera were full photos`)
        // The camera kept warm is still on, and pagehide switches it off.
        const off = await page.evaluate(() => {
          const tracks = window.__auditTracks ?? []
          const before = tracks.filter((t) => t.readyState === 'live').length
          window.dispatchEvent(new Event('pagehide'))
          return { before, after: tracks.filter((t) => t.readyState === 'live').length }
        })
        if (off.before !== 1) issues.push(`single camera: ${off.before} camera tracks on after the shots, not the 1 kept warm`)
        if (off.after !== 0) issues.push(`single camera: ${off.after} camera tracks still on after pagehide`)
        if (!got.photos || got.photos.got < 1)
          issues.push(`single camera: the shutter took no full photo (asked ${got.photos?.asked ?? 0}); it fell back to copying the preview`)
        else if (!got.used || got.used.still + got.used.turned < 1)
          issues.push(`single camera: the full photo was taken but not used (${JSON.stringify(got.used?.problems ?? {})}); the preview copy was listed`)
      }

      // Scroll to the bottom and check nothing readable is stranded under a
      // fixed bar. Done after the screenshot so the shot is of the top.
      const cover = await page.evaluate(TRAPPED)
      cover.trapped.forEach((t) =>
        issues.push(`hidden behind the bottom bar at full scroll: "${t.text}" (bottom ${t.bottom}px, bar top ${cover.barTop}px)`),
      )
      if (cover.trapped.length) issues.push(`  geometry: ${JSON.stringify(cover.geometry)}`)
      await page.evaluate(() => { (document.scrollingElement || document.documentElement).scrollTop = 0 })

      /**
       * When a modal is open, the clickable surface IS the modal.
       *
       * A sheet's scrim covers the page on purpose, so every control behind it
       * is unclickable and correctly so. Sweeping the whole page with a sheet
       * open reported sixty-three failures that were all the design working.
       *
       * Not the same finding as the Escape one: that was about a sheet with no
       * way out at all. Here there is a close button and Escape, and the audit
       * simply has to look in the right place. Scoping this way also means
       * every overlay gets properly swept rather than only the controls that
       * happen to be reachable around it.
       */
      const overlay = page.locator('.fixed.inset-0').last()
      const modal = (await overlay.count()) > 0 && (await overlay.isVisible().catch(() => false))
      // A screen can name its own surface: the word pad closes when anything
      // outside it is tapped, exactly as a keyboard does.
      const own = screen.surface ? page.locator(screen.surface).first() : null
      const ownShown = own && (await own.count()) > 0 && (await own.isVisible().catch(() => false))
      if (screen.surface && !ownShown) issues.push(`${screen.surface} did not open, so nothing in it was pressed`)
      const surface = ownShown ? own : modal ? overlay : page

      // Click everything safe, and require the app to survive it.
      const buttons = await surface.locator('button:visible').all()
      for (const button of buttons) {
        /**
         * Read the name defensively, because the list is a snapshot.
         *
         * Every control was enumerated before any of them was clicked, and a
         * click can remove the rest: pressing +10 in the stock sheet closes
         * the sheet and detaches every other button in it. Playwright then
         * waits its full 30 second default for the element to reappear and
         * throws — and this read sat OUTSIDE the try below, so one detached
         * control killed the entire run rather than being skipped. It took
         * adding a sheet to surface it; it was never specific to sheets.
         */
        const name = await button
          .getAttribute('aria-label', { timeout: 1000 })
          .then((label) => label || button.textContent({ timeout: 1000 }))
          .then((text) => (text || '').trim())
          .catch(() => null)
        // Gone since the snapshot. Not a finding: the app did what it was
        // asked, and what replaced it is checked on the next screen anyway.
        if (name === null) continue
        if (!name || isDestructive(name)) continue
        // A sheet's backdrop sits under its panel: a click lands on the panel.
        // Tapping outside the panel is how it is used, and Escape (pressed
        // after every click here) covers the same close.
        const isBackdrop = await button
          .evaluate((el) => el.classList.contains('bg-scrim') && el.getBoundingClientRect().width >= window.innerWidth * 0.9)
          .catch(() => false)
        if (isBackdrop) continue
        // A control that an earlier click navigated away from is not a
        // finding — it is gone because the app did what it was asked. Only
        // something still on the page and still unclickable is a problem.
        if (!(await button.isVisible().catch(() => false))) continue
        // A disabled control is a deliberate state, not a fault. The segment
        // showing someone's CURRENT role is disabled precisely so it cannot be
        // set to what it already is; clicking it waits for it to become
        // enabled and times out, which reported the Users screen as broken
        // when it was working. Its shape is still checked above.
        if (await button.isDisabled().catch(() => false)) continue
        try {
          /**
           * What the page looks like, cheaply, so a click can be shown to have
           * changed something.
           *
           * The check this enables is the one that was missing when Brien
           * reported that he could not change anyone's role: every control on
           * that screen rendered, was named, was big enough and survived a
           * click, so the audit passed it. A control that produces no request,
           * no navigation and no change on screen is a dead button, and until
           * now nothing looked for one.
           */
          const signature = async () =>
            page.evaluate(() => {
              const root = document.documentElement
              return [
                location.pathname,
                document.body.innerHTML.length,
                // WHICH controls are pressed, not how many. A segmented
                // control moving its selection keeps the count at one, so a
                // count reported the theme buttons as dead when they worked.
                [...document.querySelectorAll('[aria-pressed]')]
                  .map((el) => el.getAttribute('aria-pressed'))
                  .join(''),
                [...document.querySelectorAll('button')].map((b) => (b.disabled ? '1' : '0')).join(''),
                document.querySelectorAll('[role="dialog"], .fixed').length,
                // Theme lives on the root element, outside the body entirely.
                root.getAttribute('data-theme') ?? '',
                root.className,
                // A copy to the clipboard (recorded above) is something done.
                window.__auditCopies?.length ?? 0,
                // The list's order. Arrange is this phone's own (9 Dec), so a
                // move sends no request and keeps the page the same size: the
                // rows changing places is what it did.
                [...document.querySelectorAll('[data-arrange-id]')].map((r) => r.getAttribute('data-arrange-id')).join(','),
              ].join('|')
            })
          const askedBefore = asked.length
          const dialogsBefore = dialogs
          const before = await signature()
          // A control already in its selected state is SUPPOSED to do nothing:
          // the tab you are on, the theme already applied, the role somebody
          // already has. Read from the element rather than from a list of
          // names, so every segmented control is covered and none is excused
          // by accident.
          // A tab already selected (aria-selected) counts the same way.
          const alreadyOn =
            (await button.getAttribute('aria-pressed')) === 'true' || (await button.getAttribute('aria-selected')) === 'true'

          await button.click({ timeout: 1500, trial: false })
          clicked++
          await page.waitForTimeout(120)
          // A click must not blank the screen or strand the person: something
          // is always on the page, and a way back always exists.
          const alive = await page.locator('body *:visible').count()
          if (alive < 3) issues.push(`clicking "${name}" emptied the screen`)

          // Give an in-flight request a moment to land before judging.
          if (asked.length === askedBefore) await page.waitForTimeout(250)
          const after = await signature()
          if (asked.length === askedBefore && dialogs === dialogsBefore && after === before && !alreadyOn && !INERT.some((re) => re.test(name.trim()))) {
            issues.push(`clicking "${name}" did nothing: no request, no navigation, nothing changed on screen`)
          }

          await page.keyboard.press('Escape').catch(() => {})
          await page.waitForTimeout(60)
        } catch (e) {
          const gone = (await button.count().catch(() => 0)) === 0 || !(await button.isVisible().catch(() => false))
          if (gone) continue
          issues.push(`clicking "${name}" failed: ${String(e).split('\n')[0].slice(0, 90)}`)
        }
      }
      noise.forEach((n) => issues.push(`console error: ${n.slice(0, 110)}`))

      if (issues.length) {
        failures += issues.length
        console.log(`FAIL ${label}`)
        issues.slice(0, 10).forEach((i) => console.log(`       ${i}`))
      } else {
        console.log(`ok   ${label}  (${report.controls.length} controls)`)
      }
      await context.close()
    }
  }
}

/**
 * The version label on the devices and screens the sweep above leaves out.
 *
 * Brien photographs phones and iPads in either orientation, in either look
 * (6 Dec), so the label is checked on a 320 px phone, phones turned sideways
 * (where the iPad's top tabs appear in the header), the iPad mini both ways
 * and the 12.9" sideways, in Classic and Studio, on the main screens, with
 * the stock sheet and Bulk Add's sheet open, and on the sign-in screen. Only
 * the label is judged here; everything else is the sweep's job.
 */
const VERSION_DEVICES = [
  { name: 'Phone 320',          width: 320,  height: 568 },
  { name: 'iPhone 15 land',     width: 852,  height: 393 },
  { name: 'iPhone SE land',     width: 667,  height: 375 },
  { name: 'iPad mini',          width: 744,  height: 1133 },
  { name: 'iPad mini land',     width: 1133, height: 744 },
  { name: 'iPad Pro 12.9 land', width: 1366, height: 1024 },
]
const VERSION_SCREENS = ['listing-picker', 'listing-detail', 'listing-stock', 'listing-bulk', 'orders', 'more', 'more-about']
if (!ROTATION_ONLY && (!ONLY || ONLY === 'version')) {
  for (const look of ['classic', 'studio']) {
    for (const device of VERSION_DEVICES) {
      for (const id of [...VERSION_SCREENS, 'sign-in']) {
        const screen = SCREENS.find((x) => x.id === id) ?? { id, path: '/', setup: async () => {} }
        const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 1, hasTouch: true, isMobile: true })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          const body = REPLIES[action]
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s]) => {
          // Signed out for the sign-in screen: no session at all.
          if (tok) {
            localStorage.setItem('tikshop.session', tok)
            localStorage.setItem('tikshop.shop', 'HZ')
            localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          }
          localStorage.setItem('tikshop.skin', s)
        }, [id === 'sign-in' ? '' : session, look])
        const page = await context.newPage()
        await page.goto(`http://localhost:${PORT}${screen.path}`, { waitUntil: 'networkidle' })
        await page.waitForTimeout(250)
        const label = `version ${look}/${device.name}/${id}`
        // Getting to the screen is the sweep's to judge; here a setup that
        // cannot finish is noted and the label is still checked where it got.
        await Promise.race([screen.setup(page), new Promise((_, no) => setTimeout(() => no(new Error('setup took over 20 s')), 20_000))]).catch((e) =>
          console.log(`note ${label}: setup did not finish (${String(e).split('\n')[0].slice(0, 120)})`),
        )
        const issues = (await page.evaluate(VERSION_INSPECT, versionWanted(device.width))).issues
        if (id === 'sign-in' && !(await page.getByText('Any Google account can sign in').count())) issues.push('the sign-in screen did not render')
        // A sheet that would not open is the sweep's finding, not the label's:
        // said, so nobody reads this as the label checked over an open sheet.
        if (id === 'listing-bulk' && !(await page.locator('input[type=file][multiple]').count())) console.log(`note ${label}: the Bulk add sheet did not open`)
        if (id === 'listing-stock' && !(await page.locator('.fixed.inset-0').count())) console.log(`note ${label}: the stock sheet did not open`)
        if (SHOTS) await page.screenshot({ path: `${OUT}/version-${look}-${device.name.replace(/\s+/g, '-')}-${id}.png` })
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}`)
        }
        await context.close()
      }
    }
  }
}

/**
 * The version label installed to the home screen, and under "A new version
 * is ready".
 *
 * Installed, iOS pads the body by the status bar and notch (index.css), so
 * the header starts 20-59 px down, and on an iPad turned sideways it is also
 * pushed in from the sides. Chromium does not emulate env(safe-area-inset-*),
 * so the insets are stood in for through the body's padding variables. The
 * label must still hang off the header's bottom line, over nothing (6 Dec
 * review: pinned to the viewport, it sat on the iPad's "More" tab and in the
 * iPhone's status bar).
 *
 * The update bar needs a service-worker update to appear, so the app's audit
 * hook (App.tsx, auditUpdateBar) shows it with a waiting build. The bar must
 * stay at most two lines on any phone, keep its text inside it, and the label
 * must not be drawn over its text.
 */
const SAFE_AREA = [
  { name: 'iPhone SE home',      width: 375,  height: 667,  inset: { top: 20 } },
  { name: 'iPhone 15 home',      width: 393,  height: 852,  inset: { top: 59, bottom: 34 } },
  { name: 'iPhone 15 home land', width: 852,  height: 393,  inset: { left: 59, right: 59, bottom: 21 } },
  { name: 'iPad mini home',      width: 744,  height: 1133, inset: { top: 24, bottom: 20 } },
  { name: 'iPad Pro 11 home',    width: 834,  height: 1194, inset: { top: 24, bottom: 20 } },
  { name: 'iPad Pro 11 home land', width: 1194, height: 834, inset: { top: 24, bottom: 20, left: 0, right: 0 } },
  { name: 'iPad mini home land notch', width: 1133, height: 744, inset: { top: 24, left: 20, right: 20, bottom: 20 } },
]
const UPDATE_BAR_DEVICES = [
  { name: 'Phone 320',  width: 320,  height: 568 },
  { name: 'iPhone 15',  width: 393,  height: 852 },
  { name: 'Pixel 7',    width: 412,  height: 915 },
  { name: 'iPhone 15 land', width: 852, height: 393 },
  { name: 'iPad Pro 11', width: 834, height: 1194 },
]
const WAITING_BUILD = { time: '2026-12-06T07:10:00.000Z', commit: 'abc1234' }
if (!ROTATION_ONLY && (!ONLY || ONLY === 'version')) {
  const runs = []
  for (const look of ['classic', 'studio']) {
    for (const device of SAFE_AREA) for (const id of ['listing-picker', 'listing-bulk', 'orders', 'more', 'sign-in']) runs.push({ look, device, id, kind: 'home' })
    for (const device of UPDATE_BAR_DEVICES) for (const id of ['listing-picker', 'orders', 'more']) runs.push({ look, device, id, kind: 'update' })
  }
  for (const { look, device, id, kind } of runs) {
    const screen = SCREENS.find((x) => x.id === id) ?? { id, path: '/', setup: async () => {} }
    const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 1, hasTouch: true, isMobile: true })
    await context.route('**script.google.com/**', (route) => {
      const action = new URL(route.request().url()).searchParams.get('action') ?? ''
      const body = REPLIES[action]
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
    })
    await context.addInitScript(([tok, s, inset, waiting]) => {
      if (tok) {
        localStorage.setItem('tikshop.session', tok)
        localStorage.setItem('tikshop.shop', 'HZ')
        localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
      }
      localStorage.setItem('tikshop.skin', s)
      if (waiting) localStorage.setItem('tikshop.audit.updateBar', JSON.stringify(waiting))
      if (inset) {
        const css = `:root{--sa-top:${inset.top ?? 0}px !important;--sa-right:${inset.right ?? 0}px !important;--sa-bottom:${inset.bottom ?? 0}px !important;--sa-left:${inset.left ?? 0}px !important}`
        const add = () => {
          const st = document.createElement('style')
          st.textContent = css
          document.head.appendChild(st)
        }
        if (document.head) add()
        else document.addEventListener('DOMContentLoaded', add)
      }
    }, [id === 'sign-in' ? '' : session, look, kind === 'home' ? device.inset : null, kind === 'update' ? WAITING_BUILD : null])
    const page = await context.newPage()
    await page.goto(`http://localhost:${PORT}${screen.path}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(250)
    const label = `version ${kind === 'home' ? 'installed' : 'update-bar'} ${look}/${device.name}/${id}`
    await Promise.race([screen.setup(page), new Promise((_, no) => setTimeout(() => no(new Error('setup took over 20 s')), 20_000))]).catch((e) =>
      console.log(`note ${label}: setup did not finish (${String(e).split('\n')[0].slice(0, 120)})`),
    )
    const issues = (await page.evaluate(VERSION_INSPECT, versionWanted(device.width))).issues
    if (kind === 'home') {
      const pad = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.body).paddingTop) || 0)
      if (pad !== (device.inset.top ?? 0)) issues.push(`the stand-in safe-area inset did not take: body padding-top ${pad}px`)
    }
    if (kind === 'update') {
      const bar = await page.evaluate(() => {
        const b = document.querySelector('[data-testid="update-bar"]')
        if (!b) return null
        const r = b.getBoundingClientRect()
        const spill = [...b.querySelectorAll('span')].some((sp) => {
          if (getComputedStyle(sp).display === 'none') return false
          return [...sp.getClientRects()].some((q) => q.left < r.left - 1 || q.right > r.right + 1 || q.top < r.top - 1 || q.bottom > r.bottom + 1)
        })
        const lines = new Set([...b.querySelectorAll('span')].flatMap((sp) => [...sp.getClientRects()].map((q) => Math.round(q.top)))).size
        return { height: r.height, lines, spill, text: b.textContent }
      })
      if (!bar) issues.push('the update bar did not appear')
      else {
        if (bar.lines > 2) issues.push(`the update bar wraps to ${bar.lines} lines (${Math.round(bar.height)}px tall): "${bar.text}"`)
        if (bar.spill) issues.push(`the update bar's text spills out of it: "${bar.text}"`)
        if (device.width >= 640 && !bar.text.includes('6 Dec 15:10')) issues.push(`the update bar does not say which build it would update to: "${bar.text}"`)
      }
    }
    if (id === 'listing-bulk' && !(await page.locator('input[type=file][multiple]').count())) console.log(`note ${label}: the Bulk add sheet did not open`)
    if (SHOTS) await page.screenshot({ path: `${OUT}/version-${kind}-${look}-${device.name.replace(/\s+/g, '-')}-${id}.png` })
    if (issues.length) {
      failures += issues.length
      console.log(`FAIL ${label}`)
      issues.forEach((i) => console.log(`       ${i}`))
    } else {
      console.log(`ok   ${label}`)
    }
    await context.close()
  }
}

/**
 * Every field in both display styles (Brien, 29 Nov: "most important is to
 * have all the needed fields"). The add screen is opened in Classic and in
 * Studio, and each must offer the same fields and actions, and the same
 * number of variation rows. Studio may only restyle, never drop.
 */
const REQUIRED = [
  // Studio's Camera reads Retake once a photo is taken (29 Nov): the same
  // button, named for what it does then. Accepted in Studio only, so Classic
  // is still held to its own label.
  ['button', /^camera$/i, 'Camera', /^retake$/i],
  ['button', /^voice$/i, 'Voice'],
  ['button', /^photos$/i, 'Photos'],
  ['button', /ai name/i, 'AI name'],
  ['button', /bulk add/i, 'Bulk add'],
  ['button', /list [a-z]+\d+$/i, 'List button'],
  ['input', /variant name/i, 'Variant name'],
  ['input', /^price/i, 'Price'],
  ['input', /^stock$/i, 'Stock'],
  ['input', /^cost/i, 'Cost'],
  ['button', /^sgd$/i, 'Cost currency SGD'],
  ['button', /^usd$/i, 'Cost currency USD'],
  ['button', /^cny$/i, 'Cost currency CNY'],
]
if (!ROTATION_ONLY) {
  const fieldsBy = {}
  for (const look of ['classic', 'studio']) {
    const context = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true })
    await context.route('**script.google.com/**', (route) => {
      const action = new URL(route.request().url()).searchParams.get('action') ?? ''
      const body = REPLIES[action]
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
    })
    await context.addInitScript(([tok, s]) => {
      localStorage.setItem('tikshop.session', tok)
      localStorage.setItem('tikshop.shop', 'HZ')
      localStorage.setItem('tikshop.skin', s)
    }, [session, look])
    const page = await context.newPage()
    await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
    const row = page.locator('text=I12 Clearance Sale').first()
    if (await row.count()) await row.click()
    await page.waitForTimeout(800)
    fieldsBy[look] = await page.evaluate(() => {
      const name = (el) => (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || '').replace(/\s+/g, ' ').trim()
      return {
        button: [...document.querySelectorAll('button')].map(name),
        input: [...document.querySelectorAll('input:not([type=file]):not([type=checkbox])')].map(name),
        rows: document.querySelectorAll('button[aria-label^="Stock and price for"]').length,
      }
    })
    await context.close()
  }
  let missingFields = 0
  for (const [kind, re, what, studioAlt] of REQUIRED) {
    for (const look of ['classic', 'studio']) {
      const found = fieldsBy[look][kind].some(
        (n) =>
          re.test(n) ||
          (what === 'List button' && /to list [a-z]+\d+$/i.test(n)) ||
          (look === 'studio' && studioAlt !== undefined && studioAlt.test(n)),
      )
      if (!found) {
        failures++
        missingFields++
        console.log(`FAIL fields/${look}: no ${what} on the add screen`)
      }
    }
  }
  if (missingFields) {
    // Reported above, field by field.
  } else if (fieldsBy.classic.rows !== fieldsBy.studio.rows) {
    failures++
    console.log(`FAIL fields: Classic shows ${fieldsBy.classic.rows} variation rows, Studio ${fieldsBy.studio.rows}`)
  } else {
    console.log(`ok   fields: all ${REQUIRED.length} fields and actions in both styles, ${fieldsBy.studio.rows} variation rows in each`)
  }
}

/**
 * A name that will be shortened says so (owner, 6 Dec: names tried at 80).
 *
 * Three backends, as listingState states them: an OLDER one (no max_skus or
 * value_name_max, clips at 50: the state while the app is deployed and the
 * backend not yet pasted), a shop TikTok held to 50 / 100, and the new one at
 * 150 / 80. In both styles, on the narrowest phone, a common one and the iPad
 * both ways round: a short name shows no note; a 61-character one shows
 * "Buyers will see: …" exactly when the stated length is 50; a 95-character
 * one always does, inside the screen and without a sideways scroll; and the
 * listing's counter reads `/<stated cap>` (100 when none is stated). One Bulk
 * Add pass per backend checks its shared-name note too. --shots saves each.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'names')) {
  const MID = 'Hand thrown reactive glaze stoneware dinner plate gold'       // "L13 " + this = 58
  const LONG = 'Hand thrown reactive glaze stoneware dinner plate with gold rim and matching saucer in a box'
  const BACKENDS = [
    { id: 'older', state: { max_skus: undefined, value_name_max: undefined }, cap: 100, name: 50 },
    { id: 'held50', state: { max_skus: 100, value_name_max: 50 }, cap: 100, name: 50 },
    { id: 'new', state: { max_skus: 150, value_name_max: 80 }, cap: 150, name: 80 },
  ]
  const DEVICES = [
    { name: 'iPhone SE', width: 320, height: 640, phone: true },
    { name: 'iPhone 15', width: 393, height: 852, phone: true },
    { name: 'iPad Air portrait', width: 820, height: 1180, phone: false },
    { name: 'iPad Air landscape', width: 1180, height: 820, phone: false },
  ]
  const noteOf = (page) => page.evaluate(() => {
    const notes = [...document.querySelectorAll('[data-testid="buyer-sees-note"]')]
      .filter((n) => n.getBoundingClientRect().width > 0)
    const note = notes[0] || null
    const r = note ? note.getBoundingClientRect() : null
    return {
      text: note ? note.textContent : null,
      inside: r ? r.left >= 0 && r.right <= window.innerWidth + 0.5 : false,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      body: document.body.innerText,
    }
  })
  const open = async (look, device, backend) => {
    const context = await browser.newContext({
      viewport: { width: device.width, height: device.height }, deviceScaleFactor: 1, hasTouch: true, isMobile: device.phone,
    })
    const state = { ...REPLIES.listingState, ...backend.state }
    for (const k of Object.keys(backend.state)) if (backend.state[k] === undefined) delete state[k]
    await context.route('**script.google.com/**', (route) => {
      const action = new URL(route.request().url()).searchParams.get('action') ?? ''
      const body = action === 'listingState' ? state : REPLIES[action]
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
    })
    await context.addInitScript(([tok, s]) => {
      localStorage.setItem('tikshop.session', tok)
      localStorage.setItem('tikshop.shop', 'HZ')
      localStorage.setItem('tikshop.skin', s)
    }, [session, look])
    const page = await context.newPage()
    await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
    const row = page.locator('text=I12 Clearance Sale').first()
    if (await row.count()) await row.click()
    // The counter changes once the listing read answers.
    await page.waitForFunction(() => /\b3\/\d+\b/.test(document.body.innerText), null, { timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(300)
    return { context, page }
  }
  const report = (label, issues, okText) => {
    if (issues.length) {
      failures++
      console.log(`FAIL ${label}: ${issues.join('; ')}`)
    } else {
      console.log(`ok   ${label}: ${okText}`)
    }
  }

  for (const backend of BACKENDS) {
    for (const look of ['classic', 'studio']) {
      for (const device of DEVICES) {
        const label = `names ${backend.id} ${look}/${device.name}`
        const issues = []
        const { context, page } = await open(look, device, backend)
        try {
          const field = page.locator('input[aria-label="Variant name"]').first()
          if (!(await field.count())) {
            issues.push('no Variant name field')
          } else {
            await field.fill('Blue tray')
            await page.waitForTimeout(150)
            if ((await noteOf(page)).text) issues.push('a note on a name that fits')
            await field.fill(MID)
            await page.waitForTimeout(150)
            const mid = await noteOf(page)
            if (backend.name === 50 && !mid.text) issues.push(`no note on a 58-character name at /50`)
            if (backend.name === 80 && mid.text) issues.push(`a note on a 58-character name at /80 (${mid.text})`)
            await field.fill(LONG)
            await page.waitForTimeout(150)
            const seen = await noteOf(page)
            if (SHOTS) await page.screenshot({ path: `${OUT}/names-${backend.id}-${look}-${device.name.replace(/\s+/g, '-')}.png` })
            if (!seen.text || !/^Buyers will see: “[A-Z]+\d+ Hand thrown/.test(seen.text)) issues.push(`no "Buyers will see" note (${seen.text})`)
            else if (!seen.inside) issues.push('the note runs off the screen')
            if (seen.sideways) issues.push('the page scrolls sideways')
            if (!new RegExp(`\\b3/${backend.cap}\\b`).test(seen.body)) issues.push(`the listing counter does not read 3/${backend.cap}`)
            if (!new RegExp(`/${backend.name}\\b`).test(seen.body)) issues.push(`the name counter does not read /${backend.name}`)
          }
        } catch (e) {
          issues.push(String(e && e.message ? e.message : e))
        }
        await context.close()
        report(label, issues, `counter /${backend.cap}, names /${backend.name}; the note shows exactly when the name is shortened, and fits`)
      }

      // Bulk Add's shared name, on a common phone.
      const device = DEVICES[1]
      const label = `names ${backend.id} ${look}/${device.name} Bulk Add`
      const issues = []
      const { context, page } = await open(look, device, backend)
      try {
        const bulk = page.getByRole('button', { name: 'Bulk add', exact: true }).first()
        if (await bulk.count()) await bulk.click()
        await page.waitForTimeout(300)
        const png = await page.evaluate(() => {
          const c = document.createElement('canvas')
          c.width = 64
          c.height = 64
          const x = c.getContext('2d')
          x.fillStyle = '#b5651d'
          x.fillRect(0, 0, 64, 64)
          return c.toDataURL('image/png').split(',')[1]
        })
        const input = page.locator('input[type=file][multiple]').first()
        if (await input.count()) await input.setInputFiles([{ name: 'n.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }])
        await page.waitForTimeout(400)
        // Studio's label, or Classic's.
        const name = page.locator('input[aria-label="Variant name — shared by every photo"], input[aria-label="Variant name — used for every photo"]').first()
        if (!(await name.count())) {
          issues.push('no shared name field')
        } else {
          await name.fill('Blue tray')
          await page.waitForTimeout(150)
          if ((await noteOf(page)).text) issues.push('a note on a name that fits')
          await name.fill(LONG)
          await page.waitForTimeout(200)
          const seen = await noteOf(page)
          if (SHOTS) await page.screenshot({ path: `${OUT}/names-${backend.id}-${look}-bulk.png` })
          if (!seen.text || !/^Buyers will see: “/.test(seen.text)) issues.push(`no "Buyers will see" note (${seen.text})`)
          else if (!seen.inside) issues.push('the note runs off the screen')
          if (seen.sideways) issues.push('the page scrolls sideways')
          if (!new RegExp(`/${backend.name} max`).test(seen.body)) issues.push(`Bulk Add does not count to /${backend.name}`)
        }
      } catch (e) {
        issues.push(String(e && e.message ? e.message : e))
      }
      await context.close()
      report(label, issues, `the shared name says what buyers will see, counted to /${backend.name}`)
    }
  }
}

/**
 * Net sales on the Orders tiles, and gross to net under them (Brien, 6 Dec).
 *
 * His iPhone 15 showed Sales as "$29.…": the compact figure did not fit a
 * third of the row, and the sweep did not catch it because its fixture was
 * $2,394 and a truncated figure is not a spilled one. So this loads Studio
 * Orders at every magnitude from $0 to $9,999,999.99 on the widths people use
 * and checks, on the real layout: the Net sales figure is whole (nothing
 * clipped or ellipsed, the box's scrollWidth within its clientWidth), it is
 * the real amount (whole dollars or exact, never "k"), the three tiles are
 * one height and stay that height whatever the amount, a tap shows the cents
 * where they were left off and they fit too, and the breakdown renders with
 * a Net line equal to the tile, no label cut off.
 */
const NET_DEVICES = [
  { name: 'Phone 320', width: 320, height: 568 },
  { name: 'iPhone SE', width: 375, height: 667 },
  { name: 'iPhone 15', width: 393, height: 852 },
  { name: 'Pixel 7', width: 412, height: 915 },
  { name: 'iPad mini', width: 744, height: 1133 },
  { name: 'iPad Pro 11', width: 834, height: 1194 },
  { name: 'iPad Pro 11 land', width: 1194, height: 834 },
]
const NET_AMOUNTS = [[0, 0], [9.79, 1], [2394.05, 59], [29412.55, 356], [999999.99, 8120], [9999999.99, 81200]]
const moneyOf = (n) => `$${n.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const wholeOf = (n) => `$${Math.trunc(n).toLocaleString('en-SG', { maximumFractionDigits: 0 })}`
if (!ROTATION_ONLY && (!ONLY || ONLY === 'net')) {
  for (const device of NET_DEVICES) {
    const label = `net studio/${device.name}`
    const issues = []
    const seen = []
    let tileH = null
    const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    let reply = REPLIES.orderSummary
    await context.route('**script.google.com/**', (route) => {
      const action = new URL(route.request().url()).searchParams.get('action') ?? ''
      const body = action === 'orderSummary' ? reply : REPLIES[action]
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
    })
    await context.addInitScript(([tok]) => {
      localStorage.setItem('tikshop.session', tok)
      localStorage.setItem('tikshop.shop', 'HZ')
      localStorage.setItem('tikshop.theme', 'dark')
      localStorage.setItem('tikshop.skin', 'studio')
    }, [session])
    const page = await context.newPage()
    for (const [net, units] of NET_AMOUNTS) {
      const at = moneyOf(net)
      reply = {
        ...REPLIES.orderSummary, total_revenue: net, total_units: units, total_orders: Math.max(0, Math.round(units * 0.9)),
        totals: totalsFor(net, units),
      }
      try {
        await page.goto(`http://localhost:${PORT}/orders`, { waitUntil: 'networkidle' })
        await page.waitForTimeout(400)
        const read = () => page.evaluate(() => {
          const grid = document.querySelector('.grid-cols-3')
          if (!grid) return null
          const tiles = [...grid.children].map((t) => {
            const box = t.querySelector('.fit-box')
            const fig = t.querySelector('.fit-figure')
            const shown = fig?.querySelector('[aria-hidden="true"]')?.textContent ?? fig?.textContent ?? ''
            const tr = t.getBoundingClientRect()
            const fr = fig?.getBoundingClientRect()
            const cs = getComputedStyle(t)
            return {
              tag: t.tagName, sales: t.hasAttribute('data-sales-tile'), title: t.getAttribute('title'), shown, innerW: t.firstElementChild?.clientWidth ?? 0,
              h: Math.round(tr.height * 10) / 10, boxH: box ? Math.round(box.getBoundingClientRect().height * 10) / 10 : 0,
              boxScroll: box?.scrollWidth ?? 0, boxClient: box?.clientWidth ?? 0,
              figRight: fr ? fr.right : 0, contentRight: tr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth),
              font: fig ? parseFloat(getComputedStyle(fig).fontSize) : 0,
            }
          })
          const card = document.querySelector('section[aria-label="Gross to net sales"]')
          const rows = card ? [...card.querySelectorAll('[data-row]')].map((r) => ({
            key: r.getAttribute('data-row'),
            cells: [...r.querySelectorAll('dt, dd')].map((c) => ({ text: c.textContent, cut: c.scrollWidth > c.clientWidth + 1, lines: Math.round(c.getBoundingClientRect().height / parseFloat(getComputedStyle(c).lineHeight || '18')) })),
            // A percentage is one piece: one line box, never "6.4" / "%".
            pctLines: [...r.querySelectorAll('dt > span')].map((p) => p.getClientRects().length),
          })) : null
          const cardBox = card?.getBoundingClientRect()
          return { tiles, rows, cardRight: cardBox?.right ?? 0, vw: document.documentElement.clientWidth, docScroll: document.documentElement.scrollWidth }
        })
        const got = await read()
        if (!got) { issues.push(`${at}: no tiles`); continue }
        const sales = got.tiles.find((t) => t.sales)
        if (!sales) { issues.push(`${at}: no Net sales tile`); continue }
        const check = (s, when) => {
          for (const t of got.tiles) if (t === s || !s) {
            // Nothing clipped: the figure inside its box and the tile's content.
            if (t.boxScroll > t.boxClient) issues.push(`${at}${when}: "${t.shown}" needs ${t.boxScroll}px, has ${t.boxClient}px (font ${t.font}px)`)
            if (t.figRight > t.contentRight + 0.5) issues.push(`${at}${when}: "${t.shown}" ends at ${t.figRight.toFixed(1)}px, past the tile's content edge ${t.contentRight.toFixed(1)}px`)
            if (/…|k$|M$/.test(t.shown)) issues.push(`${at}${when}: "${t.shown}" is not the real amount`)
            // Readable at arm's length up to a big night ($99,999.99): 12 px at
            // least as it opens, 10 px for the cents asked for with a tap (a
            // 320 px phone gives "$29,412.55" 10.9 px). Beyond that the whole
            // amount still shows, smaller (8 px at 320 px for $9,999,999.99).
            const floor = net >= 100000 ? 8 : when ? 10 : 12
            if (t.font < floor) issues.push(`${at}${when}: "${t.shown}" shrank to ${t.font}px (floor ${floor}px)`)
          }
        }
        check(null, '')
        if (sales.title !== moneyOf(net)) issues.push(`${at}: the tile's title is "${sales.title}", not ${moneyOf(net)}`)
        if (sales.shown !== moneyOf(net) && sales.shown !== wholeOf(net)) issues.push(`${at}: the tile shows "${sales.shown}", neither ${moneyOf(net)} nor ${wholeOf(net)}`)
        // Whole dollars are the exact figure with its cents cut, never rounded up past it.
        if (!moneyOf(net).startsWith(sales.shown)) issues.push(`${at}: the tile's "${sales.shown}" is not the start of the exact ${moneyOf(net)}`)
        const hs = new Set(got.tiles.map((t) => t.h))
        if (hs.size !== 1) issues.push(`${at}: the three tiles are not one height: ${got.tiles.map((t) => t.h).join(', ')}px`)
        const bs = new Set(got.tiles.map((t) => t.boxH))
        if (bs.size !== 1) issues.push(`${at}: the figures' boxes are not one height: ${got.tiles.map((t) => t.boxH).join(', ')}px`)
        if (tileH === null) tileH = sales.h
        else if (Math.abs(sales.h - tileH) > 0.5) issues.push(`${at}: the tiles are ${sales.h}px tall, ${tileH}px at $0: the row jumps as the amount grows`)
        if (got.docScroll > got.vw) issues.push(`${at}: the page scrolls sideways (${got.docScroll}px in ${got.vw}px)`)
        // Gross to net: there whenever anything was ordered, ending at the tile's figure.
        if (net > 0) {
          if (!got.rows) issues.push(`${at}: no gross-to-net breakdown`)
          else {
            const netRow = got.rows.find((r) => r.key === 'net')
            if (!netRow || netRow.cells[2]?.text !== moneyOf(net)) issues.push(`${at}: the breakdown's Net is "${netRow?.cells[2]?.text}", not ${moneyOf(net)}`)
            if (!got.rows.some((r) => r.key === 'gross')) issues.push(`${at}: the breakdown has no Gross line`)
            for (const r of got.rows) for (const c of r.cells) if (c.cut) issues.push(`${at}: breakdown ${r.key} "${c.text}" is cut off`)
            for (const r of got.rows) if (r.pctLines.some((n) => n > 1)) issues.push(`${at}: breakdown ${r.key}'s percentage breaks across lines`)
            if (got.cardRight > got.vw) issues.push(`${at}: the breakdown runs past the screen edge`)
          }
        }
        // Whole dollars: the tile is a button, and a tap shows cents that fit too.
        if (sales.tag === 'BUTTON') {
          await page.locator('[data-sales-tile]').click()
          await page.waitForTimeout(150)
          const after = await read()
          const s2 = after.tiles.find((t) => t.sales)
          if (s2.shown !== moneyOf(net)) issues.push(`${at}: a tap on Net sales shows "${s2.shown}", not ${moneyOf(net)}`)
          got.tiles = after.tiles
          check(s2, ' after the tap')
          if (Math.abs(s2.h - tileH) > 0.5) issues.push(`${at}: the tap changed the tile's height (${tileH}px to ${s2.h}px)`)
          seen.push(`${wholeOf(net)}→${s2.shown}@${s2.font.toFixed(1)}px/${sales.innerW}w`)
        } else {
          seen.push(`${sales.shown}@${sales.font.toFixed(1)}px`)
        }
        if (SHOTS && net === 29412.55) {
          const shot = `${OUT}/net-${device.name.replace(/\s+/g, '-')}`
          // The tap above left the cents showing: that picture, then the one as it opens.
          if (sales.tag === 'BUTTON') {
            await page.screenshot({ path: `${shot}-cents.png` })
            await page.locator('[data-sales-tile]').click()
            await page.waitForTimeout(150)
          }
          await page.screenshot({ path: `${shot}.png` })
        }
      } catch (e) {
        issues.push(`${at}: could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
      }
    }
    if (issues.length) {
      failures += issues.length
      console.log(`FAIL ${label}`)
      issues.slice(0, 16).forEach((i) => console.log(`       ${i}`))
    } else {
      console.log(`ok   ${label}: whole, one height, breakdown nets to the tile  (${seen.join(', ')})`)
    }
    await context.close()
  }
}

/**
 * Classic's net (7 Dec, "Apply all to classic view too"): Classic keeps its
 * one-line totals, so there is no tile to fit; the figure is named Net sales,
 * grouped and whole on every width from 320 px to the iPad turned sideways,
 * and the gross-to-net card under it ends at that same figure, with no label
 * or amount cut and no percentage broken across lines.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'net')) {
  for (const device of NET_DEVICES) {
    const label = `net classic/${device.name}`
    const issues = []
    const seen = []
    const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    let reply = REPLIES.orderSummary
    await context.route('**script.google.com/**', (route) => {
      const action = new URL(route.request().url()).searchParams.get('action') ?? ''
      const body = action === 'orderSummary' ? reply : REPLIES[action]
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
    })
    await context.addInitScript(([tok]) => {
      localStorage.setItem('tikshop.session', tok)
      localStorage.setItem('tikshop.shop', 'HZ')
      localStorage.setItem('tikshop.theme', 'dark')
      localStorage.setItem('tikshop.skin', 'classic')
    }, [session])
    const page = await context.newPage()
    for (const [net, units] of NET_AMOUNTS) {
      const at = moneyOf(net)
      reply = {
        ...REPLIES.orderSummary, total_revenue: net, total_units: units, total_orders: Math.max(0, Math.round(units * 0.9)),
        totals: totalsFor(net, units),
      }
      try {
        await page.goto(`http://localhost:${PORT}/orders`, { waitUntil: 'networkidle' })
        await page.waitForTimeout(400)
        const got = await page.evaluate(() => {
          const fig = document.querySelector('[data-net-total]')
          if (!fig) return null
          const line = fig.parentElement
          const fr = fig.getBoundingClientRect()
          const lr = line.getBoundingClientRect()
          const card = document.querySelector('section[aria-label="Gross to net sales"]')
          const rows = card ? [...card.querySelectorAll('[data-row]')].map((r) => ({
            key: r.getAttribute('data-row'),
            cells: [...r.querySelectorAll('dt, dd')].map((c) => ({ text: c.textContent, cut: c.scrollWidth > c.clientWidth + 1, right: c.getBoundingClientRect().right, lines: c.getClientRects().length })),
            pctLines: [...r.querySelectorAll('dt > span')].map((p) => p.getClientRects().length),
          })) : null
          const cr = card?.getBoundingClientRect()
          return {
            shown: fig.textContent, lineText: line.textContent,
            figCut: fig.scrollWidth > fig.clientWidth + 1 || fr.right > document.documentElement.clientWidth + 0.5 || fr.left < -0.5,
            figLines: fig.getClientRects().length, lineLines: line.getClientRects().length,
            figRight: fr.right, lineRight: lr.right, fontSize: parseFloat(getComputedStyle(fig).fontSize),
            rows, cardRight: cr?.right ?? 0, cardRadius: card ? getComputedStyle(card).borderTopLeftRadius : '',
            tiles: !!document.querySelector('.grid-cols-3, [data-sales-tile]'),
            vw: document.documentElement.clientWidth, docScroll: document.documentElement.scrollWidth,
          }
        })
        if (!got) { issues.push(`${at}: no Net sales figure in the totals line`); continue }
        if (got.shown !== moneyOf(net)) issues.push(`${at}: the totals show "${got.shown}", not ${moneyOf(net)}`)
        if (!/net sales$/i.test(got.lineText.trim())) issues.push(`${at}: the figure is not named Net sales ("${got.lineText}")`)
        if (got.figCut) issues.push(`${at}: "${got.shown}" is cut off (right ${got.figRight.toFixed(1)}px in ${got.vw}px)`)
        if (got.figLines > 1 || got.lineLines > 1) issues.push(`${at}: "${got.lineText}" breaks across lines`)
        if (got.tiles) issues.push(`${at}: Studio's tiles are showing in Classic`)
        if (got.docScroll > got.vw) issues.push(`${at}: the page scrolls sideways (${got.docScroll}px in ${got.vw}px)`)
        if (net > 0) {
          if (!got.rows) issues.push(`${at}: no gross-to-net breakdown`)
          else {
            const netRow = got.rows.find((r) => r.key === 'net')
            if (!netRow || netRow.cells[2]?.text !== got.shown) issues.push(`${at}: the breakdown's Net is "${netRow?.cells[2]?.text}", the totals show "${got.shown}"`)
            if (!got.rows.some((r) => r.key === 'gross')) issues.push(`${at}: the breakdown has no Gross line`)
            for (const r of got.rows) for (const c of r.cells) {
              if (c.cut) issues.push(`${at}: breakdown ${r.key} "${c.text}" is cut off`)
              if (c.right > got.vw + 0.5) issues.push(`${at}: breakdown ${r.key} "${c.text}" runs past the screen edge`)
            }
            // The amount and units columns never wrap; a label may, honestly.
            for (const r of got.rows) for (const c of r.cells.slice(1)) if (c.lines > 1) issues.push(`${at}: breakdown ${r.key} "${c.text}" breaks across lines`)
            for (const r of got.rows) if (r.pctLines.some((n) => n > 1)) issues.push(`${at}: breakdown ${r.key}'s percentage breaks across lines`)
            if (got.cardRight > got.vw + 0.5) issues.push(`${at}: the breakdown runs past the screen edge`)
          }
        }
        seen.push(`${got.shown}@${got.fontSize}px`)
        if (SHOTS && net === 29412.55) await page.screenshot({ path: `${OUT}/net-classic-${device.name.replace(/\s+/g, '-')}.png` })
      } catch (e) {
        issues.push(`${at}: could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
      }
    }
    if (issues.length) {
      failures += issues.length
      console.log(`FAIL ${label}`)
      issues.slice(0, 16).forEach((i) => console.log(`       ${i}`))
    } else {
      console.log(`ok   ${label}: named, whole, breakdown nets to the figure  (${seen.join(', ')})`)
    }
    await context.close()
  }
}

/**
 * The cost, edited after listing (Brien, 6 Dec), in both styles, on a phone
 * and an iPad. The sweep above clicks the sheet's controls; this proves the
 * editor is there with the cost on record, that a corrected figure leaves as
 * one setCost carrying the cost the sheet showed, and that an emptied box
 * offers to clear it. A control that rendered and sent nothing passed the
 * sweep once before (setRole), so the request itself is what is checked.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'cost')) {
  for (const look of ['classic', 'studio']) {
    for (const device of [{ name: 'iPhone 15', width: 393, height: 852 }, { name: 'iPad Pro 11', width: 834, height: 1194 }]) {
      const label = `cost ${look}/${device.name}`
      const issues = []
      const sent = []
      const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 1, hasTouch: true, isMobile: true })
      await context.route('**script.google.com/**', async (route) => {
        const action = new URL(route.request().url()).searchParams.get('action') ?? ''
        if (action === 'setCost') {
          try {
            sent.push(JSON.parse(route.request().postData() || '{}'))
          } catch {
            sent.push({ unreadable: route.request().postData() })
          }
          // Held a moment, so the sheet can be seen while it saves.
          await new Promise((resolve) => setTimeout(resolve, 800))
        }
        const body = REPLIES[action]
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
      })
      await context.addInitScript(([tok, s]) => {
        localStorage.setItem('tikshop.session', tok)
        localStorage.setItem('tikshop.shop', 'HZ')
        localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
        localStorage.setItem('tikshop.skin', s)
        // This phone has already answered "Is this cost in SGD, USD or CNY?"
        // (asked once per phone since 10 Dec; the guard check covers the
        // question itself). Without this the save waits behind the question
        // and this check reported a dead save button.
        localStorage.setItem('tikshop:cost-currency-chosen', '1')
      }, [session, look])
      const page = await context.newPage()
      try {
        await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
        const row = page.locator('text=I12 Clearance Sale').first()
        if (await row.count()) await row.click()
        await page.waitForTimeout(500)
        // A1, the variation with a cost on record (the sweep's sheet opens the
        // newest row, B15, which has none).
        const a1 = page.getByRole('button', { name: /^Stock and price for A1\b/ }).first()
        if (await a1.count()) await a1.click()
        await page.waitForTimeout(300)
        const box = page.locator('input[aria-label^="Cost each"]')
        if (!(await box.count())) {
          issues.push('no cost box in the stock sheet')
        } else {
          const value = await box.inputValue()
          if (value !== '4.20') issues.push(`the cost box starts on "${value}", not the 4.20 on record`)
          const save = page.getByRole('button', { name: /^(Save cost|Change to .*|Set U?S\$.*|Clear cost)$/ })
          if (!(await save.isDisabled())) issues.push('the cost button is enabled before anything changed')
          await box.fill('')
          if ((await save.textContent())?.trim() !== 'Clear cost' || (await save.isDisabled())) {
            issues.push(`an emptied box offers "${(await save.textContent())?.trim()}", not Clear cost`)
          }
          // A price typed beside the cost and not saved must be said, not
          // dropped when the cost's save closes the sheet (review, 6 Dec).
          const price = page.locator('input[aria-label="New price"]')
          const typedPrice = (await price.count()) > 0
          if (typedPrice) await price.fill('19.90')
          await box.fill('5.10')
          await save.click()
          await page.waitForTimeout(250)
          // While it saves, the box and the currencies look as locked as they are.
          if (await box.count()) {
            const live = []
            if (!(await box.isDisabled())) live.push('the cost box')
            for (const c of ['SGD', 'USD']) {
              // The listing form behind the sheet has its own pair: the sheet's only.
              const b = page.getByRole('dialog').locator('[role="group"][aria-label="Cost currency"]').getByRole('button', { name: c, exact: true })
              if ((await b.count()) && !(await b.isDisabled())) live.push(c)
            }
            if (live.length) issues.push(`still editable while the cost saves: ${live.join(', ')}`)
          }
          await page.waitForTimeout(1200)
          if (typedPrice && !(await page.getByText('Not saved: price 19.90 was typed but not sent.', { exact: false }).count())) {
            issues.push('a price typed beside the cost was dropped without a word')
          }
          const body = sent[0]
          if (!body) issues.push('Change to S$5.10 sent no setCost')
          else {
            const want = { identifier: 'A1', cost: '5.10', cost_currency: 'SGD', expected_before: '4.20', expected_currency: 'SGD' }
            for (const [k, v] of Object.entries(want)) {
              if (body[k] !== v) issues.push(`setCost sent ${k}=${JSON.stringify(body[k])}, not ${JSON.stringify(v)}`)
            }
            if (sent.length !== 1) issues.push(`one tap sent ${sent.length} setCost requests`)
          }
          if (!(await page.getByText('A1: cost now S$5.10, was S$4.20.').count())) issues.push('the change was not reported on screen')
        }
      } catch (e) {
        issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
      }
      if (SHOTS) await page.screenshot({ path: `${OUT}/cost-${look}-${device.name.replace(/\s+/g, '-')}.png` })
      if (issues.length) {
        failures += issues.length
        console.log(`FAIL ${label}`)
        issues.forEach((i) => console.log(`       ${i}`))
      } else {
        console.log(`ok   ${label}: editor shows the cost on record, clear is offered, one setCost with what the sheet showed`)
      }
      await context.close()
    }
  }
}

/**
 * The per-SKU summary at the widths the main sweep does not visit: a 320px
 * phone and an iPad mini (744, just under the table's 768). Both looks, both
 * themes. SKU_SHOTS=<dir> also saves iPhone 393 and iPad 834 at scale 2 with
 * a listing and a SKU open, for looking at.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'orders' || ONLY === 'sku')) {
  const SKU_SHOTS = process.env.SKU_SHOTS || ''
  const devices = [
    { name: 'Phone 320', width: 320, height: 568, touch: true },
    { name: 'iPad mini', width: 744, height: 1133, touch: true },
    ...(SKU_SHOTS ? [{ name: 'iPhone 15', width: 393, height: 852, touch: true }, { name: 'iPad Pro 11', width: 834, height: 1194, touch: true }] : []),
  ]
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'day']) {
      for (const device of devices) {
        const label = `sku ${look}/${theme}/${device.name}`
        const issues = []
        const asked = []
        const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: SKU_SHOTS ? 2 : 1, hasTouch: true, isMobile: true })
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://localhost:${PORT}` }).catch(() => {})
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          asked.push(action)
          const body = REPLIES[action]
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, t]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', t)
        }, [session, look, theme])
        const page = await context.newPage()
        try {
          await page.goto(`http://localhost:${PORT}/orders`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(500)
          const shot = SKU_SHOTS && (device.width === 393 || device.width === 834)
            ? `${SKU_SHOTS}/orders-sku-${look}-${theme}-${device.width}.png` : ''
          // The shot is taken with the SKU open: the check closes it after.
          await skuSummaryCheck(page, device, asked, issues, shot)
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: per-SKU ${device.width >= 768 ? 'table' : 'cards'} whole, one skuOrders per SKU opened, Copy ID and phone`)
        }
        await context.close()
      }
    }
  }
}

/**
 * Export by factory (Brien, 9 Dec): the factory chips and the progress panel,
 * on every device class, in both looks and both themes.
 *
 * Nine factories, the longest real name among them, and one Unassigned: the
 * chips wrap inside their card and never push the page sideways; each is a
 * 44px target that does not overlap another and does not paint its words
 * outside itself; a pressed chip reads (its text is not its background).
 * Two chips pressed say "Export 2 factories → 2 files", and the press sends
 * those two factories in chip order. The backend then answers with the batch
 * building its third of eight files, and the panel must say exactly
 * "Factory 3 of 8: Arawali ✓ 2 done", whole and on screen.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'factory')) {
  const NAMES = ['Malani', 'Samarth', 'Natural Fibres', 'Arawali', 'KhatriTex', 'Natural Fibres + Marble Supplier', 'Jodhpur Furniture Supplier', 'Door Knob']
  const listings = NAMES.map((f, i) => ({
    listing_id: `17349000000000000${10 + i}`, product_name: `(${'ABCEFGJK'[i]}) INDIA Live Stream | HOUZE Dec 2026`,
    order_count: 3 + i, units: 4 + i * 7, unsold_units: 0, revenue: 100 + i * 10, latest_order_sgt: '2026-12-08 22:10', factory: f, factory_via: 'prefix',
  })).concat([{ listing_id: '1734900000000000099', product_name: 'Bowl with no letter', order_count: 1, units: 1, unsold_units: 0, revenue: 9.79, latest_order_sgt: '2026-12-08 22:15', factory: 'Unassigned', factory_via: '' }])
  const summary = { ...REPLIES.orderSummary, listings, factories: { names: NAMES, source: 'sheet' } }
  // Eight files: two saved, the third (Arawali) building, five waiting.
  const order = ['Malani', 'Samarth', 'Arawali', 'Natural Fibres', 'KhatriTex', 'Natural Fibres + Marble Supplier', 'Jodhpur Furniture Supplier', 'Door Knob']
  const running = auditBatch(order.map((f, i) => auditJob(i, f, i < 2 ? 'done' : i === 2 ? 'running' : 'queued')))
  const want = 'Factory 3 of 8: Arawali ✓ 2 done'

  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'day']) {
      for (const device of DEVICES) {
        const label = `factory ${look}/${theme}/${device.name}`
        const issues = []
        const queued = []
        let batchState = { batch: null }
        const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 1, hasTouch: device.touch, isMobile: device.touch })
        await context.route('**script.google.com/**', async (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          let body = REPLIES[action]
          if (action === 'orderSummary') body = summary
          if (action === 'exportBatchStatus') body = batchState
          if (action === 'queueFactoryExports') {
            try { queued.push(JSON.parse(route.request().postData() || '{}')) } catch { queued.push({}) }
            body = running
            batchState = { batch: running }
          }
          if (action === 'runNextExportJob') body = { state: 'busy', batch: running }
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, t]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', t)
        }, [session, look, theme])
        const page = await context.newPage()
        try {
          await page.goto(`http://localhost:${PORT}/orders`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(400)
          const geo = await page.evaluate(() => {
            const card = document.querySelector('[data-factory-export]')
            if (!card) return null
            const chips = [...card.querySelectorAll('[aria-label="Factories"] button')]
            const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height } }
            const cr = box(card)
            return {
              card: cr,
              vw: window.innerWidth,
              pageWide: document.scrollingElement.scrollWidth,
              chips: chips.map((c) => {
                const cs = getComputedStyle(c)
                const spill = [...c.querySelectorAll('span')].filter((sp) => sp.scrollWidth > sp.clientWidth + 1 && getComputedStyle(sp).overflow !== 'hidden' && getComputedStyle(sp).textOverflow !== 'ellipsis').length
                return { text: c.textContent, ...box(c), color: cs.color, bg: cs.backgroundColor, spill }
              }),
            }
          })
          if (!geo) issues.push('no "Export by factory" card on the Orders screen')
          else {
            if (geo.chips.length !== NAMES.length + 2) issues.push(`expected ${NAMES.length + 2} chips (All, 8 factories, Unassigned), found ${geo.chips.length}`)
            if (geo.pageWide > geo.vw + 1) issues.push(`the page scrolls sideways: ${geo.pageWide}px wide in a ${geo.vw}px viewport`)
            if (!geo.chips.some((c) => c.text.startsWith('Unassigned (1)'))) issues.push('no "Unassigned (1)" chip')
            geo.chips.forEach((c, i) => {
              if (device.touch && (c.h < 44 || c.w < 44)) issues.push(`chip "${c.text}" is ${Math.round(c.w)}x${Math.round(c.h)}, under 44px`)
              if (c.r > geo.card.r + 0.5 || c.l < geo.card.l - 0.5) issues.push(`chip "${c.text}" leaves its card (${Math.round(c.l)}–${Math.round(c.r)} in ${Math.round(geo.card.l)}–${Math.round(geo.card.r)})`)
              if (c.spill) issues.push(`chip "${c.text}" paints text outside itself`)
              geo.chips.slice(i + 1).forEach((d) => {
                const w = Math.min(c.r, d.r) - Math.max(c.l, d.l)
                const h = Math.min(c.b, d.b) - Math.max(c.t, d.t)
                if (w > 1 && h > 1) issues.push(`chips "${c.text}" and "${d.text}" overlap by ${Math.round(w)}x${Math.round(h)}`)
              })
            })
            const chip = (re) => page.locator('[data-factory-export] [aria-label="Factories"] button').filter({ hasText: re }).first()
            await chip(/^Arawali/).click()
            await chip(/^Door Knob/).click()
            const pressed = await chip(/^Door Knob/).evaluate((c) => {
              const cs = getComputedStyle(c)
              return { on: c.getAttribute('aria-pressed'), color: cs.color, bg: cs.backgroundColor }
            })
            if (pressed.on !== 'true') issues.push('a pressed chip does not say so (aria-pressed)')
            if (pressed.color === pressed.bg) issues.push(`a pressed chip's text is its background colour (${pressed.color})`)
            const go = page.locator('[data-factory-export] > button').first()
            const text = (await go.textContent())?.trim()
            if (text !== 'Export 2 factories → 2 files') issues.push(`the export button reads "${text}", not "Export 2 factories → 2 files"`)
            await go.click()
            await page.waitForTimeout(500)
            if (queued.length !== 1) issues.push(`one press sent ${queued.length} queueFactoryExports`)
            else if (JSON.stringify(queued[0].factories) !== JSON.stringify(['Arawali', 'Door Knob'])) issues.push(`queued ${JSON.stringify(queued[0].factories)}, not Arawali then Door Knob`)
            const status = await page.evaluate(() => {
              const p = document.querySelector('[data-export-progress]')
              const st = p?.querySelector('[role="status"]')
              if (!p || !st) return null
              const r = st.getBoundingClientRect()
              const pr = p.getBoundingClientRect()
              return { text: st.textContent, over: st.scrollWidth - st.clientWidth, r: r.right, vw: window.innerWidth, panelR: pr.right, rows: p.querySelectorAll('[data-job]').length, wide: document.scrollingElement.scrollWidth }
            })
            if (!status) issues.push('no progress panel after the press')
            else {
              if (status.text !== want) issues.push(`progress reads "${status.text}", not "${want}"`)
              if (status.over > 1) issues.push(`the progress line is cut by ${status.over}px`)
              if (status.panelR > status.vw + 0.5) issues.push(`the progress panel runs off the screen (${Math.round(status.panelR)} > ${status.vw})`)
              if (status.rows !== 8) issues.push(`the panel lists ${status.rows} files, not 8`)
              if (status.wide > status.vw + 1) issues.push(`with the panel open the page scrolls sideways (${status.wide}px)`)
            }
            const small = await page.evaluate((touch) => {
              if (!touch) return []
              return [...document.querySelectorAll('[data-export-progress] a, [data-export-progress] button')]
                .map((el) => ({ n: el.getAttribute('aria-label') || el.textContent, r: el.getBoundingClientRect() }))
                .filter((x) => x.r.width > 0 && (x.r.height < 44 || x.r.width < 44)).map((x) => `${x.n} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`)
            }, device.touch)
            small.forEach((x) => issues.push(`small target in the progress panel: ${x}`))
            const busy = await go.evaluate((b) => [b.disabled, b.textContent.trim()])
            if (!busy[0] || busy[1] !== 'Building the files below…') issues.push(`while building, the export button is ${busy[0] ? 'disabled' : 'enabled'} and reads "${busy[1]}"`)
          }
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (SHOTS) await page.screenshot({ path: `${OUT}/factory-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`, fullPage: true })
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: 10 chips fit and read, two pressed send two factories, "${want}" on screen`)
        }
        await context.close()
      }
    }
  }
}

/**
 * Factory trips (docs/factory-trips.md 7.2). More → Factories & trips with two
 * trips and eight factories, the letter editor holding India's sixteen
 * letters, the Set active sheet, a conflict, and the four chip states plus a
 * conflict badge on the Orders screen with the listing's factory sheet open —
 * on the narrowest phone, two common ones and the iPad, Classic and Studio,
 * dark and day: no sideways scroll, every target at least 44 px, no text
 * painted outside its box, letters never cut. TRIPS_SHOTS=<dir> saves the
 * owner screenshots (iPhone 393 dark Classic, iPad 834 day Studio) at
 * deviceScaleFactor 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'trips')) {
  const TRIPS_SHOTS = process.env.TRIPS_SHOTS || ''
  if (TRIPS_SHOTS) fs.mkdirSync(TRIPS_SHOTS, { recursive: true })
  const devices = [
    { name: 'iPhone 320', width: 320, height: 640 },
    { name: 'iPhone 393', width: 393, height: 852 },
    { name: 'iPhone 430', width: 430, height: 932 },
    { name: 'iPad 834', width: 834, height: 1194 },
  ]
  const L = (id, name, over) => ({ listing_id: id, product_name: name, order_count: 3, units: 4, unsold_units: 0, revenue: 120, latest_order_sgt: '2026-12-08 22:10', ...over })
  const summary = {
    ...REPLIES.orderSummary,
    factories: { names: TRIP_FACTORIES.map((f) => f.name), source: 'truth', active_trip: 'India Dec 2026', active_trip_id: 'T001' },
    listings: [
      L('1734903629786286062', '(B) HOUZE x Table Matters - I12 Clearance Sale', { factory: 'Natural Fibres + Marble Supplier', factory_id: 'F006', lock: 'locked', factory_via: 'lock', trip: 'India Dec 2026', conflict: { letter: 'B', says_factory_id: 'F002', says_factory: 'Samarth', source: 'title' } }),
      L('1734900000000000011', '(G) INDIA Live Stream | HOUZE Dec 2026', { factory: 'Arawali', factory_id: 'F004', lock: 'locked', factory_via: 'lock', trip: 'India Dec 2026', conflict: null }),
      L('1734900000000000012', '(K) HOUZE Hand Made Ceramic Door Knob, 4 cm', { factory: 'Door Knob', factory_id: 'F008', lock: 'manual', factory_via: 'manual', trip: 'India Dec 2026', conflict: null }),
      L('1734900000000000013', '(J) Mr Bigg | Jodhpur', { factory: 'Jodhpur Furniture Supplier', factory_id: 'F007', lock: 'unlocked', factory_via: 'provisional', trip: 'India Dec 2026', conflict: null }),
      L('1734900000000000014', '(Z) Bowl with an unknown letter', { factory: 'Unassigned', factory_id: '', lock: 'unlocked', factory_via: '', conflict: null, unassigned_reason: 'letter_not_in_trip:Z@India Dec 2026' }),
    ],
  }
  /** Geometry of everything visible under `root`: sideways scroll, small targets, spilled text. */
  const GEO = (root) => {
    const scope = root ? document.querySelector(root) : document.body
    if (!scope) return { missing: true }
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
    const small = []
    for (const el of scope.querySelectorAll('button, a, select, input, summary')) {
      if (!visible(el)) continue
      const r = el.getBoundingClientRect()
      if (r.height < 43.5 || r.width < 43.5) small.push(`${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40)} ${Math.round(r.width)}x${Math.round(r.height)}`)
    }
    const spill = []
    for (const el of scope.querySelectorAll('*')) {
      if (!visible(el) || !el.childNodes.length) continue
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      if (!hasText) continue
      const cs = getComputedStyle(el)
      if (cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis' || cs.overflowX === 'auto') continue
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) spill.push(`"${el.textContent.trim().slice(0, 40)}" ${el.scrollWidth}>${el.clientWidth}`)
    }
    const vw = window.innerWidth
    const wide = document.scrollingElement.scrollWidth
    const off = [...scope.querySelectorAll('*')].filter((el) => visible(el) && el.getBoundingClientRect().right > vw + 0.5).map((el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 30))
    // A letter is never cut: each letter box shows all of its text.
    const letters = [...scope.querySelectorAll('[data-letter-row] input[aria-label^="Letter"]')].filter((i) => i.scrollWidth > i.clientWidth + 1).map((i) => i.value)
    // Factory names and state words are never cut with an ellipsis either (7.2:
    // they wrap): the spill check above skips ellipsis, so this one looks for it.
    const cut = [...scope.querySelectorAll('[data-factory-chip], [data-factory-chip] *, [data-listing-factory] button, [data-listing-factory] button *, [data-sheet-letter-row] *, [data-trip-pill], [data-trip-pill] *')]
      .filter((el) => visible(el) && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow === 'ellipsis')
      .map((el) => el.textContent.trim().slice(0, 40))
    // A factory picked in a select is shown whole (7.2): the wrapping label says exactly the chosen option, inside its box.
    const picks = [...scope.querySelectorAll('[data-wrap-select]')].filter(visible).map((w) => {
      const sel = w.querySelector('select'), lab = w.querySelector('[data-wrap-select-label]')
      const want = (sel && sel.selectedOptions[0] ? sel.selectedOptions[0].text : '').trim()
      return { want, got: (lab ? lab.textContent : '').trim(), over: lab ? lab.scrollWidth > lab.clientWidth + 1 : true }
    }).filter((x) => x.over || x.want !== x.got).map((x) => x.want || x.got)
    const bare = [...scope.querySelectorAll('[data-letter-row] select, select#change-factory')].filter((el) => !el.closest('[data-wrap-select]')).length
    if (bare) picks.push(`${bare} factory select(s) without a wrapping label`)
    return { small, spill, wide, vw, off: off.slice(0, 5), letters, cut: cut.concat(picks.map((x) => `factory select cuts ${x}`)) }
  }
  const report = (issues, where, g) => {
    if (!g || g.missing) { issues.push(`${where}: not on screen`); return }
    if (g.wide > g.vw + 1) issues.push(`${where}: the page scrolls sideways (${g.wide}px in ${g.vw}px)`)
    g.off.forEach((x) => issues.push(`${where}: runs off the right edge: ${x}`))
    g.small.forEach((x) => issues.push(`${where}: small target ${x}`))
    g.spill.forEach((x) => issues.push(`${where}: text spills ${x}`))
    g.letters.forEach((x) => issues.push(`${where}: letter ${x} is cut`))
    ;(g.cut || []).forEach((x) => issues.push(`${where}: text cut with an ellipsis: "${x}"`))
  }

  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'day']) {
      for (const device of devices) {
        const label = `trips ${look}/${theme}/${device.name}`
        const issues = []
        const sent = []
        // The owner's screenshots: iPhone 15 (393) and iPad Pro 11 (834), both looks, both themes.
        const shot = TRIPS_SHOTS && (device.width === 393 || device.width === 834)
        const tag = shot ? `${device.width === 393 ? 'iphone15' : 'ipadpro11'}-${look}-${theme === 'day' ? 'light' : 'dark'}` : ''
        const context = await browser.newContext({
          viewport: { width: device.width, height: device.height }, deviceScaleFactor: shot ? 2 : 1, hasTouch: true, isMobile: true,
          colorScheme: theme === 'dark' ? 'dark' : 'light',
        })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          let body = REPLIES[action]
          if (action === 'orderSummary') body = summary
          if (action === 'exportBatchStatus') body = { batch: null }
          if (['saveTrip', 'activateTrip', 'changeListingFactory', 'saveFactory'].includes(action)) {
            try { sent.push([action, JSON.parse(route.request().postData() || '{}')]) } catch { sent.push([action, {}]) }
          }
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, t]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', t)
        }, [session, look, theme])
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)))
        try {
          await page.goto(`http://localhost:${PORT}/more/factories`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(400)
          const trips = await page.evaluate(() => [...document.querySelectorAll('[data-trip]')].map((t) => t.getAttribute('data-trip')))
          if (JSON.stringify(trips) !== JSON.stringify(['Active', 'Draft'])) issues.push(`trips listed ${JSON.stringify(trips)}, not Active then Draft`)
          const factories = await page.locator('[aria-label="Factory list"] li').count()
          if (factories !== 8) issues.push(`${factories} factories listed, not 8`)
          await page.locator('button', { hasText: /^Conflicts \(3\)/ }).first().click()
          await page.waitForTimeout(150)
          if ((await page.locator('[data-sheet-letter-row]').count()) !== 2) issues.push('the two sheet letter changes are not listed under Conflicts')
          // Unassigned: the pinned listing, and the one press that adds its letter to its trip.
          await page.locator('button', { hasText: /^Unassigned \(1\)/ }).first().click()
          await page.waitForTimeout(150)
          if ((await page.locator('[data-waiting-row]').count()) !== 1) issues.push('the Unassigned listing is not listed')
          if (!(await page.locator('[aria-label="Look up a listing"] input#listing-lookup').count())) issues.push('no listing lookup on the trips screen')
          report(issues, 'trips screen', await page.evaluate(GEO, '[data-factory-trips]'))
          if (shot) await page.screenshot({ path: `${TRIPS_SHOTS}/trips-list-${tag}.png`, fullPage: true })
          await page.locator('[data-waiting-row] button', { hasText: /^Add Z to India Dec 2026$/ }).first().click()
          await page.waitForTimeout(300)
          const addZ = await page.evaluate(() => {
            const rows = [...document.querySelectorAll('[data-trip-editor] [data-letter-row]')]
            const last = rows[rows.length - 1]
            return { n: rows.length, z: last?.querySelector('input')?.value, focus: document.activeElement === last?.querySelector('select') }
          })
          if (addZ.n !== 17 || addZ.z !== 'Z' || !addZ.focus) issues.push(`"Add Z" opened ${JSON.stringify(addZ)}, not India's 16 letters plus Z with its factory focused`)
          report(issues, 'add a waiting letter', await page.evaluate(GEO, '[role="dialog"]'))
          if (shot) await page.screenshot({ path: `${TRIPS_SHOTS}/trip-add-letter-${tag}.png` })
          await page.keyboard.press('Escape')
          await page.waitForTimeout(200)

          // A new trip: three blank rows, Add letter puts the cursor in the new row.
          await page.locator('button', { hasText: /^New trip$/ }).first().click()
          await page.waitForTimeout(250)
          const blank = await page.locator('[data-trip-editor] [data-letter-row]').count()
          if (blank !== 3) issues.push(`a new trip opens with ${blank} rows, not 3`)
          await page.locator('[data-trip-editor] button', { hasText: /^Add letter$/ }).first().click()
          await page.waitForTimeout(150)
          const focused = await page.evaluate(() => {
            const rows = [...document.querySelectorAll('[data-trip-editor] [data-letter-row]')]
            return document.activeElement === rows[rows.length - 1]?.querySelector('input')
          })
          if (!focused) issues.push('Add letter did not put the cursor in the new letter box')
          await page.locator('[data-trip-editor] button', { hasText: /^Save$/ }).first().click()
          await page.waitForTimeout(200)
          const blankErrors = await page.locator('[data-trip-editor] [data-letter-row] .text-bad').count()
          if (blankErrors) issues.push(`${blankErrors} blank row(s) marked wrong after Save`)
          report(issues, 'new trip editor', await page.evaluate(GEO, '[role="dialog"]'))
          // The China map as the owner types it on a phone: the name, then A, B, C and their factories.
          await page.fill('[data-trip-editor] #trip-name', 'China Dec 2026')
          const typed = [['A', 'F002'], ['B', 'F003'], ['C', 'F006']]
          for (let i = 0; i < typed.length; i++) {
            const row = page.locator('[data-trip-editor] [data-letter-row]').nth(i)
            await row.locator('input').first().fill(typed[i][0].toLowerCase())
            await row.locator('select').first().selectOption(typed[i][1])
          }
          const shown = await page.evaluate(() => [...document.querySelectorAll('[data-trip-editor] [data-letter-row] input[aria-label^="Letter"]')].map((i) => i.value))
          if (JSON.stringify(shown.slice(0, 3)) !== JSON.stringify(['A', 'B', 'C'])) issues.push(`typed a, b, c and the boxes read ${JSON.stringify(shown)}`)
          report(issues, 'new China trip', await page.evaluate(GEO, '[role="dialog"]'))
          if (shot) await page.screenshot({ path: `${TRIPS_SHOTS}/trip-new-china-${tag}.png` })
          // Copy letters over typed rows asks first (never a silent wipe of China's A/B/C), and Keep mine keeps them.
          await page.locator('[data-trip-editor] select[aria-label="Copy letters from another trip"]').selectOption('T001')
          await page.waitForTimeout(150)
          if (!(await page.locator('[data-copy-ask]').count())) issues.push('Copy letters over typed rows did not ask first')
          report(issues, 'copy letters ask', await page.evaluate(GEO, '[role="dialog"]'))
          if (shot) {
            await page.locator('[data-copy-ask]').first().scrollIntoViewIfNeeded()
            await page.screenshot({ path: `${TRIPS_SHOTS}/trip-copy-ask-${tag}.png` })
          }
          await page.locator('[data-copy-ask] button', { hasText: /^Keep mine$/ }).first().click()
          await page.waitForTimeout(150)
          const kept = await page.evaluate(() => [...document.querySelectorAll('[data-trip-editor] [data-letter-row] select')].slice(0, 3).map((x) => x.value))
          if (JSON.stringify(kept) !== JSON.stringify(['F002', 'F003', 'F006'])) issues.push(`Keep mine left ${JSON.stringify(kept)}`)
          await page.keyboard.press('Escape')
          await page.waitForTimeout(200)

          await page.locator('button', { hasText: /^Edit letters$/ }).first().click()
          await page.waitForTimeout(250)
          const rows = await page.locator('[data-trip-editor] [data-letter-row]').count()
          if (rows !== 16) issues.push(`the editor shows ${rows} letter rows, not 16`)
          report(issues, 'letter editor', await page.evaluate(GEO, '[role="dialog"]'))
          if (shot) await page.screenshot({ path: `${TRIPS_SHOTS}/trip-letters-${tag}.png` })
          await page.locator('[data-trip-editor] button', { hasText: /^Save$/ }).first().click()
          await page.waitForTimeout(300)
          const saved = sent.find((x) => x[0] === 'saveTrip')
          if (!saved || saved[1].letters?.length !== 16 || saved[1].expect_version !== 'v1') issues.push(`Save sent ${JSON.stringify(saved && { n: saved[1].letters?.length, v: saved[1].expect_version })}, not 16 letters at v1`)

          await page.locator('[data-trip="Draft"] button', { hasText: /^Set active$/ }).first().click()
          await page.waitForTimeout(300)
          report(issues, 'set active', await page.evaluate(GEO, '[role="dialog"]'))
          const sw = await page.locator('[data-set-active] [role="switch"]').getAttribute('aria-checked').catch(() => null)
          if (sw !== 'true') issues.push('"Lock them to India Dec 2026 first" is not on by default')
          if (shot) await page.screenshot({ path: `${TRIPS_SHOTS}/set-active-${tag}.png` })
          await page.keyboard.press('Escape')
          await page.waitForTimeout(150)

          // The trip in force, where a listing gets its letter: the Live listing header, and the More row.
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(400)
          await page.locator('text=I12 Clearance Sale').first().click()
          await page.waitForTimeout(600)
          const pill = await page.locator('[data-listing-factory-row] [data-trip-pill="active"]').first().textContent().catch(() => null)
          if (pill !== 'Trip: India Dec 2026') issues.push(`the Live listing header shows ${JSON.stringify(pill)}, not "Trip: India Dec 2026"`)
          report(issues, 'live listing trip pill', await page.evaluate(GEO, '[data-listing-factory-row]'))
          if (shot) {
            await page.locator('[data-listing-factory-row]').first().scrollIntoViewIfNeeded()
            await page.screenshot({ path: `${TRIPS_SHOTS}/listing-trip-pill-${tag}.png` })
          }
          await page.goto(`http://localhost:${PORT}/more`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(400)
          const moreRow = await page.locator('a[href="/more/factories"]').first().textContent().catch(() => '')
          if (!/Active trip: India Dec 2026/.test(moreRow || '')) issues.push(`the More row reads ${JSON.stringify(moreRow)}`)

          await page.goto(`http://localhost:${PORT}/orders`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(500)
          const chips = await page.evaluate(() => [...document.querySelectorAll('[data-listing-factory-row] [data-chip]')].map((c) => c.getAttribute('data-chip')))
          if (JSON.stringify(chips) !== JSON.stringify(['locked', 'locked', 'manual', 'provisional', 'unassigned'])) issues.push(`chips ${JSON.stringify(chips)}`)
          const badge = await page.locator('[data-listing-factory-row] [data-conflict]').count()
          if (badge !== 1) issues.push(`${badge} conflict badges, not 1`)
          report(issues, 'orders chips', await page.evaluate(GEO, 'main'))
          await page.locator('[data-listing-factory-row] button[data-factory-chip]').first().click()
          await page.waitForTimeout(300)
          report(issues, 'listing factory sheet', await page.evaluate(GEO, '[role="dialog"]'))
          await page.locator('[data-listing-factory] button', { hasText: /^Change to Samarth$/ }).first().click()
          await page.waitForTimeout(150)
          if (shot) await page.screenshot({ path: `${TRIPS_SHOTS}/listing-chip-conflict-${tag}.png` })
          await page.locator('[data-change-confirm] button', { hasText: /^Change to Samarth$/ }).first().click()
          await page.waitForTimeout(300)
          const change = sent.find((x) => x[0] === 'changeListingFactory')
          if (!change || change[1].expect_factory_id !== 'F006' || change[1].factory_id !== 'F002') issues.push(`Change factory sent ${JSON.stringify(change && change[1])}`)
          if (shot) {
            await page.keyboard.press('Escape')
            await page.waitForTimeout(150)
            await page.locator('[data-listing-factory-row]').first().scrollIntoViewIfNeeded()
            await page.screenshot({ path: `${TRIPS_SHOTS}/orders-chips-${tag}.png` })
          }
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        errors.forEach((e) => issues.push(`page error: ${e}`))
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: trips, sheet letter, 16-letter and new-trip editors, Set active, trip pill, four chips and a conflict fit, 44px, nothing spills or is cut`)
        }
        await context.close()
      }
    }
  }
}

/**
 * CNY, the third cost currency (Brien, 9 Dec: "add another currency which
 * would be the Chinese yuan"). On the add screen in both styles, in both
 * themes, on the narrowest phone (320 px), a common one and the iPad: the
 * picker offers SGD, USD and CNY, all three fit beside or under the cost box
 * with no word spilling and no sideways scroll, the box keeps room to type,
 * and CNY once picked is what the phone remembers. Then in the stock sheet a
 * cost corrected in CNY leaves as one setCost carrying CNY and is said as
 * CN¥. CNY_SHOTS=<dir> saves the two owner screenshots (iPhone 15 Classic
 * dark, iPad Pro 11 Studio light) at deviceScaleFactor 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'cny')) {
  const CNY_SHOTS = process.env.CNY_SHOTS || ''
  if (CNY_SHOTS) fs.mkdirSync(CNY_SHOTS, { recursive: true })
  const devices = [
    { name: 'iPhone SE 320', width: 320, height: 640 },
    { name: 'iPhone 15', width: 393, height: 852 },
    { name: 'iPad Pro 11', width: 834, height: 1194 },
  ]
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'light']) {
      for (const device of devices) {
        const label = `cny ${look}/${theme}/${device.name}`
        const issues = []
        const sent = []
        const shot =
          CNY_SHOTS &&
          ((look === 'classic' && theme === 'dark' && device.name === 'iPhone 15') ||
            (look === 'studio' && theme === 'light' && device.name === 'iPad Pro 11'))
        const context = await browser.newContext({
          viewport: { width: device.width, height: device.height },
          deviceScaleFactor: shot ? 2 : 1,
          hasTouch: true,
          isMobile: true,
          colorScheme: theme,
        })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          let body = REPLIES[action]
          if (action === 'setCost') {
            try {
              sent.push(JSON.parse(route.request().postData() || '{}'))
            } catch {
              sent.push({ unreadable: route.request().postData() })
            }
            body = { identifier: 'A1', before_cost: '4.20', before_currency: 'SGD', cost: '21.84', cost_currency: 'CNY' }
          }
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, mode]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', mode)
          // The backend has said it stores costs, so the box is there at once.
          localStorage.setItem('tikshop:cost-supported', '1')
        }, [session, look, theme])
        const page = await context.newPage()
        try {
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          const row = page.locator('text=I12 Clearance Sale').first()
          if (await row.count()) await row.click()
          await page.waitForTimeout(600)
          const group = page.locator('[role="group"][aria-label="Cost currency"]').first()
          if (!(await group.count())) {
            issues.push('no cost currency picker on the add screen')
          } else {
            const names = (await group.getByRole('button').allTextContents()).map((t) => t.trim())
            if (names.join(',') !== 'SGD,USD,CNY') issues.push(`the picker offers ${names.join(', ')}, not SGD, USD, CNY`)
            const cny = group.getByRole('button', { name: 'CNY', exact: true })
            await group.scrollIntoViewIfNeeded()
            await cny.click()
            await page.waitForTimeout(150)
            if ((await cny.getAttribute('aria-pressed')) !== 'true') issues.push('CNY is not shown as picked after a tap')
            const remembered = await page.evaluate(() => localStorage.getItem('tikshop:cost-currency'))
            if (remembered !== 'CNY') issues.push(`the phone remembers ${JSON.stringify(remembered)}, not CNY`)
            const box = page.locator('input[aria-label="Cost (optional), in CNY"]').first()
            if (!(await box.count())) issues.push('the cost box does not say it is in CNY')
            else await box.fill('21.84')
            // Geometry, with enough numbers to diagnose without a second run.
            // The device's own width, not innerWidth: on a phone a row that
            // overflows widens the layout viewport, and innerWidth with it, so
            // measured against itself an overflow would always fit.
            const geo = await group.evaluate((g, vw) => {
              const r = g.getBoundingClientRect()
              const buttons = [...g.querySelectorAll('button')].map((b) => {
                const br = b.getBoundingClientRect()
                return { text: b.textContent.trim(), left: br.left, right: br.right, width: br.width, height: br.height, spill: b.scrollWidth - b.clientWidth }
              })
              const input = document.querySelector('input[aria-label^="Cost (optional)"]')
              const ir = input ? input.getBoundingClientRect() : null
              return {
                left: r.left, right: r.right, vw,
                pageScroll: document.documentElement.scrollWidth - vw,
                buttons, input: ir ? { left: ir.left, right: ir.right, width: ir.width } : null,
              }
            }, device.width)
            if (geo.left < 0 || geo.right > geo.vw + 0.5) issues.push(`the picker runs off the screen: ${Math.round(geo.left)}..${Math.round(geo.right)} of ${geo.vw}px`)
            if (geo.pageScroll > 0) issues.push(`the page scrolls sideways by ${geo.pageScroll}px`)
            for (const b of geo.buttons) {
              if (b.spill > 0) issues.push(`${b.text} spills its button by ${b.spill}px (${Math.round(b.width)}px wide)`)
              if (b.width < 44 || b.height < 44) issues.push(`${b.text} is ${Math.round(b.width)}x${Math.round(b.height)}px, under 44px`)
            }
            if (!geo.input) issues.push('no cost box beside the picker')
            else if (geo.input.width < 72) issues.push(`the cost box is ${Math.round(geo.input.width)}px wide beside the picker, too narrow to type in`)
            if (shot) {
              await box.scrollIntoViewIfNeeded()
              await page.waitForTimeout(200)
              const file = `${CNY_SHOTS}/cny-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`
              await page.screenshot({ path: file })
              console.log(`     screenshot ${file}`)
            }
          }

          // The stock sheet, on A1 (S$4.20 on record): corrected in CNY.
          const a1 = page.getByRole('button', { name: /^Stock and price for A1\b/ }).first()
          if (await a1.count()) {
            await a1.click()
            await page.waitForTimeout(300)
            const sheet = page.getByRole('dialog')
            const sbox = sheet.locator('input[aria-label^="Cost each"]')
            if (!(await sbox.count())) {
              issues.push('no cost box in the stock sheet')
            } else {
              const sgroup = sheet.locator('[role="group"][aria-label="Cost currency"]')
              const sgeo = await sgroup.evaluate((g, vw) => {
                const r = g.getBoundingClientRect()
                return { left: r.left, right: r.right, vw, spill: [...g.querySelectorAll('button')].map((b) => b.scrollWidth - b.clientWidth) }
              }, device.width)
              if (sgeo.left < 0 || sgeo.right > sgeo.vw + 0.5) issues.push(`the sheet's picker runs off the screen: ${Math.round(sgeo.left)}..${Math.round(sgeo.right)} of ${sgeo.vw}px`)
              if (sgeo.spill.some((s) => s > 0)) issues.push(`a currency spills its button in the sheet: ${sgeo.spill.join(',')}`)
              await sgroup.getByRole('button', { name: 'CNY', exact: true }).click()
              await sbox.fill('21.84')
              const save = sheet.getByRole('button', { name: 'Change to CN¥21.84', exact: true })
              if (!(await save.count())) issues.push('the sheet does not offer "Change to CN¥21.84"')
              else {
                await save.click()
                await page.waitForTimeout(600)
                const body = sent[0]
                if (!body) issues.push('Change to CN¥21.84 sent no setCost')
                else {
                  const want = { identifier: 'A1', cost: '21.84', cost_currency: 'CNY', expected_before: '4.20', expected_currency: 'SGD' }
                  for (const [k, v] of Object.entries(want)) {
                    if (body[k] !== v) issues.push(`setCost sent ${k}=${JSON.stringify(body[k])}, not ${JSON.stringify(v)}`)
                  }
                  if (sent.length !== 1) issues.push(`one tap sent ${sent.length} setCost requests`)
                }
                if (!(await page.getByText('A1: cost now CN¥21.84, was S$4.20.').count())) issues.push('the CNY change was not reported on screen')
              }
            }
          } else {
            issues.push('no A1 row to open the stock sheet from')
          }
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: SGD, USD, CNY fit and CNY is remembered; the sheet sends CNY and says CN¥`)
        }
        await context.close()
      }
    }
  }
}

/**
 * The cost currency guard (Brien, 10 Dec: E1-E5 saved as S$5 while the picker
 * sat on its SGD default; they were US$5). On a phone that has never chosen a
 * currency, List with a cost asks "Is this cost in SGD, USD or CNY?" before
 * anything is saved: three buttons of at least 44px, on screen, nothing
 * spilling, over everything; no draft until it is answered; the answer is
 * remembered and the draft carries it. Then, the listing's other costs being
 * S$ (the fixtures' A1 at S$4.20) and US$ (that draft), a CN¥ cost shows
 * "Other variations here are in S$ and US$ — keep CN¥?" with its one-tap
 * switch, in the screen's width. In the
 * stock sheet the question opens over the sheet and Escape closes only the
 * question. Both looks, both themes, 320 / 393 / 834. GUARD_SHOTS=<dir> saves
 * iPhone 15 dark and iPad Pro 11 light at deviceScaleFactor 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'guard')) {
  const GUARD_SHOTS = process.env.GUARD_SHOTS || ''
  if (GUARD_SHOTS) fs.mkdirSync(GUARD_SHOTS, { recursive: true })
  const devices = [
    { name: 'iPhone SE 320', width: 320, height: 640 },
    { name: 'iPhone 15', width: 393, height: 852 },
    { name: 'iPad Pro 11', width: 834, height: 1194 },
  ]
  const questionGeo = (page, vw) =>
    page.evaluate((vw) => {
      const d = document.querySelector('[data-currency-question] [role="dialog"]')
      if (!d) return null
      const r = d.getBoundingClientRect()
      const buttons = [...d.querySelectorAll('.grid button')].map((b) => {
        const br = b.getBoundingClientRect()
        const cx = br.left + br.width / 2
        const cy = br.top + br.height / 2
        const hit = document.elementFromPoint(cx, cy)
        return {
          text: b.textContent.trim(), w: br.width, h: br.height, left: br.left, right: br.right, top: br.top, bottom: br.bottom,
          spill: b.scrollWidth - b.clientWidth, onTop: !!hit && (hit === b || b.contains(hit)),
        }
      })
      return {
        title: d.querySelector('h2')?.textContent ?? '', left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        vw, vh: window.innerHeight, pageScroll: document.documentElement.scrollWidth - vw, buttons,
      }
    }, vw)
  const checkQuestion = (g, issues, where) => {
    if (!g) return issues.push(`${where}: no currency question`)
    if (g.title.trim() !== 'Is this cost in SGD, USD or CNY?') issues.push(`${where}: the question says ${JSON.stringify(g.title)}`)
    if (g.buttons.map((b) => b.text).join(',') !== 'SGDS$,USDUS$,CNYCN¥') issues.push(`${where}: answers ${g.buttons.map((b) => b.text).join(', ')}`)
    if (g.left < -0.5 || g.right > g.vw + 0.5 || g.top < -0.5 || g.bottom > g.vh + 0.5) issues.push(`${where}: the question runs off the screen`)
    if (g.pageScroll > 0) issues.push(`${where}: the page scrolls sideways by ${g.pageScroll}px`)
    for (const b of g.buttons) {
      if (b.w < 44 || b.h < 44) issues.push(`${where}: ${b.text} is ${Math.round(b.w)}x${Math.round(b.h)}px, under 44px`)
      if (b.spill > 0) issues.push(`${where}: ${b.text} spills its button by ${b.spill}px`)
      if (!b.onTop) issues.push(`${where}: ${b.text} is covered by something else`)
    }
  }
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'light']) {
      for (const device of devices) {
        const label = `guard ${look}/${theme}/${device.name}`
        const issues = []
        const sent = []
        const shot =
          GUARD_SHOTS &&
          ((theme === 'dark' && device.name === 'iPhone 15') || (theme === 'light' && device.name === 'iPad Pro 11'))
        const context = await browser.newContext({
          viewport: { width: device.width, height: device.height },
          deviceScaleFactor: shot ? 2 : 1,
          hasTouch: true,
          isMobile: true,
          colorScheme: theme,
        })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          let body = REPLIES[action]
          if (action === 'setCost') {
            try { sent.push(JSON.parse(route.request().postData() || '{}')) } catch { sent.push({}) }
          }
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, mode]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', mode)
          localStorage.setItem('tikshop:cost-supported', '1')
          // A phone that has never chosen a cost currency: nothing saved.
        }, [session, look, theme])
        const page = await context.newPage()
        const drafts = () =>
          page.evaluate(
            () =>
              new Promise((resolve) => {
                const req = indexedDB.open('tikshop')
                req.onerror = () => resolve(-1)
                req.onsuccess = () => {
                  const db = req.result
                  const names = [...db.objectStoreNames]
                  const store = names.find((n) => /draft/i.test(n)) || names[0]
                  if (!store) return resolve(0)
                  const all = db.transaction(store).objectStore(store).getAll()
                  all.onsuccess = () => resolve(all.result.map((d) => [d.cost ?? '', d.cost_currency ?? '']))
                  all.onerror = () => resolve(-1)
                }
              }),
          )
        try {
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          const row = page.locator('text=I12 Clearance Sale').first()
          if (await row.count()) await row.click()
          await page.waitForTimeout(700)
          const png = await page.evaluate(() => {
            const c = document.createElement('canvas')
            c.width = 320
            c.height = 320
            const x = c.getContext('2d')
            x.fillStyle = '#9a7d5a'
            x.fillRect(0, 0, 320, 320)
            return c.toDataURL('image/png').split(',')[1]
          })
          await page.locator('[data-testid="photo-library-input"]').first().setInputFiles({ name: 'bowl.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
          await page.locator('img[alt="Product"]').first().waitFor({ timeout: 8000 }).catch(() => {})
          await page.locator('input[aria-label="Variant name"]').fill('Brass bowl')
          await page.locator('input[aria-label="Price in Singapore dollars"]').fill('12')
          await page.locator('input[aria-label="Stock"]').fill('3')
          await page.locator('input[aria-label^="Cost (optional), in"]').first().fill('5')
          await page.waitForFunction(() => {
            const b = [...document.querySelectorAll('button')].find((x) => /^List [A-Z]+\d+$/.test(x.textContent?.trim() ?? '') && x.offsetParent)
            return b && !b.disabled
          }, null, { timeout: 8000 })
          const list = page.getByRole('button', { name: /^List [A-Z]+\d+$/ }).filter({ visible: true }).first()
          await list.click()
          await page.locator('[data-currency-question] [role="dialog"]').waitFor({ timeout: 4000 })
          checkQuestion(await questionGeo(page, device.width), issues, 'add form')
          const before = await drafts()
          if (Array.isArray(before) && before.length) issues.push(`a draft was saved before the question was answered: ${JSON.stringify(before)}`)
          if (shot) {
            const file = `${GUARD_SHOTS}/guard-question-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`
            await page.screenshot({ path: file })
            console.log(`     screenshot ${file}`)
          }
          await page.locator('[data-currency-question] .grid button', { hasText: 'USD' }).click()
          await page.waitForFunction(() => document.querySelector('input[aria-label="Variant name"]')?.value === '', null, { timeout: 8000 })
          await page.waitForTimeout(400)
          const after = await drafts()
          if (!Array.isArray(after) || !after.some((d) => d[0] === '5' && d[1] === 'USD')) issues.push(`the draft is not US$5: ${JSON.stringify(after)}`)
          const remembered = await page.evaluate(() => localStorage.getItem('tikshop:cost-currency'))
          if (remembered !== 'USD') issues.push(`the phone remembers ${JSON.stringify(remembered)}, not USD`)

          // The listing's other costs are now S$ (A1 at S$4.20) and US$ (the
          // draft just saved): a CN¥ cost warns.
          await page.locator('[role="group"][aria-label="Cost currency"] button', { hasText: 'CNY' }).first().click()
          await page.locator('input[aria-label^="Cost (optional), in"]').first().fill('26')
          const note = page.locator('[data-mixed-currency]').first()
          await note.waitFor({ timeout: 2000 }).catch(() => {})
          if (!(await note.count())) issues.push('no mixed-currency warning for a CN¥ cost on an S$ / US$ listing')
          else {
            const text = (await note.textContent()) ?? ''
            if (!text.includes('Other variations here are in S$ and US$ — keep CN¥?')) issues.push(`the warning says ${JSON.stringify(text)}`)
            const ng = await note.evaluate((n, vw) => {
              const r = n.getBoundingClientRect()
              const b = n.querySelector('button').getBoundingClientRect()
              const p = n.querySelector('p')
              return { left: r.left, right: r.right, vw, bw: b.width, bh: b.height, spill: p.scrollWidth - p.clientWidth }
            }, device.width)
            if (ng.left < 0 || ng.right > ng.vw + 0.5) issues.push(`the warning runs off the screen: ${Math.round(ng.left)}..${Math.round(ng.right)} of ${ng.vw}px`)
            if (ng.bw < 44 || ng.bh < 44) issues.push(`Use S$ is ${Math.round(ng.bw)}x${Math.round(ng.bh)}px`)
            if (ng.spill > 0) issues.push(`the warning's words spill by ${ng.spill}px`)
            if (shot) {
              await note.scrollIntoViewIfNeeded()
              await page.waitForTimeout(150)
              const file = `${GUARD_SHOTS}/guard-mixed-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`
              await page.screenshot({ path: file })
              console.log(`     screenshot ${file}`)
            }
            await note.getByRole('button', { name: 'Use S$' }).click()
            if (await page.locator('[data-mixed-currency]').count()) issues.push('the warning stays after Use S$')
            const sgd = page.locator('[role="group"][aria-label="Cost currency"] button', { hasText: 'SGD' }).first()
            if ((await sgd.getAttribute('aria-pressed')) !== 'true') issues.push('Use S$ did not pick SGD')
          }

          // The stock sheet on a phone that never chose: asked over the sheet.
          await page.evaluate(() => {
            localStorage.removeItem('tikshop:cost-currency')
            localStorage.removeItem('tikshop:cost-currency-chosen')
          })
          const a1 = page.getByRole('button', { name: /^Stock and price for A1\b/ }).first()
          if (!(await a1.count())) issues.push('no A1 row to open the stock sheet from')
          else {
            await a1.click()
            await page.waitForTimeout(300)
            const sheet = page.getByRole('dialog').first()
            await sheet.locator('input[aria-label^="Cost each"]').fill('5.10')
            await sheet.getByRole('button', { name: 'Change to S$5.10', exact: true }).click()
            await page.locator('[data-currency-question] [role="dialog"]').waitFor({ timeout: 4000 }).catch(() => {})
            checkQuestion(await questionGeo(page, device.width), issues, 'stock sheet')
            if (sent.length) issues.push('setCost was sent before the question was answered')
            await page.keyboard.press('Escape')
            await page.waitForTimeout(200)
            if (await page.locator('[data-currency-question]').count()) issues.push('Escape did not close the question')
            if (!(await sheet.locator('input[aria-label^="Cost each"]').count())) issues.push('Escape on the question closed the stock sheet too')
            if (sent.length) issues.push('setCost was sent after the question was closed unanswered')
          }
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: asked once before saving, answer kept; mixed currency warned; over the sheet, Escape closes only it`)
        }
        await context.close()
      }
    }
  }
}

/**
 * "Same", the Variant name box's repeat button (Brien, 6 Dec), in both looks
 * on a phone and an iPad. Before anything is saved it offers the newest
 * variation on the listing (B15's "Showroom Floor Lamp" in the fixtures);
 * after one save, the name just saved. A tap fills the box and nothing else:
 * no draft, no price or stock, the cursor at the end, and the box exactly as
 * tall as it was ("without using even more screen space").
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'repeat')) {
  const SAVED = '220x270cm - Quilt'
  for (const look of ['studio', 'classic']) {
    for (const device of [{ name: 'iPhone 15', width: 393, height: 852 }, { name: 'iPad Pro 11', width: 834, height: 1194 }]) {
      const label = `repeat ${look}/${device.name}`
      const issues = []
      const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
      await context.route('**script.google.com/**', (route) => {
        const action = new URL(route.request().url()).searchParams.get('action') ?? ''
        const body = REPLIES[action]
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
      })
      await context.addInitScript(([tok, s]) => {
        localStorage.setItem('tikshop.session', tok)
        localStorage.setItem('tikshop.shop', 'HZ')
        localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
        localStorage.setItem('tikshop.skin', s)
      }, [session, look])
      const page = await context.newPage()
      // The box, the button, and the block the box sits in (its label in
      // Studio, its wrapper in Classic): what "no more space" is measured on.
      const measure = () =>
        page.evaluate(() => {
          const input = document.querySelector('input[aria-label="Variant name"]')
          if (!input) return null
          const block = input.closest('label') ?? input.parentElement.parentElement
          const b = document.querySelector('button[aria-label^="Repeat previous name"]')
          const r = (el) => {
            const x = el.getBoundingClientRect()
            return { left: x.left, right: x.right, top: x.top, bottom: x.bottom, w: x.width, h: x.height }
          }
          const chip = b?.firstElementChild
          return {
            input: r(input),
            block: r(block),
            value: input.value,
            padRight: parseFloat(getComputedStyle(input).paddingRight),
            button: b ? { ...r(b), name: b.getAttribute('aria-label'), chip: r(chip) } : null,
            focused: document.activeElement === input,
            caret: input.selectionStart,
            price: document.querySelector('input[aria-label="Price in Singapore dollars"]')?.value ?? null,
            stock: document.querySelector('input[aria-label="Stock"]')?.value ?? null,
            // Studio's "Same name as ..." row: must not appear for the name
            // "Same" itself filled (it would push List under the thumb).
            dupWarning: [...document.querySelectorAll('p')].some((p) => /^Same name as /.test(p.textContent?.trim() ?? '')),
            listTop: (() => {
              const l = [...document.querySelectorAll('button')].find((x) => /^List [A-Z]+\d+$/.test(x.textContent?.trim() ?? ''))
              return l ? l.getBoundingClientRect().top : null
            })(),
          }
        })
      const drafts = () =>
        page.evaluate(
          () =>
            new Promise((resolve) => {
              const req = indexedDB.open('tikshop')
              req.onerror = () => resolve(-1)
              req.onsuccess = () => {
                const db = req.result
                if (!db.objectStoreNames.contains('drafts')) return resolve(0)
                const c = db.transaction('drafts').objectStore('drafts').count()
                c.onsuccess = () => resolve(c.result)
                c.onerror = () => resolve(-1)
              }
            }),
        )
      const inside = (m) =>
        m.button &&
        m.button.left >= m.input.left - 0.5 && m.button.right <= m.input.right + 0.5 &&
        m.button.top >= m.input.top - 0.5 && m.button.bottom <= m.input.bottom + 0.5
      try {
        await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
        const row = page.locator('text=I12 Clearance Sale').first()
        if (await row.count()) await row.click()
        await page.waitForTimeout(800)

        const first = await measure()
        if (!first) throw new Error('no Variant name box')
        if (first.button?.name !== 'Repeat previous name: Showroom Floor Lamp') {
          issues.push(`before any save it offers ${JSON.stringify(first.button?.name ?? 'nothing')}, not the newest variation (B15 Showroom Floor Lamp)`)
        }

        // One save, as an operator makes it.
        const png = await page.evaluate(() => {
          const c = document.createElement('canvas')
          c.width = 320
          c.height = 320
          const x = c.getContext('2d')
          x.fillStyle = '#5a7d9a'
          x.fillRect(0, 0, 320, 320)
          return c.toDataURL('image/png').split(',')[1]
        })
        await page.locator('[data-testid="photo-library-input"]').first().setInputFiles({ name: 'quilt.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
        await page.locator('img[alt="Product"]').first().waitFor({ timeout: 8000 }).catch(() => {})
        await page.locator('input[aria-label="Variant name"]').fill(SAVED)
        await page.locator('input[aria-label="Price in Singapore dollars"]').fill('89')
        await page.locator('input[aria-label="Stock"]').fill('3')
        const list = page.getByRole('button', { name: /^List [A-Z]+\d+$/ }).first()
        await list.waitFor({ timeout: 5000 })
        await page.waitForFunction(() => {
          const b = [...document.querySelectorAll('button')].find((x) => /^List [A-Z]+\d+$/.test(x.textContent?.trim() ?? ''))
          return b && !b.disabled
        }, null, { timeout: 8000 })
        await list.click()
        await page.waitForFunction(() => document.querySelector('input[aria-label="Variant name"]')?.value === '', null, { timeout: 8000 })
        await page.waitForTimeout(500)
        const savedDrafts = await drafts()
        if (savedDrafts !== 1) issues.push(`the save left ${savedDrafts} drafts, expected 1`)

        const shown = await measure()
        if (!shown.button) issues.push('no "Same" button after a save')
        else {
          if (shown.button.name !== `Repeat previous name: ${SAVED}`) issues.push(`after a save it offers ${JSON.stringify(shown.button.name)}, not the name just saved`)
          if (!inside(shown)) issues.push(`the button is not inside the box: button ${JSON.stringify(shown.button)}, box ${JSON.stringify(shown.input)}`)
          if (shown.button.w < 43.5 || shown.button.h < 43.5) issues.push(`tap target ${Math.round(shown.button.w)}x${Math.round(shown.button.h)}, under 44x44`)
          // Typed text ends at the padding; the visible chip must start after it.
          const textEnd = shown.input.right - shown.padRight
          if (shown.button.chip.left < textEnd - 0.5) issues.push(`the chip starts at ${Math.round(shown.button.chip.left)}px, over typed text ending at ${Math.round(textEnd)}px`)
          if (shown.button.chip.left < 0 || shown.button.chip.right > device.width) issues.push('the chip is off screen')
        }
        if (SHOTS || process.env.REPEAT_SHOTS) {
          const dir = process.env.REPEAT_SHOTS || OUT
          fs.mkdirSync(dir, { recursive: true })
          await page.locator('input[aria-label="Variant name"]').scrollIntoViewIfNeeded()
          await page.screenshot({ path: `${dir}/repeat-${look}-${device.name.replace(/\s+/g, '-')}.png` })
        }

        // The tap, through the touch path a phone uses.
        await page.locator('button[aria-label^="Repeat previous name"]').tap()
        await page.waitForTimeout(400)
        const after = await measure()
        if (after.value !== SAVED) issues.push(`a tap left the box holding ${JSON.stringify(after.value)}, not ${JSON.stringify(SAVED)}`)
        if (!after.focused) issues.push('after a tap the box does not have the focus')
        if (after.caret !== SAVED.length) issues.push(`after a tap the cursor is at ${after.caret}, not at the end (${SAVED.length})`)
        if (after.price !== '' || after.stock !== '') issues.push(`a tap changed price/stock to ${JSON.stringify([after.price, after.stock])}`)
        if (after.button) issues.push('the button still shows when the box already holds its name')
        if (after.padRight > 40) issues.push(`the box keeps ${after.padRight}px of right padding with no button`)
        const afterDrafts = await drafts()
        if (afterDrafts !== savedDrafts) issues.push(`a tap changed the drafts from ${savedDrafts} to ${afterDrafts}: it saved`)
        // No more space: the box and its block are the same height with the
        // button (just after the save) as without it (after the tap).
        for (const [what, a, b] of [['box', shown.input.h, after.input.h], ['name block', shown.block.h, after.block.h], ['box', first.input.h, after.input.h]]) {
          if (Math.abs(a - b) > 0.5) issues.push(`the ${what} is ${Math.round(a)}px tall with the button and ${Math.round(b)}px without`)
        }
        // Nothing below moves on a tap: no duplicate-name warning row for the
        // name the button itself filled.
        if (after.dupWarning) issues.push('a tap brought up the "Same name as" warning row')
        if (shown.listTop !== null && after.listTop !== null && Math.abs(shown.listTop - after.listTop) > 0.5) {
          issues.push(`a tap moved List from ${Math.round(shown.listTop)}px to ${Math.round(after.listTop)}px`)
        }

        // Adding a colour keeps it hidden, so a second tap cannot wipe the
        // colour; and it is never offered over words of the operator's own.
        await page.keyboard.type(' Blue')
        await page.waitForTimeout(200)
        const extended = await measure()
        if (extended.value !== `${SAVED} Blue`) issues.push(`typing after a tap gave ${JSON.stringify(extended.value)}, not appended`)
        if (extended.button) issues.push('the button came back after a colour was added: a second tap would wipe it')
        if (extended.padRight > 40) issues.push(`the box took ${extended.padRight}px of right padding back while the colour was typed`)
        await page.locator('input[aria-label="Variant name"]').fill('Red')
        await page.waitForTimeout(200)
        const own = await measure()
        if (own.button) issues.push('the button is offered over words the operator typed ("Red"): a tap would replace them')
      } catch (e) {
        issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
      }
      if (issues.length) {
        failures += issues.length
        console.log(`FAIL ${label}`)
        issues.forEach((i) => console.log(`       ${i}`))
      } else {
        console.log(`ok   ${label}: offers the listing's newest, then the name just saved; a tap fills it, caret at the end, no save, no extra height, no warning row; hidden once a colour is added or over own words`)
      }
      await context.close()
    }
  }
}

/**
 * "Use previous" on price, stock and cost (Brien, 9 Dec): a chip inside each
 * box fills it with the previous variation's figure. On an iPhone and an
 * iPad, Classic and Studio, dark and day: each chip sits inside its box, is
 * a 44 px target, never over typed text, says the figure it will fill; a tap
 * fills that box only, focuses it, copies the cost's currency, saves nothing
 * and adds no height. PREVFILL_SHOTS=<dir> writes a screenshot before and
 * after the taps.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'listing-prevfill')) {
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'day']) {
      for (const device of [{ name: 'Phone 320', width: 320, height: 568 }, { name: 'iPhone 15', width: 393, height: 852 }, { name: 'iPad Pro 11', width: 834, height: 1194 }]) {
        const label = `prevfill ${look}/${theme}/${device.name}`
        const issues = []
        const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          const body = PREVFILL_REPLIES[action]
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, t]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', t)
        }, [session, look, theme])
        const page = await context.newPage()
        const FIELDS = [
          ['price', 'input[aria-label="Price in Singapore dollars"]', 'Use previous price S$24.50', '24.50'],
          ['stock', 'input[aria-label="Stock"]', 'Use previous stock 6', '6'],
          ['cost', 'input[aria-label^="Cost (optional), in"]', 'Use previous cost US$3.20', '3.20'],
        ]
        const measure = () =>
          page.evaluate((fields) => {
            const r = (el) => {
              const x = el.getBoundingClientRect()
              return { left: x.left, right: x.right, top: x.top, bottom: x.bottom, w: x.width, h: x.height }
            }
            const out = {}
            for (const [what, sel] of fields) {
              const input = document.querySelector(sel)
              if (!input) continue
              const b = document.querySelector(`button[aria-label^="Use previous ${what}"]`)
              out[what] = {
                input: r(input),
                box: r(input.parentElement),
                value: input.value,
                padLeft: parseFloat(getComputedStyle(input).paddingLeft),
                padRight: parseFloat(getComputedStyle(input).paddingRight),
                focused: document.activeElement === input,
                button: b ? { ...r(b), name: b.getAttribute('aria-label'), text: b.textContent.trim(), chip: r(b.firstElementChild) } : null,
              }
            }
            out.currency = document.querySelector('[role="group"][aria-label="Cost currency"] button[aria-pressed="true"]')?.textContent?.trim() ?? null
            out.question = !!document.querySelector('[data-currency-question]')
            out.name = document.querySelector('input[aria-label="Variant name"]')?.value ?? null
            const l = [...document.querySelectorAll('button')].find((x) => /^(List|Add .* to list) [A-Z]+\d+$/.test(x.textContent?.trim() ?? ''))
            out.listTop = l ? l.getBoundingClientRect().top : null
            return out
          }, FIELDS.map(([w, s]) => [w, s]))
        try {
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          const row = page.locator('text=I12 Clearance Sale').first()
          if (await row.count()) await row.click()
          await page.locator('button[aria-label^="Use previous cost"]').first().waitFor({ timeout: 6000 }).catch(() => {})
          await page.waitForTimeout(400)
          await page.locator('input[aria-label="Variant name"]').fill('Rattan Floor Lamp Blue')
          const before = await measure()
          for (const [what, , name, value] of FIELDS) {
            const f = before[what]
            if (!f) { issues.push(`no ${what} box`); continue }
            if (!f.button) { issues.push(`no "use previous" button in the ${what} box`); continue }
            if (f.button.name !== name) issues.push(`${what}: says ${JSON.stringify(f.button.name)}, not ${JSON.stringify(name)}`)
            // A box too narrow for the figure (Classic's cost at 320) gets the
            // icon alone; its name still says the figure. Anywhere else the chip shows it.
            const iconOnly = f.button.text === '' && f.padRight <= 44.5
            if (!f.button.text.includes(value) && !iconOnly) issues.push(`${what}: the chip shows ${JSON.stringify(f.button.text)}, not the figure ${value}`)
            if (f.input.right > f.box.right + 0.5) issues.push(`${what}: the box runs ${Math.round(f.input.right - f.box.right)}px past its place`)
            if (f.input.w - f.padLeft - f.padRight < 24) issues.push(`${what}: only ${Math.round(f.input.w - f.padLeft - f.padRight)}px left of the chip`)
            const inside = f.button.left >= f.input.left - 0.5 && f.button.right <= f.input.right + 0.5 && f.button.top >= f.input.top - 0.5 && f.button.bottom <= f.input.bottom + 0.5
            if (!inside) issues.push(`${what}: the button is not inside its box`)
            if (f.button.w < 43.5 || f.button.h < 43.5) issues.push(`${what}: tap target ${Math.round(f.button.w)}x${Math.round(f.button.h)}, under 44x44`)
            if (f.button.chip.left < f.input.right - f.padRight - 0.5) issues.push(`${what}: the chip starts over the typing area`)
            if (f.button.chip.left < 0 || f.button.chip.right > device.width) issues.push(`${what}: the chip is off screen`)
          }
          if (SHOTS || process.env.PREVFILL_SHOTS) {
            const dir = process.env.PREVFILL_SHOTS || OUT
            fs.mkdirSync(dir, { recursive: true })
            await page.locator('input[aria-label="Price in Singapore dollars"]').scrollIntoViewIfNeeded()
            await page.screenshot({ path: `${dir}/prevfill-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png` })
          }
          // Typing the start of a figure: the chip is the icon alone, and the
          // box keeps room for what is typed (Studio's three in a row).
          for (const [what, sel, , value] of FIELDS) {
            // A one-character figure typed whole hides the button; nothing to check.
            if (value.length < 2) continue
            await page.locator(sel).fill(value.slice(0, 1))
            await page.waitForTimeout(120)
            const f = (await measure())[what]
            if (!f?.button) { issues.push(`${what}: the button went away at the start of its own figure`); continue }
            const room = f.input.w - f.padLeft - f.padRight
            if (room < 24) issues.push(`${what}: only ${Math.round(room)}px left to type in beside the chip`)
            if (f.button.chip.left < f.input.right - f.padRight - 0.5) issues.push(`${what}: the icon chip starts over the typed text`)
            await page.locator(sel).fill('')
          }
          await page.locator('input[aria-label="Variant name"]').focus()
          for (const [what] of FIELDS) {
            const b = page.locator(`button[aria-label^="Use previous ${what}"]`)
            if (await b.count()) await b.tap()
            await page.waitForTimeout(250)
            const m = await measure()
            if (!m[what]?.focused) issues.push(`after the ${what} tap its box does not have the focus`)
          }
          const after = await measure()
          for (const [what, , , value] of FIELDS) {
            if (after[what]?.value !== value) issues.push(`${what}: a tap left ${JSON.stringify(after[what]?.value)}, not ${value}`)
            if (after[what]?.button) issues.push(`${what}: the button still shows with the box holding its figure`)
            if (Math.abs((after[what]?.input.h ?? 0) - (before[what]?.input.h ?? 0)) > 0.5) issues.push(`${what}: the box changed height`)
          }
          if (after.currency !== 'USD') issues.push(`the cost's currency is ${after.currency}, not the previous variation's USD`)
          if (after.name !== 'Rattan Floor Lamp Blue') issues.push(`the taps changed the name to ${JSON.stringify(after.name)}`)
          if (after.question) issues.push('a tap brought up the currency question')
          if (before.listTop !== null && after.listTop !== null && Math.abs(before.listTop - after.listTop) > 0.5) {
            issues.push(`the taps moved List from ${Math.round(before.listTop)}px to ${Math.round(after.listTop)}px`)
          }
          if (SHOTS || process.env.PREVFILL_SHOTS) {
            const dir = process.env.PREVFILL_SHOTS || OUT
            await page.locator('input[aria-label="Price in Singapore dollars"]').scrollIntoViewIfNeeded()
            await page.screenshot({ path: `${dir}/prevfill-${look}-${theme}-${device.name.replace(/\s+/g, '-')}-after.png` })
          }
          // Editing is the undo: emptied, it is offered again.
          await page.locator('input[aria-label="Price in Singapore dollars"]').fill('')
          await page.waitForTimeout(150)
          if (!(await measure()).price?.button) issues.push('price: emptied, the button does not come back')
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: price, stock and cost chips inside their boxes, 44px, showing the figure; taps fill each, focus it, copy USD, no question, no save, no movement`)
        }
        await context.close()
      }
    }
  }
}

/**
 * Turning the iPad: landscape, then portrait, without a reload (Brien, 4 Dec).
 *
 * "When I rotate from landscape to portrait, the app doesn't snap to its
 * correct size and width." Every check above loads each screen fresh at one
 * size, so a page that is right in both orientations but stays wide after
 * turning from one to the other passed all of them. Something laid out or
 * measured for 1194 px that does not give the width back at 834 px makes
 * Safari widen the layout viewport, and with pinch locked the person cannot
 * zoom back out of it.
 *
 * Each screen is opened on a landscape iPad Pro 11, in Classic and in Studio,
 * then turned to portrait, back to landscape and to portrait again. After each
 * turn the page must be exactly the new width: nothing scrolls sideways,
 * nothing visible ends past the right edge (a strip that scrolls sideways on
 * purpose is its own business), and the viewport is the device's width at
 * scale 1, not zoomed out to fit something wider.
 */
const ROTATION_INSPECT = (expected) => {
  const describe = (el) => {
    let s = el.tagName.toLowerCase()
    if (el.id) s += `#${el.id}`
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 4) : []
    if (cls.length) s += `.${cls.join('.')}`
    const label = el.getAttribute('aria-label') || (el.children.length === 0 ? (el.textContent || '').trim() : '')
    if (label) s += ` "${label.replace(/\s+/g, ' ').slice(0, 30)}"`
    const parent = el.parentElement
    if (parent && parent !== document.body) {
      const pc = typeof parent.className === 'string' ? parent.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : []
      s = `${parent.tagName.toLowerCase()}${pc.length ? `.${pc.join('.')}` : ''} > ${s}`
    }
    return s
  }
  const visible = (el, r) => {
    if (r.width <= 0 || r.height <= 0) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01
  }
  /** Inside a strip that scrolls (or clips) sideways on purpose, whose own box is on screen. */
  const contained = (el) => {
    for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX
      // A strip that scrolls or clips sideways is fine only if the strip itself
      // ends on screen; one that is itself 1194 px wide is the problem.
      if ((ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') && n.getBoundingClientRect().right <= window.innerWidth + 1) return true
    }
    return false
  }
  const doc = document.documentElement
  const offenders = []
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    if (r.right <= window.innerWidth + 1) continue
    if (!visible(el, r)) continue
    if (contained(el)) continue
    // Report the outermost offender only: its children follow it out.
    const parent = el.parentElement
    if (parent && parent !== document.body && parent.getBoundingClientRect().right > window.innerWidth + 1 && !contained(parent)) continue
    offenders.push(`${describe(el)} right=${Math.round(r.right)}px width=${Math.round(r.width)}px`)
  }
  const vv = window.visualViewport
  // The page's own frame, to set against a fresh load at the same size.
  const frame = ['header', 'main', 'nav']
    .map((sel) => {
      const el = document.querySelector(sel)
      return el ? `${sel}=${Math.round(el.getBoundingClientRect().width)}` : null
    })
    .filter(Boolean)
    .join(' ')
  // Heights too: Studio's add screen is a fixed 100dvh frame, and a dvh that
  // is not worked out again after a turn would leave it the landscape height.
  const detail = document.querySelector('.listing-detail')
  const heights = `viewportH=${doc.clientHeight}${detail ? ` detailH=${Math.round(detail.getBoundingClientRect().height)}` : ''}`
  return {
    frame,
    heights,
    viewportTag: document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null,
    innerWidth: window.innerWidth,
    expected,
    docScroll: doc.scrollWidth,
    bodyScroll: document.body.scrollWidth,
    scrollX: Math.round(window.scrollX),
    vvWidth: vv ? Math.round(vv.width) : null,
    vvScale: vv ? Math.round(vv.scale * 100) / 100 : null,
    offenders: offenders.slice(0, 6),
  }
}

{
  // iPad mini, iPad Pro 11 and iPad Pro 12.9. The 12.9 matters most for
  // Studio: its landscape layout starts at exactly 1024 px wide, which is the
  // 12.9's portrait width, so only the orientation test keeps it off there.
  const IPADS = [
    { name: 'iPad mini', portrait: { width: 744, height: 1133 } },
    { name: 'iPad Pro 11', portrait: { width: 834, height: 1194 } },
    { name: 'iPad Pro 12.9', portrait: { width: 1024, height: 1366 } },
  ]
  for (const ipad of IPADS) for (const skin of ['classic', 'studio']) {
    const PORTRAIT = ipad.portrait
    const LANDSCAPE = { width: PORTRAIT.height, height: PORTRAIT.width }
    const TURNS = [['portrait', PORTRAIT], ['landscape', LANDSCAPE], ['portrait again', PORTRAIT]]
    for (const screen of SCREENS) {
      // The word pad screens are swept on phone and iPad above; turning the
      // iPad is about the page's own frame.
      if (screen.skins) continue
      if (ONLY && screen.id !== ONLY) continue
      const context = await browser.newContext({
        viewport: LANDSCAPE,
        screen: PORTRAIT,
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      })
      await context.route('**script.google.com/**', (route) => {
        const action = new URL(route.request().url()).searchParams.get('action') ?? ''
        const body = (screen.replies ?? REPLIES)[action]
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
      })
      await context.addInitScript(([tok, look]) => {
        localStorage.setItem('tikshop.session', tok)
        localStorage.setItem('tikshop.shop', 'HZ')
        localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
        localStorage.setItem('tikshop.theme', 'dark')
        localStorage.setItem('tikshop.skin', look)
      }, [session, skin])
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
      await page.goto(`http://localhost:${PORT}${screen.path}`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(250)
      await screen.setup(page)

      const label = `rotation/${skin}/${ipad.name}/${screen.id}`
      const issues = []
      const shippedTag = await page.evaluate(() => document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null)
      let lastPortrait = null
      for (const [name, size] of TURNS) {
        await page.setViewportSize(size)
        // Layout, the resize and orientation handlers, then one more frame
        // for anything they changed.
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
        await page.waitForTimeout(350)
        const got = await page.evaluate(ROTATION_INSPECT, size.width)
        if (SHOTS) await page.screenshot({ path: `${OUT}/rotation-${skin}-${ipad.name.replace(/\s+/g, '-')}-${screen.id}-${name.replace(/\s+/g, '-')}.png` })
        const at = `after turning to ${name} (${size.width}px)`
        if (got.innerWidth > size.width + 1) issues.push(`${at}: the viewport stayed ${got.innerWidth}px wide (zoomed out to fit something wider)`)
        if (got.vvScale !== null && Math.abs(got.vvScale - 1) > 0.01) issues.push(`${at}: the page is at scale ${got.vvScale}, not 1`)
        if (got.docScroll > got.innerWidth + 1) issues.push(`${at}: the page is ${got.docScroll}px wide in a ${got.innerWidth}px viewport`)
        if (got.bodyScroll > got.innerWidth + 1) issues.push(`${at}: the body is ${got.bodyScroll}px wide in a ${got.innerWidth}px viewport`)
        if (got.scrollX !== 0) issues.push(`${at}: the page is scrolled ${got.scrollX}px sideways`)
        got.offenders.forEach((o) => issues.push(`${at}: past the right edge: ${o}`))
        // The reset in lib/rotation.ts loosens the tag for one frame; it must
        // always be back to what the page shipped with, or the zoom lock is off.
        if (got.viewportTag !== shippedTag) issues.push(`${at}: the viewport tag was left as "${got.viewportTag}"`)
        if (size === PORTRAIT) lastPortrait = got
      }

      // Turned to portrait must look like opened in portrait: the header, page
      // and tab bar the same width as on a fresh load at that size.
      const fresh = await context.newPage()
      await fresh.setViewportSize(PORTRAIT)
      await fresh.goto(`http://localhost:${PORT}${screen.path}`, { waitUntil: 'networkidle' })
      await fresh.waitForTimeout(250)
      await screen.setup(fresh)
      const want = await fresh.evaluate(ROTATION_INSPECT, PORTRAIT.width)
      await fresh.close()
      if (lastPortrait && want.frame !== lastPortrait.frame) {
        issues.push(`turned to portrait is not the same as opened in portrait: ${lastPortrait.frame} against ${want.frame}`)
      }
      if (lastPortrait && want.heights !== lastPortrait.heights) {
        issues.push(`turned to portrait is not the same height as opened in portrait: ${lastPortrait.heights} against ${want.heights}`)
      }
      errors.forEach((e) => issues.push(e.slice(0, 120)))
      if (issues.length) {
        failures += issues.length
        console.log(`FAIL ${label}`)
        issues.slice(0, 12).forEach((i) => console.log(`       ${i}`))
      } else {
        console.log(`ok   ${label}  (landscape, portrait, landscape, portrait)`)
      }
      await context.close()
    }
  }
}

/**
 * Auto-enhance photos (Brien, 6 Dec), in both styles, on a phone and an iPad.
 *
 * The switch: in More, On by default, Off and On again remembered on this
 * device across a reload. The sweep above clicks it; this proves the click
 * reached the photo path, not only the button's colour.
 *
 * The photo path, timed: a 1600x1200 JPEG picked from the gallery into the
 * single listing (and, in Studio, two into Bulk Add) goes through the real
 * encode, so the page's own counters (`window.__tikshopEnhance`) must show it
 * enhanced at the 1080 upload size, without an error, inside the 300 ms
 * budget, and Bulk Add's tile copies not enhanced a second time. Switched
 * off, the next photo is not enhanced. The time is logged here unthrottled
 * and at 4x CPU slow-down (Lighthouse's slow phone); only the unthrottled
 * figure is held to the budget, since the app itself pauses enhancing for
 * the session after two runs in a row over it (the first, cold run not
 * counted). The photo the app saved, picked again from the gallery, carries
 * the app's marker and is not enhanced a second time.
 */
const ENHANCE_JPEG = async (page) =>
  page.evaluate(async () => {
    // A quilt on a stone floor under warm light, with noise, drawn here.
    const c = document.createElement('canvas')
    c.width = 1600
    c.height = 1200
    const x = c.getContext('2d')
    x.fillStyle = '#a08f78'
    x.fillRect(0, 0, 1600, 1200)
    for (let i = 0; i < 40; i++) {
      x.fillStyle = i % 3 ? '#e9dcc4' : '#b0475a'
      x.fillRect(400 + (i % 8) * 100, 250 + Math.floor(i / 8) * 140, 90, 120)
    }
    const img = x.getImageData(0, 0, 1600, 1200)
    let seed = 5
    for (let p = 0; p < img.data.length; p += 4) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      const n = (seed % 13) - 6
      img.data[p] += n
      img.data[p + 1] += n
      img.data[p + 2] += n
    }
    x.putImageData(img, 0, 0)
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(bin)
  })
const enhanceStatsOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__tikshopEnhance ?? null)))

if (!ROTATION_ONLY && (!ONLY || ONLY === 'enhance')) {
  for (const look of ['classic', 'studio']) {
    for (const device of [{ name: 'iPhone 15', width: 393, height: 852 }, { name: 'iPad Pro 11', width: 834, height: 1194 }]) {
      const label = `enhance ${look}/${device.name}`
      const issues = []
      const notes = []
      const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 1, hasTouch: true, isMobile: true })
      await context.route('**script.google.com/**', (route) => {
        const action = new URL(route.request().url()).searchParams.get('action') ?? ''
        const body = REPLIES[action]
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
      })
      // Only once, so the reload below keeps what was chosen on the page.
      await context.addInitScript(([tok, s]) => {
        if (sessionStorage.getItem('audit.enhance.seeded')) return
        sessionStorage.setItem('audit.enhance.seeded', '1')
        localStorage.setItem('tikshop.session', tok)
        localStorage.setItem('tikshop.shop', 'HZ')
        localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
        localStorage.setItem('tikshop.skin', s)
        localStorage.removeItem('tikshop.autoEnhance')
      }, [session, look])
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(String(e).split('\n')[0]))
      try {
        // ---- The switch ----
        await page.goto(`http://localhost:${PORT}/more`, { waitUntil: 'networkidle' })
        await page.waitForTimeout(300)
        const group = page.getByRole('group', { name: 'Auto-enhance photos' })
        const pressed = async () => (await group.locator('button[aria-pressed="true"]').allTextContents()).map((t) => t.trim())
        const stored = () => page.evaluate(() => localStorage.getItem('tikshop.autoEnhance'))
        if (!(await group.count())) issues.push('no "Auto-enhance photos" switch in More')
        else {
          if ((await pressed()).join() !== 'On') issues.push(`the switch starts on ${JSON.stringify(await pressed())}, not On`)
          await group.getByRole('button', { name: 'Off', exact: true }).click()
          if ((await pressed()).join() !== 'Off') issues.push('Off did not take')
          if ((await stored()) !== 'off') issues.push(`Off stored ${JSON.stringify(await stored())}, not "off"`)
          await page.reload({ waitUntil: 'networkidle' })
          await page.waitForTimeout(300)
          if ((await pressed()).join() !== 'Off') issues.push(`after a reload the switch reads ${JSON.stringify(await pressed())}, not Off`)
          await group.getByRole('button', { name: 'On', exact: true }).click()
          if ((await pressed()).join() !== 'On' || (await stored()) !== 'on') issues.push('On did not take, or was not stored')
        }

        // ---- The photo path, timed ----
        const jpeg = Buffer.from(await ENHANCE_JPEG(page), 'base64')
        await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
        const row = page.locator('text=I12 Clearance Sale').first()
        if (await row.count()) await row.click()
        await page.waitForTimeout(500)
        const pick = async () => {
          const before = (await enhanceStatsOf(page)) ?? { done: 0, skipped: 0, errors: 0 }
          const input = page.locator('input[data-testid="photo-library-input"]').first()
          if (!(await input.count())) return { missing: true }
          await input.setInputFiles({ name: 'quilt.jpg', mimeType: 'image/jpeg', buffer: jpeg })
          await page.locator('img[alt="Product"]').first().waitFor({ timeout: 8000 }).catch(() => {})
          await page.waitForTimeout(300)
          return { before, after: await enhanceStatsOf(page) }
        }
        const timed = []
        const one = await pick()
        if (one.missing) issues.push('no gallery picker in the listing form')
        else if (!one.after || one.after.done !== one.before.done + 1) issues.push(`a gallery photo was not enhanced (${JSON.stringify(one.after)})`)
        else {
          const last = one.after.last
          timed.push(last.ms)
          if (last.width !== 1080 || last.height !== 1080) issues.push(`enhanced at ${last.width}x${last.height}, not the 1080 upload square`)
          if (one.after.errors) issues.push(`enhance errors: ${JSON.stringify(one.after.problems)}`)
          if (one.after.slow || last.ms > 300) issues.push(`enhance took ${last.ms} ms at 1080, over the 300 ms budget`)
          // Twice more, for a steadier figure, and once at 4x CPU slow-down.
          for (let k = 0; k < 2; k++) {
            const again = await pick()
            if (again.after?.last) timed.push(again.after.last.ms)
          }
          const cdp = await context.newCDPSession(page)
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
          const slow = await pick()
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
          const slowMs = slow.after?.last?.ms
          notes.push(`1080 enhance ${timed.join('/')} ms, ${slowMs ?? '?'} ms at 4x CPU slow-down`)
          if (slow.after?.slow) notes.push('the 4x runs went over budget: this session paused enhancing, as designed')
          // The photo as the app saved it, picked again: marked, so not enhanced twice.
          const saved = await page.evaluate(async () => {
            const img = document.querySelector('img[alt="Product"]')
            if (!img) return null
            const b = new Uint8Array(await (await fetch(img.src)).arrayBuffer())
            let bin = ''
            for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000))
            return btoa(bin)
          })
          if (!saved) issues.push('could not read back the saved photo to pick it again')
          else {
            const input = page.locator('input[data-testid="photo-library-input"]').first()
            const before = (await enhanceStatsOf(page)) ?? { done: 0, runs: 0 }
            await input.setInputFiles({ name: 'saved.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(saved, 'base64') })
            await page.waitForTimeout(800)
            const after = await enhanceStatsOf(page)
            if (!after || after.done !== before.done || after.runs !== before.runs)
              issues.push(`the app's own enhanced photo, picked again, was enhanced again (${JSON.stringify({ before: before.done, after: after?.done })})`)
          }
        }
        // Switched off: the next photo goes as it was.
        await page.evaluate(() => localStorage.setItem('tikshop.autoEnhance', 'off'))
        await page.reload({ waitUntil: 'networkidle' })
        const row2 = page.locator('text=I12 Clearance Sale').first()
        if (await row2.count()) await row2.click()
        await page.waitForTimeout(500)
        const off = await pick()
        if (!off.missing && off.after && off.after.done !== off.before.done) issues.push('switched off, a photo was still enhanced')
        await page.evaluate(() => localStorage.setItem('tikshop.autoEnhance', 'on'))

        // ---- Bulk Add (Studio): each full photo once, the tile copy never ----
        if (look === 'studio') {
          await page.reload({ waitUntil: 'networkidle' })
          const row3 = page.locator('text=I12 Clearance Sale').first()
          if (await row3.count()) await row3.click()
          await page.waitForTimeout(500)
          const open = page.getByRole('button', { name: 'Bulk add', exact: true }).first()
          if (await open.count()) await open.click()
          await page.waitForTimeout(300)
          const input = page.locator('input[type=file][multiple]').first()
          if (!(await input.count())) issues.push('the Bulk add sheet did not open')
          else {
            const before = (await enhanceStatsOf(page))?.done ?? 0
            await input.setInputFiles([1, 2].map((i) => ({ name: `bulk-${i}.jpg`, mimeType: 'image/jpeg', buffer: jpeg })))
            await page.waitForFunction(() => document.querySelectorAll('input[aria-label^="Design for"], [aria-label^="Design words for"]').length >= 2, null, { timeout: 8000 }).catch(() => {})
            await page.waitForTimeout(300)
            const after = await enhanceStatsOf(page)
            const done = (after?.done ?? 0) - before
            if (done !== 2) issues.push(`Bulk Add: ${done} enhance runs for 2 photos (want 2: each full photo once, its tile copy not again)`)
          }
        }
      } catch (e) {
        issues.push(`did not finish: ${String(e).split('\n')[0].slice(0, 160)}`)
      }
      if (errors.length) issues.push(`page errors: ${errors.slice(0, 3).join(' | ')}`)
      if (issues.length) {
        failures += issues.length
        console.log(`FAIL ${label}`)
        issues.forEach((i) => console.log(`       ${i}`))
      } else {
        console.log(`ok   ${label}${notes.length ? `  (${notes.join('; ')})` : ''}`)
      }
      await context.close()
    }
  }
}

/**
 * Paste into text boxes on a phone (Brien, 9 Dec: "on mobile, I am not able
 * to long press and paste into this field", the Add a listing search).
 *
 * Every visible text box on the screens people type on, on an iPhone and a
 * Pixel in both looks: the box handles its own touches (touch-action auto,
 * not the page-wide `manipulation`), neither it nor any ancestor turns off
 * selection or the long-press callout, and its type is 16px or more so iOS
 * does not zoom on focus. In the Add a listing sheet both boxes have a Paste
 * button, a 44px target, that puts the clipboard in the box (a product link
 * gives its listing ID). PASTE_SHOTS=<dir> writes screenshots of the sheet.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'paste')) {
  const SHOTS_DIR = process.env.PASTE_SHOTS || ''
  if (SHOTS_DIR) fs.mkdirSync(SHOTS_DIR, { recursive: true })
  const PRODUCTS = {
    products: [
      { listing_id: '1734903629786286062', product_name: 'HOUZE x Table Matters - I12 Clearance Sale', status: 'ACTIVATE', sku_count: 3, image: '' },
      { listing_id: '1734901671510509550', product_name: 'Table Matters - Assorted 7-inch Ramen Bowl', status: 'ACTIVATE', sku_count: 1, image: '' },
    ],
    next_page_token: '',
  }
  const boxesOf = (page) =>
    page.evaluate(() => {
      const out = []
      const sel = "input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]), textarea, [contenteditable='true'], [contenteditable='']"
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.id || el.tagName).slice(0, 40)
        const bad = []
        const own = getComputedStyle(el)
        if (own.touchAction !== 'auto') bad.push(`touch-action ${own.touchAction}`)
        if (parseFloat(own.fontSize) < 16) bad.push(`${own.fontSize} type (iOS zooms on focus)`)
        for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
          const s = getComputedStyle(n)
          const who = n === el ? 'itself' : `ancestor <${n.tagName.toLowerCase()}${n.className && typeof n.className === 'string' ? '.' + n.className.split(/\s+/)[0] : ''}>`
          if (n === el && (s.userSelect === 'none' || s.webkitUserSelect === 'none')) bad.push(`user-select none on ${who}`)
          if (s.webkitTouchCallout === 'none') bad.push(`-webkit-touch-callout none on ${who}`)
        }
        if (bad.length) out.push(`"${name}": ${bad.join(', ')}`)
      }
      return out
    })
  for (const look of ['classic', 'studio']) {
    for (const device of [{ name: 'iPhone 15', width: 393, height: 852 }, { name: 'Pixel 8', width: 412, height: 915 }]) {
      for (const theme of device.name === 'iPhone 15' ? ['dark', 'day'] : ['dark']) {
        const label = `paste ${look}/${theme}/${device.name}`
        const issues = []
        let boxes = 0
        const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://localhost:${PORT}` })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          const body = action === 'tiktokProducts' ? PRODUCTS : REPLIES[action]
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, t]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', t)
        }, [session, look, theme])
        const page = await context.newPage()
        const sweep = async (where) => {
          await page.waitForTimeout(400)
          boxes += await page.evaluate(() => document.querySelectorAll('input, textarea').length)
          for (const b of await boxesOf(page)) issues.push(`${where}: ${b}`)
        }
        const shot = async (name) => {
          if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/${name}-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png` })
        }
        const setClipboard = (text) => page.evaluate((t) => navigator.clipboard.writeText(t), text)
        const target = async (name) => {
          const b = page.getByRole('button', { name, exact: true })
          if (!(await b.count())) {
            issues.push(`no "${name}" button`)
            return null
          }
          const r = await b.boundingBox()
          if (!r || r.width < 44 || r.height < 44) issues.push(`"${name}" is ${r ? `${Math.round(r.width)}x${Math.round(r.height)}` : 'not drawn'}, under 44x44`)
          return b
        }
        try {
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          await page.getByRole('button', { name: 'Add Listing', exact: true }).first().click()
          await page.waitForTimeout(500)
          await sweep('Add a listing, search')
          await shot('add-search')
          const search = page.getByPlaceholder('Search your products')
          const ps = await target('Paste into search')
          if (ps) {
            await setClipboard('  Ramen Bowl ')
            await ps.click()
            await page.waitForTimeout(200)
            if ((await search.inputValue()) !== 'Ramen Bowl') issues.push(`Paste into search gave "${await search.inputValue()}", not "Ramen Bowl"`)
            if (!(await page.getByText('Table Matters - Assorted 7-inch Ramen Bowl').count())) issues.push('the pasted search did not find the product')
            await shot('add-search-pasted')
          }
          await page.getByRole('button', { name: 'Or paste a listing ID' }).click()
          await page.waitForTimeout(300)
          await sweep('Add a listing, by ID')
          const pid = await target('Paste a listing ID')
          if (pid) {
            await setClipboard('https://shop.tiktok.com/view/product/1734906684322056174?region=SG')
            await pid.click()
            await page.waitForTimeout(200)
            const v = await page.locator('#listing-id').inputValue()
            if (v !== '1734906684322056174') issues.push(`Paste a listing ID gave "${v}" from a product link`)
            await shot('add-id-pasted')
          }
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          const row = page.locator('text=I12 Clearance Sale').first()
          if (await row.count()) await row.click()
          await sweep('listing form')
          const a1 = page.getByRole('button', { name: /^Stock and price for A1\b/ }).first()
          if (await a1.count()) {
            await a1.click()
            await sweep('stock sheet')
          }
          for (const path of ['/orders', '/profit']) {
            await page.goto(`http://localhost:${PORT}${path}`, { waitUntil: 'networkidle' })
            await sweep(path)
          }
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: ${boxes} text boxes keep the long press and 16px type; both Paste buttons paste`)
        }
        await context.close()
      }
    }
  }
}

/**
 * The Live Listing list's Select, Undo, Arrange and sort, walked through as a
 * person would (9 Dec), in both looks, day and dark, on an iPhone 15 and an
 * iPad Pro 11: a long press by finger ticks one row only; three ticked and the bar; the question; Hide, then the Undo
 * toast, and Undo puts the same three back in one call; Arrange with a row
 * held mid-drag, then a drag by finger (real touches, so the handle's
 * touch-action is tested), nothing sent and the same order after a reload;
 * the sort sheet. LISTORDER_SHOTS=<dir> saves each state at
 * scale 2, for looking at.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'listorder')) {
  const SHOTS_DIR = process.env.LISTORDER_SHOTS || ''
  if (SHOTS_DIR) fs.mkdirSync(SHOTS_DIR, { recursive: true })
  for (const look of ['classic', 'studio']) {
    for (const device of [{ name: 'iPhone 15', width: 393, height: 852 }, { name: 'iPad Pro 11', width: 834, height: 1194 }]) {
      for (const theme of ['day', 'dark']) {
        const label = `listorder ${look}/${theme}/${device.name}`
        const issues = []
        const asked = []
        const context = await browser.newContext({ viewport: { width: device.width, height: device.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          let sent = {}
          try { sent = JSON.parse(route.request().postData() || '{}') } catch { sent = {} }
          asked.push({ action, sent })
          const body = replyFor(action, route.request())
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, t]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', t)
        }, [session, look, theme])
        const page = await context.newPage()
        const shot = async (what) => {
          if (SHOTS_DIR) await page.screenshot({ path: path.join(SHOTS_DIR, `${look}-${theme}-${device.name.replace(/\s+/g, '-')}-${what}.png`) })
        }
        try {
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          // Real touches (CDP), not the mouse: a long press and a drag by the
          // handle are finger gestures, and the browser's touch-action decides
          // them, which page.mouse never meets.
          const cdp = await context.newCDPSession(page)
          const touch = (type, x, y) =>
            cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] })
          {
            // A long press ticks the pressed row and only that one, though the
            // rows shrink under the finger as Select starts (Classic, iPhone).
            const row = page.locator('[data-arrange-id]').nth(1)
            const id = await row.getAttribute('data-arrange-id')
            const rb = await row.boundingBox()
            await touch('touchStart', rb.x + rb.width / 2, rb.y + rb.height / 2)
            await page.waitForTimeout(700)
            await touch('touchEnd')
            await page.waitForTimeout(300)
            const ticked = await page.locator('[role="checkbox"][aria-checked="true"]').evaluateAll((bs) =>
              bs.map((b) => b.closest('[data-arrange-id]').getAttribute('data-arrange-id')),
            )
            if (ticked.join() !== id) issues.push(`a long press on ${id} ticked [${ticked.join(', ')}]`)
            await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          }
          await page.getByRole('button', { name: 'Select', exact: true }).click()
          const boxes = page.locator('[role="checkbox"][aria-label^="Select "]')
          const picked = []
          for (let i = 0; i < 3; i++) {
            picked.push(await boxes.nth(i).evaluate((b) => b.closest('[data-arrange-id]').getAttribute('data-arrange-id')))
            await boxes.nth(i).click()
          }
          await page.waitForTimeout(150)
          await shot('1-selected')
          const bar = await page.locator('[data-testid="selection-bar"]').textContent()
          if (!/3 selected/.test(bar)) issues.push(`the bar reads "${bar}"`)
          await page.getByRole('button', { name: 'Hide', exact: true }).click()
          await page.waitForTimeout(150)
          await shot('2-confirm')
          await page.getByRole('button', { name: 'Hide 3', exact: true }).click()
          await page.waitForTimeout(400)
          await shot('3-undo')
          const hides = asked.filter((a) => a.action === 'hideListings')
          if (hides.length !== 1) issues.push(`hiding three made ${hides.length} hideListings calls, not 1`)
          else if (hides[0].sent.listing_ids !== picked.join(',') || hides[0].sent.hidden !== 'true') issues.push(`hideListings sent ${JSON.stringify(hides[0].sent)}, not the three ticked`)
          const toast = await page.locator('[data-testid="undo-toast"]').textContent().catch(() => '')
          if (!/3 listings hidden/.test(toast || '')) issues.push(`the toast reads "${toast}"`)
          const left = await page.locator('[data-arrange-id]').count()
          await page.getByRole('button', { name: 'Undo', exact: true }).click()
          await page.waitForTimeout(400)
          const undo = asked.filter((a) => a.action === 'hideListings')[1]
          if (!undo || undo.sent.hidden !== 'false' || undo.sent.listing_ids !== picked.join(',')) issues.push(`Undo sent ${JSON.stringify(undo?.sent)}`)
          if ((await page.locator('[data-arrange-id]').count()) !== left + 3) issues.push('Undo did not bring the three back')

          await page.getByRole('button', { name: 'Arrange', exact: true }).click()
          await page.waitForTimeout(150)
          const handle = page.locator('[data-drag-handle]').first()
          const box = await handle.boundingBox()
          // Carried just past the middle of the next row, whatever the rows' heights in this look.
          const past = await page.evaluate(() => {
            const [a, b] = [...document.querySelectorAll('[data-arrange-id]')].map((r) => r.getBoundingClientRect())
            return b.top + b.height / 2 - (a.top + a.height / 2) + 14
          })
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await page.mouse.down()
          for (let k = 1; k <= 6; k++) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + (k * past) / 6)
          await page.waitForTimeout(200)
          await shot('4-arrange-drag')
          const shifted = await page.evaluate(() => [...document.querySelectorAll('[data-arrange-id]')].filter((r) => r.style.transform).length)
          if (shifted < 2) issues.push(`mid-drag, ${shifted} rows moved (the carried one and the one it passed)`)
          await page.mouse.up()
          await page.waitForTimeout(200)
          {
            // The same by finger: the third row's handle carried down past the
            // fourth. The page must hold still, the row must move, and nothing
            // is sent: the order is this phone's own.
            const before = asked.length
            const ids = await page.locator('[data-arrange-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-arrange-id')))
            const h = page.locator('[data-drag-handle]').nth(2)
            await h.scrollIntoViewIfNeeded()
            const hb = await h.boundingBox()
            const step = await page.evaluate(() => {
              const [, , a, b] = [...document.querySelectorAll('[data-arrange-id]')].map((r) => r.getBoundingClientRect())
              return b.top + b.height / 2 - (a.top + a.height / 2) + 14
            })
            const y0 = await page.evaluate(() => window.scrollY)
            const x = hb.x + hb.width / 2
            const y = hb.y + hb.height / 2
            await touch('touchStart', x, y)
            for (let k = 1; k <= 8; k++) {
              await touch('touchMove', x, y + (k * step) / 8)
              await page.waitForTimeout(16)
            }
            await page.waitForTimeout(150)
            const y1 = await page.evaluate(() => window.scrollY)
            await touch('touchEnd')
            await page.waitForTimeout(400)
            const after = await page.locator('[data-arrange-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-arrange-id')))
            if (Math.abs(y1 - y0) > 4) issues.push(`a touch drag on the handle scrolled the page ${y1 - y0}px`)
            if (after.indexOf(ids[2]) !== 3) issues.push(`a touch drag left the third row at index ${after.indexOf(ids[2])}, not 3`)
            const sent = asked.slice(before).map((a) => a.action)
            if (sent.length) issues.push(`a touch drag asked the backend for ${sent.join(', ')}; the order is this phone's only`)
          }
          await page.getByRole('button', { name: 'Done', exact: true }).click()
          await page.waitForTimeout(150)
          {
            // Kept on this phone: the same order after a reload.
            const arranged = await page.locator('[data-arrange-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-arrange-id')))
            await page.reload({ waitUntil: 'networkidle' })
            const reloaded = await page.locator('[data-arrange-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-arrange-id')))
            if (reloaded.join() !== arranged.join()) issues.push(`after a reload the list reads ${reloaded.join(', ')}, not the order arranged (${arranged.join(', ')})`)
            if (asked.some((a) => a.action === 'reorderListings')) issues.push('the order was sent to the backend')
            await shot('5-arranged-after-reload')
          }
          await page.locator('button[aria-label^="Sort: "]').click()
          await page.waitForTimeout(150)
          await shot('6-sort')
          await page.getByRole('button', { name: /^Title A–Z/ }).click()
          await page.waitForTimeout(150)
          const titles = await page.locator('[data-arrange-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-arrange-id')))
          const want = ['1734900000000000012', '1734900000000000011', '1734900000000000010']
          if (titles.slice(0, 3).join() !== want.join()) issues.push(`Title A–Z put ${titles.slice(0, 3).join(', ')} first, not (A), (B2), (B10)`)
          await shot('7-sorted-title')
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: long press ticks one, select 3, one hide call, Undo in one call, drag (mouse and touch) kept on this phone only and after a reload, sort by title`)
        }
        await context.close()
      }
    }
  }
}

/**
 * The Profit tab's rates line (owner decision, 19 Dec 2026: the Profit
 * Calculator sheet is the master for rates). With the sheet's answer it reads
 * "Rates from the Profit Calculator sheet · updated <time>" and a US$ cost is
 * converted at the sheet's fx (1.32 here, not the built-in 1.3); with an answer
 * that fell back to built-in figures it shows the warning chip. On the
 * narrowest phone and a common one, both looks, both themes: the line and chip
 * stay on screen with nothing spilling. RATES_SHOTS=<dir> saves iPhone 15
 * Studio dark at deviceScaleFactor 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'rates')) {
  const RATES_SHOTS = process.env.RATES_SHOTS || ''
  if (RATES_SHOTS) fs.mkdirSync(RATES_SHOTS, { recursive: true })
  const devices = [
    { name: 'iPhone SE 320', width: 320, height: 640 },
    { name: 'iPhone 15', width: 393, height: 852 },
  ]
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'light']) {
      for (const device of devices) {
        for (const mode of ['sheet', 'default']) {
          const label = `rates ${look}/${theme}/${device.name}/${mode}`
          const issues = []
          const asked = []
          const shot = RATES_SHOTS && look === 'studio' && theme === 'dark' && device.name === 'iPhone 15'
          const context = await browser.newContext({
            viewport: { width: device.width, height: device.height },
            deviceScaleFactor: shot ? 2 : 1,
            hasTouch: true,
            isMobile: true,
            colorScheme: theme,
          })
          await context.route('**script.google.com/**', (route) => {
            const action = new URL(route.request().url()).searchParams.get('action') ?? ''
            asked.push(`${route.request().method()} ${action}`)
            let body = REPLIES[action]
            if (action === 'rates') {
              body = mode === 'sheet'
                ? { ...REPLIES.rates, rates: { ...REPLIES.rates.rates, fx: 1.32 } }
                : { ...REPLIES.rates, source: 'default', warnings: ['the Profit Calculator sheet could not be read: audit'] }
            }
            route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
          })
          await context.addInitScript(([tok, s, m]) => {
            localStorage.setItem('tikshop.session', tok)
            localStorage.setItem('tikshop.shop', 'HZ')
            localStorage.setItem('tikshop.skin', s)
            localStorage.setItem('tikshop.theme', m)
          }, [session, look, theme])
          const page = await context.newPage()
          try {
            await page.goto(`http://localhost:${PORT}/profit`, { waitUntil: 'networkidle' })
            await page.waitForTimeout(400)
            if (!asked.includes('GET rates')) issues.push(`the app never asked for rates by GET (asked: ${asked.join(', ')})`)
            const line = page.locator('[aria-label="Rates source"]').first()
            if (!(await line.count())) issues.push('no rates line on the Profit tab')
            else {
              const src = await line.getAttribute('data-rates-source')
              if (src !== mode) issues.push(`the line says source ${src}, not ${mode}`)
              const text = (await line.textContent()) || ''
              if (!text.startsWith('Rates from the Profit Calculator sheet · updated 19 Dec, 17:30')) issues.push(`the line reads ${JSON.stringify(text)}`)
              const chip = /Some rates built-in/.test(text)
              if (mode === 'default' && !chip) issues.push('no warning chip when rates fell back to built-in figures')
              if (mode === 'sheet' && chip) issues.push('a warning chip on the sheet’s own rates')
              if (mode === 'sheet' && !(await page.getByText('US$1 = S$1.32').count())) issues.push('the cost is not converted at the sheet’s fx 1.32')
              await line.scrollIntoViewIfNeeded()
              const geo = await line.evaluate((el, vw) => {
                const r = el.getBoundingClientRect()
                const kids = [...el.querySelectorAll('span')].map((k) => {
                  const kr = k.getBoundingClientRect()
                  return { text: k.textContent.trim().slice(0, 40), left: kr.left, right: kr.right, spill: k.scrollWidth - k.clientWidth, clipped: getComputedStyle(k).textOverflow === 'ellipsis' }
                })
                return { left: r.left, right: r.right, vw, pageScroll: document.documentElement.scrollWidth - vw, kids }
              }, device.width)
              if (geo.left < 0 || geo.right > geo.vw + 0.5) issues.push(`the rates line runs off the screen: ${Math.round(geo.left)}..${Math.round(geo.right)} of ${geo.vw}px`)
              if (geo.pageScroll > 0) issues.push(`the page scrolls sideways by ${geo.pageScroll}px`)
              for (const k of geo.kids) {
                if (k.right > geo.vw + 0.5) issues.push(`"${k.text}" runs off the screen to ${Math.round(k.right)}px`)
                if (k.spill > 0 && !k.clipped) issues.push(`"${k.text}" spills its box by ${k.spill}px`)
              }
              if (shot) {
                await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
                await page.waitForTimeout(250)
                const file = `${RATES_SHOTS}/profit-rates-${mode}-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`
                await page.screenshot({ path: file })
                console.log(`     screenshot ${file}`)
              }
            }
          } catch (e) {
            issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
          }
          if (issues.length) {
            failures += issues.length
            console.log(`FAIL ${label}`)
            issues.forEach((i) => console.log(`       ${i}`))
          } else {
            console.log(`ok   ${label}: the rates line says where the rates came from, fits, and the tab uses them`)
          }
          await context.close()
        }
      }
    }
  }
}

/**
 * The Malaysia Profit tab, made usable (owner, 20 Dec 2026). At 320 / 393 /
 * 834 px, both looks, both themes: rates line from Settings - MY; T1 of
 * QUICK PRICE - MY on screen (CNY 120, TAP: RM124 / RM236, TAP RM161 / RM422,
 * net RM82.77, TAP net RM147.74 at RM422); a selling price typed straight over
 * the target price reads as typed (not appended); the supplier cost box is
 * wide enough to read; every control moves the result; an Adjust rates edit
 * shows the "changed from the Sheet" badge and resets; nothing scrolls
 * sideways. MY_SHOTS=<dir> saves iPhone 15 and iPad with T1 filled in, both
 * looks and themes, at deviceScaleFactor 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'my')) {
  const MY_SHOTS = process.env.MY_SHOTS || ''
  if (MY_SHOTS) fs.mkdirSync(MY_SHOTS, { recursive: true })
  const devices = [
    { name: 'iPhone SE 320', width: 320, height: 640 },
    { name: 'iPhone 15', width: 393, height: 852 },
    { name: 'iPad 834', width: 834, height: 1194 },
  ]
  // T1 was read from the sheet at CN¥580 per CBM, so the fixture pins 580; the
  // built-in default is 780 (Brien, 21 Dec 2026) and is tested in my-usable.test.ts.
  const myReply = { ...REPLIES.rates, my: { rates: { myrPerSgd: 3.19, freightCnyPerCbm: 580, target: 0.35, affTap: 0.17, size140x70_carton: 10.36 }, source: 'sheet', warnings: [] } }
  for (const look of ['classic', 'studio']) {
    for (const theme of ['light', 'dark']) {
      for (const device of devices) {
        const label = `my ${look}/${theme}/${device.name}`
        const issues = []
        const errors = []
        const shot = MY_SHOTS && device.name !== 'iPhone SE 320'
        const context = await browser.newContext({
          viewport: { width: device.width, height: device.height },
          deviceScaleFactor: shot ? 2 : 1,
          hasTouch: true,
          isMobile: device.width < 600,
          colorScheme: theme,
        })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          const body = action === 'rates' ? myReply : REPLIES[action]
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        await context.addInitScript(([tok, s, m]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', m)
          if (!sessionStorage.getItem('my-audit-seeded')) {
            sessionStorage.setItem('my-audit-seeded', '1')
            localStorage.setItem('tikshop.profit.market', 'my')
            localStorage.setItem('tikshop.profit.view', 'one')
            localStorage.removeItem('tikshop.profit.my')
            localStorage.removeItem('tikshop.profit.my.rates')
          }
        }, [session, look, theme])
        const page = await context.newPage()
        page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)))
        const input = (name) => page.locator(`input[aria-label="${name}"]`).first()
        const btn = (re) => page.locator('button').filter({ hasText: re }).first()
        const results = async () =>
          page.evaluate(() =>
            ['Selling price in ringgit', 'Net profit after Isis', 'Net profit, we sell', 'What one item costs']
              .map((n) => document.querySelector(`section[aria-label="${n}"]`)?.textContent ?? '')
              .concat([...document.querySelectorAll('section[aria-label^="If a "]')].map((s) => s.textContent))
              .join('|'),
          )
        try {
          await page.goto(`http://localhost:${PORT}/profit`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(300)
          const line = page.locator('[aria-label="Malaysia rates source"]').first()
          if (!(await line.count())) issues.push('no Malaysia rates line')
          else if ((await line.getAttribute('data-rates-source')) !== 'sheet') issues.push(`rates line source ${await line.getAttribute('data-rates-source')}, not sheet`)

          // T1.
          const cost = input('Supplier cost per item')
          await cost.fill('120')
          const cw = await cost.evaluate((el) => el.clientWidth)
          if (cw < 110) issues.push(`the supplier cost box is only ${cw}px wide`)
          await btn(/^TAP$/).click()
          const expect = [
            [/^Break-even/, 'RM124'],
            [/^35% net profit after Isis/, 'RM236'],
            [/^TAP · break-even/, 'RM161'],
            [/^TAP · 35% net profit/, 'RM422'],
          ]
          for (const [re, v] of expect) {
            const t = (await btn(re).textContent()) || ''
            if (!t.includes(v)) issues.push(`T1: ${re} reads ${JSON.stringify(t)}, not ${v}`)
          }
          const hostCard = (await page.locator('section[aria-label="Net profit after Isis"]').textContent()) || ''
          if (!hostCard.includes('RM82.77')) issues.push(`T1: host net is not RM82.77 (${hostCard.slice(0, 60)})`)
          if (shot) {
            await page.waitForTimeout(150)
            const file = `${MY_SHOTS}/my-T1-${device.name.replace(/\s+/g, '-')}-${look}-${theme}.png`
            await page.screenshot({ path: file, fullPage: true })
            console.log(`     screenshot ${file}`)
          }
          await btn(/^TAP · 35% net profit/).click()
          const affCard = (await page.locator('section[aria-label="If a TAP sells (17%)"]').textContent()) || ''
          if (!affCard.includes('RM147.74')) issues.push(`T1: TAP net at RM422 is not RM147.74 (${affCard.slice(0, 60)})`)

          // B1: a price typed over the target price.
          await btn(/^35% net profit after Isis/).click()
          const price = input('Selling price in RM')
          await price.click()
          await page.keyboard.type('199')
          const pv = await price.inputValue()
          if (pv !== '199') issues.push(`typing 199 in the price box gave ${JSON.stringify(pv)}`)
          await price.blur()

          // Every control moves the result.
          const steps = [
            ['currency USD', async () => btn(/^USD$/).click()],
            ['currency CNY', async () => btn(/^CNY$/).click()],
            ['agent fee switch', async () => btn(/sourcing agent fee/).click()],
            ['size 60×90', async () => btn(/^60×90$/).click()],
            ['size 140×70', async () => btn(/^140×70$/).click()],
            ['size Custom', async () => btn(/^Custom$/).click()],
            ['carton sides', async () => {
              await input('Carton length in cm').fill('120')
              await input('Carton width in cm').fill('80')
              await input('Carton height in cm').fill('30')
            }],
            ['packed weight', async () => input('Packed weight in kg').fill('40')],
            ['carton price', async () => input('Carton and padding per item in RM').fill('9')],
            ['affiliate Streamer', async () => btn(/^Streamer$/).click()],
            ['affiliate adjust %', async () => input('Streamer affiliate commission in percent').fill('12')],
            ['open Shipping', async () => page.locator('summary').filter({ hasText: 'Shipping' }).first().click(), true],
            ['ship to Within East', async () => btn(/^Within East$/).click()],
            ['free shipping', async () => btn(/^Buyer pays shipping/).click()],
            ['shipping RM', async () => input('Shipping fee in RM before SST').fill('30')],
            ['open fees', async () => page.locator('summary').filter({ hasText: 'Isis and TikTok fees' }).first().click(), true],
            ['Isis %', async () => input('Isis commission in percent').fill('12')],
            ['returns', async () => input('Share of orders returned at our cost in percent').fill('5')],
            ['BXP', async () => btn(/^Bonus Extra Programme/).click()],
            ['SST', async () => btn(/^Malaysian SST/).click()],
            ['Isis switch', async () => btn(/^Isis agency/).click()],
            ['open JD', async () => page.locator('summary').filter({ hasText: 'JD warehouse' }).first().click(), true],
            ['JD storage rate', async () => input('JD storage per CBM per day in RM').fill('4')],
            ['stored size', async () => {
              await input('Stored item length in cm').fill('110')
              await input('Stored item width in cm').fill('70')
            }],
            ['JD switch', async () => btn(/^JD warehouse:/).click()],
            ['open freight', async () => page.locator('summary').filter({ hasText: 'Freight and import' }).first().click(), true],
            ['freight CNY/CBM', async () => input('Sea freight in CNY per CBM').fill('900')],
            ['import tax', async () => input('Malaysian sales tax at import in percent').fill('10')],
            ['RM per S$', async () => input('Ringgit per Singapore dollar').fill('3.5')],
            ['freight RM', async () => input('Freight to Malaysia per item in RM').fill('25')],
            ['open Adjust rates', async () => page.locator('summary').filter({ hasText: 'Adjust rates' }).first().click(), true],
            ['target margin', async () => input('Target net margin % (adjust rates)').fill('30')],
            ['transaction fee', async () => input('Transaction fee % (adjust rates)').fill('5')],
            ['J&T within East', async () => input('Within East, first kg (adjust rates)').fill('20')],
          ]
          let before = await results()
          for (const [name, act, noChange] of steps) {
            const loc = await act().then(() => null, (e) => String(e).split('\n')[0].slice(0, 120))
            if (loc) { issues.push(`${name}: could not use it (${loc})`); continue }
            await page.waitForTimeout(30)
            const after = await results()
            if (!noChange && after === before) issues.push(`${name} did not change the result`)
            before = after
          }
          const badge = page.locator('[data-testid="my-edited-badge"]')
          const bt = (await badge.count()) ? (await badge.textContent()) || '' : ''
          if (!/\d+ rates? changed from the Sheet/.test(bt)) issues.push(`no "changed from the Sheet" badge after edits (${JSON.stringify(bt)})`)
          const geo = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth - window.innerWidth }))
          if (geo.scroll > 0) issues.push(`the page scrolls sideways by ${geo.scroll}px with every fold open`)
          await btn(/^Reset all to Settings - MY$/).click()
          if (await badge.count()) issues.push('Reset all left the badge on screen')
          // Overrides survive a reload (this device only).
          await input('Inbound per piece (adjust rates)').fill('2')
          await page.reload({ waitUntil: 'networkidle' })
          await page.waitForTimeout(200)
          if (!(await page.locator('[data-testid="my-edited-badge"]').count())) issues.push('an edited rate was lost on reload')
          if (errors.length) issues.push(`page errors: ${errors.slice(0, 2).join(' | ')}`)
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: T1 matches QUICK PRICE - MY, typed price reads as typed, every control moves the result, edits are badged and reset, no sideways scroll`)
        }
        await context.close()
      }
    }
  }
}

/**
 * The Profit tab's Whole list (src/profit/ProfitList.tsx): its target labels
 * follow the market's live target (Brien, 20 Dec 2026: "make the labels follow
 * the sheet"). Singapore with the sheet at 35% and at 40% / 30% under S$100,
 * and Malaysia (MY_RATES.target), on the narrowest phone and a common one,
 * both looks, both themes: no sideways scroll; every card heading, verdict tag,
 * warning and breakdown button label fits its box (not cut short, not spilling,
 * not drawn over a neighbour); and the labels read the target in force.
 * PLIST_SHOTS=<dir> saves dark screenshots at deviceScaleFactor 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'profit-list')) {
  const PLIST_SHOTS = process.env.PLIST_SHOTS || ''
  if (PLIST_SHOTS) fs.mkdirSync(PLIST_SHOTS, { recursive: true })
  const devices = [
    { name: 'iPhone SE 320', width: 320, height: 640 },
    { name: 'iPhone 15', width: 393, height: 852 },
  ]
  const lists = {
    sg: [
      ['Product name', 'Unit price (USD)', 'CBM', 'Weight kg', 'Selling price'],
      ['Lamp', '5', '0.02', '5', '19.88'],
      ['Teak sideboard with rattan doors, extra long', '60', '0.05', '9', '388'],
      ['Ramen bowl', '2', '0.005', '1', '12.88'],
    ],
    my: [
      ['Product name', 'Cost', 'Weight kg', 'Selling price'],
      ['Painting 60x60 abstract gold leaf', '100', '5', '230'],
      ['Painting small', '40', '2', '60'],
    ],
  }
  const cases = [
    { market: 'sg', mode: '35', target: 0.35, targetLow: 0.35 },
    { market: 'sg', mode: '40-30', target: 0.4, targetLow: 0.3 },
    { market: 'my', mode: '35', target: 0.35, targetLow: 0.35 },
    { market: 'my', mode: '40-30', target: 0.4, targetLow: 0.3 },
  ]
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'light']) {
      for (const device of devices) {
        for (const c of cases) {
          const label = `profit-list ${c.market}/${c.mode} ${look}/${theme}/${device.name}`
          const issues = []
          const shot = PLIST_SHOTS && theme === 'dark'
          const context = await browser.newContext({
            viewport: { width: device.width, height: device.height },
            deviceScaleFactor: shot ? 2 : 1,
            hasTouch: true,
            isMobile: true,
            colorScheme: theme,
          })
          await context.route('**script.google.com/**', (route) => {
            const action = new URL(route.request().url()).searchParams.get('action') ?? ''
            let body = REPLIES[action]
            if (action === 'rates') body = { ...REPLIES.rates, rates: { ...REPLIES.rates.rates, target: c.target, targetLow: c.targetLow } }
            route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
          })
          await context.addInitScript(([tok, s, m, market, grid]) => {
            localStorage.setItem('tikshop.session', tok)
            localStorage.setItem('tikshop.shop', 'HZ')
            localStorage.setItem('tikshop.skin', s)
            localStorage.setItem('tikshop.theme', m)
            localStorage.setItem('tikshop.profit.market', market)
            localStorage.setItem('tikshop.profit.view', 'list')
            localStorage.setItem('tikshop.profit.list', JSON.stringify({ name: 'Supplier list', grid }))
          }, [session, look, theme, c.market, lists[c.market]])
          const page = await context.newPage()
          try {
            await page.goto(`http://localhost:${PORT}/profit`, { waitUntil: 'networkidle' })
            await page.waitForTimeout(400)
            // Open every product's breakdown, so its "at" buttons are measured too.
            for (const s of await page.locator('[aria-label="Products"] details summary').all()) await s.click()
            await page.waitForTimeout(150)
            const geo = await page.evaluate((vw) => {
              const box = (el) => el.getBoundingClientRect()
              const text = (el) => (el.textContent || '').trim()
              const fit = (el) => ({ text: text(el).slice(0, 60), right: box(el).right, left: box(el).left, short: el.scrollWidth - el.clientWidth })
              const cards = [...document.querySelectorAll('[aria-label="Products"] > section')].map((sec) => {
                const heads = [...sec.querySelectorAll(':scope > .grid > div')].map((d) => d.querySelector('span'))
                const tag = sec.querySelector(':scope > div > span.rounded-full')
                const title = sec.querySelector(':scope > div p')
                const flags = [...sec.querySelectorAll('ul > li')]
                const at = [...sec.querySelectorAll('[aria-label="Breakdown at"] button span:first-child')]
                const overlaps = []
                const hb = heads.map(box)
                for (let i = 0; i < hb.length; i++)
                  for (let j = i + 1; j < hb.length; j++)
                    if (hb[i].right > hb[j].left + 0.5 && hb[j].right > hb[i].left + 0.5 && hb[i].bottom > hb[j].top + 0.5 && hb[j].bottom > hb[i].top + 0.5) overlaps.push(`${text(heads[i])} / ${text(heads[j])}`)
                if (tag && title) {
                  const a = box(tag), b = box(title)
                  if (a.left < b.right - 0.5 && a.top < b.bottom && b.top < a.bottom) overlaps.push(`tag ${text(tag)} / title`)
                }
                return { name: sec.getAttribute('aria-label'), heads: heads.map(fit), tag: tag ? fit(tag) : null, flags: flags.map(fit), at: at.map(fit), overlaps }
              })
              const summary = document.querySelector('section[aria-label="List summary"] p.text-sm')
              return { vw, pageScroll: document.documentElement.scrollWidth - vw, cards, summary: summary ? { ...fit(summary), full: text(summary) } : null, all: document.body.innerText }
            }, device.width)
            if (geo.pageScroll > 0) issues.push(`the page scrolls sideways by ${geo.pageScroll}px`)
            if (geo.cards.length !== lists[c.market].length - 1) issues.push(`${geo.cards.length} product cards, not ${lists[c.market].length - 1}`)
            for (const card of geo.cards) {
              for (const k of [...card.heads, card.tag, ...card.flags, ...card.at].filter(Boolean)) {
                if (k.short > 0) issues.push(`${card.name}: "${k.text}" is cut short or spills by ${k.short}px`)
                if (k.right > geo.vw + 0.5 || k.left < -0.5) issues.push(`${card.name}: "${k.text}" runs off the screen (${Math.round(k.left)}..${Math.round(k.right)} of ${geo.vw}px)`)
              }
              card.overlaps.forEach((o) => issues.push(`${card.name}: ${o} drawn over each other`))
              if (!card.tag) issues.push(`${card.name}: no verdict tag`)
            }
            if (!geo.summary) issues.push('no summary line')
            else if (geo.summary.right > geo.vw + 0.5) issues.push(`the summary runs off the screen to ${Math.round(geo.summary.right)}px`)
            // The labels read the target in force.
            const heads = geo.cards.map((x) => x.heads.map((h) => h.text).join(','))
            const tags = geo.cards.map((x) => x.tag?.text)
            const split = c.market === 'sg' && c.mode === '40-30'
            const want = c.market === 'my'
              ? { heads: ['Break-even,35% net profit', 'Break-even,35% net profit'], summary: 'make 35% or more', tags: /^(35%\+|Under 35%|Loss)$/ }
              : split
                ? { heads: ['Host even,Host 30%,Aff. even,Aff. 30%', 'Host even,Host 40%,Aff. even,Aff. 40%', 'Host even,Host 30%,Aff. even,Aff. 30%'], summary: 'make their target (40%, 30% under S$100)', tags: null }
                : { heads: Array(3).fill('Host even,Host 35%,Aff. even,Aff. 35%'), summary: 'make 35% or more', tags: /^(35%\+|Under 35%|Loss)$/ }
            if (JSON.stringify(heads) !== JSON.stringify(want.heads)) issues.push(`the card headings read ${JSON.stringify(heads)}`)
            if (!geo.summary?.full.includes(want.summary)) issues.push(`the summary reads ${JSON.stringify(geo.summary?.full)}`)
            if (want.tags && !tags.every((t) => want.tags.test(t || ''))) issues.push(`the verdict tags read ${JSON.stringify(tags)}`)
            if (split) {
              if (!/^(30%\+|Under 30%|Loss)$/.test(tags[0] || '') || !/^(40%\+|Under 40%|Loss)$/.test(tags[1] || '')) issues.push(`the verdict tags read ${JSON.stringify(tags)}, not each price's own band`)
              if (/35%/.test(geo.all)) issues.push('a label still reads 35% with the sheet at 40% / 30%')
            }
            if (shot) {
              const file = `${PLIST_SHOTS}/profit-list-${c.market}-${c.mode}-${look}-${device.name.replace(/\s+/g, '-')}.png`
              await page.locator('section[aria-label="List summary"]').scrollIntoViewIfNeeded()
              await page.screenshot({ path: file, fullPage: true })
              console.log(`     screenshot ${file}`)
            }
          } catch (e) {
            issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
          }
          if (issues.length) {
            failures += issues.length
            console.log(`FAIL ${label}`)
            issues.forEach((i) => console.log(`       ${i}`))
          } else {
            console.log(`ok   ${label}: no sideways scroll, every heading, tag, warning and breakdown label fits, and they read the target in force`)
          }
          await context.close()
        }
      }
    }
  }
}

/**
 * "We moved" (src/lib/moved.ts, Brien 19 Dec): the old address's banner on a
 * bridge build. The audit build has no VITE_MOVED_TO, so it stands in with
 * localStorage `tikshop.audit.movedTo` (honoured only by the audit build).
 * With two unsent drafts and one that needs a person: the banner is on top,
 * says it is sending 3 drafts and that 1 needs fixing here first, the page
 * stays (no redirect), the header sits under the banner rather than behind
 * it, "Open new address" is at least 44px tall and warns instead of leaving,
 * and nothing scrolls sideways. Then, the queue emptied, the page moves itself
 * to the same screen on the new address. Both looks, both themes, 320 / 393 /
 * 834. MOVED_SHOTS=<dir> saves iPhone 15 and iPad Pro 11 at scale 2.
 */
if (!ROTATION_ONLY && (!ONLY || ONLY === 'moved')) {
  const MOVED_SHOTS = process.env.MOVED_SHOTS || ''
  if (MOVED_SHOTS) fs.mkdirSync(MOVED_SHOTS, { recursive: true })
  const NEW = 'https://moved.audit.invalid'
  const devices = [
    { name: 'iPhone SE 320', width: 320, height: 640 },
    { name: 'iPhone 15', width: 393, height: 852 },
    { name: 'iPad Pro 11', width: 834, height: 1194 },
  ]
  const seed = (rows) =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open('tikshop')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const t = db.transaction('drafts', 'readwrite')
        const store = t.objectStore('drafts')
        if (rows === null) store.clear()
        else for (const r of rows) store.put(r)
        t.oncomplete = () => resolve(true)
        t.onerror = () => reject(t.error)
      }
    })
  const base = { stream_id: 's-moved', listing_id: '1734903629786286062', continues_from: null, shop_id: 'HZ', title: 'HOUZE x Table Matters - I12 Clearance Sale', price: '18.90', error: null, settled: false }
  const later = Date.now() + 3600_000
  const rows = [
    { ...base, draft_id: 'mv1', identifier: 'M1', variant_name: 'M1 Moved bowl', created_at: '2026-12-19T03:00:00.000Z', status: 'queued', attempts: 0, retryAfter: later },
    { ...base, draft_id: 'mv2', identifier: 'M2', variant_name: 'M2 Moved plate', created_at: '2026-12-19T03:01:00.000Z', status: 'queued', attempts: 0, retryAfter: later },
    { ...base, draft_id: 'mv3', identifier: 'M3', variant_name: 'M3 Moved cup', created_at: '2026-12-19T03:02:00.000Z', status: 'failed', attempts: 5, retryAfter: later, error: 'audit: needs a person' },
  ]
  for (const look of ['classic', 'studio']) {
    for (const theme of ['dark', 'light']) {
      for (const device of devices) {
        const label = `moved ${look}/${theme}/${device.name}`
        const issues = []
        const shot = MOVED_SHOTS && device.name !== 'iPhone SE 320' && ((look === 'classic' && theme === 'dark') || (look === 'studio' && theme === 'light'))
        const context = await browser.newContext({
          viewport: { width: device.width, height: device.height },
          deviceScaleFactor: shot ? 2 : 1,
          hasTouch: true,
          isMobile: true,
          colorScheme: theme,
        })
        await context.route('**script.google.com/**', (route) => {
          const action = new URL(route.request().url()).searchParams.get('action') ?? ''
          const body = REPLIES[action]
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body === undefined ? { _status: 400, error: 'audit: no mock' } : body) })
        })
        const arrived = []
        await context.route(`${NEW}/**`, (route) => {
          arrived.push(route.request().url())
          route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>new address</title><p>new address</p>' })
        })
        await context.addInitScript(([tok, s, mode]) => {
          localStorage.setItem('tikshop.session', tok)
          localStorage.setItem('tikshop.shop', 'HZ')
          localStorage.setItem('tikshop.liveListing.HZ', '1734903629786286062')
          localStorage.setItem('tikshop.skin', s)
          localStorage.setItem('tikshop.theme', mode)
        }, [session, look, theme])
        const page = await context.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(String(e).split('\n')[0]))
        try {
          // Unmoved first, so the app creates its database; then the drafts and the move.
          await page.goto(`http://localhost:${PORT}/live-listing`, { waitUntil: 'networkidle' })
          if (await page.locator('[data-testid="moved-banner"]').count()) issues.push('a banner with no move set')
          await page.evaluate(seed, rows)
          await page.evaluate((to) => localStorage.setItem('tikshop.audit.movedTo', to), NEW)
          await page.reload({ waitUntil: 'networkidle' })
          await page.waitForTimeout(500)
          if (!page.url().startsWith(`http://localhost:${PORT}/`)) issues.push(`left with drafts unsent, for ${page.url()}`)
          const banner = page.locator('[data-testid="moved-banner"]')
          if (!(await banner.count())) {
            issues.push('no moved banner with 3 drafts unsent')
          } else {
            const text = (await banner.innerText()).replace(/\s+/g, ' ')
            if (!text.includes('Livestream Buddy has moved to moved.audit.invalid.')) issues.push(`banner says "${text.slice(0, 80)}"`)
            if (!text.includes('Sending 3 drafts from this phone first, then moving you.')) issues.push(`banner does not count 3 drafts: "${text}"`)
            if (!text.includes('1 needs fixing here first')) issues.push(`banner does not say 1 needs fixing: "${text}"`)
            const geo = await page.evaluate((vw) => {
              const b = document.querySelector('[data-testid="moved-banner"]').getBoundingClientRect()
              const h = document.querySelector('header')?.getBoundingClientRect()
              const link = [...document.querySelectorAll('[data-testid="moved-banner"] a')].map((a) => a.getBoundingClientRect())[0]
              return { b: { top: b.top, bottom: b.bottom, left: b.left, right: b.right }, h: h ? { top: h.top } : null, link: link ? { h: link.height, w: link.width } : null, scroll: document.documentElement.scrollWidth - vw }
            }, device.width)
            if (geo.b.top > 1) issues.push(`banner starts ${Math.round(geo.b.top)}px down, not at the top`)
            if (geo.b.left < 0 || geo.b.right > device.width + 0.5) issues.push(`banner runs off the screen: ${geo.b.left}..${geo.b.right}`)
            if (!geo.h) issues.push('no header under the banner')
            else if (geo.h.top < geo.b.bottom - 1) issues.push(`header at ${geo.h.top}px is behind the banner (ends ${geo.b.bottom}px)`)
            if (!geo.link) issues.push('no "Open new address" link')
            else if (geo.link.h < 44) issues.push(`"Open new address" is ${Math.round(geo.link.h)}px tall, under 44px`)
            if (geo.scroll > 0) issues.push(`the page scrolls sideways by ${geo.scroll}px`)
            // Scrolled, the banner and header both stay on screen.
            await page.mouse.wheel(0, 600)
            await page.waitForTimeout(200)
            const after = await page.evaluate(() => {
              const b = document.querySelector('[data-testid="moved-banner"]').getBoundingClientRect()
              const h = document.querySelector('header')?.getBoundingClientRect()
              return { bt: b.top, bb: b.bottom, ht: h?.top ?? -1 }
            })
            if (after.bt < -1) issues.push(`scrolled, the banner went off the top (${after.bt}px)`)
            if (after.ht < after.bb - 1) issues.push(`scrolled, the header (${after.ht}px) slid behind the banner (${after.bb}px)`)
            await page.mouse.wheel(0, -600)
            await page.waitForTimeout(150)
            if (shot) {
              const file = `${MOVED_SHOTS}/moved-banner-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`
              await page.screenshot({ path: file })
              console.log(`     screenshot ${file}`)
            }
            await page.getByRole('link', { name: 'Open new address' }).click()
            await page.waitForTimeout(200)
            if (!(await page.getByText('3 drafts on this phone have not been sent.').count())) issues.push('"Open new address" with drafts unsent did not warn')
            if (arrived.length) issues.push('"Open new address" left without warning')
            if (shot) {
              const file = `${MOVED_SHOTS}/moved-warning-${look}-${theme}-${device.name.replace(/\s+/g, '-')}.png`
              await page.screenshot({ path: file })
              console.log(`     screenshot ${file}`)
            }
            await page.getByRole('button', { name: 'Stay and send first' }).click()
            // Sent: the queue empties, and the page moves itself.
            await page.evaluate(seed, null)
            await page.waitForURL(`${NEW}/**`, { timeout: 6000 }).catch(() => {})
            if (!arrived.some((u) => u === `${NEW}/live-listing`)) issues.push(`queue emptied, but went to ${JSON.stringify(arrived)} not ${NEW}/live-listing`)
          }
          if (errors.length) issues.push(`page errors: ${errors.slice(0, 2).join(' | ')}`)
        } catch (e) {
          issues.push(`could not run: ${String(e).split('\n')[0].slice(0, 160)}`)
        }
        if (issues.length) {
          failures += issues.length
          console.log(`FAIL ${label}`)
          issues.forEach((i) => console.log(`       ${i}`))
        } else {
          console.log(`ok   ${label}: banner on top, 3 sending, 1 to fix, header under it, no sideways scroll, warns before leaving, moves once the queue is empty`)
        }
        await context.close()
      }
    }
  }
}


await browser.close()
await camBrowser?.close()
server.close()

console.log(`\n${checked} control renders inspected, ${clicked} clicked, ${seenControls.size} distinct controls`)
console.log(
  failures === 0
    ? 'No dead links, unnamed or undersized controls, no overlap or spilled text, nothing hidden behind a bottom bar, nothing broke on click, and no layout stays wide or tall after turning an iPad (Chromium relays out at scale 1, so this guards layout only; Safari keeping its zoom across a turn is not reproduced here).'
    : `${failures} problems`,
)
process.exit(failures === 0 ? 0 : 1)
