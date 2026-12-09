/**
 * Listing a product on TikTok.
 *
 * Order of operations matters — it is what avoids the two commonest failures:
 *   1. resolve a LEAF category (products cannot be created in a branch),
 *   2. fetch that category's mandatory attributes and fill them,
 *   3. dry-run with listing_check, so problems are named before they cost a
 *      slot against the daily upload cap,
 *   4. create.
 */

/** English-only, 25-255 characters. Both are TikTok's rules for Singapore. */
function validateTitle_(title) {
  var t = String(title || '').trim();
  if (!t) return 'Title is required.';
  if (t.length < TITLE_MIN) {
    return 'Title must be at least ' + TITLE_MIN + ' characters for Singapore — this is ' +
      t.length + '. TikTok rejects anything shorter.';
  }
  if (t.length > TITLE_MAX) return 'Title must be at most ' + TITLE_MAX + ' characters.';
  // ASCII control characters, including DEL. Checked before the English rule
  // so the message names the actual problem — the rule below would also catch
  // these, but would report them as "not English", which sends someone looking
  // for a Chinese character that is not there.
  if (/[\u0000-\u001F\u007F]/.test(t)) return 'Title contains control characters.';
  // HTML entities such as &nbsp;. Forbidden by 12052931, and invisible to
  // every other rule here: the characters are all plain ASCII, so without this
  // check a title carrying one is accepted locally and refused by TikTok.
  if (/&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/.test(t)) {
    return 'Title contains an HTML entity such as &nbsp; — write the character itself.';
  }
  // Anything outside Latin-1 plus common punctuation: catches Chinese, which
  // TikTok refuses in product names, and emoji.
  if (/[^\u0020-\u024F\u2018\u2019\u201C\u201D\u2013\u2014]/.test(t)) {
    return 'Title must be English. TikTok rejects Chinese characters and emoji in product names.';
  }
  if (!/[a-zA-Z0-9]/.test(t)) return 'Title cannot be only symbols.';
  if (/(.)\1{9,}/.test(t)) return 'Title repeats one character more than nine times in a row.';
  return '';
}

/**
 * Upload a photo and return its TikTok uri.
 *
 * The use case matters and is not interchangeable. TikTok issues a separate
 * uri per use case and refuses one in the other's place:
 *
 *   MAIN_IMAGE       the product hero, used when a listing is created
 *   ATTRIBUTE_IMAGE  the photo shown against a variation in the buyer's
 *                    options gallery, which is where every SKU after the
 *                    first appears
 *
 * So the same JPEG is uploaded twice on the SKU that creates a listing.
 */
function ttUploadImage_(prefix, blob, useCase) {
  return ttImageFrom_(ttFetch_(prefix, 'post', '/product/202309/images/upload',
    { use_case: useCase || 'MAIN_IMAGE' }, blob));
}

/** The image upload, built but not sent — so it can share a round trip. */
function ttImageRequest_(prefix, blob, useCase) {
  return ttRequest_(prefix, 'post', '/product/202309/images/upload',
    { use_case: useCase || 'MAIN_IMAGE' }, blob);
}

function ttImageFrom_(r) {
  // `transient` marks a gateway error or throttling rather than a refusal of
  // the photo; a push that fails on it is answered as retryable (Api.gs).
  if (r.code !== 0) {
    throw fail_('TS-PRD-01', 'Image upload failed: ' + ttReason_(r), { transient: ttTransient_(r) });
  }
  return r.data.uri;
}

/**
 * The buyer-visible name for a variation.
 *
 * Leads with the identifier on purpose: in a factory livestream the host says
 * "A7 is the blue one" and the buyer looks for A7 in the variant picker, so the
 * identifier is the shared vocabulary of the whole broadcast. Capped at
 * the shop's limit (80 tried, 50 proven), at a word boundary where one is available.
 */
/**
 * The stored variant name with its identifier taken back off the front.
 *
 * `variantValueName_` puts the identifier on when a variation is listed, and
 * the Sheet records the result. Feeding that back through it would produce
 * "B74 B74 4 tier" — a restored variation renamed by the act of restoring it.
 */
function strippedVariantName_(stored, identifier) {
  var name = String(stored || '').trim();
  var id = String(identifier || '').trim();
  if (!id) return name;
  if (name.toUpperCase().indexOf(id.toUpperCase() + ' ') === 0) {
    return name.slice(id.length + 1).trim();
  }
  if (name.toUpperCase() === id.toUpperCase()) return '';
  return name;
}

/**
 * The buyer-visible value name: "<identifier> <name>", clipped to `max`
 * (default VALUE_NAME_MAX; a shop that TikTok refused at that length passes
 * its learned figure, see valueNameMaxFor_) at a word boundary when one is
 * past 60% of it. A clip is never silent: the push answers `name_truncated`
 * and the Log row says so, and the phone shows "Buyers will see: …" before
 * anything is sent.
 */
function variantValueName_(identifier, variantName, max) {
  var limit = Number(max) > 0 ? Number(max) : VALUE_NAME_MAX;
  var name = String(variantName || '').trim().replace(/\s+/g, ' ');
  var combined = name ? identifier + ' ' + name : String(identifier);
  if (combined.length <= limit) return combined;
  var clipped = combined.slice(0, limit);
  var lastSpace = clipped.lastIndexOf(' ');
  return lastSpace > limit * 0.6 ? clipped.slice(0, lastSpace) : clipped.replace(/\s+$/, '');
}

/** The full value name, before any clip: what the person typed, identifier first. */
function fullValueName_(identifier, variantName) {
  var name = String(variantName || '').trim().replace(/\s+/g, ' ');
  return name ? identifier + ' ' + name : String(identifier);
}

/**
 * Validate a variant name — the buyer-visible name of one variation.
 *
 * Deliberately NOT validateTitle_. A product title and a variant name are
 * different fields with different rules, and conflating them was a real bug:
 * a title floors at 25 characters and caps at 255, a variant name has no
 * minimum and caps at VALUE_NAME_MAX (80 since 6 Dec; 50 before). So "Blue
 * Mug" is perfectly valid here and was being rejected.
 *
 * The character rules are shared, because TikTok polices them identically in
 * both places — 12052243 rejects Chinese in a sales-attribute name just as
 * 12052262 rejects it in a product name.
 */
function validateVariantName_(name, max) {
  var limit = Number(max) > 0 ? Number(max) : VALUE_NAME_MAX;
  var n = String(name || '').trim();
  if (!n) return 'Variant name is required.';
  if (n.length > limit) {
    return 'Variant name must be at most ' + limit + ' characters — this is ' +
      n.length + '.';
  }
  if (/[\u0000-\u001F\u007F]/.test(n)) return 'Variant name contains control characters.';
  if (/&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/.test(n)) {
    return 'Variant name contains an HTML entity such as &nbsp; — write the character itself.';
  }
  if (/[^\u0020-\u024F\u2018\u2019\u201C\u201D\u2013\u2014]/.test(n)) {
    return 'Variant name must be English. TikTok rejects Chinese characters and emoji here.';
  }
  if (!/[a-zA-Z0-9]/.test(n)) return 'Variant name cannot be only symbols.';
  if (/(.)\1{9,}/.test(n)) {
    return 'Variant name repeats one character more than nine times in a row.';
  }
  return '';
}

/**
 * A price TikTok will take for Singapore: two decimals at most, 0.01 to
 * 10,000. Empty string when it is acceptable.
 *
 * The same rules, in the same order and the same words, as `validatePrice` in
 * src/lib/tiktok-rules.ts — the phone checks for speed, this is the check
 * that protects the shop, and the tests hold the two to one table. A push
 * used to accept anything above zero here, so "18.905" or 25,000 went to
 * TikTok to be refused there.
 */
function validatePrice_(raw) {
  var price = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!price) return 'Price is required.';
  if (!/^\d+(\.\d{1,2})?$/.test(price)) return 'Price must be a number with at most two decimal places.';
  if (Number(price) < PRICE_MIN) return 'Price must be more than zero.';
  if (Number(price) > PRICE_MAX) {
    return 'Price must be at most ' + String(PRICE_MAX).replace(/\B(?=(\d{3})+(?!\d))/g, ',') +
      ' — TikTok’s ceiling for Singapore.';
  }
  return '';
}

/**
 * The largest unit cost accepted, and the currencies it may be in: SGD, USD
 * and, from 9 Dec, CNY (Brien: "add another currency which would be the
 * Chinese yuan"). The backend never converts one to another: the purchase
 * order and the Orders screen keep each apart. The same list as
 * COST_CURRENCIES in src/lib/tiktok-rules.ts; the CNY rate (1 SGD = 5.2 CNY)
 * is used only by the app's Profit tab (RATES in src/profit/calc.ts).
 */
var COST_MAX = 100000;
var COST_CURRENCIES = { SGD: 1, USD: 1, CNY: 1 };
var COST_SYMBOLS = { SGD: 'S$', USD: 'US$', CNY: 'CN\u00a5' };
var COST_CURRENCY_PROBLEM = 'Cost currency must be SGD, USD or CNY.';

/** A recorded currency as one of COST_CURRENCIES: upper-cased, anything else SGD. */
function costCurrency_(currency) {
  var c = String(currency || 'SGD').trim().toUpperCase();
  return COST_CURRENCIES[c] ? c : 'SGD';
}

/**
 * A unit cost: optional, so blank is fine; else a decimal with at most two
 * places, not negative. The same rules and words as validateCost in
 * src/lib/tiktok-rules.ts. '' when acceptable, else the problem.
 */
function validateCost_(raw) {
  var cost = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!cost) return '';
  if (/^-\s*\d/.test(cost)) return 'Cost cannot be negative.';
  if (!/^\d+(\.\d{1,2})?$/.test(cost)) return 'Cost must be a number with at most two decimal places.';
  if (Number(cost) > COST_MAX) return 'Cost must be at most ' + String(COST_MAX).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.';
  return '';
}

/**
 * The unit cost and currency to record for a push, or blanks.
 *
 * Never a reason to refuse a listing: cost is for the purchase order, and a
 * variation not going live mid-broadcast over a typo in a field TikTok never
 * sees would be the worse outcome. A bad one is logged and left blank, to be
 * filled in on the SKUs tab.
 */
function costFields_(body) {
  var raw = String(body && body.cost != null ? body.cost : '').trim();
  if (!raw) return { cost: '', cost_currency: '' };
  var currency = String(body.cost_currency || 'SGD').trim().toUpperCase();
  var problem = validateCost_(raw) || (COST_CURRENCIES[currency] ? '' : COST_CURRENCY_PROBLEM);
  if (problem) {
    warn_('TS-PRD-40', String(body.identifier || '') + ': cost "' + raw + '" ' + currency +
      ' not recorded: ' + problem + ' The variation was listed; add the cost on the SKUs tab.');
    return { cost: '', cost_currency: '' };
  }
  return { cost: raw, cost_currency: currency };
}

/**
 * A price as whole cents, so "12.9" and "12.90" are one price.
 *
 * TikTok's read and our Sheet do not spell a price the same way — the Sheet
 * turns "12.90" into the number 12.9 on write — and comparing them as text
 * would report a change that never happened. NaN when there is no price.
 */
function cents_(value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  if (!text) return NaN;
  return Math.round(Number(text) * 100);
}

/** A price as TikTok's write takes it: always two decimals. Empty when there is none. */
function priceText_(value) {
  var c = cents_(value);
  return isNaN(c) ? '' : (c / 100).toFixed(2);
}

/**
 * The title for a continuation listing.
 *
 * A listing caps out (maxSkusFor_: 150 tried, 100 documented for Singapore), so a long factory run spills
 * into a second listing. That listing needs a product title, and the one thing
 * it must not need is for someone to invent one mid-broadcast — so it is
 * derived from the listing it continues.
 *
 * An existing "(2)" is incremented rather than stacked, because a 300-SKU run
 * produces a third listing and "Ceramic Run (2) (2)" is nobody's idea of a
 * product name.
 */
function continuationTitle_(parentTitle) {
  var title = String(parentTitle || '').trim();
  var match = /^(.*?)\s*\((\d+)\)$/.exec(title);
  var base = match ? match[1].replace(/\s+$/, '') : title;
  var next = match ? parseInt(match[2], 10) + 1 : 2;
  var suffix = ' (' + next + ')';
  var room = TITLE_MAX - suffix.length;
  if (base.length > room) base = base.slice(0, room).replace(/\s+$/, '');
  return base + suffix;
}

/**
 * Read a product and its variations.
 *
 * Called immediately before every edit, and its result is the only safe basis
 * for one — see buildAppendPayload_ for why a cached snapshot is worse than
 * no snapshot at all.
 *
 * Note the price translation. Get Product returns `price.sale_price`; every
 * write endpoint takes `price.amount`. Reading one and writing the other
 * blanks the price of every existing variation, so it happens once, here.
 */
/**
 * The displayable URL for a variation's photo, from a Get Product response.
 *
 * TikTok's public CDN copy is the one URL a phone can show without any
 * credential, so it is what the queue uses for a variation it has no local
 * photo for: listed from another phone, or added in Seller Center.
 *
 * This read `sku_img.url_list[0]` for a fortnight, which is the **202306**
 * spelling. The 202309 response has no `url_list` at all — `sku_img` is
 * `{height, thumb_urls, uri, urls, width}` — so the value was ALWAYS an empty
 * string and every variation a device had not photographed itself rendered a
 * grey square. That is L1 to L12 on Brien's screen on 7 Sep.
 *
 * `thumb_urls` first, because it is a 300px resize of a few kilobytes and a
 * listing carries twenty-five of them onto a phone on mobile data. `urls` is
 * the full-size fallback.
 *
 * Note what is deliberately NOT a fallback: the Sheet's `photo_thumb_url`.
 * It is `DriveApp.getUrl()`, a Drive *viewer page* rather than an image, so
 * putting it in an `<img>` renders nothing at all. Serving our own copy needs
 * the bytes served, which is separate work — see the note in the vault.
 *
 * A function rather than three lines inline so it can be tested, which is the
 * only reason the old spelling survived so long: nothing could assert it.
 */
function skuImageUrl_(attribute) {
  var img = attribute && attribute.sku_img;
  if (!img) return '';
  if (img.thumb_urls && img.thumb_urls.length && img.thumb_urls[0]) return String(img.thumb_urls[0]);
  if (img.urls && img.urls.length && img.urls[0]) return String(img.urls[0]);
  return '';
}

function ttGetProduct_(prefix, productId) {
  /**
   * `return_under_review_version` decides which product you are shown, and the
   * default is the wrong one for this app.
   *
   * TikTok's reference, verbatim: true returns "the latest version of the
   * product information that is currently under review"; false returns "a
   * snapshot of the product information that is live and online (before the
   * edit)". It was never set, so every read took the pre-edit snapshot.
   *
   * Adding a variation sends the WHOLE product back through review, so during
   * a livestream this product is permanently mid-review and every read lagged
   * behind reality. Brien's stream on 15 Sep: pushes that were live not
   * appearing, variations badged "Reviewing" minutes after going live, and a
   * removal that the list refused to reflect. All three are this one flag.
   *
   * It was also destroying data. A variation seen once and then missing from
   * the lagging snapshot was marked `removed`; a removed row is excluded from
   * the carry-forward that protects it; and TikTok deletes any SKU absent from
   * a partial edit. So a variation that was merely pending could be marked
   * gone and then actually deleted on the next push.
   */
  return ttGetProductVersion_(prefix, productId, true);
}

/**
 * One version of the product. `underReview` decides WHICH.
 *
 * TikTok's reference, verbatim: true returns "the latest version of the
 * product information that is currently under review"; false returns "a
 * snapshot of the product information that is live and online (before the
 * edit)".
 *
 * They answer different questions and the app needs both. "Is this variation
 * still there, and what must I carry forward so a partial edit does not delete
 * it?" is the under-review version. "Can a buyer buy this right now, and how
 * many are left?" is the live one — and reading the under-review version for
 * that is why the app told Brien a variation was Live while TikTok was still
 * reviewing it (15 Sep).
 *
 * Writes keep using the under-review version, which is the latest state and
 * what partial_edit rebuilds from.
 */
/** The product read, built but not sent — so it can share a round trip. */
function ttProductRequest_(prefix, productId, underReview) {
  return ttRequest_(prefix, 'get', '/product/202309/products/' + productId,
    { category_version: CATEGORY_VERSION,
      return_under_review_version: underReview ? 'true' : 'false' }, null);
}

function ttGetProductVersion_(prefix, productId, underReview) {
  var r = ttFetch_(prefix, 'get', '/product/202309/products/' + productId,
    { category_version: CATEGORY_VERSION,
      return_under_review_version: underReview ? 'true' : 'false' }, null);
  return ttProductFrom_(r, productId);
}

/** A product read's answer, as the rest of the app reads a product. */
function ttProductFrom_(r, productId) {
  if (r.code !== 0 || !r.data) {
    // A read that met a gateway error or throttling is "not now", and a push
    // stopped by it is safe to send again: nothing was edited (see ttTransient_).
    throw fail_('TS-PRD-02', 'Could not read the listing: ' + ttReason_(r),
      { transient: r.code !== 0 && ttTransient_(r) });
  }
  var skus = (r.data.skus || []).map(function (raw) {
    var attribute = (raw.sales_attributes || [])[0] || {};
    var inventory = (raw.inventory || [])[0] || {};
    return {
      id: raw.id || '',
      sellerSku: raw.seller_sku || '',
      attributeId: attribute.id || '',
      attributeName: attribute.name || '',
      valueId: attribute.value_id || '',
      valueName: attribute.value_name || '',
      skuImgUri: (attribute.sku_img && attribute.sku_img.uri) || '',
      skuImgUrl: skuImageUrl_(attribute),
      /**
       * EVERY sales attribute of the SKU, the primary one first.
       *
       * The flat fields above are the first attribute only, which is all a
       * listing made in this app has. A product made in Seller Center can have
       * two or more (Color + Size). An edit must send each SKU back with all of
       * them, or two SKUs sharing a Color collapse into duplicates and TikTok
       * refuses the whole edit (12052251, India, 2 Dec). See salesShape_.
       */
      attributes: (raw.sales_attributes || []).map(function (a) {
        return {
          id: a.id || '',
          name: a.name || '',
          valueId: a.value_id || '',
          valueName: a.value_name || '',
          skuImgUri: (a.sku_img && a.sku_img.uri) || ''
        };
      }),
      priceAmount: String((raw.price && (raw.price.sale_price || raw.price.amount)) || ''),
      quantity: Number(inventory.quantity || 0),
      warehouseId: inventory.warehouse_id || '',
      /**
       * Every warehouse on this SKU, not just the first.
       *
       * A stock write has to echo the whole array back. TikTok's rule: "You
       * must include all warehouse IDs assigned to this SKU, along with the
       * respective quantity. Do not omit any or add unrelated warehouses",
       * enforced by 12019028, 12052037 and 12052533. `quantity` and
       * `warehouseId` above stay as the first warehouse, because that is what
       * every existing caller means by "the stock", and Singapore listings
       * here have one.
       */
      inventories: (raw.inventory || []).map(function (inv) {
        return { warehouse_id: String(inv.warehouse_id || ''), quantity: Number(inv.quantity || 0) };
      })
    };
  });
  return {
    productId: r.data.id || productId,
    title: r.data.title || '',
    // TikTok re-reviews the whole product on every edit, so this changes each
    // time a variation is added. Carried out of here rather than discarded,
    // because otherwise the only way to know whether a push actually landed is
    // to open Seller Center.
    status: r.data.status || '',
    auditReasons: auditReasons_(r.data),
    /**
     * The product's own main image, kept so an edit can fill a gap it did not
     * create. See `withVariantImages_`.
     */
    mainImageUri: (((r.data.main_images || [])[0]) || {}).uri || '',
    skus: skus
  };
}

/**
 * Every listed variant must carry an image, including ones we did not list.
 *
 * TikTok, 12052522: *"a main image URI is missing for one or more listed
 * product variants. Upload an image with use_case=ATTRIBUTE_IMAGE, set the
 * returned URI for every listed variant, and retry."* It applies to the WHOLE
 * payload, and an append has to send every existing SKU back — so one
 * variation without a photo makes every future append from this app fail.
 *
 * A7, HOUZE, 23 Sep: a variation called "test 1" had been added in Seller
 * Center with no attribute image. Seller Center allowed it; the API will not
 * round-trip it. The listing was permanently unappendable, and nothing in the
 * app said why.
 *
 * The gap is filled with the PRODUCT'S OWN main image. Brien's call, and the
 * defensible one: it is the same product, so it is not a wrong picture, where
 * using the incoming variant's photo would put one product's picture on
 * another. Logged every time, because it does change what a buyer sees on a
 * variation somebody else created and there is no way back to "no image".
 *
 * Returns the count filled so the caller can report it.
 */
function withVariantImages_(skus, mainImageUri, listingId) {
  var filled = [];
  skus.forEach(function (sku) {
    var attribute = (sku.sales_attributes || [])[0];
    if (!attribute) return;
    if (attribute.sku_img && attribute.sku_img.uri) return;
    if (!mainImageUri) return;
    attribute.sku_img = { uri: mainImageUri };
    filled.push(attribute.value_name || attribute.value_id || sku.seller_sku || '(unnamed)');
  });
  if (filled.length) {
    warn_('TS-PRD-38', 'On ' + listingId + ', ' + filled.length + ' existing variation(s) had no ' +
      'photo and TikTok refuses an edit without one on every variant: ' + filled.join(', ') +
      '. They were given the listing\u2019s own main image so this push could go through. ' +
      'Set a proper photo in Seller Center if a different one is wanted.');
  }
  return filled;
}

/**
 * Why a listing was rejected, flattened into readable lines.
 *
 * The shape TikTok uses nests reasons under positions, which is right for a
 * form that can highlight fields and useless on a phone. Reading defensively
 * because a rejection is exactly when a missing field would be least welcome.
 */
function auditReasons_(data) {
  var out = [];
  var groups = (data && data.audit_failed_reasons) || [];
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i] || {};
    var reasons = g.reasons || [];
    for (var j = 0; j < reasons.length; j++) {
      var line = String(reasons[j] || '').trim();
      if (line) out.push(g.position ? g.position + ': ' + line : line);
    }
    var tips = g.suggestions || [];
    for (var k = 0; k < tips.length; k++) {
      var tip = String(tips[k] || '').trim();
      if (tip) out.push('Fix: ' + tip);
    }
  }
  return out;
}

/**
 * Which of TikTok's SKUs each of our rows is, in one copy of a listing — each
 * SKU to at most one row, and no row to a SKU it cannot be shown to be.
 *
 * The cost of a wrong pair is not a wrong number: a row shows the stock and
 * price of the SKU it is paired with, and its stock, price and Remove buttons
 * act on that SKU. So each step below pairs only on evidence, and a row the
 * evidence does not settle is left unpaired. Its SKU is then drawn as an
 * external, under TikTok's own name and figures, where every button acts on
 * exactly what is shown.
 *
 *   1. TikTok's id, when one row holds it. It names exactly one SKU, whoever
 *      created it. (Matched on seller_sku alone, a variation added in Seller
 *      Center — which usually has none — never matched its live copy and read
 *      as in review: Brien, 24 Oct.)
 *   2. An id two rows hold — an older build filled missing ids from whichever
 *      SKU with that seller_sku it saw last — goes to the row whose name is
 *      the SKU's name. Which row that is cannot be told from sheet order.
 *   3. The name. A row's `variant` is the value name we sent, and TikTok
 *      refuses two values with one name on a listing, so a name names one
 *      SKU. Covers a row whose id is stale. But a read gives only a SKU's
 *      first option, and a listing made in Seller Center with two (colour
 *      and size) repeats it — "Red" for Red/S and Red/M — so a name two SKUs
 *      share names neither.
 *   4. An id two rows hold, to the one holder left once the others have been
 *      shown to be other SKUs. A shared id came from one of them; when the
 *      rest are elsewhere it is the last one's, renamed or not.
 *   5. seller_sku, for a row written before we kept the id, only when exactly
 *      one such row and one unclaimed SKU share it, and no row holds that
 *      SKU's id: the id says whose it is. A row that has an id TikTok no
 *      longer has is not matched to some other SKU by seller_sku: its own is
 *      gone.
 *
 * Only rows the screen draws take part, and every listed row goes through all
 * five steps before any removed row is tried: a removed B2 and the B2 put back
 * after it share a name and a seller_sku, and while review of the new one
 * runs, the old one's id is still in the live copy. A row in any other state
 * claims nothing. `claimed` says which status claimed each SKU: only a
 * pushed row's claim keeps a SKU out of the externals.
 */
