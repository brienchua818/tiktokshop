/**
 * One-off jobs, run once by the auto-deploy trigger.
 *
 * Why
 * ---
 * Some changes are a single run against TikTok, not a feature: on 7 Dec 2026
 * Brien asked for the Manu furniture prices on two Seller Center listings to
 * be set to column T of "Manu Furniture Pricelist (Affiliate 15%).xlsx". The
 * backend holds the TikTok key and updates itself from main, so the job ships
 * here and the next autoDeployTick that finds the code current runs it once.
 *
 * Rules
 * -----
 * - ONE_OFF_JOB names the job, and its `kind` says which: 'manuPrices' (done,
 *   kept dormant below) or 'renamePrefix'. A run records its id in the one
 *   Script Property ONE_OFF_DONE BEFORE doing anything, so a job runs at most
 *   once, even if it dies half way. A fresh id runs it again. Set ONE_OFF_JOB
 *   to null when nothing is pending.
 * - Everything it finds or does goes to the Log tab (actor 'one-off', action
 *   the job id), where it can be read without the editor.
 * - mode 'preview' only reads TikTok and the Sheet. mode 'apply' writes, and
 *   only when the preview's checks all pass on a fresh read.
 * - It never throws into the deploy trigger.
 */

/**
 * Rename the JP codes on the India marble listing to F (Brien, 7 Dec, during
 * the stream): the variations were listed under the wrong prefix. JP6-JP17
 * are live on TikTok; JP1, JP2 and JP3 are removed and live only in the SKUs
 * tab, renamed there so a restore brings them back as F. The preview run
 * (rename-jp-f-2026-12-07-preview-1) showed JP3 is no longer on TikTok and
 * JP16-JP17 were added after the job was written.
 * Preview first: read the Log, then ship the same job with a new id and
 * mode 'apply'.
 */
// Nothing pending. Last job: rename-jp-f-2026-12-07-apply-1 (7 Dec 2026),
// JP6-JP17 -> F6-F17 on 1738746918218598382, 12 of 12 accepted by TikTok
// (audit APPROVED, SKU ids kept), SKUs tab 15 rows renamed, next F18.
// Brien, 9 Dec: the delivery address of a HOUZE order (shown in the TikTok
// buyer app as completed) that is in neither the J&T watch list nor the
// in-house Delivered tab. Read-only: Get Order Detail, one Log row.
var ONE_OFF_JOB = {
  kind: 'orderLookup',
  id: 'order-lookup-2026-12-09-1',
  mode: 'preview',
  shop: 'HZ',
  orderIds: ['587319536071902571']
};
var ONE_OFF_PROP = 'ONE_OFF_DONE';
/** The second, longer wait before reading a rename back, when the first read does not show it. */
var RENAME_RECHECK_MS = 8000;

// ── kind 'manuPrices' (dormant) ─────────────────────────────────────────
// Last run: manu-prices-2026-12-07-apply-1 (7 Dec 2026), 60 of 60 Manu
// furniture prices confirmed live; see the Log tab. To run it again: a job
// { kind: 'manuPrices', id: <new id>, mode: 'preview' | 'apply', prices }.
var MANU_SHOP = 'HZ';
var MANU_LISTINGS = [
  { id: '1738480419958392814', name: '(J) Mr Bigg | Manu' },
  { id: '1734895631529838574', name: '(P) Ashleah Loi | Manu' }
];

// Item number -> [price-list name, column T price in S$]
var MANU_PRICES = {
  1: ['Sofa Table', 578],
  2: ['Sofa Table', 578],
  3: ['4 Door Cabinet with Carving', 778],
  4: ['Sideboard - big shutters', 588],
  5: ['Console Table', 358],
  6: ['End Table', 288],
  7: ['2 Door Slim Sideboard', 388],
  8: ['Slim 3 Door Sideboard', 438],
  9: ['4 Door Slim Console', 438],
  10: ['Kitchen Trolley', 568],
  11: ['Bombe Sideboard', 588],
  12: ['Shutter Cabinet', 488],
  13: ['Set of 3 Stools', 258],
  14: ['Fish Sideboard', 628],
  15: ['Sun Sideboard', 698],
  16: ['(no name, 42x12.5)', 388],
  17: ['Sideboard', 648],
  18: ['4 Door Console', 768],
  19: ['Server', 698],
  20: ['2 Door Sideboard with Star Fish', 498],
  21: ['Big Sideboard - all white hardware', 888],
  22: ['Big Sideboard', 888],
  23: ['Jali Sideboard', 678],
  24: ['Snake Coffee Table set of 2', 528],
  25: ['Hammer Coffee Table set of 2', 498],
  26: ['Border set of 2 Coffee Table', 468],
  27: ['Set of 2 Coffee Table', 358],
  28: ['Dining Table', 488],
  29: ['Wooden Almirah', 588],
  30: ['Wooden Bar Chest', 488]
};

