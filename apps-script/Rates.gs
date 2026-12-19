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
 *    (as the CNY row was, 9 Dec) must not shift every rate down by one.
 *  - The raw number is read, not the displayed one: 7.085% shows as 7.09%.
 *  - Every value is checked against a sane range. One that is missing or out
 *    of range keeps its last good value (CacheService, 6 h), else the code
 *    default below (today's constants), and says so in `warnings`.
 *  - The answer is cached 10 minutes, so the sheet is opened at most six
 *    times an hour however many phones and slider pages ask.
 *  - A changed value is one Log row ("rates: fx 1.3 -> 1.32").
 *
 * No Script Property: the sheet id is not a secret (the backend runs as the
 * owner, who can read it; nobody else can), and the cache is CacheService.
 * The rates are not sensitive either, which is why `rates` is answered without
 * sign-in (Api.gs). The sheet id and supplier costs never leave this file.
 */

var RATES_SHEET_ID = '1W_fmOlUbtJUUyHFzDkV1J4u63skjrqJfpUYY9yFxqso';
var RATES_TAB = 'Settings';
/** The merged answer, ten minutes. */
var RATES_CACHE_KEY = 'rates:v1:merged';
var RATES_CACHE_TTL_S = 600;
/** The last value of each rate that passed its check, six hours (CacheService's maximum). */
var RATES_GOOD_KEY = 'rates:v1:good';
var RATES_GOOD_TTL_S = 21600;
/** The warnings last logged, so the same problem is one Log row, not one per ten minutes. */
var RATES_WARNED_KEY = 'rates:v1:warned';

/**
 * Today's constants, as src/profit/calc.ts has them. The answer when the sheet
 * cannot be read and nothing good is cached.
 */
var RATES_DEFAULTS = {
  fx: 1.3,
  cnyPerSgd: 5.2,
  agent: 0.05,
  freightPerCbm: 4000 / 68,
  commission: 0.07085,
  liveXtra: 0.0327,
  transaction: 0.0327,
  cashback: 0.0545,
  cashbackCap: 30,
  affiliate: 0.17,
  gst: 0.09,
  target: 0.35,
  targetLow: 0.35
};

/**
 * Which Settings row is which rate: the start of its label in column A, case
 * and spacing ignored, and the range a sane value lies in.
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
  { key: 'affiliate', label: 'Affiliate commission', min: 0, max: 0.6 },
  { key: 'gst', label: 'Output GST on sale', min: 0, max: 0.6 },
  { key: 'target', label: 'Minimum net margin, price S$100 and up', min: 0.05, max: 0.8 },
  { key: 'targetLow', label: 'Minimum net margin, price under S$100', min: 0.05, max: 0.8 }
];

function ratesLabel_(text) {
  return String(text == null ? '' : text).toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Settings rows ([label, value, ...]) to {values, problems}. `values` holds
 * each rate that was found and in range; `problems` names each that was not.
 * Pure, so the rules are tested without a sheet.
 */
function parseRatesRows_(rows) {
  var values = {};
  var problems = [];
  RATES_SPEC.forEach(function (spec) {
    var want = ratesLabel_(spec.label);
    var row = null;
    for (var i = 0; i < (rows || []).length; i++) {
      if (rows[i] && ratesLabel_(rows[i][0]).indexOf(want) === 0) { row = rows[i]; break; }
    }
    if (!row) { problems.push(spec.key + ': no row labelled "' + spec.label + '"'); return; }
    var raw = row[1];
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
 * value, else the default. `source` is the weakest of the three that was used,
 * so 'sheet' means every rate came from the sheet just now.
 */
function mergeRates_(parsed, good) {
  var rates = {};
  var source = 'sheet';
  var rank = { sheet: 0, cache: 1, 'default': 2 };
  RATES_SPEC.forEach(function (spec) {
    var k = spec.key;
    var from;
    if (parsed && Object.prototype.hasOwnProperty.call(parsed.values, k)) { rates[k] = parsed.values[k]; from = 'sheet'; }
    else if (good && typeof good[k] === 'number') { rates[k] = good[k]; from = 'cache'; }
    else { rates[k] = RATES_DEFAULTS[k]; from = 'default'; }
    if (rank[from] > rank[source]) source = from;
  });
  return { rates: rates, source: source };
}

/** "fx 1.3 -> 1.32, gst 0.09 -> 0.1", or '' when nothing changed. */
function ratesChanges_(before, after) {
  var out = [];
  RATES_SPEC.forEach(function (spec) {
    var a = before[spec.key], b = after[spec.key];
    if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) > 1e-12) {
      out.push(spec.key + ' ' + (Math.round(a * 1e6) / 1e6) + ' -> ' + (Math.round(b * 1e6) / 1e6));
    }
  });
  return out.join(', ');
}

/** Settings!A:B, read raw. Its own function so a test can stand in for the sheet. */
function readRatesSheetRows_() {
  var sh = SpreadsheetApp.openById(RATES_SHEET_ID).getSheetByName(RATES_TAB);
  if (!sh) throw new Error('no tab named ' + RATES_TAB);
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
 * {rates, asOf, source: 'sheet'|'cache'|'default', warnings}. Never throws:
 * a rate that cannot be read is served from the last good value or the code
 * default, and the reply says which.
 */
function readRates_() {
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  var hit = ratesCacheGet_(cache, RATES_CACHE_KEY);
  if (hit && hit.rates) return hit;

  var good = ratesCacheGet_(cache, RATES_GOOD_KEY);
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

  var changes = ratesChanges_(good || RATES_DEFAULTS, merged.rates);
  if (changes) logEvent_('system', 'rates', '', 'rates: ' + changes, 'ok');

  var answer = { rates: merged.rates, asOf: new Date().toISOString(), source: merged.source, warnings: warnings };
  ratesCachePut_(cache, RATES_GOOD_KEY, merged.rates, RATES_GOOD_TTL_S);
  ratesCachePut_(cache, RATES_CACHE_KEY, answer, RATES_CACHE_TTL_S);
  return answer;
}