function pairRows_(rows, skus) {
  var byId = byTikTokId_(skus);
  var byName = {};
  var bySeller = {};
  (skus || []).forEach(function (sku) {
    if (!sku) return;
    var name = nameKey_(sku.valueName);
    // A name two SKUs share names neither (see step 3).
    if (name) byName[name] = Object.prototype.hasOwnProperty.call(byName, name) ? null : sku;
    if (sku.sellerSku) (bySeller[String(sku.sellerSku)] = bySeller[String(sku.sellerSku)] || []).push(sku);
  });
  var claimed = {};
  var byRow = {};
  var drawn = (rows || []).filter(function (r) {
    var st = String(r.status);
    return st === 'pushed' || st === 'removed';
  });
  var holders = {};
  drawn.forEach(function (r) {
    var id = String(r.tiktok_sku_id || '');
    if (id) holders[id] = (holders[id] || 0) + 1;
  });
  var take = function (r, sku) {
    if (!sku || claimed[skuKey_(sku)]) return false;
    byRow[String(r.sku_id)] = sku;
    claimed[skuKey_(sku)] = String(r.status);
    return true;
  };
  var open = function (r) { return !byRow[String(r.sku_id)]; };

  ['pushed', 'removed'].forEach(function (status) {
    var these = drawn.filter(function (r) { return String(r.status) === status; });
    // 1. An id one row holds.
    these.forEach(function (r) {
      var id = String(r.tiktok_sku_id || '');
      if (id && holders[id] === 1) take(r, byId[id]);
    });
    // 2. An id two rows hold: to the row whose name is the SKU's.
    these.forEach(function (r) {
      var id = String(r.tiktok_sku_id || '');
      if (!open(r) || !id || holders[id] < 2 || !byId[id]) return;
      if (nameKey_(byId[id].valueName) && nameKey_(byId[id].valueName) === nameKey_(r.variant)) take(r, byId[id]);
    });
    // 3. The name.
    these.forEach(function (r) {
      if (open(r) && nameKey_(r.variant)) take(r, byName[nameKey_(r.variant)]);
    });
    // 4. An id two rows hold, to the last holder still unpaired. A listed
    // row is not held back by a removed one; a removed row is by a listed one.
    var contenders = status === 'pushed' ? these : drawn;
    these.forEach(function (r) {
      var id = String(r.tiktok_sku_id || '');
      if (!open(r) || !id || holders[id] < 2 || !byId[id]) return;
      var rivals = contenders.filter(function (o) {
        return o !== r && open(o) && String(o.tiktok_sku_id || '') === id;
      });
      if (!rivals.length) take(r, byId[id]);
    });
    // 5. seller_sku, for a row with no id, only where it is unambiguous.
    var idless = these.filter(function (r) { return open(r) && r.identifier && !String(r.tiktok_sku_id || ''); });
    var waiting = {};
    idless.forEach(function (r) { waiting[String(r.identifier)] = (waiting[String(r.identifier)] || 0) + 1; });
    idless.forEach(function (r) {
      if (waiting[String(r.identifier)] !== 1) return;
      var free = (bySeller[String(r.identifier)] || []).filter(function (sku) {
        return !claimed[skuKey_(sku)] && !(sku.id && holders[String(sku.id)]);
      });
      if (free.length === 1) take(r, free[0]);
    });
  });
  return { byRow: byRow, claimed: claimed };
}