/** The item number a SKU names, or null. Reads the variation name, then the seller SKU. */
function manuNumberOf_(sku) {
  var texts = [sku.valueName, sku.sellerSku];
  for (var i = 0; i < texts.length; i++) {
    var t = String(texts[i] || '').trim();
    // Up to 3 letters or a # / ( before the number, then a number of 1-2 digits
    // that is not part of a size such as 140x210 or 60cm.
    var m = t.match(/^[#(\s]*[A-Za-z]{0,3}[\s.#-]*0*(\d{1,2})(?![\d]|\s*(x|cm|mm|"|in\b))/i);
    if (m) {
      var n = Number(m[1]);
      if (MANU_PRICES[n]) return n;
    }
  }
  return null;
}

/** Read both listings and work out every change. Sends nothing. */
function manuPlan_() {
  var plan = [];
  MANU_LISTINGS.forEach(function (l) {
    var v = productVersions_(MANU_SHOP, l.id);
    var live = v.buyable;
    var entry = { listing: l, status: live ? String(live.status) : 'NO LIVE VERSION', rows: [], problems: [] };
    if (!live) { entry.problems.push('No live version on TikTok.'); plan.push(entry); return; }
    if (String(live.status) !== 'ACTIVATE') entry.problems.push('Listing is ' + live.status + ', not live.');
    var seen = {};
    live.skus.forEach(function (s) {
      var n = manuNumberOf_(s);
      var row = {
        skuId: String(s.id), name: s.valueName, sellerSku: s.sellerSku,
        options: (s.attributes || []).map(function (a) { return a.name + '=' + a.valueName; }).join(', '),
        attrs: (s.attributes || []).length, item: n,
        before: priceText_(s.priceAmount),
        after: n ? priceText_(MANU_PRICES[n][1]) : ''
      };
      if (!n) entry.problems.push('No item number found in "' + s.valueName + '" / "' + s.sellerSku + '".');
      else if (n in seen) entry.problems.push('Item ' + n + ' matched twice ("' + seen[n] + '" and "' + (s.valueName || s.sellerSku) + '").');
      else seen[n] = s.valueName || s.sellerSku || String(s.id);
      if ((s.attributes || []).length > 1) entry.problems.push('"' + s.valueName + '" has more than one option (e.g. colour + size); check it by hand.');
      entry.rows.push(row);
    });
    for (var k = 1; k <= 30; k++) if (!(k in seen)) entry.problems.push('Item ' + k + ' (' + MANU_PRICES[k][0] + ') is not on this listing.');
    plan.push(entry);
  });
  return plan;
}


/**
 * The apply plan: the SKU ids and prices fixed by hand after reading the
 * preview (job.prices = { listingId: { skuId: price } }), so nothing is
 * guessed from a name. Every live SKU must be in the map and every mapped SKU
 * must be live, or the listing is a problem and nothing at all is sent.
 */
function manuExplicitPlan_(prices) {
  return MANU_LISTINGS.map(function (l) {
    var want = prices[l.id] || {};
    var entry = { listing: l, status: '', rows: [], problems: [] };
    var live = null;
    try { live = productVersions_(MANU_SHOP, l.id).buyable; } catch (e) { entry.problems.push('Could not read it: ' + e); }
    if (!live) { if (!entry.problems.length) entry.problems.push('No live version on TikTok.'); return entry; }
    entry.status = String(live.status);
    if (entry.status !== 'ACTIVATE') entry.problems.push('Listing is ' + entry.status + ', not live.');
    var liveIds = {};
    live.skus.forEach(function (s) {
      var id = String(s.id);
      liveIds[id] = true;
      if (!(id in want)) { entry.problems.push('Live SKU ' + id + ' "' + s.valueName + '" is not in the price map.'); return; }
      entry.rows.push({ skuId: id, name: s.valueName, sellerSku: s.sellerSku, item: null,
        before: priceText_(s.priceAmount), after: priceText_(want[id]) });
    });
    Object.keys(want).forEach(function (id) {
      if (!liveIds[id]) entry.problems.push('Mapped SKU ' + id + ' is not live on this listing.');
      if (!priceText_(want[id])) entry.problems.push('Mapped SKU ' + id + ' has no valid price.');
    });
    return entry;
  });
}

/** Log rows describing a plan: one per SKU, then one verdict per listing. */
function manuLogPlan_(plan, jobId) {
  plan.forEach(function (e) {
    e.rows.slice().sort(function (a, b) { return (a.item || 99) - (b.item || 99); }).forEach(function (r) {
      logEvent_('one-off', jobId, MANU_SHOP,
        e.listing.id + ' ' + (r.item ? '#' + r.item : '#??') + ' TikTok "' + r.name + '"' +
        (r.sellerSku ? ' [' + r.sellerSku + ']' : '') + (r.options ? ' {' + r.options + '}' : '') + ' | list: ' + (r.item ? MANU_PRICES[r.item][0] : '-') +
        ' | ' + r.before + ' -> ' + (r.after || '?') + ' | sku ' + r.skuId,
        'plan', 1000);
    });
    logEvent_('one-off', jobId, MANU_SHOP,
      e.listing.name + ' ' + e.listing.id + ' | ' + e.status + ' | ' + e.rows.length + ' SKUs | ' +
      (e.problems.length ? 'PROBLEMS: ' + e.problems.join(' / ') : 'every SKU matched one item'),
      e.problems.length ? 'problems' : 'ok', 3000);
  });
}

/** Problems that stop an apply: any at all, on either listing. */
function manuBlocking_(plan) {
  var out = [];
  plan.forEach(function (e) {
    e.problems.forEach(function (p) { out.push(e.listing.id + ': ' + p); });
  });
  return out;
}

/** Send the planned prices, then read them back. Returns one result per listing. */
/** How a planned row is named in the Log: its item number, else its TikTok name. */
function manuLabel_(c) {
  return c.item ? '#' + c.item : String(c.name || c.skuId).replace(/\s*\(.*$/, '').slice(0, 24);
}

function manuApply_(plan, jobId) {
  plan.forEach(function (e) {
    var changes = e.rows.filter(function (r) { return cents_(r.before) !== cents_(r.after); });
    var refused = '';
    for (var i = 0; i < changes.length && !refused; i += 10) {
      var chunk = changes.slice(i, i + 10);
      var names = chunk.map(function (c) { return manuLabel_(c); }).join(', ');
      var r;
      try {
        r = ttFetch_(MANU_SHOP, 'post', '/product/202309/products/' + e.listing.id + '/prices/update', {},
          { skus: chunk.map(function (c) { return { id: c.skuId, price: { amount: c.after, currency: CURRENCY } }; }) });
      } catch (err) {
        r = { code: -1, message: String(err) };
      }
      if (r.code !== 0) {
        refused = (r.code === -1 || ttTransient_(r)
          ? 'No clear answer from TikTok for ' + names + ' (they may have landed; the read-back below says)'
          : 'TikTok refused ' + names +
            (PRICE_LOCKED_CODES[r.code] ? ' (price locked by a promotion in Seller Center)' : '')) +
          ': ' + ttReason_(r) + '. Nothing after these was sent.';
      }
    }
    Utilities.sleep(PRICE_RECHECK_MS);
    var now = null;
    try { now = productVersions_(MANU_SHOP, e.listing.id).buyable; } catch (err) { now = null; }
    var bad = [];
    var good = 0;
    changes.forEach(function (c) {
      var s = now ? skuIn_(now.skus, c.skuId, '') : null;
      var shown = s ? priceText_(s.priceAmount) : '';
      if (cents_(shown) === cents_(c.after)) good++;
      else bad.push(manuLabel_(c) + ' shows ' + (shown || 'nothing') + ' (wanted ' + c.after + ')');
    });
    logEvent_('one-off', jobId, MANU_SHOP,
      e.listing.name + ' ' + e.listing.id + ': ' + good + ' of ' + changes.length + ' changed prices confirmed live' +
      (bad.length ? '. NOT CONFIRMED: ' + bad.join('; ') : '') + (refused ? '. ' + refused : '') +
      ' | sent: ' + changes.map(function (c) { return manuLabel_(c) + ' ' + c.before + '->' + c.after; }).join(', '),
      (bad.length || refused) ? 'error' : 'ok', 3000);
  });
}

/** The dormant Manu price job, as it ran on 7 Dec (kind 'manuPrices'). */
function manuJob_(job) {
  if (job.mode !== 'apply') {
    manuLogPlan_(manuPlan_(), job.id);
    return { status: 'previewed' };
  }
  var plan = manuExplicitPlan_(job.prices || {});
  manuLogPlan_(plan, job.id);
  var blocking = manuBlocking_(plan);
  if (blocking.length) {
    logEvent_('one-off', job.id, MANU_SHOP, 'NOTHING SENT: ' + blocking.join(' / '), 'refused', 3000);
    return { status: 'refused' };
  }
  manuApply_(plan, job.id);
  return { status: 'applied' };
}

/** Called by autoDeployTick when the code is current. Never throws. */
function runOneOffJob_(jobOverride) {
  var job = jobOverride || ONE_OFF_JOB;
  if (!job || !job.id) return { status: 'none' };
  var shop = job.shop || MANU_SHOP;
  try {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(ONE_OFF_PROP) === job.id) return { status: 'done' };
    return withScriptLock_(30000, function () {
      // Re-read under the lock: two ticks must not both run it.
      if (props.getProperty(ONE_OFF_PROP) === job.id) return { status: 'done' };
      props.setProperty(ONE_OFF_PROP, job.id);
      logEvent_('one-off', job.id, shop, 'started, kind ' + (job.kind || '?') + ', mode ' + job.mode, 'start');
      if (job.kind === 'manuPrices') return manuJob_(job);
      if (job.kind === 'orderLookup') return orderLookup_(job);
      if (job.kind === 'renamePrefix') return job.mode === 'apply' ? renameApply_(job) : renamePreview_(job);
      logEvent_('one-off', job.id, shop, 'Unknown kind "' + job.kind + '": nothing done.', 'refused');
      return { status: 'refused' };
    });
  } catch (e) {
    try { logEvent_('one-off', job.id, shop, 'failed: ' + (e && e.message ? e.message : e), 'error', 1000); } catch (ignored) { /* never throw */ }
    return { status: 'error' };
  }
}

// ── kind 'orderLookup' (read-only) ───────────────────────────────────────
/**
 * Read orders with Get Order Detail and log, per order, what a delivery
 * needs: status, how it ships, the recipient and the address as TikTok holds
 * it. Sends nothing to TikTok but the read.
 */
function orderLookup_(job) {
  var r = ttFetch_(job.shop, 'get', '/order/202309/orders', { ids: (job.orderIds || []).join(',') }, null);
  if (r.code !== 0 || !r.data) {
    logEvent_('one-off', job.id, job.shop, 'Get Order Detail refused: ' + ttReason_(r), 'error', 1000);
    return { status: 'error' };
  }
  var orders = r.data.orders || [];
  if (!orders.length) logEvent_('one-off', job.id, job.shop, 'TikTok returned no order for ' + job.orderIds.join(','), 'error');
  orders.forEach(function (o) {
    var a = o.recipient_address || {};
    var out = {
      order: o.id, status: o.status, shipping_type: o.shipping_type, delivery_type: o.delivery_type,
      delivery_option: o.delivery_option_name, fulfillment_type: o.fulfillment_type,
      provider: o.shipping_provider, tracking: o.tracking_number,
      created: o.create_time, delivered: o.delivery_time, buyer_message: o.buyer_message,
      recipient: {
        name: a.name, first_name: a.first_name, last_name: a.last_name, phone: a.phone_number,
        full_address: a.full_address, address_detail: a.address_detail,
        line1: a.address_line1, line2: a.address_line2, line3: a.address_line3, line4: a.address_line4,
        postal_code: a.postal_code, region: a.region_code,
        districts: (a.district_info || []).map(function (d) { return d.address_level_name + ': ' + d.address_name; })
      },
      packages: (o.packages || []).map(function (p) { return p.id; }),
      items: (o.line_items || []).map(function (li) { return li.product_name + ' / ' + li.sku_name; })
    };
    logEvent_('one-off', job.id, job.shop, JSON.stringify(out), 'ok', 4000);
  });
  return { status: 'looked-up', count: orders.length };
}

// ── kind 'renamePrefix' ──────────────────────────────────────────────────
//
// Changes the code at the front of named variations on one live listing
// (JP6 -> F6), keeping the numbers, and nothing else. TikTok has no "rename"
// call: the only way is a partial_edit, and TikTok deletes any SKU missing
// from one. So the edit restates the product exactly as a removal does
// (restatedSku_, pricedFromLive_, pendingToCarry_, salesShape_, Product.gs):
// every SKU by id, at its LIVE price and stock, with its photo and every
// attribute, and on the targets only value_name and seller_sku differ. The
// plan proves that by comparing the payload with the plain restatement
// before anything is sent.

/** Does `text` start with the code, followed by a space or nothing? */
function startsWithCode_(text, code) {
  var t = String(text || '');
  return t === code || t.indexOf(code + ' ') === 0;
}

/** `text` with the whole-word code swapped, or unchanged if it has none. */
function swapCode_(text, oldCode, newCode) {
  return String(text || '').replace(new RegExp('(^|[^A-Za-z0-9])' + oldCode + '(?![0-9])', 'g'), '$1' + newCode);
}

/**
 * The rename edit: every SKU restated exactly as Product.gs restates it for a
 * removal, and on each SKU in `renames` (sku id -> { valueName, sellerSku })
 * the primary attribute's value sent by its new NAME (its value_id is the old
 * value, and an id wins over a name, so sending it would keep the old name)
 * and the new seller_sku. Throws, before anything is sent, if a SKU cannot be
 * restated safely.
 */
function buildRenamePayload_(snapshot, alsoKeep, renames) {
  if (!snapshot.skus.length) throw new Error('The listing has no variations.');
  snapshot.skus.forEach(function (sku) {
    if (!sku.id || !sku.warehouseId) {
      throw new Error('TikTok returned a variation without an id or warehouse (' +
        (sku.sellerSku || sku.valueName || '?') + '); editing could drop it.');
    }
  });
  var multi = salesShape_(snapshot.skus, String(snapshot.productId || ''), 'rename variations on');
  var first = snapshot.skus[0];
  var inRead = {};
  var skus = snapshot.skus.map(function (sku) {
    inRead[String(sku.id)] = true;
    var out = restatedSku_(sku, multi);
    var r = renames[String(sku.id)];
    if (r) {
      var a = out.sales_attributes[0];
      delete a.value_id;
      a.value_name = r.valueName;
      if (r.sellerSku) out.seller_sku = r.sellerSku;
    }
    return out;
  });
  (alsoKeep || []).forEach(function (keep) {
    if (!keep.id || inRead[String(keep.id)]) return;
    skus.push(restatedKept_(keep, first, multi));
  });
  Object.keys(renames).forEach(function (id) {
    if (!inRead[id]) throw new Error('Variation ' + id + ' to rename is not in the read.');
  });
  var sellers = {};
  skus.forEach(function (s) {
    if (!s.seller_sku) return;
    var k = String(s.seller_sku).toLowerCase();
    if (sellers[k]) throw new Error('Two variations would carry seller_sku ' + s.seller_sku + '.');
    sellers[k] = true;
  });
  if (multi) assertUniqueCombos_(skus);
  var kept = {};
  skus.forEach(function (s) { if (s.id) kept[String(s.id)] = true; });
  snapshot.skus.forEach(function (sku) {
    if (!kept[String(sku.id)]) throw new Error('Variation ' + (sku.sellerSku || sku.id) + ' would be deleted.');
  });
  return { skus: skus };
}

/**
 * Read the listing and the SKUs tab and work out the whole rename. Sends
 * nothing. `problems` empty means an apply may send `payload`.
 */
function renamePlan_(job) {
  var from = String(job.from || '').toUpperCase();
  var to = String(job.to || '').toUpperCase();
  var listingId = String(job.listingId || '');
  var plan = { problems: [], notes: [], targets: [], rows: [], payload: null, alsoKeep: [],
               title: '', status: '', skuCount: 0, maxN: 0, versions: null };
  var problem = function (m) { plan.problems.push(m); };
  if (!from || !to || from === to || !listingId || !job.shop) { problem('The job is missing from, to, shop or listingId.'); return plan; }

  var numbers = {};
  Object.keys(job.targets || {}).forEach(function (id) { numbers[Number(job.targets[id])] = 'target'; });
  (job.removed || []).forEach(function (n) { numbers[Number(n)] = 'removed'; });
  Object.keys(numbers).forEach(function (n) { if (Number(n) > plan.maxN) plan.maxN = Number(n); });

  var versions;
  try { versions = productVersions_(job.shop, listingId); } catch (e) {
    problem('Could not read the listing: ' + (e && e.message ? e.message : e));
    return plan;
  }
  plan.versions = versions;
  var pending = versions.pending;
  var live = versions.buyable;
  plan.title = pending.title;
  plan.status = String(pending.status || '');
  plan.skuCount = pending.skus.length;
  if (job.titleHas && String(pending.title).indexOf(job.titleHas) < 0) {
    problem('The title is "' + pending.title + '", not one containing "' + job.titleHas + '": wrong listing?');
  }
  if (!live) problem('No live version on TikTok.');
  var underReview = byTikTokId_(pending.skus);
  var buyable = live ? byTikTokId_(live.skus) : {};

  // ── the targets on TikTok ──
  var renames = {};
  var newNames = {};
  var newSellers = {};
  Object.keys(job.targets || {}).forEach(function (id) {
    var n = Number(job.targets[id]);
    var oldCode = from + n;
    var newCode = to + n;
    var t = { skuId: id, n: n, oldCode: oldCode, newCode: newCode, name: '', sellerSku: '',
              liveName: '', newName: '', newSellerSku: '', price: '', qty: '' };
    plan.targets.push(t);
    var p = underReview[id];
    if (!p) { problem(oldCode + ' (sku ' + id + ') is not on the listing.'); return; }
    var lv = buyable[id];
    t.name = p.valueName; t.sellerSku = p.sellerSku; t.liveName = lv ? lv.valueName : '';
    t.price = lv ? lv.priceAmount : p.priceAmount; t.qty = lv ? lv.quantity : p.quantity;
    if (live && !lv) problem(oldCode + ' (sku ' + id + ') is not in the live version.');
    if (startsWithCode_(p.valueName, newCode) || p.sellerSku === newCode) {
      problem(oldCode + ' (sku ' + id + ') is already renamed: "' + p.valueName + '" [' + p.sellerSku + '].');
      return;
    }
    if (!startsWithCode_(p.valueName, oldCode)) {
      problem('sku ' + id + ' is "' + p.valueName + '", which does not start with "' + oldCode + ' ".');
      return;
    }
    if (lv && !startsWithCode_(lv.valueName, oldCode)) {
      problem('sku ' + id + ' is live as "' + lv.valueName + '", which does not start with "' + oldCode + ' ".');
    }
    if (p.sellerSku && String(p.sellerSku) !== oldCode) {
      problem('sku ' + id + ' "' + p.valueName + '" has seller_sku "' + p.sellerSku + '", not ' + oldCode + '.');
      return;
    }
    if ((p.inventories || []).length > 1) problem(oldCode + ' is stocked in more than one warehouse.');
    if (!p.skuImgUri) problem(oldCode + ' has no variation photo (an edit would give it the main image).');
    t.newName = newCode + String(p.valueName).slice(oldCode.length);
    t.newSellerSku = p.sellerSku ? newCode : '';
    if (!p.sellerSku) plan.notes.push(oldCode + ' has no seller_sku on TikTok; it is left blank.');
    renames[id] = { valueName: t.newName, sellerSku: t.newSellerSku };
    newNames[nameKey_(t.newName)] = oldCode;
    if (t.newSellerSku) newSellers[t.newSellerSku.toLowerCase()] = oldCode;
  });

  // ── every other SKU: kept as it is, and nothing it holds may clash ──
  pending.skus.forEach(function (s) {
    if ((job.targets || {})[String(s.id)] !== undefined) return;
    var label = '"' + s.valueName + '" [' + (s.sellerSku || '') + '] sku ' + s.id;
    if (seqOf_(s.sellerSku, from) || seqOf_(String(s.valueName).split(' ')[0], from)) {
      problem(label + ' carries a ' + from + ' code and is not a target.');
    }
    if (newNames[nameKey_(s.valueName)]) problem(label + ' already has the name ' + newNames[nameKey_(s.valueName)] + ' would get.');
    if (s.sellerSku && newSellers[String(s.sellerSku).toLowerCase()]) problem(label + ' already has the seller_sku ' + newSellers[String(s.sellerSku).toLowerCase()] + ' would get.');
    if ((s.inventories || []).length > 1) problem(label + ' is stocked in more than one warehouse.');
    if (!s.skuImgUri) problem(label + ' has no variation photo (an edit would give it the main image).');
  });

  // ── the SKUs tab ──
  var rows;
  try { rows = listSkus_(listingId); } catch (e) { problem('Could not read the SKUs tab: ' + e); rows = []; }
  var planned = {};
  var rowFor = function (n, status, skuId) {
    var oldCode = from + n;
    var hits = rows.filter(function (r) { return String(r.identifier) === oldCode && String(r.status) === status; });
    if (hits.length !== 1) { problem('SKUs tab: ' + hits.length + ' ' + status + ' rows for ' + oldCode + ' on this listing, not 1.'); return; }
    var r = hits[0];
    if (skuId && String(r.tiktok_sku_id) !== skuId) {
      problem('SKUs tab: ' + oldCode + ' holds sku ' + r.tiktok_sku_id + ', not ' + skuId + '.');
      return;
    }
    planned[String(r.sku_id)] = true;
    var newCode = to + n;
    plan.rows.push({
      sku_id: String(r.sku_id), status: status, tiktokSkuId: String(r.tiktok_sku_id || ''),
      identifier: oldCode, newIdentifier: newCode,
      variant: String(r.variant || ''),
      newVariant: startsWithCode_(r.variant, oldCode) ? newCode + String(r.variant).slice(oldCode.length) : String(r.variant || ''),
      title: String(r.title || ''), newTitle: swapCode_(r.title, oldCode, newCode)
    });
  };
  plan.targets.forEach(function (t) { rowFor(t.n, 'pushed', t.skuId); });
  (job.removed || []).forEach(function (n) { rowFor(Number(n), 'removed', ''); });
  rows.forEach(function (r) {
    var ident = String(r.identifier || '');
    if (!planned[String(r.sku_id)] && seqOf_(ident, from)) {
      var st = String(r.status);
      if (st === 'pushed' || st === 'removed') problem('SKUs tab: ' + ident + ' (' + st + ', row ' + r.sku_id + ') is not in the job.');
      else plan.notes.push('SKUs tab: ' + ident + ' (' + st + ') is not on TikTok and is left as it is.');
    }
    var n = seqOf_(ident, to);
    if (n && numbers[n]) problem('SKUs tab: ' + ident + ' already exists on this listing (' + r.status + ').');
  });

  // ── the payload, and proof that only the renames differ ──
  if (!plan.problems.length || job.mode !== 'apply') {
    try {
      var priced = pricedFromLive_(pending, live);
      plan.alsoKeep = pendingToCarry_(listingId, pending, null);
      plan.payload = buildRenamePayload_(priced, plan.alsoKeep, renames);
      var plain = buildRenamePayload_(priced, plan.alsoKeep, {});
      var changed = 0;
      plan.payload.skus.forEach(function (s, i) {
        var a = JSON.stringify(s);
        var b = JSON.stringify(plain.skus[i]);
        if (a === b) return;
        changed++;
        var r = renames[String(s.id)];
        if (!r) { problem('The payload changes ' + s.id + ', which is not a target. This is a bug.'); return; }
        // Put the plain restatement's name, value id and seller_sku back: the rest must match.
        // Only value_id / value_name of the first attribute and the seller_sku
        // may differ: its id or name, its photo and every other attribute
        // must be exactly the plain restatement's.
        var strip = function (sku) {
          var x = JSON.parse(JSON.stringify(sku));
          delete x.sales_attributes[0].value_id;
          delete x.sales_attributes[0].value_name;
          delete x.seller_sku;
          return JSON.stringify(x);
        };
        if (strip(s) !== strip(plain.skus[i])) problem('The payload changes more than the name of ' + s.id + '. This is a bug.');
        if (s.sales_attributes[0].value_name !== r.valueName || s.sales_attributes[0].value_id !== undefined ||
            String(s.seller_sku || '') !== String(r.sellerSku || plain.skus[i].seller_sku || '')) {
          problem('The payload does not carry the planned name of ' + s.id + '. This is a bug.');
        }
      });
      if (changed !== Object.keys(renames).length) problem('The payload changes ' + changed + ' SKUs, not ' + Object.keys(renames).length + '.');
    } catch (e) {
      problem('Could not build the edit: ' + (e && e.message ? e.message : e));
      plan.payload = null;
    }
  }
  return plan;
}

/** Log rows describing a rename plan: one per target, one per Sheet row, then the verdict. */
function renameLogPlan_(plan, job) {
  var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 1000); };
  plan.targets.forEach(function (t) {
    log(t.oldCode + ' -> ' + t.newCode + ' | sku ' + t.skuId + ' | now "' + t.name + '" [' + t.sellerSku + ']' +
      (t.liveName && t.liveName !== t.name ? ' (live "' + t.liveName + '")' : '') +
      ' | new "' + t.newName + '" [' + t.newSellerSku + '] | ' + t.price + ', ' + t.qty + ' in stock', 'plan');
  });
  plan.rows.forEach(function (r) {
    log('SKUs row ' + r.sku_id + ' (' + r.status + ') ' + r.identifier + ' -> ' + r.newIdentifier +
      ' | variant "' + r.variant + '" -> "' + r.newVariant + '"' +
      (r.newTitle !== r.title ? ' | title "' + r.title + '" -> "' + r.newTitle + '"' : ''), 'plan');
  });
  plan.notes.forEach(function (n) { log(n, 'note'); });
  if (plan.payload) {
    var text = JSON.stringify(plan.payload);
    log('Planned partial_edit: ' + plan.payload.skus.length + ' SKUs (' + plan.skuCount + ' read, ' +
      plan.alsoKeep.length + ' carried from review), ' + text.length + ' bytes, ' +
      plan.targets.filter(function (t) { return t.newName; }).length + ' renamed. Payload: ' + text, 'payload', 45000);
  }
  log(job.listingId + ' "' + plan.title + '" | ' + plan.status + ' | ' + plan.skuCount + ' SKUs | ' +
    (plan.problems.length ? 'PROBLEMS: ' + plan.problems.join(' / ') : 'every check passed'),
    plan.problems.length ? 'problems' : 'ok', 5000);
}

