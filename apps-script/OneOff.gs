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
 *   kept dormant below), 'renamePrefix', 'orderLookup', 'findProducts'
 *   (read-only), 'codeListing', 'seedSkuCosts', 'factoryTrips', 'fixCostCurrency',
 *   'scopeCheck' (read-only) or 'sisterExport' (read-only on the sisters).
 *   ONE_OFF_JOB may be one job or a list run in order. A run records its id
 *   in the one Script Property ONE_OFF_DONE (a comma-joined list of ids) BEFORE doing anything, so a job runs at most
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
// Last job: order-lookup-2026-12-09-1 (9 Dec 2026), Get Order Detail for one
// HOUZE order; result in the Log tab.
/**
 * The door knob listing (Brien, 9 Dec): "door knob listing did not have a
 * prefix. Rename it so it has a prefix '(H)', and for all the variations I
 * want them to have H1 H2 H3...". It was made in Seller Center, so it is not
 * in the app and its product id and variation names are unknown here. Step 1
 * (this job) only finds it: every HOUZE product whose title names a door knob,
 * with every SKU, goes to the Log tab. Step 2 is a 'codeListing' job (below)
 * with its id and a hand-filled { tiktokSkuId: n } map: preview, then apply.
 * NOT the "(H) INDIA Live Stream | HOUZE Dec 2026" listing
 * (1738010411086743534): that one already has the prefix.
 */
// Nothing pending. Last jobs (9 Dec 2026): code-door-knob-k-2026-12-09-apply-1
// (K1-K85 and the (K) title, all confirmed) and
// seed-door-knob-costs-2026-12-09-apply-1 (85 SKUs rows at US$2.00).
/**
 * E1-E5 on "(E) INDIA Live Stream | HOUZE Dec 2026" (Brien, 10 Dec): the cost
 * 5 was typed while the currency picker still defaulted to SGD; it was US$5.
 * Same figure, currency USD. Kind 'fixCostCurrency' (below): each row is
 * changed only if it is still exactly S$5.00, through the app's own Edit cost
 * (setVariationCost_), so it is logged as set_cost like a phone's correction.
 */
/**
 * Then, read-only (Brien, 9 Dec): "i already on all my app permissions ...
 * are u able to see that i added and open all the api features?" Kind
 * 'scopeCheck' (below): per connected shop, a forced token refresh, the
 * granted_scopes TikTok returns, and one cheap GET per newly likely area,
 * each logged as ok or TikTok's refusal code. Nothing is written to TikTok.
 *
 * ONE_OFF_JOB may be a list: run in order, each once by its own id. The E1-E5
 * job stays first and unchanged.
 */
var ONE_OFF_JOB = [{
  kind: 'fixCostCurrency', id: 'e1-e5-usd-2026-12-10', mode: 'apply', shop: 'HZ',
  listingId: '1734973177672599534', identifiers: ['E1', 'E2', 'E3', 'E4', 'E5'],
  cost: '5', from: 'SGD', to: 'USD'
}, {
  kind: 'scopeCheck', id: 'scope-check-2026-12-10b', mode: 'preview', shop: 'ALL'
}, {
  // Read-only on the sister projects (Factory Trips release, 10 Dec): the four
  // files Brien edited by hand in the editor, as the editor shows them, into
  // one private Drive file so they can be diffed and kept. See kind
  // 'sisterExport' below.
  kind: 'sisterExport', id: 'sister-export-2026-12-10', mode: 'preview', shop: '',
  name: 'Sister live export 2026-12-10 (do not share)',
  files: {
    '1xXu1aHkg4hLGF8BNS_7hGqF6yVh5GUFp4ORv46Nztg3SW46zfDSw4lAM': ['Code', 'PageJtReprint'],
    '1veTZulNs9dT0MwhXDJ-FOrh4GLByt40r8-empZWOfsjniIqHSTyLwOER': ['AppJs', 'Index']
  }
}];
/**
 * The ids of the jobs that have run, comma-joined, newest last. It held one id
 * until ONE_OFF_JOB could be a list; that old single value reads as a list of
 * one, so a job already run stays run.
 */
var ONE_OFF_PROP = 'ONE_OFF_DONE';
var ONE_OFF_DONE_KEEP = 20;

function oneOffDoneIds_(props) {
  return String(props.getProperty(ONE_OFF_PROP) || '').split(',')
    .map(function (x) { return x.trim(); }).filter(String);
}

function oneOffIsDone_(props, id) {
  return oneOffDoneIds_(props).indexOf(String(id)) >= 0;
}

function oneOffMarkDone_(props, id) {
  var ids = oneOffDoneIds_(props).filter(function (x) { return x !== String(id); });
  ids.push(String(id));
  props.setProperty(ONE_OFF_PROP, ids.slice(-ONE_OFF_DONE_KEEP).join(','));
}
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

/**
 * Called by autoDeployTick when the code is current. Never throws.
 *
 * A list runs in order, each job once by its own id; the answer is then
 * { status: 'list', results: [one per job] }. A single job answers as before.
 */
function runOneOffJob_(jobOverride) {
  var job = jobOverride || ONE_OFF_JOB;
  if (Array.isArray(job)) {
    var results = job.map(function (j) { return runOneOffJobOnce_(j); });
    return { status: 'list', results: results };
  }
  return runOneOffJobOnce_(job);
}

function runOneOffJobOnce_(job) {
  if (!job || !job.id) return { status: 'none' };
  var shop = job.shop || MANU_SHOP;
  try {
    var props = PropertiesService.getScriptProperties();
    if (oneOffIsDone_(props, job.id)) return { status: 'done' };
    var result = withScriptLock_(30000, function () {
      // Re-read under the lock: two ticks must not both run it.
      if (oneOffIsDone_(props, job.id)) return { status: 'done' };
      oneOffMarkDone_(props, job.id);
      logEvent_('one-off', job.id, shop, 'started, kind ' + (job.kind || '?') + ', mode ' + job.mode, 'start');
      // Read-only and minutes long (it pages the whole shop): claimed here,
      // run below WITHOUT the lock, so the phones' writes are not held up
      // ("BUSY") for the whole search.
      if (job.kind === 'findProducts') return { status: 'claimed' };
      // Reads TikTok without the lock too; takes it only for its one Sheet write.
      if (job.kind === 'seedSkuCosts') return { status: 'claimed' };
      // Read-only, a dozen TikTok round trips: no lock held for them either.
      if (job.kind === 'scopeCheck') return { status: 'claimed' };
      // Read-only, two Apps Script API reads and one Drive file: no lock either.
      if (job.kind === 'sisterExport') return { status: 'claimed' };
      if (job.kind === 'manuPrices') return manuJob_(job);
      if (job.kind === 'orderLookup') return orderLookup_(job);
      if (job.kind === 'renamePrefix') return job.mode === 'apply' ? renameApply_(job) : renamePreview_(job);
      if (job.kind === 'codeListing') return job.mode === 'apply' ? codeApply_(job) : codePreview_(job);
      if (job.kind === 'factoryTrips') return factoryTripsJob_(job);
      if (job.kind === 'fixCostCurrency') return fixCostCurrency_(job);
      logEvent_('one-off', job.id, shop, 'Unknown kind "' + job.kind + '": nothing done.', 'refused');
      return { status: 'refused' };
    });
    if (result && result.status === 'claimed') {
      if (job.kind === 'scopeCheck') return scopeCheck_(job);
      if (job.kind === 'sisterExport') return sisterExport_(job);
      return job.kind === 'seedSkuCosts' ? seedSkuCosts_(job) : findProducts_(job);
    }
    return result;
  } catch (e) {
    try { logEvent_('one-off', job.id, shop, 'failed: ' + (e && e.message ? e.message : e), 'error', 1000); } catch (ignored) { /* never throw */ }
    return { status: 'error' };
  }
}

// ── kind 'factoryTrips' ──────────────────────────────────────────────────
/**
 * The factory trips migration (docs/factory-trips.md section 6) as a one-off,
 * for when it should run from the deploy trigger rather than the app's
 * "Migrate India Dec 2026" button. Same function, same rules: 'preview' is
 * the dry run (writes nothing), 'apply' writes, and running it again adds
 * nothing. Job: { kind: 'factoryTrips', id, mode: 'preview' | 'apply' }.
 * Runs under the lock runOneOffJob_ already holds.
 */
