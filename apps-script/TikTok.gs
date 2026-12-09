/**
 * TikTok Shop integration.
 *
 * The signing algorithm and token handling follow the same shape as
 * Sheldon Delivery API, which has been running them in production. Two
 * independent implementations of this signer agreed step for step, which is
 * the best evidence available that it is right.
 *
 * Script Properties per shop, {P} being HZ | TM | PM:
 *   {P}_APP_KEY, {P}_APP_SECRET, {P}_SERVICE_ID   (set by hand once)
 *   {P}_ACCESS_TOKEN, {P}_ACCESS_EXPIRES,
 *   {P}_REFRESH_TOKEN, {P}_REFRESH_EXPIRES,
 *   {P}_SHOP_CIPHER                                (written by the callback)
 */

function ttCreds_(prefix) {
  var key = prop_(prefix + '_APP_KEY');
  var secret = prop_(prefix + '_APP_SECRET');
  if (!key || !secret) {
    throw fail_('TS-TT-01', 'No app credentials for ' + prefix +
      '. Add ' + prefix + '_APP_KEY and ' + prefix + '_APP_SECRET in Script Properties.');
  }
  return { key: key, secret: secret };
}

/**
 * Request signature.
 *
 * Sort the query minus sign/access_token, join as key+value with NO
 * separators, prefix the path, append the exact body string (skipped for
 * multipart), wrap in the app secret, HMAC-SHA256, lowercase hex.
 */
