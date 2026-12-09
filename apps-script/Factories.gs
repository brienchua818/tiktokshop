/**
 * Factories, and one purchase order per factory (Brien, 9 Dec).
 *
 * Why this file exists
 * --------------------
 * On 9 Dec the purchase orders for the India stream were cut one factory at a
 * time: tick that factory's listings, export, rename the file, repeat — about
 * an hour for nine factories, because one export of every listing does not
 * fit in Apps Script's six minutes and nothing knew which listing belonged to
 * which factory.
 *
 * Two pieces:
 *
 *  1. ONE factory table, shared with the AWB tools. It is the "Factories" tab
 *     of the J&T AWB data spreadsheet ("J&T AWB — Data"), which the AWB
 *     Generator and the scheduler already read for FactoryNames, so a factory
 *     is named once for both apps. Columns:
 *
 *       Prefix | Factory | Listing IDs | Pickup profile | Active | Notes
 *
 *     This backend only READS it, except to create the tab with the defaults
 *     below when it does not exist yet. It never overwrites a tab that is
 *     there. When the spreadsheet cannot be opened (sharing, an outage) the
 *     defaults are used and the reason is logged (TS-FAC-01): the Orders
 *     screen must never break over a lookup table.
 *
 *     A listing's factory: its listing id in a row's Listing IDs first, else
 *     the "(X)" letters at the start of its title ("(G) INDIA Live Stream…"
 *     is G). The letters must equal a row's prefix exactly, so "(AA)" is AA
 *     and never A, "(OA)" is OA and never O, and "(BRI)" is nobody's rather
 *     than B's. Anything else is "Unassigned", shown and countable, never
 *     dropped.
 *
 *  2. A queue of exports, one job per factory, so each run is one factory's
 *     listings and fits in six minutes on its own. One JSON Script Property
 *     (EXPORT_QUEUE: the properties editor goes read-only past ~50 keys, so
 *     no key per batch or per job), measured against EXPORT_QUEUE_MAX_CHARS
 *     before every write.
 *
 *       queueFactoryExports  resolves each factory's listings, checks the
 *                            window against TikTok ONCE for the batch, makes
 *                            the batch folder, writes the batch.
 *       runNextExportJob     claims one job under the script lock (for
 *                            milliseconds: read, mark running, write), builds
 *                            it with the lock released, records the outcome.
 *       exportBatchStatus    a read of the property, for the phone's progress.
 *       retryExportJobs      failed jobs back to queued; a done job only when
 *                            named ("rebuild this one").
 *
 *     The phone calls runNextExportJob back to back while it is open. A
 *     one-minute timer (exportQueueTick) does the same when the phone sleeps:
 *     installed when a batch is queued, removed once nothing is pending, and a
 *     no-op that takes no lock when the queue is empty. One job runs at a time
 *     across every batch: a claim while another job is running answers
 *     "busy", so the phone and the timer can never build two at once.
 */

/** "J&T AWB — Data", the AWB tools' settings spreadsheet (JT_DATA_SS_ID in the scheduler). */
var FACTORIES_SHEET_DEFAULT_ID = '1D4t3ejtfe5av0B5LOAV1jax0D4wny5VAMu6-eOa3XMs';
var FACTORIES_TAB = 'Factories';
var FACTORIES_HEADERS = ['Prefix', 'Factory', 'Listing IDs', 'Pickup profile', 'Active', 'Notes'];

/**
 * The table as Brien gave it on 9 Dec, one row per prefix. Written to the tab
 * only when the tab does not exist, and used as-is when the spreadsheet cannot
 * be read.
 */
var FACTORY_DEFAULTS = [
  ['A', 'Malani'], ['AA', 'Malani'],
  ['B', 'Samarth'],
  ['C', 'Natural Fibres'], ['D', 'Natural Fibres'], ['Q', 'Natural Fibres'],
  ['E', 'Arawali'], ['G', 'Arawali'], ['M', 'Arawali'],
  ['N', 'KhatriTex'], ['O', 'KhatriTex'], ['OA', 'KhatriTex'],
  ['F', 'Natural Fibres + Marble Supplier'],
  ['J', 'Jodhpur Furniture Supplier'], ['P', 'Jodhpur Furniture Supplier'],
  ['K', 'Door Knob']
];

var UNASSIGNED_FACTORY = 'Unassigned';

/** Ten minutes: an edit to the tab shows within that, and the Orders poll costs one cache read. */
/** v2 since factory trips (9 Dec): no table cached by the older code is served after release. */
var FACTORIES_CACHE_KEY = 'factories:v2';
var FACTORIES_CACHE_TTL_S = 600;

/** This execution's copy, so one request reads the table once. */
var FACTORY_TABLE_MEMO_ = null;

/** The spreadsheet holding the tab. A Script Property overrides it without a release. */
function factoriesSheetId_() {
  var override = '';
  try { override = prop_('FACTORIES_SHEET_ID'); } catch (e) { override = ''; }
  return override || FACTORIES_SHEET_DEFAULT_ID;
}

function factoriesSheetUrl_() {
  return 'https://docs.google.com/spreadsheets/d/' + factoriesSheetId_() + '/edit';
}

function defaultFactoryRows_() {
  return FACTORY_DEFAULTS.map(function (d) {
    return { prefix: d[0], factory: d[1], listing_ids: [], pickup: '', active: true, notes: '' };
  });
}

