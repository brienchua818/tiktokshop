/**
 * The Sheet as the data store.
 *
 * Tabs are created on demand, so a fresh spreadsheet needs no manual setup —
 * calling setupSheets() once, or just using the app, produces them.
 *
 * Every write goes through LockService. Two people adding SKUs seconds apart
 * during a livestream would otherwise both read the same last row and one
 * would overwrite the other, silently losing a SKU.
 */

function ss_() { return SpreadsheetApp.openById(DATA_SHEET_ID); }

var HEADERS = {};
HEADERS[TAB_LISTINGS] = ['listing_id', 'shop_id', 'brand', 'product_name', 'supplier', 'created_at',
  /**
   * Taken off the app's list, and by whom. The product itself is untouched on
   * TikTok: this only tidies the picker, which otherwise grows by one listing
   * per event for good (Brien, 29 Nov). Blank = on the list.
   */
  'hidden_at', 'hidden_by',
  /**
   * The team's shared order of the Live Listing list (Brien, 9 Dec: "re-order
   * the listings"). A number per row, smaller is higher; blank = never placed,
   * which is every listing added since the last arrange, and those go on top,
   * newest first. Shared, not per phone: everyone on a stream sees one list.
   * Written only by reorderListings_, read by name (see listingOrder_).
   */
  'position'];
HEADERS[TAB_SKUS] = [
  'sku_id', 'listing_id', 'shop_id', 'brand', 'identifier', 'title', 'variant',
  'price', 'stock', 'weight_kg', 'dims_cm', 'tiktok_image_uri', 'photo_url',
  // A 400 px copy of the photo, made on the phone at push time. The purchase
  // order needs a small image (Sheets caps inserted images at 1,000,000
  // pixels) and the phone is the one place that can resize for free.
  'photo_thumb_url',
  'category_id', 'status', 'error', 'tiktok_product_id', 'tiktok_sku_id',
  // When TikTok was first seen returning this variation. The difference
  // between "not shown yet" and "was shown, then removed" — which is the
  // difference between restoring it and resurrecting something deleted on
  // purpose.
  'confirmed_at',
  'idempotency_key', 'created_at', 'pushed_at', 'created_by',
  /**
   * When it was taken off, so "recently removed" can mean recently.
   *
   * `created_at` is when it was listed, which is a different question and the
   * wrong order for a list whose whole purpose is undoing the last mistake.
   */
  'removed_at',
  /**
   * What one unit cost us, and in which currency, as typed when the variation
   * was added (Brien, 29 Nov). Never sent to TikTok. The purchase order
   * multiplies it by units sold. SGD, USD and CNY (9 Dec) are kept apart,
   * never converted: the purchase order is paid in the currency typed.
   */
  'cost', 'cost_currency'
];
HEADERS[TAB_ORDERS] = [
  'order_id', 'shop_id', 'brand', 'status', 'created_at_sgt', 'created_epoch',
  'total', 'currency', 'item_count', 'synced_at'
];
// One row per line item, not per order, because an order can hold items from
// two listings and per-listing figures have to come from the items.
/**
 * Returns and refunds, in their own tab.
 *
 * Separate from Order Items on purpose. The two are written by two different
 * syncs that run at different times, and an order re-synced after a refund
 * would otherwise erase the refund — the exact failure this table exists to
 * prevent. Nothing the order sync does can touch a row here.
 *
 * Keyed by return_line_item_id: one return can cover several line items, and
 * each is refunded or rejected on its own.
 */
HEADERS[TAB_RETURNS] = [
  'return_line_item_id', 'return_id', 'shop_id', 'order_id', 'line_item_id',
  'sku_id', 'seller_sku', 'return_type', 'return_status',
  'refund_total', 'currency', 'create_epoch', 'update_epoch', 'synced_at'
];

HEADERS[TAB_ORDER_ITEMS] = [
  'order_id', 'shop_id', 'listing_id', 'product_name', 'sku_id', 'seller_sku',
  'variation', 'quantity', 'sale_price', 'currency', 'status',
  'created_at_sgt', 'created_epoch',
  // TikTok's own picture of the variation, as sold. Present on every line item,
  // including variations this app never created — which is what makes the
  // purchase order's photo column complete rather than "ours only".
  'sku_image',
  /**
   * The id a RETURN points at, and what that return became.
   *
   * No order status distinguishes a refund from a sale — TikTok's own overview
   * says three times that a fully refunded order lands in COMPLETED, and the
   * line-item enum has no REFUNDED value at all. Refunds live in a separate
   * object, /return_refund/202309/returns/search, whose return_line_items each
   * carry an `order_line_item_id`. Without that id stored here there is nothing
   * to match a refund against, so it is recorded from the first sync onwards.
   *
   * The refund itself is NOT stored on this row. An order is re-synced whenever
   * it changes, and a re-sync rewrites the whole row — so a refund kept here
   * would be wiped by the next shipping update. Returns have their own tab,
   * which the order sync never touches.
   */
  'line_item_id',
  /**
   * The LIVE room the item was bought in; blank when not bought in a LIVE
   * (TikTok, SEA, since 22 Oct 2026). Stored from 29 Nov so live sales can be
   * told apart by room (liveSales_ in Orders.gs). At the END, so the tab is
   * migrated by naming one header cell — ensureHeaders_ appends, rewrites no
   * row — and every older row simply reads blank.
   */
  'room_id'
];
HEADERS[TAB_LOG] = ['timestamp_sgt', 'actor', 'action', 'shop', 'detail', 'result'];
HEADERS[TAB_USERS] = ['email', 'name', 'role', 'first_seen', 'last_seen', 'approved_by', 'note'];

/** Create any missing tab, with a frozen, bold header row. */
function sheet_(name) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (sh) {
    ensureHeaders_(name, sh);
    return sh;
  }
  // Creating a tab is decided under the lock, like migrating one. Two
  // executions that both saw it missing would otherwise both insert it: the
  // second insert throws "already exists", and when the caller is logEvent_ —
  // which takes no lock and swallows its own failures — that line is simply
  // lost. This happens at most once per tab, ever, so the wait costs nothing.
  return withScriptLock_(30000, function () {
    var again = ss.getSheetByName(name);
    if (again) {
      ensureHeaders_(name, again);
      return again;
    }
    var made = ss.insertSheet(name);
    var headers = HEADERS[name] || [];
    if (headers.length) {
      made.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      made.setFrozenRows(1);
    }
    // Drop the default "Sheet1" once a real tab exists, so the file does not
    // open on an empty sheet.
    var first = ss.getSheetByName('Sheet1');
    if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
    SpreadsheetApp.flush();
    return made;
  });
}

/**
 * Everything that must happen after a tab's rows change, in one place.
 *
 * Each cache over a tab is retired here rather than by whoever wrote: the
 * request read memo, the SKU slices (by version), the per-listing sold counts
 * (by version), and sign-in's copy of the Users tab (by version). Callers used
 * to repeat the right subset themselves, and the one that forgot was always
 * the one nobody was looking at.
 */
function tabChanged_(name, skuListings) {
  invalidateRead_(name);
  // A write that names the listings whose rows it touched retires only their
  // slices (29 Nov audit); any other write to the tab retires them all.
  if (name === TAB_SKUS) {
    if (skuListings && skuListings.length) bumpListingSkuVersions_(skuListings);
    else bumpSkuVersion_();
  }
  // A refund changes a sold count as surely as an order does.
  if (name === TAB_ORDER_ITEMS || name === TAB_RETURNS) bumpOrdersVersion_();
  if (name === TAB_USERS) invalidateUsersCache_();
}

