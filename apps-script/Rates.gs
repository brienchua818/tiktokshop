/**
 * The profit rates, read from the master sheet.
 *
 * Owner decision, 19 Dec 2026: the "India Livestream Profit Calculator" Google
 * Sheet (short link sheldonprofitcalculator.netlify.app) is the MASTER for
 * every rate. Its Settings tab (locked to the owner) holds them; the Profit
 * tab of this app and the public Profit Slider both read them from here, so a
 * rate changed in Settings changes all three.
 *
 * Rules, each one because a rate is money:
 *  - Rows are found BY LABEL, never by position: a row inserted above
 *    (as the CNY row was, 9 Dec) must not shift every rate down by one. A
 *    label that equals the row's text wins; otherwise the row must START with
 *    it and be the only one that does, so "Affiliate commission" can never
 *    pick "Affiliate commission - Streamer" because of where the rows sit.
 *  - The raw number is read, not the displayed one: 7.085% shows as 7.09%.
 *  - Every value is checked against a sane range. One that is missing or out
 *    of range keeps its last value read from the sheet, for at most 6 h after
 *    that read (CacheService), else the code default below (today's
 *    constants), and says so in `warnings`. Only values read from the sheet
 *    are ever kept as "last good": a default is never passed off as one.
 *  - The answer is cached 10 minutes, so the sheet is opened at most six
 *    times an hour however many phones and slider pages ask.
 *  - A value that differs from the last one read from the sheet is one Log
 *    row ("rates: fx 1.3 -> 1.32"). With no earlier read in the cache (it was
 *    evicted), nothing is logged: a code default is not "the last value".
 *
 * No Script Property: the sheet id is not a secret (the backend runs as the
 * owner, who can read it; nobody else can), and the cache is CacheService.
 * The rates are not sensitive either, which is why `rates` is answered without
 * sign-in (Api.gs). The sheet id and supplier costs never leave this file.
 */

var RATES_SHEET_ID = '1W_fmOlUbtJUUyHFzDkV1J4u63skjrqJfpUYY9yFxqso';
var RATES_TAB = 'Settings';
/** The merged answer, ten minutes. */
var RATES_CACHE_KEY = 'rates:v2:merged';
var RATES_CACHE_TTL_S = 600;
/**
 * The last value of each rate read from the sheet that passed its check, as
 * {key: {v, t}} with t the time of that read (ms). Each is held over for at
 * most RATES_GOOD_TTL_S after its own read, however often the entry is
 * rewritten; CacheService's six hours is also its maximum.
 */
var RATES_GOOD_KEY = 'rates:v2:good';
var RATES_GOOD_TTL_S = 21600;
/** The warnings last logged, so the same problem is one Log row, not one per ten minutes. */
var RATES_WARNED_KEY = 'rates:v1:warned';

/**
 * Today's constants, as src/profit/calc.ts has them. The answer when the sheet
 * cannot be read and nothing good is cached.
 */
var RATES_DEFAULTS = {
  fx: 1.3,
  cnyPerSgd: 5.15,
  agent: 0.05,
  freightPerCbm: 4000 / 68,
  commission: 0.07085,
  liveXtra: 0.0327,
  transaction: 0.0327,
  cashback: 0.0545,
  cashbackCap: 30,
  affiliate: 0.17,
  affStreamer: 0.15,
  affTap: 0.17,
  affTsp: 0.2,
  gst: 0.09,
  target: 0.35,
  targetLow: 0.35,
  bulkySmallBelow: 0.4,
  bulkyMediumBelow: 0.8,
  bulkySmall: 30,
  bulkyMedium: 60,
  bulkyLarge: 90,
  jnt1: 2.03,
  jnt5: 2.87,
  jnt10: 3.38,
  jnt20: 5.42,
  jntHeavy: 10
};

/**
 * Which Settings row is which rate: its label in column A (case and spacing
 * ignored; see ratesFindRow_ for how it matches), and the range a sane value
 * lies in. `exact` rows must equal the label, never merely start with it.
 */