/** Blank means active: a row somebody added without filling Active is meant to count. */
function factoryActive_(v) {
  if (v === false) return false;
  return !/^(no|n|false|0|inactive|off|x)$/i.test(String(v == null ? '' : v).trim());
}

/**
 * The tab's values (header row first) as rows, by header NAME, so a column
 * moved or added by hand in the AWB tools' sheet does not shift what is read.
 *
 * Returns { rows, warnings }. A Listing IDs cell that Sheets turned into a
 * number has lost digits (a 19-digit id does not survive as a double), so it
 * is reported and ignored rather than matched against the wrong listing.
 */
function factoryRowsFromValues_(values) {
  var warnings = [];
  var head = (values && values[0] ? values[0] : []).map(function (h) {
    return String(h == null ? '' : h).trim().toLowerCase();
  });
  var col = function (name) { return head.indexOf(name.toLowerCase()); };
  var cPrefix = col('Prefix');
  var cFactory = col('Factory');
  var cIds = col('Listing IDs');
  var cPickup = col('Pickup profile');
  var cActive = col('Active');
  var cNotes = col('Notes');
  if (cFactory < 0 || (cPrefix < 0 && cIds < 0)) {
    throw fail_('TS-FAC-02', 'The ' + FACTORIES_TAB + ' tab has no "Factory" column, or neither "Prefix" ' +
      'nor "Listing IDs". Its header row reads: ' + head.join(' | '));
  }
  var cell = function (row, c) { return c < 0 ? '' : row[c]; };
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i] || [];
    var factory = String(cell(r, cFactory) == null ? '' : cell(r, cFactory)).replace(/\s+/g, ' ').trim();
    if (!factory) continue;
    var prefix = String(cell(r, cPrefix) == null ? '' : cell(r, cPrefix)).replace(/[()\s]/g, '').toUpperCase();
    var rawIds = cell(r, cIds);
    var ids = [];
    if (typeof rawIds === 'number') {
      warnings.push('Row ' + (i + 1) + ' (' + factory + '): Listing IDs holds a number (' + rawIds +
        '), which has lost digits. Format the column as plain text and type the id again.');
    } else {
      ids = String(rawIds == null ? '' : rawIds).split(/[^0-9]+/).filter(function (t) { return t.length >= 10; });
    }
    rows.push({
      prefix: prefix,
      factory: factory,
      listing_ids: ids,
      pickup: String(cell(r, cPickup) == null ? '' : cell(r, cPickup)).trim(),
      active: factoryActive_(cell(r, cActive)),
      notes: String(cell(r, cNotes) == null ? '' : cell(r, cNotes)).trim()
    });
  }
  return { rows: rows, warnings: warnings };
}

/**
 * Lookups for the active rows. The first row wins a prefix or an id that is
 * claimed twice, and the clash is reported, not resolved by guessing.
 */
function factoryIndex_(rows) {
  var byPrefix = {};
  var byId = {};
  var names = [];
  var clashes = [];
  (rows || []).forEach(function (r) {
    if (!r || !r.active || !r.factory) return;
    if (r.factory !== UNASSIGNED_FACTORY && names.indexOf(r.factory) < 0) names.push(r.factory);
    if (r.prefix) {
      if (byPrefix[r.prefix] && byPrefix[r.prefix] !== r.factory) {
        clashes.push('prefix ' + r.prefix + ' is on ' + byPrefix[r.prefix] + ' and ' + r.factory);
      } else byPrefix[r.prefix] = r.factory;
    }
    (r.listing_ids || []).forEach(function (id) {
      if (byId[id] && byId[id] !== r.factory) {
        clashes.push('listing ' + id + ' is on ' + byId[id] + ' and ' + r.factory);
      } else byId[id] = r.factory;
    });
  });
  return { byPrefix: byPrefix, byId: byId, names: names, clashes: clashes };
}

/**
 * The letters in "(X)" at the very start of a title, upper-cased; '' when the
 * title does not start that way. Letters only: "(2)" at the END of a second
 * copy's title is not a prefix, and neither is anything after the start.
 */
function titlePrefix_(title) {
  var m = /^\s*\(\s*([A-Za-z]{1,4})\s*\)/.exec(String(title == null ? '' : title));
  return m ? m[1].toUpperCase() : '';
}

/**
 * Which factory a listing is for: its id in the table first, then the title's
 * prefix, longest first — which, because the title's letters must equal a
 * prefix whole, means "(AA)" can only ever be AA. `titles` are the names to
 * try in order (the order line's, then the Listings tab's current title).
 */
function resolveFactory_(listingId, titles, index) {
  var id = String(listingId == null ? '' : listingId);
  if (id && index.byId[id]) return { factory: index.byId[id], via: 'listing_id', prefix: '' };
  var list = Array.isArray(titles) ? titles : [titles];
  for (var i = 0; i < list.length; i++) {
    var token = titlePrefix_(list[i]);
    // The whole token or nothing. Matching any prefix the token STARTS with
    // would need "longest first" to keep AA off A; requiring equality gets
    // that for free, and also keeps "(BRI)" off B.
    if (token && index.byPrefix[token]) return { factory: index.byPrefix[token], via: 'prefix', prefix: token };
  }
  return { factory: UNASSIGNED_FACTORY, via: '', prefix: '' };
}