function ttSign_(path, query, bodyString, secret) {
  var keys = Object.keys(query).filter(function (k) {
    return k !== 'sign' && k !== 'access_token';
  }).sort();
  var input = path;
  keys.forEach(function (k) { input += k + query[k]; });
  if (bodyString) input += bodyString;
  var raw = Utilities.computeHmacSha256Signature(secret + input + secret, secret);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function ttQuery_(q) {
  return Object.keys(q).map(function (k) {
    return encodeURIComponent(k) + '=' + encodeURIComponent(q[k]);
  }).join('&');
}

/**
 * Consent URL for one shop.
 *
 * The service_id identifies the APP the seller is being asked to authorise, and
 * it is generated per app registration — so it is not interchangeable with the
 * one in Sheldon Delivery API. Reusing that one would send the seller to
 * authorise the delivery app, and TikTok would then redirect to the delivery
 * project's callback, not this one: the tokens would land in the wrong place
 * and this project would simply never receive them.
 *
 * Find it in Partner Center on the app's own page, alongside the App Key and
 * App Secret. If the label is not obvious, open the authorisation link Partner
 * Center generates for the app — the number after `service_id=` is it.
 */
function ttAuthorizeUrl(prefix) {
  requireOwnerRun_('ttAuthorizeUrl');
  return ttAuthorizeUrl_(prefix);
}

function ttAuthorizeUrl_(prefix) {
  var serviceId = prop_(prefix + '_SERVICE_ID');
  if (!serviceId) {
    throw fail_('TS-TT-02', 
      'Set ' + prefix + '_SERVICE_ID in Script Properties first.\n\n' +
      'It comes from THIS project\'s ' + prefix + ' app in TikTok Partner Center — ' +
      'next to the App Key and App Secret, or as the number after "service_id=" in ' +
      'the authorisation link Partner Center shows for that app.\n\n' +
      'Do NOT copy it from Sheldon Delivery API. That is a different app ' +
      'registration, and its callback points at the delivery project — the ' +
      'tokens would never arrive here.'
    );
  }
  return 'https://services.tiktokshop.com/open/authorize?service_id=' +
    encodeURIComponent(serviceId) + '&state=' + encodeURIComponent(prefix);
}

/**
 * Zero-argument wrappers, one per shop.
 *
 * The Apps Script editor's Run button cannot pass arguments, so calling
 * ttAuthorizeUrl('HZ') from the toolbar is not possible — you would have to
 * edit the source to change the shop, which is exactly the kind of fiddling
 * that gets done wrong at speed. Three named functions make the dropdown the
 * whole interface.
 *
 * Each logs a consent URL. Open it in a browser signed in to THAT shop's
 * TikTok account, ideally a private window per shop so the sessions do not
 * collide.
 */
function authorizeHOUZE() { requireOwnerRun_('authorizeHOUZE'); return logAuthorizeUrl_('HZ'); }
function authorizeTableMatters() { requireOwnerRun_('authorizeTableMatters'); return logAuthorizeUrl_('TM'); }
function authorizePaintingMatters() { requireOwnerRun_('authorizePaintingMatters'); return logAuthorizeUrl_('PM'); }

/**
 * Every shop that still needs authorising, in one run.
 *
 * Authorising is the one step in this whole setup that cannot be automated —
 * it is a consent screen that has to be approved while signed in as the shop.
 * So the least this can do is stop making someone run a different function per
 * shop, work out which ones are outstanding, and re-read the log each time.
 *
 * Shops already authorised are skipped rather than re-listed, because a
 * re-authorisation that was not wanted costs the tokens currently working.
 * Shops with no credentials are skipped too — Table Matters is deliberately
 * not set up, and printing a broken link for it every run trains people to
 * ignore the output.
 */
function authorizeAll() {
  requireOwnerRun_('authorizeAll');
  var lines = ['', 'SHOPS TO AUTHORISE', ''];
  var pending = 0;

  SHOPS.forEach(function (shop) {
    if (!prop_(shop.id + '_SERVICE_ID')) {
      lines.push('- ' + shop.brand + ': skipped, not set up yet');
      return;
    }
    if (prop_(shop.id + '_ACCESS_TOKEN')) {
      lines.push('- ' + shop.brand + ': already authorised, nothing to do');
      return;
    }
    pending++;
    lines.push('');
    lines.push('== ' + pending + '. ' + shop.brand + '  (' + shop.handle + ') ==');
    lines.push('Open this signed in as ' + shop.handle + ', in a PRIVATE window:');
    lines.push('');
    lines.push('   ' + ttAuthorizeUrl_(shop.id));
    lines.push('');
  });

  lines.push('');
  if (pending === 0) {
    lines.push('Nothing to authorise. Run checkSetup to confirm the rest.');
  } else {
    // Printed here rather than only in checkSetup, because this is the moment
    // it matters. TikTok redirects to whatever Partner Center has registered,
    // and a stale deployment id there fails as a Google Drive page reading
    // "Sorry, unable to open the file at present" — which names nothing that
    // would lead you back to this setting.
    try {
      var execUrl = ScriptApp.getService().getUrl();
      if (execUrl) {
        lines.push('BEFORE YOU CLICK: each app\'s Redirect URL in Partner Center');
        lines.push('must be EXACTLY this, or approving lands on a Google Drive error:');
        lines.push('');
        lines.push('   ' + execUrl);
        lines.push('');
      }
    } catch (e) { /* not deployed yet; checkSetup reports that properly */ }

    lines.push(pending + ' shop(s) to go.');
    lines.push('A private window per shop, or the second sign-in reuses the first.');
    lines.push('After approving, TikTok returns you to this script and stores the');
    lines.push('tokens. Then run checkSetup.');
  }

  var out = lines.join('\n');
  Logger.log(out);
  return out;
}

function logAuthorizeUrl_(prefix) {
  var shop = shopById_(prefix);
  var url = ttAuthorizeUrl_(prefix);
  Logger.log(
    'Authorise ' + (shop ? shop.brand : prefix) + ' (' + prefix + ')\n\n' + url +
    '\n\nOpen that while signed in to ' + (shop ? shop.handle : 'the right shop') +
    '. A private window avoids clashing with another shop\'s session.'
  );
  return url;
}

/**
 * The OAuth callback. `state` carries which shop began the flow — with three
 * shops, guessing would file one brand's tokens against another.
 */
function ttHandleAuthCallback_(e) {
  var code = e.parameter.code;
  var prefix = String(e.parameter.state || '').toUpperCase();
  if (!shopById_(prefix)) {
    return HtmlService.createHtmlOutput('<p>Unknown shop in callback state.</p>');
  }
  try {
    var c = ttCreds_(prefix);
    var url = TT_AUTH_HOST + '/api/v2/token/get?' + ttQuery_({
      app_key: c.key, app_secret: c.secret, auth_code: code,
      // Not the OAuth-standard 'authorization_code'. TikTok deviates here and
      // the standard spelling fails.
      grant_type: 'authorized_code'
    });
    var body = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText() || '{}');
    if (body.code !== 0) throw fail_('TS-TT-03', ttReason_(body) || 'token exchange failed');

    var d = body.data;
    var set = {};
    set[prefix + '_ACCESS_TOKEN'] = d.access_token;
    set[prefix + '_ACCESS_EXPIRES'] = String(d.access_token_expire_in || 0);
    set[prefix + '_REFRESH_TOKEN'] = d.refresh_token;
    set[prefix + '_REFRESH_EXPIRES'] = String(d.refresh_token_expire_in || 0);
    setProps_(set);
    // Which API permissions this token carries, logged only when they change.
    ttNoteScopes_(prefix, d);

    // Ask TikTok which shops the token covers, and keep the cipher. Never
    // hardcode it — the docs say so explicitly.
    var shops = ttAuthorizedShops_(prefix, d.access_token);
    if (shops.code === 0 && shops.data && shops.data.shops && shops.data.shops.length) {
      var s = {};
      s[prefix + '_SHOP_CIPHER'] = shops.data.shops[0].cipher;
      s[prefix + '_SHOP_ID'] = shops.data.shops[0].id;
      setProps_(s);
    }

    logEvent_('system', 'tiktok_authorised', shopById_(prefix).brand, prefix, 'ok');
    return HtmlService.createHtmlOutput(
      '<p>' + shopById_(prefix).brand + ' connected. You can close this window.</p>'
    );
  } catch (err) {
    logEvent_('system', 'tiktok_authorise_failed', prefix, String(err), 'error');
    // Escaped: the message can carry TikTok's text, and this page is served by
    // the anonymous web app, where injected script could reach google.script.run.
    return HtmlService.createHtmlOutput('<p>Could not connect: ' +
      String(err).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }) + '</p>');
  }
}