function factoryTripsJob_(job) {
  var apply = job.mode === 'apply';
  var r = migrateFactoryTrips_(!apply, 'one-off');
  logEvent_('one-off', job.id, '', (apply ? 'applied' : 'preview') + ': trip ' + r.trip_id + (r.trip_created ? ' (new)' : '') +
    ', factories ' + r.factories_created.length + ' new / ' + r.factories_reused.length + ' reused, letters ' + r.letters_added.length +
    (r.letters_conflicting.length ? ' (conflicting: ' + r.letters_conflicting.join('; ') + ')' : '') +
    ', locks ' + r.locks_added + ', pins ' + r.pins_added + ', already ' + r.already_locked + ', no letter ' + r.no_letter +
    (r.activated ? ', activated' : r.active_other ? ', ' + r.active_other + ' stays active' : '') +
    ', mismatches ' + r.verify_mismatches.length, r.ok ? 'ok' : 'warn', 2000);
  return { status: apply ? 'applied' : 'previewed', result: r };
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
      // The attribute that carries the name: the first unless the rename
      // names another (kind 'codeListing' on a multi-attribute listing).
      var a = out.sales_attributes[r.attrIndex || 0];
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

// ── kind 'findProducts' (read-only) ──────────────────────────────────────
//
// Finds listings by title when their id is not known (made in Seller Center,
// not in the app). Pages through the shop's products with the same search the
// app's listing picker uses (ttSearchProducts_, action 'tiktokProducts'), then
// reads each match in full (productVersions_) and logs every SKU. Sends
// nothing to TikTok but reads.

/** Pages per status at 50 a page: 2,000 products. */
var FIND_MAX_PAGES = 40;
/** Between pages and between reads. TikTok's limit is per app x shop and dynamic (LIMITS.md, ~1/s safe). */
var FIND_PAUSE_MS = 1000;
/** Products read in full; past this, matches are listed by title only. */
var FIND_MAX_DETAILS = 25;
/** Stop paging before Apps Script's six minutes run out. */
var FIND_BUDGET_MS = 240000;
/** Stop reading matches in full past this, so the run ends well inside six minutes. */
var FIND_TOTAL_MS = 300000;

/** The first keyword the title contains, ignoring case, or ''. */
function titleKeyword_(title, keywords) {
  var t = String(title || '').toLowerCase();
  for (var i = 0; i < keywords.length; i++) {
    var k = String(keywords[i] || '').trim().toLowerCase();
    if (k && t.indexOf(k) >= 0) return k;
  }
  return '';
}

/** "Color=Gold; Size=L" for one SKU as ttProductFrom_ returns it. */
function attributesText_(sku) {
  var attrs = sku.attributes && sku.attributes.length ? sku.attributes
    : [{ name: sku.attributeName, valueName: sku.valueName }];
  return attrs.map(function (a) { return (a.name || '?') + '=' + (a.valueName || (a.valueId ? 'id ' + a.valueId : '')); }).join('; ');
}

function findProducts_(job) {
  var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 2000); };
  var keywords = (job.keywords || []).map(function (k) { return String(k || '').trim(); }).filter(String);
  if (!job.shop || !keywords.length) {
    log('The job is missing shop or keywords: nothing read.', 'refused');
    return { status: 'refused' };
  }
  var statuses = job.statuses && job.statuses.length ? job.statuses : ['ACTIVATE'];
  var started = Date.now();
  var matches = [];
  var seen = {};
  var scanned = 0;
  var gaps = [];
  statuses.forEach(function (status) {
    var token = '';
    var pages = 0;
    do {
      if (pages >= FIND_MAX_PAGES || Date.now() - started > FIND_BUDGET_MS) {
        gaps.push(status + ': stopped after ' + pages + ' pages, more remain');
        break;
      }
      if (pages || scanned) Utilities.sleep(FIND_PAUSE_MS);
      var page;
      try { page = ttSearchProducts_(job.shop, token, status); } catch (e) {
        gaps.push(status + ': page ' + (pages + 1) + ' refused: ' + (e && e.message ? e.message : e));
        break;
      }
      pages++;
      (page.products || []).forEach(function (p) {
        scanned++;
        var hit = titleKeyword_(p.product_name, keywords);
        if (!hit || seen[p.listing_id]) return;
        seen[p.listing_id] = true;
        matches.push({ id: String(p.listing_id), title: String(p.product_name || ''), status: p.status || status,
                       skuCount: p.sku_count, keyword: hit });
      });
      token = page.next_page_token || '';
    } while (token);
  });

  var inApp = {};
  try { listListings_(job.shop).forEach(function (r) { inApp[String(r.listing_id)] = true; }); } catch (e) { /* only a hint */ }

  matches.forEach(function (m, i) {
    var head = 'Product ' + m.id + ' "' + m.title + '" | status ' + m.status + ' | ' + m.skuCount + ' SKUs | matched "' +
      m.keyword + '" | ' + (inApp[m.id] ? 'in the app\'s Listings tab' : 'NOT in the app\'s Listings tab');
    if (i >= FIND_MAX_DETAILS) { log(head + ' | not read in full (over ' + FIND_MAX_DETAILS + ' matches)', 'found'); return; }
    // Apps Script stops a run at six minutes; the reads stop first, so the
    // summary row below is always written.
    if (Date.now() - started > FIND_TOTAL_MS) {
      gaps.push(m.id + ' not read in full: out of time');
      log(head + ' | not read in full (out of time)', 'found');
      return;
    }
    Utilities.sleep(FIND_PAUSE_MS);
    var v;
    try { v = productVersions_(job.shop, m.id); } catch (e) {
      log(head + ' | could not read it: ' + (e && e.message ? e.message : e), 'error');
      return;
    }
    var live = v.buyable;
    var liveById = live ? byTikTokId_(live.skus) : {};
    log(head + ' | under review: "' + v.pending.title + '" ' + v.pending.status + ', ' + v.pending.skus.length +
      ' SKUs | live: ' + (live ? live.status + ', ' + live.skus.length + ' SKUs' : 'none'), 'found');
    v.pending.skus.forEach(function (s) {
      var lv = liveById[String(s.id)];
      log('  ' + m.id + ' SKU ' + s.id + ' | seller_sku "' + (s.sellerSku || '') + '" | ' + attributesText_(s) +
        ' | price ' + (lv ? lv.priceAmount + ' (live)' : s.priceAmount + ' (under review)') +
        ' | stock ' + (lv ? lv.quantity + ' (live)' : s.quantity + ' (under review)') +
        ((s.inventories || []).length > 1 ? ' in ' + s.inventories.length + ' warehouses' : '') +
        ' | image ' + (s.skuImgUri ? 'yes' : 'NO') + (lv ? '' : ' | NOT LIVE YET'), 'sku');
    });
    if (live) {
      var inReview = byTikTokId_(v.pending.skus);
      live.skus.forEach(function (s) {
        if (!inReview[String(s.id)]) log('  ' + m.id + ' SKU ' + s.id + ' is live but not in the version under review: ' + attributesText_(s), 'sku');
      });
    }
    var skeleton = {};
    v.pending.skus.forEach(function (s, k) { skeleton[String(s.id)] = k + 1; });
    log('  ' + m.id + ' codes in read order (a starting point for codeListing, check before use): ' + JSON.stringify(skeleton), 'note', 5000);
  });

  log('Searched ' + statuses.join(', ') + ': ' + scanned + ' products, ' + matches.length + ' with ' +
    keywords.map(function (k) { return '"' + k + '"'; }).join(' / ') + ' in the title' +
    (matches.length ? ': ' + matches.map(function (m) { return m.id + ' "' + m.title + '"'; }).join('; ') : '') +
    (gaps.length ? ' | INCOMPLETE: ' + gaps.join(' / ') : ''),
    gaps.length ? 'problems' : 'ok', 5000);
  return { status: 'previewed', scanned: scanned, matches: matches.length };
}