/** Creates the tab with the defaults. Only ever called when it does not exist. */
function createFactoriesTab_(ss) {
  var sh;
  try {
    sh = ss.insertSheet(FACTORIES_TAB);
  } catch (e) {
    // Another execution created it at the same moment: use theirs.
    var again = ss.getSheetByName(FACTORIES_TAB);
    if (again) return again;
    throw e;
  }
  var rows = [FACTORIES_HEADERS].concat(FACTORY_DEFAULTS.map(function (d) {
    return [d[0], d[1], '', '', 'Yes', ''];
  }));
  // Listing IDs as plain text BEFORE anything is typed there: a 19-digit id
  // entered into a number cell keeps 15 significant digits and matches nothing.
  try { sh.getRange(1, 3, Math.max(sh.getMaxRows(), rows.length), 1).setNumberFormat('@'); } catch (e) { /* cosmetic */ }
  sh.getRange(1, 1, rows.length, FACTORIES_HEADERS.length).setValues(rows);
  try {
    sh.getRange(1, 1, 1, FACTORIES_HEADERS.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  } catch (e) { /* cosmetic */ }
  logEvent_('system', 'factories_tab_created', '',
    'Created the ' + FACTORIES_TAB + ' tab with ' + FACTORY_DEFAULTS.length + ' default rows', 'ok');
  return sh;
}

/** Opens the sheet and reads the tab, creating it if missing. Throws when it cannot. */
function loadFactoryTable_() {
  var ss = SpreadsheetApp.openById(factoriesSheetId_());
  var sh = ss.getSheetByName(FACTORIES_TAB);
  var created = false;
  if (!sh) {
    sh = createFactoriesTab_(ss);
    created = true;
  }
  var parsed = factoryRowsFromValues_(sh.getDataRange().getValues());
  var index = factoryIndex_(parsed.rows);
  var warnings = parsed.warnings.concat(index.clashes.map(function (c) { return 'Clash: ' + c + ' (the first row wins).'; }));
  warnings.forEach(function (w) { warn_('TS-FAC-03', FACTORIES_TAB + ' tab: ' + w); });
  return { rows: parsed.rows, source: 'sheet', created: created, warnings: warnings };
}

/**
 * The table: cached ten minutes, and never a failure. When the spreadsheet
 * cannot be read, the defaults, with the reason on the answer and in the Log.
 */
function factoryTable_() {
  if (FACTORY_TABLE_MEMO_) return FACTORY_TABLE_MEMO_;
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get(FACTORIES_CACHE_KEY);
    if (hit) {
      FACTORY_TABLE_MEMO_ = JSON.parse(hit);
      return FACTORY_TABLE_MEMO_;
    }
  } catch (e) { cache = null; }

  var table;
  try {
    table = loadFactoryTable_();
  } catch (e) {
    var why = String(e && e.message ? e.message : e);
    warn_('TS-FAC-01', 'Could not read the ' + FACTORIES_TAB + ' tab in the AWB data spreadsheet (' +
      factoriesSheetId_() + '): ' + why + '. Using the built-in factory list instead; check that this ' +
      'script\'s account can open that spreadsheet.');
    table = {
      rows: defaultFactoryRows_(), source: 'defaults', created: false, warnings: [],
      error: why.slice(0, 200)
    };
  }
  table.sheet_url = factoriesSheetUrl_();
  try { if (cache) cache.put(FACTORIES_CACHE_KEY, JSON.stringify(table), FACTORIES_CACHE_TTL_S); } catch (e) { /* served fresh */ }
  FACTORY_TABLE_MEMO_ = table;
  return table;
}

/** What the `factories` action answers: the table and where it lives. */
function factoriesForClient_() {
  var t = factoryTable_();
  var base = {
    factories: factoryIndex_(t.rows).names,
    rows: t.rows,
    source: t.source,
    error: t.error || '',
    warnings: t.warnings || [],
    sheet_url: t.sheet_url || factoriesSheetUrl_()
  };
  // Plus the factory trips' truth (FactoryTrips.gs), never at the cost of the table.
  try {
    return factoriesForTripsClient_(base);
  } catch (e) {
    warn_('TS-FAC-23', 'Could not add the factory trips to the factories answer: ' + e);
    return base;
  }
}

/**
 * Each listing of an orderSummary_ answer, with its factory.
 *
 * `factory` and `factory_via` ('listing_id', 'prefix' or '') on every
 * listing, and `factories` on the answer: the names in table order, the
 * source ('sheet' or 'defaults') and why, when it is the defaults. The
 * Listings tab's current title is read only for a listing the order line's
 * name did not place (a title renamed after the order, as the door knobs'
 * "(K)" was on 9 Dec).
 */
