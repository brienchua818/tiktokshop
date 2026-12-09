/**
 * Factory trips: per-trip letter maps, factory locked to the listing id.
 *
 * The contract is docs/factory-trips.md (Brien, 9 Dec 2026, "Sounds good.
 * Build it."). Section numbers below refer to it.
 *
 * Why this file exists
 * --------------------
 * A listing title starts "(G) …" and the letter means a factory. Letters are
 * reused from trip to trip (A is Malani in India, a Chinese factory in China),
 * so reading the letter every time gives the wrong factory the moment the next
 * trip starts. The letter is therefore read ONCE, through the map of the trip
 * running when the app first meets the listing, and the answer is LOCKED onto
 * the TikTok listing id. Everything after that asks "listing id -> factory".
 *
 * Where the truth lives: four tabs of "J&T AWB — Data" (the spreadsheet that
 * already holds the Factories tab):
 *
 *   Factory list     the master list, stable ids F001…           (TikShop writes)
 *   Trips            one row per trip, exactly one Active          (TikShop writes)
 *   Trip letters     each trip's letter -> factory map             (TikShop writes)
 *   Listing factory  the lock ledger, APPEND-ONLY (appendRow)     (TikShop; later the AWB tools)
 *
 * The old "Factories" tab becomes a VIEW of that truth (section 5): the active
 * trip's letters plus every locked listing id in its factory's Listing IDs
 * cell, which tonight's AWB Generator already prefers over the prefix. So
 * every existing reader gets the locked answer without a change.
 *
 * Rules that matter more than the code:
 *  - Reads never write a lock. Locks are appended only on write paths
 *    (listing created/added, order sync, Export by factory, migration, an
 *    import from a hand edit of the view).
 *  - A lock is never switched by a letter. Only Change factory (admin,
 *    logged) appends a manual row; the last manual row wins.
 *  - A letter the active trip does not have is Unassigned, never guessed.
 *  - When the truth cannot be read, everything falls back to exactly the old
 *    Factories-tab behaviour, and no lock is written.
 *  - No new Script Property: the cache is CacheService, the view's fingerprint
 *    is Developer Metadata on the Factories sheet.
 */

var FT_TAB_FACTORIES = 'Factory list';
var FT_TAB_TRIPS = 'Trips';
var FT_TAB_LETTERS = 'Trip letters';
var FT_TAB_LEDGER = 'Listing factory';
var FT_TABS = [FT_TAB_FACTORIES, FT_TAB_TRIPS, FT_TAB_LETTERS, FT_TAB_LEDGER];

/** Header names as written, and the object keys they read into, position for position. */
var FT_HEADERS = {};
FT_HEADERS[FT_TAB_FACTORIES] = ['Factory ID', 'Factory', 'Pickup profile', 'Address', 'Contact', 'Phone', 'Active',
  'Notes', 'Created at', 'Created by'];
FT_HEADERS[FT_TAB_TRIPS] = ['Trip ID', 'Trip', 'Status', 'Activated at', 'Activated by', 'Closed at', 'Created at',
  'Created by', 'Notes', 'History'];
FT_HEADERS[FT_TAB_LETTERS] = ['Trip ID', 'Letter', 'Factory ID', 'Factory', 'Notes'];
FT_HEADERS[FT_TAB_LEDGER] = ['Listing ID', 'Factory ID', 'Factory', 'Trip ID', 'Trip', 'Letter', 'Source',
  'Locked at', 'By', 'Title', 'Note'];

var FT_KEYS = {};
FT_KEYS[FT_TAB_FACTORIES] = ['factory_id', 'name', 'pickup', 'address', 'contact', 'phone', 'active', 'notes',
  'created_at', 'created_by'];
FT_KEYS[FT_TAB_TRIPS] = ['trip_id', 'name', 'status', 'activated_at', 'activated_by', 'closed_at', 'created_at',
  'created_by', 'notes', 'history'];
FT_KEYS[FT_TAB_LETTERS] = ['trip_id', 'letter', 'factory_id', 'factory', 'notes'];
FT_KEYS[FT_TAB_LEDGER] = ['listing_id', 'factory_id', 'factory', 'trip_id', 'trip', 'letter', 'source',
  'locked_at', 'by', 'title', 'note'];

/** Columns a tab cannot be read without. */
var FT_REQUIRED = {};
FT_REQUIRED[FT_TAB_FACTORIES] = ['Factory ID', 'Factory'];
FT_REQUIRED[FT_TAB_TRIPS] = ['Trip ID', 'Trip', 'Status'];
FT_REQUIRED[FT_TAB_LETTERS] = ['Trip ID', 'Letter', 'Factory ID'];
FT_REQUIRED[FT_TAB_LEDGER] = ['Listing ID', 'Factory ID', 'Source'];

/** Id columns: plain text before anything is written, and a number read back there is refused. */
var FT_ID_COLUMNS = {};
FT_ID_COLUMNS[FT_TAB_FACTORIES] = ['Factory ID'];
FT_ID_COLUMNS[FT_TAB_TRIPS] = ['Trip ID'];
FT_ID_COLUMNS[FT_TAB_LETTERS] = ['Trip ID', 'Factory ID'];
FT_ID_COLUMNS[FT_TAB_LEDGER] = ['Listing ID', 'Factory ID', 'Trip ID'];

var FT_TIME_KEYS = { created_at: 1, activated_at: 1, closed_at: 1, locked_at: 1 };

/** Sources of an automatic lock row (2.4). */
var FT_AUTO_SOURCES = { created: 1, added: 1, orders: 1, 'export': 1, migration: 1, sheet: 1, awb: 1 };
var FT_SOURCE_PIN = 'pin';
var FT_SOURCE_MANUAL = 'manual';
/**
 * A clash imported from the Factories sheet (5.3): an id under another factory
 * than its lock. History only: never a lock, whatever its place in the tab
 * (a sorted tab must not turn it into the "first auto row"). ftConflict_ reads it.
 */
var FT_SOURCE_CLASH = 'clash';

var FT_STATUS_ACTIVE = 'Active';
var FT_STATUS_DRAFT = 'Draft';
var FT_STATUS_CLOSED = 'Closed';

/** The parsed truth, chunked under CacheService's 100 KB value cap, ten minutes. */
var FT_CACHE_KEY = 'factrips:v1';
var FT_CACHE_TTL_S = 600;
var FT_CACHE_CHUNK = 90000;
/** This execution's copy. */
var FT_MEMO_ = null;

/** The view's fingerprint, as Developer Metadata on the Factories sheet (5.2). */
var FT_VIEW_SHA_KEY = 'tikshop_factories_view_sha';
var FT_VIEW_AT_KEY = 'tikshop_factories_view_at';
/** A Sheets cell holds 50,000 characters; the Listing IDs cell stops short of it (5.1). */
var FT_CELL_MAX = 49000;
var FT_VIEW_NOTE_TRIP = ' · kept by TikShop, edit in the app';
/** listingFactories and lockListings take at most this many ids. */
var FT_IDS_MAX = 200;
/** The migration's trip (section 6). */
var FT_MIGRATION_TRIP = 'India Dec 2026';
/** Conflicts are logged at most once per (listing, letter) per this long (CacheService's maximum). */
var FT_CONFLICT_LOG_S = 21600;
/**
 * What the view was last written FOR (5.3): the trip whose letters it holds,
 * and its letter rows as written (prefix, factory, pickup, active). A foreign
 * edit is diffed against these rows, never against today's truth, so a save
 * from an AWB page loaded before a trip switch cannot pour the old trip's
 * letters into the new one.
 */
var FT_VIEW_TRIP_KEY = 'tikshop_factories_view_trip';
var FT_VIEW_ROWS_KEY = 'tikshop_factories_view_rows';
/** Letter changes seen on the sheet that wait for an admin (never applied by themselves). */
var FT_VIEW_PENDING_KEY = 'tikshop_factories_view_pending';
var FT_PENDING_MAX = 30;
/** Developer metadata is small (30,000 characters per sheet, LIMITS.md): a bigger rows record is not stored. */
var FT_META_MAX = 20000;
/** The view's row for pinned listings that resolve to no factory: old readers then say Unassigned too. */
var FT_VIEW_UNASSIGNED_NOTE = 'Pinned to a trip without their letter · check in TikShop';
/**
 * The old FactoryNames tab (Key, Name) of the same spreadsheet. Tonight's AWB
 * Generator and Scheduler still read it for a letter the Factories tab lacks
 * (picker.js index(rows, legacyNames)), so the migration ports it and the
 * view shadows every key the active trip does not have.
 */
var FT_TAB_LEGACY_NAMES = 'FactoryNames';
var FT_VIEW_LEGACY_NOTE = 'Old FactoryNames letter, not on the active trip · kept by TikShop';

// ─── Parsing (pure) ───────────────────────────────────────────────────────

function ftText_(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

/** Names compare case-insensitively with spaces collapsed (2.1). */
function ftNameKey_(name) {
  return ftText_(name).toLowerCase();
}

/** A letter as stored: 1–4 letters A–Z, upper case, no brackets. '' when it is not one. */
function ftLetter_(v) {
  var s = String(v == null ? '' : v).replace(/[()\s]/g, '').toUpperCase();
  return /^[A-Z]{1,4}$/.test(s) ? s : '';
}

/**
 * One tab's values (header row first) as objects, by header NAME. Answers
 * { ok, rows, warnings, head, why }. A number in an id column has lost
 * digits: the row is reported and ignored, as the Factories reader does.
 */
function ftParseTab_(tab, values) {
  var names = FT_HEADERS[tab];
  var keys = FT_KEYS[tab];
  var rawHead = (values && values[0] ? values[0] : []).map(function (h) { return String(h == null ? '' : h).trim(); });
  var head = rawHead.map(function (h) { return h.toLowerCase(); });
  var cols = names.map(function (n) { return head.indexOf(n.toLowerCase()); });
  var missing = FT_REQUIRED[tab].filter(function (n) { return head.indexOf(n.toLowerCase()) < 0; });
  if (missing.length) {
    return { ok: false, why: 'the ' + tab + ' tab has no ' + missing.join(', ') + ' column', rows: [], warnings: [], head: rawHead };
  }
  var idCols = FT_ID_COLUMNS[tab];
  var rows = [];
  var warnings = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i] || [];
    var blank = true;
    for (var c = 0; c < cols.length; c++) {
      if (cols[c] >= 0 && String(r[cols[c]] == null ? '' : r[cols[c]]).trim() !== '') { blank = false; break; }
    }
    if (blank) continue;
    var o = { _row: i + 1 };
    var bad = '';
    for (var j = 0; j < keys.length; j++) {
      var v = cols[j] < 0 ? '' : r[cols[j]];
      if (idCols.indexOf(names[j]) >= 0 && typeof v === 'number') {
        bad = names[j] + ' holds a number (' + v + '), which has lost digits';
      }
      o[keys[j]] = FT_TIME_KEYS[keys[j]] ? isoOf_(v) : ftText_(v);
    }
    if (bad) {
      warnings.push(tab + ' row ' + (i + 1) + ': ' + bad + '. Format the column as plain text and type it again.');
      continue;
    }
    rows.push(o);
  }
  return { ok: true, rows: rows, warnings: warnings, head: rawHead };
}

/** The four parsed tabs as one truth, with every hand-edit problem reported rather than guessed. */
function ftTruthFrom_(parsed) {
  var warnings = [];
  FT_TABS.forEach(function (t) { warnings = warnings.concat(parsed[t].warnings || []); });
  var factories = [];
  var seenF = {};
  parsed[FT_TAB_FACTORIES].rows.forEach(function (o) {
    if (!o.factory_id || !o.name) return;
    if (seenF[o.factory_id]) { warnings.push('Factory list: ' + o.factory_id + ' twice; the first row is used.'); return; }
    seenF[o.factory_id] = 1;
    o.active = factoryActive_(o.active);
    factories.push(o);
  });
  var trips = [];
  var seenT = {};
  parsed[FT_TAB_TRIPS].rows.forEach(function (o) {
    if (!o.trip_id || !o.name) return;
    if (seenT[o.trip_id]) { warnings.push('Trips: ' + o.trip_id + ' twice; the first row is used.'); return; }
    seenT[o.trip_id] = 1;
    var s = o.status.toLowerCase();
    o.status = s === 'active' ? FT_STATUS_ACTIVE : s === 'closed' ? FT_STATUS_CLOSED : FT_STATUS_DRAFT;
    trips.push(o);
  });
  var letters = [];
  var seenL = {};
  parsed[FT_TAB_LETTERS].rows.forEach(function (o) {
    var letter = ftLetter_(o.letter);
    if (!o.trip_id || !o.factory_id) return;
    if (!letter) { warnings.push('Trip letters row ' + o._row + ': "' + o.letter + '" is not 1-4 letters; ignored.'); return; }
    var k = o.trip_id + '|' + letter;
    if (seenL[k]) { warnings.push('Trip letters: ' + letter + ' twice on ' + o.trip_id + '; the first row is used.'); return; }
    seenL[k] = 1;
    o.letter = letter;
    letters.push(o);
  });
  var ledger = [];
  parsed[FT_TAB_LEDGER].rows.forEach(function (o) {
    o.listing_id = String(o.listing_id).replace(/[^0-9]/g, '');
    if (!o.listing_id) return;
    o.source = String(o.source || '').toLowerCase();
    o.letter = ftLetter_(o.letter);
    ledger.push(o);
  });
  return {
    factories: factories, trips: trips, letters: letters, ledger: ledger, warnings: warnings,
    heads: {
      'Factory list': parsed[FT_TAB_FACTORIES].head, Trips: parsed[FT_TAB_TRIPS].head,
      'Trip letters': parsed[FT_TAB_LETTERS].head, 'Listing factory': parsed[FT_TAB_LEDGER].head
    }
  };
}

/** An empty truth, for a migration that starts from nothing. */
function ftEmptyTruth_() {
  var heads = {};
  FT_TABS.forEach(function (t) { heads[t] = FT_HEADERS[t].slice(); });
  return { factories: [], trips: [], letters: [], ledger: [], warnings: [], heads: heads };
}

/**
 * The truth with its lookups: factories and trips by id, each trip's letter
 * map, the ledger by listing, and the active trip (2.2: none -> null, more
 * than one -> the latest activated, with a warning; maps are never merged).
 */
function ftIndex_(truth) {
  var ix = { truth: truth, factoryById: {}, factoryByName: {}, tripById: {}, tripByName: {}, maps: {}, letterRows: {},
    byListing: {}, activeTrip: null, warnings: (truth.warnings || []).slice() };
  truth.factories.forEach(function (f) { ix.factoryById[f.factory_id] = f; ix.factoryByName[ftNameKey_(f.name)] = f; });
  truth.trips.forEach(function (t) { ix.tripById[t.trip_id] = t; ix.tripByName[ftNameKey_(t.name)] = t; ix.maps[t.trip_id] = {}; ix.letterRows[t.trip_id] = []; });
  truth.letters.forEach(function (l) {
    if (!ix.maps[l.trip_id]) { ix.maps[l.trip_id] = {}; ix.letterRows[l.trip_id] = []; }
    ix.maps[l.trip_id][l.letter] = l.factory_id;
    ix.letterRows[l.trip_id].push(l);
  });
  truth.ledger.forEach(function (r) { (ix.byListing[r.listing_id] = ix.byListing[r.listing_id] || []).push(r); });
  var active = truth.trips.filter(function (t) { return t.status === FT_STATUS_ACTIVE; });
  if (active.length > 1) {
    active.sort(function (a, b) { return String(b.activated_at).localeCompare(String(a.activated_at)); });
    ix.warnings.push('More than one trip is Active (' + active.map(function (t) { return t.name; }).join(', ') +
      '); using ' + active[0].name + ', the latest activated.');
  }
  if (!active.length && truth.trips.length) ix.warnings.push('No trip is Active: every unlocked letter is Unassigned.');
  ix.activeTrip = active[0] || null;
  return ix;
}

function ftFactoryName_(ix, factoryId, fallback) {
  var f = ix.factoryById[factoryId];
  return f ? f.name : (fallback || factoryId || '');
}

function ftTripName_(ix, tripId, fallback) {
  var t = ix.tripById[tripId];
  return t ? t.name : (fallback || tripId || '');
}

/**
 * The rule every reader implements (2.4), over one listing's ledger rows in
 * sheet order: the LAST manual row wins; else the FIRST auto row; else the
 * FIRST pin fixes which trip's map is used; else unlocked.
 * Answers { state: 'manual'|'locked'|'pinned'|'unlocked', row, pin }.
 */
function effectiveLockOf_(rows) {
  var manual = null;
  var auto = null;
  var pin = null;
  (rows || []).forEach(function (r) {
    var src = String(r.source || '').toLowerCase();
    if (src === FT_SOURCE_MANUAL) {
      if (r.factory_id) manual = r;
    } else if (src === FT_SOURCE_PIN || !r.factory_id) {
      if (src === FT_SOURCE_PIN && !pin && r.trip_id) pin = r;
    } else if (!auto && FT_AUTO_SOURCES[src] && !ftIsClashRow_(r)) {
      // Only the auto sources of 2.4 lock: a clash row, or a source typed by hand, never does.
      auto = r;
    }
  });
  if (manual) return { state: 'manual', row: manual, pin: pin };
  if (auto) return { state: 'locked', row: auto, pin: pin };
  if (pin) return { state: 'pinned', row: pin, pin: pin };
  return { state: 'unlocked', row: null, pin: null };
}