/** Tabs whose header row has been checked this execution. One read each. */
var HEADERS_CHECKED_ = {};

/**
 * Re-lay rows written under `have` out in the order of `want`. Pure, so it can
 * be tested without a spreadsheet.
 *
 * A row with any value beyond the width of `have` was written by current code
 * by position, so it is already in the `want` layout and is only trimmed or
 * padded. Every other row is mapped by column name; a name new to `want` is
 * blank, a name dropped from it disappears.
 */
function relayoutRows_(have, want, rows) {
  var oldWidth = have.length;
  return rows.map(function (row) {
    var beyond = row.slice(oldWidth).some(function (v) {
      return v !== undefined && v !== null && String(v) !== '';
    });
    if (beyond) {
      return want.map(function (_, i) {
        return row[i] === undefined || row[i] === null ? '' : row[i];
      });
    }
    var byName = {};
    have.forEach(function (h, i) { if (h) byName[h] = row[i]; });
    return want.map(function (h) {
      return byName[h] === undefined || byName[h] === null ? '' : byName[h];
    });
  });
}

/**
 * Bring a tab's columns up to date with HEADERS when the code has gained,
 * lost or reordered a column since the tab was created.
 *
 * Every read in this file maps a row to fields by POSITION in HEADERS, and
 * every write lays a row out the same way. That is fine while the tab was
 * created by the same code. It silently goes wrong the moment a column is
 * added: the header row still says the old names, rows written before the
 * change are one shape and rows written after are another, and a read
 * shifts the old ones — tiktok_sku_id came back holding an idempotency key,
 * confirmed_at a creation date. Nothing threw. The wrong values simply flowed
 * into decisions about what is on TikTok.
 *
 * So the header row is treated as the record of the shape the data was
 * written in, and rows are re-laid-out by NAME against it. A row that has
 * values beyond the old header's width can only have been written by the new
 * code (there was nowhere else for them to come from), so it is already in
 * the new shape and is kept as it is.
 */
function ensureHeaders_(name, sh) {
  if (HEADERS_CHECKED_[name]) return;
  HEADERS_CHECKED_[name] = true;
  var want = HEADERS[name];
  if (!want || !want.length) return;

  // The grid first. A new tab is 26 columns wide, and SKUs reached 27 with
  // cost (29 Nov): every read below asks for want.length columns, and asking
  // past the grid throws ("outside the dimensions of the sheet") on EVERY
  // request to the tab, not just this one. Adding blank columns on the right
  // moves nothing.
  widenGrid_(sh, want.length);

  var readHeader = function () {
    var width = Math.max(sh.getLastColumn(), want.length);
    var have = sh.getRange(1, 1, 1, width).getValues()[0]
      .map(function (h) { return String(h || '').trim(); });
    while (have.length && !have[have.length - 1]) have.pop();
    // Current, too, when the tab has every column this code knows, in order,
    // plus more at the end: a later build added them. Re-laying the tab to
    // this code's shape would drop them, which is how running an older build
    // against a newer sheet destroys data (review, 29 Nov). Writes here fill
    // only this code's columns, so the extra ones are left exactly as they are.
    var known = have.slice(0, want.length).join('\u0001') === want.join('\u0001');
    return { have: have, width: width, current: known && have.length >= want.length };
  };

  // Cheap check outside the lock, so the common case costs one read and no
  // lock. Then the SAME check again inside it: on 7 Sep three requests from
  // one phone arrived within four seconds, each read the old header before
  // the first had written the new one, and the migration ran three times.
  // Re-laying rows out against a header that is no longer theirs is exactly
  // the corruption this function exists to repair, so the decision to
  // migrate is only ever taken while holding the lock.
  if (readHeader().current) return;

  withScriptLock_(30000, function () {
    var h = readHeader();
    if (h.current) return;
    var have = h.have;
    var width = h.width;
    var lastRow = sh.getLastRow();
    var oldWidth = have.length;

    // New columns only at the end, everything else where it was: name the
    // new header cells and stop. Every existing row is already laid out
    // right, and its new cells are blank, which is what "no value yet" is.
    // Rewriting 1,000+ rows to change nothing in them is the slow, risky path,
    // kept for a real re-ordering.
    if (have.length && have.length < want.length &&
        have.join('\u0001') === want.slice(0, have.length).join('\u0001')) {
      sh.getRange(1, have.length + 1, 1, want.length - have.length)
        .setValues([want.slice(have.length)]).setFontWeight('bold');
      SpreadsheetApp.flush();
      tabChanged_(name);
      logEvent_('system', 'migrate_headers', '',
        name + ': ' + oldWidth + ' -> ' + want.length + ' columns, appended, no rows rewritten', 'ok');
      return;
    }
    var rows = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, width).getValues() : [];

    var out = relayoutRows_(have, want, rows);

    // Header first, then every row in the new layout, then anything left over
    // to the right is cleared so a stale column cannot be read back later.
    sh.getRange(1, 1, 1, width).clearContent();
    sh.getRange(1, 1, 1, want.length).setValues([want]).setFontWeight('bold');
    if (out.length) {
      sh.getRange(2, 1, out.length, width).clearContent();
      sh.getRange(2, 1, out.length, want.length).setValues(out);
    }
    SpreadsheetApp.flush();
    // The columns themselves moved, so anything read earlier in this request
    // is laid out differently from what is now on the tab.
    tabChanged_(name);
    logEvent_('system', 'migrate_headers', '',
      name + ': ' + oldWidth + ' -> ' + want.length + ' columns, ' + out.length + ' rows', 'ok');
  });
}

/**
 * Make sure the tab's grid has at least `cols` columns, adding blank ones on
 * the right if not. Never removes any.
 */
function widenGrid_(sh, cols) {
  if (typeof sh.getMaxColumns !== 'function') return;
  var max = sh.getMaxColumns();
  if (max < cols) sh.insertColumnsAfter(max, cols - max);
}

/** Run once to lay the spreadsheet out. Safe to re-run. */
function setupSheets() {
  requireOwnerRun_('setupSheets');
  [TAB_LISTINGS, TAB_SKUS, TAB_ORDERS, TAB_ORDER_ITEMS, TAB_RETURNS, TAB_LOG, TAB_USERS]
    .forEach(function (n) { sheet_(n); });
  ensureOwner_();
  logEvent_('system', 'setup_sheets', '', 'Tabs ensured', 'ok');
  return 'Sheets ready: ' + ss_().getUrl();
}

/**
 * Append rows under the script lock, so concurrent writers cannot clobber
 * each other.
 *
 * Goes through withScriptLock_ rather than taking the lock directly, because
 * this is almost always called from inside a write action that already holds
 * it — see Lock.gs for why nesting the lock is a trap.
 */
function appendRows_(name, rows, skuListings) {
  if (!rows.length) return;
  withScriptLock_(30000, function () {
    var sh = sheet_(name);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    SpreadsheetApp.flush();
  });
  // Anyone registered, including the seeded owner: sign-in's cached copy of
  // the Users tab must see them on the next request. See usersForAuth_.
  // `skuListings`: the listings the new SKU rows belong to (recordSku_).
  tabChanged_(name, skuListings);
}