// ── kind 'codeListing' ───────────────────────────────────────────────────
//
// Gives every variation of one listing a code, H1..HN, and the listing a
// title prefix, "(H) " (the door knob listing, Brien 9 Dec). The SKU -> number
// map is written by hand from a findProducts preview (job.codes, tiktok sku
// id -> n), so nothing is guessed from a name. Built on the renamePrefix
// machinery: ONE partial_edit restating every SKU exactly (buildRenamePayload_:
// restatedSku_, pricedFromLive_, salesShape_, unique-combination guard), on
// which only the coded attribute's value_name, the seller_sku and the title
// differ, proved against the plain restatement before anything is sent.
//
// Job: { kind: 'codeListing', id, mode: 'preview' | 'apply', shop, listingId,
//        prefix: 'H', titlePrefix: '(H) ', codes: { skuId: n }, titleHas? }

/** A leading code such as "A12 " or "JP3 ", stripped before the new one goes on. */
var LEADING_CODE_RE = /^[A-Z]{1,3}\d+\s/;

/** "H<n> " + the name, less any leading code. */
function codedName_(name, prefix, n) {
  var rest = String(name || '');
  if (LEADING_CODE_RE.test(rest)) rest = rest.replace(/^[A-Z]{1,3}\d+\s+/, '');
  rest = rest.trim();
  return prefix + n + (rest ? ' ' + rest : '');
}

/** The title with the prefix, unless it already starts with it. Nothing else changes. */
function codedTitle_(title, titlePrefix) {
  var t = String(title || '');
  var mark = String(titlePrefix || '').trim();
  if (!mark || t.replace(/^\s+/, '').indexOf(mark) === 0) return t;
  return String(titlePrefix) + t;
}

/** The index in `sku.attributes` of the attribute with this key, or -1. */
function attributeIndex_(sku, key) {
  var attrs = sku.attributes || [];
  for (var i = 0; i < attrs.length; i++) if (attributeKey_(attrs[i]) === key) return i;
  return -1;
}

/**
 * Which attribute carries each variation's own name. One attribute: that one.
 * Several (Seller Center's Color + Size): the one attribute whose value is
 * different on every SKU, since a value shared by two SKUs cannot take two
 * codes. None or more than one such attribute is ambiguous: { key: '' }.
 */
function namingAttribute_(skus) {
  var shape = (skus[0] && skus[0].attributes) || [];
  if (shape.length <= 1) return { key: shape.length ? attributeKey_(shape[0]) : '', name: shape.length ? shape[0].name : '', why: '' };
  var distinct = shape.filter(function (a) {
    var key = attributeKey_(a);
    var seen = {};
    return skus.every(function (s) {
      var i = attributeIndex_(s, key);
      if (i < 0) return false;
      var v = s.attributes[i];
      var k = v.valueId ? 'id:' + v.valueId : 'name:' + String(v.valueName || '').toLowerCase();
      if (seen[k]) return false;
      seen[k] = true;
      return true;
    });
  });
  if (distinct.length === 1) return { key: attributeKey_(distinct[0]), name: distinct[0].name, why: '' };
  return { key: '', name: '', why: 'the listing has ' + shape.length + ' sales attributes (' +
    shape.map(function (a) { return a.name || a.id; }).join(', ') + ') and ' +
    (distinct.length ? distinct.length + ' of them (' + distinct.map(function (a) { return a.name || a.id; }).join(', ') + ') differ'
                     : 'none of them differs') + ' on every variation, so which one carries the name is ambiguous' };
}

/**
 * Read the listing and work out the whole edit. Sends nothing. `problems`
 * empty means an apply may send `payload`.
 */
function codePlan_(job) {
  var listingId = String(job.listingId || '');
  var prefix = String(job.prefix || '').toUpperCase();
  var plan = { problems: [], notes: [], targets: [], payload: null, alsoKeep: [], title: '', newTitle: '',
               status: '', liveStatus: '', skuCount: 0, n: 0, attribute: '', versions: null };
  var problem = function (m) { plan.problems.push(m); };
  if (!listingId || !job.shop || !/^[A-Z]{1,3}$/.test(prefix) || !String(job.titlePrefix || '').trim()) {
    problem('The job is missing listingId, shop, a prefix of 1-3 letters or titlePrefix.');
    return plan;
  }

  // ── the map: every number 1..N exactly once ──
  var codes = job.codes || {};
  var ids = Object.keys(codes);
  plan.n = ids.length;
  if (!ids.length) problem('job.codes is empty.');
  var byN = {};
  ids.forEach(function (id) {
    var n = Number(codes[id]);
    if (!(n >= 1 && n === Math.floor(n))) { problem('sku ' + id + ' has code ' + codes[id] + ', not a whole number from 1.'); return; }
    if (byN[n]) problem(prefix + n + ' is given to two SKUs (' + byN[n] + ' and ' + id + ').');
    else byN[n] = id;
  });
  for (var k = 1; k <= ids.length; k++) if (!byN[k]) problem('No SKU has ' + prefix + k + ': the codes must be 1 to ' + ids.length + ', each once.');
  if (plan.problems.length) return plan;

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
  if (!live) problem('No live version on TikTok.');
  else {
    plan.liveStatus = String(live.status || '');
    if (plan.liveStatus !== 'ACTIVATE') problem('The listing is ' + plan.liveStatus + ', not ACTIVATE.');
    if (live.title !== pending.title) problem('The title live ("' + live.title + '") and under review ("' + pending.title + '") differ: an edit is in flight.');
  }
  if (job.titleHas && String(pending.title).toLowerCase().indexOf(String(job.titleHas).toLowerCase()) < 0) {
    problem('The title is "' + pending.title + '", not one containing "' + job.titleHas + '": wrong listing?');
  }

  // ── every SKU coded, every code a SKU, all of them live ──
  var underReview = byTikTokId_(pending.skus);
  var buyable = live ? byTikTokId_(live.skus) : {};
  pending.skus.forEach(function (s) {
    if (!(String(s.id) in codes)) problem('SKU ' + s.id + ' "' + attributesText_(s) + '" [' + (s.sellerSku || '') + '] is on the listing but not in job.codes.');
    else if (live && !buyable[String(s.id)]) problem('SKU ' + s.id + ' "' + attributesText_(s) + '" is not live yet (under review).');
  });
  if (live) {
    live.skus.forEach(function (s) {
      if (!underReview[String(s.id)]) problem('SKU ' + s.id + ' "' + attributesText_(s) + '" is live but not in the version under review.');
    });
  }
  ids.forEach(function (id) { if (!underReview[id]) problem('job.codes names SKU ' + id + ' (' + prefix + codes[id] + '), which is not on the listing.'); });

  // ── which attribute carries the name ──
  var naming = { key: '', name: '', why: 'the listing has no variations' };
  if (pending.skus.length) {
    try {
      salesShape_(pending.skus, listingId, 'code the variations on');
      naming = namingAttribute_(pending.skus);
    } catch (e) {
      naming = { key: '', name: '', why: (e && e.message ? e.message : String(e)) };
    }
  }
  if (!naming.key) problem('Cannot tell which attribute to rename: ' + naming.why + '.');
  plan.attribute = naming.name || naming.key;

  // ── each target ──
  var renames = {};
  var newNames = {};
  var newSellers = {};
  var maxName = valueNameMaxFor_(job.shop);
  ids.slice().sort(function (a, b) { return codes[a] - codes[b]; }).forEach(function (id) {
    var n = Number(codes[id]);
    var t = { skuId: id, n: n, code: prefix + n, name: '', sellerSku: '', newName: '', attrIndex: -1,
              price: '', qty: '', others: '' };
    plan.targets.push(t);
    var p = underReview[id];
    if (!p || !naming.key) return;
    var idx = attributeIndex_(p, naming.key);
    if (idx < 0) { problem('SKU ' + id + ' has no ' + plan.attribute + ' attribute.'); return; }
    var a = p.attributes[idx];
    var lv = buyable[id];
    t.attrIndex = idx;
    t.name = String(a.valueName || '');
    t.sellerSku = String(p.sellerSku || '');
    t.price = lv ? lv.priceAmount : p.priceAmount;
    t.qty = lv ? lv.quantity : p.quantity;
    t.others = (p.attributes || []).filter(function (x, i) { return i !== idx; })
      .map(function (x) { return x.name + '=' + x.valueName; }).join('; ');
    if (!t.name) { problem('SKU ' + id + ' has no ' + plan.attribute + ' name to keep.'); return; }
    if (lv) {
      var li = attributeIndex_(lv, naming.key);
      var liveName = li >= 0 ? String(lv.attributes[li].valueName || '') : '';
      if (liveName !== t.name) problem('SKU ' + id + ' is "' + t.name + '" under review but "' + liveName + '" live: an edit is in flight.');
    }
    if ((p.inventories || []).length > 1) problem(t.code + ' (sku ' + id + ') is stocked in more than one warehouse.');
    if (!p.skuImgUri) problem(t.code + ' (sku ' + id + ') has no variation photo (an edit would give it the main image).');
    t.newName = codedName_(t.name, prefix, n);
    var bad = validateVariantName_(t.newName, maxName);
    if (bad) problem(t.code + ' "' + t.newName + '": ' + bad);
    else if (t.newName.length > VALUE_NAME_PROVEN) plan.notes.push(t.code + ' "' + t.newName + '" is ' + t.newName.length + ' characters: over the ' + VALUE_NAME_PROVEN + ' TikTok has always taken (the shop is at ' + maxName + ').');
    if (LEADING_CODE_RE.test(t.name)) plan.notes.push(t.code + ': the old code "' + t.name.split(/\s/)[0] + '" is dropped from "' + t.name + '".');
    if (t.sellerSku && t.sellerSku !== t.code) plan.notes.push(t.code + ': seller_sku "' + t.sellerSku + '" is replaced.');
    renames[id] = { valueName: t.newName, sellerSku: t.code, attrIndex: idx };
    newNames[nameKey_(t.newName)] = t.code;
    newSellers[t.code.toLowerCase()] = t.code;
  });

  // ── nothing on the listing already carries a target name or code ──
  [pending.skus, live ? live.skus : []].forEach(function (list) {
    list.forEach(function (s) {
      var i = naming.key ? attributeIndex_(s, naming.key) : -1;
      var name = i >= 0 ? s.attributes[i].valueName : s.valueName;
      if (newNames[nameKey_(name)]) problem('SKU ' + s.id + ' is already named "' + name + '", the name ' + newNames[nameKey_(name)] + ' would get.');
      if (s.sellerSku && newSellers[String(s.sellerSku).toLowerCase()]) problem('SKU ' + s.id + ' already has seller_sku ' + s.sellerSku + '.');
    });
  });
  plan.problems = plan.problems.filter(function (m, i) { return plan.problems.indexOf(m) === i; });

  // ── the title ──
  plan.newTitle = codedTitle_(pending.title, job.titlePrefix);
  if (plan.newTitle === pending.title) plan.notes.push('The title already starts with "' + String(job.titlePrefix).trim() + '": left as it is.');
  else {
    var titleBad = validateTitle_(plan.newTitle);
    if (titleBad) problem('The new title "' + plan.newTitle + '" breaks TikTok\'s title rules: ' + titleBad);
  }

  // ── the payload, and proof that only the names, codes and title differ ──
  if (!plan.problems.length || job.mode !== 'apply') {
    try {
      var priced = pricedFromLive_(pending, live);
      plan.alsoKeep = pendingToCarry_(listingId, pending, null);
      if (plan.alsoKeep.length) {
        problem('The app holds ' + plan.alsoKeep.length + ' variation(s) pushed to this listing and not yet in TikTok\'s read (' +
          plan.alsoKeep.map(function (x) { return x.sellerSku; }).join(', ') + '): they are not in job.codes.');
      }
      plan.payload = buildRenamePayload_(priced, plan.alsoKeep, renames);
      var plain = buildRenamePayload_(priced, plan.alsoKeep, {});
      var changed = 0;
      plan.payload.skus.forEach(function (s, i) {
        if (JSON.stringify(s) === JSON.stringify(plain.skus[i])) return;
        changed++;
        var r = renames[String(s.id)];
        if (!r) { problem('The payload changes ' + s.id + ', which is not a target. This is a bug.'); return; }
        var strip = function (sku) {
          var x = JSON.parse(JSON.stringify(sku));
          delete x.sales_attributes[r.attrIndex].value_id;
          delete x.sales_attributes[r.attrIndex].value_name;
          delete x.seller_sku;
          return JSON.stringify(x);
        };
        if (strip(s) !== strip(plain.skus[i])) problem('The payload changes more than the name of ' + s.id + '. This is a bug.');
        var a = s.sales_attributes[r.attrIndex];
        if (a.value_name !== r.valueName || a.value_id !== undefined || String(s.seller_sku || '') !== r.sellerSku) {
          problem('The payload does not carry the planned name of ' + s.id + '. This is a bug.');
        }
      });
      if (changed !== Object.keys(renames).length) problem('The payload changes ' + changed + ' SKUs, not ' + Object.keys(renames).length + '.');
      if (plan.newTitle !== pending.title) plan.payload.title = plan.newTitle;
    } catch (e) {
      problem('Could not build the edit: ' + (e && e.message ? e.message : e));
      plan.payload = null;
    }
  }
  return plan;
}