var RATES_SPEC = [
  { key: 'fx', label: 'USD to SGD rate', min: 0.5, max: 3 },
  { key: 'cnyPerSgd', label: 'CNY per SGD', min: 2, max: 10 },
  { key: 'agent', label: 'Agent fee on cost price', min: 0, max: 0.6 },
  { key: 'freightPerCbm', label: 'Sea freight per CBM', min: 0, max: 500 },
  { key: 'commission', label: 'TikTok platform commission', min: 0, max: 0.6 },
  { key: 'liveXtra', label: 'LIVE Xtra package', min: 0, max: 0.6 },
  { key: 'transaction', label: 'Transaction fee', min: 0, max: 0.6 },
  { key: 'cashback', label: 'BXP Coins Cashback fee', min: 0, max: 0.6 },
  { key: 'cashbackCap', label: 'BXP Coins Cashback cap', min: 0, max: 200 },
  { key: 'affiliate', label: 'Affiliate commission', exact: true, min: 0, max: 0.6 },
  // Brien, 19 Dec 2026: three affiliate types, each ONE % of the sale (not stacked on `affiliate`).
  { key: 'affStreamer', label: 'Affiliate commission - Streamer', exact: true, min: 0, max: 0.6 },
  { key: 'affTap', label: 'Affiliate commission - TAP', exact: true, min: 0, max: 0.6 },
  { key: 'affTsp', label: 'Affiliate commission - TSP', exact: true, min: 0, max: 0.6 },
  { key: 'gst', label: 'Output GST on sale', min: 0, max: 0.6 },
  { key: 'target', label: 'Minimum net margin, price S$100 and up', min: 0.05, max: 0.8 },
  { key: 'targetLow', label: 'Minimum net margin, price under S$100', min: 0.05, max: 0.8 },
  { key: 'bulkySmallBelow', label: 'Bulky furniture: small if CBM below', min: 0.01, max: 5 },
  { key: 'bulkyMediumBelow', label: 'Bulky furniture: medium if CBM below', min: 0.01, max: 5 },
  { key: 'bulkySmall', label: 'Bulky delivery - small', min: 0, max: 500 },
  { key: 'bulkyMedium', label: 'Bulky delivery - medium', min: 0, max: 500 },
  { key: 'bulkyLarge', label: 'Bulky delivery - large', min: 0, max: 500 },
  { key: 'jnt1', label: 'J&T: up to 1.00 kg', min: 0, max: 100 },
  { key: 'jnt5', label: 'J&T: up to 5.00 kg', min: 0, max: 100 },
  { key: 'jnt10', label: 'J&T: up to 10.00 kg', min: 0, max: 100 },
  { key: 'jnt20', label: 'J&T: up to 20.00 kg', min: 0, max: 100 },
  { key: 'jntHeavy', label: 'J&T: up to 30.00 kg', min: 0, max: 200 }
];


/**
 * MALAYSIA. Owner decision, 20 Dec 2026: the same sheet's "Settings - MY" tab
 * is the master for every Malaysia rate (Sinaran Kayangan, TikTok Shop MY).
 * Same rules as above: by exact label in column A, raw values, range checks,
 * last good value for at most six hours, else these defaults (today's
 * src/profit/calc-my.ts constants). Served as `my` beside `rates`, so the
 * Singapore answer (and the public Profit Slider, which reads `rates`) is
 * unchanged.
 */
var RATES_MY_TAB = 'Settings - MY';
var RATES_MY_GOOD_KEY = 'rates:v1:my:good';
var RATES_MY_WARNED_KEY = 'rates:v1:my:warned';

/** The six painting sizes, fixed here so a typo on the sheet cannot add or remove one. "×" is U+00D7, as on the sheet. */
var RATES_MY_SIZES = [
  { name: '60\u00d760', id: '60x60', carton: 4.84, box: [62.5, 62.5, 6], stock: [61, 61, 4] },
  { name: '60\u00d790', id: '60x90', carton: 6.12, box: [92.5, 62.5, 6], stock: [91, 61, 4] },
  { name: '80\u00d7120', id: '80x120', carton: 10.14, box: [122.5, 82.5, 6], stock: [121, 81, 4] },
  { name: '100\u00d7100', id: '100x100', carton: 11.21, box: [102.5, 102.5, 6], stock: [101, 101, 4] },
  { name: '160\u00d760', id: '160x60', carton: 10.36, box: [162.5, 62.5, 6], stock: [161, 61, 4] },
  { name: '140\u00d770', id: '140x70', carton: 10.36, box: [162.5, 62.5, 6], stock: [141, 71, 4] }
];