/**
 * One read of a tab per request.
 *
 * `readAll_` pulls EVERY row of a tab — every SKU ever written, across every
 * listing and every shop — and one `listingState` was paying for that three
 * times: once for its own rows, once more after writing an update, and a third
 * time inside the sold-count resolution. Plus the whole Order Items tab. Brien,
 * 15 Sep 7:13pm, forty seconds into a broadcast: "listingState gave no reply
 * after 40s".
 *
 * An Apps Script execution serves exactly one request and then ends, so this
 * cache lives and dies with that request. It can never serve one person's data
 * to another, and it cannot go stale across requests because it does not
 * survive one.
 *
 * Within a request it MUST be invalidated on write, or a read-then-write-then-
 * read would act on rows that no longer exist — and in this app that pattern
 * decides which variations are carried forward, where a stale answer deletes
 * SKUs. So every writer clears it, including the two outside this file
 * (setRole, and the last_seen stamp on every request).
 */
var READ_CACHE_ = {};

/** Drop a tab from the request cache. No argument drops everything. */
function invalidateRead_(name) {
  if (name) delete READ_CACHE_[name];
  else READ_CACHE_ = {};
}

/**
 * A timestamp as an ISO string, whatever the cell actually holds.
 *
 * Sheets converts an ISO-8601 string into a real date cell on write, so
 * `getValues()` hands back a Date object rather than the text that was
 * written. `String(date)` then produces "Sun Sep 13 2026 22:00:00 GMT+0800",
 * and the app sorted its listing on exactly that — alphabetically, by WEEKDAY
 * NAME. The 13th came before the 14th because "Sun" beats "Mon".
 *
 * Brien, 16 Sep: the newest variation was not at the top, and the order
 * reshuffled when he changed tabs and came back. Both are this.
 *
 * Robust to either shape on purpose: a cell may hold a Date, or a string the
 * Sheet declined to parse, or nothing. The one thing that must never leave
 * this backend is a timestamp that does not sort.
 */
function isoOf_(value) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return isNaN(value.getTime()) ? '' : value.toISOString();
  }
  var text = String(value).trim();
  if (!text) return '';
  // Already ISO: left exactly as it is, so a value that never went through a
  // cell is not rewritten and cannot drift by a millisecond.
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text;
  var parsed = new Date(text);
  return isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function readAll_(name) {
  if (Object.prototype.hasOwnProperty.call(READ_CACHE_, name)) return READ_CACHE_[name];
  var sh = sheet_(name);
  var last = sh.getLastRow();
  if (last < 2) {
    READ_CACHE_[name] = [];
    return READ_CACHE_[name];
  }
  var headers = HEADERS[name];
  var values = sh.getRange(2, 1, last - 1, headers.length).getValues();
  READ_CACHE_[name] = values.map(function (row) {
    var o = {};
    headers.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  });
  return READ_CACHE_[name];
}

/**
 * The activity log.
 *
 * Brien asked for a record of what is happening. Every action lands here with
 * who did it, so "who listed this, and when" has an answer — the app being
 * replaced had no notion of a user at all.
 */
function logEvent_(actor, action, shop, detail, result, maxLen) {
  /**
   * One row, appended atomically, without the script lock.
   *
   * This went through appendRows_, which takes the script lock for up to
   * THIRTY seconds — because appendRows_ finds the last row and writes after
   * it, and two writers doing that at once could overwrite each other. Inside
   * a push that cost nothing (the lock is re-entrant), but READS that log a
   * warning hold no lock, and several warn on every call: TS-ORD-27 fires on
   * every refresh of a listing with undated order lines. So a listing refresh
   * during somebody else's push could wait up to half a minute to write one
   * log line, then give up silently.
   *
   * `Sheet.appendRow` finds the end and writes in ONE server-side call, so
   * there is no "read the last row, then write after it" gap for another
   * writer to fall into. Older revisions of Google's reference said so in as
   * many words ("This operation is atomic"); the current page no longer
   * states it, so this rests on long-standing behaviour rather than a
   * documented guarantee — which is acceptable for a log line and would not
   * be for business rows, which still go through appendRows_ under the lock.
   * The Log tab is never read by the app, so there is no read cache to clear.
   */
  try {
    sheet_(TAB_LOG).appendRow([
      Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyyy-MM-dd HH:mm:ss'),
      actor || 'unknown',
      action,
      shop || '',
      // 500 unless the caller needs more (clientLog's batch of 20 attempts).
      String(detail || '').slice(0, maxLen || 500),
      result || ''
    ]);
  } catch (e) {
    // Logging must never break the thing it is logging.
    console.error('log failed: ' + e);
  }
}

// ── listings ─────────────────────────────────────────────────────────
/**
 * A shop's listings, newest first — by the instant, not by the text.
 *
 * This sorted on `String(created_at)`. Sheets turns an ISO string into a Date
 * object when it is written, so that string was "Wed Sep 23 2026 ..." and the
 * listing picker was ordered by WEEKDAY NAME — the same fault that once sorted
 * the variation list, fixed there and left here. `isoOf_` gives one comparable
 * shape whether the cell holds a Date or a string; a listing with no usable
 * time sorts last rather than wherever its garbage happened to land.
 */
function listListings_(shopId) {
  var when = function (r) {
    var t = Date.parse(isoOf_(r.created_at));
    return isNaN(t) ? -Infinity : t;
  };
  return readAll_(TAB_LISTINGS)
    .filter(function (r) { return String(r.shop_id) === String(shopId); })
    .sort(function (a, b) { return when(b) - when(a); });
}

function addListing_(shopId, listingId, actor, productName) {
  var shop = shopById_(shopId);
  if (!shop) throw fail_('TS-SHT-01', 'Unknown shop: ' + shopId);

  var existing = listListings_(shopId).filter(function (r) {
    return String(r.listing_id) === String(listingId);
  })[0];
  // Adding a listing that was taken off the list puts it back, rather than
  // answering "already added" about something nobody can see.
  if (existing && String(existing.hidden_at || '')) return setListingHidden_(listingId, false, actor);
  if (existing) return existing;

  // The picker already knows the name, so it sends it. A hand-typed id does
  // not, and a card showing nothing but a nineteen-digit number is no use to
  // someone choosing between streams — so it is looked up. Failing that lookup
  // must not stop the listing being added: an unnamed stream still works, and
  // refusing one because TikTok was slow would be the worse outcome.
  var name = String(productName || '').trim();
  if (!name) {
    try {
      name = ttGetProduct_(shopId, String(listingId)).title || '';
    } catch (e) {
      logEvent_(actor, 'add_listing_name_lookup', shop.brand, String(e), 'warn');
    }
  }

  var row = {
    listing_id: String(listingId),
    shop_id: shopId,
    brand: shop.brand,
    product_name: name,
    supplier: '',
    created_at: new Date().toISOString()
  };
  appendRows_(TAB_LISTINGS, [HEADERS[TAB_LISTINGS].map(function (h) { return row[h]; })]);
  logEvent_(actor, 'add_listing', shop.brand, 'listing ' + listingId, 'ok');
  return row;
}

/**
 * Take a listing off the app's list, or put it back. Returns the row.
 *
 * Only the app's own record changes: the product, its variations and its sales
 * stay on TikTok, and its orders stay in the export. Runs under the write lock
 * (WRITE_ACTIONS), so positions read here cannot shift before the write.
 */