function withFactories_(summary) {
  if (!summary || !Array.isArray(summary.listings)) return summary;
  // The factory locked onto each listing id (FactoryTrips.gs, section 3.2).
  // Only when that truth cannot be read does the old table below decide, as
  // it did before, and the answer says so ('legacy').
  var locked = withFactoryLocks_(summary);
  if (locked) return locked;
  var table = factoryTable_();
  var index = factoryIndex_(table.rows);
  var currentTitles = null;
  var titleOf = function (id) {
    if (!id) return '';
    if (currentTitles === null) {
      currentTitles = {};
      try {
        readAll_(TAB_LISTINGS).forEach(function (r) {
          if (r.listing_id) currentTitles[String(r.listing_id)] = String(r.product_name || '');
        });
      } catch (e) { /* the order line's name is all there is */ }
    }
    return currentTitles[String(id)] || '';
  };
  summary.listings.forEach(function (l) {
    var got = resolveFactory_(l.listing_id, [l.product_name], index);
    if (got.factory === UNASSIGNED_FACTORY && l.listing_id) {
      got = resolveFactory_(l.listing_id, [titleOf(l.listing_id)], index);
    }
    l.factory = got.factory;
    l.factory_via = got.via;
  });
  summary.factories = {
    names: index.names,
    source: table.source,
    error: table.error || '',
    sheet_url: table.sheet_url || factoriesSheetUrl_(),
    // The factory locks could not be read: this is the Factories table (3.7).
    locks: 'legacy'
  };
  return summary;
}

// ─── The export queue ─────────────────────────────────────────────────────

var EXPORT_QUEUE_KEY = 'EXPORT_QUEUE';
/** Under Script Properties' 9 KB per value, with headroom. */
var EXPORT_QUEUE_MAX_CHARS = 8000;
/** Older finished batches are dropped beyond this many (they stay in Drive and the Log). */
var EXPORT_BATCHES_KEPT = 4;
/**
 * A job "running" for longer than this is a run that was killed: Apps Script
 * ends every execution at six minutes, so nothing alive is older.
 */
var EXPORT_JOB_STALE_MS = 7 * 60 * 1000;
/** A job that died this many times fails rather than being started again. */
var EXPORT_JOB_MAX_ATTEMPTS = 2;
/** How long a claim waits for the script lock. A push holds it for seconds. */
var EXPORT_CLAIM_LOCK_MS = 10000;
var EXPORT_TRIGGER_FN = 'exportQueueTick';
/** The phone shows a batch for this long after it finished. */
var EXPORT_BATCH_SHOWN_MS = 12 * 3600 * 1000;
var EXPORT_ERROR_MAX_CHARS = 160;
var EXPORT_MISSING_KEPT = 12;
/** Tries at recording a built job's outcome when the lock is busy (each waits EXPORT_CLAIM_LOCK_MS). */
var EXPORT_RECORD_TRIES = 3;

function emptyExportQueue_() { return { v: 1, batches: [] }; }

function readExportQueue_() {
  var raw = props_().getProperty(EXPORT_QUEUE_KEY);
  if (!raw) return emptyExportQueue_();
  try {
    var q = JSON.parse(raw);
    if (!q || !Array.isArray(q.batches)) throw new Error('no batches list');
    return q;
  } catch (e) {
    // Its text goes to the Log so nothing is lost silently; the queue starts
    // again empty rather than every export screen failing on it.
    warn_('TS-FAC-05', EXPORT_QUEUE_KEY + ' could not be read (' + e + '); starting an empty queue. ' +
      'Its text was: ' + String(raw).slice(0, 300));
    return emptyExportQueue_();
  }
}

function jobPending_(j) { return j.status === 'queued' || j.status === 'running'; }
function batchPending_(b) { return (b.jobs || []).some(jobPending_); }
function queuePending_(q) { return (q.batches || []).some(batchPending_); }

/**
 * Write the queue, measured first. Finished batches go oldest first until it
 * fits and there are at most EXPORT_BATCHES_KEPT; a pending batch is never
 * dropped. If pending batches alone do not fit, it refuses (TS-FAC-06).
 */
function writeExportQueue_(q) {
  q.batches.sort(function (a, b) { return a.created - b.created; });
  var text = JSON.stringify(q);
  var dropOne = function () {
    for (var i = 0; i < q.batches.length; i++) {
      if (!batchPending_(q.batches[i])) { q.batches.splice(i, 1); return true; }
    }
    return false;
  };
  while (q.batches.length > EXPORT_BATCHES_KEPT && dropOne()) { /* oldest finished first */ }
  text = JSON.stringify(q);
  while (text.length > EXPORT_QUEUE_MAX_CHARS && dropOne()) text = JSON.stringify(q);
  if (text.length > EXPORT_QUEUE_MAX_CHARS) {
    throw fail_('TS-FAC-06', 'The export queue would be ' + text.length + ' characters, over the ' +
      EXPORT_QUEUE_MAX_CHARS + ' a Script Property can safely hold. Let the batch already running ' +
      'finish, or export fewer factories at once.');
  }
  props_().setProperty(EXPORT_QUEUE_KEY, text);
  return q;
}

/** Read, change, write, under the script lock: milliseconds, never around a build. */
function updateExportQueue_(fn) {
  return withScriptLock_(EXPORT_CLAIM_LOCK_MS, function () {
    var q = readExportQueue_();
    var out = fn(q);
    writeExportQueue_(q);
    return out;
  });
}

function windowOf_(w) {
  return {
    from_date: String(w.from_date || ''),
    from_time: String(w.from_time || '00:00'),
    to_date: String(w.to_date || w.from_date || ''),
    to_time: String(w.to_time || '23:59')
  };
}

function windowKey_(w) {
  return [w.from_date, w.from_time, w.to_date, w.to_time].join('|');
}