/** A clash row: source `clash`, or (as first written) `sheet` with a Note starting "clash". */
function ftIsClashRow_(r) {
  var src = String(r.source || '').toLowerCase();
  return src === FT_SOURCE_CLASH || (src === 'sheet' && /^clash/i.test(ftText_(r.note)));
}

/** effectiveLockOf_ for one listing of a whole ledger (the spec's effectiveLock_). */
function effectiveLock_(ledger, listingId) {
  var id = String(listingId == null ? '' : listingId);
  return effectiveLockOf_((ledger || []).filter(function (r) { return String(r.listing_id) === id; }));
}

/**
 * A title's letter as the AWB tools read it (delivery-scheduler picker.js
 * titlePrefix): "(G) …", else the old "G: …" form. Letters only: a token with
 * a digit can never be a trip letter, so it is no letter here.
 */
function ftTitleLetter_(title) {
  var l = titlePrefix_(title);
  if (l) return l;
  var m = /^\s*([A-Za-z]{1,4})\s*:/.exec(String(title == null ? '' : title));
  return m ? m[1].toUpperCase() : '';
}

/** Letters of a pick code or seller SKU (picker.js codeLetters): G12 -> G, OA3 -> OA. '' otherwise. */
function ftCodeLetters_(code) {
  var m = /^\s*([A-Za-z]{1,4})\d/.exec(String(code == null ? '' : code));
  return m ? m[1].toUpperCase() : '';
}

/** The first title of the list that starts with a letter: { letter, title }. */
function ftLetterOf_(titles) {
  var list = Array.isArray(titles) ? titles : [titles];
  for (var i = 0; i < list.length; i++) {
    var l = ftTitleLetter_(list[i]);
    if (l) return { letter: l, title: String(list[i]) };
  }
  return { letter: '', title: String(list[0] || '') };
}

/**
 * A conflict (3.4), computed at read time and never stored: the title's
 * current letter, read through the LOCK's trip map, names another factory.
 * Not for a manual lock (the deliberate answer). A clash imported from a hand
 * edit of the view (5.3) is a conflict too, until a manual row follows it.
 */
function ftConflict_(ix, eff, rows, currentTitle) {
  if (eff.state !== 'locked' && eff.state !== 'manual') return null;
  var lock = eff.row;
  var lastManualAt = -1;
  (rows || []).forEach(function (r, i) { if (r.source === FT_SOURCE_MANUAL && r.factory_id) lastManualAt = i; });
  for (var i = (rows || []).length - 1; i > lastManualAt; i--) {
    var r = rows[i];
    if (ftIsClashRow_(r) && r.factory_id && r.factory_id !== lock.factory_id) {
      return { letter: '', says_factory_id: r.factory_id, says_factory: ftFactoryName_(ix, r.factory_id, r.factory), source: 'sheet_edit' };
    }
  }
  if (eff.state === 'manual') return null;
  var letter = ftTitleLetter_(currentTitle);
  if (!letter) return null;
  var said = (ix.maps[lock.trip_id] || {})[letter];
  if (!said || said === lock.factory_id) return null;
  return { letter: letter, says_factory_id: said, says_factory: ftFactoryName_(ix, said), source: 'title' };
}

/**
 * Which factory a listing is for, read only (3.2, 3.3). `titles` is
 * { order: the order line's name, current: the Listings tab's title }.
 * Answers the spec's shape plus `via` and `unassigned_reason`.
 */
function ftResolve_(ix, listingId, titles) {
  var id = String(listingId == null ? '' : listingId);
  var t = titles || {};
  var rows = ix.byListing[id] || [];
  var eff = effectiveLockOf_(rows);
  var out = {
    listing_id: id, state: eff.state, factory_id: '', factory: UNASSIGNED_FACTORY, trip_id: '', trip: '',
    letter: '', source: '', locked_at: '', by: '', via: '', unassigned_reason: '', conflict: null
  };
  if (eff.state === 'locked' || eff.state === 'manual') {
    var r = eff.row;
    out.factory_id = r.factory_id;
    out.factory = ftFactoryName_(ix, r.factory_id, r.factory);
    out.trip_id = r.trip_id;
    out.trip = ftTripName_(ix, r.trip_id, r.trip);
    out.letter = r.letter || '';
    out.source = r.source;
    out.locked_at = r.locked_at;
    out.by = r.by;
    out.via = eff.state === 'manual' ? 'manual' : 'lock';
    out.conflict = ftConflict_(ix, eff, rows, t.current || t.order || '');
    return out;
  }
  var found = ftLetterOf_([t.order, t.current]);
  out.letter = found.letter;
  if (eff.state === 'pinned') {
    var pinTrip = eff.pin.trip_id;
    out.trip_id = pinTrip;
    out.trip = ftTripName_(ix, pinTrip, eff.pin.trip);
    out.source = FT_SOURCE_PIN;
    out.locked_at = eff.pin.locked_at;
    out.by = eff.pin.by;
    var pf = found.letter ? (ix.maps[pinTrip] || {})[found.letter] : '';
    if (pf) {
      out.factory_id = pf;
      out.factory = ftFactoryName_(ix, pf);
      out.via = 'pinned';
    } else {
      out.unassigned_reason = found.letter ? 'letter_not_in_trip:' + found.letter + '@' + out.trip : 'no_letter';
    }
    return out;
  }
  if (!found.letter) { out.unassigned_reason = 'no_letter'; return out; }
  if (!ix.activeTrip) { out.unassigned_reason = 'no_active_trip'; return out; }
  out.trip_id = ix.activeTrip.trip_id;
  out.trip = ix.activeTrip.name;
  var af = (ix.maps[ix.activeTrip.trip_id] || {})[found.letter];
  if (af) {
    out.factory_id = af;
    out.factory = ftFactoryName_(ix, af);
    out.via = 'provisional';
  } else {
    out.unassigned_reason = 'letter_not_in_trip:' + found.letter + '@' + ix.activeTrip.name;
  }
  return out;
}

/**
 * What a write path does for one listing (3.1), pure. Answers
 * { outcome, row } where outcome is 'locked' or 'pinned' (row to append), or
 * 'already', 'no_letter', 'no_active_trip', 'waiting' (pinned, its trip still
 * lacks the letter) with no row. `tripOverride` reads through another trip's
 * map (the switch's "lock them to the old trip first").
 */
function ftDecide_(ix, listingId, title, source, by, tripOverride, codeLetter) {
  var id = String(listingId == null ? '' : listingId);
  var eff = effectiveLockOf_(ix.byListing[id] || []);
  if (eff.state === 'locked' || eff.state === 'manual') return { outcome: 'already' };
  // The title's letter; else, as the AWB tools do, the pick code's letters.
  var letter = ftTitleLetter_(title) || ftLetter_(codeLetter || '');
  if (!letter) return { outcome: 'no_letter' };
  var now = new Date().toISOString();
  var base = function (tripId, factoryId, src) {
    return {
      listing_id: id, factory_id: factoryId, factory: factoryId ? ftFactoryName_(ix, factoryId) : '',
      trip_id: tripId, trip: ftTripName_(ix, tripId), letter: letter, source: src, locked_at: now,
      by: String(by || 'system'), title: String(title || '').slice(0, 300), note: ''
    };
  };
  if (eff.state === 'pinned') {
    var pinTrip = eff.pin.trip_id;
    var pf = (ix.maps[pinTrip] || {})[letter];
    return pf ? { outcome: 'locked', row: base(pinTrip, pf, source) } : { outcome: 'waiting' };
  }
  var trip = tripOverride || ix.activeTrip;
  if (!trip) return { outcome: 'no_active_trip' };
  var f = (ix.maps[trip.trip_id] || {})[letter];
  if (f) return { outcome: 'locked', row: base(trip.trip_id, f, source) };
  return { outcome: 'pinned', row: base(trip.trip_id, '', FT_SOURCE_PIN) };
}

/**
 * Every window in which a trip was Active: its past windows (the History
 * column, "from>to; …", appended each time it is closed) and the current one
 * (Activated at to Closed at, or open while Active). ISO strings throughout.
 */
function ftTripWindows_(ix) {
  var out = [];
  ix.truth.trips.forEach(function (t) {
    String(t.history || '').split(';').forEach(function (w) {
      var p = w.split('>');
      if (p.length === 2 && p[0].trim()) out.push({ trip: t, from: p[0].trim(), to: p[1].trim() });
    });
    if (t.activated_at) {
      out.push({ trip: t, from: t.activated_at, to: t.status === FT_STATUS_ACTIVE ? '' : (t.closed_at || '') });
    }
  });
  return out;
}

/**
 * The trip that was Active at `epochS` (seconds, as Order Items' created_epoch):
 * the window holding it, latest start first; before every window, the trip
 * activated first (orders older than the first trip belong to it). Null when
 * the time is unknown or falls in no window: the caller uses the active trip.
 */
function ftTripAt_(ix, epochS) {
  var t = Number(epochS || 0);
  if (!(t > 0)) return null;
  var iso = new Date(t * 1000).toISOString();
  var wins = ftTripWindows_(ix);
  if (!wins.length) return null;
  var best = null;
  var first = null;
  wins.forEach(function (w) {
    if (!first || w.from < first.from) first = w;
    if (w.from <= iso && (!w.to || iso < w.to) && (!best || w.from > best.from)) best = w;
  });
  if (best) return best.trip;
  if (iso < first.from) return first.trip;
  return null;
}

/** Add an appended row to the in-memory index, so the next decision of the same pass sees it. */
function ftIndexAppend_(ix, row) {
  ix.truth.ledger.push(row);
  (ix.byListing[row.listing_id] = ix.byListing[row.listing_id] || []).push(row);
}

// ─── The Factories view (section 5), pure ─────────────────────────────────

/** Ids joined ", " in cells of at most FT_CELL_MAX characters. */
function ftChunkIds_(ids) {
  var cells = [];
  var cur = '';
  ids.forEach(function (id) {
    var next = cur ? cur + ', ' + id : id;
    if (next.length > FT_CELL_MAX && cur) { cells.push(cur); cur = id; } else cur = next;
  });
  if (cur || !cells.length) cells.push(cur);
  return cells;
}

/**
 * Every listing with a ledger row, by the factory the view gives it, in
 * ledger order: a lock's factory; a pin whose trip now has its letter, that
 * factory (the next write path locks it there); any other pin under
 * `unassigned`, so old readers say Unassigned for it too instead of reading
 * its letter through the active trip's letters.
 */
function ftLockedByFactory_(ix) {
  var out = {};
  var order = [];
  var seen = {};
  var unassigned = [];
  ix.truth.ledger.forEach(function (r) {
    if (seen[r.listing_id]) return;
    seen[r.listing_id] = 1;
    var eff = effectiveLockOf_(ix.byListing[r.listing_id]);
    var fid = '';
    if (eff.state === 'locked' || eff.state === 'manual') fid = eff.row.factory_id;
    else if (eff.state === 'pinned') {
      fid = eff.pin.letter ? ((ix.maps[eff.pin.trip_id] || {})[eff.pin.letter] || '') : '';
      if (!fid) { unassigned.push(r.listing_id); return; }
    } else return;
    if (!out[fid]) { out[fid] = []; order.push(fid); }
    out[fid].push(r.listing_id);
  });
  return { byFactory: out, order: order, unassigned: unassigned };
}

/**
 * The view's rows, six columns each (Prefix, Factory, Listing IDs, Pickup
 * profile, Active, Notes), exactly as section 5.1 lays them out.
 */
function ftViewRows_(ix) {
  var rows = [];
  var locked = ftLockedByFactory_(ix);
  var trip = ix.activeTrip;
  var done = {};
  var pickupOf = function (fid) { var f = ix.factoryById[fid]; return f ? f.pickup : ''; };
  var emit = function (prefix, fid, note, withIds) {
    var name = ftFactoryName_(ix, fid);
    var cells = withIds ? ftChunkIds_(locked.byFactory[fid] || []) : [''];
    rows.push([prefix, name, cells[0], pickupOf(fid), 'Yes', note]);
    for (var i = 1; i < cells.length; i++) rows.push(['', name, cells[i], pickupOf(fid), 'Yes', 'continued']);
  };
  if (trip) {
    (ix.letterRows[trip.trip_id] || []).forEach(function (l) {
      var first = !done[l.factory_id];
      done[l.factory_id] = 1;
      emit(l.letter, l.factory_id, 'Trip ' + trip.name + FT_VIEW_NOTE_TRIP, first);
    });
  }
  var ordered = ix.truth.factories.map(function (f) { return f.factory_id; })
    .concat(locked.order.filter(function (fid) { return !ix.factoryById[fid]; }));
  ordered.forEach(function (fid) {
    if (done[fid] || !(locked.byFactory[fid] || []).length) return;
    done[fid] = 1;
    emit('', fid, 'Locked listings only (not on trip ' + (trip ? trip.name : 'any active trip') + ')', true);
  });
  // Pinned listings without a factory: old readers prefer Listing IDs over
  // the letter, so on this row they say Unassigned, as TikShop does, instead
  // of reading the letter through the active trip's letters.
  var un = ftChunkIds_(locked.unassigned);
  if (locked.unassigned.length) {
    un.forEach(function (cell, i) {
      rows.push(['', UNASSIGNED_FACTORY, cell, '', 'Yes', i ? 'continued' : FT_VIEW_UNASSIGNED_NOTE]);
    });
  }
  // Old readers fall back to the FactoryNames tab for a letter the view lacks:
  // a key the active trip does not have gets an Unassigned row, so they say
  // Unassigned too instead of reading another trip's factory through it.
  var map = trip ? (ix.maps[trip.trip_id] || {}) : {};
  var shadowed = {};
  Object.keys(ix.legacyNames || {}).forEach(function (k) {
    var key = String(k).replace(/[()\s]/g, '').toUpperCase();
    if (!/^[A-Z]{1,4}$/.test(key) || !ftText_(ix.legacyNames[k]) || map[key] || shadowed[key]) return;
    shadowed[key] = 1;
    rows.push([key, UNASSIGNED_FACTORY, '', '', 'Yes', FT_VIEW_LEGACY_NOTE]);
  });
  return rows;
}

/**
 * The FactoryNames tab as the AWB tools load it ({ Key: Name }, row 2 on).
 * Never throws: {} when the tab is absent or unreadable.
 */
function ftReadLegacyNames_(ss) {
  var out = {};
  try {
    var sh = ss.getSheetByName(FT_TAB_LEGACY_NAMES);
    if (!sh || sh.getLastRow() < 2) return out;
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
      var k = String(r[0] == null ? '' : r[0]).trim();
      if (k) out[k] = String(r[1] == null ? '' : r[1]).trim();
    });
  } catch (e) { /* no fallback names */ }
  return out;
}

/** Six-column values as compared: cells as trimmed text, trailing blank rows dropped. */
function ftNormalView_(values) {
  var rows = (values || []).map(function (r) {
    return [0, 1, 2, 3, 4, 5].map(function (i) { return String(r[i] == null ? '' : r[i]).trim(); });
  });
  while (rows.length && rows[rows.length - 1].join('') === '') rows.pop();
  return rows;
}

function ftViewFingerprint_(values) {
  return textSha256_(JSON.stringify(ftNormalView_(values)));
}

/**
 * The AWB tools' reader, ported line for line from delivery-scheduler
 * shared-ui/factory-picker/picker.js (index, titlePrefix, codeLetters,
 * resolve) as built for tonight's AWB Generator. That reader — not TikShop's
 * own titlePrefix_/resolveFactory_ — is what the view must satisfy: it also
 * reads the old "G: …" form and the pick code's letters (G12 -> G), and only
 * ids of 10 digits or more. `legacyNames` is the FactoryNames tab ({ Key:
 * Name }): as the AWB Generator's legacyNames() + index() do, a key counts
 * only where the view has no such prefix, its spelling taken from a
 * Factories row of the same name.
 */
function ftPickerIndex_(values, legacyNames) {
  var parsed = factoryRowsFromValues_([FACTORIES_HEADERS].concat(values)).rows;
  var ix = { byPrefix: {}, byId: {} };
  parsed.forEach(function (r) {
    if (!r.active || !r.factory) return;
    var prefix = String(r.prefix || '').replace(/[()\s]/g, '').toUpperCase();
    if (prefix && !ix.byPrefix[prefix]) ix.byPrefix[prefix] = r.factory;
    (r.listing_ids || []).forEach(function (id) {
      if (String(id).length >= 10 && !ix.byId[id]) ix.byId[id] = r.factory;
    });
  });
  Object.keys(legacyNames || {}).forEach(function (k) {
    var key = String(k).replace(/[()\s]/g, '').toUpperCase();
    var n = String(legacyNames[k] == null ? '' : legacyNames[k]);
    var hit = parsed.filter(function (r) { return ftNameKey_(r.factory) === ftNameKey_(n); })[0];
    var name = (hit ? hit.factory : n).trim();
    if (!/^[A-Z]{1,4}$/.test(key) || !name || ix.byPrefix[key]) return;
    ix.byPrefix[key] = name;
  });
  return ix;
}