function setListingHidden_(listingId, hidden, actor) {
  var id = String(listingId || '');
  if (!id) throw fail_('TS-SHT-12', 'Which listing? No listing id was sent.');
  invalidateRead_(TAB_LISTINGS);
  var rows = readAll_(TAB_LISTINGS);
  var at = -1;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].listing_id) === id) { at = i; break; }
  }
  if (at < 0) throw fail_('TS-SHT-13', 'Listing ' + id + ' is not on the app\'s list.');
  var row = rows[at];
  var when = hidden ? new Date().toISOString() : '';
  var who = hidden ? String(actor || '') : '';
  var headers = HEADERS[TAB_LISTINGS];
  var sh = sheet_(TAB_LISTINGS);
  sh.getRange(at + 2, headers.indexOf('hidden_at') + 1).setValue(when);
  sh.getRange(at + 2, headers.indexOf('hidden_by') + 1).setValue(who);
  SpreadsheetApp.flush();
  tabChanged_(TAB_LISTINGS);
  logEvent_(actor, hidden ? 'hide_listing' : 'show_listing', String(row.brand || ''),
    id + (row.product_name ? ' "' + row.product_name + '"' : ''), 'ok');
  var out = {};
  headers.forEach(function (h) { out[h] = row[h]; });
  out.hidden_at = when;
  out.hidden_by = who;
  return out;
}

/** The most listings one hide or put-back may name at once. */
var HIDE_BATCH_MAX = 300;

/**
 * Take several listings off the app's list at once, or put them back (Brien,
 * 9 Dec: "hide multiple listings at once"). The same change as
 * setListingHidden_, row for row: the two hidden_* cells and nothing else, one
 * Log line per listing. One read, one flush, under the one write lock the
 * action already holds (WRITE_ACTIONS), so 30 listings cost one request.
 *
 * Idempotent: a listing already in the asked-for state is left exactly as it
 * is (its hidden_at keeps the original time) and reported `unchanged`, so a
 * resend after a lost reply changes nothing. A listing that cannot be changed
 * is reported on its own line; the rest still go through.
 *
 * `ids` is an array or a comma-separated string (a GET carries no array).
 * Returns { results: [{ listing_id, ok, unchanged?, hidden_at, hidden_by,
 * code?, error? }], changed, failed }.
 */
function setListingsHidden_(ids, hidden, actor) {
  var list = listingIdList_(ids);
  if (!list.length) throw fail_('TS-SHT-14', 'Which listings? No listing ids were sent.');
  if (list.length > HIDE_BATCH_MAX) {
    throw fail_('TS-SHT-15', list.length + ' listings at once is more than ' + HIDE_BATCH_MAX + '. Nothing was changed.');
  }
  invalidateRead_(TAB_LISTINGS);
  var rows = readAll_(TAB_LISTINGS);
  var at = {};
  rows.forEach(function (r, i) { if (!(String(r.listing_id) in at)) at[String(r.listing_id)] = i; });
  var headers = HEADERS[TAB_LISTINGS];
  var colAt = headers.indexOf('hidden_at') + 1;
  var colBy = headers.indexOf('hidden_by') + 1;
  var sh = sheet_(TAB_LISTINGS);
  var when = hidden ? new Date().toISOString() : '';
  var who = hidden ? String(actor || '') : '';
  var results = [];
  var wrote = [];
  list.forEach(function (id) {
    var i = at[id];
    if (i === undefined) {
      results.push({ listing_id: id, ok: false, code: 'TS-SHT-20', error: 'Listing ' + id + ' is not on the app\'s list.' });
      return;
    }
    var row = rows[i];
    var isHidden = Boolean(String(row.hidden_at || ''));
    if (isHidden === Boolean(hidden)) {
      results.push({ listing_id: id, ok: true, unchanged: true,
        hidden_at: isoOf_(row.hidden_at), hidden_by: String(row.hidden_by || '') });
      return;
    }
    try {
      // hidden_at and hidden_by sit side by side: one write per row.
      if (colBy === colAt + 1) sh.getRange(i + 2, colAt, 1, 2).setValues([[when, who]]);
      else {
        sh.getRange(i + 2, colAt).setValue(when);
        sh.getRange(i + 2, colBy).setValue(who);
      }
      row.hidden_at = when;
      row.hidden_by = who;
      wrote.push(row);
      results.push({ listing_id: id, ok: true, hidden_at: when, hidden_by: who });
    } catch (e) {
      var coded = codeOf_(e);
      results.push({ listing_id: id, ok: false, code: coded && coded !== 'TS-UNC-00' ? coded : 'TS-SHT-16',
        error: 'Could not change ' + id + ': ' + (e && e.message ? e.message : e) });
    }
  });
  if (wrote.length) {
    SpreadsheetApp.flush();
    tabChanged_(TAB_LISTINGS);
  }
  wrote.forEach(function (row) {
    logEvent_(actor, hidden ? 'hide_listing' : 'show_listing', String(row.brand || ''),
      String(row.listing_id) + (row.product_name ? ' "' + row.product_name + '"' : '') + ' (one of ' + list.length + ')', 'ok');
  });
  results.filter(function (r) { return !r.ok; }).forEach(function (r) {
    logEvent_(actor, hidden ? 'hide_listing' : 'show_listing', '', r.listing_id + ': [' + r.code + '] ' + r.error, 'error');
  });
  return {
    results: results,
    changed: wrote.length,
    failed: results.filter(function (r) { return !r.ok; }).length
  };
}

/** Listing ids from an array or a comma-separated string: trimmed, unique, in order. */
function listingIdList_(ids) {
  var raw = Array.isArray(ids) ? ids : String(ids || '').split(',');
  var seen = {};
  var out = [];
  raw.forEach(function (x) {
    var id = String(x === null || x === undefined ? '' : x).trim();
    if (!id || seen[id]) return;
    seen[id] = true;
    out.push(id);
  });
  return out;
}

/**
 * A shop's listings in the team's shared order: listings never placed (blank
 * position, so added since the last arrange) on top, newest first; then by
 * position; equal positions newest first. Hidden listings keep their place, so
 * putting one back returns it to where it was. Returns the rows.
 *
 * The phone sorts the same way (src/live-listing/listOrder.ts sharedOrder), so
 * what it shows before and after a save agree.
 */
function listingOrder_(rows) {
  var when = function (r) {
    var t = Date.parse(isoOf_(r.created_at));
    return isNaN(t) ? -Infinity : t;
  };
  var pos = function (r) {
    var v = r.position;
    if (v === '' || v === null || v === undefined) return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  };
  return rows.slice().sort(function (a, b) {
    var pa = pos(a), pb = pos(b);
    if (pa === null && pb !== null) return -1;
    if (pb === null && pa !== null) return 1;
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    var d = when(b) - when(a);
    if (d) return d > 0 ? 1 : -1;
    return String(a.listing_id) < String(b.listing_id) ? -1 : String(a.listing_id) > String(b.listing_id) ? 1 : 0;
  });
}

/**
 * Apply moves to an order of ids. Each move is { id, after, before }: put `id`
 * straight after `after` (blank = at the top), or, if `after` is no longer in
 * the list, straight before `before`; failing both, where the phone put it is
 * unknown, so it stays where it is.
 *
 * This is the conflict rule (two phones arranging during one stream): a move
 * is replayed against the CURRENT order by its neighbours, not by an index or
 * a whole list from the phone. Someone else's move in the meantime is kept,
 * and this one still lands next to the listing the person dropped it beside.
 * Ids not in `order` are ignored. Pure; the phone runs the same rule.
 */