/** Log rows describing a code plan: one per target, the payload, then the verdict. */
function codeLogPlan_(plan, job) {
  var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 1000); };
  plan.targets.forEach(function (t) {
    log(t.code + ' | sku ' + t.skuId + ' | now "' + t.name + '" [' + t.sellerSku + ']' + (t.others ? ' {' + t.others + '}' : '') +
      ' | new "' + t.newName + '" [' + t.code + '] | ' + t.price + ', ' + t.qty + ' in stock', 'plan');
  });
  log('Title: "' + plan.title + '" -> "' + plan.newTitle + '"' + (plan.newTitle === plan.title ? ' (unchanged)' : ''), 'plan');
  plan.notes.forEach(function (n) { log(n, 'note'); });
  if (plan.payload) {
    var text = JSON.stringify(plan.payload);
    log('Planned partial_edit: ' + plan.payload.skus.length + ' SKUs (' + plan.skuCount + ' read), ' +
      (plan.payload.title ? 'title changed' : 'title unchanged') + ', attribute "' + plan.attribute + '", ' +
      text.length + ' bytes. Payload: ' + text, 'payload', 45000);
  }
  log(job.listingId + ' "' + plan.title + '" | under review ' + plan.status + ', live ' + (plan.liveStatus || '-') + ' | ' +
    plan.skuCount + ' SKUs | ' + (plan.problems.length ? 'PROBLEMS: ' + plan.problems.join(' / ') : 'every check passed'),
    plan.problems.length ? 'problems' : 'ok', 5000);
}

/** mode 'preview': read, log, send nothing. */
function codePreview_(job) {
  codeLogPlan_(codePlan_(job), job);
  return { status: 'previewed' };
}

/**
 * mode 'apply': plan again on a fresh read, refuse on any problem, send ONE
 * partial_edit (SKUs and title together), read it back, then put the listing
 * on the app's list (as addListing does, only if it is not there) and set the
 * listing's counter for the prefix so the app's next code is <prefix><N+1>.
 * addListing writes no SKUs-tab rows (the phone shows a Seller Center
 * variation from TikTok's read), so neither does this. Never throws.
 */
