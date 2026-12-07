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
 * - ONE_OFF_JOB names the job. A run records its id in the one Script
 *   Property ONE_OFF_DONE BEFORE doing anything, so a job runs at most once,
 *   even if it dies half way (prices are absolute, so a fresh id re-runs it
 *   safely). Set ONE_OFF_JOB to null when nothing is pending.
 * - Everything it finds or does goes to the Log tab (actor 'one-off'), where
 *   it can be read without the editor.
 * - mode 'preview' only reads TikTok. mode 'apply' sends prices, and only if
 *   every SKU on both listings matched exactly one price-list item.
 * - It never throws into the deploy trigger.
 */

var ONE_OFF_JOB = {
  id: 'manu-prices-2026-12-07-apply-1',
  mode: 'apply',
  // Every live SKU of both listings, by TikTok SKU id, to its column T price.
  // Matched by hand from the preview run's Log rows (job
  // manu-prices-2026-12-07-preview-1): name and L x W against the price list,
  // 30 distinct items per listing.
  prices: {
    '1738480419958392814': {
      '1738848173376899054': 388,
      '1738848173377488878': 388,
      '1738848173377751022': 498,
      '1738848173376636910': 778,
      '1738848173377030126': 438,
      '1738848173377619950': 768,
      '1738480660298106862': 578,
      '1738848173376571374': 578,
      '1738848173376702446': 588,
      '1738848173376767982': 358,
      '1738848173376833518': 288,
      '1738848173376964590': 438,
      '1738848173377095662': 568,
      '1738848173377161198': 588,
      '1738848173377226734': 488,
      '1738848173377292270': 258,
      '1738848173377357806': 628,
      '1738848173377423342': 698,
      '1738848173377554414': 648,
      '1738848173377685486': 698,
      '1738848173377816558': 888,
      '1738848173377882094': 888,
      '1738848173377947630': 678,
      '1738848173378013166': 528,
      '1738848173378078702': 498,
      '1738848173378144238': 468,
      '1738848173378209774': 358,
      '1738848173378275310': 488,
      '1738848173378340846': 588,
      '1738848173378406382': 488
    },
    '1734895631529838574': {
      '1738847958378514414': 388,
      '1738847958379104238': 388,
      '1738847958379366382': 498,
      '1738847958378252270': 778,
      '1738847958378645486': 438,
      '1738847958379235310': 768,
      '1737959812713383918': 578,
      '1738847958378186734': 578,
      '1738847958378317806': 588,
      '1738847958378383342': 358,
      '1738847958378448878': 288,
      '1738847958378579950': 438,
      '1738847958378711022': 568,
      '1738847958378776558': 588,
      '1738847958378842094': 488,
      '1738847958378907630': 258,
      '1738847958378973166': 628,
      '1738847958379038702': 698,
      '1738847958379169774': 648,
      '1738847958379300846': 698,
      '1738847958379431918': 888,
      '1738847958379497454': 888,
      '1738847958379562990': 678,
      '1738847958379628526': 528,
      '1738847958379694062': 498,
      '1738847958379759598': 468,
      '1738847958379825134': 358,
      '1738847958379890670': 488,
      '1738847958379956206': 588,
      '1738847958380021742': 488
    }
  }
};
var ONE_OFF_PROP = 'ONE_OFF_DONE';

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

/** Called by autoDeployTick when the code is current. Never throws. */
function runOneOffJob_() {
  var job = ONE_OFF_JOB;
  if (!job || !job.id) return { status: 'none' };
  try {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(ONE_OFF_PROP) === job.id) return { status: 'done' };
    return withScriptLock_(30000, function () {
      // Re-read under the lock: two ticks must not both run it.
      if (props.getProperty(ONE_OFF_PROP) === job.id) return { status: 'done' };
      props.setProperty(ONE_OFF_PROP, job.id);
      logEvent_('one-off', job.id, MANU_SHOP, 'started, mode ' + job.mode, 'start');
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
    });
  } catch (e) {
    logEvent_('one-off', job.id, MANU_SHOP, 'failed: ' + (e && e.message ? e.message : e), 'error', 1000);
    return { status: 'error' };
  }
}