function applyListingMoves_(order, moves) {
  var out = order.slice();
  (moves || []).forEach(function (m) {
    var id = String((m && m.id) || '');
    var from = out.indexOf(id);
    if (!id || from < 0) return;
    var after = m.after === undefined || m.after === null ? null : String(m.after);
    var before = m.before === undefined || m.before === null ? null : String(m.before);
    if (after === id || before === id) return;
    var rest = out.slice(0, from).concat(out.slice(from + 1));
    var to = -1;
    if (after === '') to = 0;
    else if (after !== null && rest.indexOf(after) >= 0) to = rest.indexOf(after) + 1;
    else if (before !== null && before !== '' && rest.indexOf(before) >= 0) to = rest.indexOf(before);
    else if (before === '') to = rest.length;
    if (to < 0) return;
    rest.splice(to, 0, id);
    out = rest;
  });
  return out;
}

/** The most moves one arrange may send. */
var REORDER_MOVES_MAX = 200;

/**
 * Save a change to the team's order of a shop's listings (Brien, 9 Dec).
 *
 * `moves` as applyListingMoves_ takes them, as an array or a JSON string. Runs
 * under the write lock (WRITE_ACTIONS): reads the order as it is NOW, applies
 * the moves by neighbour, renumbers the shop's rows 1..n and writes the
 * position column in one call. Other shops' rows are written back unchanged.
 * Sending the same moves twice gives the same order, so a resend after a lost
 * reply is harmless. One Log line per moved listing.
 *
 * Returns { shop_id, order: [listing ids, hidden ones included], moved }.
 */
function reorderListings_(shopId, moves, actor) {
  var shop = shopById_(shopId);
  if (!shop) throw fail_('TS-SHT-17', 'Unknown shop: ' + shopId);
  var list = moves;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (e) {
      throw fail_('TS-SHT-21', 'The new order could not be read, so nothing was changed.');
    }
  }
  if (!Array.isArray(list) || !list.length) throw fail_('TS-SHT-18', 'No move was sent, so nothing was changed.');
  if (list.length > REORDER_MOVES_MAX) {
    throw fail_('TS-SHT-19', list.length + ' moves at once is more than ' + REORDER_MOVES_MAX + '. Nothing was changed.');
  }

  invalidateRead_(TAB_LISTINGS);
  var rows = readAll_(TAB_LISTINGS);
  var mine = rows.filter(function (r) { return String(r.shop_id) === String(shopId); });
  var before = listingOrder_(mine).map(function (r) { return String(r.listing_id); });
  var after = applyListingMoves_(before, list);

  // Renumber the whole shop, so the order is total and the next save starts
  // from a clean 1..n. Only the position column is written, in one call.
  var rank = {};
  after.forEach(function (id, i) { rank[id] = i + 1; });
  var headers = HEADERS[TAB_LISTINGS];
  var col = headers.indexOf('position') + 1;
  var changed = false;
  var column = rows.map(function (r) {
    if (String(r.shop_id) !== String(shopId)) return [r.position === undefined ? '' : r.position];
    var want = rank[String(r.listing_id)];
    if (Number(r.position) !== want || r.position === '' || r.position === null) changed = true;
    return [want];
  });
  if (changed && column.length) {
    sheet_(TAB_LISTINGS).getRange(2, col, column.length, 1).setValues(column);
    SpreadsheetApp.flush();
    tabChanged_(TAB_LISTINGS);
  }

  var moved = [];
  list.forEach(function (m) {
    var id = String((m && m.id) || '');
    if (!id || before.indexOf(id) < 0 || moved.indexOf(id) >= 0) return;
    moved.push(id);
  });
  var name = {};
  mine.forEach(function (r) { name[String(r.listing_id)] = String(r.product_name || ''); });
  moved.forEach(function (id) {
    var i = after.indexOf(id);
    var from = before.indexOf(id);
    if (i === from) return;
    logEvent_(actor, 'reorder_listing', shop.brand,
      id + (name[id] ? ' "' + name[id] + '"' : '') + ': ' + (from + 1) + ' -> ' + (i + 1) + ' of ' + after.length, 'ok');
  });
  return { shop_id: String(shopId), order: after, moved: moved.length };
}

/**
 * Keep the app's listing names in step with TikTok.
 *
 * A listing's name was copied from TikTok once, when it was added, and never
 * read again — so renaming a product in Seller Center left the app showing
 * the old name for good (Brien, 17 Oct). TikTok is the owner of the name; this
 * is a copy, refreshed whenever TikTok's answer is in hand anyway.
 *
 * `names` is { listing_id: title }. Blank titles are ignored — a failed or
 * partial read must never blank a name that was fine. Written under the lock
 * but never WAITING for it: a push mid-stream holds the lock, and a name can
 * just as well be saved on the next read. Returns how many rows changed.
 */
function saveListingNames_(names) {
  var wanted = {};
  Object.keys(names || {}).forEach(function (id) {
    var title = String(names[id] || '').trim();
    if (id && title) wanted[String(id)] = title;
  });
  if (!Object.keys(wanted).length) return 0;

  // Cheap check first, from this request's read: usually nothing has changed.
  var stale = readAll_(TAB_LISTINGS).some(function (r) {
    var want = wanted[String(r.listing_id)];
    return want !== undefined && String(r.product_name || '').trim() !== want;
  });
  if (!stale) return 0;

  var changed = withScriptLockOptional_(0, function () {
    // Positions re-read under the lock, so a row appended meanwhile cannot
    // shift what is written where.
    invalidateRead_(TAB_LISTINGS);
    var rows = readAll_(TAB_LISTINGS);
    var col = HEADERS[TAB_LISTINGS].indexOf('product_name') + 1;
    var sh = sheet_(TAB_LISTINGS);
    var renamed = [];
    var shops = {};
    rows.forEach(function (r, i) {
      var want = wanted[String(r.listing_id)];
      if (want === undefined || String(r.product_name || '').trim() === want) return;
      sh.getRange(i + 2, col).setValue(want);
      shops[String(r.shop_id)] = true;
      renamed.push(String(r.listing_id) + ': "' + String(r.product_name || '') + '" -> "' + want + '"');
    });
    if (renamed.length) {
      SpreadsheetApp.flush();
      tabChanged_(TAB_LISTINGS);
      // The picker's saved answer for these shops is now older than the Sheet,
      // and would put the old name back over the new one for ten minutes.
      // Called from refreshListingNames_ this runs before its own put, so the
      // fresh answer is still saved.
      try {
        var cache = CacheService.getScriptCache();
        Object.keys(shops).forEach(function (s) { cache.remove('listingNames:' + s); });
      } catch (e) { /* it expires on its own */ }
      logEvent_('system', 'rename_listing', '', renamed.join('; ').slice(0, 480), 'ok');
    }
    return renamed.length;
  });
  return changed || 0;
}

/** A variation with this many or fewer left counts as low (0 included). */
var LOW_STOCK_AT = 2;

/**
 * A listing's stock from one TikTok product read: units left over every
 * variation, how many variations, how many are low (LOW_STOCK_AT or fewer),
 * how many are out. The first warehouse's quantity, as ttProductFrom_ reads
 * it. Null when the read carried no variations to count.
 */
function listingStockFigures_(skus) {
  if (!Array.isArray(skus) || !skus.length) return null;
  var left = 0, low = 0, out = 0;
  skus.forEach(function (raw) {
    var inventory = ((raw && raw.inventory) || [])[0] || {};
    var q = Number(inventory.quantity || 0);
    if (!isFinite(q) || q < 0) q = 0;
    left += q;
    if (q <= LOW_STOCK_AT) low++;
    if (q === 0) out++;
  });
  return { left: left, variations: skus.length, low: low, out: out };
}