/** mode 'preview': read, log, send nothing. */
function renamePreview_(job) {
  renameLogPlan_(renamePlan_(job), job);
  return { status: 'previewed' };
}

/** Raise a Script Property counter to at least `n`. Returns [before, after]. */
function raiseCounter_(key, n) {
  var props = PropertiesService.getScriptProperties();
  var before = Number(props.getProperty(key) || 0);
  var after = Math.max(before, n);
  if (after !== before) props.setProperty(key, String(after));
  return [before, after];
}

/**
 * mode 'apply': plan again on a fresh read under the lock, refuse on any
 * problem, send ONE partial_edit, read it back, then update the SKUs tab and
 * the identifier counters. Never throws.
 */
function renameApply_(job) {
  return withScriptLock_(30000, function () {
    var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 3000); };
    var plan = renamePlan_(job);
    renameLogPlan_(plan, job);
    if (plan.problems.length || !plan.payload) {
      log('NOTHING SENT: ' + (plan.problems.join(' / ') || 'no payload'), 'refused');
      return { status: 'refused' };
    }

    var r;
    try {
      r = ttFetch_(job.shop, 'post', '/product/202509/products/' + job.listingId + '/partial_edit', {}, plan.payload);
    } catch (e) {
      r = { code: -1, message: String(e && e.message ? e.message : e) };
    }
    var accepted = r && r.code === 0;
    log('TikTok answered ' + (r && r.code) + ' ' + ttReason_(r) + ' | ' + rawSlice_(r), accepted ? 'ok' : 'error');
    if (!accepted && !ttTransient_(r)) {
      log('TikTok REFUSED the edit. Nothing changed in the SKUs tab or the counters.', 'refused');
      return { status: 'refused-by-tiktok' };
    }

    // Read back the version under review (where an edit shows at once) and the
    // live one; once more after a longer wait if the renames do not all show,
    // because the records follow only what the read-back confirms.
    var readBack = function (ms) {
      Utilities.sleep(ms);
      try { return productVersions_(job.shop, job.listingId); } catch (e) {
        log('Could not read the listing back: ' + (e && e.message ? e.message : e), 'error');
        return null;
      }
    };
    var showsAll = function (v) {
      if (!v) return false;
      var by = byTikTokId_(v.pending.skus);
      return plan.targets.every(function (t) {
        var s = by[t.skuId];
        return !!s && nameKey_(s.valueName) === nameKey_(t.newName) && String(s.sellerSku || '') === t.newSellerSku;
      });
    };
    var after = readBack(PRICE_RECHECK_MS);
    if (!showsAll(after)) after = readBack(RENAME_RECHECK_MS) || after;
    var now = after ? after.pending.skus : [];
    var nowLive = after && after.buyable ? byTikTokId_(after.buyable.skus) : {};
    var nowById = byTikTokId_(now);
    var newIds = {};
    var confirmed = 0;
    var confirmedIds = {};
    plan.targets.forEach(function (t) {
      var s = nowById[t.skuId];
      if (!s) {
        // The SKU may have come back under a new id: find it by its new code.
        for (var i = 0; i < now.length; i++) {
          if ((t.newSellerSku && now[i].sellerSku === t.newSellerSku) || nameKey_(now[i].valueName) === nameKey_(t.newName)) s = now[i];
        }
        if (s) newIds[t.skuId] = String(s.id);
      }
      var ok = !!s && nameKey_(s.valueName) === nameKey_(t.newName) && String(s.sellerSku || '') === t.newSellerSku;
      if (ok) { confirmed++; confirmedIds[t.skuId] = true; }
      var lv = s ? nowLive[String(s.id)] : null;
      log(t.oldCode + ' -> ' + t.newCode + ' | under review now: ' + (s ? '"' + s.valueName + '" [' + s.sellerSku + ']' : 'MISSING') +
        ' | live: ' + (lv ? '"' + lv.valueName + '"' : 'not yet') +
        ' | sku ' + t.skuId + (newIds[t.skuId] ? ' NEW ID ' + newIds[t.skuId] : ''),
        ok ? 'ok' : 'NOT CONFIRMED', 1000);
    });
    var lost = [];
    var renamedOther = [];
    var targetIds = job.targets || {};
    (plan.versions.pending.skus || []).forEach(function (s) {
      if (targetIds[String(s.id)] !== undefined) return;
      var n2 = nowById[String(s.id)];
      if (!n2) lost.push('"' + s.valueName + '" sku ' + s.id);
      else if (String(n2.valueName) !== String(s.valueName) || String(n2.sellerSku) !== String(s.sellerSku)) renamedOther.push('"' + s.valueName + '" is now "' + n2.valueName + '"');
    });
    log(confirmed + ' of ' + plan.targets.length + ' renames confirmed; ' + now.length + ' SKUs on the listing now (' +
      plan.skuCount + ' before)' + (lost.length ? '. MISSING NOW: ' + lost.join('; ') : '') +
      (renamedOther.length ? '. OTHERS CHANGED: ' + renamedOther.join('; ') : ''),
      (confirmed === plan.targets.length && !lost.length && !renamedOther.length) ? 'ok' : 'error');

    var all = confirmed === plan.targets.length;
    if (!confirmed) {
      log((accepted ? 'TikTok accepted the edit but' : 'TikTok gave no clear answer and') +
        ' the read-back shows none of the renames. The SKUs tab and the counters were NOT changed; ' +
        'run a new preview to see where it stands.', 'error');
      return { status: accepted ? 'not-confirmed' : 'unclear' };
    }

    // ── the app's own records ──
    // A row follows TikTok: a target's row is renamed only when the read-back
    // shows its new name AND seller_sku, so the SKUs tab never says F6 for a
    // variation TikTok still calls JP6. The removed rows and the counters
    // follow only when every target is confirmed; otherwise a new preview
    // shows what is left and a follow-up job finishes it.
    var rowsToWrite = plan.rows.filter(function (row) {
      return row.status === 'removed' ? all : !!confirmedIds[row.tiktokSkuId];
    });
    if (!all) {
      log('Only ' + confirmed + ' of ' + plan.targets.length + ' renames confirmed: only their rows are renamed; ' +
        'the other rows, the removed ' + String(job.from) + ' rows and the counters are left as they are. ' +
        'Run a new preview to see where it stands.', 'error');
    }
    var patches = rowsToWrite.map(function (row) {
      var patch = { sku_id: row.sku_id, identifier: row.newIdentifier, variant: row.newVariant };
      if (row.newTitle !== row.title) patch.title = row.newTitle;
      if (row.tiktokSkuId && newIds[row.tiktokSkuId]) patch.tiktok_sku_id = newIds[row.tiktokSkuId];
      return patch;
    });
    var written = 0;
    try { written = markSkus_(patches); } catch (e) {
      log('SKUs tab NOT updated: ' + (e && e.message ? e.message : e) + '. TikTok has the new names; ' +
        'the rows still say ' + String(job.from) + ' and pair by sku id meanwhile.', 'error');
    }
    log('SKUs tab: ' + written + ' of ' + patches.length + ' rows renamed (' +
      rowsToWrite.map(function (x) { return x.identifier + '->' + x.newIdentifier; }).join(', ') + ')',
      written === patches.length ? 'ok' : 'error');
    if (!all) return { status: 'partly-applied', confirmed: confirmed, written: written };

    // The next F on this listing is F<max+1>, and a JP typed by habit is
    // JP<max+1>: never a number an old order already carries.
    var key = function (p) { return 'SEQ_' + String(job.listingId) + '_' + String(p).toUpperCase(); };
    try {
      var toSeq = raiseCounter_(key(job.to), plan.maxN);
      var fromSeq = raiseCounter_(key(job.from), plan.maxN);
      log('Counters: ' + key(job.to) + ' ' + toSeq[0] + ' -> ' + toSeq[1] + ', ' + key(job.from) + ' ' +
        fromSeq[0] + ' -> ' + fromSeq[1] + '. Next ' + job.to + ' on this listing: ' + job.to + (Math.max(toSeq[1], plan.maxN) + 1) + '.', 'ok');
    } catch (e) {
      log('Counters not raised: ' + e, 'error');
    }
    return { status: 'applied', confirmed: confirmed, written: written };
  });
}