var RATES_MY_SPEC = [
  { key: 'myrPerSgd', label: 'MYR per SGD (RM for S$1)', min: 1, max: 6, d: 3.21 },
  { key: 'commissionNonBxp', label: 'TikTok MY commission, Home Decor, non-BXP', min: 0, max: 0.4, d: 0.1404 },
  { key: 'commissionBxp', label: 'TikTok MY commission, Home Decor, BXP', min: 0, max: 0.4, d: 0.1134 },
  { key: 'bxp', label: 'TikTok MY BXP fee', min: 0, max: 0.2, d: 0.0486 },
  { key: 'transaction', label: 'TikTok MY transaction fee', min: 0, max: 0.2, d: 0.0378 },
  { key: 'platformFee', label: 'TikTok MY platform support fee per order (RM)', min: 0, max: 10, d: 0.54 },
  { key: 'feeSst', label: 'SST included in TikTok MY fees', min: 0, max: 0.2, d: 0.08 },
  { key: 'shippingSst', label: 'Shipping SST on the actual shipping fee', min: 0, max: 0.2, d: 0.06 },
  { key: 'agency', label: 'Isis agency commission (MY)', min: 0, max: 0.5, d: 0.1 },
  { key: 'affiliate', label: 'Affiliate commission (MY)', min: 0, max: 0.6, d: 0.17 },
  { key: 'affStreamer', label: 'Affiliate commission - Streamer', min: 0, max: 0.6, d: 0.15 },
  { key: 'affTap', label: 'Affiliate commission - TAP', min: 0, max: 0.6, d: 0.17 },
  { key: 'affTsp', label: 'Affiliate commission - TSP', min: 0, max: 0.6, d: 0.2 },
  { key: 'target', label: 'Target net margin (MY)', min: 0.05, max: 0.8, d: 0.35 },
  { key: 'agent', label: 'Sourcing agent fee (MY, when switched on)', min: 0, max: 0.3, d: 0.05 },
  { key: 'freightCnyPerCbm', label: 'Sea freight China to Malaysia (CNY per CBM)', min: 0, max: 5000, d: 780 },
  { key: 'importTaxRef', label: 'Malaysian sales tax at import, wall art (reference)', min: 0, max: 0.5, d: 0.1 },
  { key: 'importDutyRef', label: 'Import duty without Form E, prints and frames (reference)', min: 0, max: 0.5, d: 0.2 },
  { key: 'returnsDefault', label: 'Default returns we pay for', min: 0, max: 0.5, d: 0 },
  { key: 'volumetricDivisor', label: 'Volumetric divisor (L x W x H / this)', min: 1000, max: 10000, d: 5000 },
  { key: 'minKg', label: 'Chargeable weight minimum (kg)', min: 0, max: 5, d: 1 },
  { key: 'bulkyKg', label: 'Standard parcel limit (kg)', min: 1, max: 100, d: 15 },
  { key: 'maxSideCm', label: 'Max side (cm)', min: 50, max: 400, d: 150 },
  { key: 'maxSumCm', label: 'Max L + W + H (cm)', min: 100, max: 600, d: 300 },
  { key: 'jntWest3', label: 'J&T MY Peninsular: up to 3 kg', min: 0, max: 100, d: 10 },
  { key: 'jntWest4', label: 'J&T MY Peninsular: 4 kg', min: 0, max: 100, d: 11.66 },
  { key: 'jntWestPerKg', label: 'J&T MY Peninsular: each kg above 4 kg', min: 0, max: 20, d: 1.06 },
  { key: 'jntWestEast1', label: 'J&T MY to Sabah / Sarawak: first 1 kg', min: 0, max: 100, d: 15.9 },
  { key: 'jntEast1', label: 'J&T MY within East Malaysia: first 1 kg', min: 0, max: 100, d: 16.96 },
  { key: 'jntEastPerHalfKg', label: 'J&T MY East Malaysia: each 0.5 kg above 1 kg', min: 0, max: 50, d: 6.36 },
  { key: 'jdInbound', label: 'JD inbound inspect and putaway per piece', min: 0, max: 20, d: 0.54 },
  { key: 'jdOutbound', label: 'JD outbound pick and pack per piece', min: 0, max: 20, d: 0.97 },
  { key: 'jdPackaging', label: 'JD packaging per piece', min: 0, max: 20, d: 0.85 },
  { key: 'jdStoragePerCbmDay', label: 'JD storage per CBM per day', min: 0, max: 20, d: 1.2 },
  { key: 'jdDays', label: 'JD storage days per piece', min: 0, max: 365, d: 30 },
  { key: 'jdPeak', label: 'JD peak season surcharge (share of storage)', min: 0, max: 1, d: 0.1 },
  { key: 'jdReturnInspect', label: 'JD return inspect and putaway per returned piece', min: 0, max: 20, d: 2 },
  { key: 'jdSst', label: 'JD SST on every charge', min: 0, max: 0.2, d: 0.06 }
];
RATES_MY_SIZES.forEach(function (s) {
  var pre = 'Painting ' + s.name + ': ';
  RATES_MY_SPEC.push({ key: 'size' + s.id + '_carton', label: pre + 'carton + padding (RM)', min: 0, max: 100, d: s.carton });
  ['L', 'W', 'H'].forEach(function (side, i) {
    RATES_MY_SPEC.push({ key: 'size' + s.id + '_box' + side, label: pre + 'carton ' + side + ' (cm)', min: 1, max: 300, d: s.box[i] });
  });
  ['L', 'W', 'H'].forEach(function (side, i) {
    RATES_MY_SPEC.push({ key: 'size' + s.id + '_stock' + side, label: pre + 'stock ' + side + ' (cm)', min: 1, max: 300, d: s.stock[i] });
  });
});
// Every Malaysia row must equal its label: "Affiliate commission (MY)" must never pick a Streamer/TAP/TSP row.
RATES_MY_SPEC.forEach(function (s) { s.exact = true; });
var RATES_MY_DEFAULTS = {};
RATES_MY_SPEC.forEach(function (s) { RATES_MY_DEFAULTS[s.key] = s.d; });