function codeApply_(job) {
  return withScriptLock_(30000, function () {
    var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 3000); };
    var plan = codePlan_(job);
    codeLogPlan_(plan, job);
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
      log('TikTok REFUSED the edit. Nothing changed in the app\'s Listings tab or the counters.', 'refused');
      return { status: 'refused-by-tiktok' };
    }

    var prefix = String(job.prefix).toUpperCase();
    var nameOn = function (s, t) {
      var a = (s.attributes || [])[t.attrIndex];
      return a ? String(a.valueName || '') : String(s.valueName || '');
    };
    var shows = function (s, t) { return !!s && nameKey_(nameOn(s, t)) === nameKey_(t.newName) && String(s.sellerSku || '') === t.code; };
    var showsAll = function (v) {
      if (!v) return false;
      var by = byTikTokId_(v.pending.skus);
      return v.pending.title === plan.newTitle && plan.targets.every(function (t) { return shows(by[t.skuId], t); });
    };
    var readBack = function (ms) {
      Utilities.sleep(ms);
      try { return productVersions_(job.shop, job.listingId); } catch (e) {
        log('Could not read the listing back: ' + (e && e.message ? e.message : e), 'error');
        return null;
      }
    };
    var after = readBack(PRICE_RECHECK_MS);
    if (!showsAll(after)) after = readBack(RENAME_RECHECK_MS) || after;
    var now = after ? after.pending.skus : [];
    var nowById = byTikTokId_(now);
    var nowLive = after && after.buyable ? byTikTokId_(after.buyable.skus) : {};
    var confirmed = 0;
    var lost = [];
    plan.targets.forEach(function (t) {
      var s = nowById[t.skuId];
      var newId = '';
      if (!s) {
        for (var i = 0; i < now.length; i++) if (now[i].sellerSku === t.code) s = now[i];
        if (s) newId = String(s.id);
      }
      var ok = shows(s, t);
      if (ok) confirmed++;
      var lv = s ? nowLive[String(s.id)] : null;
      log(t.code + ' | under review now: ' + (s ? '"' + nameOn(s, t) + '" [' + s.sellerSku + ']' : 'MISSING') +
        ' | live: ' + (lv ? '"' + nameOn(lv, t) + '"' : 'not yet') + ' | sku ' + t.skuId + (newId ? ' NEW ID ' + newId : ''),
        ok ? 'ok' : 'NOT CONFIRMED', 1000);
      if (!s) lost.push(t.code + ' sku ' + t.skuId);
    });
    var titleNow = after ? after.pending.title : '';
    var titleOk = titleNow === plan.newTitle;
    log('Title under review now: "' + titleNow + '"' + (after && after.buyable ? ' | live: "' + after.buyable.title + '"' : '') +
      (titleOk ? '' : ' | wanted "' + plan.newTitle + '"'), titleOk ? 'ok' : 'NOT CONFIRMED');
    log(confirmed + ' of ' + plan.targets.length + ' codes confirmed, title ' + (titleOk ? 'confirmed' : 'NOT confirmed') + '; ' +
      now.length + ' SKUs on the listing now (' + plan.skuCount + ' before)' + (lost.length ? '. MISSING NOW: ' + lost.join(', ') : ''),
      (confirmed === plan.targets.length && titleOk && !lost.length) ? 'ok' : 'error');

    if (confirmed !== plan.targets.length) {
      log((accepted ? 'TikTok accepted the edit but' : 'TikTok gave no clear answer and') + ' the read-back shows ' +
        confirmed + ' of ' + plan.targets.length + ' codes. The app\'s Listings tab and the counter were NOT changed; ' +
        'run a new preview to see where it stands.', 'error');
      return { status: confirmed ? 'partly-applied' : (accepted ? 'not-confirmed' : 'unclear'), confirmed: confirmed };
    }

    // ── the app's own records, once every code shows ──
    var listed = false;
    try {
      var existing = listListings_(job.shop).filter(function (x) { return String(x.listing_id) === String(job.listingId); })[0];
      if (existing) {
        log('Listings tab: already there' + (String(existing.hidden_at || '') ? ' but HIDDEN (taken off the list on ' + existing.hidden_at + '); left as it is' : '') + '.', 'ok');
      } else {
        addListing_(job.shop, String(job.listingId), 'one-off', titleOk ? plan.newTitle : titleNow || plan.title);
        listed = true;
        log('Listings tab: added, so the phones can see it.', 'ok');
      }
    } catch (e) {
      log('Listings tab NOT updated: ' + (e && e.message ? e.message : e) + '. Add it in the app by its id.', 'error');
    }
    var seqKey = 'SEQ_' + String(job.listingId) + '_' + prefix;
    try {
      var seq = raiseCounter_(seqKey, plan.targets.length);
      log('Counter: ' + seqKey + ' ' + seq[0] + ' -> ' + seq[1] + '. Next ' + prefix + ' on this listing: ' + prefix + (seq[1] + 1) + '.', 'ok');
    } catch (e) {
      log('Counter not raised: ' + e, 'error');
    }
    return { status: titleOk ? 'applied' : 'applied-title-not-confirmed', confirmed: confirmed, listed: listed };
  });
}

// ── kind 'seedSkuCosts' ──────────────────────────────────────────────────
//
// Gives the variations of a Seller Center listing a unit cost (the door knob
// listing, Brien 9 Dec: US$2.00 on each). A cost lives only on a SKUs-tab
// row (Orders' attachCostTotals_, the factory sheet's applyCosts_ and the
// Summary all read costIndex_), and a listing made in Seller Center and added
// with addListing_ / codeListing has none. So this writes ONE row per coded
// live SKU, shaped exactly as a push of ours already confirmed by TikTok:
//
//   status 'pushed', tiktok_sku_id and tiktok_product_id set, identifier the
//   code (K12), variant TikTok's value_name, confirmed_at now
//     -> listingState_ pairs it to its SKU by id (pairRows_ step 1) and draws
//        it as ours, with its cost and Edit cost (setVariationCost_);
//        skuRowUpdates_ has nothing to stamp; a variation later deleted in
//        Seller Center is marked removed after the grace, like any other.
//     -> pendingToCarry_ never carries it (confirmed_at set, and its id is in
//        every read while it is live), so no edit re-sends it.
//   pushed_at blank -> pushedToday_ does not count the listing as created today.
//   price and stock as TikTok has them live: only a fallback for display and
//     the stock/price writes' record (setStock / setPrice keep them in step).
//   tiktok_image_uri, photo_url, photo_thumb_url blank -> the export takes
//     TikTok's own picture of the variation (photoIndex_ skips the row), and a
//     restore after a removal is refused with "no photo on record"
//     (TS-PRD-36) rather than re-created by the single-attribute append path.
//   idempotency_key blank, created_by 'one-off'.
//
// Reads TikTok (never writes it), then takes the script lock only for the one
// appendRows_ of the new rows, re-reading the SKUs tab inside it. Idempotent:
// a SKU that already has its row is skipped and its cost left as it is; a
// row that disagrees with TikTok (the code on another SKU id, the id under
// another code) refuses the whole job. Each cost set is logged as 'set_cost',
// as the app's Edit cost logs it. Never throws.
//
// Job: { kind: 'seedSkuCosts', id, mode: 'preview' | 'apply', shop, listingId,
//        prefix: 'K', cost: '2.00', currency: 'USD', expect?: 85 }

/**
 * The code a SKU carries for `prefix`: its seller_sku (K12) and/or the code
 * at the front of a value name ("K12 Brass knob"). { n, name, why }: n the
 * number, name the value name that carries it (else the first), why a reason
 * when there is no single code.
 */
function seedCodeOf_(sku, prefix) {
  var attrs = sku.attributes && sku.attributes.length ? sku.attributes : [{ valueName: sku.valueName }];
  var fromSeller = seqOf_(String(sku.sellerSku || ''), prefix);
  var named = {};
  var name = '';
  attrs.forEach(function (a) {
    var n = seqOf_(identifierFromVariation_(a.valueName), prefix);
    if (!n) return;
    named[n] = true;
    if (!name) name = String(a.valueName || '');
  });
  var fromNames = Object.keys(named).map(Number);
  var out = { n: 0, name: name || String(sku.valueName || attrs[0].valueName || ''), why: '' };
  if (fromNames.length > 1) out.why = 'its names carry ' + fromNames.map(function (n) { return prefix + n; }).join(' and ');
  else if (fromSeller && fromNames.length && fromNames[0] !== fromSeller) {
    out.why = 'seller_sku says ' + prefix + fromSeller + ' but its name says ' + prefix + fromNames[0];
  } else out.n = fromSeller || fromNames[0] || 0;
  if (!out.n && !out.why) out.why = 'no ' + prefix + '<n> code in its seller_sku or name';
  return out;
}

/**
 * Read the listing and the SKUs tab and work out the rows to write. Writes
 * nothing. `problems` empty means an apply may write `rows`.
 */