/** "2026-12-03 to 2026-12-08", or the one date when the window is one day. */
function windowDates_(w) {
  return w.from_date + (w.from_date === w.to_date ? '' : ' to ' + w.to_date);
}

/** "Arawali - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx" */
function factoryFilename_(factory, brand, w) {
  return fileSafe_(factory + ' - ' + brand + ' - Purchase order ' + windowDates_(w)) + '.xlsx';
}

/** "Purchase orders 2026-12-03 to 2026-12-08", one per batch, inside the dated exports folder. */
function batchFolderName_(w) {
  return fileSafe_('Purchase orders ' + windowDates_(w));
}

function clip_(text, n) {
  var s = String(text == null ? '' : text);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/** The reconciliation, small enough for the property: the first few ids and the count. */
function compactReconciliation_(r) {
  var src = r || {};
  var missing = src.missing || [];
  var out = {
    checked: Number(src.checked || 0),
    missing: missing.slice(0, EXPORT_MISSING_KEPT).map(String),
    missing_count: src.missing_count != null ? Number(src.missing_count) : missing.length,
    units: Number(src.units || 0)
  };
  if (src.error) out.error = clip_(src.error, EXPORT_ERROR_MAX_CHARS);
  return out;
}

/** A batch as the phone sees it. */
function exportBatchView_(b) {
  if (!b) return null;
  var shop = shopById_(b.shop_id) || { brand: b.shop_id };
  var count = function (s) { return b.jobs.filter(function (j) { return j.status === s; }).length; };
  return {
    batch_id: b.id,
    shop_id: b.shop_id,
    window: b.window,
    requester: b.requester,
    created_at: new Date(b.created).toISOString(),
    folder_url: b.folder_id ? 'https://drive.google.com/drive/folders/' + b.folder_id : '',
    folder: b.folder_path || '',
    reconciliation: b.reconciliation || null,
    total: b.jobs.length,
    done: count('done'),
    failed: count('failed'),
    queued: count('queued'),
    running: count('running'),
    finished: !batchPending_(b),
    jobs: b.jobs.map(function (j, i) {
      return {
        index: i,
        factory: j.factory,
        listing_ids: j.ids,
        status: j.status,
        attempts: j.attempts || 0,
        name: factoryFilename_(j.factory, shop.brand, b.window),
        url: j.file_id ? 'https://drive.google.com/file/d/' + j.file_id + '/view' : '',
        error: j.error || '',
        code: j.code || '',
        elapsed_s: j.secs == null ? null : j.secs,
        photos_placed: j.placed == null ? null : j.placed,
        photos_missing: j.missing == null ? null : j.missing,
        photos_skipped: j.skipped == null ? null : j.skipped,
        listings: j.listings == null ? null : j.listings,
        units: j.units == null ? null : j.units,
        listings_added: j.added || 0,
        started_at: j.started ? new Date(j.started).toISOString() : '',
        finished_at: j.finished ? new Date(j.finished).toISOString() : ''
      };
    })
  };
}

/** The window's listings as lock entries: the order line's name, else the Listings tab's title. */
function exportLockEntries_(summary) {
  var current = null;
  var lines = null;
  return ((summary && summary.listings) || []).filter(function (l) { return l && l.listing_id; }).map(function (l) {
    var id = String(l.listing_id);
    var title = String(l.product_name || '');
    if (!ftTitleLetter_(title)) {
      if (current === null) current = ftCurrentTitles_();
      title = current[id] || title;
    }
    // The first order's time picks the trip that was active then (an India
    // window exported after the switch to China still locks through India).
    if (lines === null) lines = ftOrderLines_();
    var e = lines[id] ? ftEntryOf_(id, lines[id], title) : null;
    return { listing_id: id, title: title, code: e ? e.code : '', at: e ? e.at : 0 };
  });
}

/** Pending factories of the same shop and window, already queued or running. */
function duplicateFactories_(q, shopId, wKey, factories) {
  var clash = [];
  (q.batches || []).forEach(function (b) {
    if (b.shop_id !== shopId || windowKey_(b.window) !== wKey) return;
    b.jobs.forEach(function (j) {
      if (jobPending_(j) && factories.indexOf(j.factory) >= 0 && clash.indexOf(j.factory) < 0) clash.push(j.factory);
    });
  });
  return clash;
}

/** The timer, installed once; a second install is a no-op. Never fails the caller. */
function ensureExportTrigger_() {
  try {
    var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === EXPORT_TRIGGER_FN; });
    if (!has) ScriptApp.newTrigger(EXPORT_TRIGGER_FN).timeBased().everyMinutes(1).create();
    return true;
  } catch (e) {
    warn_('TS-FAC-10', 'Could not install the export timer (' + e + '). The phone still builds the files ' +
      'while the Orders screen is open; if it sleeps, open the screen again to carry on.');
    return false;
  }
}

/**
 * The timer off, unless a batch arrived meanwhile.
 *
 * "Nothing pending" is read under the lock, but the timer is removed after it
 * is released (ScriptApp calls take a few hundred ms, too long to hold the
 * lock a push needs). In that gap another phone can queue a batch, find the
 * timer still there, and not install it again; removing it then would leave
 * that batch to the phone alone. So the queue is read again AFTER removing,
 * and the timer put back if anything is pending. A batch queued after that
 * read installs the timer itself, because it is already gone.
 */