function ratesLabel_(text) {
  return String(text == null ? '' : text).toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The row for `spec`, or {problem}. A row whose label equals the spec's wins
 * wherever it sits. Otherwise (not for `exact` specs) the one row whose label
 * starts with it, e.g. "TikTok platform commission (Furniture, BXP)"; two or
 * more such rows is a problem, never a guess by row order.
 */
function ratesFindRow_(rows, spec) {
  var want = ratesLabel_(spec.label);
  var starts = [];
  for (var i = 0; i < (rows || []).length; i++) {
    if (!rows[i]) continue;
    var have = ratesLabel_(rows[i][0]);
    if (have === want) return { row: rows[i] };
    if (have.indexOf(want) === 0) starts.push(rows[i]);
  }
  if (!spec.exact && starts.length === 1) return { row: starts[0] };
  if (starts.length > 1 && !spec.exact) return { problem: spec.key + ': ' + starts.length + ' rows start with "' + spec.label + '", none is exactly it' };
  return { problem: spec.key + ': no row labelled "' + spec.label + '"' };
}

/**
 * Settings rows ([label, value, ...]) to {values, problems}. `values` holds
 * each rate that was found and in range; `problems` names each that was not.
 * Pure, so the rules are tested without a sheet.
 */
function parseRatesRows_(rows, specs) {
  var values = {};
  var problems = [];
  (specs || RATES_SPEC).forEach(function (spec) {
    var found = ratesFindRow_(rows, spec);
    if (!found.row) { problems.push(found.problem); return; }
    var raw = found.row[1];
    var v = typeof raw === 'number' ? raw : (raw === '' || raw == null ? NaN : Number(raw));
    if (!isFinite(v)) { problems.push(spec.key + ': not a number (' + String(raw).slice(0, 40) + ')'); return; }
    if (v < spec.min || v > spec.max) {
      problems.push(spec.key + ': ' + v + ' is outside ' + spec.min + ' to ' + spec.max);
      return;
    }
    values[spec.key] = v;
  });
  return { values: values, problems: problems };
}

/**
 * The rates to serve: each from the sheet when it passed, else its last good
 * value (`good` is {key: number}, only values once read from the sheet), else
 * the default. `source` is the weakest of the three that was used,
 * so 'sheet' means every rate came from the sheet just now.
 */
function mergeRates_(parsed, good, specs, defaults) {
  var rates = {};
  var source = 'sheet';
  var rank = { sheet: 0, cache: 1, 'default': 2 };
  var dflt = defaults || RATES_DEFAULTS;
  (specs || RATES_SPEC).forEach(function (spec) {
    var k = spec.key;
    var from;
    if (parsed && Object.prototype.hasOwnProperty.call(parsed.values, k)) { rates[k] = parsed.values[k]; from = 'sheet'; }
    else if (good && typeof good[k] === 'number') { rates[k] = good[k]; from = 'cache'; }
    else { rates[k] = dflt[k]; from = 'default'; }
    if (rank[from] > rank[source]) source = from;
  });
  return { rates: rates, source: source };
}

/** "fx 1.3 -> 1.32, gst 0.09 -> 0.1", or '' when nothing changed. Only keys present in both count. */
function ratesChanges_(before, after, specs) {
  var out = [];
  (specs || RATES_SPEC).forEach(function (spec) {
    var a = before[spec.key], b = after[spec.key];
    if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) > 1e-12) {
      out.push(spec.key + ' ' + (Math.round(a * 1e6) / 1e6) + ' -> ' + (Math.round(b * 1e6) / 1e6));
    }
  });
  return out.join(', ');
}