function ftPickerTitlePrefix_(title) {
  var s = String(title == null ? '' : title);
  var m = /^\s*\(\s*([A-Za-z]{1,4})\s*\)/.exec(s) || /^\s*([A-Za-z0-9]{1,4})\s*:/.exec(s);
  return m ? m[1].toUpperCase() : '';
}

/** it: { listingId, product, code, sku } -> { factory, prefix, via: 'listing'|'title'|'code'|'' } */
function ftPickerResolve_(it, ix) {
  var id = String(it.listingId == null ? '' : it.listingId).trim();
  var tp = ftPickerTitlePrefix_(it.product);
  var cl = ftCodeLetters_(it.code) || ftCodeLetters_(it.sku) || ftLetter_(it.codeLetter || '');
  if (id && ix.byId[id]) return { factory: ix.byId[id], prefix: tp || cl, via: 'listing' };
  if (tp && ix.byPrefix[tp]) return { factory: ix.byPrefix[tp], prefix: tp, via: 'title' };
  if (cl && ix.byPrefix[cl]) return { factory: ix.byPrefix[cl], prefix: cl, via: 'code' };
  return { factory: UNASSIGNED_FACTORY, prefix: tp || cl, via: '' };
}

/**
 * The AWB tools' reader on a view (section 6 step 8, and every rewrite check):
 * for EVERY candidate — locked, pinned and unlocked alike — the picker's
 * answer must equal TikShop's. `items` are { listing_id, title (as sold),
 * current, code, sku }. Answers the ones that differ.
 */
function ftVerifyView_(ix, viewRows, items) {
  var pix = ftPickerIndex_(viewRows, ix.legacyNames);
  var bad = [];
  (items || []).forEach(function (raw) {
    var it = typeof raw === 'string' ? { listing_id: raw } : raw;
    var id = String(it.listing_id || '');
    if (!id) return;
    var want = ftResolve_(ix, id, { order: it.title || '', current: it.current || '' }).factory;
    var got = ftPickerResolve_({ listingId: id, product: it.title || it.current || '', code: it.code, sku: it.sku, codeLetter: it.codeLetter }, pix);
    if (got.factory !== want) bad.push({ listing_id: id, lock: want, old_reader: got.factory, via: got.via });
  });
  return bad;
}

// ─── Sheet layer ──────────────────────────────────────────────────────────

function ftOpen_() {
  return SpreadsheetApp.openById(factoriesSheetId_());
}

/**
 * Reads the four tabs fresh. Never throws for a missing tab. Answers
 * { ok, truth, why, state } where state is:
 *   'ok'          all four parsed and a trip exists;
 *   'no_trip'     all four parsed, no trip yet (truth given: a migration may build on it);
 *   'absent'      no truth tab at all (before the first migration);
 *   'missing_tab' some tabs missing, the others parsed (truth given, the missing ones empty);
 *   'unreadable'  a tab that EXISTS could not be parsed (a header renamed by hand).
 *                 Nothing may be written over it: a rewrite from an empty
 *                 truth would hand out F001… again and re-map sold listings.
 */
function ftReadTruth_(ss) {
  var parsed = {};
  var missing = [];
  var bad = [];
  FT_TABS.forEach(function (tab) {
    var sh = ss.getSheetByName(tab);
    if (!sh) { missing.push(tab); return; }
    var p = ftParseTab_(tab, sh.getDataRange().getValues());
    if (!p.ok) bad.push(p.why);
    parsed[tab] = p;
  });
  if (bad.length) return { ok: false, state: 'unreadable', why: bad.join('; ') };
  if (missing.length === FT_TABS.length) return { ok: false, state: 'absent', why: 'no factory trip tabs yet (the migration has not run)' };
  var empty = ftEmptyTruth_();
  missing.forEach(function (tab) { parsed[tab] = { ok: true, rows: [], warnings: [], head: empty.heads[tab] }; });
  var truth = ftTruthFrom_(parsed);
  if (missing.length) return { ok: false, state: 'missing_tab', why: 'no ' + missing.join(', ') + ' tab', truth: truth };
  if (!truth.trips.length) return { ok: false, state: 'no_trip', why: 'no trip yet (the migration has not run)', truth: truth };
  return { ok: true, state: 'ok', truth: truth };
}

/**
 * Id columns of rows [fromRow, fromRow + n) as plain text BEFORE values land
 * there, growing the tab first when those rows are past its last one. A new
 * tab formats only its first 1000 rows, and a 19-digit id written into a
 * number cell keeps 15 digits and matches nothing.
 */
function ftEnsureIdRows_(sh, tab, head, fromRow, n) {
  if (!(n > 0)) return;
  var need = fromRow + n - 1;
  try {
    var max = sh.getMaxRows();
    if (need > max) sh.insertRowsAfter(max, need - max);
  } catch (e) { /* appendRow still grows the tab */ }
  var lower = head.map(function (h) { return String(h).trim().toLowerCase(); });
  FT_ID_COLUMNS[tab].forEach(function (name) {
    var c = lower.indexOf(name.toLowerCase());
    if (c < 0) return;
    try { sh.getRange(fromRow, c + 1, n, 1).setNumberFormat('@'); } catch (e) { /* reported by the reader */ }
  });
}

/** Creates any missing truth tab: headers bold and frozen, id columns plain text before any value. */
function ftEnsureTabs_(ss) {
  var created = [];
  FT_TABS.forEach(function (tab) {
    if (ss.getSheetByName(tab)) return;
    var sh;
    try { sh = ss.insertSheet(tab); } catch (e) {
      sh = ss.getSheetByName(tab);
      if (sh) return;
      throw e;
    }
    var head = FT_HEADERS[tab];
    FT_ID_COLUMNS[tab].forEach(function (name) {
      try { sh.getRange(1, head.indexOf(name) + 1, sh.getMaxRows(), 1).setNumberFormat('@'); } catch (e) { /* cosmetic */ }
    });
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    try { sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); sh.setFrozenRows(1); } catch (e) { /* cosmetic */ }
    created.push(tab);
  });
  return created;
}

/** The tab's header, with any of our columns that are missing appended to it. */
function ftHeadOf_(sh, tab) {
  var lastCol = Math.max(1, sh.getLastColumn ? sh.getLastColumn() : FT_HEADERS[tab].length);
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h == null ? '' : h).trim(); });
  var lower = head.map(function (h) { return h.toLowerCase(); });
  var added = false;
  FT_HEADERS[tab].forEach(function (n) {
    if (lower.indexOf(n.toLowerCase()) >= 0) return;
    // A missing column goes after the last named one, never past blank ones.
    while (!added && head.length && head[head.length - 1] === '') { head.pop(); lower.pop(); }
    head.push(n);
    lower.push(n.toLowerCase());
    added = true;
  });
  if (added) sh.getRange(1, 1, 1, head.length).setValues([head]);
  return head;
}

/**
 * Free text as Sheets keeps it: setValues and appendRow parse a string the way
 * typing does, so a factory phone "+86 138 …" or a note "-2 cartons" became a
 * #ERROR! formula, and "0086…" a number without its zeros. A leading
 * apostrophe makes the cell text; Sheets does not return it on read.
 */