function removeExportTriggerIfIdle_() {
  var removed = removeExportTrigger_();
  try {
    if (queuePending_(readExportQueue_())) ensureExportTrigger_();
  } catch (e) { /* the next queue or retry installs it */ }
  return removed;
}

/** Every copy of the timer off. Never fails the caller. */
function removeExportTrigger_() {
  var removed = 0;
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === EXPORT_TRIGGER_FN) { ScriptApp.deleteTrigger(t); removed++; }
    });
  } catch (e) {
    warn_('TS-FAC-14', 'Could not remove the export timer (' + e + '). It does nothing while the queue is empty.');
  }
  return removed;
}

/**
 * Queue one export per factory for a window.
 *
 * `factories` are names as orderSummary's listings carry them ("Unassigned"
 * included). A factory with no listing in the window gets no job and is
 * named in `skipped`. Refused (TS-FAC-09) when a factory of this shop and
 * window is already queued or running, so two people cannot build the same
 * file twice at once.
 */
function queueFactoryExports_(shopId, win, factories, actor) {
  var shop = shopById_(shopId);
  if (!shop) throw fail_('TS-FAC-07', 'Unknown shop: ' + shopId);
  var w = windowOf_(win || {});
  if (!/^\d{4}-\d{2}-\d{2}$/.test(w.from_date) || !/^\d{4}-\d{2}-\d{2}$/.test(w.to_date)) {
    throw fail_('TS-FAC-17', 'The window needs a from and to date (yyyy-MM-dd).');
  }
  var asked = [];
  (Array.isArray(factories) ? factories : String(factories || '').split(',')).forEach(function (f) {
    var name = String(f == null ? '' : f).replace(/\s+/g, ' ').trim();
    if (name && asked.indexOf(name) < 0) asked.push(name);
  });
  if (!asked.length) throw fail_('TS-FAC-18', 'Choose at least one factory to export.');

  var wKey = windowKey_(w);
  var already = duplicateFactories_(readExportQueue_(), shopId, wKey, asked);
  if (already.length) {
    throw fail_('TS-FAC-09', 'Already being built for this window: ' + already.join(', ') +
      '. Its progress is on the Orders screen; wait for it to finish, then rebuild from there.');
  }

  var raw = orderSummary_(shopId, w.from_date, w.from_time, w.to_date, w.to_time);
  // Lock first (factory trips, 3.1 'export'), so a file is never built from a
  // provisional answer that could still change. Never fails the export.
  lockListingsQuietly_(exportLockEntries_(raw), 'export', actor);
  var summary = withFactories_(raw);
  var jobs = [];
  var skipped = [];
  asked.forEach(function (name) {
    var ids = summary.listings.filter(function (l) {
      return l.listing_id && l.factory === name;
    }).map(function (l) { return String(l.listing_id); });
    if (!ids.length) { skipped.push(name); return; }
    jobs.push({ factory: name, ids: ids, status: 'queued', attempts: 0 });
  });
  if (!jobs.length) {
    throw fail_('TS-FAC-08', 'No orders in that window for ' + asked.join(', ') + '.');
  }

  // Once for the whole batch: every file of one window reports the same check,
  // and TikTok is paged through once rather than once per factory.
  var reconciliation;
  try {
    reconciliation = reconcileWindow_(shopId, sgtEpoch_(w.from_date, w.from_time), sgtEndEpoch_(w.to_date, w.to_time));
  } catch (e) {
    warn_('TS-FAC-16', 'Could not reconcile this window against TikTok for the factory batch: ' + e +
      '. Each factory file is built from the Sheet as recorded and says so.');
    reconciliation = { checked: 0, missing: [], units: 0, error: String(e && e.message ? e.message : e) };
  }

  var folder = childFolder_(datedExportFolder_(), batchFolderName_(w));
  var batch = {
    id: 'B' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36),
    shop_id: shopId,
    window: w,
    requester: String(actor || 'unknown'),
    created: Date.now(),
    folder_id: folder.getId(),
    folder_path: clip_(folderPath_(folder), 120),
    reconciliation: compactReconciliation_(reconciliation),
    jobs: jobs
  };

  updateExportQueue_(function (q) {
    // Again under the lock: two phones may have passed the check above together.
    var clash = duplicateFactories_(q, shopId, wKey, jobs.map(function (j) { return j.factory; }));
    if (clash.length) {
      throw fail_('TS-FAC-19', 'Already being built for this window: ' + clash.join(', ') +
        '. Its progress is on the Orders screen; wait for it to finish, then rebuild from there.');
    }
    q.batches.push(batch);
  });
  ensureExportTrigger_();
  logEvent_(batch.requester, 'export_batch_queued', shop.brand,
    jobs.length + ' factory file(s) for ' + windowDates_(w) + ': ' +
    jobs.map(function (j) { return j.factory + ' (' + j.ids.length + ')'; }).join(', ') +
    (skipped.length ? '; no orders for ' + skipped.join(', ') : ''), 'ok');

  var view = exportBatchView_(batch);
  view.skipped = skipped;
  return view;
}

/**
 * Claim the next job, under the lock. A running job older than
 * EXPORT_JOB_STALE_MS was killed: it is queued again, or failed once it has
 * died EXPORT_JOB_MAX_ATTEMPTS times. Answers { state: 'claimed' | 'busy' |
 * 'empty', batch, index, run }.
 */