/**
 * The stored last-good entry ({key: {v, t}}) as {key: number}, leaving out any
 * read more than RATES_GOOD_TTL_S before `now`.
 */
function ratesGoodValues_(stored, now, specs) {
  var out = {};
  if (!stored || typeof stored !== 'object') return out;
  (specs || RATES_SPEC).forEach(function (spec) {
    var e = stored[spec.key];
    if (e && typeof e.v === 'number' && typeof e.t === 'number' && now - e.t <= RATES_GOOD_TTL_S * 1000) out[spec.key] = e.v;
  });
  return out;
}

/**
 * The next last-good entry: each rate the sheet gave just now, stamped `now`;
 * each other rate keeps its earlier entry (and its earlier time) while that is
 * under six hours old. Defaults are never written.
 */
function ratesNextGood_(stored, parsed, now, specs) {
  var out = {};
  var kept = ratesGoodValues_(stored, now, specs);
  (specs || RATES_SPEC).forEach(function (spec) {
    var k = spec.key;
    if (parsed && Object.prototype.hasOwnProperty.call(parsed.values, k)) out[k] = { v: parsed.values[k], t: now };
    else if (Object.prototype.hasOwnProperty.call(kept, k)) out[k] = { v: stored[k].v, t: stored[k].t };
  });
  return out;
}

/** Settings!A:B, read raw. Its own function so a test can stand in for the sheet. */
function readRatesSheetRows_() {
  return readRatesTabRows_(RATES_TAB);
}

/** 'Settings - MY'!A:B, read raw. */
function readMyRatesSheetRows_() {
  return readRatesTabRows_(RATES_MY_TAB);
}

function readRatesTabRows_(tab) {
  var sh = SpreadsheetApp.openById(RATES_SHEET_ID).getSheetByName(tab);
  if (!sh) throw new Error('no tab named ' + tab);
  var last = sh.getLastRow();
  if (last < 1) return [];
  return sh.getRange(1, 1, last, 2).getValues();
}

function ratesCacheGet_(cache, key) {
  try {
    var text = cache ? cache.get(key) : null;
    return text ? JSON.parse(text) : null;
  } catch (e) { return null; }
}

function ratesCachePut_(cache, key, value, ttl) {
  try { if (cache) cache.put(key, JSON.stringify(value), ttl); } catch (e) { /* a cache is an optimisation */ }
}

/**
 * {rates, asOf, source: 'sheet'|'cache'|'default', warnings, my}. Never throws:
 * a rate that cannot be read is served from the last good value or the code
 * default, and the reply says which.
 */