/** Refresh, storing BOTH tokens — TikTok issues a new refresh token too. */
function ttRefresh_(prefix) {
  return ttRefreshData_(prefix).access_token;
}

/**
 * The refresh itself, returning TikTok's `data` (tokens included, so it never
 * leaves this file's callers' hands and is never logged). Separate so the
 * one-off scope check (OneOff.gs, kind 'scopeCheck') can read granted_scopes
 * from a forced refresh.
 */
function ttRefreshData_(prefix) {
  var c = ttCreds_(prefix);
  var rt = prop_(prefix + '_REFRESH_TOKEN');
  if (!rt) throw fail_('TS-TT-04', prefix + ' is not authorised yet.');
  var url = TT_AUTH_HOST + '/api/v2/token/refresh?' + ttQuery_({
    app_key: c.key, app_secret: c.secret, refresh_token: rt, grant_type: 'refresh_token'
  });
  var body = JSON.parse(UrlFetchApp.fetch(url, { muteHttpExceptions: true }).getContentText() || '{}');
  if (body.code !== 0) throw fail_('TS-TT-05', prefix + ' refresh failed: ' + ttReason_(body));
  var d = body.data, set = {};
  set[prefix + '_ACCESS_TOKEN'] = d.access_token;
  set[prefix + '_ACCESS_EXPIRES'] = String(d.access_token_expire_in || 0);
  if (d.refresh_token) {
    set[prefix + '_REFRESH_TOKEN'] = d.refresh_token;
    set[prefix + '_REFRESH_EXPIRES'] = String(d.refresh_token_expire_in || 0);
  }
  setProps_(set);
  ttNoteScopes_(prefix, d);
  return d;
}

/**
 * The API permissions (scopes) a token answer says it carries.
 *
 * TikTok Shop's /api/v2/token/get and /api/v2/token/refresh return them in
 * `data.granted_scopes`, an array of names such as "seller.product.basic".
 * Sorted and de-duplicated, so the same set always reads the same. null when
 * TikTok sent none, which is not the same as an empty set.
 */
function ttScopesOf_(d) {
  var raw = d ? d.granted_scopes : null;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') raw = raw.split(/[\s,]+/);
  if (!Array.isArray(raw)) return null;
  var seen = {};
  return raw.map(function (x) { return String(x || '').trim(); })
    .filter(function (x) { if (!x || seen[x]) return false; seen[x] = true; return true; })
    .sort();
}

/**
 * One Log line per shop when its scopes change (Brien, 9 Dec: he turned on
 * every API feature in Partner Center and asked whether we can see them).
 *
 *   actor 'system', action 'scopes', shop {P}, detail "<n> scopes: a,b,c",
 *   result 'changed'
 *
 * Compared against the last set seen: a CacheService key first, then (on a
 * cache miss) the newest 'scopes' row for that shop in the Log tab's tail. No
 * Script Property: the owner keeps those few. Only scope NAMES are written,
 * never a token, secret or app key. Never throws: a token refresh must not
 * fail over a log line.
 */
var SCOPES_LOG_TAIL = 500;