function claimExportJob_(batchId, nowMs) {
  return updateExportQueue_(function (q) {
    var now = nowMs || Date.now();
    var busy = null;
    q.batches.forEach(function (b) {
      b.jobs.forEach(function (j) {
        if (j.status !== 'running') return;
        if (now - Number(j.started || 0) < EXPORT_JOB_STALE_MS) { busy = busy || b; return; }
        if ((j.attempts || 0) >= EXPORT_JOB_MAX_ATTEMPTS) {
          j.status = 'failed';
          j.code = 'TS-FAC-11';
          j.error = 'Stopped without finishing ' + j.attempts + ' times (Apps Script ends a run at six ' +
            'minutes). Rebuild it alone, or export a shorter window.';
          j.finished = now;
          warn_('TS-FAC-20', b.shop_id + ' ' + j.factory + ': export stopped without finishing ' + j.attempts + ' times.');
        } else {
          j.status = 'queued';
        }
      });
    });
    if (busy) return { state: 'busy', batch: busy };

    var pick = null;
    q.batches.forEach(function (b) {
      if (pick || (batchId && b.id !== batchId)) return;
      if (b.jobs.some(function (j) { return j.status === 'queued'; })) pick = b;
    });
    if (!pick) {
      var asked = batchId ? q.batches.filter(function (b) { return b.id === batchId; })[0] : null;
      return { state: 'empty', batch: asked || null, pending: queuePending_(q) };
    }
    var index = -1;
    pick.jobs.some(function (j, i) { if (j.status === 'queued') { index = i; return true; } return false; });
    var job = pick.jobs[index];
    job.status = 'running';
    job.started = now;
    job.attempts = (job.attempts || 0) + 1;
    job.run = String(now) + '.' + Math.floor(Math.random() * 1e6);
    delete job.error;
    delete job.code;
    return { state: 'claimed', batch: JSON.parse(JSON.stringify(pick)), index: index, run: job.run };
  });
}

/** Build one claimed job, lock released, and record how it went. */
function runClaimedExportJob_(claim) {
  var b = claim.batch;
  var job = b.jobs[claim.index];
  var shop = shopById_(b.shop_id) || { brand: b.shop_id };
  var started = Date.now();
  var result = null;
  var err = null;
  var added = 0;
  try {
    // An empty list means "every listing" to exportOrders_; a factory job
    // must never turn into that.
    if (!job.ids || !job.ids.length) throw fail_('TS-FAC-12', 'The ' + job.factory + ' job has no listings.');
    var ids = job.ids.concat(listingsNewToBatch_(b, job.factory));
    added = ids.length - job.ids.length;
    var folder = DriveApp.getFolderById(b.folder_id);
    result = exportOrders_(b.shop_id, ids, b.window.from_date, b.window.from_time,
      b.window.to_date, b.window.to_time, b.requester, {
        reconciliation: b.reconciliation,
        folder: folder,
        filename: factoryFilename_(job.factory, shop.brand, b.window),
        factory: job.factory,
        replace: true
      });
  } catch (e) {
    err = e;
  }
  var secs = Math.round((Date.now() - started) / 1000);

  var finished = recordExportOutcome_(b, job, function (q) {
    var live = q.batches.filter(function (x) { return x.id === b.id; })[0];
    var j = live && live.jobs[claim.index];
    // Reclaimed as dead while this run was still going: its record is the
    // newer run's now. This one's file is in the folder all the same.
    if (!j || j.run !== claim.run) return { batch: live || null, superseded: true };
    j.finished = Date.now();
    j.secs = secs;
    delete j.run;
    if (err) {
      j.status = 'failed';
      j.code = codeOf_(err);
      j.error = clip_(err && err.message ? err.message : err, EXPORT_ERROR_MAX_CHARS);
    } else {
      j.status = 'done';
      j.file_id = result.file_id || '';
      j.placed = Number(result.photos_placed || 0);
      j.missing = Number(result.photos_missing || 0);
      j.skipped = Number(result.photos_skipped || 0);
      j.listings = Number(result.listings || 0);
      j.units = Number(result.units || 0);
      if (added) j.added = added;
    }
    return { batch: live, pending: queuePending_(q) };
  });

  if (err) {
    logEvent_(b.requester, 'export_factory', shop.brand,
      '[' + codeOf_(err) + '] ' + job.factory + ' failed after ' + secs + 's: ' +
      String(err && err.message ? err.message : err), 'error');
  }
  if (!err && added) {
    logEvent_(b.requester, 'export_factory', shop.brand, job.factory + ': ' + added +
      ' listing(s) first ordered after the batch was queued were added to its file', 'ok');
  }
  if (finished && finished.pending === false) removeExportTriggerIfIdle_();
  return {
    state: 'ran',
    factory: job.factory,
    index: claim.index,
    ok: !err,
    batch: exportBatchView_(finished && finished.batch)
  };
}

/**
 * Listings of `factory` with orders in the batch's window NOW that no job of
 * the batch was given when it was queued: a listing first ordered between
 * the press and this file's build (a window still open on a stream night).
 * Without this it would be in no factory's file, and nothing would say so.
 * A listing already in another job of the batch stays there, so no listing
 * is ever in two files of one batch. Any failure here is no addition: the
 * queued list stands.
 */