/** A variation name as TikTok compares them: trimmed, spaces collapsed, any case. */
function nameKey_(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The key a SKU is claimed under: TikTok's id, or its seller_sku if it has no id. */
function skuKey_(sku) {
  return sku.id ? 'id:' + String(sku.id) : 'seller:' + String(sku.sellerSku || '');
}

/** seller_skus in a read that no row has claimed (pairRows_). */
function unclaimedSellers_(skus, pairs) {
  var out = {};
  (skus || []).forEach(function (sku) {
    if (sku && sku.sellerSku && !pairs.claimed[skuKey_(sku)]) out[String(sku.sellerSku)] = true;
  });
  return out;
}

/**
 * Whether a listed row nothing paired may still be a SKU in this read.
 *
 * Yes when its id is in the read and no row has claimed that SKU — two rows
 * held the id and neither could be shown to be it — or another row has it
 * under this row's own name, a second record of it; or when an unclaimed SKU
 * carries its seller_sku and it has no id, or its id went to another row:
 * that SKU may be its own, renamed. Such a row is not marked removed
 * (skuRowUpdates_), and not drawn either: its SKU is on the screen already,
 * as an external, and the row would only read "Pending" beside it for good.
 * An id that is in no read is gone, whatever carries the row's seller_sku.
 */
function mayBeInRead_(r, pairs, byId, unclaimedSeller) {
  var id = String(r.tiktok_sku_id || '');
  if (id) {
    var held = byId[id];
    if (!held) return false;
    if (!pairs.claimed[skuKey_(held)]) return true;
    // Another row has it under this row's own name: one variation recorded
    // twice, by an older restore. Still on sale, so not removed.
    if (nameKey_(r.variant) && nameKey_(r.variant) === nameKey_(held.valueName)) return true;
  }
  return Boolean(r.identifier && unclaimedSeller[String(r.identifier)]);
}

/**
 * Reconcile our rows against what TikTok is showing, and say what to write.
 *
 * Pure so it can be tested: the decision it makes can delete a livestream's
 * back catalogue. A row marked removed is dropped from the carry-forward, and
 * TikTok deletes any SKU absent from a partial edit, so a wrong mark here does
 * not merely mis-draw a screen — it really deletes.
 *
 * Two directions, and the second one was missing entirely:
 *
 *  - **Seen.** The id is stored if it was missing (rows written before that
 *    field existed repair themselves), and the first sighting is stamped.
 *
 *  - **Seen, having been marked removed.** TikTok is showing it, so it is on
 *    the listing, whatever we concluded before. The mark is lifted. Without
 *    this, `removed` was a one-way door: the loop skipped any row that was not
 *    `pushed`, so a variation wrongly marked — by a read taken before
 *    `return_under_review_version` was set, or inside a grace period that was
 *    too short for a slow review — could never come back, even with TikTok
 *    serving it on the live product.
 *
 *  - **Gone.** Confirmed once and absent now: deleted, in Seller Center or
 *    here. Marked only after a grace period, because a variation pushed
 *    seconds ago can briefly be in neither the live nor the under-review
 *    version.
 */
function skuRowUpdates_(rows, liveSkus, nowIso, nowMs) {
  // Paired as the screen pairs them (pairRows_): a variation of ours whose
  // seller_sku was changed or cleared in Seller Center is still ours and still
  // on sale, and matched on seller_sku alone it was marked removed ten minutes
  // later.
  var pairs = pairRows_(rows, liveSkus);
  var onTikTok = byTikTokId_(liveSkus);
  var unclaimedSeller = unclaimedSellers_(liveSkus, pairs);

  var updates = [];
  (rows || []).forEach(function (r) {
    var status = String(r.status);
    if (status !== 'pushed' && status !== 'removed') return;

    var found = pairs.byRow[String(r.sku_id)];

    if (found) {
      var patch = { sku_id: String(r.sku_id) };
      var changed = false;
      // TikTok is showing it. It is not removed, and saying so is the whole
      // point of this branch accepting a removed row at all.
      if (status === 'removed') {
        patch.status = 'pushed';
        patch.error = '';
        changed = true;
      }
      if (found.id && !String(r.tiktok_sku_id || '')) {
        patch.tiktok_sku_id = String(found.id);
        changed = true;
      }
      if (!String(r.confirmed_at || '')) {
        patch.confirmed_at = nowIso;
        changed = true;
      }
      if (changed) updates.push(patch);
      return;
    }

    // Already marked and still absent: nothing to say.
    if (status === 'removed') return;

    // Unpaired, but a SKU in the read may be its own (mayBeInRead_): not
    // proof that it has gone, and a removed mark would put a variation on
    // sale in the Removed tab. A row whose shared id went to the row that
    // SKU names, with nothing left that could be its own, is gone.
    if (mayBeInRead_(r, pairs, onTikTok, unclaimedSeller)) return;

    var seenAt = Date.parse(isoOf_(r.confirmed_at));
    if (!isNaN(seenAt) && nowMs - seenAt > REMOVAL_GRACE_MS) {
      updates.push({ sku_id: String(r.sku_id), status: 'removed',
        error: 'Removed from TikTok', removed_at: new Date().toISOString() });
    }
  });
  return updates;
}

/**
 * Rows with markSkus_'s patches applied, as the Sheet now holds them. New
 * objects, so a row shared with the request's read memo is never changed.
 */
function withRowUpdates_(rows, updates) {
  var byId = {};
  (updates || []).forEach(function (u) { byId[String(u.sku_id)] = u; });
  return (rows || []).map(function (r) {
    var u = byId[String(r.sku_id)];
    if (!u) return r;
    var out = {};
    Object.keys(r).forEach(function (k) { out[k] = r[k]; });
    Object.keys(u).forEach(function (k) { if (k !== 'sku_id') out[k] = u[k]; });
    return out;
  });
}

/**
 * What a variation actually IS, from both versions of the product.
 *
 * Pure, because this is the fact the whole screen is built on and Brien named
 * it the one that must be right: *"the pending, reviewing and live
 * confirmation is very impt for us during the livestream"*.
 *
 * Four states, and the difference between the first two is the difference
 * between a buyer being able to buy it and not:
 *
 *   live       — in the version TikTok serves to buyers. Buyable now.
 *   reviewing  — in the pending version only. TikTok has it, nobody can buy it.
 *   pending    — in neither, but TikTok issued us a sku id when we created it.
 *                Genuinely in flight; not lost.
 *   not_listed — in neither, and no id. We have no evidence TikTok ever took it.
 *
 * The old code had one version and one flag, so "in the pending version"
 * and "buyable" were the same thing — which is why the app said Live while
 * TikTok was still reviewing.
 *
 * `quantity` comes from the LIVE version only. A pending variation has no
 * meaningful "left": nothing can be sold from it yet, and reporting the
 * pending number as stock invites someone to count on it.
 */
function variationState_(identifier, tiktokSkuId, liveSku, pendingSku) {
  if (liveSku) {
    return {
      state: 'live',
      on_tiktok: true,
      buyable: true,
      sku: liveSku,
      quantity: Number(liveSku.quantity || 0)
    };
  }
  if (pendingSku) {
    return {
      state: 'reviewing',
      on_tiktok: true,
      buyable: false,
      sku: pendingSku,
      quantity: null
    };
  }
  if (String(tiktokSkuId || '')) {
    return { state: 'pending', on_tiktok: false, buyable: false, sku: null, quantity: null };
  }
  return { state: 'not_listed', on_tiktok: false, buyable: false, sku: null, quantity: null };
}

/** Index a version's SKUs by TikTok's own id. */
function byTikTokId_(skus) {
  var out = {};
  (skus || []).forEach(function (sku) {
    if (sku && sku.id) out[String(sku.id)] = sku;
  });
  return out;
}

/** Index a version's SKUs by seller_sku: ours have one, Seller Center's often do not. */
function bySellerSku_(skus) {
  var out = {};
  (skus || []).forEach(function (sku) {
    if (sku && sku.sellerSku) out[String(sku.sellerSku)] = sku;
  });
  return out;
}

/**
 * Both versions of a product, in ONE round trip.
 *
 * `listingState` read the version under review, waited for it, then read the
 * live one — two TikTok calls in a row on every listing tap and every refresh
 * after a push, though neither needs the other. They now go out together.
 *
 * Failures behave exactly as they did one at a time: the version under review
 * must be readable (TS-PRD-02 if not), and the live one may be missing — a
 * product never yet approved has none, which is an answer, not an error. A
 * batch that fails outright (a network error fails every request in it) falls
 * back to asking one at a time, which is the old path unchanged.
 */
function productVersions_(prefix, productId) {
  var answers = null;
  try {
    answers = ttFetchAll_([
      ttProductRequest_(prefix, productId, true),
      ttProductRequest_(prefix, productId, false)
    ]);
  } catch (e) {
    answers = null;
  }
  var pending = answers
    ? ttProductFrom_(answers[0], productId)
    : ttGetProductVersion_(prefix, productId, true);
  var buyable = null;
  try {
    buyable = answers
      ? ttProductFrom_(answers[1], productId)
      : ttGetProductVersion_(prefix, productId, false);
  } catch (e) {
    noLiveVersion_(productId, e);
  }
  return { pending: pending, buyable: buyable };
}

/**
 * The live version's answer, or null when there is none.
 *
 * For a read that went out in somebody else's batch — the push sends it with
 * the image upload. Same rule as productVersions_: a product never approved
 * has no live version, and that is an answer rather than a failure.
 */
function buyableFrom_(r, productId) {
  try {
    return ttProductFrom_(r, productId);
  } catch (e) {
    noLiveVersion_(productId, e);
    return null;
  }
}

/** One home for the warning, because a code belongs to one site. */
function noLiveVersion_(productId, e) {
  warn_('TS-PRD-33', 'No live version for ' + productId + ' (nothing buyable yet): ' + e);
}

/**
 * What a listing looks like on TikTok right now, per variation.
 *
 * Answers the three questions that otherwise mean opening Seller Center: has
 * the push landed, is the variation live or still under review, and how much
 * stock is left.
 *
 * `sold` is `set - available`, not a figure TikTok reports. The product API has
 * no sold count — that lives in orders — but we know what we asked for and it
 * tells us what remains, so the difference is sound unless someone edits stock
 * in Seller Center. Labelled as derived in the UI rather than presented as
 * TikTok's own number.
 */
function listingState_(listingId) {
  /**
   * Read once.
   *
   * `listSkus_` is `readAll_(TAB_SKUS)` filtered in memory — it reads EVERY
   * SKU row ever written, across every listing and every shop. This function
   * called it three times per refresh, so one tap re-read the whole history
   * three times over. After a few hundred SKUs that is the "slow and heavy"
   * Brien reported on 15 Sep, and it has nothing to do with how many rows are
   * on this listing.
   */
  var rows = listSkus_(listingId);
  var shopId = rows.length ? String(rows[0].shop_id) : '';
  if (!shopId) {
    var listing = readAll_(TAB_LISTINGS).filter(function (r) {
      return String(r.listing_id) === String(listingId);
    })[0];
    shopId = listing ? String(listing.shop_id) : '';
  }
  if (!shopId) throw fail_('TS-PRD-03', 'Unknown listing: ' + listingId);

  /**
   * Both versions, because they answer different questions.
   *
   * `pending` is the latest state — what exists, including anything still in
   * review — and is what the removal rule and the carry-forward must use, or a
   * variation waiting for approval reads as gone and the next push deletes it.
   *
   * `buyable` is what TikTok serves to buyers, and is the only thing that may
   * be called Live. Reading one version for both is why the app told Brien a
   * variation was Live while TikTok was still reviewing it.
   *
   * The live read is allowed to fail on its own: a product that has never been
   * approved has no live version at all, and that is a legitimate answer
   * ("nothing is buyable yet"), not an error worth failing the whole screen
   * over.
   */
  var versions = productVersions_(shopId, String(listingId));
  var live = versions.pending;
  var buyable = versions.buyable;

  // A listing open on a phone is a shop being worked, whether or not anything
  // is pushed: a stream that only sells and tops up never pushes. Keeps its
  // orders syncing every minute. At most one property write per five minutes,
  // however many phones are polling.
  noteShopActivityIfStale_(shopId);

  // TikTok's name for it, now. Renamed in Seller Center, the app kept the
  // name it was added under; it is corrected here, where the product has just
  // been read anyway. Never allowed to fail the screen.
  try {
    var named = {};
    named[String(listingId)] = live.title;
    saveListingNames_(named);
  } catch (e) {
    warn_('TS-PRD-39', 'Could not update the name of listing ' + listingId + ': ' + e);
  }
  var liveSkus = bySellerSku_(buyable ? buyable.skus : []);
  var liveById = byTikTokId_(buyable ? buyable.skus : []);

  /**
   * Record what TikTok is showing, and what it has stopped showing.
   *
   * Two writes, and the second one matters more than it looks.
   *
   * Seeing a variation confirms it: the id is stored if it was missing (rows
   * written before that field existed are repaired for free), and the first
   * sighting is stamped.
   *
   * A variation that WAS confirmed and is now gone has been deleted — in
   * Seller Center, or in this app. That is not a variation to restore. Without
   * this distinction the carry-forward added for under-review variations would
   * put a deliberately deleted one back on the next push, which is worse than
   * the problem it solves: a SKU nobody wanted, live, at whatever price it
   * had. So the row is marked removed and takes itself out of consideration.
   */
  var updates = skuRowUpdates_(rows, live.skus, new Date().toISOString(), Date.now());
  /**
   * Best effort, and never a wait behind a push (29 Nov audit).
   *
   * This is a read, polled every 20 s, so it holds no lock of its own, and
   * markSkus_ queued for the script lock for up to 30 s behind every push
   * from either phone — during a Bulk Add that is most polls, each holding
   * one of the shared executions and then holding the lock itself while the
   * next push waited; past 30 s the whole refresh failed LISTING_BUSY after
   * both TikTok reads were spent. Now it waits two seconds at most and, if
   * the lock is still busy, skips the stamp: the screen is drawn from what
   * TikTok just said either way, and the next poll works the stamp out again
   * (markSkus_ re-enters the lock taken here).
   *
   * And the rows are patched in memory rather than re-read: markSkus_ has
   * just retired the slice, so listSkus_ was a guaranteed second read of the
   * whole tab in the same request.
   */
  if (updates.length) {
    var stamped = withScriptLockOptional_(2000, function () { return markSkus_(updates); });
    if (stamped) rows = withRowUpdates_(rows, updates);
  }

  /**
   * Units sold per variation, from the orders already synced for this listing.
   *
   * Cached, because reading it costs a full pass over the Order Items tab and
   * this screen refreshes throughout a broadcast. The cache is keyed on a
   * version every order or returns write bumps, so the first refresh after a
   * sync shows it — see variationSalesCached_.
   *
   * Failure is not fatal. An empty map means every row reports `sold: null`,
   * which the screen already renders as "no sold figure" rather than zero —
   * the listing screen's job is to say whether a push landed, and that must
   * not depend on the orders tab being readable.
   */
  var sales = {};
  try {
    // The product this screen already read. Without it the sold count reads
    // the same product from TikTok a second time, every refresh.
    var knownProducts = {};
    knownProducts[String(listingId)] = live;
    sales = variationSalesCached_(listingId, knownProducts) || {};
  } catch (e) {
    warn_('TS-ORD-22', 'Could not read sales for ' + listingId + ': ' + e);
  }

  // Each row to one SKU, paired once, in the copy under review (pairRows_). It
  // holds everything on the listing, and the externals, the Sheet writes and
  // every action are worked out from it. The live copy of that SKU is then
  // found by its id. Paired in each copy separately, a rename still in review
  // paired a row in one copy and not the other: the SKU was drawn twice, as
  // ours and as an external, and a tap on one line was recorded on the other.
  // And a restored variation's line carried the removed SKU's id, so Stock and
  // Remove were refused and a price change went to the SKU being replaced.
  var pendingPairs = pairRows_(rows, live.skus);
  var pendingById = byTikTokId_(live.skus);
  var unclaimedSeller = unclaimedSellers_(live.skus, pendingPairs);
  var liveFor = function (r) {
    var mine = pendingPairs.byRow[String(r.sku_id)];
    if (!mine) return null;
    return mine.id ? (liveById[String(mine.id)] || null)
      : (mine.sellerSku ? (liveSkus[String(mine.sellerSku)] || null) : null);
  };
  // A listed row nothing pairs whose id names a SKU in the read — another
  // line's, or one drawn as an external — or that may be an external itself
  // (mayBeInRead_). That SKU is on the screen already; the row would only
  // read "Pending" beside it for good, under its id. A row that is gone is
  // marked removed above, before this, and shows in Removed.
  var unplaced = function (r) {
    if (String(r.status) !== 'pushed' || pendingPairs.byRow[String(r.sku_id)]) return false;
    var id = String(r.tiktok_sku_id || '');
    return id ? Boolean(pendingById[id]) : mayBeInRead_(r, pendingPairs, pendingById, unclaimedSeller);
  };

  var variants = rows.filter(function (r) {
    return (String(r.status) === 'pushed' || String(r.status) === 'removed') && !unplaced(r);
  }).map(function (r) {
    var st = variationState_(
      r.identifier, r.tiktok_sku_id,
      liveFor(r),
      pendingPairs.byRow[String(r.sku_id)] || null
    );
    var match = st.sku;
    var sale = salesFor_(sales, (match && match.id) || r.tiktok_sku_id, r.identifier);
    var sold = sale ? sale.units : null;
    return {
      identifier: String(r.identifier || ''),
      /**
       * TikTok's own name for it while it is on TikTok, the typed one only
       * when TikTok has none. A variation renamed in Seller Center showed the
       * name typed in the app weeks before (Brien, 2 Dec: BRI1 "2pc Cake
       * Serving Set", since edited in Seller Center into a wooden table),
       * while its price, photo and stock were already TikTok's.
       */
      variant: String((match && match.valueName) || r.variant || ''),
      /**
       * What a buyer pays, when a buyer can pay it.
       *
       * The Sheet holds the price the app listed it at, and a price changed
       * since — in the app or in Seller Center — leaves that figure behind.
       * A live variation shows TikTok's live price; one still in review has
       * no live price yet and keeps the recorded one.
       */
      price: String((st.state === 'live' && match && match.priceAmount) || r.price || ''),
      status: String(r.status || ''),
      external: false,
      // Which push recorded this row. Two phones can end up holding one
      // number; the phone matches its draft to this, not to the number alone,
      // or another product's row would mark a refused draft as listed.
      push_key: String(r.idempotency_key || ''),
      // The cost typed for it, if any, so the list can say "no cost" while
      // the factory is still there to ask (29 Nov).
      cost: String(r.cost === undefined || r.cost === null ? '' : r.cost),
      // Upper-cased as costIndex_ reads it: "usd" typed by hand in the Sheet
      // is US dollars there, and the phone compares it as typed.
      cost_currency: String(r.cost_currency || '').trim().toUpperCase(),
      tiktok_sku_id: String((match && match.id) || r.tiktok_sku_id || ''),
      image_url: String((match && match.skuImgUrl) || ''),
      created_at: isoOf_(r.created_at),
      created_by: String(r.created_by || ''),

      /**
       * One word for what this variation is. See variationState_.
       *
       * live | reviewing | pending | not_listed. The screen reads this and
       * nothing else, so "Live" can no longer mean "TikTok has heard of it".
       */
      state: st.state,
      /** Can a buyer buy it right now. The only thing "Live" may mean. */
      buyable: st.buyable,
      /** TikTok has it in some version. Not the same as buyable. */
      on_tiktok: st.on_tiktok,

      removed: String(r.status) === 'removed',

      /**
       * What is left, and what was ever available.
       *
       * `stock_total` is DERIVED: available plus sold. It is not stored, and
       * that is the whole point. The stored figure was what the app asked for
       * when the variation was first listed, and nothing kept it current — so
       * B137 read "1 left of 5 · 6 sold", which cannot be true. One left and
       * six sold means seven were available; somebody topped it up.
       *
       * Deriving it also makes a cancellation self-correcting. TikTok puts the
       * units back (Brien, confirmed: cancel an order of 2 and 2 return), so
       * `stock_available` rises, the total rises with it, and a variation
       * stops being sold out without any special case for cancellations.
       *
       * Null when there is nothing to add up: a variation nobody can buy yet
       * has no "left", and orders that have never been synced are not zero.
       */
      stock_available: st.quantity,
      /**
       * Every unit accounted for, or the total is a guess.
       *
       * available + sold was not enough. A unit sitting in ON_HOLD is PAID and
       * already deducted from TikTok's available figure, but it is not revenue
       * — the buyer can still cancel it alone. A unit under a status this app
       * does not recognise is likewise gone from available and unexplained.
       * Leaving either out of the total makes the total smaller than the number
       * of units that have actually existed.
       *
       * Cancelled units are deliberately NOT added: TikTok returns them to
       * stock (Brien, confirmed — cancel an order of 2 and 2 come back), so
       * they are already inside `available` and adding them would count them
       * twice.
       *
       * Unpaid units are not added either, which is what the total did while
       * they were counted as cancelled. Whether TikTok takes a unit out of
       * stock when the order is placed or only when it is paid is not
       * confirmed anywhere this code can point to — Brien's confirmation was
       * about cancelling — so naming them separately leaves the arithmetic
       * exactly where it was rather than guessing in either direction.
       */
      stock_total: st.quantity === null
        ? null
        : st.quantity + (sold || 0) +
          (sale ? (sale.held || 0) + (sale.unknown || 0) + (sale.at_risk || 0) : 0),
      /** Paid, and still cancellable by the buyer alone. Shown, never netted. */
      held: sale ? (sale.held || 0) : null,
      /**
       * The buyer has the money back. NOT added to the total.
       *
       * TikTok returns a refunded unit to stock, exactly as it does a
       * cancellation, so it is already inside `stock_available`. Adding it
       * again would count it twice and make the total larger than the number
       * of units that ever existed — in the direction that overstates what a
       * factory sold.
       */
      refunded: sale ? (sale.refunded || 0) : null,
      /** A return request is open and undecided. Still committed stock. */
      at_risk: sale ? (sale.at_risk || 0) : null,

      /**
       * Sold, from the order line items. Not from stock arithmetic.
       *
       * Order lines are append-only, so no stock write by anybody can move
       * this number. `null` means orders have not been synced for this listing
       * yet, which is a different thing from zero and must stay
       * distinguishable.
       */
      sold: sold,
      /** Ordered then cancelled. Shown separately, never netted. */
      cancelled: sale ? sale.unsold : null,
      /**
       * Placed and not paid for yet. Counted inside `cancelled` until it had a
       * name, which is how a basket waiting on payment came to read as
       * "1 cancelled" while nobody had cancelled anything.
       */
      unpaid: sale ? (sale.unpaid || 0) : null,
      /** Net sales in money, at the prices paid (29 Nov). */
      sales: sale && typeof sale.sales === 'number' ? sale.sales : null
    };
  });

  // Everything TikTok has that this app did not list — added in Seller Center,
  // or on another tool. Shown, or the app claims a listing has four variations
  // while listing three, and offers an identifier that is already taken.
  live.skus.forEach(function (s) {
    // A SKU one of our listed rows was paired with is drawn above, as ours.
    if (pendingPairs.claimed[skuKey_(s)] === 'pushed') return;
    var extSale = salesFor_(sales, s.id, s.sellerSku);
    // Its live copy by TikTok's id: a Seller Center variation usually has no
    // seller_sku to match on. The live price comes from it too, before the
    // one under review, which can lag a price change (see pricedFromLive_).
    var extLive = s.id ? (liveById[String(s.id)] || null) : (s.sellerSku ? (liveSkus[String(s.sellerSku)] || null) : null);
    var extState = variationState_(s.sellerSku, s.id, extLive, s);
    variants.push({
      identifier: String(s.sellerSku || ''),
      variant: String(s.valueName || ''),
      price: String((extLive && extLive.priceAmount) || s.priceAmount || ''),
      status: 'external',
      external: true,
      tiktok_sku_id: String(s.id || ''),
      image_url: String(s.skuImgUrl || ''),
      created_at: '',
      created_by: '',
      // Seller Centre rows are read from the pending version, like ours, and
      // get the same four-state treatment: buyable only if the live version
      // has them too.
      state: extState.state,
      buyable: extState.buyable,
      on_tiktok: extState.on_tiktok,
      removed: false,
      stock_available: extState.quantity,
      stock_total: extState.quantity === null
        ? null
        : extState.quantity + (extSale
            ? (extSale.units || 0) + (extSale.held || 0) + (extSale.unknown || 0) + (extSale.at_risk || 0)
            : 0),
      held: extSale ? (extSale.held || 0) : null,
      refunded: extSale ? (extSale.refunded || 0) : null,
      at_risk: extSale ? (extSale.at_risk || 0) : null,
      // A variation added in Seller Center still sells, and its line items
      // carry TikTok's sku id, so it can be matched and counted like any
      // other.
      sold: extSale ? extSale.units : null,
      cancelled: extSale ? extSale.unsold : null,
      unpaid: extSale ? (extSale.unpaid || 0) : null,
      sales: extSale && typeof extSale.sales === 'number' ? extSale.sales : null
    });
  });

  /**
   * The invariant, checked rather than assumed.
   *
   * Every SKU TikTok is showing must be drawn exactly once. Both faults found
   * on 15 Sep broke this silently — the app's own header read 3/100 above a
   * list of one and said nothing about the discrepancy. A mismatch now leaves
   * a line in the log naming the listing, so the next one is found by reading
   * the log rather than by someone noticing two screens disagree.
   */
  // The owner's 150 test, confirmed only here: more than 100 buyable.
  probeLive_(shopId, String(listingId), buyable ? buyable.skus.length : 0);

  var shownLive = variants.filter(function (v) { return !v.removed && v.on_tiktok; }).length;
  if (shownLive !== live.skus.length) {
    warn_('TS-PRD-31', listingId + ': TikTok shows ' + live.skus.length +
      ' variation(s), the app draws ' + shownLive);
  }

  return {
    listing_id: String(listingId),
    title: live.title,
    product_status: live.status,
    audit_reasons: live.auditReasons,
    variations_on_tiktok: live.skus.length,
    // This shop's cap: 150 tried, or what TikTok taught us (LEARNED_LIMITS).
    // The phone's counters, Bulk Add's room and the full banner all read it.
    max_skus: maxSkusForListing_(shopId, listingId),
    // The same for the buyer-visible name: 80 tried, 50 once TikTok refused.
    value_name_max: valueNameMaxFor_(shopId),
    // This backend stores a cost per variation. The phone shows the cost box
    // only when it sees this, so a cost is never typed into a backend that
    // would drop it (the app deploys on push; the backend waits for a paste).
    cost_supported: true,
    // And in which currencies. The phone offers CNY only when it sees CNY
    // here, for the same reason (9 Dec): an older backend drops a CNY cost.
    cost_currencies: Object.keys(COST_CURRENCIES),
    /**
     * What is ON the listing. Removed variations are counted, not carried.
     *
     * Brien, 15 Sep: 116 removed against 12 live, so ninety per cent of every
     * refresh was history nobody was looking at — over 4G, onto a phone, and
     * then sorted and rendered by it. His own suggestion, and the right one:
     * keep the record for accountability, stop paying for it on every tap.
     *
     * The Removed tab asks for them with `removedVariations` when it is
     * opened, which is the only time anybody wants them.
     */
    variants: variants.filter(function (v) { return !v.removed; }),
    // What the removed ones sold, so the listing's totals on the phone still
    // count them (29 Nov review): taking a variation off must not take its
    // sales out of the listing's total.
    removed_totals: removedTotals_(variants),
    removed_count: variants.filter(function (v) { return v.removed; }).length,
    checked_at: new Date().toISOString()
  };
}

/**
 * Build the payload that adds a variation to an existing product.
 *
 * The single most dangerous fact about TikTok's edit API, quoted from the
 * Partial Edit Product reference:
 *
 *   "You must pass in all existing SKUs. Any existing SKU IDs not listed here
 *    will result in the deletion of those SKUs. For example, if this product
 *    contains 5 SKUs and you only provide 2 SKU IDs, the remaining 3 will be
 *    deleted."
 *
 * So there is no "append" call. Adding the 51st variation means sending all 51
 * — the 50 existing ones carrying their `id`, the new one with its `id` left
 * blank. Send only the new one and the livestream's entire back catalogue is
 * deleted, silently, with a success response.
 *
 * Throws 'LISTING_FULL' when the ceiling is reached, so the caller can offer a
 * continuation listing rather than reporting a failure.
 */
/**
 * Variations we listed that TikTok is not returning, and that may still be
 * under review — the ones any edit of this product must carry forward.
 *
 * Shared by adding and removing, because both rebuild the product from the
 * read and TikTok deletes any SKU absent from the payload. See addVariation_
 * for why each condition is there; the eligibility rule is tested in one
 * place and must not be duplicated.
 */
function pendingToCarry_(listingId, snapshot, excludeIdentifier) {
  var seen = {};
  var seenIds = {};
  snapshot.skus.forEach(function (sku) {
    if (sku.sellerSku) seen[String(sku.sellerSku)] = true;
    // And by id: a SKU of ours already in the read, under a seller_sku changed
    // in Seller Center, must not be sent a second time beside itself.
    if (sku.id) seenIds[String(sku.id)] = true;
  });
  var cutoff = Date.now() - REVIEW_WINDOW_MS;
  return listSkus_(listingId).filter(function (r) {
    if (String(r.status) !== 'pushed') return false;
    if (excludeIdentifier && String(r.identifier) === String(excludeIdentifier)) return false;
    if (seen[String(r.identifier)]) return false;
    if (!String(r.tiktok_sku_id || '')) return false;
    if (seenIds[String(r.tiktok_sku_id)]) return false;
    if (String(r.confirmed_at || '')) return false;
    var pushedAt = Date.parse(isoOf_(r.pushed_at) || isoOf_(r.created_at));
    return !isNaN(pushedAt) && pushedAt >= cutoff;
  }).map(function (r) {
    return {
      id: String(r.tiktok_sku_id),
      sellerSku: String(r.identifier),
      valueName: String(r.variant || ''),
      skuImgUri: String(r.tiktok_image_uri || ''),
      priceAmount: String(r.price),
      quantity: Number(r.stock || 0)
    };
  });
}

/**
 * The snapshot an edit is rebuilt from, with each live SKU's price AND stock
 * taken from the version buyers see.
 *
 * Every push, removal and restore is a partial_edit rebuilt from the version
 * under review, and it echoes every SKU's price back. A price change does not
 * wait for review — "edits to the `price` or `inventory` fields do not require
 * a reaudit and will be immediately published on the platform" (Partial Edit
 * Product, doc 68f597ee1e45470499ff10f0) — so the live version has the new
 * price at once, while the copy under review can still hold the old one. Rebuilt
 * from that copy alone, the next push would put the old price back, and TikTok
 * would answer success.
 *
 * So a SKU that is live is sent at its live price. One not live yet has no
 * other price to take and keeps the one under review. Matched by TikTok's SKU
 * id and nothing else: a price moved onto the wrong variation is worse than a
 * stale one.
 *
 * Stock, the same way (29 Nov). Inventory skips review just as price does, so
 * a sale lands on the live version at once and the copy under review can
 * still show the stock from before it. The edit echoes every SKU's quantity,
 * so rebuilt from that copy a sold one-piece item could be put back to 1 and
 * sold twice — the shape of every India item (2-8 Dec). A live SKU is sent
 * with its live quantity, 0 included: after variations sold out on 29 Nov,
 * fifteen later pushes to the same listing were accepted and the sold-out
 * ones stayed sold out, so TikTok takes a 0 echo. Only when the live SKU
 * stocks the same warehouse the edit will name: the edit may not move a SKU
 * between warehouses (12052533), and a quantity read off another warehouse is
 * not this one's. A SKU missing from the live copy keeps its value under
 * review — there is nothing else to take.
 */
function pricedFromLive_(snapshot, buyable) {
  if (!buyable || !buyable.skus || !buyable.skus.length) return snapshot;
  var liveById = {};
  buyable.skus.forEach(function (s) {
    if (s.id) liveById[String(s.id)] = s;
  });
  var out = {};
  Object.keys(snapshot).forEach(function (k) { out[k] = snapshot[k]; });
  out.skus = snapshot.skus.map(function (sku) {
    var live = sku.id ? liveById[String(sku.id)] : null;
    if (!live) return sku;
    var price = live.priceAmount && cents_(live.priceAmount) !== cents_(sku.priceAmount);
    var stock = !!live.warehouseId && String(live.warehouseId) === String(sku.warehouseId) &&
      isFinite(Number(live.quantity)) && Number(live.quantity) !== Number(sku.quantity);
    if (!price && !stock) return sku;
    var copy = {};
    Object.keys(sku).forEach(function (k) { copy[k] = sku[k]; });
    if (price) copy.priceAmount = live.priceAmount;
    if (stock) {
      copy.quantity = Number(live.quantity);
      // The per-warehouse list too, so nothing reading it later sees two
      // different answers for one SKU.
      if (live.inventories) {
        copy.inventories = live.inventories.map(function (inv) {
          return { warehouse_id: inv.warehouse_id, quantity: inv.quantity };
        });
      }
    }
    return copy;
  });
  return out;
}

/**
 * Every variation that has been taken off this listing.
 *
 * Its own action, because the listing screen refreshes throughout a broadcast
 * and this list only grows: a listing reused across streams carried 116
 * removed rows against 12 live ones, and sending them on every refresh was
 * most of the payload and most of the phone's work.
 *
 * Reads the Sheet only. No TikTok call, because a removed variation is not
 * something TikTok will tell us about any more, and this is a record rather
 * than a live state.
 */
/**
 * The last few removals, newest first, and how many there are altogether.
 *
 * Brien chose this over the full list: *"Only to undo a mistake."* I12 carried
 * 121 removed variations against 32 live ones, and sending them all meant the
 * phone downloading, sorting and drawing four years of a listing's history to
 * answer a question about the last thing somebody deleted. The record is not
 * lost — it is in the Sheet, where it can be filtered and searched properly,
 * which a phone list never could.
 *
 * Ordered by when each was REMOVED rather than when it was listed. Rows from
 * before that was recorded fall back to their creation time, which puts them
 * last: they are the oldest removals anyway, and the alternative is showing an
 * undated row at the top of a list that means "most recent".
 */
function removedVariations_(listingId, limit) {
  var want = Number(limit) > 0 ? Number(limit) : REMOVED_RECENT;
  var all = listSkus_(listingId).filter(function (r) {
    return String(r.status) === 'removed';
  });
  var rows = all.slice().sort(function (a, b) {
    var at = isoOf_(a.removed_at) || isoOf_(a.created_at);
    var bt = isoOf_(b.removed_at) || isoOf_(b.created_at);
    return bt.localeCompare(at);
  }).slice(0, want);

  return {
    listing_id: String(listingId),
    /** Every removal on this listing, so the screen can say what it is not showing. */
    total: all.length,
    showing: rows.length,
    variants: rows.map(function (r) {
      return {
        identifier: String(r.identifier || ''),
        variant: String(r.variant || ''),
        price: String(r.price || ''),
        status: 'removed',
        external: false,
        tiktok_sku_id: String(r.tiktok_sku_id || ''),
        image_url: '',
        created_at: isoOf_(r.created_at),
        created_by: String(r.created_by || ''),
        removed_at: isoOf_(r.removed_at),
        /**
         * Enough recorded to put it back. See restoreVariation_, which refuses
         * a row with no photo uri (TS-PRD-36): such a row (a Seller Center
         * variation given a row by the seedSkuCosts one-off) offers no Restore
         * the backend would only turn down.
         */
        restorable: Boolean(String(r.price || '') && String(r.identifier || '') &&
          String(r.tiktok_image_uri || '')),
        state: 'removed',
        buyable: false,
        on_tiktok: false,
        removed: true,
        stock_available: null,
        stock_total: null,
        held: null,
        refunded: null,
        at_risk: null,
        sold: null,
        cancelled: null,
        unpaid: null
      };
    }),
    checked_at: new Date().toISOString()
  };
}

/**
 * Whether a product has more than one sales attribute, and if so whether its
 * shape is one an edit can safely restate.
 *
 * Every listing this app creates has ONE sales attribute, and for those this
 * returns false and every payload is built exactly as it always was. A product
 * made in Seller Center can have two or more (Color + Size). Each SKU of such a
 * product has to be sent back with ALL its attributes: send only the first and
 * two SKUs sharing a Color become duplicates, and TikTok refuses the edit with
 * 12052251 "A value for sale attribute ... is already in use".
 *
 * Restating is only safe when every SKU carries the same attributes, each with
 * an attribute id or name and a value id or name, and no two SKUs share a full
 * combination. Anything else is refused here, before TikTok is called: a
 * payload built on a guess could drop or merge variations on a live listing.
 */
function salesShape_(skus, listingId, doing) {
  var multi = skus.some(function (s) { return (s.attributes || []).length > 1; });
  if (!multi) return false;

  function refuse(problem) {
    throw fail_('TS-PRD-42', 'Listing ' + (listingId || '') + ' was made in Seller Center with more than one ' +
      'sales attribute, and ' + problem + '. This app cannot ' + doing + ' it without risking dropping or ' +
      'merging existing variations, so nothing was sent to TikTok. ' +
      (/^add/.test(doing) ? 'Add this variation to a listing made in the app instead.'
                          : 'Make this change in Seller Center instead.'));
  }
  function label(a) { return a.name || a.id || '(unnamed)'; }

  var shape = skus[0].attributes || [];
  var primaryKey = attributeKey_(shape[0] || {});
  var extraKeys = shape.slice(1).map(attributeKey_).sort();
  var combos = {};
  skus.forEach(function (sku) {
    var attrs = sku.attributes || [];
    var who = sku.sellerSku || sku.id || '(unnamed)';
    if (attrs.length !== shape.length) {
      refuse('variation ' + who + ' has ' + attrs.length + ' attribute(s) where others have ' + shape.length);
    }
    if (attributeKey_(attrs[0]) !== primaryKey) {
      refuse('variation ' + who + ' does not lead with the same attribute (' + label(attrs[0]) +
        ' instead of ' + label(shape[0]) + ')');
    }
    var keys = attrs.slice(1).map(attributeKey_).sort();
    if (keys.join('|') !== extraKeys.join('|')) {
      refuse('variation ' + who + ' does not have the same attributes as the others (' +
        attrs.map(label).join(', ') + ' against ' + shape.map(label).join(', ') + ')');
    }
    attrs.forEach(function (a) {
      if (!a.id && !a.name) refuse('variation ' + who + ' has an attribute with neither an id nor a name');
      if (!a.valueId && !a.valueName) {
        refuse('variation ' + who + ' has no value for ' + label(a));
      }
    });
    var combo = attrs.map(function (a) {
      return attributeKey_(a) + '=' + (a.valueId ? 'id:' + a.valueId : 'name:' + String(a.valueName).toLowerCase());
    }).sort().join('|');
    if (combos[combo]) {
      refuse('variations ' + combos[combo] + ' and ' + who + ' have the same combination of values');
    }
    combos[combo] = who;
  });
  return true;
}

/** An attribute's identity: its id when it has one, its name otherwise. */
function attributeKey_(a) {
  return a.id ? 'id:' + String(a.id) : 'name:' + String(a.name || '').toLowerCase();
}

/**
 * A SKU's attributes after the primary one, as a payload restates them: each
 * by id (name otherwise) and by value_id (value_name otherwise). No sku_img:
 * an image belongs to the primary attribute only.
 */
function extraSalesAttributes_(sku) {
  return (sku.attributes || []).slice(1).map(function (a) {
    var out = a.id ? { id: a.id } : { name: a.name };
    if (a.valueId) out.value_id = a.valueId; else out.value_name = a.valueName;
    return out;
  });
}

/**
 * Last check on a multi-attribute payload: no two SKUs in it carry the same
 * combination. The shape check covers the SKUs TikTok returned; this covers
 * what was added to them.
 */
function assertUniqueCombos_(skus) {
  var seen = {};
  skus.forEach(function (s) {
    var combo = (s.sales_attributes || []).map(function (a) {
      return (a.id ? 'id:' + a.id : 'name:' + String(a.name || '').toLowerCase()) + '=' +
        (a.value_id ? 'id:' + a.value_id : 'name:' + String(a.value_name || '').toLowerCase());
    }).sort().join('|');
    if (seen[combo]) {
      throw fail_('TS-PRD-43', 'Refusing to edit: variations ' + seen[combo] + ' and ' +
        (s.seller_sku || s.id || 'the new one') + ' would have the same attribute values, and TikTok ' +
        'would merge or refuse them. Nothing was sent to TikTok.');
    }
    seen[combo] = s.seller_sku || s.id || 'the new one';
  });
}

/**
 * One SKU TikTok returned, restated for a partial_edit exactly as it is: its
 * id, seller_sku, price, stock in its warehouse, and every sales attribute
 * (the value by id when it has one, its photo). Shared by a removal and the
 * one-off rename (OneOff.gs), so both send every SKU they keep the same way.
 */
function restatedSku_(sku, multi) {
  var attribute = sku.attributeId ? { id: sku.attributeId }
                                  : { name: sku.attributeName || VARIANT_ATTRIBUTE_NAME };
  if (sku.valueId) attribute.value_id = sku.valueId; else attribute.value_name = sku.valueName;
  if (sku.skuImgUri) attribute.sku_img = { uri: sku.skuImgUri };
  return {
    id: sku.id,
    seller_sku: sku.sellerSku || undefined,
    price: { amount: sku.priceAmount, currency: CURRENCY },
    inventory: [{ warehouse_id: sku.warehouseId, quantity: sku.quantity }],
    sales_attributes: [attribute].concat(multi ? extraSalesAttributes_(sku) : [])
  };
}

/**
 * A variation of ours TikTok did not return (pendingToCarry_), restated by id
 * and by name in the first SKU's attribute and warehouse.
 */
function restatedKept_(keep, first, multi) {
  var attribute = first.attributeId ? { id: first.attributeId }
                                    : { name: first.attributeName || VARIANT_ATTRIBUTE_NAME };
  attribute.value_name = keep.valueName;
  if (keep.skuImgUri) attribute.sku_img = { uri: keep.skuImgUri };
  return {
    id: keep.id, seller_sku: keep.sellerSku || undefined,
    price: { amount: keep.priceAmount, currency: CURRENCY },
    inventory: [{ warehouse_id: first.warehouseId, quantity: keep.quantity }],
    // Pushed by this app, so given the first SKU's other values then too.
    sales_attributes: [attribute].concat(multi ? extraSalesAttributes_(first) : [])
  };
}

/**
 * The payload that removes exactly one variation.
 *
 * TikTok deletes any SKU absent from a partial_edit payload. That is the
 * hazard every append defends against — and here it is the mechanism, used on
 * purpose. So the shape is the append payload without the addition and
 * without the target, and the guard is inverted: every id in the snapshot
 * except the one being removed must survive, or nothing is sent.
 */
function buildRemovePayload_(snapshot, alsoKeep, removeId) {
  var target = null;
  for (var i = 0; i < snapshot.skus.length; i++) {
    if (String(snapshot.skus[i].id) === String(removeId)) target = snapshot.skus[i];
  }
  if (!target) {
    throw fail_('TS-PRD-04', 'That variation is not on the listing right now. If it was just added it ' +
      'may still be under review; check again in a few minutes.');
  }

  var remaining = snapshot.skus.filter(function (sku) { return String(sku.id) !== String(removeId); });
  if (remaining.length + (alsoKeep || []).length === 0) {
    throw fail_('TS-PRD-05', 'This is the only variation on the listing. TikTok requires at least one, ' +
      'so remove the listing itself in Seller Center instead.');
  }

  for (var k = 0; k < remaining.length; k++) {
    if (!remaining[k].id || !remaining[k].warehouseId) {
      throw fail_('TS-PRD-06', 'TikTok returned an incomplete variation. Editing now could drop it, ' +
        'so nothing was sent. Try again in a moment.');
    }
  }

  // Two or more sales attributes: every one is restated, or refused here.
  var multi = salesShape_(snapshot.skus, String(snapshot.productId || ''), 'remove a variation from');

  var first = remaining[0] || snapshot.skus[0];
  var skus = remaining.map(function (sku) { return restatedSku_(sku, multi); });

  (alsoKeep || []).forEach(function (keep) {
    if (!keep.id || String(keep.id) === String(removeId)) return;
    skus.push(restatedKept_(keep, first, multi));
  });
  if (multi) assertUniqueCombos_(skus);

  // Inverted guard: exactly one thing may disappear, and it is the target.
  var kept = {};
  skus.forEach(function (x) { if (x.id) kept[x.id] = true; });
  for (var j = 0; j < snapshot.skus.length; j++) {
    var id = snapshot.skus[j].id;
    if (String(id) !== String(removeId) && !kept[id]) {
      throw fail_('TS-PRD-07', 'Refusing to edit: variation ' + (snapshot.skus[j].sellerSku || id) +
        ' would also have been deleted. This is a bug — nothing was sent to TikTok.');
    }
  }
  if (kept[removeId]) {
    throw fail_('TS-PRD-08', 'Refusing to edit: the variation to remove is still in the payload. ' +
      'This is a bug — nothing was sent to TikTok.');
  }

  // The same rule applies to a removal: the edit carries every remaining SKU,
  // so one of them without a photo fails the whole thing.
  withVariantImages_(skus, snapshot.mainImageUri, String(snapshot.productId || ''));

  return { skus: skus, removed: target };
}

/**
 * Remove one variation from a listing, on TikTok and in our records.
 *
 * Any edit sends the product back for review, so the remaining variations go
 * through it again — they stay buyable meanwhile. Orders already placed for
 * the removed variation are unaffected: they are orders, not SKUs.
 *
 * The row is marked removed rather than deleted. It sold things; the orders
 * export needs to know what "B3" was.
 */
function removeVariation_(listingId, tiktokSkuId, user) {
  var rows = listSkus_(listingId);
  var shopId = rows.length ? String(rows[0].shop_id) : '';
  if (!shopId) {
    var listing = readAll_(TAB_LISTINGS).filter(function (l) {
      return String(l.listing_id) === String(listingId);
    })[0];
    shopId = listing ? String(listing.shop_id) : '';
  }
  if (!shopId) throw fail_('TS-PRD-09', 'Unknown listing: ' + listingId);
  var shop = shopById_(shopId);

  // Both versions in one round trip: the one under review to rebuild from,
  // the live one for the prices it must not undo. See pricedFromLive_.
  var versions = productVersions_(shopId, String(listingId));
  var snapshot = versions.pending;
  var ours = ourRowFor_(rows, snapshot.skus, skuIn_(snapshot.skus, tiktokSkuId, ''));
  var alsoKeep = pendingToCarry_(listingId, snapshot, ours ? ours.identifier : null);
  var built = buildRemovePayload_(pricedFromLive_(snapshot, versions.buyable), alsoKeep, tiktokSkuId);

  var r = ttFetch_(shopId, 'post',
    '/product/202509/products/' + listingId + '/partial_edit', {}, { skus: built.skus });
  if (r.code !== 0) {
    logEvent_(user.name, 'remove_variation_failed', shop.brand,
      (built.removed.sellerSku || tiktokSkuId) + ': ' + ttReason_(r), 'error');
    throw fail_('TS-PRD-10', ttReason_(r) || 'TikTok refused the removal.');
  }

  if (ours) {
    markSkus_([{ sku_id: String(ours.sku_id), status: 'removed',
                 error: 'Removed from TikTok by ' + user.name,
                 removed_at: new Date().toISOString() }]);
  }
  var label = built.removed.sellerSku || built.removed.valueName || tiktokSkuId;
  logEvent_(user.name, 'remove_variation', shop.brand,
    label + ' from ' + listingId + ' (' + built.skus.length + ' remain)', 'ok');
  // Room again: the next push need not read before uploading (mayBeFull_).
  rememberListingCount_(listingId, built.skus.length);
  noteShopActivity_(shopId);

  return {
    removed: label,
    listing_id: String(listingId),
    variations_now: built.skus.length,
    audit: 'pending'
  };
}

function buildAppendPayload_(snapshot, addition, alsoKeep, opts) {
  // This shop's cap (maxSkusFor_), or the constant for a caller that has none.
  var maxSkus = (opts && Number(opts.maxSkus) > 0) ? Number(opts.maxSkus) : MAX_SKUS_PER_PRODUCT;
  if (!snapshot.skus.length) {
    throw fail_('TS-PRD-11', 'This listing has no variations to extend. TikTok requires at least one ' +
      'sales attribute on a product, so the first variation has to be created with the product.');
  }
  for (var i = 0; i < snapshot.skus.length; i++) {
    // Without an id we cannot say "keep this one", and TikTok would treat it as
    // a new SKU — duplicating it while deleting the original.
    if (!snapshot.skus[i].id) {
      throw fail_('TS-PRD-12', 'TikTok returned a variation without an ID for this listing. Adding to ' +
        'it now would duplicate it, so nothing was sent. Try again in a moment.');
    }
    // 12052533: "Removal, addition, and change of warehouses are not
    // permitted. Please specify the original warehouses for the SKUs."
    if (!snapshot.skus[i].warehouseId) {
      throw fail_('TS-PRD-13', 'TikTok did not return a warehouse for every existing variation. ' +
        'Editing this listing would drop their stock, so nothing was sent.');
    }
  }
  // Two or more sales attributes: every one is restated, or refused here.
  var multi = salesShape_(snapshot.skus, String(snapshot.productId || ''), 'add a variation to');

  // Counts what will actually be on the product, restored ones included.
  if (snapshot.skus.length + (alsoKeep || []).length + 1 > maxSkus) {
    throw new Error('LISTING_FULL');
  }

  var first = snapshot.skus[0];
  // "Provide either a built-in ID or a custom name; if both are provided, the
  // ID takes priority." So sending our own name against an established id
  // would be silently ignored.
  var identity = first.attributeId
    ? { id: first.attributeId }
    : { name: first.attributeName || VARIANT_ATTRIBUTE_NAME };
  var warehouseId = first.warehouseId;

  var valueName = variantValueName_(addition.identifier, addition.variantName, addition.nameMax);
  var taken = {};
  var skus = snapshot.skus.map(function (sku) {
    if (sku.valueName) taken[String(sku.valueName).toLowerCase()] = true;
    var attribute = sku.attributeId ? { id: sku.attributeId }
                                    : { name: sku.attributeName || VARIANT_ATTRIBUTE_NAME };
    if (sku.valueId) {
      // Re-sending value_name for a value that already has an id would create
      // a second value rather than reference the existing one.
      attribute.value_id = sku.valueId;
    } else {
      attribute.value_name = sku.valueName;
    }
    // An image is mandatory for every value of the primary attribute, so
    // dropping one existing photo fails the whole edit.
    if (sku.skuImgUri) attribute.sku_img = { uri: sku.skuImgUri };
    return {
      id: sku.id,
      seller_sku: sku.sellerSku || undefined,
      price: { amount: sku.priceAmount, currency: CURRENCY },
      inventory: [{ warehouse_id: sku.warehouseId, quantity: sku.quantity }],
      // Every other attribute too, on a product with more than one. Sending
      // only the first collapses SKUs that share it (12052251).
      sales_attributes: [attribute].concat(multi ? extraSalesAttributes_(sku) : [])
    };
  });

  /**
   * Restate the ones TikTok did not return, by id.
   *
   * Placed before the duplicate check on purpose: these occupy their value
   * names, so a repeated identifier is still caught.
   */
  (alsoKeep || []).forEach(function (keep) {
    if (!keep.id) return;
    if (taken[String(keep.valueName).toLowerCase()]) return;
    taken[String(keep.valueName).toLowerCase()] = true;

    var attribute = first.attributeId
      ? { id: first.attributeId }
      : { name: first.attributeName || VARIANT_ATTRIBUTE_NAME };
    // Its value_id was never read back — the variation was invisible — so the
    // name is sent. TikTok matches an existing value by name rather than
    // creating a second one with the same name.
    attribute.value_name = keep.valueName;
    if (keep.skuImgUri) attribute.sku_img = { uri: keep.skuImgUri };

    skus.push({
      id: keep.id,
      seller_sku: keep.sellerSku || undefined,
      price: { amount: keep.priceAmount, currency: CURRENCY },
      inventory: [{ warehouse_id: warehouseId, quantity: keep.quantity }],
      // Pushed by this app, so given the first SKU's other values then too.
      sales_attributes: [attribute].concat(multi ? extraSalesAttributes_(first) : [])
    });
  });

  // "No duplicates allowed under the same attribute." The identifier makes
  // this all but impossible, so hitting it means an identifier repeated.
  if (taken[valueName.toLowerCase()]) {
    throw fail_('TS-PRD-14', 'A variation called "' + valueName + '" is already on this listing. ' +
      'Identifier ' + addition.identifier + ' looks to have been used twice.');
  }

  /**
   * The same guard on the identifier itself, which is the one that matters.
   *
   * The check above compares VALUE NAMES, and a value name is the identifier
   * followed by the product name — so "B74 4 tier" and "B74 Set of 10 - Whirl
   * bowl" are different values and sailed straight through it. TikTok accepted
   * both, and the listing ended up with two live SKUs both carrying
   * seller_sku B74 (15 Sep, two phones on I12).
   *
   * That breaks the one assumption everything else rests on: seller_sku is the
   * key this app and TikTok agree on. With two, a stock change cannot say which
   * one it means, the sold count matches both, and the screen draws two rows
   * against one number.
   *
   * So it is refused, and refused rather than silently renamed: the host said
   * "B74" out loud on the broadcast, and quietly listing it as something else
   * would be worse than saying so. The message names the next free number.
   */
  var takenSku = {};
  skus.forEach(function (existing) {
    if (existing.seller_sku) takenSku[String(existing.seller_sku).toLowerCase()] = true;
  });
  if (takenSku[String(addition.identifier).toLowerCase()]) {
    throw fail_('TS-PRD-32', 'Identifier ' + addition.identifier + ' is already on this listing, on a ' +
      'different variation. Two phones have reached the same number. Nothing was sent — ' +
      'refresh to pick up the next free identifier and list it again under that.');
  }

  var added = {
    // No `id`: "To create new SKUs, leave the SKU ID blank and complete the
    // other fields."
    seller_sku: addition.identifier,
    price: { amount: String(addition.price), currency: CURRENCY },
    inventory: [{ warehouse_id: warehouseId, quantity: Number(addition.stock) }],
    sales_attributes: [{
      name: identity.name, id: identity.id,
      value_name: valueName,
      sku_img: { uri: addition.imageUri }
    }]
  };
  // Drop the undefined half of the identity so TikTok sees one or the other.
  if (!added.sales_attributes[0].id) delete added.sales_attributes[0].id;
  if (!added.sales_attributes[0].name) delete added.sales_attributes[0].name;
  // On a product with more than one attribute, the others reuse the first
  // SKU's existing values by id. The combination is still new, because the
  // primary value is new — checked above by name and identifier.
  if (multi) added.sales_attributes = added.sales_attributes.concat(extraSalesAttributes_(first));
  skus.push(added);
  if (multi) assertUniqueCombos_(skus);

  // Last line of defence. Everything above is meant to guarantee this, so a
  // failure here is a bug — but the cost of being wrong is a deleted
  // livestream, so it is checked anyway.
  var kept = {};
  skus.forEach(function (s) { if (s.id) kept[s.id] = true; });
  for (var j = 0; j < snapshot.skus.length; j++) {
    if (!kept[snapshot.skus[j].id]) {
      throw fail_('TS-PRD-15', 'Refusing to edit: variation ' +
        (snapshot.skus[j].sellerSku || snapshot.skus[j].id) +
        ' would have been deleted. This is a bug — nothing was sent to TikTok.');
    }
  }

  // Every variant TikTok will see must carry a photo, including ones added in
  // Seller Center without one. See withVariantImages_ — TikTok 12052522.
  withVariantImages_(skus, snapshot.mainImageUri, String(snapshot.productId || ''));

  return { skus: skus, category_version: CATEGORY_VERSION };
}

function ttRecommendCategory_(prefix, title, imageUri) {
  var r = ttFetch_(prefix, 'post', '/product/202309/categories/recommend', {}, {
    product_title: title,
    images: [{ uri: imageUri }],
    category_version: CATEGORY_VERSION
  });
  if (r.code !== 0 || !r.data || !r.data.leaf_category_id) {
    throw fail_('TS-PRD-16', 'Could not resolve a category: ' + ttReason_(r));
  }
  return r.data.leaf_category_id;
}

/**
 * Mandatory attributes for a category, filled with the first allowed value.
 *
 * NOTE the flag is `is_requried` — TikTok's own schema misspells it. Reading
 * `is_required` returns undefined, silently skips every required attribute,
 * and the listing then fails at create with an unhelpful error.
 *
 * Taking the first value is a deliberate simplification: these are fields like
 * "Material" that TikTok insists on but nobody wants to answer 200 times
 * mid-livestream, and they stay editable in Seller Center.
 */
function ttRequiredAttributes_(prefix, categoryId) {
  var r = ttFetch_(prefix, 'get',
    '/product/202309/categories/' + categoryId + '/attributes',
    { category_version: CATEGORY_VERSION }, null);
  if (r.code !== 0 || !r.data) return [];
  return (r.data.attributes || []).filter(function (a) {
    return a.type === 'PRODUCT_PROPERTY' && a.is_requried === true &&
      a.values && a.values.length;
  }).map(function (a) {
    return { id: a.id, values: [{ id: a.values[0].id }] };
  });
}

/** A sales warehouse id, required on every SKU's inventory. */
function ttWarehouseId_(prefix) {
  var cached = prop_(prefix + '_WAREHOUSE_ID');
  if (cached) return cached;
  var r = ttFetch_(prefix, 'get', '/logistics/202309/warehouses', {}, null);
  if (r.code !== 0) throw fail_('TS-PRD-17', 'Could not read warehouses: ' + ttReason_(r));
  var usable = (r.data.warehouses || []).filter(function (w) {
    return w.type === 'SALES_WAREHOUSE' && w.effect_status === 'ENABLED';
  });
  var chosen = usable.filter(function (w) { return w.is_default; })[0] || usable[0];
  if (!chosen) {
    throw fail_('TS-PRD-18', 'No enabled sales warehouse for this shop. Set one up in Seller Center first.');
  }
  var set = {}; set[prefix + '_WAREHOUSE_ID'] = chosen.id; setProps_(set);
  return chosen.id;
}

function buildPayload_(input, categoryId, warehouseId, attributes) {
  var payload = {
    title: input.title,
    // Mandatory, HTML, English. Derived from the title because nobody writes
    // a description mid-livestream.
    description: '<p>' + String(input.title).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>',
    category_id: categoryId,
    category_version: CATEGORY_VERSION,
    main_images: [{ uri: input.imageUri }],
    package_weight: { value: input.weightKg || DEFAULT_WEIGHT_KG, unit: WEIGHT_UNIT },
    package_dimensions: {
      length: DEFAULT_DIMS.length, width: DEFAULT_DIMS.width,
      height: DEFAULT_DIMS.height, unit: DIMENSION_UNIT
    },
    skus: [{
      seller_sku: input.identifier,
      price: { amount: String(input.price), currency: CURRENCY },
      inventory: [{ warehouse_id: warehouseId, quantity: Number(input.stock) }],
      // The sales attribute every later variation joins. Named rather than
      // referenced by id, because a custom attribute has no id until TikTok
      // generates one on create.
      //
      // This is the step that makes the rest of the stream possible: a product
      // created without a sales attribute can never gain one, since "You must
      // retain at least 1 sales attribute" cuts both ways.
      sales_attributes: [{
        name: VARIANT_ATTRIBUTE_NAME,
        value_name: variantValueName_(input.identifier, input.variantName, input.nameMax),
        sku_img: { uri: input.attributeImageUri || input.imageUri }
      }]
    }],
    save_mode: 'LISTING',
    // Makes a timed-out create safe to retry without duplicating the product.
    idempotency_key: input.idempotencyKey
  };
  if (attributes && attributes.length) payload.product_attributes = attributes;
  return payload;
}

/**
 * Push one SKU into a livestream.
 *
 * A factory stream is ONE TikTok product, and each SKU called out on air is a
 * *variation* of it. So the normal path is not "create a product", it is "add a
 * variation to the product this stream lists against". Creating a product
 * happens twice in a stream at most: once at the start, and again if the run
 * outgrows the listing's variation cap (maxSkusFor_: 150 tried, 100 documented).
 *
 * Everything runs under the script lock. Adding a variation is a
 * read-modify-write of the product's whole SKU list, and two of those at once
 * is a lost update whose consequence is a *deleted* variation rather than an
 * overwritten one — TikTok returns success to both callers. LockService makes
 * that unreachable.
 *
 * Validation runs here as well as in the browser: the client checks are for
 * fast feedback, these are the ones that actually protect the shop.
 */
function pushSku_(body, user) {
  var prefix = String(body.shop_id || '').toUpperCase();
  var shop = shopById_(prefix);
  if (!shop) throw fail_('TS-PRD-19', 'Unknown shop: ' + body.shop_id);

  if (!body.identifier || /\s/.test(body.identifier)) {
    throw fail_('TS-PRD-20', 'SKU identifier is required and cannot contain spaces.');
  }
  var priceProblem = validatePrice_(body.price);
  if (priceProblem) throw fail_('TS-PRD-21', priceProblem);
  var stock = Number(body.stock);
  if (!(stock >= 1 && stock <= 99999)) throw fail_('TS-PRD-22', 'Stock must be between 1 and 99,999.');
  if (!body.photo_base64 && !body.tiktok_image_uri) throw fail_('TS-PRD-23', 'A photo is required.');

  // The variant name is the ONLY text a SKU contributes. The product title
  // belongs to the listing and is set once, so it is validated only on the
  // path that creates one — holding a variation to a product title's
  // 25-character floor rejected every short variant name.
  var nameMax = valueNameMaxFor_(prefix);
  var variantProblem = validateVariantName_(variantValueName_(body.identifier, body.variant_name, nameMax), nameMax);
  if (variantProblem) throw fail_('TS-PRD-24', variantProblem);

  if (!body.listing_id) {
    var titleProblem = validateTitle_(body.title);
    if (titleProblem) throw fail_('TS-PRD-25', titleProblem);
  }

  // NO LOCK IS TAKEN HERE, deliberately.
  //
  // `pushSku` is in Api.gs's WRITE_ACTIONS, so the router already holds the
  // script lock for the whole call. Apps Script locks are not re-entrant —
  // LockService.getScriptLock() hands back a fresh Lock object, and a second
  // tryLock inside the same execution contends with the one the router holds
  // and fails. Locking again here would make every push report itself busy.
  //
  // The router's lock is what makes the read-modify-write below safe: adding a
  // variation reads the product's whole SKU list and sends it back, and two of
  // those at once is a lost update whose consequence is a *deleted* variation
  // rather than an overwritten one, with TikTok returning success to both. If
  // this function is ever called from somewhere that is not the router, that
  // caller must take the script lock itself.
  {
    // A retry after a timeout arrives with the same key. Returning the original
    // product is what makes the offline queue safe.
    if (body.idempotency_key) {
      var prior = findByIdempotencyKey_(body.idempotency_key);
      if (prior) {
        return {
          mode: prior.tiktok_product_id === body.listing_id ? 'variation_added' : 'listing_created',
          listing_id: prior.tiktok_product_id,
          product_id: prior.tiktok_product_id,
          deduplicated: true
        };
      }
    }

    // A number this listing already gave to ANOTHER product. The same push
    // retried carries the same key and was answered just above, so a pushed
    // row with this number and a different key is a different product: two
    // phones handed one number. It was answered as a harmless repeat and the
    // second product was never listed, while showing as live (audit, 29 Nov).
    // Refused before the photo goes up, so it costs nothing, and it says so.
    if (body.listing_id && body.idempotency_key) {
      var wanted = String(body.identifier || '').trim().toUpperCase();
      var holder = listSkus_(String(body.listing_id)).filter(function (r) {
        // A blank key counts too: this push carries one, so a row without one
        // is not it (its own retry was answered by the key just above).
        return String(r.identifier || '').trim().toUpperCase() === wanted &&
          String(r.status) === 'pushed' &&
          String(r.idempotency_key || '') !== String(body.idempotency_key);
      })[0];
      if (holder) {
        throw fail_('TS-PRD-41', wanted + ' is already on this listing as "' +
          String(holder.variant || holder.identifier) + '"' +
          (holder.created_by ? ', added by ' + holder.created_by : '') +
          '. This one was NOT listed. Delete it here and add it again: it will get a new number. ' +
          'Relabel the box.');
      }
    }

    // Hand copies of the photo to TikTok — it refuses external image URLs, so
    // it needs its own uploads. The Drive archive under the creator's name is
    // made only once TikTok has taken the variation (archivePhotos_, 29 Nov).
    var imageUri = body.tiktok_image_uri || '';
    var attributeImageUri = body.tiktok_attribute_image_uri || '';
    /** Both versions of the product, when they were read alongside the image upload. */
    var prefetched = null;
    if (body.photo_base64) {
      var photoBytes = Utilities.base64Decode(body.photo_base64);
      var photoMime = body.photo_mime || 'image/jpeg';
      var blob = Utilities.newBlob(photoBytes, photoMime, 'product.jpg');
      /**
       * Independent TikTok calls go out together, in one round trip.
       *
       * The push made them strictly in sequence — upload the image, THEN
       * read the product, THEN edit it — though the first two need nothing
       * from each other. They are now sent as one parallel batch, and only
       * the edit, which needs both answers, waits.
       *
       * Errors surface exactly as before: the image answer is read first, so
       * a failed upload still reports TS-PRD-01, and a failed read TS-PRD-02.
       *
       * Only the SKU that creates a listing needs a MAIN_IMAGE; every other
       * one is a variation and needs only the attribute image.
       */
      var maxSkus = maxSkusForListing_(prefix, body.listing_id);
      if (body.listing_id && mayBeFull_(String(body.listing_id), maxSkus)) {
        /**
         * A listing that was at or near its cap last time it was seen is read
         * BEFORE the photo goes up (29 Nov). Batched as below, a full listing
         * paid for an upload it could not use and only then said LISTING_FULL
         * — on a Bulk Add crossing 100 in India, once per draft. One round
         * trip more, and only for a listing that may be full: the read answers
         * LISTING_FULL with nothing uploaded, or shows there is room and is
         * passed on so it is not read again.
         */
        prefetched = productVersions_(prefix, String(body.listing_id));
        refuseIfFull_(String(body.listing_id), prefetched.pending, body.identifier, maxSkus);
        attributeImageUri = ttUploadImage_(prefix, blob, 'ATTRIBUTE_IMAGE');
        if (!imageUri) imageUri = attributeImageUri;
      } else if (body.listing_id) {
        var appended = appendAssets_(prefix, blob, String(body.listing_id));
        attributeImageUri = appended.attributeImageUri;
        prefetched = { pending: appended.snapshot, buyable: appended.buyable };
        if (!imageUri) imageUri = attributeImageUri;
      } else {
        var fresh = newListingAssets_(prefix, photoBytes, photoMime);
        attributeImageUri = fresh.attributeImageUri;
        imageUri = fresh.imageUri;
      }
    }

    var addition = {
      identifier: body.identifier,
      variantName: body.variant_name || '',
      price: body.price,
      stock: stock,
      imageUri: attributeImageUri || imageUri,
      // Clip length for the value name; lowered to VALUE_NAME_PROVEN for one
      // retry if TikTok refuses the longer one (see sendAppend_).
      nameMax: nameMax
    };

    return body.listing_id
      ? addVariation_(body, user, prefix, shop, addition, prefetched)
      : startNewListing_(body, user, prefix, shop, addition, imageUri, attributeImageUri);
  }
}

/**
 * Archive the photo to Drive, AFTER TikTok has taken the push.
 *
 * It ran first, before anything went to TikTok, so every refused or failed
 * push still paid for two Drive saves — about a second each — while holding
 * the script lock every other phone was queued behind (29 Nov, ahead of India:
 * a Bulk Add is dozens of pushes in a row). Moved here, a refusal costs
 * nothing, and a success records exactly what it did before: the URL goes on
 * the SKUs row, which is written straight after this.
 *
 * Safe to run after the edit because it cannot throw: savePhotoOptional_
 * retries and then answers '' (TS-EXP-26), and the try below is belt and
 * braces — once TikTok has the variation, nothing may stand between it and
 * its row. A refused push's row now has no photo_url; the phone still holds
 * the photo, and its retry archives it when it lands.
 *
 * One file per product (Brien, 29 Nov: "i only want to have 1, save space").
 * It also saved the phone's 400 px copy as "<id> - thumb" for the export;
 * the export now has Drive resize the photo itself (prefetchPhotos_), so the
 * copy is no longer saved — and a `thumb_base64` from an older phone is
 * ignored. photo_thumb_url stays on the row, written '', so the SKUs tab
 * keeps its shape and old rows keep their (soon dead) links untouched.
 */
function archivePhotos_(prefix, body, user) {
  body.photo_thumb_url = '';
  if (!body.photo_base64) return '';
  var photoUrl = '';
  try {
    // Optional on purpose: a Drive wobble must never stop a product going
    // live. See savePhotoOptional_ — WX11 and WX12, 16 Sep.
    photoUrl = savePhotoOptional_(prefix, body.identifier, body.photo_base64,
                                  body.photo_mime || 'image/jpeg', user.name);
  } catch (e) {
    console.warn('Photo archive skipped for ' + body.identifier + ': ' + e);
  }
  return photoUrl;
}

/**
 * The last variation count seen for a listing, as a hint only.
 *
 * Remembered after every push and removal so the next push can tell whether
 * the listing might be full before it uploads anything (see mayBeFull_). A
 * miss, an eviction or a stale figure only ever costs one extra product read
 * or the old order of work; it never decides LISTING_FULL — TikTok's read does.
 */
var LISTING_COUNT_TTL_S = 21600; // Six hours, CacheService's maximum.

function listingCountKey_(listingId) {
  return 'listing_count:' + String(listingId);
}

function rememberListingCount_(listingId, count) {
  try {
    CacheService.getScriptCache().put(listingCountKey_(listingId), String(Number(count) || 0), LISTING_COUNT_TTL_S);
  } catch (e) { /* a hint; without it the push takes the batched path */ }
}

/**
 * Might one more variation be refused as over the cap (maxSkusFor_)?
 *
 * The larger of the remembered count and our own pushed rows on the listing.
 * The rows count can run high (a variation removed in Seller Center is still
 * "pushed" here), which costs a read; it cannot run low enough to matter
 * except for variations added in Seller Center, and those fall back to the
 * batched path, which still answers LISTING_FULL — just after the upload.
 */
function mayBeFull_(listingId, maxSkus) {
  var cap = Number(maxSkus) > 0 ? Number(maxSkus) : MAX_SKUS_PER_PRODUCT;
  var remembered = 0;
  try {
    remembered = Number(CacheService.getScriptCache().get(listingCountKey_(listingId))) || 0;
  } catch (e) { remembered = 0; }
  var ours = listSkus_(listingId).filter(function (r) { return String(r.status) === 'pushed'; }).length;
  return Math.max(remembered, ours) + 1 > cap;
}

/**
 * Limits TikTok has taught us, per shop (6 Dec, owner's 150 / 80 test).
 *
 * ONE Script Property, LEARNED_LIMITS, JSON keyed by shop prefix:
 *   { "HZ": { "max_skus": 100, "max_skus_code": 12052999, "max_skus_msg": "...",
 *             "max_skus_at": "...", "accepted_skus": 101, "value_name_max": 50, ... } }
 * A property, not the cache, because a learned cap must outlast six hours; not
 * a Sheet row, because it is per shop rather than per listing, and the push
 * already holds the lock and a Properties read is the cheapest read there is.
 * One key for every shop, as LIMITS.md asks (the editor went read-only at 50+
 * keys). A few hundred characters at most. To try the higher figures again,
 * delete the property (Brien or the assistant, in Project Settings).
 *
 * Reading never throws and a broken value reads as nothing learned; writing
 * never fails a push.
 */
var LEARNED_LIMITS_KEY = 'LEARNED_LIMITS';
var LEARNED_LIMITS_MAX_CHARS = 4000;

function learnedLimits_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(LEARNED_LIMITS_KEY);
    var parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function learnedFor_(shopId) {
  var mine = learnedLimits_()[String(shopId || '').toUpperCase()];
  return mine && typeof mine === 'object' ? mine : {};
}

function rememberLimit_(shopId, patch) {
  try {
    var all = learnedLimits_();
    var key = String(shopId || '').toUpperCase();
    var mine = all[key] && typeof all[key] === 'object' ? all[key] : {};
    Object.keys(patch).forEach(function (k) { mine[k] = patch[k]; });
    all[key] = mine;
    var text = JSON.stringify(all);
    if (text.length > LEARNED_LIMITS_MAX_CHARS) {
      console.warn('LEARNED_LIMITS would be ' + text.length + ' chars; not saved');
      return false;
    }
    PropertiesService.getScriptProperties().setProperty(LEARNED_LIMITS_KEY, text);
    return true;
  } catch (e) {
    console.warn('LEARNED_LIMITS not saved: ' + e);
    return false;
  }
}

/** This shop's variation cap: what TikTok refused above, else what we try. */
function maxSkusFor_(shopId) {
  var learned = Number(learnedFor_(shopId).max_skus);
  return learned >= 1 && learned < MAX_SKUS_PER_PRODUCT ? Math.floor(learned) : MAX_SKUS_PER_PRODUCT;
}

/**
 * A cap for ONE listing, never the shop: where TikTok refused a SKU past 100
 * in words we could not read as the cap (TS-PRD-45). Held in the cache for six
 * hours, so the rest of a Bulk Add parks as full on that listing at once and
 * moves to its "(2)" in one tap, instead of each draft uploading its photo
 * and being refused the same way. Nothing is written to LEARNED_LIMITS for a
 * guess.
 */
function listingCapKey_(listingId) {
  return 'listing_cap:' + String(listingId);
}

function rememberListingCap_(listingId, cap) {
  try {
    CacheService.getScriptCache().put(listingCapKey_(listingId), String(Number(cap) || 0), LISTING_COUNT_TTL_S);
  } catch (e) { /* a hint; without it the next push is refused the same way */ }
}

/** The cap for this listing: the shop's, or lower where TikTok refused unclearly. */
function maxSkusForListing_(shopId, listingId) {
  var cap = maxSkusFor_(shopId);
  if (!listingId) return cap;
  var held = 0;
  try {
    held = Number(CacheService.getScriptCache().get(listingCapKey_(listingId))) || 0;
  } catch (e) { held = 0; }
  return held >= 1 && held < cap ? Math.floor(held) : cap;
}

/** This shop's value-name length: VALUE_NAME_PROVEN once refused, else VALUE_NAME_MAX. */
function valueNameMaxFor_(shopId) {
  var learned = Number(learnedFor_(shopId).value_name_max);
  return learned >= 1 && learned < VALUE_NAME_MAX ? Math.floor(learned) : VALUE_NAME_MAX;
}

/** TikTok's whole answer, short enough for a Log cell. */
function rawSlice_(r) {
  try { return JSON.stringify(r).slice(0, 400); } catch (e) { return String(r); }
}

/**
 * TikTok codes that are known NOT to be a SKU-count or name-length limit, so
 * limit-sounding wording on them is never mistaken for one: title (12052262,
 * 12052266), Chinese in an attribute (12052243), collapsed attributes
 * (12052251), warehouses (12052533, 12052233), stock quantity (12052055,
 * 12052073), promotion lock (12052393), price (12052038, 12019045, 12052570,
 * 12052557, 12019113, 12052901). A refusal with one of these is about the
 * SKU's own data, so it stays a final failure whatever the count.
 */
var NOT_A_LIMIT_CODES = [12052262, 12052266, 12052243, 12052251, 12052533, 12052233,
  12052055, 12052073, 12052393, 12052038, 12019045, 12052570, 12052557, 12019113, 12052901];
/** Filled in once TikTok's real code is seen in the Log (TS-PRD-44 / -46). */
var KNOWN_SKU_CAP_CODES = [];
var KNOWN_NAME_LENGTH_CODES = [];

/**
 * Wording about one SKU's own data rather than how many there are: a refusal
 * that says this is about the SKU itself, so a continuation listing would be
 * refused the same way. "Quantity" is how TikTok words stock, so it counts as
 * data unless it is "the quantity of SKUs" (plural: how many there are).
 */
var SKU_OWN_DATA_RE = /\b(price|prices|stock|inventory|image|images|img|picture|photo|weight|dimensions?|length|width|height|warehouse|seller[ _]?sku|identifier|names?|title|description|long|characters?|chars?)\b/i;
var SKU_COUNTED_RE = /\b(number|count|amount|total|quantity) of (the )?(skus|variations|variants|(sales[ _])?attribute[ _]values|values of (the )?(sales[ _])?attributes?)\b/i;

function skuDataProblem_(msg) {
  var m = String(msg || '');
  return SKU_OWN_DATA_RE.test(m) || (/\bquantity\b/i.test(m) && !SKU_COUNTED_RE.test(m));
}

function isCode_(list, r) {
  return list.indexOf(Number(r && r.code)) >= 0;
}

/**
 * Is this refusal, in so many words, TikTok saying "too many SKUs"?
 *
 * No such code or message has ever been seen here (no listing went past
 * 100), so it is matched on wording, and strictly, because a yes is STORED for
 * the whole shop (LEARNED_LIMITS): past MAX_SKUS_PROVEN only; not "not now";
 * not a code known to mean something else; a count word next to a SKU word
 * ("the number of SKUs", "too many variants", "SKUs exceed the limit",
 * "up to 100 variants"); and nothing about a SKU's own data (price, stock,
 * image, weight, identifier, name, length). A bare "quantity", "max" or
 * "more than" is not enough: those are how TikTok words stock and price
 * errors. Anything unclear past 100 is left to the caller's listing-only
 * fallback (maxSkusForListing_), which is never stored.
 */
function ttSkuCapRefusal_(r, skuCountSent) {
  if (!r || r.code === 0 || ttTransient_(r)) return false;
  if (!(Number(skuCountSent) > MAX_SKUS_PROVEN)) return false;
  if (isCode_(KNOWN_SKU_CAP_CODES, r)) return true;
  if (isCode_(NOT_A_LIMIT_CODES, r)) return false;
  var msg = String(r.message || '').trim();
  if (!msg) return false;
  if (skuDataProblem_(msg)) return false;
  var thing = '(skus?|variations?|variants?|(sales[ _])?attribute[ _]values?|values? of (the )?(sales[ _])?attributes?)';
  var tooMany = new RegExp('\\btoo many ' + thing + '\\b', 'i');
  var overLimit = new RegExp('\\b' + thing + '\\b[^.]{0,40}\\b(exceed\\w*|over|more than|reach\\w*)\\b[^.]{0,30}\\b(limit|limits|maximum|max|\\d+)\\b', 'i');
  var upTo = new RegExp('\\b(up to|at most|maximum( of)?|max( of)?) \\d+ ' + thing + '\\b', 'i');
  if (SKU_COUNTED_RE.test(msg)) {
    // "the number of SKUs" needs a limit beside it to be the cap.
    return /\b(exceed\w*|limit\w*|maximum|max|too many|more than|over|at most|up to|\d+)\b/i.test(msg);
  }
  return tooMany.test(msg) || overLimit.test(msg) || upTo.test(msg);
}

/**
 * Is this refusal, in so many words, TikTok saying the sales-attribute VALUE
 * name we sent is too long?
 *
 * Used where a retry is not possible (create, after the dry run passed), so
 * it is strict: the message names the value (value_name, "attribute value",
 * "sales attribute") with a length word, and is not about the product name,
 * title or description. Where a retry IS possible (partial_edit, the dry run)
 * the wording does not matter: see nameRetryWorthIt_.
 */
function ttNameLengthRefusal_(r, sentName) {
  if (!r || r.code === 0 || ttTransient_(r)) return false;
  if (!(String(sentName || '').length > VALUE_NAME_PROVEN)) return false;
  if (isCode_(KNOWN_NAME_LENGTH_CODES, r)) return true;
  if (isCode_(NOT_A_LIMIT_CODES, r)) return false;
  var msg = String(r.message || '');
  if (/\b(product[ _]name|title|description)\b/i.test(msg)) return false;
  var value = /\b(value[ _]?names?|attribute[ _]values?|sales[ _]attributes?|values? of (the )?(sales[ _])?attributes?)\b/i;
  var length = /\b(length|too long|longer|characters?|chars?)\b/i;
  return value.test(msg) && length.test(msg);
}

/**
 * Worth one retry at VALUE_NAME_PROVEN? Any final refusal of a push whose
 * name went out longer than 50, unless its code is known to be about
 * something else. TikTok's wording for a long value name is unknown ("exceeds
 * the limit", "invalid sales attribute value"…), and partial_edit and the dry
 * run carry no idempotency key, so a second try costs one call and is safe.
 * The 50 is learned only if TikTok then takes it.
 */
function nameRetryWorthIt_(r, sentName) {
  if (!r || r.code === 0 || ttTransient_(r)) return false;
  if (!(String(sentName || '').length > VALUE_NAME_PROVEN)) return false;
  if (isCode_(KNOWN_NAME_LENGTH_CODES, r)) return true;
  return !isCode_(NOT_A_LIMIT_CODES, r);
}

/**
 * One push, with at most one retry: the append sent with the name at
 * addition.nameMax and, if TikTok refuses it for anything that could be the
 * name (nameRetryWorthIt_) and it is not plainly the SKU cap, once more at
 * VALUE_NAME_PROVEN (word-boundary clip). The shop learns 50 only when that
 * second try is taken. The payload is rebuilt for the retry, so the
 * duplicate-name check (TS-PRD-14) runs on the shorter name too. Returns
 * TikTok's answer and the SKU count sent.
 */
function sendAppend_(prefix, user, shop, listingId, priced, addition, alsoKeep, maxSkus) {
  var build = function () {
    try {
      return buildAppendPayload_(priced, addition, alsoKeep, { maxSkus: maxSkus });
    } catch (e) {
      if (String(e.message) === 'LISTING_FULL') {
        // Not a failure — the run has outgrown one product. See listingFull_.
        throw listingFull_(listingId, priced.skus.length, (alsoKeep || []).length, maxSkus);
      }
      throw e;
    }
  };
  var send = function (payload) {
    return ttFetch_(prefix, 'post', '/product/202509/products/' + listingId + '/partial_edit', {}, payload);
  };
  var payload = build();
  var edited = send(payload);
  if (edited.code !== 0 && Number(addition.nameMax) > VALUE_NAME_PROVEN) {
    var sentName = variantValueName_(addition.identifier, addition.variantName, addition.nameMax);
    if (nameRetryWorthIt_(edited, sentName) && !ttSkuCapRefusal_(edited, payload.skus.length)) {
      var first = edited;
      var wasMax = addition.nameMax;
      addition.nameMax = VALUE_NAME_PROVEN;
      try {
        payload = build();
      } catch (e) {
        addition.nameMax = wasMax;
        throw e;
      }
      edited = send(payload);
      if (edited.code === 0) {
        nameLengthLearned_(prefix, user, shop, listingId, first, sentName, true);
      } else {
        // Not the name after all: nothing learned, and the record keeps the
        // name as typed. The second answer is the one that stands.
        addition.nameMax = wasMax;
      }
    }
  }
  return { edited: edited, count: payload.skus.length };
}

/**
 * TikTok refused a value name at its full length: log the refusal's code and
 * message, and remember VALUE_NAME_PROVEN for this shop. `retried` says the
 * same push was then taken at 50 (the usual case); without it, the refusal
 * named the length in so many words on create, which cannot be retried.
 */
function nameLengthLearned_(prefix, user, shop, where, r, sentName, retried) {
  var how = retried ? '; retried at ' + VALUE_NAME_PROVEN + ' and TikTok took it'
    : '; the next try goes out at ' + VALUE_NAME_PROVEN;
  warn_('TS-PRD-46', 'TikTok refused a ' + sentName.length + '-character variant name on ' + where +
    ': ' + r.code + ' ' + String(r.message || '') + how + ' | raw ' + rawSlice_(r), prefix, 900);
  logEvent_(user.name, 'limit_probe', shop.brand, 'TikTok refused a ' + sentName.length +
    '-character variant name on ' + where + ' (' + r.code + ')' +
    (retried ? ' and took it at ' + VALUE_NAME_PROVEN : '') +
    '; this shop now sends at most ' + VALUE_NAME_PROVEN, 'limit_learned');
  rememberLimit_(prefix, {
    value_name_max: VALUE_NAME_PROVEN, value_name_code: r.code,
    value_name_msg: String(r.message || '').slice(0, 200), value_name_refused_len: sentName.length,
    value_name_at: new Date().toISOString()
  });
}

/**
 * If this refusal is TikTok's SKU cap, log it (TikTok's code, message and
 * whole answer), learn the cap for this shop, and say so. The caller then
 * answers LISTING_FULL at count - 1.
 */
function skuCapLearned_(prefix, user, shop, listingId, r, count) {
  if (!ttSkuCapRefusal_(r, count)) return false;
  warn_('TS-PRD-44', 'TikTok refused SKU ' + count + ' on ' + listingId + ': ' + r.code + ' ' +
    String(r.message || '') + ' | raw ' + rawSlice_(r), prefix, 900);
  logEvent_(user.name, 'limit_probe', shop.brand, 'TikTok refused SKU ' + count + ' on ' + listingId +
    ' (' + r.code + '); this shop now stops at ' + (count - 1) + ' and starts a continuation listing',
    'limit_learned');
  rememberLimit_(prefix, {
    max_skus: count - 1, max_skus_code: r.code, max_skus_msg: String(r.message || '').slice(0, 200),
    max_skus_on: String(listingId), max_skus_at: new Date().toISOString()
  });
  return true;
}

/**
 * A refusal past 100 that is not, in so many words, the SKU cap (TS-PRD-45),
 * and whose code is not known to be about the SKU's own data: treated as this
 * LISTING being full at count - 1, for six hours, and never stored for the
 * shop. The stream is never stranded on a guess: the draft keeps its photo,
 * the rest of a Bulk Add parks with it, and "Start continuation listing"
 * moves them all, exactly as at 100. A code known to be a price, stock or
 * warehouse problem, or a message about the SKU's own data (skuDataProblem_),
 * stays a final failure (the "(2)" would fail the same way).
 */
function skuCapUnclear_(prefix, user, shop, listingId, r, count) {
  if (!r || r.code === 0 || ttTransient_(r)) return false;
  if (!(Number(count) > MAX_SKUS_PROVEN)) return false;
  // A code known to be about something else, or words about this SKU's own
  // data (price, stock, image…): final, as at any count.
  var knownOther = isCode_(NOT_A_LIMIT_CODES, r) || skuDataProblem_(r.message);
  warn_('TS-PRD-45', 'TikTok refused SKU ' + count + ' on ' + listingId + ' (not recognised as a SKU limit' +
    (knownOther ? '; a code about the SKU itself, so final' : '; this listing treated as full at ' + (count - 1)) +
    '): ' + r.code + ' ' + String(r.message || '') + ' | raw ' + rawSlice_(r), prefix, 900);
  if (knownOther) return false;
  logEvent_(user.name, 'limit_probe', shop.brand, 'TikTok refused SKU ' + count + ' on ' + listingId + ' (' +
    r.code + ', unclear wording); this listing stops at ' + (count - 1) +
    ' for now and the shop is not capped', 'limit_unclear');
  rememberListingCap_(listingId, count - 1);
  return true;
}

/**
 * The answer to the owner's test, logged once per new high-water mark: the
 * first time TikTok takes the edit carrying SKU 101 on this shop, then 102,
 * and so on — and the first name longer than VALUE_NAME_PROVEN, then each
 * longer one. "Taken" is not "live": the edit goes to review, and only
 * listingState_ seeing it buyable (probeLive_) confirms it. When TikTok's
 * answer leaves the new SKU out (the B1 case), that is said instead, and
 * nothing is stored as accepted.
 */
function probeAccepted_(prefix, user, shop, listingId, variationsNow, shownName, skuMissing) {
  try {
    var learned = learnedFor_(prefix);
    var patch = null;
    if (variationsNow > MAX_SKUS_PROVEN && skuMissing) {
      logEvent_(user.name, 'limit_probe', shop.brand, 'TikTok took the edit for SKU ' + variationsNow + ' on ' +
        listingId + ' but its answer leaves the new SKU out; not counted as accepted', 'limit_unclear');
    } else if (variationsNow > MAX_SKUS_PROVEN && !(Number(learned.accepted_skus) >= variationsNow)) {
      logEvent_(user.name, 'limit_probe', shop.brand, 'TikTok took the edit for SKU ' + variationsNow + ' on ' +
        listingId + ' (awaiting TikTok review; not yet confirmed live)', 'ok');
      patch = { accepted_skus: variationsNow, accepted_skus_on: String(listingId),
                accepted_skus_at: new Date().toISOString() };
    }
    var len = String(shownName || '').length;
    if (len > VALUE_NAME_PROVEN && !skuMissing && !(Number(learned.accepted_name_len) >= len)) {
      logEvent_(user.name, 'limit_probe', shop.brand, 'TikTok accepted a ' + len +
        '-character variant name on ' + listingId + ': "' + shownName + '"', 'ok');
      patch = patch || {};
      patch.accepted_name_len = len;
      patch.accepted_name_at = new Date().toISOString();
    }
    if (patch) rememberLimit_(prefix, patch);
  } catch (e) { /* a log line; never stands between TikTok's yes and the reply */ }
}

/**
 * The confirmation: TikTok SERVING more than 100 variations on a listing to
 * buyers, i.e. past review. Logged once per new high-water mark, from the
 * listing read the phone makes anyway.
 */
function probeLive_(shopId, listingId, buyableCount) {
  try {
    if (!(buyableCount > MAX_SKUS_PROVEN)) return;
    var learned = learnedFor_(shopId);
    if (Number(learned.live_skus) >= buyableCount) return;
    var shop = shopById_(shopId);
    logEvent_('', 'limit_probe', shop ? shop.brand : shopId, 'TikTok shows ' + buyableCount +
      ' variations live on ' + listingId + ': past review, buyers can buy past 100', 'ok');
    rememberLimit_(shopId, { live_skus: buyableCount, live_skus_on: String(listingId),
                             live_skus_at: new Date().toISOString() });
  } catch (e) { /* a log line; never fails the screen */ }
}

/**
 * The LISTING_FULL answer, in one place, so the early check and the append
 * cannot drift. Not a failure — the run has outgrown one product. Said in a
 * way the client can act on, with nothing recorded: the SKU is still to be
 * listed.
 */
function listingFull_(listingId, skuCount, carried, maxSkus) {
  var cap = Number(maxSkus) > 0 ? Number(maxSkus) : MAX_SKUS_PER_PRODUCT;
  // Remembered with the carried ones, which count against the cap too, so the
  // next push to this listing reads before it uploads.
  rememberListingCount_(listingId, Number(skuCount) + (Number(carried) || 0));
  var full = new Error('This listing is full at ' + cap +
    ' variations. Start a continuation listing to carry on.');
  full.code = 'LISTING_FULL';
  full.listingId = listingId;
  full.skuCount = skuCount;
  full.maxSkus = cap;
  return full;
}

/**
 * Throw LISTING_FULL now if this push cannot fit, counted exactly as
 * buildAppendPayload_ counts it: what TikTok returns, plus what we carry
 * forward, plus this one.
 *
 * A push whose identifier is already on the listing is a retry, and is left
 * for addVariation_ to answer as one — a retry of the last one that fits must
 * not be told the listing is full.
 */
function refuseIfFull_(listingId, snapshot, identifier, maxSkus) {
  var cap = Number(maxSkus) > 0 ? Number(maxSkus) : MAX_SKUS_PER_PRODUCT;
  for (var i = 0; i < snapshot.skus.length; i++) {
    if (snapshot.skus[i].sellerSku === identifier) return;
  }
  var ours = listSkus_(listingId).some(function (r) {
    return String(r.identifier) === String(identifier) && String(r.status) === 'pushed' &&
      String(r.tiktok_sku_id || '');
  });
  if (ours) return;
  var carried = pendingToCarry_(listingId, snapshot, identifier).length;
  if (snapshot.skus.length + carried + 1 > cap) {
    throw listingFull_(listingId, snapshot.skus.length, carried, cap);
  }
}

/**
 * What an append needs from TikTok before it can edit: the uploaded image,
 * the product as it stands, and the live version whose prices the edit must
 * not undo (see pricedFromLive_). One round trip for all three.
 */
function appendAssets_(prefix, blob, listingId) {
  var all = ttFetchAll_([
    ttImageRequest_(prefix, blob, 'ATTRIBUTE_IMAGE'),
    ttProductRequest_(prefix, listingId, true),
    ttProductRequest_(prefix, listingId, false)
  ]);
  // Image first, so a failed upload still reports TS-PRD-01 as it always did.
  var attributeImageUri = ttImageFrom_(all[0]);
  return {
    attributeImageUri: attributeImageUri,
    snapshot: ttProductFrom_(all[1], listingId),
    buyable: buyableFrom_(all[2], listingId)
  };
}

/**
 * A new listing uploads the photo twice, for two uses. One round trip for both,
 * and two blobs so the parallel requests never share one.
 */
function newListingAssets_(prefix, photoBytes, photoMime) {
  var ups = ttFetchAll_([
    ttImageRequest_(prefix, Utilities.newBlob(photoBytes, photoMime, 'product.jpg'), 'ATTRIBUTE_IMAGE'),
    ttImageRequest_(prefix, Utilities.newBlob(photoBytes, photoMime, 'product.jpg'), 'MAIN_IMAGE')
  ]);
  return { attributeImageUri: ttImageFrom_(ups[0]), imageUri: ttImageFrom_(ups[1]) };
}

/**
 * After an edit TikTok answered unclearly, is the variation on the listing?
 *
 * Reads the version under review, which is where a just-applied edit shows.
 * Returns the SKU when it is there, null when it is not or the read itself
 * failed — either way the push is then sent again, and the retry's own read
 * decides.
 */
function landedAfterUnclearEdit_(prefix, listingId, identifier) {
  try {
    var now = ttGetProduct_(prefix, listingId);
    for (var i = 0; i < now.skus.length; i++) {
      if (now.skus[i].sellerSku === identifier) return now.skus[i];
    }
  } catch (e) { /* unknown; the retry asks again */ }
  return null;
}

/** Add a variation to the listing this stream is already using. */
function addVariation_(body, user, prefix, shop, addition, prefetched) {
  var listingId = String(body.listing_id);
  // Already read in parallel with the image upload when a photo came with the
  // push; read here only when it did not. Both versions either way: the one
  // under review to rebuild from, the live one for its prices.
  var versions = prefetched || productVersions_(prefix, listingId);
  var snapshot = versions.pending;
  var maxSkus = maxSkusForListing_(prefix, listingId);
  if (!(Number(addition.nameMax) > 0)) addition.nameMax = valueNameMaxFor_(prefix);

  /**
   * Has this identifier already been added?
   *
   * TikTok's `idempotency_key` only exists on Create Product, so an append
   * whose reply is lost has no server-side guard and the question has to be
   * answered here. It used to be answered from the snapshot alone, on the
   * belief that "the product itself records whether this identifier is already
   * a variation, and that answer is authoritative".
   *
   * That belief was wrong, and in the same way that cost a variation: a SKU
   * still under review is absent from Get Product. So a retry of a pending
   * push found nothing, decided it was new, and tried to add a second copy —
   * which the duplicate-value check then refused with a message about a
   * repeated identifier. Safe, but a wasted push and a misleading reason.
   *
   * Both sources are consulted now. TikTok's read settles it when the
   * variation is visible; our own row settles it when TikTok is not showing
   * one it has already issued an id for.
   */
  for (var i = 0; i < snapshot.skus.length; i++) {
    if (snapshot.skus[i].sellerSku === addition.identifier) {
      /**
       * Already on TikTok, but is it on our tab? (29 Nov audit.)
       *
       * An edit can land with its row never written: the fetch timed out
       * after TikTok applied it, the unclear-answer read could not see it yet,
       * or the Sheet failed after the edit. All three go back retryable, and
       * the retry ends here. Answered "already added" and nothing more, the
       * variation was live with no row — no cost for the purchase order, no
       * Drive photo, no lister, and drawn as an external. So the row this
       * push should have written is written now, once: a later retry finds it
       * by its key before it gets this far.
       */
      var recorded = listSkus_(listingId).some(function (r) {
        return String(r.identifier) === addition.identifier && String(r.status) === 'pushed';
      });
      var photoUrl0 = '';
      if (!recorded) {
        photoUrl0 = archivePhotos_(prefix, body, user);
        recordSku_(skuRow_(body, user, prefix, shop, addition, photoUrl0, '', snapshot.productId,
          snapshot.skus[i].id || ''));
        logEvent_(user.name, 'add_variation', shop.brand,
          addition.identifier + ' -> ' + listingId + ' (already on TikTok; its row written on the retry)', 'ok');
      }
      return {
        mode: 'variation_added', deduplicated: true,
        listing_id: listingId, product_id: snapshot.productId,
        sku_id: snapshot.skus[i].id,
        variations_now: snapshot.skus.length,
        remaining: Math.max(0, maxSkus - snapshot.skus.length)
      };
    }
  }
  var alreadyOurs = listSkus_(listingId).filter(function (r) {
    return String(r.identifier) === addition.identifier &&
      String(r.status) === 'pushed' &&
      String(r.tiktok_sku_id || '');
  })[0];
  if (alreadyOurs) {
    return {
      mode: 'variation_added', deduplicated: true, audit: 'pending',
      listing_id: listingId, product_id: snapshot.productId,
      sku_id: String(alreadyOurs.tiktok_sku_id),
      variations_now: snapshot.skus.length,
      remaining: Math.max(0, maxSkus - snapshot.skus.length)
    };
  }

  /**
   * Variations we listed that TikTok is not returning yet.
   *
   * A variation still under review is absent from Get Product. Since the
   * append payload is built from that read, adding the next variation
   * REBUILDS the product without it — and TikTok deletes any SKU whose id is
   * not in the payload. That is what happened to B1: it was pushed, it was
   * under review eighteen minutes later when B2 went up, and B2's edit wrote
   * the product back without it.
   *
   * Nothing detected it. The guard compares the payload against the snapshot,
   * and a variation missing from the snapshot is missing from both sides.
   *
   * So they are carried forward by TikTok's own sku id, which is what says
   * "keep this one". Everything needed to restate them is already recorded at
   * push time — the id, the price, the stock, the image and the value name.
   *
   * If TikTok refuses the reconstruction the whole edit fails and nothing is
   * written, which is the safe direction: a refused append loses a minute, and
   * a silent one loses a SKU nobody notices until the factory is paid.
   */
  var alsoKeep = pendingToCarry_(listingId, snapshot, addition.identifier);

  if (alsoKeep.length) {
    logEvent_(user.name, 'variations_preserved', shop.brand,
      'Carried forward while under review, adding ' + addition.identifier + ': ' +
      alsoKeep.map(function (k) { return k.sellerSku; }).join(', '), 'ok');
  }

  var sent = sendAppend_(prefix, user, shop, listingId, pricedFromLive_(snapshot, versions.buyable),
    addition, alsoKeep, maxSkus);
  var edited = sent.edited;
  var skuId = '';
  if (edited.code !== 0) {
    /**
     * A SKU-count refusal past the proven 100 (6 Dec, owner's 150 test).
     *
     * Not a failure of this variation: the listing has met TikTok's real cap.
     * Logged with TikTok's code and message, learned for the shop, and
     * answered LISTING_FULL — nothing recorded, nothing archived — so the
     * phone keeps the draft and its photo and offers the continuation
     * listing, as it always has at 100.
     */
    if (skuCapLearned_(prefix, user, shop, listingId, edited, sent.count) ||
        // Refused past 100 in words we cannot read as the cap: this listing
        // only, never stored for the shop, and still logged raw (TS-PRD-45).
        // A code known to be about the SKU itself stays final, below.
        skuCapUnclear_(prefix, user, shop, listingId, edited, sent.count)) {
      throw listingFull_(listingId, snapshot.skus.length, alsoKeep.length, sent.count - 1);
    }
    /**
     * "Not now" is not "no" (29 Nov, ahead of India).
     *
     * A gateway error, a non-JSON answer or throttling that outlasted the
     * backoff is not TikTok refusing this variation, and it used to be parked
     * as if it were: a Bulk Add met one bad minute and every draft in it
     * needed a person. Now it goes back as retryable (Api.gs), and the queue
     * backs off and sends it again.
     *
     * A 5xx edit may still have been applied before the gateway gave up — the
     * same hazard as TS-STK-19 — so the listing is read once more first. If
     * the variation is there, this IS the success and is recorded as one: a
     * retry would otherwise find it, answer "already added", and never write
     * its row (photo, cost, the id that carries it through later edits).
     *
     * A real refusal stays final and recorded, as before.
     */
    var transient = ttTransient_(edited);
    var landed = transient ? landedAfterUnclearEdit_(prefix, listingId, addition.identifier) : null;
    if (!landed) {
      if (transient) {
        logEvent_(user.name, 'push_sku', shop.brand, addition.identifier + ' — TikTok gave no clear answer (' +
          ttReason_(edited) + '); the phone will send it again.', 'retry');
      } else {
        recordFailure_(body, user, prefix, shop, '', addition.imageUri, '', edited.message);
      }
      // TikTok's own wording, verbatim. "You haven't set the return warehouse" is
      // actionable; "push failed" is not.
      throw fail_('TS-PRD-26', ttReason_(edited) || 'TikTok refused the variation.', { transient: transient });
    }
    skuId = landed.id || '';
  } else {
    var returned = (edited.data && edited.data.skus) || [];
    for (var j = 0; j < returned.length; j++) {
      if (returned[j].seller_sku === addition.identifier) skuId = returned[j].id || '';
    }
  }

  /**
   * Warn when a variation we pushed is not in what TikTok just returned.
   *
   * The append payload is built entirely from the snapshot, so any variation
   * TikTok omits is dropped from the product without a word. The guard in the
   * variants engine cannot catch this: it compares the payload against the
   * same snapshot, and something absent from the snapshot is absent from both.
   *
   * This is not hypothetical. B1 was pushed and recorded as pushed; the next
   * push eighteen minutes later read the product and found two variations, not
   * three, and wrote back a payload without it. The only reason anyone noticed
   * is that the status check later reported it Missing.
   *
   * Recorded rather than refused, because the cause is not established — a
   * variation invisible while under review and one that never persisted look
   * identical from here, and blocking a livestream on a guess about which is
   * worse than a warning that names the SKU. The count is our own arithmetic
   * either way, which is why it agreed with itself while being wrong.
   */

  // Counts the restored ones too, or the number shrinks every time one is
  // carried forward — which is how the old count agreed with itself while
  // being wrong.
  var variationsNow = snapshot.skus.length + alsoKeep.length + 1;
  rememberListingCount_(listingId, variationsNow);
  // Only now, with the variation on TikTok: see archivePhotos_.
  var photoUrl = archivePhotos_(prefix, body, user);
  recordSku_(skuRow_(body, user, prefix, shop, addition, photoUrl, '', snapshot.productId, skuId));
  var shown = variantValueName_(addition.identifier, addition.variantName, addition.nameMax);
  var truncated = shown !== fullValueName_(addition.identifier, addition.variantName);
  logEvent_(user.name, 'add_variation', shop.brand,
    addition.identifier + ' -> ' + listingId + ' (' + variationsNow + '/' + maxSkus + ')' +
    (truncated ? ' (name shortened to ' + shown.length + ': "' + shown + '")' : ''), 'ok');
  // A SKU TikTok's answer leaves out is not an accepted one (B1 case).
  probeAccepted_(prefix, user, shop, listingId, variationsNow, shown, edited.code === 0 && !skuId);

  return {
    mode: 'variation_added',
    listing_id: listingId, product_id: snapshot.productId, sku_id: skuId,
    variant_name: shown,
    // Never a silent clip: the phone says what buyers will see.
    name_truncated: truncated,
    name_max: addition.nameMax,
    variations_now: variationsNow,
    remaining: Math.max(0, maxSkus - variationsNow),
    // Adding a variation resends the product for review. The existing
    // variations stay live and buyable throughout — "If the audit passes, v2 is
    // published to the shop, otherwise the existing product stays live and
    // remains unchanged" — but the new one is not purchasable until it clears.
    // Saying so is the difference between a confusing wait and an expected one.
    audit: 'pending'
  };
}

/**
 * The idempotency key sent to TikTok's create: the phone's, plus "-n50" when
 * the name goes out shorter than it would at VALUE_NAME_MAX. One key, one
 * body: a phone retrying a create after TikTok refused the long name (and the
 * shop learned 50) sends a different body, so it must not reuse the key the
 * long one went out under. A name that fits either way keeps the phone's key.
 */
function createKey_(baseKey, input) {
  var shown = variantValueName_(input.identifier, input.variantName, input.nameMax);
  var whole = variantValueName_(input.identifier, input.variantName, VALUE_NAME_MAX);
  return shown === whole ? String(baseKey) : String(baseKey) + '-n' + input.nameMax;
}

/**
 * Create the listing this stream will add variations to.
 *
 * Order of operations matters — it is what avoids the two commonest failures:
 *   1. resolve a LEAF category (products cannot be created in a branch),
 *   2. fetch that category's mandatory attributes and fill them,
 *   3. dry-run with listing_check, so problems are named before they cost a
 *      slot against the daily upload cap,
 *   4. create.
 */
function startNewListing_(body, user, prefix, shop, addition, imageUri, attributeImageUri) {
  // A continuation listing takes its title from the listing it continues, read
  // from TikTok rather than from the client — authoritative, and it means
  // nobody has to invent a product name mid-broadcast.
  var title = String(body.title || '').trim();
  if (body.continues_from) {
    var parent = ttGetProduct_(prefix, body.continues_from);
    if (!parent.title) {
      throw fail_('TS-PRD-27', 'Could not read the title of the listing this continues, so the new one ' +
        'cannot be named. Try again in a moment.');
    }
    title = continuationTitle_(parent.title);
  }
  var titleProblem = validateTitle_(title);
  if (titleProblem) throw fail_('TS-PRD-28', titleProblem);

  var input = {
    title: title,
    identifier: addition.identifier,
    variantName: addition.variantName,
    price: addition.price,
    stock: addition.stock,
    weightKg: body.weight_kg || DEFAULT_WEIGHT_KG,
    imageUri: imageUri,
    attributeImageUri: attributeImageUri,
    nameMax: Number(addition.nameMax) > 0 ? Number(addition.nameMax) : valueNameMaxFor_(prefix)
  };
  var baseKey = body.idempotency_key || Utilities.getUuid();
  input.idempotencyKey = createKey_(baseKey, input);

  var categoryId = ttRecommendCategory_(prefix, input.title, input.imageUri);
  var attributes = ttRequiredAttributes_(prefix, categoryId);
  var warehouseId = ttWarehouseId_(prefix);
  var payload = buildPayload_(input, categoryId, warehouseId, attributes);

  // Dry run first: a rejection at create time still counts against the daily
  // allowance, and during a livestream that allowance is the scarce resource.
  var check = ttFetch_(prefix, 'post', '/product/202309/products/listing_check', {}, payload);
  // A long name refused at the dry run, in any words that could be the name
  // (nameRetryWorthIt_), is checked once more at VALUE_NAME_PROVEN before
  // create is ever sent; the shop learns 50 only if that check passes.
  if (check.code !== 0 && input.nameMax > VALUE_NAME_PROVEN) {
    var checkedName = variantValueName_(input.identifier, input.variantName, input.nameMax);
    if (nameRetryWorthIt_(check, checkedName)) {
      var firstCheck = check;
      var wasMax = input.nameMax;
      input.nameMax = VALUE_NAME_PROVEN;
      input.idempotencyKey = createKey_(baseKey, input);
      var shorter = buildPayload_(input, categoryId, warehouseId, attributes);
      check = ttFetch_(prefix, 'post', '/product/202309/products/listing_check', {}, shorter);
      if (check.code === 0) {
        nameLengthLearned_(prefix, user, shop, 'a new listing', firstCheck, checkedName, true);
        addition.nameMax = VALUE_NAME_PROVEN;
        payload = shorter;
      } else {
        input.nameMax = wasMax;
        input.idempotencyKey = createKey_(baseKey, input);
      }
    }
  }
  if (check.code !== 0) {
    recordFailure_(body, user, prefix, shop, '', input.imageUri, categoryId, check.message);
    throw fail_('TS-PRD-29', ttReason_(check) || 'Listing check failed.');
  }

  var created = ttFetch_(prefix, 'post', '/product/202309/products', {}, payload);
  if (created.code !== 0 && input.nameMax > VALUE_NAME_PROVEN) {
    // Past the dry run but refused for the name's length on create, in so
    // many words: final (a second create in one push is not sent), but
    // learned, so the phone's retry goes out at VALUE_NAME_PROVEN, under its
    // own key (createKey_), since that is a different body.
    var createdName = variantValueName_(input.identifier, input.variantName, input.nameMax);
    if (ttNameLengthRefusal_(created, createdName)) {
      nameLengthLearned_(prefix, user, shop, 'a new listing', created, createdName, false);
    }
  }
  if (created.code !== 0 || !created.data || !created.data.product_id) {
    recordFailure_(body, user, prefix, shop, '', input.imageUri, categoryId,
      ttReason_(created) || 'no product id returned');
    throw fail_('TS-PRD-30', ttReason_(created) || 'TikTok returned no product ID.');
  }

  var productId = created.data.product_id;
  // The Drive archive waits for TikTok's yes, as on an append: see archivePhotos_.
  var photoUrl = archivePhotos_(prefix, body, user);
  recordSku_(skuRow_(body, user, prefix, shop, addition, photoUrl, categoryId, productId));
  rememberListingCount_(productId, 1);
  // Register the new product as this stream's listing, so it appears in the
  // picker and every later SKU can be appended to it.
  // Its factory is locked from the title sent to TikTok (factory trips, 3.1 'created').
  addListing_(prefix, productId, user.name, '', { source: 'created', title: input.title });
  var shown = variantValueName_(input.identifier, input.variantName, input.nameMax);
  logEvent_(user.name, 'create_listing', shop.brand,
    input.identifier + ' ' + input.title + ' -> ' + productId +
    (shown !== fullValueName_(input.identifier, input.variantName)
      ? ' (name shortened to ' + shown.length + ': "' + shown + '")' : ''), 'ok');
  probeAccepted_(prefix, user, shop, productId, 1, shown);

  return {
    mode: 'listing_created',
    // The new product id IS the listing id for everything that follows, which
    // is why it is returned under both names: the client stores it as the
    // stream's listing, and every later SKU appends to it.
    listing_id: productId, product_id: productId,
    variant_name: shown,
    name_truncated: shown !== fullValueName_(input.identifier, input.variantName),
    name_max: input.nameMax,
    variations_now: 1, remaining: maxSkusFor_(prefix) - 1,
    photo_url: photoUrl, audit: 'pending'
  };
}

/** One SKU row for the Sheet, so the two success paths cannot drift. */
function skuRow_(body, user, prefix, shop, addition, photoUrl, categoryId, productId,
                 tiktokSkuId) {
  var now = new Date().toISOString();
  var cost = costFields_(body);
  return {
    sku_id: Utilities.getUuid(),
    listing_id: productId, shop_id: prefix, brand: shop.brand,
    identifier: addition.identifier, title: String(body.title).trim(),
    variant: variantValueName_(addition.identifier, addition.variantName, addition.nameMax),
    price: addition.price, stock: addition.stock,
    weight_kg: body.weight_kg || DEFAULT_WEIGHT_KG,
    dims_cm: DEFAULT_DIMS.length + 'x' + DEFAULT_DIMS.width + 'x' + DEFAULT_DIMS.height,
    tiktok_image_uri: addition.imageUri, photo_url: photoUrl,
    photo_thumb_url: String(body.photo_thumb_url || ''),
    category_id: categoryId || '',
    status: 'pushed', error: '', tiktok_product_id: productId,
    /**
     * TikTok's own id for this variation.
     *
     * The one field that makes a variation recoverable. It was being computed
     * from the edit response and then discarded, which left nothing able to
     * say "keep this one" — and a variation TikTok does not return cannot be
     * kept by name.
     */
    tiktok_sku_id: tiktokSkuId || '',
    idempotency_key: body.idempotency_key || '',
    created_at: now, pushed_at: now, created_by: user.name,
    cost: cost.cost, cost_currency: cost.cost_currency
  };
}

/** Record a rejection, so the SKU is not lost and the reason is visible. */
function recordFailure_(body, user, prefix, shop, photoUrl, imageUri, categoryId, message) {
  recordSku_({
    sku_id: Utilities.getUuid(), listing_id: body.listing_id, shop_id: prefix,
    brand: shop.brand, identifier: body.identifier, title: body.title,
    variant: body.variant_name || '', price: body.price, stock: body.stock,
    weight_kg: body.weight_kg || DEFAULT_WEIGHT_KG,
    dims_cm: DEFAULT_DIMS.length + 'x' + DEFAULT_DIMS.width + 'x' + DEFAULT_DIMS.height,
    tiktok_image_uri: imageUri, photo_url: photoUrl, category_id: categoryId,
    status: 'failed', error: String(message).slice(0, 500), tiktok_product_id: '',
    idempotency_key: body.idempotency_key || '',
    created_at: new Date().toISOString(), pushed_at: '',
    created_by: user.name
  });
  logEvent_(user.name, 'push_sku', shop.brand, body.identifier + ' — ' + message, 'failed');
}


/**
 * Every identifier already in use on a listing, from both records.
 *
 * The client seeds the A1/A2 sequence from this. It used to return raw Sheet
 * rows, whose field is `identifier`, to a client reading `seller_sku` — so a
 * fresh device saw nothing usable and restarted the sequence at 1. The same
 * device never noticed because its local drafts filled the gap.
 *
 * TikTok's own list is merged in, so a variation added in Seller Center under
 * B4 means the app offers B5, not a second B4.
 */
function listedSkusForClient_(listingId) {
  var out = [];
  var seen = {};
  listSkus_(listingId).forEach(function (r) {
    if (String(r.status) !== 'pushed') return;
    var id = String(r.identifier || '');
    if (!id || seen[id]) return;
    seen[id] = true;
    out.push({ seller_sku: id, title: String(r.variant || r.title || '') });
  });
  try {
    var rows = listSkus_(listingId);
    var shopId = rows.length ? String(rows[0].shop_id) : '';
    if (!shopId) {
      var listing = readAll_(TAB_LISTINGS).filter(function (l) {
        return String(l.listing_id) === String(listingId);
      })[0];
      shopId = listing ? String(listing.shop_id) : '';
    }
    if (shopId) {
      ttGetProduct_(shopId, String(listingId)).skus.forEach(function (s) {
        var id = String(s.sellerSku || '');
        if (!id || seen[id]) return;
        seen[id] = true;
        out.push({ seller_sku: id, title: String(s.valueName || '') });
      });
    }
  } catch (e) {
    // TikTok unreachable is not a reason to refuse the listing screen; the
    // Sheet half is still the better seed than nothing.
    logEvent_('system', 'listed_skus_live_read_failed', '', String(e), 'warn');
  }
  return out;
}

/**
 * The variation to change stock on, or a refusal that says why.
 *
 * Shared by the stock write and the semantics diagnostic. One home per check,
 * because the error registry allows a code at exactly one site — which is the
 * point: `TS-STK-02` has to mean one thing, or a photographed banner cannot be
 * looked up.
 */
function skuForStock_(live, identifier, tiktokSkuId) {
  var sku = null;
  for (var i = 0; i < live.skus.length; i++) {
    var s = live.skus[i];
    // TikTok's own id first, because a variation added in Seller Center has no
    // seller_sku of ours to match on — and that is most of what is on a
    // listing the team has been running for a while. Brien, 15 Sep: "how about
    // items that were not created on the app? can we update the qty?"
    if (tiktokSkuId && String(s.id) === String(tiktokSkuId)) { sku = s; break; }
    if (!tiktokSkuId && String(s.sellerSku) === String(identifier)) { sku = s; break; }
  }
  if (!sku) {
    // The read is the version under review, which includes variations still
    // in review — so "wait for it to go live", which this used to say, sent
    // people waiting for something that would never change. Missing from it
    // means removed, or added too recently for TikTok to return yet.
    throw fail_('TS-STK-02',
      (identifier || tiktokSkuId || 'That variation') +
      ' is not on this listing on TikTok right now, so its stock was not changed. ' +
      'It may have been removed, or added moments ago — refresh the listing and try again.');
  }
  if (!sku.warehouseId && !(sku.inventories && sku.inventories.length)) {
    throw fail_('TS-STK-03',
      (identifier || tiktokSkuId || 'That variation') +
      ' has no warehouse on TikTok, so its stock cannot be changed.');
  }
  return sku;
}

/**
 * TikTok's documented range, checked before anything is sent.
 *
 * The floor is 1, not 0, so there is no way to zero a variation from here.
 * Said plainly rather than clamped: a clamp to 1 leaves one phantom unit
 * sellable on something meant to be off sale.
 */
function checkStockTotal_(want) {
  if (!isFinite(want) || Math.floor(want) !== want || want < 1 || want > 99999) {
    throw fail_('TS-STK-04',
      'Stock has to be a whole number between 1 and 99,999, and ' + want + ' is not.' +
      (want < 1 ? ' TikTok cannot set a variation to zero from here — remove the variation instead.' : ''));
  }
  return want;
}

/**
 * Does TikTok's inventory endpoint SET the quantity, or ADD to it?
 *
 * The one fact standing between the app and a "top up this variation" button,
 * and TikTok documents it nowhere. Their page never uses the words absolute,
 * relative, replace, overwrite, delta or increment. The field description ("The
 * total SKU quantity available in the warehouse") and error 12052393 ("stock
 * can't be updated below current stock") both point at SET, but that is an
 * inference, and backwards it doubles a variation's stock the first time
 * somebody presses the button during a broadcast.
 *
 * Brien's Seller Center test on 8 Sep — 1, then 11, then 21 by adding ten each
 * time — proves the read path works and proves nothing about this endpoint.
 * Seller Center is a web UI on TikTok's own internal API, not this one.
 *
 * So: two writes of the SAME value, reading back after each.
 *
 *   SET  →  V, then V
 *   ADD  →  N+V, then N+2V
 *
 * Two writes rather than one, because a single write cannot tell them apart
 * when V happens to equal the result.
 *
 * DELIBERATELY AWKWARD TO RUN. It writes to a real shop, so it refuses until
 * three Script Properties name exactly what it may touch, and it will not
 * choose a variation for you. Point it at something disposable.
 */
function checkStockSemantics() {
  requireOwnerRun_('checkStockSemantics');
  var shopId = prop_('STOCK_TEST_SHOP');
  var listingId = prop_('STOCK_TEST_LISTING');
  var identifier = prop_('STOCK_TEST_IDENTIFIER');

  if (!shopId || !listingId || !identifier) {
    Logger.log([
      '',
      'checkStockSemantics — not run. Nothing was written.',
      '',
      'It writes real stock to a real shop twice, so it will only touch a',
      'variation you name. In Project Settings → Script Properties, add:',
      '',
      '  STOCK_TEST_SHOP        HZ, TM or PM',
      '  STOCK_TEST_LISTING     the listing id (the long number)',
      '  STOCK_TEST_IDENTIFIER  the variation, e.g. B15',
      '',
      'Pick something disposable. Whatever its stock is now, this leaves it at',
      'a different number and tells you how to put it back.',
      ''
    ].join('\n'));
    return;
  }

  var sku = skuForStock_(ttGetProduct_(shopId, listingId), identifier, '');

  var before = Number(sku.quantity || 0);
  // Distinct from the current level and from double it, so neither reading can
  // be mistaken for the other.
  var v = (before === 5 || before === 10) ? 7 : 5;

  var lines = ['', 'STOCK SEMANTICS — ' + identifier + ' on ' + shopId, ''];
  lines.push('before        ' + before);
  lines.push('writing       ' + v + ', twice');
  lines.push('');

  var first = writeStockOnce_(shopId, listingId, sku, v);
  lines.push('after write 1 ' + first);
  var second = writeStockOnce_(shopId, listingId, sku, v);
  lines.push('after write 2 ' + second);
  lines.push('');

  if (first === v && second === v) {
    lines.push('VERDICT: SET. The number sent replaces the stock.');
    lines.push('So a top-up must read the current level and write current + n.');
  } else if (first === before + v && second === before + 2 * v) {
    lines.push('VERDICT: ADD. The number sent is added to the stock.');
    lines.push('So a top-up writes n directly, and must never write a computed total.');
  } else {
    lines.push('VERDICT: NEITHER, and that is the most important possible result.');
    lines.push('Expected ' + v + '/' + v + ' for SET or ' + (before + v) + '/' + (before + 2 * v) + ' for ADD.');
    lines.push('Do not build a stock button on a guess. Send these numbers to Claude.');
  }
  lines.push('');
  lines.push('Put it back: set ' + identifier + ' to ' + before + ' in Seller Center.');
  lines.push('');
  Logger.log(lines.join('\n'));
  return { before: before, wrote: v, after_1: first, after_2: second };
}

/**
 * One inventory write, then a fresh read of what TikTok actually holds.
 *
 * Returns the RE-READ number, never the intended one. A write that reports
 * success and did something else is exactly what this is looking for, so
 * trusting the request would defeat the purpose.
 *
 * Two traps handled here because they apply to every future stock write:
 *
 *   The whole warehouse array must be echoed back. TikTok's rule is "You must
 *   include all warehouse IDs assigned to this SKU, along with the respective
 *   quantity. Do not omit any or add unrelated warehouses."
 *
 *   Per-SKU failures arrive INSIDE a success envelope: HTTP 200, code 0,
 *   message "Success", with the real problem in data.errors[]. The usual
 *   `if (r.code !== 0) throw` misses them entirely.
 */
function writeStockOnce_(shopId, listingId, sku, quantity) {
  checkStockTotal_(quantity);

  /**
   * One warehouse only, and it refuses rather than guesses.
   *
   * With two warehouses each holding stock, "set the total to 25" has no
   * single answer: it could be 25 and 0, or 12 and 13, and picking silently
   * would move real inventory between locations. Singapore listings here have
   * one warehouse, so this is a guard rather than a limitation — and if it
   * ever fires, the right response is a decision, not a default.
   */
  var inventories = sku.inventories && sku.inventories.length
    ? sku.inventories
    : [{ warehouse_id: String(sku.warehouseId), quantity: Number(sku.quantity || 0) }];
  if (inventories.length > 1) {
    throw fail_('TS-STK-09',
      'This variation stocks in ' + inventories.length + ' warehouses, so there is no single total to set. ' +
      'Change it in Seller Center, per warehouse.');
  }

  var r = ttFetch_(shopId, 'post',
    '/product/202309/products/' + listingId + '/inventory/update', {},
    { skus: [{ id: String(sku.id), inventory: [{ warehouse_id: String(inventories[0].warehouse_id), quantity: quantity }] }] });

  if (r.code !== 0) {
    // No clear answer — an HTML or empty body, or a server error behind
    // TikTok's gateway — is not a refusal: the write may have been applied
    // before the gateway gave up. Reported as "refused", the person tapped
    // again and the stock went up twice.
    if (r.code === -1 || Number(r.httpStatus) >= 500) {
      throw fail_('TS-STK-19',
        'TikTok gave no clear answer to the stock change (' + ttReason_(r) + '), so it may already be on ' +
        'TikTok. Nothing further was sent.');
    }
    throw fail_('TS-STK-05', 'TikTok refused the stock change: ' + ttReason_(r));
  }
  // The envelope said success. Ask the rows.
  var errors = (r.data && r.data.errors) || [];
  if (errors.length) {
    var first = errors[0] || {};
    var extra = ((first.detail && first.detail.extra_errors) || [])[0] || {};
    // Its own code, because it is a different situation from the call being
    // refused: the envelope said success, so anything checking only the
    // envelope has already recorded this as done.
    throw fail_('TS-STK-08',
      'TikTok reported success but refused this SKU: ' +
      (extra.message || first.message || 'no reason given') +
      (extra.code ? ' (' + extra.code + ')' : ''));
  }

  // The write has landed by here. A read-back that fails must say so, under a
  // code of its own: as a plain "could not read the listing" (TS-PRD-02) the
  // phone took it for a failed change, left the buttons live, and the next tap
  // added the stock a second time.
  var after;
  try {
    after = ttGetProduct_(shopId, listingId);
  } catch (e) {
    throw fail_('TS-STK-18',
      'TikTok accepted the stock change but it could not be read back, so it may already be on TikTok. ' +
      'Nothing further was sent. ' + (e && e.message ? e.message : e));
  }
  for (var i = 0; i < after.skus.length; i++) {
    if (String(after.skus[i].id) === String(sku.id)) return Number(after.skus[i].quantity || 0);
  }
  throw fail_('TS-STK-06',
    'The variation is no longer returned by TikTok after the write, so its stock cannot be confirmed. ' +
    'Nothing further was sent.');
}

/**
 * Change one variation's stock on TikTok, and report what TikTok then holds.
 *
 * Established by `checkStockSemantics` against the real endpoint on 8 Sep:
 * **the quantity sent REPLACES the stock.** B15 was at 21, two writes of 5
 * left it at 5 both times. So a top-up is read-modify-write, and the read has
 * to be fresh.
 *
 * `delta` adds to whatever TikTok holds right now; `absolute` sets it outright.
 * The app sends a delta for "add 10 more", which is the case that matters: it
 * means two people topping up during a broadcast add 10 and 10 rather than
 * both writing the same stale total and one silently undoing the other.
 *
 * There is no ETag, no version field and no idempotency key on this endpoint,
 * so this is an unguarded read-modify-write. A buyer's order landing between
 * the read and the write is the likely case during a stream, not the edge
 * case, and it would be erased into real oversell. Two things narrow it: the
 * whole sequence is one call with nothing in between, and it is taken under
 * the same script lock as every other write, so two phones cannot interleave.
 *
 * A negative delta takes stock off ("5 fewer"), for the same reason a positive
 * one adds. Before the phone offered one, taking stock off meant setting an
 * exact number worked out from the screen, and a harness showed where that
 * goes: the screen said 10, the operator meant to take 4 off and set 6, and
 * TikTok — sold down to 3 since — was RAISED to 6. A set is still offered, and
 * now carries `expectedBefore`, the number the phone showed; if TikTok holds
 * anything else the set is refused rather than written over a sale.
 *
 * `requestKey` is the phone's key for one tap. TikTok has none, so this
 * backend keeps its own: see stockRequestSeen_.
 *
 * What it returns is the RE-READ figure, never the intended one. A write that
 * reports success and does something else is the failure worth catching.
 */
function setVariationStock_(listingId, identifier, tiktokSkuId, delta, absolute, actor,
                            expectedBefore, requestKey) {
  if (!listingId || (!identifier && !tiktokSkuId)) {
    throw fail_('TS-STK-10', 'A stock change needs a listing and a variation.');
  }

  /**
   * A tap this backend has already acted on.
   *
   * Checked first, and under the script lock the router holds, so two copies
   * of one request cannot both get past it. A finished one is answered from
   * memory without touching TikTok — a delta applied twice is +20 where +10
   * was asked, which is exactly what the GET replay once did. One that got
   * as far as TikTok and never came back confirmed is refused: whether it
   * landed is not something a second write can find out.
   */
  if (requestKey) {
    var seen = stockRequestSeen_(requestKey);
    if (seen && seen.result) {
      var again = {};
      Object.keys(seen.result).forEach(function (k) { again[k] = seen.result[k]; });
      again.deduplicated = true;
      return again;
    }
    if (seen && seen.sent) {
      throw fail_('TS-STK-13',
        'This stock change already reached TikTok once and its result was never confirmed, so it was ' +
        'not sent again. Refresh the listing to see what TikTok holds, then change it from there.');
    }
  }

  // The shop comes from the listing, as it does for a removal: the phone knows
  // which listing it is looking at, and one fewer field to pass is one fewer
  // field to get wrong.
  var rows = listSkus_(listingId);
  var shopId = rows.length ? String(rows[0].shop_id) : '';
  if (!shopId) {
    var listing = readAll_(TAB_LISTINGS).filter(function (l) {
      return String(l.listing_id) === String(listingId);
    })[0];
    shopId = listing ? String(listing.shop_id) : '';
  }
  if (!shopId) throw fail_('TS-STK-11', 'Unknown listing: ' + listingId);

  // Both copies in one round trip: the one under review is what a write is
  // worked out from, as it always was; the live one is what the phone shows.
  var versions;
  try {
    versions = productVersions_(shopId, String(listingId));
  } catch (e) {
    throw fail_('TS-STK-01',
      'Could not read the listing before changing stock, so nothing was sent. ' + (e && e.message ? e.message : e));
  }
  var live = versions.pending;

  var sku = skuForStock_(live, identifier, tiktokSkuId);
  var before = Number(sku.quantity || 0);
  var setting = !(absolute === null || absolute === undefined || absolute === '');
  var label = identifier || sku.valueName || tiktokSkuId;
  var shownSku = versions.buyable ? skuIn_(versions.buyable.skus, sku.id, '') : null;
  var shown = shownSku ? Number(shownSku.quantity || 0) : null;

  // An older phone sends no expectedBefore, and its set still works as before.
  // The phone's figure is the live copy's, so it is matched against that as
  // well: if the two copies ever disagree, a set made from the screen must not
  // be refused for ever over a number the person cannot see.
  var expecting = !(expectedBefore === null || expectedBefore === undefined || expectedBefore === '');
  if (setting && expecting && Number(expectedBefore) !== before && Number(expectedBefore) !== shown) {
    throw fail_('TS-STK-12',
      'Stock is now ' + before + ', not the ' + expectedBefore + ' shown' +
      (before < Number(expectedBefore) ? ' (sales since)' : ' (changed on another phone or in Seller Center)') +
      '. Nothing was changed — check and set again.');
  }

  /**
   * A step is added to the LIVE stock when there is one (29 Nov audit).
   *
   * Inventory skips review, so a sale lands on the live copy at once while the
   * copy under review can still show the stock from before it — the reason a
   * push echoes live quantities (pricedFromLive_). Worked out from the copy
   * under review, +1 on a sold one-piece item (live 0, review 1) wrote 2 and
   * one buyer was oversold; -1 on live 2 / review 3 wrote 2 and changed
   * nothing while the phone reported success. The same warehouse rule as
   * pricedFromLive_: a quantity read off another warehouse is not this one's.
   * No live copy, or a SKU not live yet, keeps the figure under review.
   */
  var base = (shownSku && !!shownSku.warehouseId &&
    String(shownSku.warehouseId) === String(sku.warehouseId) &&
    isFinite(Number(shownSku.quantity))) ? shown : before;
  var want = setting ? Number(absolute) : base + Number(delta || 0);

  // The phone greys out a step that would go below 1 on the number it shows;
  // sales since can still take TikTok's figure there first. Said in terms of
  // what was asked, rather than as "-2 is out of range".
  if (!setting && Number(delta) < 0 && want < 1) {
    throw fail_('TS-STK-14',
      'Only ' + base + ' left of ' + label + ' on TikTok now, so taking ' + (-Number(delta)) +
      ' off would leave ' + want + '. Nothing was changed. TikTok cannot set a variation to zero ' +
      'from here — remove the variation instead.');
  }

  checkStockTotal_(want);

  // Marked before the write, not after: from here on, a repeat of this key may
  // be a repeat of a write that landed.
  if (requestKey) stockRequestRemember_(requestKey, 'sent');

  var after = writeStockOnce_(shopId, listingId, sku, want);

  if (after !== want) {
    // Not corrected automatically. A second write on top of an outcome we do
    // not understand is how one wrong number becomes two.
    throw fail_('TS-STK-07',
      'TikTok accepted the change for ' + identifier + ' but is now reporting ' + after +
      ' rather than ' + want + '. Nothing further was sent. Check Seller Center before trying again.');
  }

  // The Sheet's `stock` column means "the total currently listed", so keeping
  // it in step is what lets the app show "N left of M" honestly again after an
  // in-app change. An edit made in Seller Center still leaves it stale, which
  // is why the screen hides the denominator when it cannot be true.
  // Only if we have a row for it. A variation added in Seller Center has none,
  // and its stock still changes on TikTok — there is simply nothing of ours to
  // keep in step.
  // From here on the change is on TikTok. A step of ours failing after it —
  // the Sheet busy, a log line — must not report the change as failed: the
  // person would tap again and it would land twice.
  try {
    var row = ourRowFor_(listSkus_(listingId), live.skus, sku);
    if (row) markSkus_([{ sku_id: String(row.sku_id), stock: after }]);
  } catch (e) {
    warn_('TS-STK-17', listingId + ': ' + label + ' is ' + after + ' on TikTok, but our row could not be ' +
      'updated: ' + (e && e.message ? e.message : e));
  }

  // What the step was worked out from, so "0 -> 1" reads as it happened rather
  // than as the lagging copy's "1 -> 1".
  var from = setting ? before : base;
  logEvent_(actor && actor.name, 'set_stock', String(listingId),
    label + ': ' + from + ' -> ' + after, 'ok');
  // Someone is working this shop: keep its orders syncing every minute, so the
  // sales the change was made for show as quickly as the change itself.
  noteShopActivity_(shopId);

  var result = {
    identifier: String(identifier || sku.valueName || ''),
    tiktok_sku_id: String(sku.id || ''),
    before: from,
    after: after,
    requested: want
  };
  if (requestKey) stockRequestRemember_(requestKey, JSON.stringify(result));
  return result;
}

/**
 * Our Sheet row for a SKU TikTok has, or null: the row the screen draws that
 * SKU on (pairRows_), in the same copy of the listing.
 *
 * Not "the first row holding its id". An older build could stamp one id on
 * two rows, and the first of them was then sent the other variation's stock,
 * price or removal — onto the record of a variation still on sale. Nor "the
 * first row with this identifier": a removed B74 and the B74 put back after it
 * share the identifier. A SKU the screen draws as an external — added in
 * Seller Center, or one no row can be shown to be — gets null, and so does a
 * removed row: it offers no actions. Paired in the copy under review, as the
 * screen pairs, whichever copy the action itself reads.
 */
function ourRowFor_(rows, skus, sku) {
  if (!sku || !rows) return null;
  var byRow = pairRows_(rows, skus).byRow;
  for (var i = 0; i < rows.length; i++) {
    var paired = byRow[String(rows[i].sku_id)];
    if (paired && skuKey_(paired) === skuKey_(sku) && String(rows[i].status) === 'pushed') return rows[i];
  }
  return null;
}

/**
 * How long a stock request's key is remembered: CacheService's ceiling.
 *
 * The phone repeats a key only while retrying one busy tap, seconds apart, so
 * this is far more than it needs. The cache may drop a key before then; a
 * repeat after that is judged afresh, which is how every stock change was
 * judged before keys existed.
 */
var STOCK_REQUEST_TTL_S = 21600;

function stockRequestCacheKey_(key) {
  return 'stockreq:' + String(key).slice(0, 200);
}

/**
 * What this backend remembers about one tap: null, `{sent}` once it has gone
 * to TikTok, or `{result}` once TikTok's answer was confirmed. A cache that
 * cannot be read is logged and treated as "never seen" — no worse than before
 * there was a key.
 */
function stockRequestSeen_(key) {
  try {
    var got = CacheService.getScriptCache().get(stockRequestCacheKey_(key));
    if (!got) return null;
    if (got === 'sent') return { sent: true };
    return { result: JSON.parse(got) };
  } catch (e) {
    warn_('TS-STK-15', 'Could not check stock request ' + key + ' for a repeat: ' + e);
    return null;
  }
}

function stockRequestRemember_(key, value) {
  try {
    CacheService.getScriptCache().put(stockRequestCacheKey_(key), value, STOCK_REQUEST_TTL_S);
  } catch (e) {
    warn_('TS-STK-16', 'Could not remember stock request ' + key + ': ' + e);
  }
}

/**
 * TikTok's answers that mean a promotion holds the price: 12052038 "Product
 * price locked due to ongoing promotion" and 12019045 "price is locked"
 * (Update Price, doc 650307de5a12ff0294eac8b0).
 */
var PRICE_LOCKED_CODES = { 12052038: 1, 12019045: 1 };

/**
 * A SKU in one version of the product: by TikTok's id when the phone sent one,
 * else by our seller_sku (an older phone sends only the identifier).
 *
 * An id that is not in this version is not looked for by seller_sku, as
 * skuForStock_ already did not: while a restored B2 is in review the live
 * version still holds the B2 it replaces, and a price change for the restored
 * one was sent to that one, and lost when review passed.
 */
function skuIn_(skus, tiktokSkuId, identifier) {
  var id = String(tiktokSkuId || '');
  var seller = String(identifier || '');
  var i;
  if (id) {
    for (i = 0; i < skus.length; i++) if (String(skus[i].id) === id) return skus[i];
    return null;
  }
  if (seller) {
    for (i = 0; i < skus.length; i++) if (String(skus[i].sellerSku) === seller) return skus[i];
  }
  return null;
}

/** How long a price change waits before reading it back a second time. */
var PRICE_RECHECK_MS = 2000;

/**
 * Change one variation's price on TikTok, and report what buyers now see.
 *
 * Its own endpoint, not a partial_edit: Update Price touches nothing but the
 * SKUs it names, where a partial_edit has to restate the whole product and
 * deletes anything it leaves out. TikTok takes it only on an ACTIVATE product
 * that is not in an ongoing promotion (doc 650307de5a12ff0294eac8b0), and
 * publishes it at once, without review.
 *
 * Absolute only. A price has no "add 50 cents", and the risk an absolute
 * carries — overwriting a change made since the phone last looked — is
 * handled the same way as the stock set: `expectedBefore` is the price the
 * phone showed, and if the live price is anything else nothing is sent.
 *
 * Two versions, read together. The live one is what the endpoint changes and
 * the only one checked afterwards: it must show the new price, or this fails
 * without a second write. The one under review is a copy that may lag; when it
 * still shows the old price that is logged and returned as `pending_price`,
 * and pricedFromLive_ keeps the next push from putting the old price back.
 */
function setVariationPrice_(listingId, identifier, tiktokSkuId, price, expectedBefore, user) {
  if (!listingId || (!identifier && !tiktokSkuId)) {
    throw fail_('TS-PRC-01', 'A price change needs a listing and a variation.');
  }
  var problem = validatePrice_(price);
  if (problem) throw fail_('TS-PRC-02', problem);
  var requested = priceText_(price);

  // The shop from the listing, as for stock.
  var rows = listSkus_(listingId);
  var shopId = rows.length ? String(rows[0].shop_id) : '';
  if (!shopId) {
    var listing = readAll_(TAB_LISTINGS).filter(function (l) {
      return String(l.listing_id) === String(listingId);
    })[0];
    shopId = listing ? String(listing.shop_id) : '';
  }
  if (!shopId) throw fail_('TS-PRC-03', 'Unknown listing: ' + listingId);

  var versions;
  try {
    versions = productVersions_(shopId, String(listingId));
  } catch (e) {
    throw fail_('TS-PRC-04',
      'Could not read the listing before changing the price, so nothing was sent. ' + (e && e.message ? e.message : e));
  }

  var buyable = versions.buyable;
  if (!buyable || String(buyable.status) !== 'ACTIVATE') {
    throw fail_('TS-PRC-05',
      'TikTok changes prices only on a live listing, and this one is ' +
      (buyable ? String(buyable.status || 'not live') : 'not live yet') + '. Nothing was sent.');
  }
  var sku = skuIn_(buyable.skus, tiktokSkuId, identifier);
  var label = String(identifier || (sku && (sku.sellerSku || sku.valueName)) || tiktokSkuId);
  if (!sku) {
    throw fail_('TS-PRC-06',
      label + ' is not live on TikTok, so it has no price to change yet. A variation still in review ' +
      'gets its price when it goes live. Nothing was sent.');
  }

  var before = priceText_(sku.priceAmount);
  var result = {
    identifier: label,
    tiktok_sku_id: String(sku.id || ''),
    before: before,
    after: before,
    requested: requested,
    pending_price: false,
    currency: CURRENCY
  };

  // Already the price asked for — a repeat of a change that landed, or another
  // phone that got there first. Checked before the comparison below, because
  // a repeat is exactly the case where the screen is out of date and the
  // outcome is still the one wanted.
  if (cents_(before) === cents_(requested)) {
    result.unchanged = true;
    return result;
  }

  var expecting = !(expectedBefore === null || expectedBefore === undefined || expectedBefore === '');
  if (expecting && cents_(expectedBefore) !== cents_(before)) {
    throw fail_('TS-PRC-07',
      'The price of ' + label + ' is now ' + before + ', not the ' + expectedBefore + ' shown — it was ' +
      'changed on another phone or in Seller Center. Nothing was changed; check it and set it again.');
  }

  // One SKU, the price and nothing else. No inventory, no partial_edit.
  var r = ttFetch_(shopId, 'post', '/product/202309/products/' + listingId + '/prices/update', {},
    { skus: [{ id: String(sku.id), price: { amount: requested, currency: CURRENCY } }] });
  if (r.code !== 0) {
    if (PRICE_LOCKED_CODES[r.code]) {
      throw fail_('TS-PRC-08',
        'The price of ' + label + ' is locked by a promotion running in Seller Center, so it was not ' +
        'changed. End or edit the promotion there first. TikTok said: ' + ttReason_(r));
    }
    throw fail_('TS-PRC-09', 'TikTok refused the price change for ' + label + ': ' + ttReason_(r));
  }

  // TikTok's data is "always empty" on this endpoint, so the read is the answer.
  var now;
  try {
    now = productVersions_(shopId, String(listingId));
  } catch (e) {
    throw fail_('TS-PRC-10',
      'TikTok accepted the price change for ' + label + ' but the listing could not be read back, so it is ' +
      'not confirmed. Nothing further was sent. Check the price before trying again.');
  }
  var liveNow = now.buyable ? skuIn_(now.buyable.skus, sku.id, '') : null;
  var shown = liveNow ? priceText_(liveNow.priceAmount) : '';
  if (cents_(shown) !== cents_(requested)) {
    // TikTok publishes a price at once, by its docs; a read a moment too soon
    // is still possible, and calling an accepted change a failure sends the
    // person to try again. One more look, a little later, before saying so.
    Utilities.sleep(PRICE_RECHECK_MS);
    try {
      now = productVersions_(shopId, String(listingId));
      liveNow = now.buyable ? skuIn_(now.buyable.skus, sku.id, '') : null;
      shown = liveNow ? priceText_(liveNow.priceAmount) : '';
    } catch (e) {
      // The first read stands.
    }
  }
  if (cents_(shown) !== cents_(requested)) {
    // Not sent again. A second write on top of an outcome we do not
    // understand is how one wrong number becomes two — as for stock.
    throw fail_('TS-PRC-11',
      'TikTok accepted the price change for ' + label + ' but its live listing shows ' + (shown || 'no price') +
      ' rather than ' + requested + '. Nothing further was sent. Check Seller Center before trying again.');
  }
  result.after = shown;

  var underReview = skuIn_(now.pending.skus, sku.id, '');
  if (underReview && cents_(underReview.priceAmount) !== cents_(requested)) {
    result.pending_price = true;
    warn_('TS-PRC-12', listingId + ': ' + label + ' is ' + requested + ' live, but the copy under review ' +
      'still shows ' + priceText_(underReview.priceAmount) + '. Pushes take the live price (pricedFromLive_).');
  }

  // Keep our record in step where we have one. A Seller Center variation has
  // no row, and its price still changed on TikTok.
  // As for stock: past this point the price is on TikTok, and our own record
  // failing must not report it as failed.
  try {
    var row = ourRowFor_(listSkus_(listingId), versions.pending ? versions.pending.skus : [], sku);
    if (row) markSkus_([{ sku_id: String(row.sku_id), price: requested }]);
  } catch (e) {
    warn_('TS-PRC-13', listingId + ': ' + label + ' is ' + requested + ' on TikTok, but our row could not be ' +
      'updated: ' + (e && e.message ? e.message : e));
  }

  logEvent_(user && user.name, 'set_price', String(listingId),
    label + ': ' + before + ' -> ' + requested + ' ' + CURRENCY, 'ok');
  noteShopActivity_(shopId);
  return result;
}

/**
 * A cost as the Log tab and the refusals say it: "S$4.20", "US$3.00",
 * "CN¥21.84", or "(none)". Two places always, whatever was typed.
 */
function costLabel_(cost, currency) {
  var raw = String(cost === undefined || cost === null ? '' : cost).trim();
  if (!raw || isNaN(Number(raw))) return '(none)';
  return COST_SYMBOLS[costCurrency_(currency)] + Number(raw).toFixed(2);
}

/**
 * One cost as a comparable key: '' for none, else whole cents and currency,
 * so "4.2" SGD and "4.20" SGD are one cost and 4.20 USD (or CNY) another. A cell
 * Sheets turned into the number 4.2 compares equal to the "4.20" typed.
 */
function costKey_(cost, currency) {
  var raw = String(cost === undefined || cost === null ? '' : cost).trim();
  if (!raw || isNaN(Number(raw))) return '';
  return Math.round(Number(raw) * 100) + ' ' + costCurrency_(currency);
}

/**
 * Set, change or clear the unit cost of a variation already listed (Brien,
 * 6 Dec: "sometimes we enter wrongly or we didn't know the cost when we were
 * listing ... if you wanna be careful we can log it").
 *
 * The cost is ours alone. It is never sent to TikTok, so this reads and writes
 * the SKUs tab and nothing else: no TikTok call, no allowance, no review.
 *
 * Absolute, like the price: the figure asked for, in the currency asked for,
 * stored exactly as a push stores it (costFields_: as typed, never converted).
 * Blank clears it. `expectedBefore` and `expectedCurrency` are the cost the
 * phone showed ('' for none); when they are sent and the record says something
 * else, nothing is written, because another phone's correction would be undone
 * by a figure worked out from an older screen. A repeat of a change that
 * landed is answered `unchanged` before that check, so a retried tap is
 * harmless: the same request twice is one change and one Log line.
 *
 * Every listed row of ours with this identifier on this listing is written,
 * not one. The Orders screen and the export read a variation's cost from one
 * row per identifier (costIndex_), and an older build could leave two listed
 * rows holding one identifier; writing only one could leave the other as the
 * row they read. Removed rows keep the cost they had. A row with no sku_id
 * cannot be written (markSkus_ finds rows by it): refused (TS-CST-06) when it
 * is the row Orders reads, else warned about (TS-CST-07) and left out.
 *
 * Nothing is snapshotted per order: Orders and the export multiply the cost on
 * record by the units sold each time they are asked (costIndex_), so a
 * correction applies to every order of the variation, past ones included, on
 * their next read. markSkus_ moves the SKUs version, which is in the Orders
 * summary's cache key, so that next read is not served from before it.
 */
function setVariationCost_(listingId, identifier, tiktokSkuId, cost, currency, expectedBefore, expectedCurrency, user) {
  // A cost that never arrived is not a request to clear it: blank is sent as ''.
  if (!listingId || (!identifier && !tiktokSkuId) || cost === undefined || cost === null) {
    throw fail_('TS-CST-01', 'A cost change needs a listing, a variation and a cost (blank to clear it). ' +
      'Nothing was changed.');
  }
  var raw = String(cost).trim();
  var cur = raw ? String(currency || 'SGD').trim().toUpperCase() : '';
  var problem = validateCost_(raw) || (raw && !COST_CURRENCIES[cur] ? COST_CURRENCY_PROBLEM : '');
  if (problem) throw fail_('TS-CST-02', 'Cost not saved: ' + problem + ' Nothing was changed.');

  var rows = listSkus_(listingId);
  var id = String(identifier || '');
  if (!id) {
    rows.forEach(function (r) {
      if (!id && String(r.status) === 'pushed' && String(r.tiktok_sku_id) === String(tiktokSkuId)) {
        id = String(r.identifier || '');
      }
    });
  }
  var label = id || String(tiktokSkuId);
  var mine = id ? rows.filter(function (r) {
    return String(r.identifier) === id && String(r.status) === 'pushed';
  }) : [];
  if (!mine.length) {
    throw fail_('TS-CST-03', label + ' has no record in this app on this listing (added in Seller Center, ' +
      'or removed), so there is no cost of ours to change. Nothing was changed.');
  }

  // The row Orders and the export read (costIndex_), and so the "before" in
  // the Log and the reply. Listed rows outrank removed ones, so it is in `mine`.
  var read = costRowIndex_(listingId, rows)[id];
  if (read && !String(read.sku_id || '')) {
    // markSkus_ finds a row by its sku_id. Without one, the row Orders reads
    // cannot be written, and writing the others would answer "done" while
    // Orders kept the old figure. Only a legacy or hand-edited row lacks one.
    throw fail_('TS-CST-06', 'The record of ' + label + ' that Orders reads has no sku_id in the SKUs tab, ' +
      'so the app cannot write it. Nothing was changed. Type the cost into that row of the SKUs tab instead.');
  }
  var current = costIndex_(listingId, rows)[id] || null;
  var beforeCost = current ? String(current.cost) : '';
  var beforeCurrency = current ? current.currency : '';
  var result = {
    identifier: label,
    before_cost: beforeCost,
    before_currency: beforeCurrency,
    cost: raw,
    cost_currency: cur
  };

  // Only rows with a sku_id can be written (markSkus_). The one Orders reads
  // has one (above); any other without one is an older duplicate nobody reads,
  // said once as a warning and not counted, so a correction that landed is
  // never refused again over a row it could not reach.
  var keyed = mine.filter(function (r) { return String(r.sku_id || ''); });
  if (keyed.length < mine.length) {
    warn_('TS-CST-07', label + ' on listing ' + listingId + ': ' + (mine.length - keyed.length) +
      ' listed record(s) with no sku_id keep their old cost. Orders does not read them.');
  }

  var want = costKey_(raw, cur);
  var settled = keyed.every(function (r) { return costKey_(r.cost, r.cost_currency) === want; });
  if (settled) {
    result.unchanged = true;
    return result;
  }

  if (!(expectedBefore === undefined || expectedBefore === null)) {
    // What the phone showed: the figure Orders reads, or, where an older build
    // left two listed rows of one identifier with different costs, the one on
    // the row the phone drew (the listing read sends each row's own). Only the
    // first would lock that row's sheet out for good.
    var shown = costKey_(expectedBefore, expectedCurrency);
    var known = shown === costKey_(beforeCost, beforeCurrency) || mine.some(function (r) {
      return costKey_(r.cost, r.cost_currency) === shown;
    });
    if (!known) {
      throw fail_('TS-CST-04',
        'The cost of ' + label + ' is now ' + costLabel_(beforeCost, beforeCurrency) + ', not the ' +
        costLabel_(expectedBefore, expectedCurrency) + ' shown; it was changed on another phone. ' +
        'Nothing was changed. Check it and set it again.');
    }
  }

  var updates = keyed.map(function (r) {
    return { sku_id: String(r.sku_id), cost: raw, cost_currency: cur };
  });
  var written = markSkus_(updates);
  var change = label + ' cost: ' + costLabel_(beforeCost, beforeCurrency) + ' -> ' + costLabel_(raw, cur);
  if (written < keyed.length) {
    // Read a moment ago under the same lock, so the Sheet moved underneath.
    // Logged with what did land, so the record and the Log never disagree
    // about a half-made change.
    logEvent_(user && user.name, 'set_cost', String(listingId),
      change + ' (' + written + ' of ' + keyed.length + ' records)', 'error');
    throw fail_('TS-CST-05', 'Only ' + written + ' of ' + keyed.length + ' records of ' + label +
      ' took the new cost. Refresh and check it before setting it again.');
  }

  logEvent_(user && user.name, 'set_cost', String(listingId), change, 'ok');
  return result;
}

/**
 * Hand out the next identifier for a listing, so two phones cannot pick the same one.
 *
 * Brien, 15 Sep: "how can we ensure that at least 2 phones can use the app
 * consecutively on one listing during an actual livestream?"
 *
 * Pushes were already safe — every write takes the script lock, so they
 * serialise and cannot corrupt each other. The gap was earlier and quieter:
 * each phone worked out the next number from what IT could see, so two phones
 * looking at a listing ending at B74 both showed B75, and both operators said
 * "B75" on air. TikTok would have taken both, and the purchase order would
 * have merged two different products into one row.
 *
 * It has to be settled BEFORE the number is spoken, not at push time. An
 * identifier that changes after somebody has said it and written it on the box
 * is worse than a collision, because nobody finds out.
 *
 * A Script Property counter rather than a row, because a reservation row would
 * have to be reconciled with the push path and a half-filled SKU row is its
 * own kind of mess. Seeded from the Sheet the first time a prefix is used, so
 * a listing mid-stream carries on from where it is rather than restarting.
 *
 * Abandoned reservations leave a gap in the numbering. That is the deliberate
 * trade: a gap is confusing for a second, a duplicate is wrong forever.
 */
function reserveIdentifier_(listingId, prefix, atLeast, count) {
  var want = String(prefix || 'A').trim().toUpperCase() || 'A';
  if (!listingId) throw fail_('TS-SEQ-01', 'An identifier has to be reserved against a listing.');

  var key = 'SEQ_' + String(listingId) + '_' + want;

  return withScriptLock_(20000, function () {
    var current = Number(prop_(key) || 0);

    // The highest of three: this counter, every number already in the Sheet,
    // and the next number the phone itself would have used. The Sheet was read
    // only on first use, so a number a phone gave out ON ITS OWN while it
    // could not reach this (no signal, a timeout) was never seen, and the
    // counter then handed the same number to the other phone: the second
    // product was swallowed as a "repeat" (audit, 29 Nov). The Sheet read is
    // cached, so doing it every time costs little.
    listSkus_(listingId).forEach(function (r) {
      var seq = seqOf_(String(r.identifier || ''), want);
      if (seq > current) current = seq;
    });
    var phone = Math.floor(Number(atLeast || 0));
    if (phone > 0 && phone <= 100000 && phone - 1 > current) current = phone - 1;

    var next = current + 1;
    // Bulk Add numbers a whole batch at once: the range is reserved together,
    // or the other phone could be given a number inside it (review, 29 Nov).
    var n = Math.floor(Number(count || 1));
    if (!(n >= 1)) n = 1;
    if (n > MAX_SKUS_PER_PRODUCT) n = MAX_SKUS_PER_PRODUCT;
    var last = next + n - 1;
    PropertiesService.getScriptProperties().setProperty(key, String(last));
    return { identifier: want + next, prefix: want, seq: next, last: last };
  });
}

/**
 * The number part of an identifier, if it belongs to this prefix.
 *
 * Whole-prefix match only: "B" must not claim "BX7", or switching prefix
 * mid-stream would drag the old series along with it.
 */
function seqOf_(identifier, prefix) {
  var id = String(identifier || '').trim().toUpperCase();
  var want = String(prefix || '').trim().toUpperCase();
  if (!id || !want || id.indexOf(want) !== 0) return 0;
  var rest = id.slice(want.length);
  if (!/^\d+$/.test(rest)) return 0;
  return Number(rest);
}

/**
 * Put a removed variation back on the listing.
 *
 * Brien's undo. The row still holds everything TikTok needs — identifier,
 * name, price, stock and the image uri it was listed with — so this is an
 * ordinary append built from a record rather than from a form.
 *
 * Deliberately NOT a reversal of the delete. TikTok has no undelete; the SKU
 * is gone and its id with it. This creates a new variation carrying the same
 * identifier, which is why it goes through the same duplicate guard as any
 * push: if somebody has reused that identifier in the meantime, it is refused
 * rather than making a second B74.
 *
 * The stock restored is the stock that was RECORDED, not what was left when it
 * was removed. Those differ once anything sold, and re-listing with the
 * original figure would put units back on sale that were already bought. So it
 * asks for the number, defaulting to what remains sellable, rather than
 * guessing.
 */
function restoreVariation_(listingId, identifier, stock, user) {
  var rows = listSkus_(listingId).filter(function (r) {
    return String(r.identifier) === String(identifier) && String(r.status) === 'removed';
  });
  var row = rows.sort(function (a, b) {
    return (isoOf_(b.removed_at) || isoOf_(b.created_at))
      .localeCompare(isoOf_(a.removed_at) || isoOf_(a.created_at));
  })[0];
  if (!row) throw fail_('TS-PRD-34', identifier + ' is not a removed variation on this listing.');

  var shopId = String(row.shop_id || '');
  var shop = shopById_(shopId);
  if (!shop) throw fail_('TS-PRD-35', 'Unknown shop on ' + identifier + ': ' + shopId);

  var want = Number(stock);
  if (!isFinite(want) || want <= 0) want = Number(row.stock || 0);
  checkStockTotal_(want);

  var imageUri = String(row.tiktok_image_uri || '');
  if (!imageUri) {
    throw fail_('TS-PRD-36', identifier + ' has no photo on record, and TikTok requires one on ' +
      'every variation. List it again from the app instead.');
  }

  // Both versions, for the same reason as a push: see pricedFromLive_.
  var versions = productVersions_(shopId, String(listingId));
  var snapshot = versions.pending;
  var addition = {
    identifier: String(row.identifier),
    // The stored variant name already carries the identifier, which
    // variantValueName_ would add a second time.
    variantName: strippedVariantName_(String(row.variant || ''), String(row.identifier)),
    price: String(row.price),
    stock: want,
    imageUri: imageUri,
    nameMax: valueNameMaxFor_(shopId)
  };

  var maxSkus = maxSkusForListing_(shopId, listingId);
  var carried = pendingToCarry_(listingId, snapshot, addition.identifier);
  var payload;
  try {
    payload = buildAppendPayload_(pricedFromLive_(snapshot, versions.buyable), addition, carried,
      { maxSkus: maxSkus });
  } catch (e) {
    // Was a bare Error, which reached the phone as TS-UNC-00.
    if (String(e.message) === 'LISTING_FULL') {
      throw listingFull_(String(listingId), snapshot.skus.length, carried.length, maxSkus);
    }
    throw e;
  }

  var edited = ttFetch_(shopId, 'post',
    '/product/202509/products/' + listingId + '/partial_edit', {}, payload);
  if (edited.code !== 0 && (skuCapLearned_(shopId, user, shop, String(listingId), edited, payload.skus.length) ||
      skuCapUnclear_(shopId, user, shop, String(listingId), edited, payload.skus.length))) {
    throw listingFull_(String(listingId), snapshot.skus.length, carried.length, payload.skus.length - 1);
  }
  if (edited.code !== 0) {
    throw fail_('TS-PRD-37', ttReason_(edited) || 'TikTok refused the restore.');
  }

  var skuId = '';
  ((edited.data && edited.data.skus) || []).forEach(function (s) {
    if (s.seller_sku === addition.identifier) skuId = s.id || '';
  });

  markSkus_([{
    sku_id: String(row.sku_id),
    status: 'pushed',
    error: '',
    removed_at: '',
    // A new SKU, so a new id — and the old confirmed_at described a variation
    // that no longer exists. Cleared, so the removal rule judges this one on
    // its own sighting rather than on its predecessor's.
    confirmed_at: '',
    tiktok_sku_id: String(skuId || ''),
    stock: want
  }]);

  logEvent_(user.name, 'restore_variation', shop.brand,
    identifier + ' back on ' + listingId + ' with ' + want + ' in stock', 'ok');
  noteShopActivity_(shopId);

  return {
    identifier: identifier,
    listing_id: String(listingId),
    stock: want,
    sku_id: String(skuId || ''),
    audit: 'pending'
  };
}


/** Sold, cancelled, unpaid and net sales across a listing's removed variations. */
function removedTotals_(variants) {
  var t = { sold: 0, cancelled: 0, unpaid: 0, sales: 0, sales_known: true };
  variants.forEach(function (v) {
    if (!v.removed) return;
    t.sold += Number(v.sold) || 0;
    t.cancelled += Number(v.cancelled) || 0;
    t.unpaid += Number(v.unpaid) || 0;
    if ((Number(v.sold) || 0) > 0) {
      if (typeof v.sales === 'number') t.sales += v.sales; else t.sales_known = false;
    }
  });
  t.sales = Math.round(t.sales * 100) / 100;
  return t;
}