function seedPlan_(job) {
  var listingId = String(job.listingId || '');
  var prefix = String(job.prefix || '').toUpperCase();
  var cost = String(job.cost === undefined || job.cost === null ? '' : job.cost).trim();
  var currency = String(job.currency || '').trim().toUpperCase();
  var plan = { problems: [], notes: [], rows: [], existing: [], title: '', status: '', skuCount: 0,
               cost: cost, currency: currency };
  var problem = function (m) { plan.problems.push(m); };
  var shop = shopById_(String(job.shop || ''));
  if (!listingId || !shop || !/^[A-Z]{1,3}$/.test(prefix)) {
    problem('The job is missing listingId, a known shop or a prefix of 1-3 letters.');
    return plan;
  }
  var bad = !cost ? 'no cost given.' : validateCost_(cost);
  if (bad || !COST_CURRENCIES[currency]) {
    problem('The cost "' + cost + '" ' + currency + ' is not one the app stores: ' + (bad || 'the currency must be SGD, USD or CNY.'));
    return plan;
  }

  var versions;
  try { versions = productVersions_(job.shop, listingId); } catch (e) {
    problem('Could not read the listing: ' + (e && e.message ? e.message : e));
    return plan;
  }
  var live = versions.buyable;
  var pending = versions.pending;
  plan.title = String((live && live.title) || pending.title || '');
  if (!live) { problem('No live version on TikTok.'); return plan; }
  plan.status = String(live.status || '');
  plan.skuCount = live.skus.length;
  if (plan.status !== 'ACTIVATE') problem('The listing is ' + plan.status + ', not ACTIVATE.');
  if (!live.skus.length) problem('The listing has no variations.');
  if (job.expect && Number(job.expect) !== live.skus.length) {
    problem('The listing has ' + live.skus.length + ' live variations, not the ' + job.expect + ' expected.');
  }

  // ── every live SKU carries one code, each code once, the same under review ──
  var underReview = byTikTokId_(pending.skus);
  var liveIds = byTikTokId_(live.skus);
  pending.skus.forEach(function (s) {
    if (!liveIds[String(s.id)]) problem('SKU ' + s.id + ' "' + attributesText_(s) + '" is under review and not live: an edit is in flight.');
  });
  var byCode = {};
  var targets = [];
  live.skus.forEach(function (s) {
    var id = String(s.id || '');
    var c = seedCodeOf_(s, prefix);
    if (!id) { problem('TikTok returned a live variation without an id ("' + attributesText_(s) + '").'); return; }
    if (!c.n) { problem('SKU ' + id + ' "' + attributesText_(s) + '" [' + (s.sellerSku || '') + '] has no single code: ' + c.why + '.'); return; }
    var code = prefix + c.n;
    var p = underReview[id];
    if (p && seedCodeOf_(p, prefix).n !== c.n) problem('SKU ' + id + ' is ' + code + ' live but not under review: an edit is in flight.');
    if (byCode[code]) { problem(code + ' is on two SKUs (' + byCode[code] + ' and ' + id + ').'); return; }
    byCode[code] = id;
    targets.push({ skuId: id, n: c.n, code: code, name: c.name, sellerSku: String(s.sellerSku || ''),
                   price: priceText_(s.priceAmount), qty: Number(s.quantity || 0) });
  });
  targets.sort(function (a, b) { return a.n - b.n; });

  // ── the SKUs tab: a row already there is skipped, a row that disagrees refuses ──
  var rows;
  try { rows = listSkus_(listingId); } catch (e) { problem('Could not read the SKUs tab: ' + e); return plan; }
  var drawn = rows.filter(function (r) { var st = String(r.status); return st === 'pushed' || st === 'removed'; });
  targets.forEach(function (t) {
    var holders = drawn.filter(function (r) {
      return String(r.tiktok_sku_id || '') === t.skuId || String(r.identifier || '').trim().toUpperCase() === t.code;
    });
    if (!holders.length) { plan.rows.push(t); return; }
    var h = holders[0];
    if (holders.length === 1 && String(h.status) === 'pushed' && String(h.tiktok_sku_id || '') === t.skuId &&
        String(h.identifier || '') === t.code) {
      t.row = String(h.sku_id || '');
      t.had = costLabel_(h.cost, h.cost_currency);
      plan.existing.push(t);
      return;
    }
    problem(t.code + ' (sku ' + t.skuId + ') has ' + holders.length + ' row(s) that do not match it: ' + holders.map(function (r) {
      return 'row ' + (r.sku_id || '?') + ' ' + r.identifier + ' ' + r.status + ' sku ' + (r.tiktok_sku_id || '-');
    }).join('; ') + '.');
  });
  rows.forEach(function (r) {
    var ident = String(r.identifier || '').trim().toUpperCase();
    if (!seqOf_(ident, prefix)) return;
    var st = String(r.status);
    if (st !== 'pushed' && st !== 'removed') plan.notes.push('SKUs tab: ' + ident + ' row ' + r.sku_id + ' (' + st + ') is not a listed variation and is left as it is.');
    else if (!byCode[ident] && !liveIds[String(r.tiktok_sku_id || '')]) plan.notes.push('SKUs tab: ' + ident + ' (' + st + ', row ' + r.sku_id + ') is not live on TikTok and is left as it is.');
  });
  try {
    if (!listListings_(job.shop).some(function (l) { return String(l.listing_id) === listingId; })) {
      plan.notes.push('The listing is not on the app\'s Listings tab: the phones will not show it until it is added.');
    }
  } catch (e) { /* only a hint */ }
  return plan;
}

/** One SKUs-tab row for a coded Seller Center variation (see the section comment). */
function seedRow_(job, plan, t, nowIso) {
  var shop = shopById_(String(job.shop));
  return {
    sku_id: Utilities.getUuid(),
    listing_id: String(job.listingId), shop_id: String(job.shop), brand: shop ? shop.brand : '',
    identifier: t.code, title: plan.title, variant: t.name,
    price: t.price, stock: t.qty, weight_kg: '', dims_cm: '',
    tiktok_image_uri: '', photo_url: '', photo_thumb_url: '', category_id: '',
    status: 'pushed', error: '', tiktok_product_id: String(job.listingId), tiktok_sku_id: t.skuId,
    confirmed_at: nowIso, idempotency_key: '', created_at: nowIso, pushed_at: '', created_by: 'one-off',
    removed_at: '', cost: plan.cost, cost_currency: plan.currency
  };
}

/** Log rows describing a seed plan: one per SKU, then the verdict. */
function seedLogPlan_(plan, job) {
  var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 1000); };
  var want = costLabel_(plan.cost, plan.currency);
  plan.rows.forEach(function (t) {
    log(t.code + ' | sku ' + t.skuId + ' | "' + t.name + '" [' + t.sellerSku + '] | ' + t.price + ', ' + t.qty +
      ' in stock | no row yet | cost (none) -> ' + want, 'plan');
  });
  plan.existing.forEach(function (t) {
    log(t.code + ' | sku ' + t.skuId + ' | has row ' + t.row + ' with cost ' + t.had + ': left as it is (change it with Edit cost)', 'skip');
  });
  plan.notes.forEach(function (n) { log(n, 'note'); });
  log(job.listingId + ' "' + plan.title + '" | live ' + (plan.status || '-') + ' | ' + plan.skuCount + ' SKUs | ' +
    plan.rows.length + ' row(s) to write at ' + want + ', ' + plan.existing.length + ' already there | ' +
    (plan.problems.length ? 'PROBLEMS: ' + plan.problems.join(' / ') : 'every check passed'),
    plan.problems.length ? 'problems' : 'ok', 5000);
}