function listingsNewToBatch_(b, factory) {
  try {
    var taken = {};
    (b.jobs || []).forEach(function (j) { (j.ids || []).forEach(function (id) { taken[String(id)] = 1; }); });
    var w = b.window;
    var now = withFactories_(orderSummary_(b.shop_id, w.from_date, w.from_time, w.to_date, w.to_time));
    var out = [];
    (now.listings || []).forEach(function (l) {
      var id = String(l.listing_id || '');
      if (id && l.factory === factory && !taken[id]) { taken[id] = 1; out.push(id); }
    });
    return out;
  } catch (e) {
    return [];
  }
}

/**
 * Record a build's outcome. The lock is the one every push needs, so on a
 * stream night it can be busy for longer than one wait: try a few times
 * rather than leave a built file's job "running", to be built again once it
 * looks dead. Answers null when it could not be recorded (TS-FAC-22).
 */
function recordExportOutcome_(b, job, fn) {
  var last = null;
  for (var attempt = 0; attempt < EXPORT_RECORD_TRIES; attempt++) {
    try {
      return updateExportQueue_(fn);
    } catch (e) {
      last = e;
      if (!/^BUSY:/.test(String(e && e.message ? e.message : e))) break;
    }
  }
  warn_('TS-FAC-22', b.shop_id + ' ' + job.factory + ': built, but its outcome could not be recorded (' + last +
    '). The file is in the batch folder; the job will be built again once it looks stopped.');
  return null;
}

/**
 * The next job of `batchId` (or of any batch, for the timer). One at a time:
 * 'busy' while another job is running anywhere.
 */
function runNextExportJob_(batchId) {
  var claim = claimExportJob_(batchId || '');
  if (claim.state === 'claimed') return runClaimedExportJob_(claim);
  if (claim.state === 'empty' && claim.pending === false) removeExportTriggerIfIdle_();
  return { state: claim.state, batch: exportBatchView_(claim.batch) };
}

/**
 * Failed jobs back to the queue; with `factories`, those named, which may be
 * done ones ("rebuild this one": the same file name in the same folder,
 * replaced). A done job is never queued again unless named.
 */
function retryExportJobs_(batchId, factories, actor) {
  var named = (Array.isArray(factories) ? factories : String(factories || '').split(','))
    .map(function (f) { return String(f || '').trim(); }).filter(Boolean);
  var requeued = [];
  var out = updateExportQueue_(function (q) {
    var b = q.batches.filter(function (x) { return x.id === batchId; })[0];
    if (!b) throw fail_('TS-FAC-13', 'That export batch is no longer on record. Start a new export.');
    b.jobs.forEach(function (j) {
      var wanted = named.length ? named.indexOf(j.factory) >= 0 : j.status === 'failed';
      if (!wanted || jobPending_(j)) return;
      if (j.status !== 'failed' && !(named.length && j.status === 'done')) return;
      j.status = 'queued';
      j.attempts = 0;
      delete j.error;
      delete j.code;
      requeued.push(j.factory);
    });
    return b;
  });
  if (requeued.length) {
    ensureExportTrigger_();
    logEvent_(actor || out.requester, 'export_batch_retry', (shopById_(out.shop_id) || {}).brand || out.shop_id,
      'Queued again: ' + requeued.join(', '), 'ok');
  }
  var view = exportBatchView_(out);
  view.requeued = requeued;
  return view;
}

/** One batch by id, or the shop's newest one still worth showing. */
function exportBatchStatus_(batchId, shopId) {
  var q = readExportQueue_();
  var b = null;
  if (batchId) {
    b = q.batches.filter(function (x) { return x.id === batchId; })[0] || null;
  } else if (shopId) {
    q.batches.forEach(function (x) {
      if (x.shop_id !== shopId) return;
      if (!batchPending_(x) && Date.now() - Number(x.created || 0) > EXPORT_BATCH_SHOWN_MS) return;
      if (!b || x.created > b.created) b = x;
    });
  }
  return { batch: exportBatchView_(b) };
}

/**
 * The backstop timer: one job a firing, when the phone is not draining the
 * queue itself. Free while the queue is empty: one property read, no lock,
 * and the timer takes itself off.
 */
function exportQueueTick(e) {
  if (!isTriggerRun_(e, EXPORT_TRIGGER_FN)) return { status: 'refused' };
  try {
    if (!queuePending_(readExportQueue_())) {
      removeExportTriggerIfIdle_();
      return { status: 'empty' };
    }
    var out = runNextExportJob_('');
    return { status: out.state };
  } catch (err) {
    var message = String(err && err.message ? err.message : err);
    // A push holding the lock: the next minute tries again.
    if (/^BUSY:/.test(message)) return { status: 'busy' };
    warn_('TS-FAC-15', 'The export timer failed: [' + codeOf_(err) + '] ' + message);
    return { status: 'error' };
  }
}

/**
 * orderSummary_ with each listing's factory, or exactly as it was if placing
 * them throws: the Orders screen's figures never wait on the factory table.
 */
function summaryWithFactories_(summary) {
  try {
    return withFactories_(summary);
  } catch (e) {
    warn_('TS-FAC-21', 'Could not place listings in factories (' + e + '); the Orders screen shows ' +
      'them without factory chips.');
    return summary;
  }
}