/** Listings whose names are refreshed per call, from the top of the list. */
var LISTING_NAME_REFRESH_MAX = 40;
/** How long a shop's refreshed names are trusted before TikTok is asked again. */
var LISTING_NAME_TTL_S = 600;

/**
 * Every listing's current name on TikTok, for the listing picker.
 *
 * Asked for by the phone AFTER the picker has drawn from the Sheet, so a slow
 * TikTok never delays opening the app — the names correct themselves a
 * moment later. Product reads go out in parallel batches; the answer is kept
 * for ten minutes per shop, so reopening the picker costs nothing. A listing
 * TikTok cannot read (deleted, or the shop's token lapsed) keeps its name.
 */
function refreshListingNames_(shopId) {
  var shop = shopById_(shopId);
  if (!shop) throw fail_('TS-SHT-07', 'Unknown shop: ' + shopId);

  var key = 'listingNames:' + shopId;
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get(key);
    // An answer saved by a backend from before the stock figures is asked
    // again rather than served without them for ten minutes.
    var saved = hit ? JSON.parse(hit) : null;
    if (saved && saved.stock) return saved;
  } catch (e) {
    // No cache: ask TikTok, as below.
  }

  // The listings at the top of the list as the team sees it (shared order,
  // hidden ones left out): those are the names and stock on screen.
  var ids = listingOrder_(listListings_(shopId).filter(function (r) { return !String(r.hidden_at || ''); }))
    .slice(0, LISTING_NAME_REFRESH_MAX)
    .map(function (r) { return String(r.listing_id); })
    .filter(function (id) { return /^\d+$/.test(id); });

  var names = {};
  // Stock per listing from the same reads (9 Dec, the list's "Low stock"
  // sort): no extra TikTok call. Only listings TikTok answered for.
  var stock = [];
  for (var at = 0; at < ids.length; at += 20) {
    var batch = ids.slice(at, at + 20);
    var answers;
    try {
      answers = ttFetchAll_(batch.map(function (id) { return ttProductRequest_(shopId, id, true); }));
    } catch (e) {
      warn_('TS-SHT-08', shop.brand + ': could not read listing names from TikTok: ' + e);
      continue;
    }
    answers.forEach(function (r, i) {
      var title = r && r.code === 0 && r.data ? String(r.data.title || '').trim() : '';
      if (title) names[batch[i]] = title;
      var figures = r && r.code === 0 && r.data ? listingStockFigures_(r.data.skus) : null;
      if (figures) { figures.listing_id = batch[i]; stock.push(figures); }
    });
  }

  saveListingNames_(names);
  var out = {
    names: Object.keys(names).map(function (id) { return { listing_id: id, product_name: names[id] }; }),
    stock: stock,
    stock_low_at: LOW_STOCK_AT,
    checked_at: new Date().toISOString()
  };
  try { if (cache) cache.put(key, JSON.stringify(out), LISTING_NAME_TTL_S); } catch (e) { /* best effort */ }
  return out;
}

// ── SKUs ─────────────────────────────────────────────────────────────
/**
 * One listing's SKU rows, without reading every SKU ever written.
 *
 * `readAll_(TAB_SKUS)` pulls the WHOLE tab — every row, every listing, every
 * shop — and a listing is reused across streams, so that tab only grows. It
 * was fast in the first week because there was nothing in it. By 15 Sep I12
 * alone carried 153 rows and a refresh took forty seconds. Nothing was getting
 * slower; the Sheet was getting fuller, and the cost of a read had nothing to
 * do with the listing being read.
 *
 * So a listing's rows are cached, and the SAFETY is in the key rather than in
 * anyone remembering to clear it: the key carries a version number that every
 * write to the tab bumps. After a write the old key is simply unreachable —
 * there is no stale entry to read, because nothing looks for it any more. That
 * matters more here than speed does: these rows decide which variations are
 * carried forward on the next push, and TikTok deletes any SKU absent from a
 * partial edit, so reading a row that no longer exists deletes a variation.
 *
 * Values are chunked because CacheService caps one value at 100 KB and a busy
 * listing exceeds that. The chunk count is stored with the key, so a partially
 * evicted entry reads as a miss rather than as a short listing — which would
 * be the same deletion bug by another route.
 */
var SKU_CACHE_TTL_S = 21600; // Six hours, CacheService's maximum.
var SKU_CACHE_CHUNK = 90000; // Under the 100 KB per-value cap, with headroom.
var SKU_TAB_VERSION_KEY = 'SKUS_VERSION';

/**
 * A version per listing, as well as the one for the whole tab (29 Nov audit).
 *
 * With one counter, every push and every confirmed_at stamp on one phone's
 * listing retired the other phone's slice too, so during a two-phone stream
 * both re-read the whole SKUs tab on nearly every poll and push. Now a slice
 * is keyed on two numbers:
 *
 *   - SKUS_SLICES_VERSION, bumped by any write that cannot say which
 *     listings it touched (a header migration, a raw append) — every slice
 *     goes, exactly as before;
 *   - SKUS_VERSION:<listing>, bumped by a write that can: recordSku_ (the new
 *     row's own listing) and markSkus_ (the listing_id it reads off each row
 *     it changes, and the new one if a patch moves it — so a row moved
 *     between listings retires both slices, and can never be read twice).
 *
 * SKUS_VERSION itself still moves on EVERY write, scoped or not: pushedToday_
 * counts across the whole shop and is keyed on it.
 */
var SKU_SLICES_VERSION_KEY = 'SKUS_SLICES_VERSION';
/**
 * Every listing's own counter, in ONE property as JSON, not one property per
 * listing: Script Properties past fifty made the editor read-only for Brien
 * (29 Nov), and a property per listing ever pushed would grow without end.
 * Trimmed to the most recently bumped LISTING_VERSIONS_KEEP; a listing that
 * falls off reads as 0, and the slices version moving on the trim retires its
 * old slice, so it is read afresh rather than served stale.
 */
var SKU_LISTING_VERSIONS_KEY = 'SKUS_LISTING_VERSIONS';
var LISTING_VERSIONS_KEEP = 150;
/**
 * The SKUS_VERSION the scoped counters were last brought up to. A write by
 * code that predates them (a push still running on the old deployment when
 * the new one is saved, or a rollback) moves only SKUS_VERSION; the mismatch
 * then puts SKUS_VERSION into every slice key, so nothing cached before it is
 * served after it (review, 29 Nov audit).
 */
var SKU_SCOPED_AT_KEY = 'SKUS_SCOPED_AT';

function listingVersions_(props) {
  try {
    var m = JSON.parse(props.getProperty(SKU_LISTING_VERSIONS_KEY) || '{}');
    return m && typeof m === 'object' ? m : {};
  } catch (e) {
    return {};
  }
}

/** Bumped by a write to the SKUs tab that names no listing: retires every cached slice. */
function bumpSkuVersion_() {
  var props = PropertiesService.getScriptProperties();
  var next = Number(props.getProperty(SKU_TAB_VERSION_KEY) || 0) + 1;
  props.setProperty(SKU_TAB_VERSION_KEY, String(next));
  props.setProperty(SKU_SLICES_VERSION_KEY, String(Number(props.getProperty(SKU_SLICES_VERSION_KEY) || 0) + 1));
  props.setProperty(SKU_SCOPED_AT_KEY, String(next));
  return next;
}