function ttNoteScopes_(prefix, d) {
  try {
    var scopes = ttScopesOf_(d);
    if (!scopes) return false;
    var joined = scopes.join(',');
    var key = 'TT_SCOPES_' + prefix;
    var cache = null, last = null;
    try { cache = CacheService.getScriptCache(); last = cache.get(key); } catch (e) { cache = null; }
    if (last === null || last === undefined) last = lastLoggedScopes_(prefix);
    var changed = last !== joined;
    if (changed) logEvent_('system', 'scopes', prefix, scopes.length + ' scopes: ' + joined, 'changed', 20000);
    try { if (cache) cache.put(key, joined, 21600); } catch (e) { /* only a shortcut */ }
    return changed;
  } catch (e) {
    return false;
  }
}

/** The scope list in the newest 'scopes' Log row for a shop, or null. */
function lastLoggedScopes_(prefix) {
  try {
    var sh = sheet_(TAB_LOG);
    var last = sh.getLastRow();
    if (last < 2) return null;
    var n = Math.min(SCOPES_LOG_TAIL, last - 1);
    var rows = sh.getRange(last - n + 1, 1, n, 6).getValues();
    for (var i = rows.length - 1; i >= 0; i--) {
      var r = rows[i] || [];
      if (r[2] === 'scopes' && String(r[3]) === prefix) {
        var m = String(r[4] || '').match(/^\d+ scopes: (.*)$/);
        if (m) return m[1];
      }
    }
  } catch (e) { /* unreadable: treated as never logged */ }
  return null;
}

/** A live access token, refreshed inside 24h of expiry. */
function ttToken_(prefix) {
  var tok = prop_(prefix + '_ACCESS_TOKEN');
  var exp = Number(prop_(prefix + '_ACCESS_EXPIRES') || 0);
  if (!tok) throw fail_('TS-TT-06', shopById_(prefix).brand + ' is not connected to TikTok yet.');
  // Refresh early: discovering an expired token mid-livestream is the
  // expensive case.
  if (exp && exp - Math.floor(Date.now() / 1000) < 86400) return ttRefresh_(prefix);
  return tok;
}

/** Signed call. `payload` is an object (JSON) or a Blob (multipart). */
/**
 * Paths that must NOT carry `shop_cipher`.
 *
 * Almost every call needs the cipher — it is how a request says which shop it
 * is for. Image upload does not: an image is not owned by a shop until a
 * product references it, and sending the cipher anyway is a hard rejection,
 * not something ignored:
 *
 *   "Unexpected identifier. The 'shop_cipher' query parameter is not
 *    required for this request."
 *
 * Which reads like a bug in the payload rather than one extra query
 * parameter. Kept as a list here rather than a flag at the call site, because
 * the rule belongs to the endpoint, not to whoever happens to be calling it.
 */
// The two seller reads are account-level, not shop-level; only the one-off
// scope check (OneOff.gs, kind 'scopeCheck') calls them.
var PATHS_WITHOUT_CIPHER = ['/product/202309/images/upload',
  '/seller/202309/shops', '/seller/202309/permissions'];

function cipherAllowed_(path) {
  for (var i = 0; i < PATHS_WITHOUT_CIPHER.length; i++) {
    if (path === PATHS_WITHOUT_CIPHER[i]) return false;
  }
  return true;
}

/**
 * A signed TikTok request, built but not sent.
 *
 * This is the body of what `ttFetch_` always did, moved rather than rewritten:
 * the same query, the same stringify-once-then-sign, the same headers. It is
 * separate only so several requests can be sent in ONE round trip by
 * `ttFetchAll_` — a push used to make its TikTok calls one after another even
 * where none depended on the others.
 */
function ttRequest_(prefix, method, path, extraQuery, payload) {
  var c = ttCreds_(prefix);
  var token = ttToken_(prefix);
  var cipher = prop_(prefix + '_SHOP_CIPHER');

  var query = { app_key: c.key, timestamp: String(Math.floor(Date.now() / 1000)) };
  if (cipher && cipherAllowed_(path)) query.shop_cipher = cipher;
  Object.keys(extraQuery || {}).forEach(function (k) { query[k] = extraQuery[k]; });

  var isBlob = payload && typeof payload.getBytes === 'function';
  // Stringified ONCE, and that exact string is both signed and sent.
  var bodyString = (payload && !isBlob) ? JSON.stringify(payload) : '';
  query.sign = ttSign_(path, query, bodyString, c.secret);

  var opts = { method: method, muteHttpExceptions: true,
               headers: { 'x-tts-access-token': token } };
  if (isBlob) {
    opts.payload = { data: payload };  // multipart; body is not signed
  } else if (bodyString) {
    opts.contentType = 'application/json';
    opts.payload = bodyString;
  }

  return { url: TT_HOST + path + '?' + ttQuery_(query), opts: opts };
}