function readRates_() {
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  var hit = ratesCacheGet_(cache, RATES_CACHE_KEY);
  if (hit && hit.rates) return hit;

  var now = Date.now();
  var stored = ratesCacheGet_(cache, RATES_GOOD_KEY);
  var good = ratesGoodValues_(stored, now);
  var parsed = null;
  var warnings = [];
  try {
    parsed = parseRatesRows_(readRatesSheetRows_());
    warnings = parsed.problems.slice();
  } catch (err) {
    warnings = ['the Profit Calculator sheet could not be read: ' + String(err && err.message ? err.message : err).slice(0, 160)];
  }
  var merged = mergeRates_(parsed, good);

  // One Log row per new set of problems, not one per ten-minute refresh.
  var signature = warnings.join(' | ');
  var lastWarned = ratesCacheGet_(cache, RATES_WARNED_KEY);
  if (signature && (!lastWarned || lastWarned.s !== signature)) {
    if (parsed) warn_('TS-RAT-01', 'Rates: ' + signature + '. Kept the last good value or the built-in default for each.');
    else warn_('TS-RAT-02', 'Rates: ' + signature + '. Serving the last good rates or the built-in defaults.');
  }
  ratesCachePut_(cache, RATES_WARNED_KEY, { s: signature }, RATES_GOOD_TTL_S);

  // Against the last values read from the sheet only: after an eviction there
  // is nothing to compare with, and the code defaults are not "before".
  var changes = parsed ? ratesChanges_(good, parsed.values) : '';
  if (changes) logEvent_('system', 'rates', '', 'rates: ' + changes, 'ok');

  var answer = { rates: merged.rates, asOf: new Date(now).toISOString(), source: merged.source, warnings: warnings, my: readMyRatesPart_(cache, now) };
  var nextGood = ratesNextGood_(stored, parsed, now);
  if (Object.keys(nextGood).length) ratesCachePut_(cache, RATES_GOOD_KEY, nextGood, RATES_GOOD_TTL_S);
  ratesCachePut_(cache, RATES_CACHE_KEY, answer, RATES_CACHE_TTL_S);
  return answer;
}

/**
 * The Malaysia part of the answer: {rates, source, warnings}, by the same
 * rules as Singapore, with its own last-good entry and its own warned
 * signature. Never throws. MY problems carry their own codes (TS-RAT-03 some
 * rows bad, TS-RAT-04 tab unreadable), prefixed "Rates MY:".
 */
function readMyRatesPart_(cache, now) {
  var stored = ratesCacheGet_(cache, RATES_MY_GOOD_KEY);
  var good = ratesGoodValues_(stored, now, RATES_MY_SPEC);
  var parsed = null;
  var warnings = [];
  try {
    parsed = parseRatesRows_(readMyRatesSheetRows_(), RATES_MY_SPEC);
    warnings = parsed.problems.slice();
  } catch (err) {
    warnings = ['the Settings - MY tab could not be read: ' + String(err && err.message ? err.message : err).slice(0, 160)];
  }
  var merged = mergeRates_(parsed, good, RATES_MY_SPEC, RATES_MY_DEFAULTS);

  var signature = warnings.join(' | ');
  var lastWarned = ratesCacheGet_(cache, RATES_MY_WARNED_KEY);
  if (signature && (!lastWarned || lastWarned.s !== signature)) {
    if (parsed) warn_('TS-RAT-03', 'Rates MY: ' + signature + '. Kept the last good value or the built-in default for each.');
    else warn_('TS-RAT-04', 'Rates MY: ' + signature + '. Serving the last good rates or the built-in defaults.');
  }
  ratesCachePut_(cache, RATES_MY_WARNED_KEY, { s: signature }, RATES_GOOD_TTL_S);

  var changes = parsed ? ratesChanges_(good, parsed.values, RATES_MY_SPEC) : '';
  if (changes) logEvent_('system', 'rates', '', 'rates MY: ' + changes, 'ok');

  var nextGood = ratesNextGood_(stored, parsed, now, RATES_MY_SPEC);
  if (Object.keys(nextGood).length) ratesCachePut_(cache, RATES_MY_GOOD_KEY, nextGood, RATES_GOOD_TTL_S);
  return { rates: merged.rates, source: merged.source, warnings: warnings };
}