/** Bumped by a write that touched only these listings' rows: retires only their slices. */
function bumpListingSkuVersions_(listingIds) {
  var props = PropertiesService.getScriptProperties();
  var next = Number(props.getProperty(SKU_TAB_VERSION_KEY) || 0) + 1;
  props.setProperty(SKU_TAB_VERSION_KEY, String(next));
  var map = listingVersions_(props);
  var stamp = Date.now();
  listingIds.forEach(function (id) {
    var k = String(id);
    var was = map[k] || { v: 0 };
    map[k] = { v: Number(was.v || 0) + 1, t: stamp };
  });
  var keys = Object.keys(map);
  if (keys.length > LISTING_VERSIONS_KEEP) {
    keys.sort(function (x, y) { return (map[y].t || 0) - (map[x].t || 0); });
    keys.slice(LISTING_VERSIONS_KEEP).forEach(function (k) { delete map[k]; });
    // A dropped listing would read 0 again: retire every slice once instead.
    props.setProperty(SKU_SLICES_VERSION_KEY, String(Number(props.getProperty(SKU_SLICES_VERSION_KEY) || 0) + 1));
  }
  props.setProperty(SKU_LISTING_VERSIONS_KEY, JSON.stringify(map));
  props.setProperty(SKU_SCOPED_AT_KEY, String(next));
  return next;
}

function skuVersion_() {
  return Number(PropertiesService.getScriptProperties().getProperty(SKU_TAB_VERSION_KEY) || 0);
}

/** The version a listing's cached slice is keyed on. */
function skuSliceVersion_(listingId) {
  var props = PropertiesService.getScriptProperties();
  var all = Number(props.getProperty(SKU_TAB_VERSION_KEY) || 0);
  var scoped = Number(props.getProperty(SKU_SCOPED_AT_KEY) || 0);
  var own = listingVersions_(props)[String(listingId)];
  return Number(props.getProperty(SKU_SLICES_VERSION_KEY) || 0) + '.' +
    Number(own ? own.v : 0) + (all === scoped ? '' : '.g' + all);
}

/**
 * The same arrangement for the sold counts, which are built from Order Items
 * and Returns. See variationSalesCached_.
 */
var ORDERS_VERSION_KEY = 'ORDERS_VERSION';

function bumpOrdersVersion_() {
  var props = PropertiesService.getScriptProperties();
  var next = Number(props.getProperty(ORDERS_VERSION_KEY) || 0) + 1;
  props.setProperty(ORDERS_VERSION_KEY, String(next));
  return next;
}

function ordersVersion_() {
  return Number(PropertiesService.getScriptProperties().getProperty(ORDERS_VERSION_KEY) || 0);
}

function listSkus_(listingId) {
  var key = 'skus:v' + skuSliceVersion_(listingId) + ':' + String(listingId);
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var head = cache.get(key);
    if (head) {
      var parts = Number(head);
      if (parts === 0) return [];
      var keys = [];
      for (var i = 0; i < parts; i++) keys.push(key + ':' + i);
      var got = cache.getAll(keys);
      var joined = '';
      var whole = true;
      for (var j = 0; j < parts; j++) {
        var piece = got[key + ':' + j];
        // A missing chunk is a MISS, never a short answer. Half a listing read
        // as the whole listing is how a partial edit deletes the other half.
        if (piece === null || piece === undefined) { whole = false; break; }
        joined += piece;
      }
      if (whole) {
        try { return JSON.parse(joined); } catch (e) { /* fall through to a real read */ }
      }
    }
  } catch (e) {
    warn_('TS-SHT-04', 'SKU cache unavailable for ' + listingId + ': ' + e);
  }

  var rows = listSkusFromSheet_(listingId);

  try {
    if (cache) {
      var text = JSON.stringify(rows);
      var chunks = [];
      for (var k = 0; k < text.length; k += SKU_CACHE_CHUNK) {
        chunks.push(text.substring(k, k + SKU_CACHE_CHUNK));
      }
      var payload = {};
      payload[key] = String(chunks.length);
      chunks.forEach(function (chunk, index) { payload[key + ':' + index] = chunk; });
      cache.putAll(payload, SKU_CACHE_TTL_S);
    }
  } catch (e) {
    warn_('TS-SHT-05', 'Could not cache SKUs for ' + listingId + ': ' + e);
  }
  return rows;
}

/** The Sheet itself. Everything goes through listSkus_ instead. */
function listSkusFromSheet_(listingId) {
  return readAll_(TAB_SKUS).filter(function (r) {
    return String(r.listing_id) === String(listingId);
  });
}

/**
 * How many products this shop created today, Singapore time.
 *
 * It compared `String(r.pushed_at)` against today's date, and that could not
 * work twice over. `pushed_at` is written as a UTC ISO string, and Sheets turns
 * an ISO string into a Date object when it is written — the same coercion
 * behind the weekday-sorted listing — so reading it back and stringifying gave
 * "Wed Sep 23 2026 11:15:00 GMT+0800", which never starts with "2026-09-23".
 * And even as a string, a push before 8am Singapore carries YESTERDAY's UTC
 * date. So this reported zero, and the "running low on daily uploads" warning
 * on the listing screen never appeared however close a shop came to TikTok's
 * cap — a safety guard switched off without anyone noticing.
 *
 * Now each timestamp is normalised with `isoOf_` (Date or string alike) and
 * compared as a Singapore calendar date.
 *
 * It also read every SKU row ever written, on every open of the listing
 * screen. The count is now kept for five minutes, keyed on the SKU tab's
 * version, so any push or edit anywhere starts a fresh count and a cached
 * figure can never be older than the last write.
 */
function pushedToday_(shopId) {
  var today = Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyyy-MM-dd');
  var key = 'pushedToday:' + shopId + ':' + today + ':v' + skuVersion_();
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get(key);
    if (hit != null) return Number(hit);
  } catch (e) {
    // No cache: count it, as before.
  }

  /**
   * Products CREATED today, not variation rows.
   *
   * Every variation appended to a listing writes its own row, so counting rows
   * counted a 100-variation stream on one product as 100 "uploads" — and at a
   * probation cap of 100 the listing screen would announce that further
   * pushes will be rejected while they were still succeeding. TikTok's
   * wording is "product listings per day" (error 12052093); whether a
   * variation added by partial edit counts is not stated anywhere we have
   * found, so this counts what the words say and never raises a false alarm.
   * If TikTok does count variations, its own refusal still names the cap.
   *
   * A product counts on the day its first row was pushed. A row since marked
   * removed still counts: an upload spent is not refunded.
   */
  var firstPush = {};
  readAll_(TAB_SKUS).forEach(function (r) {
    if (String(r.shop_id) !== String(shopId)) return;
    var st = String(r.status);
    if (st !== 'pushed' && st !== 'removed') return;
    var at = Date.parse(isoOf_(r.pushed_at));
    if (isNaN(at)) return;
    var id = String(r.listing_id || r.tiktok_product_id || '');
    if (!(id in firstPush) || at < firstPush[id]) firstPush[id] = at;
  });
  var n = Object.keys(firstPush).filter(function (id) {
    return Utilities.formatDate(new Date(firstPush[id]), 'Asia/Singapore', 'yyyy-MM-dd') === today;
  }).length;

  try { if (cache) cache.put(key, String(n), 300); } catch (e) { /* best effort */ }
  return n;
}