/** Throttled: HTTP 429 or business code 36009002. */
function ttThrottled_(res, parsed) {
  return res.getResponseCode() === 429 || parsed.code === 36009002;
}

/**
 * An answer that says "not now" rather than "no": a server error behind
 * TikTok's gateway (HTTP 5xx), no JSON at all (code -1, an HTML error page or
 * an empty body), or throttling that outlasted ttFetch_'s one backoff (HTTP
 * 429 or 36009002).
 *
 * Asked of a PARSED answer, so it works on what ttFetch_ and ttFetchAll_
 * return; the HTTP status rides on it out of sight (see ttParse_). A refusal
 * with a real TikTok code — a title, a warehouse, a duplicate value — is a
 * decision and is never transient: resending it is refused identically and
 * costs part of the shop's daily allowance.
 *
 * Why it matters (India, 2-8 Dec): Bulk Add queues dozens of pushes back to
 * back, and one bad minute at TikTok's gateway used to park every one of
 * them as "refused" for a person to retry by hand mid-broadcast.
 */
function ttTransient_(r) {
  if (!r) return true;
  var status = Number(r.httpStatus) || 0;
  return r.code === -1 || status >= 500 || status === 429 || r.code === 36009002;
}

function ttFetch_(prefix, method, path, extraQuery, payload) {
  var req = ttRequest_(prefix, method, path, extraQuery, payload);
  var res = UrlFetchApp.fetch(req.url, req.opts);
  var parsed = ttParse_(res);

  // Throttling is HTTP 429 or business code 36009002. At three shops we sit
  // near one write per second, so one backoff is worth it.
  if (ttThrottled_(res, parsed)) {
    Utilities.sleep(5000);
    parsed = ttParse_(UrlFetchApp.fetch(req.url, req.opts));
  }
  return parsed;
}

/**
 * Several independent TikTok calls, sent at once.
 *
 * A push made its calls strictly in sequence — upload the image, THEN read
 * the product, THEN edit it — although the first two need nothing from each
 * other. `UrlFetchApp.fetchAll` sends a batch in parallel and returns when all
 * have answered, so two independent calls cost one round trip instead of two.
 *
 * Only for calls that truly do not depend on one another. Each answer is
 * parsed exactly as `ttFetch_` would, and a throttled one is retried once on
 * its own, as `ttFetch_` does. Returns the parsed answers in request order.
 */
function ttFetchAll_(requests) {
  var batch = requests.map(function (r) {
    var one = { url: r.url };
    Object.keys(r.opts).forEach(function (k) { one[k] = r.opts[k]; });
    return one;
  });
  var responses = UrlFetchApp.fetchAll(batch);
  return responses.map(function (res, i) {
    var parsed = ttParse_(res);
    if (ttThrottled_(res, parsed)) {
      Utilities.sleep(5000);
      parsed = ttParse_(UrlFetchApp.fetch(requests[i].url, requests[i].opts));
    }
    return parsed;
  });
}

function ttParse_(res) {
  var txt = res.getContentText() || '';
  var parsed;
  try { parsed = JSON.parse(txt); }
  catch (e) { parsed = { code: -1, message: 'Non-JSON response: ' + txt.slice(0, 200) }; }
  // The HTTP status rides along, out of sight of anything that compares or
  // prints the reply: a write that got a 502 or 504 may still have been
  // applied, and the caller has to be able to tell that from a refusal.
  if (parsed && typeof parsed === 'object') {
    try {
      var status = typeof res.getResponseCode === 'function' ? res.getResponseCode() : 0;
      Object.defineProperty(parsed, 'httpStatus', { value: status, enumerable: false });
    } catch (e) { /* a frozen or odd value: without the status, nothing changes */ }
  }
  return parsed;
}

/**
 * The shop's own products, newest first.
 *
 * So a stream can be picked from a list rather than by pasting a TikTok
 * listing id. The id is a nineteen-digit number that has to be found in Seller
 * Center and carried across by hand, which on a factory floor is a transcription
 * error waiting to happen — and the app already holds credentials that can just
 * ask.
 *
 * ACTIVATE and its siblings only: a draft or a deleted product is not something
 * a livestream can add variations to, and offering one is offering a dead end.
 */