function ftSheetText_(v) {
  if (typeof v !== 'string' || !v) return v;
  return /^[=+\-@']/.test(v) || /^[\d\s.,()]+$/.test(v) ? "'" + v : v;
}

/** One object as a row in the tab's own column order. */
function ftRowFor_(tab, head, obj) {
  var names = FT_HEADERS[tab];
  var keys = FT_KEYS[tab];
  var lower = head.map(function (h) { return String(h).trim().toLowerCase(); });
  var row = head.map(function () { return ''; });
  names.forEach(function (n, j) {
    var at = lower.indexOf(n.toLowerCase());
    if (at < 0) return;
    var v = obj[keys[j]];
    if (keys[j] === 'active') v = v === false ? 'No' : 'Yes';
    else if (FT_ID_COLUMNS[tab].indexOf(n) < 0 && !FT_TIME_KEYS[keys[j]]) v = ftSheetText_(v);
    row[at] = v == null ? '' : v;
  });
  return row;
}

/**
 * The ledger's only write: ONE appendRow per row, atomic (section 4). Never
 * setValues at getLastRow()+1, never an edit or delete.
 */
function ftAppendLedger_(ss, rows) {
  if (!rows.length) return 0;
  var sh = ss.getSheetByName(FT_TAB_LEDGER);
  var head = ftHeadOf_(sh, FT_TAB_LEDGER);
  // Room for another project's rows landing meanwhile, too.
  ftEnsureIdRows_(sh, FT_TAB_LEDGER, head, sh.getLastRow() + 1, rows.length + 20);
  rows.forEach(function (r) { sh.appendRow(ftRowFor_(FT_TAB_LEDGER, head, r)); });
  return rows.length;
}

/**
 * A TikShop-owned tab rewritten whole (Factory list, Trips, Trip letters):
 * one setValues over the old rows and the new, so a reader never sees it
 * empty; columns a person added keep their cells.
 */
function ftRewriteTab_(ss, tab, objs) {
  var sh = ss.getSheetByName(tab);
  var head = ftHeadOf_(sh, tab);
  var prevLast = sh.getLastRow();
  var height = Math.max(objs.length, prevLast - 1);
  if (height <= 0) return;
  ftEnsureIdRows_(sh, tab, head, 2, height);
  var old = prevLast > 1 ? sh.getRange(2, 1, prevLast - 1, head.length).getValues() : [];
  var lower = head.map(function (h) { return h.toLowerCase(); });
  var ours = FT_HEADERS[tab].map(function (n) { return lower.indexOf(n.toLowerCase()); });
  var out = [];
  for (var i = 0; i < height; i++) {
    var base = (old[i] || head.map(function () { return ''; })).slice();
    while (base.length < head.length) base.push('');
    var row = objs[i] ? ftRowFor_(tab, head, objs[i]) : head.map(function () { return ''; });
    ours.forEach(function (c) { if (c >= 0) base[c] = row[c]; });
    out.push(base);
  }
  sh.getRange(2, 1, height, head.length).setValues(out);
}

/** Next stable id: prefix + (highest number + 1), zero-padded to 3. Never reused. */
function ftNextId_(prefix, rows, key) {
  var max = 0;
  rows.forEach(function (r) {
    var m = new RegExp('^' + prefix + '(\\d+)$').exec(String(r[key] || ''));
    if (m) max = Math.max(max, Number(m[1]));
  });
  var n = String(max + 1);
  while (n.length < 3) n = '0' + n;
  return prefix + n;
}

/** A factory by name, created (in memory) when new. The caller writes the Factory list. */
function ftFactoryForName_(ix, name, actor, created) {
  var key = ftNameKey_(name);
  // "Unassigned" is the view's row for pinned listings, never a factory.
  if (!key || key === ftNameKey_(UNASSIGNED_FACTORY)) return null;
  var f = ix.factoryByName[key];
  if (f) return f;
  f = {
    factory_id: ftNextId_('F', ix.truth.factories, 'factory_id'), name: ftText_(name), pickup: '', address: '',
    contact: '', phone: '', active: true, notes: '', created_at: new Date().toISOString(), created_by: String(actor || 'system')
  };
  ix.truth.factories.push(f);
  ix.factoryById[f.factory_id] = f;
  ix.factoryByName[key] = f;
  if (created) created.push(f.name);
  return f;
}

/** The trip's letters as stored rows, after a change of its map. */
function ftSetTripLetters_(ix, tripId, letters) {
  ix.truth.letters = ix.truth.letters.filter(function (l) { return l.trip_id !== tripId; }).concat(letters.map(function (l) {
    return { trip_id: tripId, letter: l.letter, factory_id: l.factory_id, factory: ftFactoryName_(ix, l.factory_id), notes: l.notes || '' };
  }));
  ix.maps[tripId] = {};
  ix.letterRows[tripId] = [];
  ix.truth.letters.forEach(function (l) {
    if (l.trip_id !== tripId) return;
    ix.maps[tripId][l.letter] = l.factory_id;
    ix.letterRows[tripId].push(l);
  });
}

// ─── Developer metadata (the view's fingerprint) ──────────────────────────

function ftMeta_(sh, key) {
  try {
    var list = sh.getDeveloperMetadata();
    for (var i = 0; i < list.length; i++) if (list[i].getKey() === key) return list[i];
  } catch (e) { /* none */ }
  return null;
}

function ftMetaValue_(sh, key) {
  var m = ftMeta_(sh, key);
  return m ? String(m.getValue() || '') : '';
}

function ftSetMeta_(sh, key, value) {
  var m = ftMeta_(sh, key);
  if (m) m.setValue(value); else sh.addDeveloperMetadata(key, value);
}

// ─── The view: read, import foreign edits, write ──────────────────────────

/** The Factories tab's six columns: where they are, and their rows below the header. */
function ftReadViewBlock_(sh) {
  var lastCol = Math.max(FACTORIES_HEADERS.length, sh.getLastColumn ? sh.getLastColumn() : FACTORIES_HEADERS.length);
  var lastRow = sh.getLastRow();
  var all = lastRow >= 1 ? sh.getRange(1, 1, lastRow, lastCol).getValues() : [[]];
  var head = (all[0] || []).map(function (h) { return String(h == null ? '' : h).trim(); });
  var lower = head.map(function (h) { return h.toLowerCase(); });
  var cols = FACTORIES_HEADERS.map(function (n) { return lower.indexOf(n.toLowerCase()); });
  var values = all.slice(1).map(function (r) { return cols.map(function (c) { return c < 0 ? '' : r[c]; }); });
  return { head: head, cols: cols, values: values, lastRow: lastRow };
}

/** The six columns written in one setValues per contiguous block, padded down over the old rows. */
function ftWriteView_(sh, block, rows) {
  var cols = block.cols.slice();
  var head = block.head.slice();
  var grew = false;
  cols.forEach(function (c, i) {
    if (c >= 0) return;
    while (head.length && head[head.length - 1] === '') head.pop();
    cols[i] = head.length;
    head.push(FACTORIES_HEADERS[i]);
    grew = true;
  });
  if (grew) sh.getRange(1, 1, 1, head.length).setValues([head]);
  var height = Math.max(rows.length, block.values.length);
  if (height <= 0) return cols;
  try { sh.getRange(2, cols[2] + 1, height, 1).setNumberFormat('@'); } catch (e) { /* cosmetic */ }
  var order = [0, 1, 2, 3, 4, 5].sort(function (a, b) { return cols[a] - cols[b]; });
  var runs = [];
  order.forEach(function (i) {
    var last = runs[runs.length - 1];
    if (last && cols[i] === cols[last[last.length - 1]] + 1) last.push(i); else runs.push([i]);
  });
  runs.forEach(function (run) {
    var data = [];
    for (var r = 0; r < height; r++) {
      data.push(run.map(function (i) { return rows[r] ? rows[r][i] : ''; }));
    }
    sh.getRange(2, cols[run[0]] + 1, height, run.length).setValues(data);
  });
  return cols;
}

/** A view row's letter-row identity: what the import diffs against (never Listing IDs, which are diffed id by id). */
function ftViewRowKey_(r) {
  return [String(r[0] == null ? '' : r[0]).replace(/[()\s]/g, '').toUpperCase(), ftText_(r[1]), ftText_(r[3]),
    factoryActive_(r[4]) ? 'Yes' : 'No'].join('|');
}

/** What the view was last written for: { trip_id, keys: { rowKey: 1 } }, or null when nothing (usable) is stored. */
function ftLastView_(sh) {
  var trip = ftMetaValue_(sh, FT_VIEW_TRIP_KEY);
  var raw = ftMetaValue_(sh, FT_VIEW_ROWS_KEY);
  if (!raw) return null;
  try {
    var keys = {};
    JSON.parse(raw).forEach(function (k) { keys[k] = 1; });
    return { trip_id: trip, keys: keys };
  } catch (e) {
    return null;
  }
}

/**
 * Letter changes from the sheet waiting for an admin: [{ trip_id, trip, letter, from_factory_id, from_factory, to_factory,
 * remove, seen_at }]; a NEW letter held back (`added`: true, from_factory_id '', `seen_on`: the closed trip that has it).
 */
function ftPendingLetters_(sh) {
  try {
    var list = JSON.parse(ftMetaValue_(sh, FT_VIEW_PENDING_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function ftSetPendingLetters_(sh, list) {
  var text = JSON.stringify(list.slice(-FT_PENDING_MAX));
  while (text.length > FT_META_MAX && list.length) { list = list.slice(1); text = JSON.stringify(list); }
  ftSetMeta_(sh, FT_VIEW_PENDING_KEY, text);
}

/** "Trip India Dec 2026 · kept by TikShop…" -> "India Dec 2026"; '' for any other note. */
function ftNoteTrip_(note) {
  var m = /^Trip (.+?) · kept by TikShop/.exec(ftText_(note));
  return m ? m[1] : '';
}

/** "Locked listings only (not on trip X)" -> true. */
function ftIsLockedOnlyNote_(note) {
  return /^Locked listings only \(not on trip /.test(ftText_(note));
}

/** A note only TikShop writes on the view (5.1). */
function ftIsViewNote_(note) {
  var n = ftText_(note);
  return !!ftNoteTrip_(n) || ftIsLockedOnlyNote_(n) || n === 'continued' || n === FT_VIEW_UNASSIGNED_NOTE ||
    n === FT_VIEW_LEGACY_NOTE;
}

/**
 * Per row of `values`: does its TikShop note fit its Prefix and Factory? A
 * "Trip X" row must carry a letter of X that X maps to that factory; a
 * "Locked listings only" row no letter; a "continued" row follows a fitting
 * row of the same factory. A row with any other note (typed by a person) fits.
 * A row that does not fit is a torn write — tonight's Manage factories writes
 * the six columns one at a time, so a TikShop rewrite can land between them —
 * or a re-pointed letter, which is queued as a letter change anyway.
 */
function ftAlignedRows_(ix, values) {
  var out = [];
  var prev = null;
  values.forEach(function (raw, i) {
    var note = ftText_(raw[5]);
    var name = ftNameKey_(raw[1]);
    var L = ftLetter_(raw[0]);
    var ok = true;
    var tripName = ftNoteTrip_(note);
    if (tripName) {
      var t = ix.tripByName[ftNameKey_(tripName)];
      var fid = t && L ? (ix.maps[t.trip_id] || {})[L] : '';
      ok = !!fid && ftNameKey_(ftFactoryName_(ix, fid)) === name;
    } else if (ftIsLockedOnlyNote_(note)) {
      ok = !ftText_(raw[0]);
    } else if (note === 'continued') {
      ok = !!(prev && prev.ok && prev.name === name && !ftText_(raw[0]));
    }
    out[i] = ok;
    if (name) prev = { ok: ok, name: name };
  });
  return out;
}

/**
 * A hand edit, or a save from tonight's Manage factories, absorbed (5.3).
 * Writes under the caller's lock; every import is one Log row (who: sheet).
 *
 * Only what CHANGED since TikShop last wrote the view is an edit: each letter
 * row is compared with the rows as written (`last`, from developer metadata;
 * today's expected rows when none is stored), so a whole table saved back
 * from an AWB page counts only for the rows someone actually changed.
 *
 * Letter rows, safely:
 *  - none at all when the view was last written for ANOTHER trip than the
 *    active one (a save landed across a switch), or no trip is Active;
 *  - none from a row whose note names another trip ("Trip India Dec 2026 ·
 *    kept by TikShop") — a page loaded before the switch, saved after it;
 *  - a NEW letter (not on the active trip) is added to it, as spec'd;
 *  - re-pointing or switching off an EXISTING letter is never applied: it is
 *    queued for an admin (Factories & trips → Conflicts), and logged.
 * Listing ids: an unlocked id under factory X locks as `sheet` (trip: the one
 * the row's note names, else the active trip); an id under another factory
 * than its lock is kept, warned, and recorded as a clash. Pickup profiles are
 * copied only from changed rows of the right trip. Answers what was imported.
 */
function ftImportForeign_(ss, ix, values, last) {
  var parsed;
  try {
    parsed = factoryRowsFromValues_([FACTORIES_HEADERS].concat(values));
  } catch (e) {
    warn_('TS-TRP-01', 'The Factories tab could not be read for hand edits (' + e + '); it is rewritten from the truth.');
    return [];
  }
  var sh = ss.getSheetByName(FACTORIES_TAB);
  var before = last;
  if (!before) {
    before = { trip_id: ix.activeTrip ? ix.activeTrip.trip_id : '', keys: {} };
    ftViewRows_(ix).forEach(function (r) { before.keys[ftViewRowKey_(r)] = 1; });
  }
  var imported = [];
  // The Listings titles, read once and only when a row is written: the ledger's Title is how the AWB tools
  // find a listing whose order has no Product ID and no SKU id they know (§2.5).
  var titles = null;
  var titleOf = function (id) {
    if (titles === null) titles = ftCurrentTitles_();
    return ftText_(titles[id] || '').slice(0, 300);
  };
  var createdNames = [];
  var factoriesDirty = false;
  var lettersDirty = false;
  var trip = ix.activeTrip;
  var map = trip ? (ix.maps[trip.trip_id] || {}) : {};
  var letters = trip ? (ix.letterRows[trip.trip_id] || []).map(function (l) {
    return { letter: l.letter, factory_id: l.factory_id, notes: l.notes };
  }) : [];
  var staleView = !!(trip && before.trip_id && before.trip_id !== trip.trip_id);
  // A whole table saved from a page loaded BEFORE the migration carries none
  // of TikShop's notes: it is the old table, i.e. the migration trip's world.
  // Its letters belong to that trip and are never imported into another one.
  var unmarked = !!(trip && Object.keys(before.keys).length && values.some(function (r) { return ftText_(r[1]); }) &&
    !values.some(function (r) { return ftIsViewNote_(r[5]); }));
  var unmarkedTrip = unmarked ? (ix.tripByName[ftNameKey_(FT_MIGRATION_TRIP)] || { name: FT_MIGRATION_TRIP, trip_id: '' }) : null;
  if (unmarkedTrip && unmarkedTrip.trip_id === trip.trip_id) unmarkedTrip = null;
  var pending = sh ? ftPendingLetters_(sh) : [];
  var pendingDirty = false;
  var staleSeen = {};
  // Each row of `values` with its parsed form (parsed rows skip blank factories).
  var changed = [];
  values.forEach(function (raw, i) {
    if (!ftText_(raw[1])) return;
    if (before.keys[ftViewRowKey_(raw)]) return;
    changed.push({ raw: raw, row: i });
  });
  var rowTrip = function (note) {
    var name = ftNoteTrip_(note);
    if (!name) return unmarkedTrip;
    return ix.tripByName[ftNameKey_(name)] || { name: name, trip_id: '' };
  };
  var seenLetter = {};
  changed.forEach(function (c) {
    var raw = c.raw;
    var L = ftLetter_(raw[0]);
    var name = ftText_(raw[1]);
    if (!L || seenLetter[L] || ftNameKey_(name) === ftNameKey_(UNASSIGNED_FACTORY)) return;
    seenLetter[L] = 1;
    var active = factoryActive_(raw[4]);
    var noteTrip = rowTrip(raw[5]);
    if (!trip) { warn_('TS-TRP-02', 'The Factories tab has letter ' + L + ' but no trip is Active; not imported.'); return; }
    if (staleView || (noteTrip && noteTrip.trip_id !== trip.trip_id)) {
      var from = noteTrip ? noteTrip.name : ftTripName_(ix, before.trip_id);
      if (!staleSeen[from]) {
        staleSeen[from] = 1;
        warn_('TS-TRP-37', 'The Factories tab was saved with ' + from + '\'s letters while ' + trip.name +
          ' is active (a page loaded before the ' + (noteTrip === unmarkedTrip && unmarkedTrip ? 'migration' : 'trip switch') +
          '). Its letters were not imported into ' + trip.name + '; edit letters in the app.');
        logEvent_('sheet', 'stale_factories_save_ignored', '', from + ' letters seen while ' + trip.name + ' is active', 'warn');
      }
      return;
    }
    if (!map[L]) {
      if (!active) return;
      // The same letter for the same factory on a Closed trip: most likely that
      // trip's table saved back, not a letter typed for this one. An admin decides.
      var known0 = ix.factoryByName[ftNameKey_(name)];
      var closedTrip = known0 ? ix.truth.trips.filter(function (t) {
        return t.trip_id !== trip.trip_id && t.status === FT_STATUS_CLOSED && (ix.maps[t.trip_id] || {})[L] === known0.factory_id;
      })[0] : null;
      if (closedTrip) {
        var add = {
          trip_id: trip.trip_id, trip: trip.name, letter: L, from_factory_id: '', from_factory: '', to_factory: known0.name,
          remove: false, added: true, seen_on: closedTrip.name, seen_at: new Date().toISOString()
        };
        if (pending.some(function (p) { return p.trip_id === add.trip_id && p.letter === L && p.to_factory === add.to_factory && !p.remove; })) return;
        pending = pending.filter(function (p) { return !(p.trip_id === add.trip_id && p.letter === L); });
        pending.push(add);
        pendingDirty = true;
        imported.push('letter ' + L + ' = ' + known0.name + ' (as on ' + closedTrip.name + ') seen on the sheet: waiting for an admin, not added to ' + trip.name);
        warn_('TS-TRP-49', 'The Factories sheet has letter ' + L + ' = ' + known0.name + ', as on the closed trip ' + closedTrip.name +
          ', which ' + trip.name + ' does not have. Not added: an admin applies or ignores it under More → Factories & trips.');
        logEvent_('sheet', 'trip_letter_change_pending', '', L + ' on ' + trip.name + ': (new) -> ' + known0.name + ' (as on ' + closedTrip.name + ')', 'warn');
        return;
      }
      var f = ftFactoryForName_(ix, name, 'sheet', createdNames);
      if (!f) return;
      factoriesDirty = factoriesDirty || createdNames.length > 0;
      letters.push({ letter: L, factory_id: f.factory_id, notes: 'from the Factories sheet' });
      map[L] = f.factory_id;
      lettersDirty = true;
      imported.push('letter ' + L + ' = ' + f.name + ' added to ' + trip.name);
      logEvent_('sheet', 'trip_letter_imported', '', L + ' = ' + f.name + ' on ' + trip.name, 'ok');
      return;
    }
    var existing = ix.factoryById[map[L]];
    var sameFactory = existing && ftNameKey_(existing.name) === ftNameKey_(name);
    if (sameFactory && active) return;
    // An existing letter re-pointed or switched off: queued for an admin, never applied here.
    var item = {
      trip_id: trip.trip_id, trip: trip.name, letter: L, from_factory_id: map[L], from_factory: ftFactoryName_(ix, map[L]),
      to_factory: sameFactory ? '' : name, remove: !active, seen_at: new Date().toISOString()
    };
    var dup = pending.some(function (p) {
      return p.trip_id === item.trip_id && p.letter === item.letter && p.to_factory === item.to_factory && !!p.remove === item.remove;
    });
    if (dup) return;
    pending = pending.filter(function (p) { return !(p.trip_id === item.trip_id && p.letter === item.letter); });
    pending.push(item);
    pendingDirty = true;
    var what = item.remove ? 'switched off' : 'changed to ' + name;
    imported.push('letter ' + L + ' on ' + trip.name + ' ' + what + ' on the sheet: waiting for an admin (kept ' + item.from_factory + ')');
    warn_('TS-TRP-38', 'The Factories sheet has letter ' + L + ' ' + what + ' on ' + trip.name + ' (now ' + item.from_factory +
      '). Not applied: an admin applies or ignores it under More → Factories & trips.');
    logEvent_('sheet', 'trip_letter_change_pending', '', L + ' on ' + trip.name + ': ' + item.from_factory + ' -> ' +
      (item.remove ? '(off)' : name), 'warn');
  });
  // Pickup profiles, from changed rows of the active trip (or rows naming no trip).
  var aligned = ftAlignedRows_(ix, values);
  var pickupDone = {};
  changed.forEach(function (c) {
    var raw = c.raw;
    var pickup = ftText_(raw[3]);
    var f = ix.factoryByName[ftNameKey_(raw[1])];
    if (!f || pickupDone[f.factory_id] || !pickup || staleView || !aligned[c.row]) return;
    var noteTrip = rowTrip(raw[5]);
    if (noteTrip && trip && noteTrip.trip_id !== trip.trip_id) return;
    // A letter row pointed at another factory still carries the old one's pickup in its cell.
    var L = ftLetter_(raw[0]);
    if (L && map[L] && map[L] !== f.factory_id) return;
    pickupDone[f.factory_id] = 1;
    if (pickup === f.pickup) return;
    imported.push(f.name + ' pickup profile: ' + (f.pickup || '(none)') + ' -> ' + pickup);
    logEvent_('sheet', 'factory_pickup_imported', '', f.name + ': ' + (f.pickup || '(none)') + ' -> ' + pickup, 'ok');
    f.pickup = pickup;
    factoriesDirty = true;
  });
  var appends = [];
  var now = new Date().toISOString();
  // parsed.rows are the rows of `values` with a factory, in order.
  var rawAt = [];
  values.forEach(function (raw, i) { if (ftText_(raw[1])) rawAt.push(i); });
  parsed.rows.forEach(function (r, k) {
    if (!r.active || ftNameKey_(r.factory) === ftNameKey_(UNASSIGNED_FACTORY)) return;
    // A row whose TikShop note does not fit its letter and factory is a torn
    // write (two tools saving at once): its ids are not read at all.
    if (!aligned[rawAt[k]]) return;
    var noteTrip = rowTrip(r.notes);
    var lockTrip = noteTrip && noteTrip.trip_id ? noteTrip : trip;
    (r.listing_ids || []).forEach(function (id) {
      var rows = ix.byListing[id] || [];
      var eff = effectiveLockOf_(rows);
      if (eff.state === 'locked' || eff.state === 'manual') {
        var known = ix.factoryByName[ftNameKey_(r.factory)];
        if (known && eff.row.factory_id === known.factory_id) return;
        var created0 = createdNames.length;
        var f = ftFactoryForName_(ix, r.factory, 'sheet', createdNames);
        if (!f) return;
        if (createdNames.length > created0) factoriesDirty = true;
        var already = rows.some(function (x) { return ftIsClashRow_(x) && x.factory_id === f.factory_id; });
        if (already) return;
        var kept = ftFactoryName_(ix, eff.row.factory_id);
        var clash = {
          listing_id: id, factory_id: f.factory_id, factory: f.name, trip_id: eff.row.trip_id, trip: ftTripName_(ix, eff.row.trip_id),
          letter: '', source: FT_SOURCE_CLASH, locked_at: now, by: 'sheet', title: titleOf(id),
          note: 'clash: the Factories sheet says ' + f.name + ', locked to ' + kept + '; kept ' + kept
        };
        appends.push(clash);
        ftIndexAppend_(ix, clash);
        warn_('TS-TRP-03', 'Factories sheet says ' + f.name + ' for listing ' + id + ', locked to ' + kept + '; kept ' +
          kept + ' — use Change factory in the app.');
        imported.push('listing ' + id + ': sheet says ' + f.name + ', kept ' + kept + ' (conflict)');
        return;
      }
      if (!lockTrip) return;
      var before2 = createdNames.length;
      var g = ftFactoryForName_(ix, r.factory, 'sheet', createdNames);
      if (!g) return;
      if (createdNames.length > before2) factoriesDirty = true;
      var lock = {
        listing_id: id, factory_id: g.factory_id, factory: g.name, trip_id: lockTrip.trip_id, trip: lockTrip.name, letter: '',
        source: 'sheet', locked_at: now, by: 'sheet', title: titleOf(id), note: 'from the Factories sheet'
      };
      appends.push(lock);
      ftIndexAppend_(ix, lock);
      imported.push('listing ' + id + ' locked to ' + g.name + ' (from the sheet)');
      logEvent_('sheet', 'listing_locked_from_sheet', '', id + ' -> ' + g.name + ' (' + lockTrip.name + ')', 'ok');
    });
  });
  if (factoriesDirty) ftRewriteTab_(ss, FT_TAB_FACTORIES, ix.truth.factories);
  if (lettersDirty) {
    ftSetTripLetters_(ix, trip.trip_id, letters);
    ftRewriteTab_(ss, FT_TAB_LETTERS, ix.truth.letters);
  }
  if (pendingDirty && sh) ftSetPendingLetters_(sh, pending);
  createdNames.forEach(function (n) { logEvent_('sheet', 'factory_imported', '', n + ' added to the Factory list from the Factories sheet', 'ok'); });
  ftAppendLedger_(ss, appends);
  return imported;
}

/** Records what the view was just written for (5.3): the trip and its letter rows. */
function ftStoreLastView_(sh, ix, rows) {
  ftSetMeta_(sh, FT_VIEW_TRIP_KEY, ix.activeTrip ? ix.activeTrip.trip_id : '');
  var keys = rows.map(ftViewRowKey_);
  var text = JSON.stringify(keys);
  // Too big for developer metadata: nothing stored, and the next import diffs against the expected rows.
  ftSetMeta_(sh, FT_VIEW_ROWS_KEY, text.length > FT_META_MAX ? '' : text);
}

/**
 * Rewrite the Factories view from the truth (5.2). Under the caller's lock.
 * A difference from the stored fingerprint is a foreign edit, imported first
 * (against the rows as last written, 5.3); the write is read back and, if
 * another project saved at the same moment, imported and rewritten once more.
 * Answers { rows, imported, fingerprint, ix }.
 */
function ftRegenerateView_(ss, ix, opts) {
  var o = opts || {};
  var sh = ss.getSheetByName(FACTORIES_TAB);
  if (!sh) {
    sh = ss.insertSheet(FACTORIES_TAB);
    sh.getRange(1, 1, 1, FACTORIES_HEADERS.length).setValues([FACTORIES_HEADERS]);
  }
  if (!ix.legacyNames) ix.legacyNames = ftReadLegacyNames_(ss);
  var imported = [];
  var block = ftReadViewBlock_(sh);
  var stored = ftMetaValue_(sh, FT_VIEW_SHA_KEY);
  if (!o.skipImport && stored !== ftViewFingerprint_(block.values)) {
    imported = imported.concat(ftImportForeign_(ss, ix, block.values, ftLastView_(sh)));
  }
  var rows = ftViewRows_(ix);
  ftWriteView_(sh, block, rows);
  var sha = ftViewFingerprint_(rows);
  var store = function () {
    ftSetMeta_(sh, FT_VIEW_SHA_KEY, sha);
    ftSetMeta_(sh, FT_VIEW_AT_KEY, new Date().toISOString());
    ftStoreLastView_(sh, ix, rows);
  };
  store();
  // Read back AFTER the fingerprint is stored: tonight's Manage factories
  // writes the six columns one setValues at a time, so part of its save can
  // land after a read-back taken before the store. A difference is imported
  // (diffed against what was just written: only the other tool's changes
  // count) and the view rewritten, twice at most.
  for (var round = 0; ; round++) {
    var back = ftReadViewBlock_(sh);
    if (ftViewFingerprint_(back.values) === sha) break;
    if (round >= 2) {
      warn_('TS-TRP-04', 'The Factories view changed again while it was being rewritten (another tool saving at ' +
        'the same moment). The truth is unaffected; it is checked again on the next read.');
      break;
    }
    var justWritten = { trip_id: ix.activeTrip ? ix.activeTrip.trip_id : '', keys: {} };
    rows.forEach(function (r) { justWritten.keys[ftViewRowKey_(r)] = 1; });
    imported = imported.concat(ftImportForeign_(ss, ix, back.values, justWritten));
    rows = ftViewRows_(ix);
    ftWriteView_(sh, back, rows);
    sha = ftViewFingerprint_(rows);
    store();
  }
  // Not on the lock path of a listing push or order sync (o.skipSkus): reading the SKUs and Order Items tabs
  // whole there lengthens the script lock every push waits on. Their new SKU ids reach the tab through
  // ftRefreshListingSkus_ after the order sync, and every owner rewrite (trip, letters, factories) refreshes it.
  if (!o.skipSkus) ftWriteListingSkusQuietly_(ss);
  return { rows: rows.length, imported: imported, fingerprint: sha, ix: ix };
}

// ─── The "Listing SKUs" tab: SKU id -> listing id for the AWB tools ──────
//
// TikTok's Seller Center order export has no Product ID column, only "SKU ID"
// (per variation), "Seller SKU", "Product Name" and "Variation". Without the
// listing id the AWB tools could only read the title's letter through the
// ACTIVE trip, so with China active an India "(A) …" listing locked to Malani
// read as China's A. TikShop knows every SKU id of every listing (its SKUs tab
// and every synced order line), so it keeps this tab in "J&T AWB — Data":
//
//   Listing SKUs   Listing ID | SKU ID | Seller SKU | Title
//
// one row per SKU id, ids as plain text, the Title as last sold (else the
// Listings title). A maintained tab, rewritten whole by TikShop (never the
// ledger, which stays append-only): with every owner rewrite of the view (not
// on a listing push), and after an order sync that brings a SKU id the tab does
// not have yet. The AWB
// tools only read it (delivery-scheduler shared-ui/factory-picker/table.gs).
var FT_TAB_SKUS = 'Listing SKUs';
var FT_SKUS_HEADERS = ['Listing ID', 'SKU ID', 'Seller SKU', 'Title'];
var FT_SKUS_SHA_KEY = 'tikshop_listing_skus_sha';

/** A TikTok id as stored: digits only, 10 or more; '' for a number Sheets has cut (lost digits) or anything else. */
function ftIdText_(v) {
  if (typeof v === 'number') return '';
  var s = String(v == null ? '' : v).replace(/\s+/g, '');
  return /^\d{10,}$/.test(s) ? s : '';
}

/**
 * The tab's rows, pure: SKUs tab rows (tiktok_product_id or listing_id,
 * tiktok_sku_id, identifier, title), Order Items rows (listing_id, sku_id,
 * seller_sku, product_name, created_epoch) and the Listings titles
 * ({ id: title }). One row per SKU id: our own SKUs row first, else the
 * order line; a SKU id seen under two listings keeps the first and is
 * reported. Sorted by listing then SKU id, so an unchanged set writes nothing.
 * Answers { rows: [[listing, sku, seller sku, title]], warnings }.
 */
function ftListingSkuRows_(skuRows, itemRows, currentTitles) {
  var bySku = {};
  var ownTitle = {};
  var soldTitle = {};
  var soldAt = {};
  var warnings = [];
  var put = function (listing, sku, seller, from) {
    if (!listing || !sku) return;
    var had = bySku[sku];
    if (had && had.listing !== listing) {
      warnings.push('SKU ' + sku + ' is under listings ' + had.listing + ' and ' + listing + ' (' + from + '); ' + had.listing + ' kept.');
      return;
    }
    if (!had) bySku[sku] = { listing: listing, seller: String(seller == null ? '' : seller).trim() };
    else if (!had.seller && seller) had.seller = String(seller).trim();
  };
  (skuRows || []).forEach(function (r) {
    var listing = ftIdText_(r.tiktok_product_id) || ftIdText_(r.listing_id);
    put(listing, ftIdText_(r.tiktok_sku_id), r.identifier, 'SKUs');
    if (listing && !ownTitle[listing] && r.title) ownTitle[listing] = ftText_(r.title);
  });
  (itemRows || []).forEach(function (r) {
    var listing = ftIdText_(r.listing_id);
    put(listing, ftIdText_(r.sku_id), r.seller_sku, 'Order Items');
    var at = Number(r.created_epoch || 0);
    if (listing && r.product_name && !(soldAt[listing] > at)) { soldAt[listing] = at; soldTitle[listing] = ftText_(r.product_name); }
  });
  var rows = Object.keys(bySku).map(function (sku) {
    var x = bySku[sku];
    var title = soldTitle[x.listing] || ftText_((currentTitles || {})[x.listing]) || ownTitle[x.listing] || '';
    return [x.listing, sku, x.seller, title.slice(0, 300)];
  });
  rows.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; });
  return { rows: rows, warnings: warnings };
}

/**
 * Rewrite the Listing SKUs tab when its rows changed (fingerprint in the
 * tab's developer metadata, no Script Property). Under the caller's script
 * lock. One setValues over the header, the rows and the old rows below them
 * (blanked), so a reader never sees it empty. Answers { rows, written }.
 */
function ftWriteListingSkus_(ss, built) {
  var rows = built.rows;
  var sh = ss.getSheetByName(FT_TAB_SKUS);
  if (!sh) sh = ss.insertSheet(FT_TAB_SKUS);
  var sha = textSha256_(JSON.stringify(rows));
  var head = sh.getLastRow() >= 1
    ? sh.getRange(1, 1, 1, FT_SKUS_HEADERS.length).getValues()[0].map(function (h) { return String(h == null ? '' : h).trim(); })
    : [];
  if (ftMetaValue_(sh, FT_SKUS_SHA_KEY) === sha && head.join('|') === FT_SKUS_HEADERS.join('|')) return { rows: rows.length, written: false };
  var height = Math.max(rows.length, sh.getLastRow() - 1, 0);
  ftEnsureRows_(sh, height + 1);
  // Ids as plain text BEFORE they land: a 19-digit id in a number cell keeps 15 digits.
  try { sh.getRange(1, 1, height + 1, 2).setNumberFormat('@'); } catch (e) { /* the read side rejects a cut id */ }
  var data = [FT_SKUS_HEADERS.slice()];
  for (var i = 0; i < height; i++) {
    var r = rows[i];
    data.push(r ? [r[0], r[1], ftSheetText_(r[2]), ftSheetText_(r[3])] : ['', '', '', '']);
  }
  sh.getRange(1, 1, data.length, FT_SKUS_HEADERS.length).setValues(data);
  try { sh.setFrozenRows(1); } catch (e) { /* cosmetic */ }
  ftSetMeta_(sh, FT_SKUS_SHA_KEY, sha);
  return { rows: rows.length, written: true };
}

/** A tab grown to at least `n` rows (a new tab has 1000; setValues past them fails). */
function ftEnsureRows_(sh, n) {
  try {
    var max = sh.getMaxRows();
    if (n > max) sh.insertRowsAfter(max, n - max);
  } catch (e) { /* the write below reports it */ }
}

/** The tab from the TikShop Data spreadsheet as it is now. Never fails its caller (a view rewrite or an order sync). */
function ftWriteListingSkusQuietly_(ss) {
  try {
    var built = ftListingSkuRows_(readAll_(TAB_SKUS), readAll_(TAB_ORDER_ITEMS), ftCurrentTitles_());
    built.warnings.slice(0, 5).forEach(function (w) { warn_('TS-TRP-50', 'Listing SKUs: ' + w); });
    return ftWriteListingSkus_(ss, built);
  } catch (e) {
    warn_('TS-TRP-51', 'Could not write the Listing SKUs tab: ' + e + '. The AWB tools read the listing by title or ' +
      'letter (and say so) until the next Factories view rewrite.');
    return null;
  }
}

/**
 * After an order sync: when its lines bring a SKU id the Listing SKUs tab does
 * not have yet (a variation added mid-stream), the tab is rewritten, if the
 * lock can be had within two seconds; otherwise the next sync or view rewrite
 * does it. SKU ids already seen in the tab are remembered in CacheService
 * (six hours), so a routine sync opens nothing; else one column is read.
 */
var FT_SKU_SEEN_PREFIX = 'ftsku:';
function ftRefreshListingSkus_(itemRows) {
  var want = {};
  (itemRows || []).forEach(function (r) { var s = ftIdText_(r.sku_id); if (s && ftIdText_(r.listing_id)) want[s] = 1; });
  var ids = Object.keys(want);
  if (!ids.length) return null;
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var got = cache.getAll(ids.map(function (id) { return FT_SKU_SEEN_PREFIX + id; })) || {};
    ids = ids.filter(function (id) { return !got[FT_SKU_SEEN_PREFIX + id]; });
  } catch (e) { cache = null; }
  if (!ids.length) return null;
  var remember = function (list) {
    if (!cache || !list.length) return;
    try {
      var m = {};
      list.forEach(function (id) { m[FT_SKU_SEEN_PREFIX + id] = '1'; });
      cache.putAll(m, 21600);
    } catch (e) { /* asked again next sync */ }
  };
  try {
    if (!ftTruth_().ok) return null;
    var ss = ftOpen_();
    var sh = ss.getSheetByName(FT_TAB_SKUS);
    var have = {};
    if (sh && sh.getLastRow() >= 2) {
      sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { have[String(r[0] == null ? '' : r[0]).trim()] = 1; });
    }
    remember(ids.filter(function (id) { return have[id]; }));
    var missing = ids.filter(function (id) { return !have[id]; });
    if (!missing.length) return null;
    var out = withScriptLockOptional_(2000, function () { return ftWriteListingSkusQuietly_(ss); }) || null;
    if (out) remember(missing);
    return out;
  } catch (e) {
    warn_('TS-TRP-52', 'Could not refresh the Listing SKUs tab after an order sync: ' + e);
    return null;
  }
}

// ─── Cached read, and the cache bust ──────────────────────────────────────

function ftCacheGet_() {
  try {
    var cache = CacheService.getScriptCache();
    var head = cache.get(FT_CACHE_KEY);
    if (!head) return null;
    var n = Number(head);
    if (!(n > 0)) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(FT_CACHE_KEY + ':' + i);
    var got = cache.getAll(keys);
    var joined = '';
    for (var j = 0; j < n; j++) {
      var piece = got[FT_CACHE_KEY + ':' + j];
      if (piece === null || piece === undefined) return null;
      joined += piece;
    }
    return JSON.parse(joined);
  } catch (e) {
    return null;
  }
}

function ftCachePut_(value) {
  try {
    var cache = CacheService.getScriptCache();
    var text = JSON.stringify(value);
    var payload = {};
    var n = 0;
    for (var k = 0; k < text.length; k += FT_CACHE_CHUNK) {
      payload[FT_CACHE_KEY + ':' + n] = text.substring(k, k + FT_CACHE_CHUNK);
      n++;
    }
    payload[FT_CACHE_KEY] = String(n);
    cache.putAll(payload, FT_CACHE_TTL_S);
  } catch (e) { /* served fresh next time */ }
}

/** Every cached copy of the factory tables gone, after any write. */
function ftBust_() {
  FT_MEMO_ = null;
  FACTORY_TABLE_MEMO_ = null;
  try {
    var cache = CacheService.getScriptCache();
    cache.remove(FT_CACHE_KEY);
    cache.remove(FACTORIES_CACHE_KEY);
  } catch (e) { /* expires in ten minutes */ }
}

/**
 * The truth for readers: { ok, truth, why, view }. Cached ten minutes; never
 * a failure. On a cache miss the view is checked against its fingerprint and
 * a foreign edit is absorbed, if the lock can be had at once (a read must not
 * queue behind a push); otherwise the next miss does it.
 */
function ftTruth_() {
  if (FT_MEMO_) return FT_MEMO_;
  var hit = ftCacheGet_();
  if (hit) { FT_MEMO_ = hit; return hit; }
  var out;
  try {
    var ss = ftOpen_();
    var got = ftReadTruth_(ss);
    if (got.ok) {
      out = { ok: true, state: 'ok', truth: got.truth, why: '', view: { fingerprint_ok: true, last_written: '', pending: [] } };
      try {
        var sh = ss.getSheetByName(FACTORIES_TAB);
        if (sh) {
          var stored = ftMetaValue_(sh, FT_VIEW_SHA_KEY);
          out.view.last_written = ftMetaValue_(sh, FT_VIEW_AT_KEY);
          if (stored !== ftViewFingerprint_(ftReadViewBlock_(sh).values)) {
            out.view.fingerprint_ok = false;
            var fixed = withScriptLockOptional_(1000, function () {
              var fresh = ftReadTruth_(ss);
              if (!fresh.ok) return null;
              var res = ftRegenerateView_(ss, ftIndex_(fresh.truth), { skipSkus: true });
              return res.ix.truth;
            });
            if (fixed) { out.truth = fixed; out.view.fingerprint_ok = true; out.view.last_written = new Date().toISOString(); }
          }
          out.view.pending = ftPendingLetters_(sh);
        }
      } catch (e) {
        warn_('TS-TRP-05', 'Could not check the Factories view for hand edits: ' + e);
      }
    } else {
      out = { ok: false, state: got.state, why: got.why, view: null };
    }
  } catch (e) {
    out = { ok: false, state: 'error', why: String(e && e.message ? e.message : e).slice(0, 200), view: null };
  }
  if (!out.ok) {
    warn_('TS-TRP-06', 'Factory locks unavailable (' + out.why + '); showing the Factories table as before, ' +
      'and no lock is written.');
  } else {
    ftIndex_(out.truth).warnings.forEach(function (w) { warn_('TS-TRP-07', w); });
  }
  ftCachePut_(out);
  FT_MEMO_ = out;
  return out;
}

// ─── Lock paths (3.1) ─────────────────────────────────────────────────────

/**
 * Lock the listings a write path met. `entries` are { listing_id, title }.
 * Cheap when there is nothing to do: decided against the cached truth first,
 * and the spreadsheet is opened only for a listing that will get a row. Then,
 * under the script lock, the ledger is read FRESH and decided again, so
 * TikShop never appends a second auto row for a listing it can see is locked.
 * Appends with appendRow, then rewrites the view once (a pin alone does not).
 * Answers { by_id: { id: outcome }, locked, pinned }. Writes nothing on the
 * legacy fallback (a lock from it could be wrong, and would be permanent).
 */
function lockListingsFrom_(entries, source, actor, opts) {
  var o = opts || {};
  var out = { by_id: {}, locked: 0, pinned: 0, skipped: '' };
  var list = [];
  var seen = {};
  (entries || []).forEach(function (e) {
    var id = String(e && e.listing_id || '').replace(/[^0-9]/g, '');
    if (!id || seen[id]) return;
    seen[id] = 1;
    list.push({ listing_id: id, title: String(e.title || ''), code: ftLetter_(e.code || ''), at: Number(e.at || 0) });
  });
  if (!list.length) return out;
  // The trip whose map reads a listing: the caller's (a switch locking to the
  // old trip), else the one that was Active when its first order was placed
  // (an India order synced after the switch to China is still India's), else
  // the active trip.
  var tripFor = function (index, e) {
    if (o.tripId && index.tripById[o.tripId]) return index.tripById[o.tripId];
    return e.at ? ftTripAt_(index, e.at) : null;
  };
  var t = o.ss ? null : ftTruth_();
  if (t && !t.ok) { out.skipped = 'legacy'; return out; }
  if (t) {
    var cached = ftIndex_(t.truth);
    list = list.filter(function (e) {
      var d = ftDecide_(cached, e.listing_id, e.title, source, actor, tripFor(cached, e), e.code);
      out.by_id[e.listing_id] = d.outcome;
      return d.outcome === 'locked' || d.outcome === 'pinned';
    });
    if (!list.length) return out;
  }
  return withScriptLock_(30000, function () {
    var ss = o.ss || ftOpen_();
    var fresh = ftReadTruth_(ss);
    if (!fresh.ok) { out.skipped = 'legacy'; return out; }
    var ix = ftIndex_(fresh.truth);
    if (!ix.activeTrip && !o.tripId) warn_('TS-TRP-08', 'No trip is Active: ' + list.length + ' listing(s) met by ' + source + ' stay Unassigned.');
    var appends = [];
    list.forEach(function (e) {
      var d = ftDecide_(ix, e.listing_id, e.title, source, actor, tripFor(ix, e), e.code);
      out.by_id[e.listing_id] = d.outcome;
      if (d.row) { appends.push(d.row); ftIndexAppend_(ix, d.row); }
      if (d.outcome === 'locked') out.locked++;
      if (d.outcome === 'pinned') out.pinned++;
    });
    ftAppendLedger_(ss, appends);
    // A pin changes the view too: it goes on the view's Unassigned row.
    if (appends.length && !o.noView) ftRegenerateView_(ss, ix, { skipSkus: true });
    if (appends.length) {
      ftBust_();
      logEvent_(actor || 'system', 'listings_locked', '', source + ': ' + out.locked + ' locked, ' + out.pinned + ' pinned (' +
        appends.map(function (r) { return r.listing_id + (r.factory ? ' ' + r.factory : ' pin'); }).slice(0, 20).join(', ') + ')', 'ok');
    }
    return out;
  });
}

/** lockListingsFrom_ that never fails its caller: a lock is a nicety on a write path that must finish. */
function lockListingsQuietly_(entries, source, actor) {
  try {
    return lockListingsFrom_(entries, source, actor);
  } catch (e) {
    warn_('TS-TRP-09', 'Could not lock ' + (entries || []).length + ' listing(s) (' + source + '): ' + e +
      '. They lock on the next write path that meets them.');
    return null;
  }
}

/** The order lines of a sync, newest name per listing, for the lock (source 'orders'). */
function lockFromOrderLines_(itemRows, actor) {
  if (!(itemRows || []).length) return null;
  // Nothing is read for the titles until the truth is known to be there.
  try { if (!ftTruth_().ok) return null; } catch (e) { return null; }
  var lines = ftLinesByListing_(itemRows);
  var current = ftCurrentTitles_();
  var entries = Object.keys(lines).map(function (id) { return ftEntryOf_(id, lines[id], current[id]); });
  var res = lockListingsQuietly_(entries, 'orders', actor || 'system');
  // A SKU id the AWB tools cannot map yet (a variation added mid-stream): the Listing SKUs tab catches up.
  ftRefreshListingSkus_(itemRows);
  return res;
}

/**
 * Order lines grouped by listing: { id: { title: newest name, at: newest,
 * first: oldest created_epoch, codes: { letter: 1 } } }. `codes` are the pick
 * code / seller SKU letters (G12 -> G), as the AWB tools read them.
 */
function ftLinesByListing_(itemRows) {
  var out = {};
  (itemRows || []).forEach(function (r) {
    var id = String(r.listing_id || '');
    if (!id) return;
    var at = Number(r.created_epoch || 0);
    var g = out[id] || (out[id] = { title: '', at: -1, first: 0, codes: {} });
    if (at >= g.at) { g.at = at; g.title = String(r.product_name || ''); }
    if (at > 0 && (!g.first || at < g.first)) g.first = at;
    var cl = ftCodeLetters_(r.variation) || ftCodeLetters_(r.seller_sku);
    if (cl) g.codes[cl] = 1;
  });
  return out;
}

/** A lock entry from a listing's order lines: the title as sold (else the Listings title), its one code letter, its first order's time. */
function ftEntryOf_(id, g, currentTitle) {
  var codes = Object.keys(g.codes || {});
  return {
    listing_id: id,
    title: ftTitleLetter_(g.title) ? g.title : (currentTitle || g.title),
    code: codes.length === 1 ? codes[0] : '',
    at: g.first || 0
  };
}

/** The Listings tab's current title per listing id. */
function ftCurrentTitles_() {
  var out = {};
  try {
    readAll_(TAB_LISTINGS).forEach(function (r) { if (r.listing_id) out[String(r.listing_id)] = String(r.product_name || ''); });
  } catch (e) { /* none */ }
  return out;
}

/** Every Order Items line grouped by listing (ftLinesByListing_). */
function ftOrderLines_() {
  try {
    return ftLinesByListing_(readAll_(TAB_ORDER_ITEMS));
  } catch (e) {
    return {};
  }
}

/** The newest order line name per listing id. */
function ftOrderTitles_() {
  var lines = ftOrderLines_();
  var out = {};
  Object.keys(lines).forEach(function (id) { out[id] = lines[id].title; });
  return out;
}

// ─── Readers ──────────────────────────────────────────────────────────────

/**
 * Each listing of an orderSummary_ answer with its factory (3.2): the locked
 * factory's NAME in `factory` (so queued batches, file names and the app's
 * grouping keep working), plus factory_id, trip, lock, conflict and
 * unassigned_reason. Falls back to the old table when the truth is unreadable.
 */
function withFactoryLocks_(summary) {
  var t = ftTruth_();
  if (!t.ok) return null;
  var ix = ftIndex_(t.truth);
  var current = null;
  var titleOf = function (id) {
    if (current === null) current = ftCurrentTitles_();
    return current[String(id)] || '';
  };
  var used = {};
  summary.listings.forEach(function (l) {
    var id = l.listing_id ? String(l.listing_id) : '';
    var res;
    if (!id) {
      // A line with no listing id has no lock; its letter places it provisionally, as before.
      res = ftResolve_(ix, '', { order: l.product_name });
    } else {
      res = ftResolve_(ix, id, { order: l.product_name, current: titleOf(id) });
    }
    l.factory = res.factory;
    l.factory_id = res.factory_id;
    l.trip = res.trip;
    l.lock = res.state;
    l.factory_via = res.via;
    l.conflict = res.conflict;
    l.unassigned_reason = res.unassigned_reason;
    if (res.factory_id) used[res.factory_id] = 1;
    if (res.conflict) ftLogConflict_(id, res);
  });
  var names = [];
  if (ix.activeTrip) {
    (ix.letterRows[ix.activeTrip.trip_id] || []).forEach(function (r) {
      var n = ftFactoryName_(ix, r.factory_id);
      if (names.indexOf(n) < 0) names.push(n);
    });
  }
  t.truth.factories.forEach(function (f) { if ((f.active || used[f.factory_id]) && names.indexOf(f.name) < 0) names.push(f.name); });
  summary.factories = {
    names: names,
    source: 'truth',
    error: '',
    sheet_url: factoriesSheetUrl_(),
    active_trip: ix.activeTrip ? ix.activeTrip.name : '',
    active_trip_id: ix.activeTrip ? ix.activeTrip.trip_id : ''
  };
  return summary;
}

/** A conflict goes to the Log at most once per (listing, letter) per six hours (3.4). */
function ftLogConflict_(id, res) {
  try {
    var cache = CacheService.getScriptCache();
    var day = Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyyy-MM-dd');
    var key = 'ftconflict:' + id + ':' + (res.conflict.letter || res.conflict.says_factory_id) + ':' + day;
    if (cache.get(key)) return;
    cache.put(key, '1', FT_CONFLICT_LOG_S);
  } catch (e) { /* logged */ }
  warn_('TS-TRP-10', 'Listing ' + id + ' is locked to ' + res.factory + ' (' + res.trip + ') but ' +
    (res.conflict.source === 'sheet_edit' ? 'the Factories sheet says ' : 'its title now says (' + res.conflict.letter + ') = ') +
    res.conflict.says_factory + '; kept ' + res.factory + '.');
}

/** Per-trip counts of locked and pinned listings. */
function ftCounts_(ix) {
  var locked = {};
  var pinned = {};
  var byFactory = {};
  Object.keys(ix.byListing).forEach(function (id) {
    var eff = effectiveLockOf_(ix.byListing[id]);
    if (eff.state === 'locked' || eff.state === 'manual') {
      locked[eff.row.trip_id] = (locked[eff.row.trip_id] || 0) + 1;
      byFactory[eff.row.factory_id] = (byFactory[eff.row.factory_id] || 0) + 1;
    } else if (eff.state === 'pinned') {
      pinned[eff.pin.trip_id] = (pinned[eff.pin.trip_id] || 0) + 1;
    }
  });
  return { locked: locked, pinned: pinned, byFactory: byFactory };
}

/** A trip's letters hash: what saveTrip's expect_version is checked against. */
function ftTripVersion_(ix, tripId) {
  var letters = (ix.letterRows[tripId] || []).map(function (l) { return l.letter + '=' + l.factory_id; }).sort();
  return textSha256_(letters.join(',')).slice(0, 16);
}

/** Every listing with a conflict, with the titles it was read from. */
function ftConflicts_(ix) {
  var current = ftCurrentTitles_();
  var orders = null;
  var out = [];
  Object.keys(ix.byListing).forEach(function (id) {
    var eff = effectiveLockOf_(ix.byListing[id]);
    if (eff.state !== 'locked' && eff.state !== 'manual') return;
    var title = current[id];
    if (title === undefined) {
      if (orders === null) orders = ftOrderTitles_();
      title = orders[id] || '';
    }
    var res = ftResolve_(ix, id, { current: title });
    if (!res.conflict) return;
    out.push({
      listing_id: id, title: title, factory_id: res.factory_id, factory: res.factory, trip: res.trip, letter: res.letter,
      says_factory_id: res.conflict.says_factory_id, says_factory: res.conflict.says_factory,
      says_letter: res.conflict.letter, source: res.conflict.source
    });
  });
  return out;
}

/**
 * Pinned listings whose pin trip still lacks their letter: Unassigned (3.3),
 * listed so the letter can be added to that trip from the phone. Newest pin
 * first, at most FT_IDS_MAX.
 */
function ftWaiting_(ix) {
  var current = ftCurrentTitles_();
  var orders = null;
  var out = [];
  Object.keys(ix.byListing).forEach(function (id) {
    var eff = effectiveLockOf_(ix.byListing[id]);
    if (eff.state !== 'pinned') return;
    var title = current[id];
    var orderTitle = '';
    if (title === undefined || !ftTitleLetter_(title)) {
      if (orders === null) orders = ftOrderTitles_();
      orderTitle = orders[id] || '';
    }
    var res = ftResolve_(ix, id, { current: title || '', order: orderTitle });
    if (res.factory_id) return;
    out.push({ listing_id: id, title: title || orderTitle, letter: res.letter, trip_id: res.trip_id, trip: res.trip,
      pinned_at: res.locked_at, reason: res.unassigned_reason });
  });
  out.sort(function (a, b) { return String(b.pinned_at).localeCompare(String(a.pinned_at)); });
  return out.slice(0, FT_IDS_MAX);
}

/** The `factoryTrips` answer (7.1). */
function factoryTripsForClient_() {
  var t = ftTruth_();
  if (!t.ok) {
    // 'unreadable': the tabs exist but a header is broken. Not "not migrated":
    // the app shows the reason, never the Migrate button (it would refuse).
    var broken = t.state === 'unreadable' || t.state === 'error';
    return {
      source: 'legacy', migrated: false, unreadable: broken, state: t.state || '', why: t.why || '', factories: [], trips: [],
      active_trip_id: '', conflicts: [], waiting: [], sheet_letters: [], view: null, sheet_url: factoriesSheetUrl_(), migration_trip: FT_MIGRATION_TRIP
    };
  }
  var ix = ftIndex_(t.truth);
  var counts = ftCounts_(ix);
  var rank = { Active: 0, Draft: 1, Closed: 2 };
  var trips = t.truth.trips.slice().sort(function (a, b) {
    return (rank[a.status] - rank[b.status]) || String(b.activated_at || b.created_at).localeCompare(String(a.activated_at || a.created_at));
  }).map(function (tr) {
    return {
      trip_id: tr.trip_id, name: tr.name, status: tr.status, activated_at: tr.activated_at, activated_by: tr.activated_by,
      closed_at: tr.closed_at, created_at: tr.created_at, notes: tr.notes, version: ftTripVersion_(ix, tr.trip_id),
      letters: (ix.letterRows[tr.trip_id] || []).map(function (l) {
        var f = ix.factoryById[l.factory_id];
        return { letter: l.letter, factory_id: l.factory_id, factory: ftFactoryName_(ix, l.factory_id, l.factory), active: f ? f.active : false };
      }),
      locked_count: counts.locked[tr.trip_id] || 0,
      pinned_count: counts.pinned[tr.trip_id] || 0
    };
  });
  return {
    source: 'truth', migrated: true, why: '',
    factories: t.truth.factories.map(function (f) {
      return {
        factory_id: f.factory_id, name: f.name, pickup: f.pickup, address: f.address, contact: f.contact, phone: f.phone,
        active: f.active, notes: f.notes, locked_count: counts.byFactory[f.factory_id] || 0
      };
    }),
    trips: trips,
    active_trip_id: ix.activeTrip ? ix.activeTrip.trip_id : '',
    conflicts: ftConflicts_(ix),
    waiting: ftWaiting_(ix),
    sheet_letters: (t.view && t.view.pending) || [],
    view: t.view,
    warnings: ix.warnings,
    sheet_url: factoriesSheetUrl_(),
    migration_trip: FT_MIGRATION_TRIP
  };
}

/** `listingFactories`: each listing's effective state, conflict, reason and history (7.1). */
function listingFactories_(listingIds, shopId) {
  var ids = [];
  (Array.isArray(listingIds) ? listingIds : String(listingIds || '').split(',')).forEach(function (x) {
    var id = String(x == null ? '' : x).replace(/[^0-9]/g, '');
    if (id && ids.indexOf(id) < 0) ids.push(id);
  });
  if (!ids.length && shopId) ids = listListings_(shopId).map(function (r) { return String(r.listing_id); });
  if (ids.length > FT_IDS_MAX) {
    throw fail_('TS-TRP-11', 'At most ' + FT_IDS_MAX + ' listings at a time (' + ids.length + ' asked).');
  }
  var t = ftTruth_();
  var current = ftCurrentTitles_();
  if (!t.ok) {
    return { source: 'legacy', why: t.why, listings: ids.map(function (id) {
      return { listing_id: id, state: 'unlocked', factory: UNASSIGNED_FACTORY, factory_id: '', history: [], title: current[id] || '' };
    }) };
  }
  var ix = ftIndex_(t.truth);
  var orders = null;
  return {
    source: 'truth',
    active_trip_id: ix.activeTrip ? ix.activeTrip.trip_id : '',
    // The trip in force, for the app's "Trip: …" pill where a listing gets its letter.
    active_trip: ix.activeTrip ? ix.activeTrip.name : '',
    listings: ids.map(function (id) {
      var title = current[id];
      var orderTitle = '';
      if (title === undefined || !ftTitleLetter_(title)) {
        if (orders === null) orders = ftOrderTitles_();
        orderTitle = orders[id] || '';
      }
      var res = ftResolve_(ix, id, { current: title || '', order: orderTitle });
      res.title = title || orderTitle;
      res.history = (ix.byListing[id] || []).map(function (r) {
        return {
          factory_id: r.factory_id, factory: r.factory_id ? ftFactoryName_(ix, r.factory_id, r.factory) : '', trip: ftTripName_(ix, r.trip_id, r.trip),
          letter: r.letter, source: r.source, locked_at: r.locked_at, by: r.by, note: r.note
        };
      });
      return res;
    })
  };
}

/**
 * The `factories` answer: as before, plus the truth (7.1). `source` is
 * 'truth' once migrated, else 'legacy' (the Factories tab) or 'defaults'.
 */
function factoriesForTripsClient_(base) {
  var t = ftTruth_();
  if (!t.ok) {
    base.source = base.source === 'defaults' ? 'defaults' : 'legacy';
    base.migrated = false;
    base.factory_list = [];
    base.trips = [];
    base.active_trip_id = '';
    base.active_trip = '';
    base.conflicts = 0;
    return base;
  }
  var full = factoryTripsForClient_();
  base.source = 'truth';
  base.migrated = true;
  base.factory_list = full.factories;
  base.trips = full.trips;
  base.active_trip_id = full.active_trip_id;
  var act = full.trips.filter(function (x) { return x.trip_id === full.active_trip_id; })[0];
  base.active_trip = act ? act.name : '';
  base.conflicts = full.conflicts.length + full.sheet_letters.length;
  return base;
}

// ─── Writes (7.1). Each runs under the script lock (WRITE_ACTIONS). ──────

/** Fresh truth for a write, or a refusal naming why it cannot be read. */
function ftWriteTruth_(ss) {
  var got = ftReadTruth_(ss);
  if (!got.ok) {
    throw fail_('TS-TRP-12', 'The factory trip tabs cannot be read (' + got.why + '). Run "Migrate ' +
      FT_MIGRATION_TRIP + '" under More → Factories & trips first.');
  }
  return ftIndex_(got.truth);
}

/** saveFactory: a new factory (blank id) or an edit. Names are unique; nothing is ever deleted. */
function saveFactory_(input, actor) {
  var x = input || {};
  var name = ftText_(x.name);
  if (!name) throw fail_('TS-TRP-13', 'A factory needs a name.');
  if (name.length > 80) throw fail_('TS-TRP-14', 'A factory name is at most 80 characters.');
  if (ftNameKey_(name) === ftNameKey_(UNASSIGNED_FACTORY)) {
    throw fail_('TS-TRP-39', '"' + UNASSIGNED_FACTORY + '" means no factory; give the factory its own name.');
  }
  var ss = ftOpen_();
  var ix = ftWriteTruth_(ss);
  var id = ftText_(x.factory_id);
  var clash = ix.factoryByName[ftNameKey_(name)];
  if (clash && clash.factory_id !== id) throw fail_('TS-TRP-15', 'There is already a factory called ' + clash.name + '.');
  var f;
  var was = '';
  if (id) {
    f = ix.factoryById[id];
    if (!f) throw fail_('TS-TRP-16', 'Unknown factory ' + id + '.');
    was = f.name;
  } else {
    f = { factory_id: ftNextId_('F', ix.truth.factories, 'factory_id'), created_at: new Date().toISOString(), created_by: String(actor || '') };
    ix.truth.factories.push(f);
  }
  f.name = name;
  ['pickup', 'address', 'contact', 'phone', 'notes'].forEach(function (k) { if (x[k] !== undefined) f[k] = ftText_(x[k]); });
  ['pickup', 'address', 'contact', 'phone', 'notes'].forEach(function (k) { if (f[k] === undefined) f[k] = ''; });
  f.active = x.active === undefined ? (f.active === undefined ? true : f.active) : factoryActive_(x.active);
  ftRewriteTab_(ss, FT_TAB_FACTORIES, ix.truth.factories);
  // The informational names on the letter rows follow a rename.
  if (was && was !== name) {
    ix.truth.letters.forEach(function (l) { if (l.factory_id === f.factory_id) l.factory = name; });
    ftRewriteTab_(ss, FT_TAB_LETTERS, ix.truth.letters);
  }
  ftRegenerateView_(ss, ftIndex_(ix.truth), {});
  ftBust_();
  logEvent_(actor, 'factory_saved', '', f.factory_id + ' ' + (was && was !== name ? was + ' -> ' : '') + name +
    (f.active ? '' : ' (inactive)'), 'ok');
  return { factory_id: f.factory_id, name: f.name, pickup: f.pickup, address: f.address, contact: f.contact, phone: f.phone, active: f.active, notes: f.notes };
}

/** A letter map as sent: [{ letter, factory_id }], checked (2.3). Refusals name the letter. */
function ftCheckLetters_(ix, tripId, letters) {
  var list = Array.isArray(letters) ? letters : [];
  if (typeof letters === 'string') { try { list = JSON.parse(letters); } catch (e) { list = []; } }
  var out = [];
  var seen = {};
  var before = tripId ? (ix.maps[tripId] || {}) : {};
  list.forEach(function (l, i) {
    var raw = String(l && l.letter != null ? l.letter : '').trim();
    var letter = ftLetter_(raw);
    if (!letter) throw fail_('TS-TRP-17', 'Row ' + (i + 1) + ': "' + raw + '" is not 1 to 4 letters A-Z.');
    if (seen[letter]) throw fail_('TS-TRP-18', 'Letter ' + letter + ' is there twice.');
    seen[letter] = 1;
    var fid = ftText_(l.factory_id);
    var f = ix.factoryById[fid];
    if (!f) throw fail_('TS-TRP-19', 'Letter ' + letter + ' needs a factory' + (fid ? ' (' + fid + ' is unknown)' : '') + '.');
    // An inactive factory cannot be given a letter; one it already had on this trip stays.
    if (!f.active && before[letter] !== fid) throw fail_('TS-TRP-20', 'Letter ' + letter + ': ' + f.name + ' is inactive.');
    out.push({ letter: letter, factory_id: fid, notes: ftText_(l.notes) });
  });
  return out;
}

/** saveTrip: a new trip (Draft) or an edit of a trip's name, notes and letter map. */
function saveTrip_(input, actor) {
  var x = input || {};
  var name = ftText_(x.name);
  if (!name) throw fail_('TS-TRP-21', 'A trip needs a name, such as "China Dec 2026".');
  var ss = ftOpen_();
  var ix = ftWriteTruth_(ss);
  var id = ftText_(x.trip_id);
  var clash = ix.tripByName[ftNameKey_(name)];
  if (clash && clash.trip_id !== id) throw fail_('TS-TRP-22', 'There is already a trip called ' + clash.name + '.');
  var trip;
  if (id) {
    trip = ix.tripById[id];
    if (!trip) throw fail_('TS-TRP-23', 'Unknown trip ' + id + '.');
    var now = ftTripVersion_(ix, id);
    if (x.expect_version && String(x.expect_version) !== now) {
      throw fail_('TS-TRP-24', 'Someone changed ' + trip.name + '\'s letters meanwhile. Your edit was not saved; ' +
        'it shows their version now.');
    }
  } else {
    trip = {
      trip_id: ftNextId_('T', ix.truth.trips, 'trip_id'), status: FT_STATUS_DRAFT, activated_at: '', activated_by: '',
      closed_at: '', created_at: new Date().toISOString(), created_by: String(actor || ''), notes: ''
    };
    ix.truth.trips.push(trip);
    ix.tripById[trip.trip_id] = trip;
  }
  var letters = ftCheckLetters_(ix, id, x.letters);
  trip.name = name;
  if (x.notes !== undefined) trip.notes = ftText_(x.notes);
  ftSetTripLetters_(ix, trip.trip_id, letters);
  ftRewriteTab_(ss, FT_TAB_TRIPS, ix.truth.trips);
  ftRewriteTab_(ss, FT_TAB_LETTERS, ix.truth.letters);
  var fresh = ftIndex_(ix.truth);
  if (trip.status === FT_STATUS_ACTIVE) ftRegenerateView_(ss, fresh, {});
  ftBust_();
  logEvent_(actor, 'trip_saved', '', trip.trip_id + ' ' + name + ': ' +
    letters.map(function (l) { return l.letter + ' ' + ftFactoryName_(fresh, l.factory_id); }).join(', '), 'ok');
  return { trip_id: trip.trip_id, name: trip.name, status: trip.status, version: ftTripVersion_(fresh, trip.trip_id), letters: letters };
}

/**
 * Set a trip active (3.6). The dry run answers the figures for the confirm
 * sheet; the write optionally locks the unlocked lettered listings to the old
 * trip first, then swaps Active and Closed in one write.
 */
function activateTrip_(input, actor) {
  var x = input || {};
  var dry = !(x.dry_run === false || String(x.dry_run) === 'false');
  var lockPrevious = !(x.lock_previous === false || String(x.lock_previous) === 'false');
  var ss = ftOpen_();
  var ix = ftWriteTruth_(ss);
  var trip = ix.tripById[ftText_(x.trip_id)];
  if (!trip) throw fail_('TS-TRP-25', 'Unknown trip ' + x.trip_id + '.');
  var old = ix.activeTrip;
  var expect = ftText_(x.expect_active_trip_id);
  if ((old ? old.trip_id : '') !== expect) {
    throw fail_('TS-TRP-26', 'The active trip changed meanwhile: it is now ' + (old ? old.name : 'none') + '. Nothing was switched.');
  }
  if (old && old.trip_id === trip.trip_id) throw fail_('TS-TRP-27', trip.name + ' is already the active trip.');
  var letters = ix.letterRows[trip.trip_id] || [];
  if (!letters.length) throw fail_('TS-TRP-28', trip.name + ' has no letters yet. Add its letters, then set it active.');
  var missing = letters.filter(function (l) { return !ix.factoryById[l.factory_id]; });
  if (missing.length) {
    throw fail_('TS-TRP-29', trip.name + ': letter ' + missing.map(function (l) { return l.letter; }).join(', ') +
      ' points at a factory that is not in the Factory list.');
  }
  var counts = ftCounts_(ix);
  // Unlocked listings with a letter (or a pick code letter): the Listings
  // registry AND every listing in Order Items — a listing made in Seller
  // Center and sold during the old trip is the old trip's too.
  var current = ftCurrentTitles_();
  var lines = ftOrderLines_();
  var unlocked = [];
  var seenU = {};
  Object.keys(current).concat(Object.keys(lines)).forEach(function (id) {
    if (seenU[id]) return;
    seenU[id] = 1;
    if (effectiveLockOf_(ix.byListing[id] || []).state !== 'unlocked') return;
    var e = lines[id] ? ftEntryOf_(id, lines[id], current[id]) : { listing_id: id, title: current[id] || '', code: '', at: 0 };
    if (current[id] && ftTitleLetter_(current[id]) && !ftTitleLetter_(e.title)) e.title = current[id];
    if (ftTitleLetter_(e.title) || e.code) unlocked.push(e);
  });
  var lockedTotal = 0;
  Object.keys(counts.locked).forEach(function (k) { lockedTotal += counts.locked[k]; });
  var figures = {
    trip_id: trip.trip_id, trip: trip.name, old_trip_id: old ? old.trip_id : '', old_trip: old ? old.name : '',
    letters: letters.map(function (l) { return { letter: l.letter, factory_id: l.factory_id, factory: ftFactoryName_(ix, l.factory_id) }; }),
    locked: lockedTotal,
    pinned_to_old: old ? (counts.pinned[old.trip_id] || 0) : 0,
    unlocked_with_letter: unlocked.length
  };
  if (dry) { figures.dry_run = true; return figures; }

  var lockedFirst = null;
  if (lockPrevious && old && unlocked.length) {
    lockedFirst = lockListingsFrom_(unlocked, 'added', actor, { ss: ss, tripId: old.trip_id, noView: true });
    ix = ftWriteTruth_(ss);
    trip = ix.tripById[trip.trip_id];
    old = ix.tripById[old.trip_id];
  }
  // Any edit on the sheet made while the OLD trip was active is absorbed
  // into the old trip NOW, before the switch: afterwards the view belongs to
  // the new trip, and an old-trip row is never read as an edit to it (5.3).
  if (old) {
    ftRegenerateView_(ss, ix, {});
    ix = ftWriteTruth_(ss);
    trip = ix.tripById[trip.trip_id];
  }
  var now = new Date().toISOString();
  trip.status = FT_STATUS_ACTIVE;
  trip.activated_at = now;
  trip.activated_by = String(actor || '');
  trip.closed_at = '';
  ix.truth.trips.forEach(function (t) {
    if (t.trip_id !== trip.trip_id && t.status === FT_STATUS_ACTIVE) {
      // Its window is kept: an order placed in it is read through its letters (ftTripAt_).
      if (t.activated_at) t.history = (t.history ? t.history + '; ' : '') + t.activated_at + '>' + now;
      t.status = FT_STATUS_CLOSED;
      t.closed_at = now;
    }
  });
  ftRewriteTab_(ss, FT_TAB_TRIPS, ix.truth.trips);
  var fresh = ftIndex_(ix.truth);
  ftRegenerateView_(ss, fresh, {});
  ftBust_();
  logEvent_(actor, 'trip_activated', '', trip.name + ' active' + (old ? ', ' + old.name + ' closed' : '') +
    (lockedFirst ? '; first locked ' + lockedFirst.locked + ' and pinned ' + lockedFirst.pinned + ' to ' + old.name : ''), 'ok');
  figures.dry_run = false;
  figures.locked_first = lockedFirst ? lockedFirst.locked : 0;
  figures.pinned_first = lockedFirst ? lockedFirst.pinned : 0;
  figures.active_trip_id = trip.trip_id;
  return figures;
}

/**
 * Change factory (3.5), admin. Refused when the factory the phone showed is
 * no longer the listing's (someone changed it meanwhile). One manual row, a
 * Log row with old -> new and the note, the view rewritten.
 */
function changeListingFactory_(input, actor) {
  var x = input || {};
  var id = String(x.listing_id || '').replace(/[^0-9]/g, '');
  if (!id) throw fail_('TS-TRP-30', 'Which listing? No listing id was sent.');
  var ss = ftOpen_();
  var ix = ftWriteTruth_(ss);
  var f = ix.factoryById[ftText_(x.factory_id)];
  if (!f) throw fail_('TS-TRP-31', 'Unknown factory ' + x.factory_id + '.');
  var current = ftCurrentTitles_();
  var now = ftResolve_(ix, id, { current: current[id] || '' });
  var expect = ftText_(x.expect_factory_id);
  if (x.expect_factory_id !== undefined && now.factory_id !== expect) {
    throw fail_('TS-TRP-32', 'This listing\'s factory changed meanwhile: it is now ' + now.factory + '. Nothing was changed.');
  }
  if (!f.active && now.factory_id !== f.factory_id) throw fail_('TS-TRP-33', f.name + ' is inactive; make it active first.');
  var eff = effectiveLockOf_(ix.byListing[id] || []);
  var tripId = eff.row ? eff.row.trip_id : (eff.pin ? eff.pin.trip_id : (ix.activeTrip ? ix.activeTrip.trip_id : ''));
  var row = {
    listing_id: id, factory_id: f.factory_id, factory: f.name, trip_id: tripId, trip: ftTripName_(ix, tripId), letter: ftTitleLetter_(current[id] || ''),
    source: FT_SOURCE_MANUAL, locked_at: new Date().toISOString(), by: String(actor || ''), title: String(current[id] || '').slice(0, 300),
    note: ftText_(x.note).slice(0, 300)
  };
  ftAppendLedger_(ss, [row]);
  ftIndexAppend_(ix, row);
  ftRegenerateView_(ss, ix, {});
  ftBust_();
  logEvent_(actor, 'factory_changed', '', id + ': ' + now.factory + ' -> ' + f.name + (row.note ? ' ("' + row.note + '")' : ''), 'ok');
  return ftResolve_(ix, id, { current: current[id] || '' });
}

/** lockListings (admin): lock these listings now, as a write path would. */
function lockListings_(listingIds, actor) {
  var ids = [];
  (Array.isArray(listingIds) ? listingIds : String(listingIds || '').split(',')).forEach(function (x) {
    var id = String(x == null ? '' : x).replace(/[^0-9]/g, '');
    if (id && ids.indexOf(id) < 0) ids.push(id);
  });
  if (!ids.length) throw fail_('TS-TRP-34', 'Which listings? No listing id was sent.');
  if (ids.length > FT_IDS_MAX) throw fail_('TS-TRP-35', 'At most ' + FT_IDS_MAX + ' listings at a time (' + ids.length + ' sent).');
  var ss = ftOpen_();
  ftWriteTruth_(ss);
  var current = ftCurrentTitles_();
  var lines = ftOrderLines_();
  var entries = ids.map(function (id) {
    var e = lines[id] ? ftEntryOf_(id, lines[id], current[id]) : { listing_id: id, title: current[id] || '', code: '', at: 0 };
    if (current[id] && ftTitleLetter_(current[id])) e.title = current[id];
    return e;
  });
  var out = lockListingsFrom_(entries, 'added', actor, { ss: ss });
  return { results: ids.map(function (id) { return { listing_id: id, outcome: out.by_id[id] || 'already' }; }), locked: out.locked, pinned: out.pinned };
}

/** rebuildFactoriesView (admin): absorb any hand edit, then rewrite the view. */
function rebuildFactoriesView_(actor) {
  var ss = ftOpen_();
  var ix = ftWriteTruth_(ss);
  var res = ftRegenerateView_(ss, ix, {});
  ftBust_();
  logEvent_(actor, 'factories_view_rebuilt', '', res.rows + ' rows' + (res.imported.length ? '; imported: ' + res.imported.join('; ') : ''), 'ok');
  return { rows: res.rows, imported: res.imported, fingerprint: res.fingerprint };
}

/**
 * resolveSheetLetter (admin): a letter change seen on the Factories sheet
 * (5.3) applied to its trip, or ignored. Applying re-points the letter (or
 * switches it off); locks already made with it are never changed.
 */
function resolveSheetLetter_(input, actor) {
  var x = input || {};
  var tripId = ftText_(x.trip_id);
  var letter = ftLetter_(x.letter);
  var apply = String(x.decision || '') === 'apply';
  if (!letter || !tripId) throw fail_('TS-TRP-40', 'Which letter? A trip and a letter are needed.');
  var ss = ftOpen_();
  var ix = ftWriteTruth_(ss);
  var sh = ss.getSheetByName(FACTORIES_TAB);
  var pending = sh ? ftPendingLetters_(sh) : [];
  var item = pending.filter(function (p) { return p.trip_id === tripId && p.letter === letter; })[0];
  if (!item) throw fail_('TS-TRP-41', 'That sheet change was already handled. Pull to refresh.');
  var trip = ix.tripById[tripId];
  var said = '';
  if (apply) {
    if (!trip) throw fail_('TS-TRP-42', 'Unknown trip ' + tripId + '.');
    var map = ix.maps[tripId] || {};
    if ((map[letter] || '') !== item.from_factory_id) {
      throw fail_('TS-TRP-43', 'Letter ' + letter + ' on ' + trip.name + ' changed meanwhile (now ' +
        (map[letter] ? ftFactoryName_(ix, map[letter]) : 'not on the trip') + '). Nothing was applied.');
    }
    var letters = (ix.letterRows[tripId] || []).map(function (l) { return { letter: l.letter, factory_id: l.factory_id, notes: l.notes }; });
    if (item.remove) {
      letters = letters.filter(function (l) { return l.letter !== letter; });
      said = letter + ' removed from ' + trip.name;
    } else {
      var created = [];
      var f = ftFactoryForName_(ix, item.to_factory, actor, created);
      if (!f) throw fail_('TS-TRP-44', '"' + item.to_factory + '" is not a factory name.');
      if (!f.active) throw fail_('TS-TRP-48', f.name + ' is inactive; make it active first, then apply.');
      if (created.length) ftRewriteTab_(ss, FT_TAB_FACTORIES, ix.truth.factories);
      var had = false;
      letters.forEach(function (l) { if (l.letter === letter) { l.factory_id = f.factory_id; had = true; } });
      if (!had) letters.push({ letter: letter, factory_id: f.factory_id, notes: 'from the Factories sheet' });
      said = had ? letter + ' on ' + trip.name + ': ' + item.from_factory + ' -> ' + f.name : letter + ' = ' + f.name + ' added to ' + trip.name;
    }
    ftSetTripLetters_(ix, tripId, letters);
    ftRewriteTab_(ss, FT_TAB_LETTERS, ix.truth.letters);
  } else {
    said = item.added ? letter + ' not added to ' + (trip ? trip.name : tripId) + ' (sheet said ' + item.to_factory + ')' :
      letter + ' on ' + (trip ? trip.name : tripId) + ' kept as ' + item.from_factory + ' (sheet said ' +
      (item.remove ? 'off' : item.to_factory) + ')';
  }
  if (sh) ftSetPendingLetters_(sh, pending.filter(function (p) { return p !== item; }));
  ftRegenerateView_(ss, ftIndex_(ix.truth), { skipImport: !apply });
  ftBust_();
  logEvent_(actor, apply ? 'sheet_letter_applied' : 'sheet_letter_ignored', '', said + '. Locks already made are unchanged.', 'ok');
  return { applied: apply, said: said };
}

// ─── Migration (section 6) ────────────────────────────────────────────────

/**
 * Whether the migration may run now; throws the refusal when not. It may
 * run (a) before any truth tab exists, or (b) over tabs that ALL parse, and
 * then only while "India Dec 2026" is the only trip and Active (a re-run that
 * finishes what a first run did not). Never over a tab it cannot parse: a
 * rewrite from an empty truth would hand out F001… again and silently re-map
 * every sold listing locked to the old F001. Never once another trip exists
 * or India is not the active one: the "old table" is then a view of ANOTHER
 * trip's letters, which must not become India's.
 */
function ftMigrationGate_(got) {
  if (got.state === 'unreadable' || got.state === 'error') {
    throw fail_('TS-TRP-45', 'The factory trip tabs exist but cannot be read (' + got.why + '). Nothing was written. ' +
      'Put the header back as it was (see docs/factory-trips.md section 2), then pull to refresh.');
  }
  var trips = (got.truth && got.truth.trips) || [];
  if (!trips.length) return;
  var mine = trips.filter(function (t) { return ftNameKey_(t.name) === ftNameKey_(FT_MIGRATION_TRIP); })[0];
  var others = trips.filter(function (t) { return t !== mine; });
  if (!mine || others.length || mine.status !== FT_STATUS_ACTIVE) {
    throw fail_('TS-TRP-46', 'The migration has already run: ' + trips.map(function (t) { return t.name + ' (' + t.status + ')'; }).join(', ') +
      '. It runs again only while ' + FT_MIGRATION_TRIP + ' is the only trip and active. Use Lock listings or Change factory instead.');
  }
}

/**
 * Today's Factories table becomes trip "India Dec 2026", and every current
 * India listing is locked to the factory tonight's tools give it. Dry run by
 * default; idempotent (a second run adds nothing). Under the script lock.
 * Gated by ftMigrationGate_ (dry run too: its figures would mislead).
 *
 * Each candidate is resolved exactly as the AWB Generator's reader does
 * (ftPickerResolve_: the Listing IDs cell, then "(X)" or "X:" in the title,
 * then the pick code's letters), so what it locks is what that tool shows.
 */
function migrateFactoryTrips_(dryRun, actor) {
  var dry = dryRun !== false && String(dryRun) !== 'false';
  var ss = ftOpen_();
  var result = {
    dry_run: dry, factories_created: [], factories_reused: [], trip_id: '', trip_created: false, letters_added: [],
    letters_conflicting: [], activated: false, active_other: '', locks_added: 0, pins_added: 0, already_locked: 0, no_letter: 0,
    code_mixed: 0, candidates: 0, verify_mismatches: [], tabs_created: [], ok: true
  };
  var got = ftReadTruth_(ss);
  ftMigrationGate_(got);
  if (!dry) result.tabs_created = ftEnsureTabs_(ss);
  // Step 2: the old table, exactly as tonight's tools index it.
  var old = loadFactoryTable_();
  var oldValues = [FACTORIES_HEADERS].concat(old.rows.map(function (r) {
    return [r.prefix, r.factory, (r.listing_ids || []).join(', '), r.pickup, r.active ? 'Yes' : 'No', r.notes];
  }));
  // Tonight's AWB Generator also reads the FactoryNames tab for a letter the table lacks.
  var legacy = ftReadLegacyNames_(ss);
  var oldPicker = ftPickerIndex_(oldValues.slice(1), legacy);
  // The truth so far: empty before the first run (tabs absent or just created).
  var ix = ftIndex_(got.truth || ftEmptyTruth_());
  ix.legacyNames = legacy;
  var actorName = String(actor || 'system');
  // Step 3: the Factory list, one per distinct name, matched by name.
  var seenName = {};
  old.rows.forEach(function (r) {
    var key = ftNameKey_(r.factory);
    if (!key || key === ftNameKey_(UNASSIGNED_FACTORY)) return;
    var f = ix.factoryByName[key];
    if (!seenName[key]) {
      seenName[key] = 1;
      if (f) result.factories_reused.push(f.name);
      else {
        f = ftFactoryForName_(ix, r.factory, actorName, result.factories_created);
        f.active = false;
        f.notes = 'from the Factories tab';
      }
    }
    if (result.factories_created.indexOf(f.name) >= 0) {
      if (r.active) f.active = true;
      if (!f.pickup && r.pickup) f.pickup = r.pickup;
      if (r.notes && f.notes.indexOf(r.notes) < 0) f.notes = f.notes + '; ' + r.notes;
    }
  });
  // A FactoryNames letter the table lacks names a factory the AWB tools use: it joins the list too.
  Object.keys(oldPicker.byPrefix).forEach(function (p) {
    var name = oldPicker.byPrefix[p];
    var key = ftNameKey_(name);
    if (!key || key === ftNameKey_(UNASSIGNED_FACTORY) || ix.factoryByName[key]) return;
    var f = ftFactoryForName_(ix, name, actorName, result.factories_created);
    if (f) { f.active = true; f.notes = 'from the FactoryNames tab'; }
  });
  // Step 4: the trip and its letters (first active row wins a clash, as the readers do).
  var trip = ix.tripByName[ftNameKey_(FT_MIGRATION_TRIP)];
  var existed = !!trip;
  if (!trip) {
    trip = {
      trip_id: ftNextId_('T', ix.truth.trips, 'trip_id'), name: FT_MIGRATION_TRIP, status: FT_STATUS_DRAFT, activated_at: '',
      activated_by: '', closed_at: '', created_at: new Date().toISOString(), created_by: actorName, notes: 'from the Factories tab',
      history: ''
    };
    ix.truth.trips.push(trip);
    ix.tripById[trip.trip_id] = trip;
    ix.tripByName[ftNameKey_(trip.name)] = trip;
    ix.maps[trip.trip_id] = {};
    ix.letterRows[trip.trip_id] = [];
    result.trip_created = true;
  }
  result.trip_id = trip.trip_id;
  var map = ix.maps[trip.trip_id] || {};
  var letters = (ix.letterRows[trip.trip_id] || []).map(function (l) { return { letter: l.letter, factory_id: l.factory_id, notes: l.notes }; });
  Object.keys(oldPicker.byPrefix).forEach(function (p) {
    var L = ftLetter_(p);
    if (!L) return;
    var f = ix.factoryByName[ftNameKey_(oldPicker.byPrefix[p])];
    if (!f) return;
    if (!map[L]) {
      // A re-run never adds letters to the trip: they are edited in the app.
      if (existed) { result.letters_conflicting.push(L + ': on the Factories tab (' + f.name + ') but not on the trip; not added'); return; }
      var fromTable = old.rows.some(function (r) { return r.active && ftLetter_(r.prefix) === L; });
      letters.push({ letter: L, factory_id: f.factory_id, notes: fromTable ? '' : 'from the FactoryNames tab' });
      result.letters_added.push(L + ' ' + f.name);
    } else if (map[L] !== f.factory_id) {
      result.letters_conflicting.push(L + ': the trip has ' + ftFactoryName_(ix, map[L]) + ', the Factories tab says ' + f.name);
    }
  });
  if (!existed) {
    // Letters in the old table's order of rows.
    var order = old.rows.map(function (r) { return ftLetter_(r.prefix); });
    letters.sort(function (a, b) {
      var ia = order.indexOf(a.letter);
      var ib = order.indexOf(b.letter);
      return (ia < 0 ? 1e6 : ia) - (ib < 0 ? 1e6 : ib);
    });
    ftSetTripLetters_(ix, trip.trip_id, letters);
  }
  // Step 5: active if no trip is (the gate refuses any other active trip).
  if (!ix.activeTrip) {
    trip.status = FT_STATUS_ACTIVE;
    trip.activated_at = new Date().toISOString();
    trip.activated_by = actorName;
    trip.closed_at = '';
    ix.activeTrip = trip;
    result.activated = true;
  }
  // Step 6: the candidates, each resolved as the AWB Generator does.
  var current = ftCurrentTitles_();
  var lines = ftOrderLines_();
  var candidates = [];
  var seen = {};
  var add = function (id) { id = String(id || '').replace(/[^0-9]/g, ''); if (id && !seen[id]) { seen[id] = 1; candidates.push(id); } };
  old.rows.forEach(function (r) { (r.listing_ids || []).forEach(add); });
  try { readAll_(TAB_LISTINGS).forEach(function (r) { add(r.listing_id); }); } catch (e) { /* none */ }
  Object.keys(lines).forEach(add);
  result.candidates = candidates.length;
  var items = candidates.map(function (id) {
    var g = lines[id];
    var codes = g ? Object.keys(g.codes) : [];
    if (codes.length > 1) result.code_mixed++;
    return { listing_id: id, title: g ? g.title : '', current: current[id] || '', codeLetter: codes.length === 1 ? codes[0] : '' };
  });
  var appends = [];
  var now = new Date().toISOString();
  items.forEach(function (it) {
    var id = it.listing_id;
    var eff = effectiveLockOf_(ix.byListing[id] || []);
    if (eff.state === 'locked' || eff.state === 'manual') { result.already_locked++; return; }
    // The title as sold first (what the AWB export carries), then the Listings title.
    var tries = [it.title, it.current].filter(function (t, i, a) { return t && a.indexOf(t) === i; });
    if (!tries.length) tries = [''];
    var res = null;
    var usedTitle = '';
    for (var k = 0; k < tries.length && (!res || res.factory === UNASSIGNED_FACTORY); k++) {
      res = ftPickerResolve_({ listingId: id, product: tries[k], codeLetter: it.codeLetter }, oldPicker);
      usedTitle = tries[k];
    }
    var f = res.factory !== UNASSIGNED_FACTORY ? ix.factoryByName[ftNameKey_(res.factory)] : null;
    var row = null;
    if (f) {
      row = {
        listing_id: id, factory_id: f.factory_id, factory: f.name, trip_id: trip.trip_id, trip: trip.name,
        letter: res.via === 'listing' ? '' : ftLetter_(res.prefix), source: 'migration', locked_at: now, by: actorName,
        // A lock from the Listing IDs cell carries the listing's title too (the Listings title, else as sold):
        // the AWB tools find a listing without a Product ID or a known SKU id by this Title (§2.5).
        title: (res.via === 'listing' ? (it.current || it.title || '') : usedTitle).slice(0, 300),
        note: res.via === 'listing' ? 'Listing IDs cell' : res.via === 'code' ? 'pick code letters' : ''
      };
      result.locks_added++;
    } else {
      var letter = ftLetterOf_(tries).letter || it.codeLetter;
      if (!letter) { result.no_letter++; return; }
      if (eff.state === 'pinned') return;
      row = {
        listing_id: id, factory_id: '', factory: '', trip_id: trip.trip_id, trip: trip.name, letter: letter, source: FT_SOURCE_PIN,
        locked_at: now, by: actorName, title: ftLetterOf_(tries).title.slice(0, 300), note: 'migration: letter not in the table'
      };
      result.pins_added++;
    }
    appends.push(row);
    ftIndexAppend_(ix, row);
  });
  // Step 8 (computed on the dry run too): the AWB tools' reader on the view to be written.
  var viewRows = ftViewRows_(ix);
  result.verify_mismatches = ftVerifyView_(ix, viewRows, items);
  result.view_rows = viewRows.length;
  if (result.verify_mismatches.length) result.ok = false;
  if (dry) return result;

  ftRewriteTab_(ss, FT_TAB_FACTORIES, ix.truth.factories);
  ftRewriteTab_(ss, FT_TAB_TRIPS, ix.truth.trips);
  ftRewriteTab_(ss, FT_TAB_LETTERS, ix.truth.letters);
  // Section 4's one exception: before the AWB tools write this tab, the
  // migration may write its rows in blocks — into rows that exist and whose
  // id columns are plain text first.
  if (appends.length) {
    var lsh = ss.getSheetByName(FT_TAB_LEDGER);
    var head = ftHeadOf_(lsh, FT_TAB_LEDGER);
    var start = lsh.getLastRow() + 1;
    ftEnsureIdRows_(lsh, FT_TAB_LEDGER, head, start, appends.length);
    for (var i = 0; i < appends.length; i += 500) {
      var block = appends.slice(i, i + 500).map(function (r) { return ftRowFor_(FT_TAB_LEDGER, head, r); });
      lsh.getRange(start + i, 1, block.length, head.length).setValues(block);
    }
  }
  // Step 7: the view, from the truth just written (nothing to import: it was built from that very table).
  var fresh = ftReadTruth_(ss);
  var fix = fresh.ok ? ftIndex_(fresh.truth) : ix;
  fix.legacyNames = legacy;
  if (fresh.ok && fresh.truth.ledger.length < ix.truth.ledger.length) {
    warn_('TS-TRP-47', 'Migration: ' + (ix.truth.ledger.length - fresh.truth.ledger.length) + ' ledger row(s) did not read back ' +
      '(an id stored as a number?). See the Listing factory tab.');
    result.ok = false;
  }
  ftRegenerateView_(ss, fix, { skipImport: true });
  var sh = ss.getSheetByName(FACTORIES_TAB);
  var written = ftReadViewBlock_(sh).values;
  result.verify_mismatches = ftVerifyView_(fix, ftNormalView_(written), items);
  if (result.verify_mismatches.length) result.ok = false;
  if (result.verify_mismatches.length) {
    warn_('TS-TRP-36', 'Migration check: the AWB tools\' reader on the new Factories view disagrees with TikShop for ' +
      result.verify_mismatches.length + ' listing(s): ' + result.verify_mismatches.slice(0, 10).map(function (m) {
        return m.listing_id + ' TikShop ' + m.lock + ' / AWB ' + m.old_reader;
      }).join(', '));
  }
  ftBust_();
  logEvent_(actorName, 'factory_trips_migrated', '', FT_MIGRATION_TRIP + ': ' + result.factories_created.length + ' factories created, ' +
    result.letters_added.length + ' letters, ' + result.locks_added + ' locks, ' + result.pins_added + ' pins, ' +
    result.already_locked + ' already locked, ' + result.no_letter + ' without a letter' +
    (result.activated ? ', activated' : '') + (result.ok ? '' : '; ' + result.verify_mismatches.length + ' mismatches'), result.ok ? 'ok' : 'warn');
  return result;
}