/**
 * Replace every row whose key appears in `rows`, and append the rest.
 *
 * Re-syncing a window has to update statuses rather than duplicate orders: an
 * order that is cancelled or refunded after the first sync would otherwise
 * still read as sold in every export made afterwards.
 *
 * Written as one read and one write of the whole tab. A per-row update would
 * be dozens of Sheets calls inside a six-minute execution limit, and this tab
 * is thousands of rows at most.
 */
function replaceByKey_(tabName, keyField, rows) {
  if (!rows || !rows.length) return 0;

  var headers = HEADERS[tabName];
  var keyCol = headers.indexOf(keyField) + 1;
  if (keyCol < 1) throw fail_('TS-SHT-06', 'No column called ' + keyField + ' on ' + tabName);

  var sheet = sheet_(tabName);
  var last = sheet.getLastRow();

  /**
   * Read ONE column, not the whole tab.
   *
   * Brien, 15 Sep: *"I don't know whether reading the full tab actually makes
   * sense if it's going to be growing and growing."* It does not. This used to
   * read every row and every column to work out which keys were already there,
   * then write every row back — so the cost of a sync was the size of
   * everything ever synced, on a tab that only grows, every two minutes.
   *
   * The keys alone answer the only question being asked: which of these rows
   * are new, and where do the others already sit. One column of a ten-column
   * tab, with nothing parsed into objects.
   */
  var keys = last > 1 ? sheet.getRange(2, keyCol, last - 1, 1).getValues() : [];
  var whereByKey = {};
  for (var i = 0; i < keys.length; i++) {
    var k = String(keys[i][0]);
    if (!whereByKey[k]) whereByKey[k] = [];
    whereByKey[k].push(i + 2);
  }

  // Incoming rows grouped by key. One order carries several line items, so a
  // key is not a single row.
  var incomingByKey = {};
  var order = [];
  rows.forEach(function (r) {
    var k = String(r[keyField]);
    if (!incomingByKey[k]) { incomingByKey[k] = []; order.push(k); }
    incomingByKey[k].push(r);
  });

  var asValues = function (r) {
    return headers.map(function (h) { return r[h] === undefined ? '' : r[h]; });
  };

  /**
   * Can every key that is already here be written back over its own rows?
   *
   * Only when the incoming batch has the same NUMBER of rows for it. A count
   * that changed would need rows inserted or deleted, and doing that one row
   * at a time is worse than the rewrite it is avoiding. Rare in practice: a
   * re-synced order has the same line items unless the order itself changed.
   */
  var inPlace = true;
  order.forEach(function (k) {
    var where = whereByKey[k];
    if (where && where.length !== incomingByKey[k].length) inPlace = false;
  });

  if (inPlace) {
    var appends = [];
    order.forEach(function (k) {
      var where = whereByKey[k];
      if (!where) {
        incomingByKey[k].forEach(function (r) { appends.push(asValues(r)); });
        return;
      }
      // Its own rows, overwritten where they already sit.
      incomingByKey[k].forEach(function (r, index) {
        sheet.getRange(where[index], 1, 1, headers.length).setValues([asValues(r)]);
      });
    });
    if (appends.length) appendRows_(tabName, appends);
    SpreadsheetApp.flush();
    tabChanged_(tabName);
    return rows.length;
  }

  /**
   * The fallback: read it all, write it all.
   *
   * Reached only when a key's row count changed, which the fast path cannot
   * express. Kept because correctness is not negotiable here — an order that
   * gained or lost a line item must not end up recorded twice.
   */
  var kept = readAll_(tabName).filter(function (r) {
    return !incomingByKey[String(r[keyField])];
  });

  var all = kept.concat(rows).map(asValues);
  var before = sheet.getLastRow();

  /**
   * Write first, then clear what is left over.
   *
   * The other order — clear everything, then write — leaves the tab EMPTY for
   * the duration of the write, and an Apps Script execution is killed at six
   * minutes. A sync large enough to hit that would have deleted every order on
   * record and written nothing back. This way an interruption leaves stale
   * rows rather than no rows, and re-running fixes it.
   */
  if (all.length) {
    sheet.getRange(2, 1, all.length, headers.length).setValues(all);
  }
  var surplus = before - (all.length + 1);
  if (surplus > 0) {
    sheet.getRange(all.length + 2, 1, surplus, headers.length).clearContent();
  }
  SpreadsheetApp.flush();
  tabChanged_(tabName);
  return rows.length;
}

/**
 * Fill in TikTok's sku id on rows that predate it being recorded.
 *
 * One targeted write per row rather than a whole-tab rewrite: this runs on a
 * status check, which can happen mid-broadcast, and rewriting the SKUs tab
 * while a push is appending to it is the kind of race worth not having.
 */
function markSkus_(updates) {
  if (!updates || !updates.length) return 0;
  return withScriptLock_(30000, function () {
    var sheet = sheet_(TAB_SKUS);
    var headers = HEADERS[TAB_SKUS];
    var keyCol = headers.indexOf('sku_id') + 1;
    if (keyCol < 1) return 0;

    var last = sheet.getLastRow();
    if (last < 2) return 0;
    // The key and the listing in one read (adjacent columns), so the write
    // can retire only the slices it touched (see bumpListingSkuVersions_).
    var listCol = headers.indexOf('listing_id') + 1;
    var from = listCol > 0 ? Math.min(keyCol, listCol) : keyCol;
    var span = listCol > 0 ? Math.abs(listCol - keyCol) + 1 : 1;
    var keys = sheet.getRange(2, from, last - 1, span).getValues();

    var byKey = {};
    updates.forEach(function (u) { byKey[String(u.sku_id)] = u; });

    var written = 0;
    // Null once any touched row's listing cannot be told: then every slice goes.
    var touched = [];
    for (var i = 0; i < keys.length; i++) {
      var u = byKey[String(keys[i][keyCol - from])];
      if (!u) continue;
      Object.keys(u).forEach(function (field) {
        if (field === 'sku_id') return;
        var col = headers.indexOf(field) + 1;
        if (col > 0) sheet.getRange(i + 2, col).setValue(u[field]);
      });
      written++;
      if (touched) {
        var was = listCol > 0 ? keys[i][listCol - from] : undefined;
        // Only a value whose text is exactly what listSkus_ filters on: a
        // string, or a whole number Sheets made of one. Anything else (a long
        // id Sheets rounded, a Date) cannot name the slice for sure.
        if (!(typeof was === 'string' || (typeof was === 'number' && Number.isSafeInteger(was)))) touched = null;
        else {
          touched.push(String(was));
          if (u.listing_id !== undefined) touched.push(String(u.listing_id));
        }
      }
    }
    if (written) {
      SpreadsheetApp.flush();
      tabChanged_(TAB_SKUS, touched);
    }
    return written;
  });
}

/** A prior push with this idempotency key, so a retry cannot duplicate. */
function findByIdempotencyKey_(key) {
  return readAll_(TAB_SKUS).filter(function (r) {
    return String(r.idempotency_key) === String(key) && String(r.status) === 'pushed';
  })[0] || null;
}

function recordSku_(sku) {
  var row = HEADERS[TAB_SKUS].map(function (h) { return sku[h] === undefined ? '' : sku[h]; });
  // Only this row's listing changes; a row with no listing retires them all.
  appendRows_(TAB_SKUS, [row], sku.listing_id ? [String(sku.listing_id)] : null);
  // One property write, so the background order sync can decide whether this
  // shop is worth syncing without reading a whole tab to find out.
  if (sku.shop_id) noteShopActivity_(String(sku.shop_id));
}