function ttSearchProducts_(prefix, pageToken, status) {
  var query = { page_size: '50' };
  if (pageToken) query.page_token = pageToken;

  // `status`: ACTIVATE unless a caller asks for another (the one-off product
  // finder, OneOff.gs, also looks at listings that are not live).
  var r = ttFetch_(prefix, 'post', '/product/202502/products/search', query, {
    status: status || 'ACTIVATE'
  });
  if (r.code !== 0) throw fail_('TS-TT-07', ttReason_(r) || 'Could not read products from TikTok.');

  var data = r.data || {};
  var maxSkus = maxSkusFor_(prefix);
  var products = (data.products || []).map(function (p) {
    // A product carries its variation count in its skus array; showing it is
    // what tells someone at a glance whether a listing is nearly full.
    var skus = p.skus || [];
    return {
      listing_id: String(p.id),
      product_name: p.title || '',
      sku_count: skus.length,
      // This shop's cap (150 tried, or learned), so "full" is judged against it.
      max_skus: maxSkus,
      status: p.status || '',
      image: (p.main_images && p.main_images[0] && p.main_images[0].thumb_urls &&
              p.main_images[0].thumb_urls[0]) || ''
    };
  });
  return { products: products, next_page_token: data.next_page_token || '' };
}

function ttAuthorizedShops_(prefix, accessToken) {
  var c = ttCreds_(prefix);
  var path = '/authorization/202309/shops';
  var query = { app_key: c.key, timestamp: String(Math.floor(Date.now() / 1000)) };
  query.sign = ttSign_(path, query, '', c.secret);
  return ttParse_(UrlFetchApp.fetch(TT_HOST + path + '?' + ttQuery_(query), {
    method: 'get', muteHttpExceptions: true,
    headers: { 'x-tts-access-token': accessToken }
  }));
}

/** Check every shop answers. Run by hand after setting up credentials. */
/**
 * Print the raw Get Product response for the first listing on record.
 *
 * Here because the field names for review state were written from
 * documentation that cannot be read from a script — the reference site is a
 * JavaScript application — and a status display built on guessed field names
 * would show "unknown" forever without ever erroring. One run against a real
 * listing settles it.
 *
 * Read-only. Prints the response, changes nothing.
 */
function inspectProduct() {
  requireOwnerRun_('inspectProduct');
  var listings = readAll_(TAB_LISTINGS);
  if (!listings.length) {
    Logger.log('No listings on record yet. Add one in the app first.');
    return;
  }
  var row = listings[listings.length - 1];
  var shopId = String(row.shop_id);
  var productId = String(row.listing_id);

  Logger.log('Shop: ' + shopId + '   Product: ' + productId);

  var r = ttFetch_(shopId, 'get', '/product/202309/products/' + productId,
    { category_version: CATEGORY_VERSION }, null);

  if (r.code !== 0) {
    Logger.log('TikTok refused: ' + ttReason_(r));
    return;
  }

  var d = r.data || {};
  Logger.log('--- the fields the status display depends on ---');
  Logger.log('status              = ' + JSON.stringify(d.status));
  Logger.log('audit               = ' + JSON.stringify(d.audit));
  Logger.log('audit_failed_reasons= ' + JSON.stringify(d.audit_failed_reasons));
  Logger.log('top-level keys      = ' + Object.keys(d).join(', '));

  var sku = (d.skus || [])[0];
  if (sku) {
    Logger.log('--- first sku ---');
    Logger.log('sku keys            = ' + Object.keys(sku).join(', '));
    Logger.log('inventory           = ' + JSON.stringify(sku.inventory));
    Logger.log('seller_sku          = ' + JSON.stringify(sku.seller_sku));
  }
  return 'Logged. Paste the log to Brien.';
}

function ttSelfTest() {
  requireOwnerRun_('ttSelfTest');
  var out = [];
  SHOPS.forEach(function (s) {
    try {
      var r = ttAuthorizedShops_(s.id, ttToken_(s.id));
      out.push(s.brand + ': ' + (r.code === 0 ? 'OK' : 'code ' + r.code + ' ' + r.message));
    } catch (e) {
      out.push(s.brand + ': ' + e.message);
    }
  });
  var report = out.join('\n');
  Logger.log(report);
  return report;
}