function seedSkuCosts_(job) {
  var log = function (detail, result, max) { logEvent_('one-off', job.id, job.shop, detail, result, max || 3000); };
  try {
    var plan = seedPlan_(job);
    seedLogPlan_(plan, job);
    if (job.mode !== 'apply') return { status: 'previewed', toWrite: plan.rows.length, existing: plan.existing.length };
    if (plan.problems.length) {
      log('NOTHING WRITTEN: ' + plan.problems.join(' / '), 'refused');
      return { status: 'refused' };
    }
    if (!plan.rows.length) {
      log('Nothing to write: every coded SKU already has its row.', 'ok');
      return { status: 'nothing-to-do', written: 0, existing: plan.existing.length };
    }
    var listingId = String(job.listingId);
    var written = withScriptLock_(30000, function () {
      // Again under the lock: a row written since the plan (a phone, another
      // run) is not written a second time.
      invalidateRead_(TAB_SKUS);
      var now = listSkus_(listingId).filter(function (r) { var st = String(r.status); return st === 'pushed' || st === 'removed'; });
      var fresh = plan.rows.filter(function (t) {
        return !now.some(function (r) {
          return String(r.tiktok_sku_id || '') === t.skuId || String(r.identifier || '').trim().toUpperCase() === t.code;
        });
      });
      if (fresh.length < plan.rows.length) {
        log((plan.rows.length - fresh.length) + ' SKU(s) got a row since the plan and are skipped.', 'note');
      }
      var at = new Date().toISOString();
      var values = fresh.map(function (t) {
        var row = seedRow_(job, plan, t, at);
        return HEADERS[TAB_SKUS].map(function (h) { return row[h] === undefined ? '' : row[h]; });
      });
      if (values.length) appendRows_(TAB_SKUS, values, [listingId]);
      return fresh;
    });
    var change = costLabel_(plan.cost, plan.currency);
    written.forEach(function (t) {
      logEvent_('one-off', 'set_cost', listingId, t.code + ' cost: (none) -> ' + change, 'ok');
    });
    log('SKUs tab: ' + written.length + ' row(s) written at ' + change + ' (' +
      written.map(function (t) { return t.code; }).join(', ') + '); ' + plan.existing.length + ' already there.', 'ok', 5000);
    return { status: 'applied', written: written.length, existing: plan.existing.length };
  } catch (e) {
    log('failed: ' + (e && e.message ? e.message : e) + '. Nothing is half-written (one append); ' +
      'run a new preview with a new id to see where it stands.', 'error');
    return { status: 'error' };
  }
}

// ── kind 'fixCostCurrency' ───────────────────────────────────────────────
//
// Puts a cost typed in the wrong currency right, keeping the figure: the
// E1-E5 costs of 5 saved as S$5.00 while the picker defaulted to SGD (Brien,
// 10 Dec: they are US$5.00). The cost is ours alone (never sent to TikTok),
// so this reads and writes the SKUs tab only.
//
// Per identifier, under the script lock runOneOffJob_ already holds:
//   no listed row on the listing        -> logged 'refused', nothing changed
//   already `cost` in `to` (US$5.00)    -> logged 'skip', nothing changed
//   anything but `cost` in `from`       -> logged 'refused', left as it is
//   exactly `cost` in `from` (S$5.00)   -> setVariationCost_ with that as the
//     expected before, so it is the app's own Edit cost: every listed row of
//     the identifier, the same guards, and its 'set_cost' Log line (actor
//     'one-off'). Then one job line "E1: cost now US$5.00, was S$5.00".
// One row refused never stops the others. A second run changes nothing:
// the id is claimed once (ONE_OFF_DONE), and a fresh id finds them settled.
// Never throws.
//
// Job: { kind: 'fixCostCurrency', id, mode: 'apply' | 'preview', shop,
//        listingId, identifiers: ['E1', ...], cost: '5', from: 'SGD', to: 'USD' }

function fixCostCurrency_(job) {
  var listingId = String(job.listingId || '');
  var log = function (detail, result) { logEvent_('one-off', job.id, listingId, detail, result, 1000); };
  var out = { status: 'applied', changed: [], skipped: [], refused: [] };
  try {
    var cost = String(job.cost === undefined || job.cost === null ? '' : job.cost).trim();
    var from = String(job.from || '').trim().toUpperCase();
    var to = String(job.to || '').trim().toUpperCase();
    var ids = (job.identifiers || []).map(function (x) { return String(x || '').trim(); }).filter(Boolean);
    if (!listingId || !ids.length || validateCost_(cost) || !cost || !COST_CURRENCIES[from] || !COST_CURRENCIES[to] || from === to) {
      log('NOTHING CHANGED: the job needs a listingId, identifiers, a cost and two different currencies the app stores.', 'refused');
      return { status: 'refused' };
    }
    var was = costLabel_(cost, from);
    var want = costLabel_(cost, to);
    ids.forEach(function (ident) {
      invalidateRead_(TAB_SKUS);
      var rows = listSkus_(listingId);
      var mine = rows.filter(function (r) { return String(r.identifier || '') === ident && String(r.status) === 'pushed'; });
      if (!mine.length) {
        out.refused.push(ident);
        log(ident + ': no listed row on this listing. Nothing changed.', 'refused');
        return;
      }
      var cur = costIndex_(listingId, rows)[ident] || null;
      var now = cur ? costKey_(cur.cost, cur.currency) : '';
      var nowLabel = cur ? costLabel_(cur.cost, cur.currency) : '(none)';
      if (now === costKey_(cost, to)) {
        out.skipped.push(ident);
        log(ident + ': already ' + want + '. Nothing to do.', 'skip');
        return;
      }
      if (now !== costKey_(cost, from)) {
        out.refused.push(ident);
        log(ident + ': cost is ' + nowLabel + ', not the ' + was + ' this job corrects. Left as it is.', 'refused');
        return;
      }
      if (job.mode !== 'apply') {
        out.changed.push(ident);
        log(ident + ': would be ' + want + ', now ' + was + ' (preview: nothing written).', 'plan');
        return;
      }
      try {
        var r = setVariationCost_(listingId, ident, '', cost, to, cost, from, { name: 'one-off' });
        if (r && r.unchanged) {
          out.skipped.push(ident);
          log(ident + ': already ' + want + '. Nothing to do.', 'skip');
          return;
        }
        out.changed.push(ident);
        log(ident + ': cost now ' + want + ', was ' + was + '.', 'ok');
      } catch (e) {
        out.refused.push(ident);
        log(ident + ': not changed: ' + (e && e.message ? e.message : e), 'error');
      }
    });
    if (job.mode !== 'apply') out.status = 'previewed';
    else if (!out.changed.length) out.status = 'nothing-to-do';
    log(out.changed.length + ' changed to ' + want + (out.changed.length ? ' (' + out.changed.join(', ') + ')' : '') +
      ', ' + out.skipped.length + ' already ' + want + ', ' + out.refused.length + ' refused' +
      (out.refused.length ? ' (' + out.refused.join(', ') + ')' : '') + '.', out.refused.length ? 'problems' : 'ok');
    return out;
  } catch (e) {
    try { log('failed: ' + (e && e.message ? e.message : e), 'error'); } catch (ignored) { /* never throw */ }
    return { status: 'error' };
  }
}

// ── kind 'scopeCheck' (read-only) ────────────────────────────────────────
// Which TikTok Shop API permissions each connected shop's token really has
// (Brien, 9 Dec, after turning on every API feature in Partner Center).
// Per shop: a forced token refresh, its granted_scopes, then one cheap GET
// per area below. Only GETs, page_size 1 where a page exists, and only codes
// and counts are logged: never a response body (customer data), never a
// token, secret or app key.
//
// Not probed: promotion activities, affiliate and fulfillment package search.
// Their list endpoints are POST searches, and this job sends GETs only.

/** The probes: area, path, query. Dates filled at run time ({today}, {week}). */
var SCOPE_PROBES = [
  { area: 'seller: active shops', path: '/seller/202309/shops', query: {} },
  { area: 'seller: permissions', path: '/seller/202309/permissions', query: {} },
  { area: 'finance: statements', path: '/finance/202309/statements',
    query: { sort_field: 'statement_time', page_size: '1' } },
  { area: 'finance: payments', path: '/finance/202309/payments',
    query: { sort_field: 'create_time', page_size: '1' } },
  { area: 'analytics: shop performance', path: '/analytics/202405/shop/performance',
    query: { start_date_ge: '{week}', end_date_lt: '{today}', currency: 'LOCAL' } },
  { area: 'analytics: LIVE sessions', path: '/analytics/202509/shop_lives/performance',
    query: { start_date_ge: '{week}', end_date_lt: '{today}', page_size: '1', currency: 'LOCAL' } },
  { area: 'analytics: LIVE overview', path: '/analytics/202508/shop_lives/overview_performance',
    query: { start_date_ge: '{week}', end_date_lt: '{today}', currency: 'LOCAL' } },
  { area: 'customer service: conversations', path: '/customer_service/202309/conversations',
    query: { page_size: '1' } },
  { area: 'events: webhooks', path: '/event/202309/webhooks', query: {} }
];

function scopeProbeQuery_(q, now) {
  var day = function (ms) { return Utilities.formatDate(new Date(ms), 'Asia/Singapore', 'yyyy-MM-dd'); };
  var fill = { '{today}': day(now), '{week}': day(now - 7 * 86400000) };
  var out = {};
  Object.keys(q).forEach(function (k) { out[k] = fill[q[k]] !== undefined ? fill[q[k]] : q[k]; });
  return out;
}

/** How many items an answer lists: the length of the first array in data, or ''. */
function scopeProbeCount_(data) {
  if (!data || typeof data !== 'object') return '';
  var keys = Object.keys(data);
  for (var i = 0; i < keys.length; i++) {
    if (Array.isArray(data[keys[i]])) return data[keys[i]].length + ' ' + keys[i];
  }
  return '';
}

/** What a refusal says, without anything that could be a response body. */
function scopeProbeError_(r) {
  if (!r) return 'no answer';
  if (r.code === -1) return 'no JSON answer, HTTP ' + (Number(r.httpStatus) || '?');
  var msg = String(r.message || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return 'code ' + r.code + (msg ? ' ' + msg : '') + (r.httpStatus && r.httpStatus !== 200 ? ' (HTTP ' + r.httpStatus + ')' : '');
}

/**
 * An error message fit for the Log: any URL cut at its query string, then
 * trimmed. A network failure inside UrlFetchApp names the URL it was asked
 * for, and the token refresh URL carries the app secret and refresh token in
 * its query (signed calls carry the app key), so the raw message must never
 * reach the Log.
 */
function scopeSafeMsg_(e) {
  return String(e && e.message ? e.message : e)
    .replace(/(https?:\/\/[^\s?#]*)[?#]\S*/gi, '$1?…')
    .replace(/\b(app_secret|refresh_token|access_token|app_key|sign|auth_code)=\S*/gi, '$1=…')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
}

function scopeCheck_(job) {
  var out = { status: 'checked', shops: {} };
  var now = Date.now();
  SHOPS.forEach(function (s) {
    var p = s.id;
    var log = function (detail, result) { logEvent_('one-off', job.id, p, detail, result, 20000); };
    try {
      if (!prop_(p + '_APP_KEY') || !prop_(p + '_APP_SECRET') || !prop_(p + '_REFRESH_TOKEN')) {
        log(p + ': not connected, skipped.', 'skip');
        out.shops[p] = { connected: false };
        return;
      }
      var shopOut = { connected: true, scopes: null, ok: [], refused: [] };
      out.shops[p] = shopOut;
      try {
        var d = ttRefreshData_(p);
        shopOut.scopes = ttScopesOf_(d);
        d = null;
        if (shopOut.scopes) {
          log(p + ' scopes (' + shopOut.scopes.length + '): ' + shopOut.scopes.join(','), 'scopes');
        } else {
          log(p + ' scopes: TikTok did not return granted_scopes', 'none');
        }
      } catch (e) {
        // The current token may still answer; the probes say what it can do.
        log(p + ': token refresh failed: ' + scopeSafeMsg_(e), 'error');
      }
      SCOPE_PROBES.forEach(function (probe) {
        var line = p + ' ' + probe.area + ' | GET ' + probe.path + ': ';
        try {
          var r = ttFetch_(p, 'get', probe.path, scopeProbeQuery_(probe.query, now), null);
          if (r && r.code === 0) {
            var n = scopeProbeCount_(r.data);
            shopOut.ok.push(probe.path);
            log(line + 'ok' + (n ? ' (' + n + ')' : ''), 'ok');
          } else {
            shopOut.refused.push(probe.path);
            log(line + scopeProbeError_(r), 'refused');
          }
        } catch (e) {
          shopOut.refused.push(probe.path);
          log(line + 'failed: ' + scopeSafeMsg_(e), 'error');
        }
      });
      log(p + ': ' + shopOut.ok.length + ' of ' + SCOPE_PROBES.length + ' probes ok' +
        (shopOut.refused.length ? ', refused: ' + shopOut.refused.join(', ') : '') + '.',
        shopOut.refused.length ? 'problems' : 'ok');
    } catch (e) {
      try { log(p + ': failed: ' + scopeSafeMsg_(e), 'error'); } catch (ignored) { /* never throw */ }
    }
  });
  return out;
}

// ── kind 'sisterExport' (read-only on the sister projects) ──────────────
/**
 * The live source of named files in the sister projects (Scheduler, AWB
 * Generator), as the editor shows them (the project's HEAD content), into ONE
 * new plain-text Drive file, private to the script owner. Each file starts
 * with a line "===== <project>/<file>.<gs|html|json> =====".
 *
 * Why: sister-deploy reported hand edits (TS-SIS-35) that must be kept when
 * the next build goes out; they have to be read exactly to be merged.
 *
 * Never writes to a sister project. Only SISTER_ALLOWED projects are read.
 * The Log gets the Drive file id and, per file, its byte count and sha256 of
 * the text as exported: never the content. Anything that looks like a secret
 * (app_secret=..., sk-..., a private key, an OAuth access token) is replaced
 * with [REDACTED] in the export and counted in the Log ("redacted N").
 *
 * Job: { kind: 'sisterExport', id, name, files: { <scriptId>: [fileName, ...] } }
 */
var SISTER_EXPORT_SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /(app_secret|client_secret|api_secret|access_token|refresh_token)(["']?\s*[=:]\s*["']?)[A-Za-z0-9._\/+-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bya29\.[A-Za-z0-9._-]{20,}/g
];

/** `text` with anything that looks like a secret replaced; { text, count }. */
function sisterExportRedact_(text) {
  var count = 0;
  var out = String(text == null ? '' : text);
  SISTER_EXPORT_SECRETS.forEach(function (re) {
    out = out.replace(re, function (m, name, sep) {
      count++;
      // Without groups the 2nd argument is the offset (a number): replace it all.
      return typeof name === 'string' ? name + sep + '[REDACTED]' : '[REDACTED]';
    });
  });
  return { text: out, count: count };
}

function sisterExportExt_(type) {
  return type === 'SERVER_JS' ? 'gs' : type === 'HTML' ? 'html' : type === 'JSON' ? 'json' : String(type || 'txt').toLowerCase();
}

function sisterExport_(job) {
  var log = function (detail, result) { logEvent_('one-off', job.id, '', detail, result, 1000); };
  try {
    var want = job.files || {};
    var ids = Object.keys(want);
    if (!ids.length || !ids.every(sisterAllowed_)) {
      log('NOTHING READ: every project must be one of the sister projects (SISTER_ALLOWED).', 'refused');
      return { status: 'refused' };
    }
    var parts = [], stats = [], missing = [], redacted = 0;
    ids.forEach(function (scriptId) {
      var project = SISTER_ALLOWED[scriptId];
      var files;
      try {
        files = sisterContent_({ scriptId: scriptId });
      } catch (e) {
        missing.push(project + ' (not read: ' + String((e && e.message) || e).slice(0, 200) + ')');
        return;
      }
      (want[scriptId] || []).forEach(function (name) {
        var f = files.filter(function (x) { return x.name === name; })[0];
        if (!f) { missing.push(project + '/' + name); return; }
        var r = sisterExportRedact_(f.source);
        redacted += r.count;
        var label = project + '/' + name + '.' + sisterExportExt_(f.type);
        parts.push('===== ' + label + ' =====\n' + r.text + (/\n$/.test(r.text) ? '' : '\n'));
        stats.push(label + ' ' + bytesOfText_(r.text) + ' B sha256 ' + textSha256_(r.text) +
          (r.count ? ' (redacted ' + r.count + ')' : ''));
      });
    });
    if (!parts.length) {
      log('NOTHING EXPORTED: ' + (missing.join('; ') || 'no files named'), 'error');
      return { status: 'error', missing: missing };
    }
    var file = DriveApp.createFile(String(job.name || ('Sister live export ' + job.id + ' (do not share)')),
      parts.join(''), 'text/plain');
    var fileId = file.getId();
    log('Drive file ' + fileId + ': ' + stats.length + ' files. ' + stats.join('; ') + '.', 'ok');
    if (redacted) log('redacted ' + redacted, 'warn');
    if (missing.length) log('missing: ' + missing.join('; '), 'warn');
    return { status: missing.length ? 'partial' : 'exported', fileId: fileId, files: stats.length, redacted: redacted, missing: missing };
  } catch (e) {
    try { log('failed: ' + (e && e.message ? e.message : e), 'error'); } catch (ignored) { /* never throw */ }
    return { status: 'error' };
  }
}
