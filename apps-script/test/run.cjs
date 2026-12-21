/**
 * Tests for the Apps Script backend.
 *
 * Run with:  node apps-script/test/run.cjs
 *
 * The .cjs extension is required: package.json sets "type": "module" for the
 * frontend, and Apps Script code is plain scripts, not ES modules.
 *
 * Apps Script has no test runner and its editor cannot be driven from here, so
 * the pure logic is loaded into plain node instead. That covers the parts where
 * a mistake is expensive and invisible: the payload that edits a live TikTok
 * listing, the rules that decide whether a title is accepted, and the lock that
 * stops two writes interleaving.
 *
 * What this deliberately does NOT cover: anything that calls SpreadsheetApp,
 * DriveApp, UrlFetchApp or LockService for real. Those are stubbed. This proves
 * the logic, not the integration.
 *
 * The variant assertions mirror netlify/lib/tiktok-variants.test.ts case for
 * case, because the two backends must not drift — the same livestream can be
 * served by either.
 */
const fs = require('fs')
const path = require('path')
const os = require('os')

const DIR = path.join(__dirname, '..')
const FILES = ['Config.gs', 'Errors.gs', 'Lock.gs', 'Sheet.gs', 'Export.gs', 'Factories.gs', 'FactoryTrips.gs', 'Product.gs', 'Auth.gs', 'TikTok.gs', 'Orders.gs', 'AutoDeploy.gs', 'WordPad.gs', 'OneOff.gs', 'Sister.gs', 'Rates.gs', 'Api.gs']

const src = FILES.map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n')

// Apps Script globals. Stubbed only as far as the loaded functions touch them;
// a test that needs more should stub more rather than reach for the real thing.
const lockState = { held: false, refused: false, acquisitions: 0, waits: [] }
const cacheState = { store: {} }
const stubs = `
  var SpreadsheetApp = { flush: function () {} };
  var PropertiesService = { getScriptProperties: function () {
    return {
      getProperty: function (k) {
        if (AUTH_STATE.getThrows && AUTH_STATE.getThrows[k]) { AUTH_STATE.getThrows[k]--; throw new Error('Service unavailable') }
        return AUTH_STATE.props[k]
      },
      setProperty: function (k, v) { AUTH_STATE.props[k] = v },
      setProperties: function () {},
      // A copy, as the real one is: a snapshot does not follow later writes,
      // which is exactly what the background sync relies on and must be
      // tested against.
      getProperties: function () { return Object.assign({}, AUTH_STATE.props) },
      deleteProperty: function (k) { delete AUTH_STATE.props[k] }
    }
  } };
  var Utilities = {
    getUuid: function () { return 'uuid' },
    // A backoff must not actually wait in a test.
    sleep: function () {},
    newBlob: function (bytes) {
      var buf = Buffer.from(Array.isArray(bytes) ? bytes.map(function (b) { return b & 0xff }) : String(bytes))
      return { getBytes: function () { return Array.from(buf) }, getDataAsString: function () { return buf.toString('utf8') } }
    },
    // Signed bytes, as Apps Script returns them.
    base64Decode: function (text) {
      return Array.from(Buffer.from(String(text || ''), 'base64')).map(function (b) { return b > 127 ? b - 256 : b })
    },
    // Web-safe base64 as Apps Script does it: the string overload encodes UTF-8,
    // decode returns signed bytes.
    base64EncodeWebSafe: function (text) { return Buffer.from(String(text), 'utf8').toString('base64url') },
    base64DecodeWebSafe: function (text) {
      return Array.from(Buffer.from(String(text), 'base64url')).map(function (b) { return b > 127 ? b - 256 : b })
    },
    // Only the SGT pattern this code uses, and computed rather than faked, so
    // an off-by-one hour in the real formatter would not slip past.
    formatDate: function (date, tz, pattern) {
      if (tz !== 'Asia/Singapore') throw new Error('unexpected timezone: ' + tz)
      var sgt = new Date(date.getTime() + 8 * 3600 * 1000)
      var p = function (n) { return String(n).padStart(2, '0') }
      var y = sgt.getUTCFullYear()
      var mo = p(sgt.getUTCMonth() + 1)
      var d = p(sgt.getUTCDate())
      var h = p(sgt.getUTCHours())
      var mi = p(sgt.getUTCMinutes())
      if (pattern === 'yyyy-MM-dd') return y + '-' + mo + '-' + d
      if (pattern === 'yyyy-MM-dd HHmm') return y + '-' + mo + '-' + d + ' ' + h + mi
      if (pattern === 'yyyy-MM-dd HH:mm') return y + '-' + mo + '-' + d + ' ' + h + ':' + mi
      // The background sync's creation-time fallback builds its window with it.
      if (pattern === 'HH:mm') return h + ':' + mi
      // savePhoto_'s file name. Missing, every Drive save in a test failed
      // into savePhotoOptional_'s fallback, so none ever reached createFile.
      if (pattern === 'HHmm') return h + mi
      // The Log tab's timestamp. Missing, it made logEvent_ throw before it
      // reached its write in EVERY test — so nothing on that path was tested.
      if (pattern === 'yyyy-MM-dd HH:mm:ss') {
        return y + '-' + mo + '-' + d + ' ' + h + ':' + mi + ':' + p(sgt.getUTCSeconds())
      }
      throw new Error('unexpected pattern: ' + pattern)
    },
    // Apps Script returns a byte array of SIGNED bytes, which is why ttSign_
    // masks with 0xff before hexing. Reproduced faithfully, or the test would
    // pass against a shape the real runtime never produces.
    // Signed bytes, as Apps Script returns them; the self-deploy hashes the
    // bundle's bytes with it and must match hashlib in build-single-file.py.
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    Charset: { UTF_8: 'UTF_8' },
    // The string form takes a charset, as the real one does; only UTF-8 here.
    computeDigest: function (alg, bytes, charset) {
      if (alg !== 'SHA_256') throw new Error('unexpected digest: ' + alg)
      if (typeof bytes === 'string' && charset !== 'UTF_8') throw new Error('a string digest without UTF_8')
      var buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes.map(function (b) { return b & 0xff }))
      return Array.prototype.slice.call(NODE_CRYPTO.createHash('sha256').update(buf).digest())
        .map(function (b) { return b > 127 ? b - 256 : b })
    },
    // Strings (UTF-8) or Byte[]. A Byte[] must be SIGNED, as Java's byte is:
    // a 200 passed where -56 belongs is refused here, not silently masked.
    computeHmacSha256Signature: function (value, key) {
      var bytesOf = function (x) {
        if (typeof x === 'string') return Buffer.from(x, 'utf8')
        for (var i = 0; i < x.length; i++) if (!(x[i] >= -128 && x[i] <= 127) || x[i] !== Math.floor(x[i])) throw new Error('not a signed byte at ' + i + ': ' + x[i])
        return Buffer.from(x.map(function (b) { return b & 0xff }))
      }
      var mac = NODE_CRYPTO.createHmac('sha256', bytesOf(key)).update(bytesOf(value)).digest()
      return Array.prototype.slice.call(mac).map(function (b) {
        return b > 127 ? b - 256 : b
      })
    }
  };
  var DriveApp = {}, Session = {};
  // The order sync's own trigger exists, so syncRecentOrders({ triggerUid:
  // 'sync-trigger' }) is the trigger calling (isTriggerRun_ checks the uid).
  var ScriptApp = {
    getOAuthToken: function () { return 'oauth-token' },
    getProjectTriggers: function () {
      return [{ getHandlerFunction: function () { return 'syncRecentOrders' }, getUniqueId: function () { return 'sync-trigger' } }]
    }
  };
  // Just enough for route_ to answer: the JSON it would have sent.
  var ContentService = {
    MimeType: { JSON: 'json' },
    createTextOutput: function (t) { return { text: t, setMimeType: function () { return this } } }
  };
  // A cache with the shapes the real one has: getAll/putAll, and the ability
  // for a test to evict a chunk, which is the case that must read as a miss.
  var CacheService = { getScriptCache: function () {
    return {
      get: function (k) { return CACHE_STATE.store[k] === undefined ? null : CACHE_STATE.store[k] },
      getAll: function (keys) {
        var out = {};
        keys.forEach(function (k) { if (CACHE_STATE.store[k] !== undefined) out[k] = CACHE_STATE.store[k] });
        return out;
      },
      put: function (k, v, ttl) {
        if (CACHE_STATE.failPut && CACHE_STATE.failPut(k)) throw new Error('Argument too large: value');
        CACHE_STATE.store[k] = v; (CACHE_STATE.ttl = CACHE_STATE.ttl || {})[k] = ttl
      },
      putAll: function (map) { Object.keys(map).forEach(function (k) { CACHE_STATE.store[k] = map[k] }) },
      remove: function (k) { delete CACHE_STATE.store[k] }
    }
  } };
  var UrlFetchApp = { fetch: function () {
    if (AUTH_STATE.throws) throw new Error('network');
    return {
      getResponseCode: function () { return AUTH_STATE.status },
      getContentText: function () { return AUTH_STATE.bodyText }
    }
  } };
  var LockService = { getScriptLock: function () {
    return {
      tryLock: function (ms) {
        LOCK_STATE.waits.push(ms)
        LOCK_STATE.acquisitions++
        if (LOCK_STATE.refused) return false
        LOCK_STATE.held = true
        return true
      },
      waitLock: function () { LOCK_STATE.held = true },
      releaseLock: function () { LOCK_STATE.held = false }
    }
  } };
`
const sandbox = stubs + src + `
  module.exports = {
    variantValueName_, buildAppendPayload_, buildPayload_, validateTitle_,
    validateVariantName_, continuationTitle_,
    withScriptLock_, withScriptLockOptional_, holdsScriptLock_,
    verifyIdToken_, shortClient_, prop_, SHOPS,
    cipherAllowed_, PATHS_WITHOUT_CIPHER, ttSign_,
    sgtEpoch_, summariseItems_, listingOrders_, buildAppendPayload_, buildRemovePayload_,
    googleClientId_, DEFAULT_GOOGLE_CLIENT_ID,
    relayoutRows_, exportFilename_, fileSafe_, driveFileId_, PHOTO_PX, listingUrl_, listingLinkFormula_,
    signSession_, readSession_, issueSession_, verifySession_, SESSION_TTL_MS,
    imageDims_, sheetsImageFit_, fail_, codeOf_, ttReason_, SHEETS_IMAGE_MAX_PIXELS,
    photoCandidates_, PHOTO_FETCH_PX, identifierFromVariation_, describeResolution_,
    MAX_SKUS_PER_PRODUCT, VALUE_NAME_MAX, VARIANT_ATTRIBUTE_NAME,
    normaliseRole_, canList_, isAdmin_, ROLE_ADMIN, ROLE_LISTER, ROLE_PENDING, ROLE_BLOCKED,
    skuImageUrl_, ttProductFrom_,
    groupVariationSales_, salesIndex_, salesFor_, UNSOLD_STATUSES,
    withVariantImages_, touchLastSeen_, LAST_SEEN_TTL_S,
    findUser_, usersForAuth_, invalidateUsersCache_, USERS_CACHE_TTL_S, usersVersion_,
    setRole_, resolveUser_, registerOnce_, tabChanged_, usersAll_, route_, isAdminNow_,
    __sheetReal: sheet_, __spreadsheetApp: SpreadsheetApp,
    __setPhotosRoot: function (id) { PHOTOS_FOLDER_ID = id },
    emptyTally_, addLine_, addTally_, roundTally_, withLegacyNames_,
    tallyColumns_, tallyHeader_, tallyValues_, netExplainer_, TALLY_COLUMNS,
    summaryHeader_, summaryRow_, summaryTotalRow_, summaryOrderCount_,
    itemHeader_, itemRow_, itemTotalRow_, unitPriceOf_, summaryHeadRows_,
    costIndex_, costTotal_, listingCost_, applyCosts_, summaryCostCurrencies_,
    currentIdentifiers_, withCurrentIdentifier_,
    SUMMARY_COST_CURRENCIES, SUMMARY_UNCOSTED_LABEL, COST_CURRENCIES, COST_CURRENCY_PROBLEM, costFields_, validateCost_, setListingHidden_, addListing_,
    setListingsHidden_, listingIdList_, listingStockFigures_, LOW_STOCK_AT, HIDE_BATCH_MAX,
    ensureHeaders_, widenGrid_, __resetHeadersChecked: function () { HEADERS_CHECKED_ = {} },
    reserveIdentifier_,
    listingTopRows_, safeName_,
    lineStatusMeaning_, LINE_STATUS_MEANING,
    returnStatusMeaning_, RETURN_STATUS_MEANING, returnRows_, refundIndex_,
    SYNC_EVERY_MINUTES, SYNC_ALLOWED_MINUTES,
    checkStockTotal_, skuForStock_, seqOf_,
    skuRowUpdates_, REMOVAL_GRACE_MS, pendingToCarry_,
    pairRows_: typeof pairRows_ === 'function' ? pairRows_ : undefined, ourRowFor_,
    readAll_, invalidateRead_, appendRows_, markSkus_, resolveSellerSkus_, replaceByKey_, isoOf_,
    listSkus_, listSkusFromSheet_, bumpSkuVersion_, skuVersion_,
    variationState_, bySellerSku_, shopsToSync_, SYNC_ACTIVE_HOURS, changedSince_,
    lastListedAt_, recordSku_, syncRecentOrders, syncRecentOrdersOnce_,
    variationSalesCached_, SALES_CACHE_TTL_S,
    // Guarded like ttFetchAll_ below, so the suite still LOADS against the
    // code before the sync rework and each test that needs these fails on its
    // own \u2014 which is how every one of them was seen to go red first.
    syncEveryMinutes_: typeof syncEveryMinutes_ === 'function' ? syncEveryMinutes_ : undefined,
    noteShopActivity_: typeof noteShopActivity_ === 'function' ? noteShopActivity_ : undefined,
    dropUnchanged_: typeof dropUnchanged_ === 'function' ? dropUnchanged_ : undefined,
    rememberSeen_: typeof rememberSeen_ === 'function' ? rememberSeen_ : undefined,
    seenText_: typeof seenText_ === 'function' ? seenText_ : undefined,
    SYNC_OVERLAP_S: typeof SYNC_OVERLAP_S === 'number' ? SYNC_OVERLAP_S : undefined,
    SYNC_FILTER_TOLERANCE_S: typeof SYNC_FILTER_TOLERANCE_S === 'number' ? SYNC_FILTER_TOLERANCE_S : undefined,
    SYNC_BUDGET_MS: typeof SYNC_BUDGET_MS === 'number' ? SYNC_BUDGET_MS : undefined,
    SYNC_STATE_MAX_CHARS: typeof SYNC_STATE_MAX_CHARS === 'number' ? SYNC_STATE_MAX_CHARS : undefined,
    returnsPace_: typeof returnsPace_ === 'function' ? returnsPace_ : undefined,
    returnsDue_: typeof returnsDue_ === 'function' ? returnsDue_ : undefined,
    returnsWaitMin_: typeof returnsWaitMin_ === 'function' ? returnsWaitMin_ : undefined,
    RETURNS_PACE_KEY: typeof RETURNS_PACE_KEY === 'string' ? RETURNS_PACE_KEY : undefined,
    // The real column lists, captured before any test narrows one with
    // __setHeaders, so a test that needs the true shape of a tab can have it.
    __realHeaders: JSON.parse(JSON.stringify(HEADERS)),
    __headers: function (name) { return HEADERS[name] },
    strippedVariantName_, REMOVED_RECENT, ordersMissingFromTikTok_,
    // Lets a test swap the Sheets layer for a counter, so "how many times did
    // this read the tab" is an assertion rather than a belief.
    __setSheetImpl: function (fn) { sheet_ = fn },
    // So a test can put back whatever the tests before it left in place,
    // rather than the real Sheets layer the ones after it may not expect.
    __getSheetImpl: function () { return sheet_ },
    __getUrlFetch: function () { return UrlFetchApp },
    __setHeaders: function (name, cols) { HEADERS[name] = cols },
    // Drive swapped for a counter, so "how many Drive calls does a push make"
    // is an assertion too.
    __setDriveApp: function (d) { DriveApp = d },
    __setUrlFetch: function (u) { UrlFetchApp = u },
    __setScriptApp: function (s) { ScriptApp = s },
    __getScriptApp: function () { return ScriptApp },
    // Self-deploy (AutoDeploy.gs).
    checkForDeploy_, autoDeployTick, installAutoDeploy, uninstallAutoDeploy, deployStatus_,
    readDeployState_, sha256Hex_, checkBundle_, deploymentIdFromUrl_,
    DEPLOY_MANIFEST_URL, BUNDLE_URL, DEPLOY_STATE_KEY, DEPLOY_TRIGGER_FN, DEPLOY_WARN_EVERY_MS,
    __setBackendBuild: function (b) { BACKEND_BUILD = b },
    DEPLOY_REPO_API_URL, DEPLOY_REPO_ID, DEPLOY_RETRY_WARN_AFTER_MS, DEPLOY_PAIR_WARN_AFTER_MS,
    // Who may run the editor-only functions (security review, 2 Dec).
    isOwnerRun_, requireOwnerRun_, isTriggerRun_,
    __setSession: function (x) { Session = x },
    __getSession: function () { return Session },
    // Any top-level function by name, for the sweep over every public one.
    __lookup: function (name) { return eval(name) },
    ttFetch_, appendAssets_, newListingAssets_, pushSku_, productVersions_, listingState_,
    saveListingNames_, refreshListingNames_, LISTING_NAME_REFRESH_MAX,
    // Guarded so the suite still LOADS against code that predates the split,
    // which is how the golden URL below was proven identical to the old one.
    ttFetchAll_: typeof ttFetchAll_ === 'function' ? ttFetchAll_ : undefined,
    ttRequest_: typeof ttRequest_ === 'function' ? ttRequest_ : undefined,
    __resetPhotoFolderMemo: function () { PHOTO_FOLDER_MEMO_ = {} },
    // Stock and price changes. The new ones guarded like ttFetchAll_ above, so
    // this file still LOADS against the code before them — which is how each
    // test below was seen to fail there first.
    setVariationStock_, removeVariation_, restoreVariation_,
    setVariationPrice_: typeof setVariationPrice_ === 'function' ? setVariationPrice_ : undefined,
    // Cost after listing (6 Dec), guarded the same way.
    setVariationCost_: typeof setVariationCost_ === 'function' ? setVariationCost_ : undefined,
    costLabel_: typeof costLabel_ === 'function' ? costLabel_ : undefined,
    costKey_: typeof costKey_ === 'function' ? costKey_ : undefined,
    validatePrice_: typeof validatePrice_ === 'function' ? validatePrice_ : undefined,
    pricedFromLive_: typeof pricedFromLive_ === 'function' ? pricedFromLive_ : undefined,
    // Ahead of India (29 Nov): transient TikTok answers, the early capacity
    // check and the photo archive after the edit.
    ttTransient_, failureDisposition_, mayBeFull_, refuseIfFull_, archivePhotos_,
    rememberListingCount_, listingCountKey_,
    MAX_SKUS_PROVEN, VALUE_NAME_PROVEN, maxSkusFor_, valueNameMaxFor_, learnedLimits_, rememberLimit_,
    ttSkuCapRefusal_, ttNameLengthRefusal_, fullValueName_, LEARNED_LIMITS_KEY, startNewListing_,
    maxSkusForListing_, nameRetryWorthIt_, createKey_, __resetPhotoFolderMemoAll: function () { PHOTO_FOLDER_MEMO_ = {} },
    // The SKUs tab's real columns, copied before any test swaps them, so a
    // fake tab is laid out exactly as the code writes it.
    __SKU_HEADERS: HEADERS[TAB_SKUS].slice(),
    // One photo per product (29 Nov): the export's parallel Drive resize.
    photoIndex_, driveSizedLink_, fetchAllBatched_, DRIVE_THUMB_ATTEMPTS,
    // Live sales by LIVE room, and cost per listing on the Orders screen (29 Nov).
    liveSales_, liveSalesOf_, liveSalesHours_, LIVE_SALES_MAX_HOURS, LIVE_SALES_CACHE_TTL_S,
    attachCostTotals_, orderSummary_,
    skuOrders_, skuOrderRows_, buyerDetails_, withUnitCost_, ORDER_DETAIL_BATCH, SKU_ORDERS_DETAIL_MAX,
    datedPhotoFolder_, savePhoto_, PHOTO_FOLDER_TTL_S, prefetchPhotos_, placePhoto_, EXPORT_PHOTO_BUDGET_MS, PHOTO_BATCH, logEvent_, warn_, pushedToday_, listListings_,
    clientLog_, clientLogLine_, CLIENT_LOG_MAX, CLIENT_LOG_EVERY_S, WRITE_ACTIONS, OPEN_ACTIONS,
    // The word pad (5 Dec).
    wordPadDefault_, wordPadValidate_, wordPadApply_, wordPadEdit_, wordPad_, wordPadConfig_,
    wordPadModelFrom_, wordPadModel_, wordPadTokenize_, wordPadClass_, wordPadNames_,
    wordPadUsage_, wordPadRecent_, WORDPAD_RECENT_MAX,
    WORDPAD_PROP, WORDPAD_MAX_BYTES, wordPadBytes_, WORDPAD_SEEN_PREFIX, WORDPAD_MODEL_KEY, WORDPAD_MODEL_TTL_S, WORDPAD_LIMITS,
    handle_,
    // Sister deploy (Sister.gs).
    runSisterDeploy_, sisterOpen_, bytesOfHex_, ensureSisterKey_, readSisterState_, sisterKeyFp_,
    SISTER_MANIFEST_URL, SISTER_BLOB_BASE, SISTER_KEY_PROP, SISTER_STATE_KEY, SISTER_KEY_FILE_NAME, SISTER_ALLOWED,
    SISTER_RETRY_MS, SISTER_WAIT_WARN_MS, SISTER_DRIFT_EVERY_MS, SISTER_WRITE_BY_MS, SISTER_MAX_FAILS,
    SISTER_STOP_BY_MS, SISTER_MAX_TIMEOUTS, SISTER_QUIET_LOG_MS,
    // Factories and the one-file-per-factory export queue (9 Dec).
    factoryRowsFromValues_, factoryIndex_, titlePrefix_, resolveFactory_, factoryTable_, withFactories_,
    summaryWithFactories_, factoriesForClient_, defaultFactoryRows_, FACTORY_DEFAULTS, FACTORIES_HEADERS, UNASSIGNED_FACTORY,
    FACTORIES_CACHE_KEY, queueFactoryExports_, claimExportJob_, runNextExportJob_, retryExportJobs_,
    exportBatchStatus_, exportQueueTick, readExportQueue_, writeExportQueue_, factoryFilename_, batchFolderName_,
    EXPORT_QUEUE_KEY, EXPORT_QUEUE_MAX_CHARS, EXPORT_JOB_STALE_MS, EXPORT_TRIGGER_FN, replaceOlderFiles_, exportOrders_,
    missingCount_, compactReconciliation_, runClaimedExportJob_,
    __resetFactoryMemo: function () { FACTORY_TABLE_MEMO_ = null },
    // Swap one top-level function for a stand-in and hand back the original,
    // so a test can count calls to it (a TikTok scan) or stand in for a
    // dependency it is not about. Always put the original back.
    __setFn: function (name, fn) { var prev = eval(name); eval(name + ' = fn'); return prev }
  };
`

// Written to a temp file rather than eval'd, so a syntax error reports a real
// line number in a real file.
const loaded = path.join(os.tmpdir(), 'tikshop-gs-loaded.cjs')
const authState = { props: {}, status: 200, bodyText: '{}', throws: false }
fs.writeFileSync(
  loaded,
  'const LOCK_STATE = global.__LOCK_STATE__;\nconst AUTH_STATE = global.__AUTH_STATE__;\nconst CACHE_STATE = global.__CACHE_STATE__;\nconst NODE_CRYPTO = require("crypto");\n' + sandbox,
)
global.__LOCK_STATE__ = lockState
global.__AUTH_STATE__ = authState
global.__CACHE_STATE__ = cacheState
const gs = require(loaded)
const CACHE = cacheState

let pass = 0, fail = 0
function check(name, fn) {
  try { fn(); pass++; console.log('  ok   ' + name) }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + e.message) }
}
function eq(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b)
  if (A !== B) throw new Error((msg || '') + '\n         got      ' + A + '\n         expected ' + B)
}
function throws(fn, re, msg) {
  try { fn() } catch (e) { if (re && !re.test(e.message)) throw new Error('wrong error: ' + e.message); return }
  throw new Error(msg || 'expected a throw')
}

function sku(o) {
  return Object.assign({
    id: 'x', sellerSku: 'A1', attributeId: '100089', attributeName: 'Design',
    valueId: 'v1', valueName: 'A1 Existing', skuImgUri: 'img1',
    priceAmount: '12.90', quantity: 20, warehouseId: 'WH1',
  }, o)
}
const addition = { identifier: 'A9', variantName: 'Reactive Glaze Plate', price: '15.50', stock: 30, imageUri: 'img-new' }

console.log('\nvariantValueName_')
check('leads with the identifier', () => eq(gs.variantValueName_('A7', 'Blue Mug'), 'A7 Blue Mug'))
check('identifier alone when no name', () => eq(gs.variantValueName_('A7', ''), 'A7'))
check('collapses whitespace', () => eq(gs.variantValueName_('A7', 'Blue   Glaze\n Mug'), 'A7 Blue Glaze Mug'))
// Owner decision, 6 Dec: names are tried at 80 (VALUE_NAME_MAX) and fall back
// to the proven 50 (VALUE_NAME_PROVEN). Each rule is pinned at both.
check('the two name limits are 80 tried and 50 proven', () => eq([gs.VALUE_NAME_MAX, gs.VALUE_NAME_PROVEN], [80, 50]))
check('never exceeds 50 chars at the proven limit', () => {
  const r = gs.variantValueName_('A7', 'Hand Thrown Reactive Glaze Stoneware Dinner Plate Large', 50)
  if (r.length > 50) throw new Error('length ' + r.length)
})
check('never exceeds 80 chars by default', () => {
  const r = gs.variantValueName_('A7', 'Hand Thrown Reactive Glaze Stoneware Dinner Plate Large With Gold Rim And Matching Saucer')
  if (r.length > 80) throw new Error('length ' + r.length)
})
check('a 57-character name is sent whole now, not clipped', () =>
  eq(gs.variantValueName_('A7', 'Hand Thrown Reactive Glaze Stoneware Dinner Plate Large'),
     'A7 Hand Thrown Reactive Glaze Stoneware Dinner Plate Large'))
check('truncates at a word boundary', () =>
  eq(gs.variantValueName_('A7', 'Hand Thrown Reactive Glaze Stoneware Dinner Plate', 50),
     'A7 Hand Thrown Reactive Glaze Stoneware Dinner'))
check('keeps identifier when name overflows alone', () => {
  const r = gs.variantValueName_('A7', 'x'.repeat(200), 50)
  if (!r.startsWith('A7 ') || r.length > 50) throw new Error(r)
  const r80 = gs.variantValueName_('A7', 'x'.repeat(200))
  if (!r80.startsWith('A7 ') || r80.length > 80) throw new Error(r80)
})
check('matches the TypeScript implementation exactly', () => {
  // Same cases the vitest suite asserts, so the two backends cannot drift.
  eq(gs.variantValueName_('A7', 'Blue Reactive Glaze Mug'), 'A7 Blue Reactive Glaze Mug')
  eq(gs.variantValueName_('A7', 'Supercalifragilisticexpialidociousceramicdinnerplateware', 50).length, 50)
  eq(gs.variantValueName_('A7', 'Supercalifragilisticexpialidociousceramicdinnerplateware'),
     'A7 Supercalifragilisticexpialidociousceramicdinnerplateware')
  eq(gs.variantValueName_('A7', 'x'.repeat(100)).length, 80)
})

console.log('\nbuildAppendPayload_ — existing variations must survive')
check('echoes every existing SKU back with its id', () => {
  const snap = { productId: 'P', title: 't', skus: [sku({id:'1'}), sku({id:'2'}), sku({id:'3'})] }
  const p = gs.buildAppendPayload_(snap, addition)
  eq(p.skus.filter(s => s.id).map(s => s.id), ['1','2','3'])
})
check('sends existing plus new', () => {
  const snap = { productId: 'P', title: 't', skus: [sku({id:'1'}), sku({id:'2'})] }
  const p = gs.buildAppendPayload_(snap, addition)
  eq(p.skus.length, 3)
  eq(p.skus.filter(s => !s.id).length, 1)
})
check('preserves price, quantity and warehouse exactly', () => {
  const snap = { productId: 'P', title: 't', skus: [sku({id:'1', priceAmount:'9.90', quantity:5})] }
  const p = gs.buildAppendPayload_(snap, addition)
  eq(p.skus[0].price, { amount: '9.90', currency: 'SGD' })
  eq(p.skus[0].inventory, [{ warehouse_id: 'WH1', quantity: 5 }])
})
check('preserves every existing variation photo', () => {
  const snap = { productId: 'P', title: 't', skus: [sku({id:'1',skuImgUri:'p1'}), sku({id:'2',skuImgUri:'p2',valueName:'A2 x',valueId:'v2'})] }
  const p = gs.buildAppendPayload_(snap, addition)
  eq(p.skus[0].sales_attributes[0].sku_img, { uri: 'p1' })
  eq(p.skus[1].sales_attributes[0].sku_img, { uri: 'p2' })
})
check('addresses existing variations by value_id, not name', () => {
  const snap = { productId: 'P', title: 't', skus: [sku({id:'1', valueId:'V1'})] }
  const p = gs.buildAppendPayload_(snap, addition)
  eq(p.skus[0].sales_attributes[0].value_id, 'V1')
  if (p.skus[0].sales_attributes[0].value_name !== undefined) throw new Error('sent value_name too')
})
check('99 existing variations all come back', () => {
  const skus = Array.from({length:99}, (_,i) => sku({id:String(i+1), valueId:'v'+i, valueName:'A'+(i+1)+' v'}))
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus }, addition)
  eq(p.skus.length, 100)
  eq(p.skus.filter(s => s.id).length, 99)
})

console.log('\nbuildAppendPayload_ — the new variation')
check('carries no id so TikTok creates it', () => {
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'})] }, addition)
  const added = p.skus[p.skus.length-1]
  if (added.id !== undefined) throw new Error('new SKU carried an id')
})
check('uses the identifier as seller_sku', () => {
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'})] }, addition)
  eq(p.skus[p.skus.length-1].seller_sku, 'A9')
})
check('inherits the attribute id and sends no name alongside it', () => {
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'})] }, addition)
  const a = p.skus[p.skus.length-1].sales_attributes[0]
  eq(a.id, '100089')
  if (a.name !== undefined) throw new Error('sent both id and name')
})
check('falls back to the attribute name when there is no id', () => {
  const snap = { productId:'P', title:'t', skus:[sku({id:'1', attributeId:'', attributeName:'Design'})] }
  const a = gs.buildAppendPayload_(snap, addition).skus[1].sales_attributes[0]
  eq(a.name, 'Design')
  if (a.id !== undefined) throw new Error('sent an empty id')
})
check('reuses the existing warehouse', () => {
  const snap = { productId:'P', title:'t', skus:[sku({id:'1', warehouseId:'WH-REAL'})] }
  eq(gs.buildAppendPayload_(snap, addition).skus[1].inventory, [{ warehouse_id:'WH-REAL', quantity:30 }])
})
check('attaches the photo as sku_img', () => {
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'})] }, addition)
  eq(p.skus[1].sales_attributes[0].sku_img, { uri: 'img-new' })
})
check('prices everything in SGD', () => {
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'})] }, addition)
  p.skus.forEach(s => { if (s.price.currency !== 'SGD') throw new Error('wrong currency') })
})
check('sends only skus and category_version', () => {
  const p = gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'})] }, addition)
  eq(Object.keys(p).sort(), ['category_version','skus'])
  eq(p.category_version, 'v2')
})

console.log('\nbuildAppendPayload_ — refusals')
check('the two variation caps are 150 tried and 100 proven', () => eq([gs.MAX_SKUS_PER_PRODUCT, gs.MAX_SKUS_PROVEN], [150, 100]))
check('refuses at the variation ceiling (150)', () => {
  const skus = Array.from({length:150}, (_,i) => sku({id:String(i+1), valueId:'v'+i, valueName:'A'+(i+1)+' v'}))
  throws(() => gs.buildAppendPayload_({ productId:'P', title:'t', skus }, addition), /LISTING_FULL/)
})
check('100 existing no longer refuses: SKU 101 is sent', () => {
  const skus = Array.from({length:100}, (_,i) => sku({id:String(i+1), valueId:'v'+i, valueName:'A'+(i+1)+' v'}))
  eq(gs.buildAppendPayload_({ productId:'P', title:'t', skus }, addition).skus.length, 101)
})
check('refuses at a learned cap of 100, as it did before', () => {
  const skus = Array.from({length:100}, (_,i) => sku({id:String(i+1), valueId:'v'+i, valueName:'A'+(i+1)+' v'}))
  throws(() => gs.buildAppendPayload_({ productId:'P', title:'t', skus }, addition, [], { maxSkus: 100 }), /LISTING_FULL/)
})
check('refuses a product with no variations', () =>
  throws(() => gs.buildAppendPayload_({ productId:'P', title:'t', skus:[] }, addition), /no variations to extend/))
check('refuses a variation without an id', () =>
  throws(() => gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1'}), sku({id:''})] }, addition), /without an ID/))
check('refuses a variation without a warehouse', () =>
  throws(() => gs.buildAppendPayload_({ productId:'P', title:'t', skus:[sku({id:'1', warehouseId:''})] }, addition), /did not return a warehouse/))
check('refuses a duplicate variant name', () =>
  throws(() => gs.buildAppendPayload_(
    { productId:'P', title:'t', skus:[sku({id:'1', valueName:'A9 Reactive Glaze Plate'})] }, addition),
    /already on this listing/))
check('compares variant names case-insensitively', () =>
  throws(() => gs.buildAppendPayload_(
    { productId:'P', title:'t', skus:[sku({id:'1', valueName:'A9 REACTIVE GLAZE PLATE'})] }, addition),
    /already on this listing/))

console.log('\nbuildPayload_ — a new listing is variant-shaped from birth')
check('the first SKU carries a sales attribute', () => {
  const p = gs.buildPayload_({ title:'Ceramic Serving Bowl White Glaze', identifier:'A1',
    variantName:'White Glaze Bowl', price:'12.90', stock:10, weightKg:'1',
    imageUri:'main-uri', attributeImageUri:'attr-uri', idempotencyKey:'k' }, 'cat1', 'WH1', [])
  const a = p.skus[0].sales_attributes[0]
  eq(a.name, 'Design')
  eq(a.value_name, 'A1 White Glaze Bowl')
  eq(a.sku_img, { uri: 'attr-uri' })
})
check('the hero image uses the MAIN_IMAGE uri, not the attribute one', () => {
  const p = gs.buildPayload_({ title:'Ceramic Serving Bowl White Glaze', identifier:'A1',
    variantName:'x', price:'1', stock:1, weightKg:'1',
    imageUri:'main-uri', attributeImageUri:'attr-uri', idempotencyKey:'k' }, 'c', 'W', [])
  eq(p.main_images, [{ uri: 'main-uri' }])
})
check('carries the idempotency key and lists immediately', () => {
  const p = gs.buildPayload_({ title:'Ceramic Serving Bowl White Glaze', identifier:'A1',
    variantName:'x', price:'1', stock:1, weightKg:'1', imageUri:'m', attributeImageUri:'a',
    idempotencyKey:'key-123' }, 'c', 'W', [])
  eq(p.idempotency_key, 'key-123')
  eq(p.save_mode, 'LISTING')
})

console.log('\nvalidateTitle_ — parity with the TypeScript rules')
check('rejects the real 16-character failure case', () => {
  if (!/at least 25/.test(gs.validateTitle_('Ceramic Mug Blue'))) throw new Error('accepted a short title')
})
check('accepts a compliant title', () => eq(gs.validateTitle_('Ceramic Serving Bowl White Glaze'), ''))
check('rejects a long Chinese title for being Chinese, not for length', () => {
  // The earlier version of this test used a 13-character Chinese title, which
  // was rejected for length before the character rule ran — proving nothing.
  const long = '陶瓷碗白釉大号餐具套装家用高级手工制作精美礼品盒装'
  if (long.length < 25) throw new Error('fixture too short to test the right rule: ' + long.length)
  const r = gs.validateTitle_(long)
  if (!/English/.test(r)) throw new Error('accepted Chinese, said: ' + r)
})
check('a short Chinese title is still rejected, on length', () => {
  if (!/at least 25/.test(gs.validateTitle_('陶瓷碗白釉'))) throw new Error('accepted it')
})
check('rejects a title with an HTML entity', () => {
  if (!/HTML entity/.test(gs.validateTitle_('Ceramic Serving Bowl&nbsp;White Glaze'))) throw new Error('accepted it')
})
check('rejects a symbols-only title of legal length', () => {
  if (!/only symbols/.test(gs.validateTitle_('/'.repeat(30)))) throw new Error('accepted it')
})
check('rejects ten of the same character in a row', () => {
  if (!/nine times/.test(gs.validateTitle_('Ceramic Bowl aaaaaaaaaaaa White Glaze'))) throw new Error('accepted it')
})
check('rejects a control character', () => {
  if (!/control characters/.test(gs.validateTitle_('Ceramic Serving Bowl\u0007White Glaze'))) throw new Error('accepted it')
})
check('rejects emoji', () => { if (!/English/.test(gs.validateTitle_('Ceramic Serving Bowl White 🎉'))) throw new Error('accepted emoji') })

console.log('\nvalidateVariantName_ — a variant name is not a product title')
check('accepts a short name, since there is no minimum', () => eq(gs.validateVariantName_('Blue Mug'), ''))
check('accepts a single word', () => eq(gs.validateVariantName_('Bowl'), ''))
check('accepts exactly 50 characters', () => {
  const n = 'Hand Thrown Reactive Glaze Stoneware Dinner Plates'
  if (n.length !== 50) throw new Error('fixture is ' + n.length)
  eq(gs.validateVariantName_(n), '')
  eq(gs.validateVariantName_(n, 50), '')
})
check('rejects 51 characters at the proven limit, and says by how much', () => {
  const n = 'Hand Thrown Reactive Glaze Stoneware Dinner Plate A'
  if (n.length !== 51) throw new Error('fixture is ' + n.length)
  if (!/at most 50 characters — this is 51/.test(gs.validateVariantName_(n, 50))) {
    throw new Error(gs.validateVariantName_(n, 50))
  }
  eq(gs.validateVariantName_(n), '', '51 is fine at 80')
})
check('accepts exactly 80 characters and rejects 81 by default', () => {
  const n80 = 'Hand Thrown Reactive Glaze Stoneware Dinner Plate With Gold Rim And Saucer Set A'.slice(0, 80)
  eq(n80.length, 80)
  eq(gs.validateVariantName_(n80), '')
  if (!/at most 80 characters — this is 81/.test(gs.validateVariantName_(n80 + 'C'))) {
    throw new Error(gs.validateVariantName_(n80 + 'C'))
  }
})
check('requires something', () => {
  if (!/required/.test(gs.validateVariantName_(''))) throw new Error('accepted empty')
  if (!/required/.test(gs.validateVariantName_('   '))) throw new Error('accepted blank')
})
check('rejects Chinese', () => {
  if (!/must be English/.test(gs.validateVariantName_('白釉碗'))) throw new Error('accepted Chinese')
})
check('rejects emoji', () => {
  if (!/must be English/.test(gs.validateVariantName_('Blue Mug 🎉'))) throw new Error('accepted emoji')
})
check('rejects an HTML entity', () => {
  if (!/HTML entity/.test(gs.validateVariantName_('Blue&nbsp;Mug'))) throw new Error('accepted it')
})
check('never applies a minimum length', () => {
  // Asserting the ABSENCE of the title floor, not just that one short name passes.
  ;['Red', 'Blue Mug', 'A', '20cm'].forEach((n) => {
    if (/at least/.test(gs.validateVariantName_(n))) throw new Error('held "' + n + '" to a minimum')
  })
})
check('agrees with the TypeScript validator case for case', () => {
  // The two backends serve the same livestream and must not drift.
  eq(gs.validateVariantName_('Blue Mug'), '')
  eq(gs.validateVariantName_('Bowl'), '')
  if (!gs.validateVariantName_('白釉碗')) throw new Error('drifted on Chinese')
  if (!gs.validateVariantName_('')) throw new Error('drifted on empty')
})

console.log('\ncontinuationTitle_ — naming the listing that carries on')
check('suffixes a first continuation with (2)', () =>
  eq(gs.continuationTitle_('Katrin BJ Ceramic Factory Run'), 'Katrin BJ Ceramic Factory Run (2)'))
check('increments rather than stacking', () => {
  eq(gs.continuationTitle_('Katrin BJ Ceramic Factory Run (2)'), 'Katrin BJ Ceramic Factory Run (3)')
  eq(gs.continuationTitle_('Katrin BJ Ceramic Factory Run (9)'), 'Katrin BJ Ceramic Factory Run (10)')
})
check('leaves a trailing bracket that is not a part number alone', () =>
  eq(gs.continuationTitle_('Ceramic Bowl Set (Limited Edition)'), 'Ceramic Bowl Set (Limited Edition) (2)'))
check('never exceeds the 255-character ceiling', () => {
  const r = gs.continuationTitle_('x'.repeat(300))
  if (r.length > 255) throw new Error('length ' + r.length)
  if (!/ \(2\)$/.test(r)) throw new Error('lost the suffix: ' + r.slice(-8))
})
check('produces a title the title validator accepts', () =>
  eq(gs.validateTitle_(gs.continuationTitle_('Katrin BJ Ceramic Factory Run')), ''))
check('tolerates surrounding whitespace', () =>
  eq(gs.continuationTitle_('  Katrin BJ Ceramic Factory Run  '), 'Katrin BJ Ceramic Factory Run (2)'))

console.log('\nLock.gs — one lock per execution')
check('takes the lock when nothing holds it', () => {
  lockState.refused = false; lockState.acquisitions = 0
  eq(gs.withScriptLock_(1000, () => 'ran'), 'ran')
  eq(lockState.acquisitions, 1)
})
check('releases the lock afterwards', () => {
  lockState.refused = false
  gs.withScriptLock_(1000, () => 'ran')
  eq(gs.holdsScriptLock_(), false)
  eq(lockState.held, false)
})
check('does NOT take the lock again when nested', () => {
  // This is the whole point of Lock.gs. The API router holds the lock for
  // every write action, and recordSku_ then appends to the Sheet inside it —
  // so a second acquisition attempt happens on every single push. Whether
  // Apps Script tolerates that is undocumented, so it must never happen.
  lockState.refused = false; lockState.acquisitions = 0
  const result = gs.withScriptLock_(1000, () =>
    gs.withScriptLock_(1000, () => gs.withScriptLock_(1000, () => 'inner')),
  )
  eq(result, 'inner')
  eq(lockState.acquisitions, 1, 'the lock was taken more than once')
})
check('still holds the lock during nested work', () => {
  lockState.refused = false
  gs.withScriptLock_(1000, () => {
    if (!gs.holdsScriptLock_()) throw new Error('lost the lock inside')
    gs.withScriptLock_(1000, () => {
      if (!gs.holdsScriptLock_()) throw new Error('lost the lock while nested')
    })
  })
})
check('releases the lock even when the work throws', () => {
  lockState.refused = false
  try { gs.withScriptLock_(1000, () => { throw new Error('boom') }) } catch (e) { /* expected */ }
  eq(gs.holdsScriptLock_(), false)
  eq(lockState.held, false)
})
check('a failed push does not wedge the next one', () => {
  lockState.refused = false
  try { gs.withScriptLock_(1000, () => { throw new Error('boom') }) } catch (e) {}
  eq(gs.withScriptLock_(1000, () => 'next'), 'next')
})
check('throws a BUSY error the router can recognise', () => {
  lockState.refused = true
  throws(() => gs.withScriptLock_(1000, () => 'never'), /^BUSY:/)
  lockState.refused = false
})
check('does not run the work when the lock is refused', () => {
  lockState.refused = true
  let ran = false
  try { gs.withScriptLock_(1000, () => { ran = true }) } catch (e) {}
  lockState.refused = false
  if (ran) throw new Error('ran the work unguarded')
})
check('optional work is skipped, not failed, when refused', () => {
  lockState.refused = true
  eq(gs.withScriptLockOptional_(500, () => 'ran'), undefined)
  lockState.refused = false
})
check('optional work runs when already nested', () => {
  // touchLastSeen_ is called inside a held lock on every request; skipping it
  // there would mean last-seen never updates.
  lockState.refused = false; lockState.acquisitions = 0
  const r = gs.withScriptLock_(1000, () => gs.withScriptLockOptional_(500, () => 'ran'))
  eq(r, 'ran')
  eq(lockState.acquisitions, 1)
})


// ---------------------------------------------------------------------------
// verifyIdToken_ — the refusal that used to be one message for five causes.
//
// This is the path that stranded a real sign-in: a misconfigured backend and a
// user who had simply not signed in produced identical output, so the screen
// looped with nothing to act on. Every case below asserts the CODE, because
// that is what makes the difference visible.
// ---------------------------------------------------------------------------
// Shaped like a real one — the random segment is long, which is what makes
// an abbreviation worth having at all.
const CLIENT = '418799041411-i6rin2ejph0qu3l9ekjbgl0ksgbnpr1b.apps.googleusercontent.com'

function auth({ props = {}, status = 200, body = {}, throws = false } = {}) {
  const st = global.__AUTH_STATE__
  st.props = props
  st.status = status
  st.bodyText = typeof body === 'string' ? body : JSON.stringify(body)
  st.throws = throws
}

console.log('\nverifyIdToken_ — why a sign-in was refused')

check('accepts a token issued for our own client', () => {
  auth({
    props: { GOOGLE_CLIENT_ID: CLIENT },
    body: { aud: CLIENT, email: 'Brien@Sheldonglobal.com', email_verified: 'true', name: 'Brien' },
  })
  const r = gs.verifyIdToken_('t')
  eq(r.ok, true)
  eq(r.email, 'brien@sheldonglobal.com', 'email is lowercased')
  eq(r.name, 'Brien')
})

check('no token at all says so', () => {
  auth({ props: { GOOGLE_CLIENT_ID: CLIENT } })
  eq(gs.verifyIdToken_('').code, 'NO_TOKEN')
})

// The client id used to be a Script Property and nothing else, so a
// deployment where nobody had typed it in refused every sign-in while looking
// entirely healthy. It is not a secret — the same string is in the app's public
// JavaScript — so it now lives in the code, and the property is an override.
check('with no property set, the built-in client id is used', () => {
  auth({
    props: {},
    body: {
      aud: gs.DEFAULT_GOOGLE_CLIENT_ID,
      email: 'a@b.com',
      email_verified: 'true',
    },
  })
  eq(gs.verifyIdToken_('t').ok, true)
})

check('the built-in id is a real Google client id', () => {
  const id = gs.DEFAULT_GOOGLE_CLIENT_ID
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new Error('not shaped like a client id: ' + id)
  }
})

check('a property still overrides the built-in', () => {
  const other = '555000111-qqwweerrttyyuuiiooppaassddffg.apps.googleusercontent.com'
  auth({
    props: { GOOGLE_CLIENT_ID: other },
    body: { aud: other, email: 'a@b.com', email_verified: 'true' },
  })
  eq(gs.verifyIdToken_('t').ok, true)
  eq(gs.googleClientId_(), other)
})

check('an override means the built-in is no longer accepted', () => {
  const other = '555000111-qqwweerrttyyuuiiooppaassddffg.apps.googleusercontent.com'
  auth({
    props: { GOOGLE_CLIENT_ID: other },
    body: { aud: gs.DEFAULT_GOOGLE_CLIENT_ID, email: 'a@b.com', email_verified: 'true' },
  })
  eq(gs.verifyIdToken_('t').code, 'CLIENT_ID_MISMATCH')
})

check('a client id from a different project is called a mismatch', () => {
  auth({
    props: { GOOGLE_CLIENT_ID: '999888777-zzqqwweerrttyyuuiiooppaassdd.apps.googleusercontent.com' },
    body: { aud: CLIENT, email: 'a@b.com', email_verified: 'true' },
  })
  const r = gs.verifyIdToken_('t')
  eq(r.code, 'CLIENT_ID_MISMATCH')
  if (!/different/.test(r.message)) throw new Error(r.message)
})

// The whole reason prop_ now trims: a console paste carries a newline, and the
// resulting refusal is indistinguishable from a wrong client id.
check('a trailing newline on the property does NOT break sign-in', () => {
  auth({
    props: { GOOGLE_CLIENT_ID: CLIENT + '\n' },
    body: { aud: CLIENT, email: 'a@b.com', email_verified: 'true' },
  })
  eq(gs.verifyIdToken_('t').ok, true)
})

check('surrounding spaces on the property do not break sign-in', () => {
  auth({
    props: { GOOGLE_CLIENT_ID: '  ' + CLIENT + '  ' },
    body: { aud: CLIENT, email: 'a@b.com', email_verified: 'true' },
  })
  eq(gs.verifyIdToken_('t').ok, true)
})

check('an expired token asks for a fresh sign-in, not a config fix', () => {
  auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, status: 400, body: { error: 'invalid_token' } })
  const r = gs.verifyIdToken_('t')
  eq(r.code, 'TOKEN_REJECTED')
  if (!/expired/.test(r.message)) throw new Error(r.message)
})

check('Google being unreachable is not reported as a bad sign-in', () => {
  auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, throws: true })
  eq(gs.verifyIdToken_('t').code, 'GOOGLE_UNREACHABLE')
})

check('Google answering 5xx is an outage, not a rejected sign-in', () => {
  // TOKEN_REJECTED signs the phone out; a Google blip must not.
  auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, status: 503, body: 'Service Unavailable' })
  eq(gs.verifyIdToken_('t').code, 'GOOGLE_UNREACHABLE')
})

check('an unparseable response is its own case', () => {
  auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, body: 'not json' })
  eq(gs.verifyIdToken_('t').code, 'TOKEN_UNREADABLE')
})

check('an unverified email is refused', () => {
  auth({
    props: { GOOGLE_CLIENT_ID: CLIENT },
    body: { aud: CLIENT, email: 'a@b.com', email_verified: 'false' },
  })
  eq(gs.verifyIdToken_('t').code, 'EMAIL_UNVERIFIED')
})

check('a token with no email is refused', () => {
  auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, body: { aud: CLIENT, email_verified: 'true' } })
  eq(gs.verifyIdToken_('t').code, 'NO_EMAIL')
})

check('every refusal carries a code and a message', () => {
  const cases = [
    () => { auth({ props: {}, status: 400 }); return gs.verifyIdToken_('t') },
    () => { auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, status: 401 }); return gs.verifyIdToken_('t') },
    () => { auth({ props: { GOOGLE_CLIENT_ID: CLIENT }, throws: true }); return gs.verifyIdToken_('t') },
  ]
  cases.forEach((f, i) => {
    const r = f()
    if (r.ok !== false || !r.code || !r.message) throw new Error('case ' + i + ': ' + JSON.stringify(r))
  })
})

console.log('\nshortClient_ — two ids comparable by eye')
check('keeps the project number and a little more', () =>
  eq(gs.shortClient_(CLIENT), '418799041411-i6rin2…'))
check('handles an id with no dash', () => eq(gs.shortClient_('abcdefghijklmnop'), 'abcdefghijkl…'))
check('says (none) rather than printing undefined', () => eq(gs.shortClient_(undefined), '(none)'))


// ---------------------------------------------------------------------------
// SHOPS.authorizeFn must name a function that really exists.
//
// checkSetup prints this name and tells a person to pick it from the Run
// dropdown. It used to print ttAuthorizeUrl('HZ'), which cannot be run that
// way at all — the editor has no way to pass an argument — so someone followed
// the instruction, found nothing to click, and stopped. A name that is only a
// string in one file and a declaration in another is exactly the pair that
// drifts, so it is pinned here.
// ---------------------------------------------------------------------------
console.log('\nSHOPS — the authorise function named for each shop')

const tiktokSrc = fs.readFileSync(path.join(DIR, 'TikTok.gs'), 'utf8')

check('every shop names one', () => {
  gs.SHOPS.forEach((shop) => {
    if (!shop.authorizeFn) throw new Error(shop.id + ' has no authorizeFn')
  })
})

check('every named function is declared in TikTok.gs', () => {
  gs.SHOPS.forEach((shop) => {
    const declared = new RegExp('function\\s+' + shop.authorizeFn + '\\s*\\(')
    if (!declared.test(tiktokSrc)) {
      throw new Error(shop.id + ': ' + shop.authorizeFn + '() is named but not declared')
    }
  })
})

check('each function takes no argument, so the Run dropdown can call it', () => {
  gs.SHOPS.forEach((shop) => {
    const sig = new RegExp('function\\s+' + shop.authorizeFn + '\\s*\\(([^)]*)\\)')
    const m = tiktokSrc.match(sig)
    if (!m) throw new Error(shop.authorizeFn + ' not found')
    if (m[1].trim() !== '') throw new Error(shop.authorizeFn + ' takes "' + m[1] + '"')
  })
})

check('no two shops share one', () => {
  const names = gs.SHOPS.map((s) => s.authorizeFn)
  eq(names.length, new Set(names).size, 'duplicate authorizeFn')
})

// ---------------------------------------------------------------------------
// shop_cipher must be omitted from image upload.
//
// A real push failed here: "Unexpected identifier. The 'shop_cipher' query
// parameter is not required for this request." Almost every endpoint needs the
// cipher to say which shop a call is for, so it was added to all of them —
// but image upload rejects it outright rather than ignoring it, and the
// wording points at the payload rather than at one query parameter.
// ---------------------------------------------------------------------------
console.log('\nshop_cipher — the endpoint that refuses it')

check('image upload is excluded', () =>
  eq(gs.cipherAllowed_('/product/202309/images/upload'), false))

check('everything else still gets it', () => {
  ;[
    '/product/202309/products',
    '/product/202509/products/123/partial_edit',
    '/product/202502/products/search',
    '/logistics/202309/warehouses',
    '/product/202309/categories/recommend',
  ].forEach((path) => {
    if (!gs.cipherAllowed_(path)) throw new Error(path + ' lost its cipher')
  })
})

check('the exclusion list is exact paths, not prefixes', () => {
  // A prefix match would strip the cipher from anything under /images/, and a
  // silently unsigned-for-the-wrong-shop request is worse than a loud refusal.
  gs.PATHS_WITHOUT_CIPHER.forEach((path) => {
    if (!path.startsWith('/')) throw new Error('not a path: ' + path)
  })
  eq(gs.cipherAllowed_('/product/202309/images/upload/extra'), true)
})

// The signature must be computed over exactly what is sent. If the cipher were
// dropped after signing, every upload would fail as a bad signature instead —
// an opaque failure with no clue which step broke.
console.log('\nsigning agrees with the query actually sent')
check('a query without the cipher signs differently from one with it', () => {
  const withCipher = gs.ttSign_('/product/202309/images/upload',
    { app_key: 'k', timestamp: '1', shop_cipher: 'abc', use_case: 'MAIN_IMAGE' }, '', 'secret')
  const without = gs.ttSign_('/product/202309/images/upload',
    { app_key: 'k', timestamp: '1', use_case: 'MAIN_IMAGE' }, '', 'secret')
  if (withCipher === without) throw new Error('the cipher is not being signed at all')
})

// ---------------------------------------------------------------------------
// Orders: the arithmetic that becomes a purchase order.
//
// These numbers are what a factory gets paid against, so the cases that matter
// are the ones that quietly produce a plausible wrong answer: a basket holding
// two listings, a cancelled line, and a boundary between two streams.
// ---------------------------------------------------------------------------
console.log('\nsgtEpoch_ — Singapore time, not the server timezone')

check('midnight SGT is 16:00 UTC the day before', () =>
  eq(gs.sgtEpoch_('2026-09-06', '00:00'), Date.parse('2026-09-05T16:00:00Z') / 1000))

check('an evening stream start converts correctly', () =>
  eq(gs.sgtEpoch_('2026-09-06', '20:30'), Date.parse('2026-09-06T12:30:00Z') / 1000))

check('the offset is explicit, not the script timezone', () => {
  // Written as +08:00 in the source rather than relying on a project setting
  // anyone can change. Asserted by value, so changing that setting cannot
  // silently shift every export by hours.
  eq(gs.sgtEpoch_('2026-01-01', '12:00'), Date.parse('2026-01-01T04:00:00Z') / 1000)
})

check('a nonsense date is refused rather than becoming NaN', () =>
  throws(() => gs.sgtEpoch_('not-a-date', '00:00'), /Not a date/))

function item(o) {
  return Object.assign({
    order_id: 'o1', shop_id: 'HZ', listing_id: 'L1', product_name: 'Katrin Run',
    sku_id: 's1', seller_sku: 'A1', variation: 'A1 Blue Mug',
    quantity: 1, sale_price: '10.00', currency: 'SGD', status: 'AWAITING_SHIPMENT',
    created_at_sgt: '2026-09-06 20:10', created_epoch: gs.sgtEpoch_('2026-09-06', '20:10'),
  }, o)
}

console.log('\nsummariseItems_ — per listing, from line items')

check('units and revenue multiply quantity by price', () => {
  const r = gs.summariseItems_([item({ quantity: 3, sale_price: '12.50' })])
  eq(r.listings[0].units, 3)
  eq(r.listings[0].revenue, 37.5)
})

// The reason per-listing figures come from line items and not order totals.
check('one order spanning two listings is not double counted', () => {
  const r = gs.summariseItems_([
    item({ order_id: 'o1', listing_id: 'L1', quantity: 2, sale_price: '10.00' }),
    item({ order_id: 'o1', listing_id: 'L2', quantity: 1, sale_price: '30.00' }),
  ])
  eq(r.listings.length, 2)
  eq(r.total_units, 3)
  eq(r.total_revenue, 50)
  // Both listings see the same order, and each counts it once.
  r.listings.forEach((l) => eq(l.order_count, 1))
})

check('two lines of one listing in one order count as one order', () => {
  const r = gs.summariseItems_([
    item({ order_id: 'o9', seller_sku: 'A1' }),
    item({ order_id: 'o9', seller_sku: 'A2' }),
  ])
  eq(r.listings[0].order_count, 1)
  eq(r.listings[0].units, 2)
})

check('a cancelled line is reported, not counted as sold', () => {
  const r = gs.summariseItems_([
    item({ quantity: 5, sale_price: '10.00' }),
    item({ order_id: 'o2', quantity: 2, sale_price: '10.00', status: 'CANCELLED' }),
  ])
  eq(r.listings[0].units, 5, 'cancelled units must not be sold')
  eq(r.listings[0].revenue, 50)
  eq(r.listings[0].unsold_units, 2, 'but they must still be visible')
})

check('the cancelled units are named by SKU, most first; awaiting payment is not among them (10 Dec)', () => {
  const r = gs.summariseItems_([
    item({ order_id: 'o1', seller_sku: 'E96', status: 'CANCELLED' }),
    item({ order_id: 'o2', seller_sku: 'E38', status: 'CANCELLED' }),
    item({ order_id: 'o3', seller_sku: 'E38', status: 'CANCELLED' }),
    item({ order_id: 'o4', seller_sku: 'E9', status: 'CANCELLED' }),
    item({ order_id: 'o5', seller_sku: 'E64', status: 'cancel', quantity: 2 }),
    item({ order_id: 'o6', seller_sku: 'E12', status: 'UNPAID' }),
    item({ order_id: 'o7', seller_sku: '', variation: 'Seller Center mat', status: 'CANCELLED' }),
    item({ order_id: 'o8', seller_sku: 'E1' }),
  ])
  eq(JSON.stringify(r.listings[0].cancelled_skus),
    JSON.stringify([['E38', 2], ['E64', 2], ['E9', 1], ['E96', 1], ['Seller Center mat', 1]]))
  const named = r.listings[0].cancelled_skus.reduce((n, x) => n + x[1], 0)
  eq(named, r.listings[0].unsold_units - r.listings[0].unpaid_units, 'every cancelled unit is named once')
  eq(JSON.stringify(gs.summariseItems_([item({})]).listings[0].cancelled_skus), '[]')
})

check('an unpaid line is treated the same as cancelled', () => {
  const r = gs.summariseItems_([item({ quantity: 4, status: 'UNPAID' })])
  eq(r.listings[0].units, 0)
  eq(r.listings[0].unsold_units, 4)
})

check('status matching is case insensitive', () => {
  const r = gs.summariseItems_([item({ quantity: 4, status: 'cancelled' })])
  eq(r.listings[0].unsold_units, 4)
})

check('listings are ordered by revenue, biggest first', () => {
  const r = gs.summariseItems_([
    item({ listing_id: 'small', sale_price: '5.00' }),
    item({ listing_id: 'big', sale_price: '90.00' }),
  ])
  eq(r.listings.map((l) => l.listing_id), ['big', 'small'])
})

check('money is rounded to cents, not left as float drift', () => {
  const r = gs.summariseItems_([
    item({ quantity: 3, sale_price: '0.10' }),
    item({ order_id: 'o2', quantity: 3, sale_price: '0.20' }),
  ])
  eq(r.total_revenue, 0.9)
})

check('no items is an empty summary, not a crash', () => {
  const r = gs.summariseItems_([])
  eq(r.listings, [])
  eq(r.total_units, 0)
  eq(r.total_revenue, 0)
})

// ---------------------------------------------------------------------------
// What a real order actually looks like.
//
// Confirmed by running inspectOrders against a live HOUZE order rather than
// assumed. Two things came back that the first version got wrong.
// ---------------------------------------------------------------------------
console.log('\nreal order shape — confirmed against live data')

check('three of one SKU is three line items, not a quantity of three', () => {
  // A line item has no quantity field. TikTok tracks fulfilment per unit, so
  // buying three produces three rows, each with its own id and tracking. Units
  // are therefore COUNTED. If this ever regresses to summing a quantity field,
  // every purchase order silently under-reports by the size of each basket.
  const three = [1, 2, 3].map((n) =>
    item({ order_id: 'o1', sku_id: 'sku-a', seller_sku: 'A1', quantity: 1, sale_price: '12.88' }),
  )
  const r = gs.summariseItems_(three)
  eq(r.listings[0].units, 3)
  eq(r.listings[0].revenue, 38.64, 'sale_price is the price of ONE unit')
  eq(r.listings[0].order_count, 1)
})

check('sale_price is per unit, so it is not multiplied by a basket size', () => {
  const r = gs.summariseItems_([item({ sale_price: '12.88', quantity: 1 })])
  eq(r.listings[0].revenue, 12.88)
})

check('IN_TRANSIT counts as sold', () => {
  // Real status from a live order. Anything not cancelled or unpaid is money
  // that has changed hands, and a factory is owed for it.
  const r = gs.summariseItems_([item({ status: 'IN_TRANSIT' })])
  eq(r.listings[0].units, 1)
  eq(r.listings[0].unsold_units, 0)
})

console.log('\nlistingOrders_ — grouping when seller_sku is blank')

check('variations group on sku_id, not on a name that can be blank', () => {
  // seller_sku is empty on every product this app did not list — the
  // identifier is only there because we put it there. Grouping on the name
  // would merge two different variations into one purchase-order row.
  const rows = [
    { sku_id: 'sku-1', seller_sku: '', variation: 'Glass make up organiser',
      quantity: 1, sale_price: '12.88', status: 'IN_TRANSIT', order_id: 'o1' },
    { sku_id: 'sku-2', seller_sku: '', variation: 'Glass make up organiser',
      quantity: 1, sale_price: '19.90', status: 'IN_TRANSIT', order_id: 'o2' },
  ]
  const byKey = {}
  rows.forEach((r) => {
    const key = String(r.sku_id || r.seller_sku || r.variation || '?')
    byKey[key] = (byKey[key] || 0) + 1
  })
  eq(Object.keys(byKey).length, 2, 'two sku ids must stay two rows')
})

// ---------------------------------------------------------------------------
// Carrying an under-review variation forward.
//
// This is the path that lost a real SKU. B1 was pushed; eighteen minutes later
// B2 went up, TikTok's read did not include B1 because it was still under
// review, and the append rebuilt the product from that read — deleting it.
// TikTok removes any SKU whose id is absent from a partial_edit payload, so
// omitting one is not a no-op.
// ---------------------------------------------------------------------------
console.log('\nbuildAppendPayload_ — variations TikTok is not returning')

const keep = (o) =>
  Object.assign(
    { id: 'tt-b1', sellerSku: 'B1', valueName: 'B1 Blue Mug',
      skuImgUri: 'img-b1', priceAmount: '199', quantity: 1 },
    o,
  )

check('a carried-forward variation is in the payload, by its TikTok id', () => {
  const p = gs.buildAppendPayload_({ productId: 'p1', skus: [sku()] }, addition, [keep()])
  const ids = p.skus.map((s) => s.id)
  if (!ids.includes('tt-b1')) throw new Error('B1 was dropped: ' + JSON.stringify(ids))
})

check('it keeps its price, stock and photo', () => {
  const p = gs.buildAppendPayload_({ productId: 'p1', skus: [sku()] }, addition, [keep()])
  const b1 = p.skus.find((s) => s.id === 'tt-b1')
  eq(b1.price.amount, '199')
  eq(b1.inventory[0].quantity, 1)
  // An image is mandatory for every value of the primary attribute, so losing
  // it fails the whole edit rather than just that row.
  eq(b1.sales_attributes[0].sku_img.uri, 'img-b1')
})

check('the new variation is still added alongside it', () => {
  const p = gs.buildAppendPayload_({ productId: 'p1', skus: [sku()] }, addition, [keep()])
  eq(p.skus.length, 3, 'existing + carried forward + new')
  const added = p.skus.filter((s) => !s.id)
  eq(added.length, 1, 'exactly one SKU has no id')
  eq(added[0].seller_sku, addition.identifier)
})

check('nothing existing loses its id', () => {
  const p = gs.buildAppendPayload_({ productId: 'p1', skus: [sku()] }, addition, [keep()])
  const existing = p.skus.find((s) => s.seller_sku === 'A1')
  eq(existing.id, 'x')
})

check('with nothing to carry forward the payload is unchanged', () => {
  const withNone = gs.buildAppendPayload_({ productId: 'p1', skus: [sku()] }, addition, [])
  const withUndef = gs.buildAppendPayload_({ productId: 'p1', skus: [sku()] }, addition)
  eq(withNone.skus.length, 2)
  eq(JSON.stringify(withNone), JSON.stringify(withUndef), 'omitting the argument must not differ')
})

check('a carried-forward variation counts against the cap', () => {
  // Otherwise the cap is measured against a number smaller than what is being
  // sent, and TikTok refuses the whole edit one past it.
  const many = []
  for (let i = 0; i < 99; i++) many.push(sku({ id: 'id' + i, sellerSku: 'A' + i, valueName: 'A' + i }))
  throws(
    () => gs.buildAppendPayload_({ productId: 'p1', skus: many }, addition, [keep()], { maxSkus: 100 }),
    /LISTING_FULL/,
  )
  const more = []
  for (let i = 0; i < 149; i++) more.push(sku({ id: 'id' + i, sellerSku: 'A' + i, valueName: 'A' + i }))
  throws(
    () => gs.buildAppendPayload_({ productId: 'p1', skus: more }, addition, [keep()]),
    /LISTING_FULL/,
  )
})

check('one already visible is not carried forward twice', () => {
  // Guards the case where TikTok starts returning it between the read and the
  // decision to restore: two SKUs with the same value name fail the edit.
  const p = gs.buildAppendPayload_(
    { productId: 'p1', skus: [sku(), sku({ id: 'tt-b1', sellerSku: 'B1', valueName: 'B1 Blue Mug' })] },
    addition,
    [keep()],
  )
  eq(p.skus.filter((s) => s.id === 'tt-b1').length, 1)
})

check('a repeated identifier is still refused', () => {
  // The duplicate check must see carried-forward value names too, or an
  // identifier reused after a restore slips through.
  throws(
    () =>
      gs.buildAppendPayload_(
        { productId: 'p1', skus: [sku()] },
        { identifier: 'B1', variantName: 'Blue Mug', price: '9', stock: 1, imageUri: 'i' },
        [keep()],
      ),
    /already on this listing/,
  )
})

// ---------------------------------------------------------------------------
// Never restore something that was deleted on purpose.
//
// The carry-forward for under-review variations, taken alone, would have put a
// deleted variation back on the next push. B1 was deleted deliberately, and
// the first version of that code matched it on every condition: pushed, has an
// id, absent from the read. A SKU nobody wanted, live again, at whatever price
// it had, with nobody told.
//
// What separates the two is whether TikTok was ever seen returning it. Never
// seen means it may be pending. Seen and now gone means someone removed it.
// ---------------------------------------------------------------------------
console.log('\ncarry-forward eligibility')

const REVIEW_WINDOW_MS = 24 * 60 * 60 * 1000
const recent = new Date(Date.now() - 60_000).toISOString()
const old = new Date(Date.now() - 3 * REVIEW_WINDOW_MS).toISOString()

/** Mirrors the filter in addVariation_, so the rule is asserted in one place. */
function eligible(row, seen, addingIdentifier) {
  const cutoff = Date.now() - REVIEW_WINDOW_MS
  if (String(row.status) !== 'pushed') return false
  if (String(row.identifier) === addingIdentifier) return false
  if (seen[String(row.identifier)]) return false
  if (!String(row.tiktok_sku_id || '')) return false
  if (String(row.confirmed_at || '')) return false
  const pushedAt = Date.parse(String(row.pushed_at || row.created_at || ''))
  return !isNaN(pushedAt) && pushedAt >= cutoff
}

const row = (o) =>
  Object.assign(
    { identifier: 'B1', status: 'pushed', tiktok_sku_id: 'tt-b1',
      confirmed_at: '', pushed_at: recent },
    o,
  )

check('a variation TikTok has never shown is carried forward', () =>
  eq(eligible(row(), {}, 'B9'), true))

check('one confirmed live and now gone is NOT restored', () =>
  // This is B1. It was seen, then deleted.
  eq(eligible(row({ confirmed_at: recent }), {}, 'B9'), false))

check('one already marked removed is not restored', () =>
  eq(eligible(row({ status: 'removed', confirmed_at: recent }), {}, 'B9'), false))

check('one still unseen after a day is not carried forward forever', () =>
  // Past a day it was refused or lost. Carrying it into every later push grows
  // each payload and risks the whole edit for something not coming back.
  eq(eligible(row({ pushed_at: old }), {}, 'B9'), false))

check('one without a TikTok id cannot be kept by anything', () =>
  eq(eligible(row({ tiktok_sku_id: '' }), {}, 'B9'), false))

check('the variation being added is not also carried forward', () =>
  eq(eligible(row({ identifier: 'B9' }), {}, 'B9'), false))

check('one TikTok is already returning is left alone', () =>
  eq(eligible(row(), { B1: true }, 'B9'), false))

check('a row with no usable timestamp is not carried forward', () =>
  eq(eligible(row({ pushed_at: '', created_at: '' }), {}, 'B9'), false))

// ---------------------------------------------------------------------------
// Removing one variation on purpose.
//
// TikTok deletes any SKU absent from a partial_edit payload — the hazard every
// append defends against, used here as the mechanism. So the guard inverts:
// exactly one id may disappear, and it must be the target.
// ---------------------------------------------------------------------------
console.log('\nbuildRemovePayload_ — remove exactly one')

const three = [
  sku({ id: 'id-a', sellerSku: 'A1', valueName: 'A1 Red' }),
  sku({ id: 'id-b', sellerSku: 'A2', valueName: 'A2 Blue' }),
  sku({ id: 'id-c', sellerSku: 'A3', valueName: 'A3 Green' }),
]

check('the target is gone and nothing else is', () => {
  const p = gs.buildRemovePayload_({ productId: 'p', skus: three }, [], 'id-b')
  eq(p.skus.map((x) => x.id).sort(), ['id-a', 'id-c'])
  eq(p.removed.sellerSku, 'A2')
})

check('survivors keep price, stock, warehouse and image', () => {
  const p = gs.buildRemovePayload_({ productId: 'p', skus: three }, [], 'id-b')
  const a = p.skus.find((x) => x.id === 'id-a')
  eq(a.price.amount, '12.90')
  eq(a.inventory[0].quantity, 20)
  eq(a.inventory[0].warehouse_id, 'WH1')
  eq(a.sales_attributes[0].sku_img.uri, 'img1')
})

check('a pending variation is carried forward through a removal too', () => {
  // Removing A2 while B7 is under review must not also drop B7.
  const p = gs.buildRemovePayload_({ productId: 'p', skus: three }, [keep({ id: 'tt-b7', sellerSku: 'B7' })], 'id-b')
  if (!p.skus.some((x) => x.id === 'tt-b7')) throw new Error('B7 dropped')
})

check('refuses to remove the last variation', () =>
  throws(() => gs.buildRemovePayload_({ productId: 'p', skus: [three[0]] }, [], 'id-a'), /only variation/))

check('refuses a target TikTok is not showing', () =>
  // Under review, or never there — either way it cannot be removed by id yet.
  throws(() => gs.buildRemovePayload_({ productId: 'p', skus: three }, [], 'id-zzz'), /not on the listing/))

check('a survivor missing its warehouse stops the edit', () =>
  throws(
    () => gs.buildRemovePayload_({ productId: 'p', skus: [three[0], sku({ id: 'id-x', warehouseId: '' })] }, [], 'id-a'),
    /incomplete variation/,
  ))

check('the removed target is never re-added via carry-forward', () => {
  // If the target were also in alsoKeep (stale record), it must not sneak back.
  const p = gs.buildRemovePayload_({ productId: 'p', skus: three }, [keep({ id: 'id-b', sellerSku: 'A2' })], 'id-b')
  if (p.skus.some((x) => x.id === 'id-b')) throw new Error('target came back')
})

// --- Sheet header migration -------------------------------------------------
//
// The SKU tab gained tiktok_sku_id and confirmed_at while rows already existed.
// Reads map by position, so those rows came back shifted — an idempotency key
// where a TikTok sku id should be. This is the repair, and the cases are the
// real shapes found in the Sheet.

const OLD = ['a', 'b', 'e']
const NEW = ['a', 'b', 'c', 'd', 'e']

check('an old-shape row is re-laid-out by name, new columns blank', () => {
  const out = gs.relayoutRows_(OLD, NEW, [['1', '2', '5']])
  eq(JSON.stringify(out), JSON.stringify([['1', '2', '', '', '5']]))
})

check('a row already written in the new shape is kept as it is', () => {
  // Five values under a three-column header: only current code writes that.
  const out = gs.relayoutRows_(OLD, NEW, [['1', '2', '3', '4', '5']])
  eq(JSON.stringify(out), JSON.stringify([['1', '2', '3', '4', '5']]))
})

check('old and new shapes in the same tab each go to the right place', () => {
  const out = gs.relayoutRows_(OLD, NEW, [
    ['1', '2', '5', '', ''],        // old row, padded by getValues
    ['1', '2', '3', '4', '5'],      // new row
  ])
  eq(out[0][4], '5')
  eq(out[0][2], '')
  eq(out[1][2], '3')
})

check('a dropped column disappears and a reordered one follows its name', () => {
  const out = gs.relayoutRows_(['x', 'y', 'z'], ['z', 'x'], [['1', '2', '3']])
  eq(JSON.stringify(out), JSON.stringify([['3', '1']]))
})

check('identical headers change nothing', () => {
  const out = gs.relayoutRows_(NEW, NEW, [['1', '2', '3', '4', '5']])
  eq(JSON.stringify(out), JSON.stringify([['1', '2', '3', '4', '5']]))
})

// --- Export naming ------------------------------------------------------------

check('export filename carries when and who, and keeps the email readable', () => {
  const name = gs.exportFilename_('HOUZE - Purchase order 2026-09-04 to 2026-09-06', 'Brien Chua (brienchua@sheldonglobal.com)')
  if (!/^HOUZE - Purchase order 2026-09-04 to 2026-09-06 - requested \d{4}-\d{2}-\d{2} \d{4} by Brien Chua \(brienchua@sheldonglobal.com\)\.xlsx$/.test(name)) {
    throw new Error('unexpected name: ' + name)
  }
})

check('characters a filename cannot hold are removed, nothing else is', () => {
  eq(gs.fileSafe_('a/b\\c:d*e?f"g<h>i|j'), 'a b c d e f g h i j')
  eq(gs.fileSafe_('Table Matters - 7" bowl [Live]'), 'Table Matters - 7 bowl [Live]')
})

check('a Drive link in either shape yields its file id', () => {
  eq(gs.driveFileId_('https://drive.google.com/file/d/1HQpuxgbbspCgETgd5NziGiu5MhbtRZYS/view?usp=drivesdk'), '1HQpuxgbbspCgETgd5NziGiu5MhbtRZYS')
  eq(gs.driveFileId_('https://drive.google.com/open?id=1xSWKkHpiiwPT5W_eZVV-0lL2SzkeKghi'), '1xSWKkHpiiwPT5W_eZVV-0lL2SzkeKghi')
  eq(gs.driveFileId_(''), '')
})

check('the purchase-order photo is readable at 100% zoom', () => {
  // 96 px is roughly 2.5 cm on a laptop screen at 100%; below that two bowls
  // of the same shape cannot be told apart, which defeats the column.
  if (gs.PHOTO_PX < 96) throw new Error('photo too small: ' + gs.PHOTO_PX)
})

check('the listing id becomes a link Excel can open', () => {
  eq(gs.listingUrl_('1734903629786286062'), 'https://shop.tiktok.com/view/product/1734903629786286062?region=SG')
  eq(gs.listingLinkFormula_('1734903629786286062'),
     '=HYPERLINK("https://shop.tiktok.com/view/product/1734903629786286062?region=SG","1734903629786286062")')
  // A quote in a label would break the formula; it is dropped rather than trusted.
  eq(gs.listingLinkFormula_('1', 'a"b'), '=HYPERLINK("https://shop.tiktok.com/view/product/1?region=SG","ab")')
})

// --- Coded errors --------------------------------------------------------------

check('fail_ carries a code and extra fields; codeOf_ names the uncoded case', () => {
  const e = gs.fail_('TS-TST-01', 'boom', { listingId: 'x' })
  eq(e.message, 'boom'); eq(e.code, 'TS-TST-01'); eq(e.listingId, 'x')
  eq(gs.codeOf_(e), 'TS-TST-01')
  eq(gs.codeOf_(new Error('plain')), 'TS-UNC-00')
  eq(gs.codeOf_(null), 'TS-UNC-00')
})

check('ttReason_ keeps TikTok\'s own number next to its message', () => {
  eq(gs.ttReason_({ code: 12052262, message: 'Chinese characters are not supported' }),
     'Chinese characters are not supported (TikTok 12052262)')
  eq(gs.ttReason_({ code: 36009002 }), 'TikTok code 36009002')
  eq(gs.ttReason_(null), 'no response')
})

check('every error code is used exactly once and is in ERROR-CODES.md', () => {
  const codes = []
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.gs') || f === 'TikShopBackend.gs') continue
    const src = fs.readFileSync(path.join(DIR, f), 'utf8')
    for (const m of src.matchAll(/(?:fail_\(\s*|warn_\(\s*|code\s*[:=]\s*)'(TS-[A-Z]+-\d+)'/g)) codes.push(m[1])
  }
  if (codes.length < 50) throw new Error('too few codes found: ' + codes.length)
  const dupes = codes.filter((c, i) => codes.indexOf(c) !== i)
  if (dupes.length) throw new Error('duplicate codes: ' + dupes.join(', '))
  const doc = fs.readFileSync(path.join(DIR, 'ERROR-CODES.md'), 'utf8')
  const missing = codes.filter((c) => !doc.includes('`' + c + '`'))
  if (missing.length) throw new Error('not in ERROR-CODES.md (run build-error-codes.py): ' + missing.join(', '))
})

// --- Images for the export ---------------------------------------------------------
//
// Sheets refuses an inserted image over 2 MB OR over 1,000,000 pixels. The
// export on 7 Sep failed on the second limit with a 1600x1600 photo. These
// are the headers the measurement reads.

function pngBytes(w, h, pad = 100) {
  const b = new Array(pad).fill(0)
  ;[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].forEach((v, i) => (b[i] = v))
  b[16] = (w >>> 24) & 255; b[17] = (w >>> 16) & 255; b[18] = (w >>> 8) & 255; b[19] = w & 255
  b[20] = (h >>> 24) & 255; b[21] = (h >>> 16) & 255; b[22] = (h >>> 8) & 255; b[23] = h & 255
  return b
}
function jpegBytes(w, h) {
  // SOI, APP0 segment (16 bytes), then SOF0 with height/width, then padding.
  const b = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]
  for (let i = 0; i < 14; i++) b.push(0x4a)
  b.push(0xff, 0xc0, 0x00, 0x11, 0x08, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255)
  while (b.length < 100) b.push(0)
  return b
}

check('PNG and JPEG dimensions are read from the header', () => {
  eq(JSON.stringify(gs.imageDims_(pngBytes(1600, 1600))), JSON.stringify({ width: 1600, height: 1600 }))
  eq(JSON.stringify(gs.imageDims_(jpegBytes(400, 300))), JSON.stringify({ width: 400, height: 300 }))
  eq(gs.imageDims_([1, 2, 3]), null)
})

check('the 1600x1600 factory photo is refused for pixels, not bytes', () => {
  const fit = gs.sheetsImageFit_(pngBytes(1600, 1600))
  eq(fit.ok, false); eq(fit.code, 'TS-EXP-13')
  if (!/1600x1600/.test(fit.detail)) throw new Error(fit.detail)
})

check('a Drive-resized 400px copy fits', () => {
  const fit = gs.sheetsImageFit_(jpegBytes(400, 400))
  eq(fit.ok, true)
  if (400 * 400 > gs.SHEETS_IMAGE_MAX_PIXELS) throw new Error('limit constant wrong')
})

check('exactly one million pixels is allowed; one more is not', () => {
  eq(gs.sheetsImageFit_(pngBytes(1000, 1000)).ok, true)
  eq(gs.sheetsImageFit_(pngBytes(1001, 1000)).code, 'TS-EXP-13')
})

check('an oversized file is refused for bytes before anything else', () => {
  const big = pngBytes(10, 10, 2 * 1024 * 1024 + 1)
  eq(gs.sheetsImageFit_(big).code, 'TS-EXP-11')
})

check('an unrecognised format is refused rather than guessed', () => {
  const webp = new Array(100).fill(0); 'RIFF'.split('').forEach((c, i) => (webp[i] = c.charCodeAt(0)))
  eq(gs.sheetsImageFit_(webp).code, 'TS-EXP-12')
  eq(gs.sheetsImageFit_([]).code, 'TS-EXP-10')
})

check('photo sources are tried best-first: our photo, then TikTok — never the old thumb (29 Nov)', () => {
  // The "<id> - thumb" copies are being deleted from Drive; a thumb link left
  // on an old row must not be tried, or every row pays a dead read first.
  const ours = { thumb: 'https://drive.google.com/file/d/T1/view', photo: 'https://drive.google.com/file/d/P1/view' }
  const c = gs.photoCandidates_(ours, { sku_image: 'https://p16.example/x.jpeg' })
  eq(c.map((x) => x.source).join(','), 'photo,tiktok')
  eq(c[0].fileId, 'P1'); eq(Boolean(c[0].direct), false)
  eq(c[1].url, 'https://p16.example/x.jpeg')
  eq(c.some((x) => x.fileId === 'T1'), false)
  // A row that had only a thumb has nothing of ours left.
  eq(gs.photoCandidates_({ thumb: 'https://drive.google.com/file/d/T2/view' }, {}).length, 0)
})

check("Drive's thumbnail link is asked for at the export size, uncropped", () => {
  eq(gs.driveSizedLink_('https://lh3.googleusercontent.com/abc=s220', 400), 'https://lh3.googleusercontent.com/abc=s400')
  eq(gs.driveSizedLink_('https://lh3.googleusercontent.com/abc=s220-c', 400), 'https://lh3.googleusercontent.com/abc=s400')
  eq(gs.driveSizedLink_('https://lh3.googleusercontent.com/abc', 400), 'https://lh3.googleusercontent.com/abc=s400')
})

check('the photo index reads photo_url only; photo_thumb_url is never consulted (29 Nov)', () => {
  const H = ['listing_id', 'identifier', 'photo_url', 'photo_thumb_url']
  const rows = [
    ['L7', 'A1', 'https://drive.google.com/file/d/P1/view', 'https://drive.google.com/file/d/T1/view'],
    ['L7', 'B2', '', 'https://drive.google.com/file/d/T2/view'],
  ]
  const real = gs.__headers('SKUs'), realSheet = gs.__getSheetImpl()
  try {
    gs.__setHeaders('SKUs', H)
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      getRange: () => ({ getValues: () => rows.map((r) => r.slice()), setFontWeight() { return this } }),
    }))
    gs.invalidateRead_(); CACHE.store = {}
    const idx = gs.photoIndex_('L7')
    eq(idx, { A1: { photo: 'https://drive.google.com/file/d/P1/view' } })
  } finally {
    gs.__setHeaders('SKUs', real); gs.__setSheetImpl(realSheet); gs.invalidateRead_(); CACHE.store = {}
  }
})

check('a variation this app never listed still has TikTok\'s image to resize', () => {
  const c = gs.photoCandidates_(undefined, { sku_image: 'https://p16.example/y.jpeg' })
  eq(c.length, 1); eq(c[0].source, 'tiktok')
  eq(gs.photoCandidates_(undefined, {}).length, 0)
})

check('the Drive resize sits well under the pixel cap', () => {
  if (gs.PHOTO_FETCH_PX * gs.PHOTO_FETCH_PX * 4 > gs.SHEETS_IMAGE_MAX_PIXELS) throw new Error('too close to the cap')
})

// --- Recovering the identifier when TikTok leaves seller_sku blank -----------------

check('the identifier is read off the front of a variation name, both apps\' styles', () => {
  eq(gs.identifierFromVariation_('F21-Segretto cast iron Mint'), 'F21')
  eq(gs.identifierFromVariation_('B6 Silver Magnetic Charging Stand'), 'B6')
  eq(gs.identifierFromVariation_('F2-B1F1 Popcon medium pink with LED '), 'F2')
  eq(gs.identifierFromVariation_('  hz12: thing'), 'HZ12')
})

check('names without an identifier yield blank, never a guess', () => {
  eq(gs.identifierFromVariation_('Floral Blue'), '')
  eq(gs.identifierFromVariation_('3 Tier, White'), '')
  eq(gs.identifierFromVariation_('Default'), '')
  eq(gs.identifierFromVariation_('Smoke Grey & White, 55L - 51*36*30cm, 3 PCS'), '')
  eq(gs.identifierFromVariation_('ABCD12 four letters is not the scheme'), '')
  eq(gs.identifierFromVariation_('F21Segretto no separator'), '')
  eq(gs.identifierFromVariation_(''), '')
})

check('the resolution note names each source and the unresolved count', () => {
  eq(gs.describeResolution_({ sibling: 2, sheet: 0, tiktok: 3, name: 12, unresolved: 1 }),
     '2 from sibling lines, 3 from TikTok, 12 from names, 1 unresolved')
  eq(gs.describeResolution_({ sibling: 0, sheet: 0, tiktok: 0, name: 0, unresolved: 0 }), '')
})

// --- Backend sessions ----------------------------------------------------------------
//
// A Google token lives an hour; the backend's own session lasts a working day.
// The token must be unforgeable, unexpired and name exactly one account.

check('a session round-trips and names the account', () => {
  const tok = gs.signSession_({ e: 'judy@sheldonglobal.com', n: 'Judy', x: 1_800_000_000_000 }, 'secret-A')
  const r = gs.readSession_(tok, 'secret-A', 1_700_000_000_000)
  eq(r.ok, true); eq(r.email, 'judy@sheldonglobal.com'); eq(r.name, 'Judy'); eq(r.expires_at, 1_800_000_000_000)
})

check('a session past its expiry is refused with its own code', () => {
  const tok = gs.signSession_({ e: 'a@b.c', n: '', x: 1000 }, 'k')
  eq(gs.readSession_(tok, 'k', 1001).code, 'SESSION_EXPIRED')
  eq(gs.readSession_(tok, 'k', 1000).code, 'SESSION_EXPIRED')
  eq(gs.readSession_(tok, 'k', 999).ok, true)
})

check('a session signed with another secret, or edited, is invalid', () => {
  const tok = gs.signSession_({ e: 'a@b.c', n: '', x: 9e12 }, 'k1')
  eq(gs.readSession_(tok, 'k2', 0).code, 'SESSION_INVALID')
  const [body, sig] = tok.split('.')
  const forged = Buffer.from(JSON.stringify({ e: 'admin@b.c', n: '', x: 9e12 })).toString('base64url') + '.' + sig
  eq(gs.readSession_(forged, 'k1', 0).code, 'SESSION_INVALID')
  eq(gs.readSession_(body, 'k1', 0).code, 'SESSION_INVALID')
  eq(gs.readSession_('', 'k1', 0).code, 'SESSION_INVALID')
  eq(gs.readSession_('a.b.c', 'k1', 0).code, 'SESSION_INVALID')
})

check('issueSession_ lasts fourteen hours and verifySession_ accepts it', () => {
  eq(gs.SESSION_TTL_MS, 14 * 3600 * 1000)
  const issued = gs.issueSession_({ email: 'brienchua@sheldonglobal.com', name: 'Brien Chua' })
  const r = gs.verifySession_(issued.session_token)
  eq(r.ok, true); eq(r.email, 'brienchua@sheldonglobal.com')
  const left = new Date(issued.session_expires_at).getTime() - Date.now()
  if (left < 13.9 * 3600 * 1000 || left > 14.1 * 3600 * 1000) throw new Error('ttl off: ' + left)
})

check('normaliseRole_ trims and lowercases whatever was typed in the Sheet', () => {
  eq(gs.normaliseRole_('Lister'), 'lister')
  eq(gs.normaliseRole_(' ADMIN '), 'admin')
  eq(gs.normaliseRole_('Blocked'), 'blocked')
  eq(gs.normaliseRole_(''), '')
  eq(gs.normaliseRole_(null), '')
  eq(gs.normaliseRole_(undefined), '')
})

check('a role typed with a capital letter still grants access', () => {
  // The bug this exists to stop: the Users tab is a spreadsheet somebody edits
  // by hand, so "Lister" and "Admin" turn up. Every check that lowercased kept
  // working and every check that did not locked the person out silently, which
  // is the worst split available: access looks granted in the Sheet and is
  // refused by the app.
  eq(gs.isAdmin_({ role: 'Admin' }), true)
  eq(gs.isAdmin_({ role: ' admin ' }), true)
  eq(gs.isAdmin_({ role: 'ADMIN' }), true)
  eq(gs.canList_({ role: 'Lister' }), true)
  eq(gs.canList_({ role: 'Admin' }), true)
})

check('and a role that is not admin still is not', () => {
  eq(gs.isAdmin_({ role: 'lister' }), false)
  eq(gs.isAdmin_({ role: 'administrator' }), false)
  eq(gs.isAdmin_({ role: '' }), false)
  eq(gs.isAdmin_(null), false)
  eq(gs.isAdmin_(undefined), false)
  eq(gs.canList_({ role: 'pending' }), false)
  eq(gs.canList_({ role: 'blocked' }), false)
  eq(gs.canList_(null), false)
})

check("skuImageUrl_ reads TikTok's 202309 shape, not the 202306 one", () => {
  // The real 202309 sku_img. `thumb_urls` is a 300px resize of a few KB and a
  // listing puts twenty-five of them on a phone, so it wins over `urls`.
  eq(gs.skuImageUrl_({ sku_img: {
    height: 600, width: 600, uri: 'tos-x/abc',
    thumb_urls: ['https://cdn/thumb.jpeg'], urls: ['https://cdn/full.jpeg'],
  } }), 'https://cdn/thumb.jpeg')
  eq(gs.skuImageUrl_({ sku_img: { uri: 'tos-x/abc', urls: ['https://cdn/full.jpeg'] } }), 'https://cdn/full.jpeg')
})

check('skuImageUrl_ returns nothing rather than throwing on every empty shape', () => {
  eq(gs.skuImageUrl_({}), '')
  eq(gs.skuImageUrl_({ sku_img: null }), '')
  eq(gs.skuImageUrl_({ sku_img: {} }), '')
  eq(gs.skuImageUrl_({ sku_img: { uri: 'tos-x/abc' } }), '')
  eq(gs.skuImageUrl_({ sku_img: { thumb_urls: [], urls: [] } }), '')
  eq(gs.skuImageUrl_({ sku_img: { thumb_urls: [''], urls: ['https://cdn/full.jpeg'] } }), 'https://cdn/full.jpeg')
  eq(gs.skuImageUrl_(null), '')
  eq(gs.skuImageUrl_(undefined), '')
})

check('the deprecated 202306 url_list spelling is not read anywhere', () => {
  // The class, not the instance. `url_list` silently yields undefined against
  // a 202309 response, so nothing errors and every image is simply blank —
  // which is how one wrong field name survived a fortnight and a full audit.
  const fs = require('fs')
  const dir = __dirname + '/..'
  const offenders = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.gs') || name === 'TikShopBackend.gs') continue
    const text = fs.readFileSync(dir + '/' + name, 'utf8')
    text.split('\n').forEach((line, i) => {
      // Prose about the bug is allowed; reading the field is not.
      if (/^\s*(\*|\/\/)/.test(line)) return
      if (/url_list/.test(line)) offenders.push(name + ':' + (i + 1))
    })
  }
  eq(offenders.join(', '), '')
})

/**
 * The sold count a factory is paid against.
 *
 * It used to be `stock_we_set - stock_TikTok_has`, which is wrong the moment
 * anybody changes stock: topping a variation up by five made three genuine
 * sales read as zero. Now it is counted from order line items, which are
 * append-only and cannot be moved by any stock write.
 */
const line = (over) => Object.assign({
  order_id: 'o1', listing_id: 'L', shop_id: 'HZ', sku_id: '9001', seller_sku: 'L5',
  variation: 'L5 Basket', sku_image: '', quantity: 1, sale_price: '10.00',
  status: 'AWAITING_SHIPMENT', created_epoch: 1000,
}, over)

check('one line item is one unit, so three of a SKU is three', () => {
  // A TikTok order line carries no quantity field, so buying three produces
  // three lines and the sync records quantity 1 on each.
  const g = gs.groupVariationSales_([line({}), line({ order_id: 'o2' }), line({ order_id: 'o3' })])
  eq(g['9001'].units, 3)
  eq(g['9001'].revenue, 30)
})

check('cancelled and unpaid are split out, never netted off the sold count', () => {
  const g = gs.groupVariationSales_([
    line({}),
    line({ order_id: 'o2', status: 'CANCELLED' }),
    line({ order_id: 'o3', status: 'UNPAID' }),
  ])
  eq(g['9001'].units, 1)
  eq(g['9001'].unsold_units, 2)
  // Revenue counts only what was actually sold.
  eq(g['9001'].revenue, 10)
})

check('two variations are kept apart by sku_id even when the name matches', () => {
  // Keying on the name would merge them into one row of a purchase order,
  // which is the expensive version of this mistake.
  const g = gs.groupVariationSales_([
    line({ sku_id: '9001', seller_sku: 'L5' }),
    line({ sku_id: '9002', seller_sku: 'L6', order_id: 'o2' }),
  ])
  eq(Object.keys(g).length, 2)
  eq(g['9001'].units, 1)
  eq(g['9002'].units, 1)
})

check('a Seller Center line with no seller_sku is still counted, under its id', () => {
  const g = gs.groupVariationSales_([line({ seller_sku: '', sku_id: '9003' })])
  eq(g['9003'].units, 1)
  eq(g['9003'].seller_sku, '')
})

check('the index can be matched by TikTok id or by identifier', () => {
  const idx = gs.salesIndex_(gs.groupVariationSales_([
    line({}),
    line({ order_id: 'o2', status: 'CANCELLED' }),
  ]))
  // A variation this app listed matches either way.
  eq(gs.salesFor_(idx, '9001', 'L5').units, 1)
  eq(gs.salesFor_(idx, '', 'L5').units, 1)
  eq(gs.salesFor_(idx, '9001', '').unsold, 1)
  // The id wins, because it is the only key guaranteed unique.
  eq(gs.salesFor_(idx, '9001', 'WRONG').units, 1)
})

check('an identifier owned by another TikTok id is not handed to a second row', () => {
  // Review, 29 Nov: a row with its own TikTok id and no orders under it fell
  // back to the identifier and took the other variation's sales, so the
  // listing's totals counted them twice.
  const idx = gs.salesIndex_(gs.groupVariationSales_([line({})]))
  eq(gs.salesFor_(idx, '9001', 'L5').units, 1)
  eq(gs.salesFor_(idx, '7777', 'L5'), null)
  // With no TikTok id at all, the identifier is all there is.
  eq(gs.salesFor_(idx, '', 'L5').units, 1)
})

check('no orders for a variation reads as unknown, not as zero sold', () => {
  // The screen renders null as "no sold figure" and 0 as "none sold". A
  // listing whose orders have never been synced must not claim nothing sold.
  const idx = gs.salesIndex_(gs.groupVariationSales_([]))
  eq(gs.salesFor_(idx, '9001', 'L5'), null)
  eq(gs.salesFor_(null, '9001', 'L5'), null)
  eq(gs.salesFor_(idx, '', ''), null)
})

check('a stock change cannot move the sold count, which was the whole point', () => {
  // The old arithmetic: stock_set 10, TikTok says 15 after a top-up, so
  // 10 - 15 = -5, clamped to 0. Three real sales reported as none.
  eq(Math.max(0, 10 - 15), 0)
  // The new one reads the same three lines regardless of any stock level.
  const lines = [line({}), line({ order_id: 'o2' }), line({ order_id: 'o3' })]
  eq(gs.salesIndex_(gs.groupVariationSales_(lines))['id:9001'].units, 3)
})

/**
 * Stock changes. TikTok's endpoint REPLACES the quantity — established against
 * the real API on 8 Sep, B15 at 21 with two writes of 5 landing at 5 both
 * times — so every guard in front of it matters more than usual.
 */
check('stock has to be a whole number in TikTok\'s documented range', () => {
  eq(gs.checkStockTotal_(1), 1)
  eq(gs.checkStockTotal_(99999), 99999)
  var threw = function (n) {
    try { gs.checkStockTotal_(n); return '' } catch (e) { return gs.codeOf_(e) }
  }
  // The floor is 1, not 0. There is no documented way to zero a variation, and
  // a clamp to 1 would leave one phantom unit sellable on something meant to
  // be off sale — so it refuses instead.
  eq(threw(0), 'TS-STK-04')
  eq(threw(-5), 'TS-STK-04')
  eq(threw(100000), 'TS-STK-04')
  eq(threw(2.5), 'TS-STK-04')
  eq(threw(NaN), 'TS-STK-04')
  eq(threw(Infinity), 'TS-STK-04')
})

check('a stock change refuses a variation TikTok is not returning', () => {
  // Under review is the case: TikTok omits such a variation from a read, so
  // there is nothing to write to and the app must say so rather than send.
  var live = { skus: [{ sellerSku: 'A1', id: '9001', warehouseId: 'W1', quantity: 5 }] }
  eq(gs.skuForStock_(live, 'A1').id, '9001')
  try { gs.skuForStock_(live, 'B99'); throw new Error('accepted a missing variation') }
  catch (e) { eq(gs.codeOf_(e), 'TS-STK-02') }
})

check('a stock change refuses a variation with no warehouse', () => {
  var live = { skus: [{ sellerSku: 'A1', id: '9001', warehouseId: '', quantity: 0, inventories: [] }] }
  try { gs.skuForStock_(live, 'A1'); throw new Error('accepted a warehouseless variation') }
  catch (e) { eq(gs.codeOf_(e), 'TS-STK-03') }
  // One warehouse recorded only in the array is still a warehouse.
  var ok = { skus: [{ sellerSku: 'A1', id: '9001', warehouseId: '', inventories: [{ warehouse_id: 'W1', quantity: 3 }] }] }
  eq(gs.skuForStock_(ok, 'A1').id, '9001')
})

check('seqOf_ reads the number only for a whole-prefix match', () => {
  // The counter behind identifier reservation. A prefix that claims the wrong
  // series hands out a number already in use, and two phones say the same SKU
  // on air — which is the failure the reservation exists to stop.
  eq(gs.seqOf_('B74', 'B'), 74)
  eq(gs.seqOf_('b74', 'B'), 74)
  eq(gs.seqOf_('HZE12', 'HZE'), 12)
  // "B" must not claim "BX7", or switching prefix mid-stream drags the old
  // series along with it.
  eq(gs.seqOf_('BX7', 'B'), 0)
  eq(gs.seqOf_('L11', 'B'), 0)
  eq(gs.seqOf_('B', 'B'), 0)
  eq(gs.seqOf_('', 'B'), 0)
  eq(gs.seqOf_('B74', ''), 0)
  eq(gs.seqOf_(null, 'B'), 0)
})

check('a Seller Center variation can be addressed by TikTok id alone', () => {
  // It has no seller_sku of ours, which is why its stock used to be
  // read-only. Most of a long-running listing is these.
  const live = { skus: [
    { sellerSku: 'B70', id: '9001', warehouseId: 'W1', quantity: 3 },
    { sellerSku: '', id: '9002', warehouseId: 'W1', quantity: 5, valueName: 'Miracle Drying Rack' },
  ] }
  eq(gs.skuForStock_(live, '', '9002').valueName, 'Miracle Drying Rack')
  // The id wins when both are given, because it is the unique one.
  eq(gs.skuForStock_(live, 'B70', '9002').id, '9002')
  eq(gs.skuForStock_(live, 'B70', '').id, '9001')
  try { gs.skuForStock_(live, '', '9999'); throw new Error('accepted an unknown id') }
  catch (e) { eq(gs.codeOf_(e), 'TS-STK-02') }
})

/**
 * Every SKU TikTok shows must reach the screen exactly once.
 *
 * Brien, 15 Sep: Seller Centre showed B74, B75 and A2 on listing I12. The app
 * drew A2 alone — and its own header said 3/100 directly above a list of one,
 * which is the contradiction that gave the bug away. Two independent faults
 * had to line up, so both are pinned here.
 */
const GRACE = 10 * 60 * 1000
const HOUR_AGO = new Date(Date.now() - 3600_000).toISOString()

check('a variation TikTok is showing again is no longer removed', () => {
  // B74 was wrongly marked on an earlier refresh. TikTok is serving it.
  const rows = [
    { sku_id: 'r1', identifier: 'B74', status: 'removed', confirmed_at: HOUR_AGO, tiktok_sku_id: '1' },
    { sku_id: 'r2', identifier: 'A2', status: 'pushed', confirmed_at: HOUR_AGO, tiktok_sku_id: '2' },
  ]
  const live = [{ sellerSku: 'B74', id: '1' }, { sellerSku: 'A2', id: '2' }]
  const updates = gs.skuRowUpdates_(rows, live, 'NOW', Date.now())
  eq(updates.length, 1)
  eq(updates[0].sku_id, 'r1')
  eq(updates[0].status, 'pushed')
  // The stale reason has to go with it, or the row still reads as deleted.
  eq(updates[0].error, '')
})

check('a variation still absent stays removed, and is not re-marked', () => {
  const rows = [{ sku_id: 'r1', identifier: 'B74', status: 'removed', confirmed_at: HOUR_AGO, tiktok_sku_id: '1' }]
  eq(gs.skuRowUpdates_(rows, [], 'NOW', Date.now()).length, 0)
})

check('a confirmed variation that vanishes is marked removed, after the grace period', () => {
  const rows = [{ sku_id: 'r1', identifier: 'B74', status: 'pushed', confirmed_at: HOUR_AGO, tiktok_sku_id: '1' }]
  const updates = gs.skuRowUpdates_(rows, [], 'NOW', Date.now())
  eq(updates.length, 1)
  eq(updates[0].status, 'removed')
})

check('a variation pushed seconds ago is not judged gone', () => {
  // The grace period. Marking this wrongly really deletes: a removed row is
  // dropped from the carry-forward, and TikTok deletes any SKU absent from a
  // partial edit.
  const justNow = new Date(Date.now() - (GRACE - 5000)).toISOString()
  const rows = [{ sku_id: 'r1', identifier: 'B74', status: 'pushed', confirmed_at: justNow, tiktok_sku_id: '1' }]
  eq(gs.skuRowUpdates_(rows, [], 'NOW', Date.now()).length, 0)
})

check('a first sighting stamps the id and the time, and only once', () => {
  const rows = [{ sku_id: 'r1', identifier: 'B74', status: 'pushed', confirmed_at: '', tiktok_sku_id: '' }]
  const live = [{ sellerSku: 'B74', id: '77' }]
  const first = gs.skuRowUpdates_(rows, live, 'NOW', Date.now())
  eq(first.length, 1)
  eq(first[0].tiktok_sku_id, '77')
  eq(first[0].confirmed_at, 'NOW')
  // Nothing left to write on the next refresh.
  const settled = [{ sku_id: 'r1', identifier: 'B74', status: 'pushed', confirmed_at: HOUR_AGO, tiktok_sku_id: '77' }]
  eq(gs.skuRowUpdates_(settled, live, 'NOW', Date.now()).length, 0)
})

check('a variation of ours whose seller_sku was changed in Seller Center is not marked removed', () => {
  // Matched on seller_sku alone, it vanished from the match and was marked
  // removed ten minutes later, while it was still on sale.
  const rows = [{ sku_id: 'r1', identifier: 'B74', status: 'pushed', confirmed_at: HOUR_AGO, tiktok_sku_id: '77' }]
  eq(gs.skuRowUpdates_(rows, [{ sellerSku: '', id: '77' }], 'NOW', Date.now()), [])
  eq(gs.skuRowUpdates_(rows, [{ sellerSku: 'B74-renamed', id: '77' }], 'NOW', Date.now()), [])
  // And one that really has gone still is.
  eq(gs.skuRowUpdates_(rows, [{ sellerSku: 'B75', id: '78' }], 'NOW', Date.now()).map((u) => u.status), ['removed'])
})

check('only rows the screen actually draws suppress the external fallback', () => {
  // The second fault. `variants` renders pushed rows and nothing else, but the
  // suppression set was built from EVERY row — so a row in any other state
  // hid a live variation from both paths at once.
  const rows = [
    { sku_id: 'r1', identifier: 'A2', status: 'pushed' },
    { sku_id: 'r2', identifier: 'B74', status: 'removed' },
    { sku_id: 'r3', identifier: 'B75', status: 'error' },
    { sku_id: 'r4', identifier: 'B76', status: 'queued' },
  ]
  const skus = ['A2', 'B74', 'B75', 'B76'].map((x, i) => ({ id: String(i + 1), sellerSku: x }))
  const { claimed } = gs.pairRows_(rows, skus)
  eq(claimed['id:1'], 'pushed')
  // Each of these is on TikTok. None of them is drawn as ours, so each must
  // fall through to the external path rather than disappearing.
  eq(claimed['id:2'] === 'pushed', false)
  eq(claimed['id:3'], undefined)
  eq(claimed['id:4'], undefined)
})

check('nothing is drawn twice: each SKU belongs to at most one row', () => {
  // Rows A1 (9001) and B2 (9002). In Seller Center 9002 is deleted and 9001's
  // seller_sku "corrected" to B2. A1 is 9001 by id; B2 must not fall back to
  // 9001 by seller_sku as well, or one SKU is drawn twice and a stock tap on B2
  // changes A1's.
  const rows = [
    { sku_id: 'a', identifier: 'A1', status: 'pushed', tiktok_sku_id: '9001' },
    { sku_id: 'b', identifier: 'B2', status: 'pushed', tiktok_sku_id: '9002' },
  ]
  const { byRow } = gs.pairRows_(rows, [{ id: '9001', sellerSku: 'B2' }])
  eq(byRow.a && byRow.a.id, '9001')
  eq(byRow.b, undefined)
})

check('a row whose id TikTok has is that SKU, never another by seller_sku', () => {
  // 9001 renamed away from A1, and another SKU 9050 given seller_sku A1: the
  // A1 row is 9001, and 9050 is left to be drawn as an external.
  const rows = [{ sku_id: 'a', identifier: 'A1', status: 'pushed', tiktok_sku_id: '9001' }]
  const { byRow, claimed } = gs.pairRows_(rows, [{ id: '9001', sellerSku: 'A1-old' }, { id: '9050', sellerSku: 'A1' }])
  eq(byRow.a.id, '9001')
  eq(claimed['id:9050'], undefined)
})

check('a restored variation is not claimed by the removed row it replaced', () => {
  const rows = [
    { sku_id: 'old', identifier: 'B2', status: 'removed', tiktok_sku_id: '7777' },
    { sku_id: 'new', identifier: 'B2', status: 'pushed', tiktok_sku_id: '9002' },
  ]
  const { byRow } = gs.pairRows_(rows, [{ id: '9002', sellerSku: 'B2' }])
  eq(byRow.new.id, '9002')
  eq(byRow.old, undefined)
})

check('two rows of one identifier stamped with the same id by an older build each find their own SKU', () => {
  // An older build filled x's missing id from whichever B74 SKU it saw last —
  // here y's 7402. The shared id goes to the row whose name it carries, and x
  // finds 7401 by its own name. Nothing inferred is written back, and neither
  // row is marked removed.
  const rows = [
    { sku_id: 'x', identifier: 'B74', variant: 'B74 red', status: 'pushed', tiktok_sku_id: '7402', confirmed_at: HOUR_AGO },
    { sku_id: 'y', identifier: 'B74', variant: 'B74 blue', status: 'pushed', tiktok_sku_id: '7402', confirmed_at: HOUR_AGO },
  ]
  const skus = [{ id: '7401', sellerSku: 'B74', valueName: 'B74 red' }, { id: '7402', sellerSku: 'B74', valueName: 'B74 blue' }]
  const { byRow } = gs.pairRows_(rows, skus)
  eq([byRow.x.id, byRow.y.id], ['7401', '7402'])
  eq(gs.skuRowUpdates_(rows, skus, 'NOW', Date.now()), [])
})

check('a shared id that is the OLDER row\'s SKU still goes to the older row, in either read order', () => {
  // The case "the newer row wins" got wrong: X's own SKU is 100, and the build
  // that stamped Y copied X's. Y showed X's stock, and Remove on Y deleted X.
  const rows = [
    { sku_id: 'X', identifier: 'B74', variant: 'B74 4 tier', status: 'pushed', tiktok_sku_id: '100', confirmed_at: HOUR_AGO },
    { sku_id: 'Y', identifier: 'B74', variant: 'B74 Whirl', status: 'pushed', tiktok_sku_id: '100', confirmed_at: HOUR_AGO },
  ]
  const tier = { id: '100', sellerSku: 'B74', valueName: 'B74 4 tier' }
  const whirl = { id: '200', sellerSku: 'B74', valueName: 'B74 Whirl' }
  ;[rows, rows.slice().reverse()].forEach((sheet) => [[tier, whirl], [whirl, tier]].forEach((skus) => {
    const order = sheet.map((r) => r.sku_id).join() + ' / ' + skus.map((s) => s.id).join()
    const { byRow } = gs.pairRows_(sheet, skus)
    eq([byRow.X.id, byRow.Y.id], ['100', '200'], order)
    eq(gs.skuRowUpdates_(sheet, skus, 'NOW', Date.now()), [], order)
  }))
  // 100 deleted: Y is still 200 by its name, and X — whose SKU is gone — is
  // marked removed once the grace period is over.
  const { byRow } = gs.pairRows_(rows, [whirl])
  eq([byRow.X, byRow.Y.id], [undefined, '200'])
  eq(gs.skuRowUpdates_(rows, [whirl], 'NOW', Date.now()).map((u) => [u.sku_id, u.status]), [['X', 'removed']])
})

check('names are compared as TikTok compares them: case and spacing aside', () => {
  const rows = [{ sku_id: 'a', identifier: 'B74', variant: ' b74  RED ', status: 'pushed', tiktok_sku_id: '' }]
  const { byRow } = gs.pairRows_(rows, [{ id: '1', sellerSku: '', valueName: 'B74 red' }, { id: '2', sellerSku: 'B74', valueName: 'B74 blue' }])
  eq(byRow.a.id, '1')
})

check('a row whose own SKU is gone is not matched to another SKU by seller_sku', () => {
  // A1 (8001) deleted in Seller Center, and a new SKU given seller_sku A1
  // there. That SKU is not ours: it is drawn as an external, and A1 — listed
  // or removed — is not paired with it, nor brought back from Removed.
  const sku = { id: '9050', sellerSku: 'A1', valueName: 'Something new' }
  const listed = [{ sku_id: 'a', identifier: 'A1', variant: 'A1 item', status: 'pushed', tiktok_sku_id: '8001', confirmed_at: HOUR_AGO }]
  const one = gs.pairRows_(listed, [sku])
  eq([one.byRow.a, one.claimed['id:9050']], [undefined, undefined])
  eq(gs.skuRowUpdates_(listed, [sku], 'NOW', Date.now()).map((u) => u.status), ['removed'])
  const gone = [Object.assign({}, listed[0], { status: 'removed' })]
  eq(gs.pairRows_(gone, [sku]).byRow.a, undefined)
  eq(gs.skuRowUpdates_(gone, [sku], 'NOW', Date.now()), [])
})

check('the Sheet settles: a refresh never flips a row between Listed and Removed', () => {
  // Two rows hold 2, and an older row with no id shares their seller_sku.
  // seller_sku gave 2 to the id-less row, which got 2's id and so a hold on
  // it; the removed row then took 2 back and was lifted, and round it went.
  const rows = [
    { sku_id: 'p', identifier: 'A1', variant: 'A1 Red Plate', status: 'pushed', tiktok_sku_id: '2', confirmed_at: HOUR_AGO },
    { sku_id: 'q', identifier: 'A1', variant: 'A1 Tea Cup', status: 'pushed', tiktok_sku_id: '2', confirmed_at: HOUR_AGO },
    { sku_id: 'r', identifier: 'A1', variant: 'A1 Tall Vase', status: 'pushed', tiktok_sku_id: '', confirmed_at: '' },
  ]
  const skus = [{ id: '2', sellerSku: 'A1', valueName: 'Bundle' }]
  eq(gs.pairRows_(rows, skus).byRow.r, undefined, 'a SKU whose id a row holds is not given away by seller_sku')
  let sheet = rows.map((r) => Object.assign({}, r))
  const seen = []
  for (let pass = 0; pass < 5; pass++) {
    const later = Date.now() + pass * 3600_000
    gs.skuRowUpdates_(sheet, skus, new Date(later).toISOString(), later).forEach((u) => {
      sheet = sheet.map((r) => (r.sku_id === u.sku_id ? Object.assign({}, r, u) : r))
    })
    seen.push(sheet.map((r) => r.status).join())
  }
  eq(seen, Array(5).fill('pushed,pushed,pushed'))
  // A removed row does not take an id that listed rows still hold, unsettled.
  const withRemoved = rows.slice(0, 2).concat([{ sku_id: 'z', identifier: 'A1', variant: 'A1 Old', status: 'removed', tiktok_sku_id: '2' }])
  eq(gs.pairRows_(withRemoved, skus).byRow.z, undefined)
})

check('a name two SKUs share pairs neither', () => {
  // A Seller Center listing with colour and size: the read gives the first
  // option only, so Red/S and Red/M both read "Red".
  const rows = [{ sku_id: 'a', identifier: 'C1', variant: 'Red', status: 'pushed', tiktok_sku_id: '' }]
  const skus = [{ id: '1', sellerSku: '', valueName: 'Red' }, { id: '2', sellerSku: '', valueName: 'Red' }]
  eq(gs.pairRows_(rows, skus).byRow.a, undefined)
  eq(gs.pairRows_(rows, skus.slice(1)).byRow.a.id, '2')
})

check('a row the evidence does not settle is left unpaired, never guessed', () => {
  // Two rows hold 7402, and nothing names either of them: neither is paired,
  // so 7402 is drawn as an external under TikTok's own figures — and neither
  // row is marked removed while the SKU its id names is on sale.
  const rows = [
    { sku_id: 'x', identifier: 'B74', status: 'pushed', tiktok_sku_id: '7402', confirmed_at: HOUR_AGO },
    { sku_id: 'y', identifier: 'B74', status: 'pushed', tiktok_sku_id: '7402', confirmed_at: HOUR_AGO },
  ]
  const skus = [{ id: '7402', sellerSku: 'B74' }]
  const { byRow, claimed } = gs.pairRows_(rows, skus)
  eq([byRow.x, byRow.y, claimed['id:7402']], [undefined, undefined, undefined])
  eq(gs.skuRowUpdates_(rows, skus, 'NOW', Date.now()), [])
  // By seller_sku alone, with rows written before we kept the id: two rows
  // and one SKU, or one row and two SKUs, is a guess, so neither is paired.
  const p = { sku_id: 'p', identifier: 'B75', status: 'pushed', tiktok_sku_id: '', confirmed_at: HOUR_AGO }
  const q = { sku_id: 'q', identifier: 'B75', status: 'pushed', tiktok_sku_id: '', confirmed_at: HOUR_AGO }
  const one = [{ id: '1', sellerSku: 'B75' }]
  const both = gs.pairRows_([p, q], one)
  eq([both.byRow.p, both.byRow.q, both.claimed['id:1']], [undefined, undefined, undefined])
  // And neither is marked removed: one of them may well be that SKU.
  eq(gs.skuRowUpdates_([p, q], one, 'NOW', Date.now()), [])
  eq(gs.pairRows_([p], [{ id: '1', sellerSku: 'B75' }, { id: '2', sellerSku: 'B75' }]).byRow.p, undefined)
  // With the SKU gone, or claimed by the row whose id it is, they are.
  eq(gs.skuRowUpdates_([p], [], 'NOW', Date.now()).map((u) => u.status), ['removed'])
  const holder = { sku_id: 'h', identifier: 'B75', status: 'pushed', tiktok_sku_id: '1', confirmed_at: HOUR_AGO }
  eq(gs.skuRowUpdates_([holder, p], one, 'NOW', Date.now()).map((u) => [u.sku_id, u.status]), [['p', 'removed']])
})

check('a listed row is paired before a removed one, whatever the removed one holds', () => {
  // B2 removed (9002) and put back (9102). Until review of 9102 passes, the
  // live copy still has 9002: the listed B2 shows it, by name, and the
  // removed row — whose id it is — stays in Removed.
  const rows = [
    { sku_id: 'old', identifier: 'B2', variant: 'B2 item', status: 'removed', tiktok_sku_id: '9002' },
    { sku_id: 'new', identifier: 'B2', variant: 'B2 item', status: 'pushed', tiktok_sku_id: '9102' },
  ]
  const live = [{ id: '9002', sellerSku: 'B2', valueName: 'B2 item' }]
  const { byRow, claimed } = gs.pairRows_(rows, live)
  eq([byRow.new && byRow.new.id, byRow.old, claimed['id:9002']], ['9002', undefined, 'pushed'])
})

check('a row that lost a shared id goes to Removed only when nothing on TikTok could be its own', () => {
  // x "B74 red" and y "B74 blue" both hold 7402, blue's. Red (7401) deleted
  // in Seller Center: 7402 goes to y by its name, and x — with nothing left
  // that could be it — is marked removed. Before, it read "Pending" for good.
  const rows = [
    { sku_id: 'x', identifier: 'B74', variant: 'B74 red', status: 'pushed', tiktok_sku_id: '7402', confirmed_at: HOUR_AGO },
    { sku_id: 'y', identifier: 'B74', variant: 'B74 blue', status: 'pushed', tiktok_sku_id: '7402', confirmed_at: HOUR_AGO },
  ]
  const blue = { id: '7402', sellerSku: 'B74', valueName: 'B74 blue' }
  eq(gs.pairRows_(rows, [blue]).byRow.y.id, '7402')
  eq(gs.skuRowUpdates_(rows, [blue], 'NOW', Date.now()).map((u) => [u.sku_id, u.status]), [['x', 'removed']])
  // Red renamed in Seller Center instead, still under B74: it may be x's, so
  // x is not marked removed.
  const crimson = { id: '7401', sellerSku: 'B74', valueName: 'B74 crimson' }
  eq(gs.skuRowUpdates_(rows, [crimson, blue], 'NOW', Date.now()), [])
  // 7402 named as neither row: neither is shown to be it, and neither is removed.
  const navy = { id: '7402', sellerSku: 'B74', valueName: 'B74 navy' }
  const both = gs.pairRows_(rows, [navy])
  eq([both.byRow.x, both.byRow.y, both.claimed['id:7402']], [undefined, undefined, undefined])
  eq(gs.skuRowUpdates_(rows, [navy], 'NOW', Date.now()), [])
  // And with its seller_sku cleared as well: the id alone says it may be one of them.
  eq(gs.skuRowUpdates_(rows, [Object.assign({}, navy, { sellerSku: '' })], 'NOW', Date.now()), [])
})

check('a shared id goes to the last holder once the others are shown to be other SKUs', () => {
  // y's SKU (7402) renamed in Seller Center to "B74 navy". x is 7401 by its
  // name, so the id both hold is y's.
  const rows = [
    { sku_id: 'x', identifier: 'B74', variant: 'B74 red', status: 'pushed', tiktok_sku_id: '7402' },
    { sku_id: 'y', identifier: 'B74', variant: 'B74 blue', status: 'pushed', tiktok_sku_id: '7402' },
  ]
  const skus = [{ id: '7401', sellerSku: 'B74', valueName: 'B74 red' }, { id: '7402', sellerSku: 'B74', valueName: 'B74 navy' }]
  ;[rows, rows.slice().reverse()].forEach((sheet) => {
    const { byRow } = gs.pairRows_(sheet, skus)
    eq([byRow.x.id, byRow.y.id], ['7401', '7402'])
  })
  // A listed holder wins it over a removed one.
  const mixed = [Object.assign({}, rows[0], { status: 'removed', variant: 'B74 old' }), rows[1]]
  eq(gs.pairRows_(mixed, [skus[1]]).byRow.y.id, '7402')
})

check('our row for a SKU is the row the screen draws it on, not the first holding its id', () => {
  const rows = [
    { sku_id: 'X', identifier: 'B74', variant: 'B74 4 tier', status: 'pushed', tiktok_sku_id: '200' },
    { sku_id: 'Y', identifier: 'B74', variant: 'B74 Whirl', status: 'pushed', tiktok_sku_id: '200' },
    { sku_id: 'Z', identifier: 'C1', variant: 'C1 item', status: 'removed', tiktok_sku_id: '300' },
    { sku_id: 'W', identifier: 'C1', variant: 'C1 item', status: 'pushed', tiktok_sku_id: '301' },
  ]
  const skus = [
    { id: '100', sellerSku: 'B74', valueName: 'B74 4 tier' },
    { id: '200', sellerSku: 'B74', valueName: 'B74 Whirl' },
    { id: '301', sellerSku: 'C1', valueName: 'C1 item' },
    { id: '900', sellerSku: '', valueName: 'Seller Center one' },
  ]
  const row = (id) => { const r = gs.ourRowFor_(rows, skus, skus.find((s) => s.id === id)); return r && r.sku_id }
  eq([row('100'), row('200'), row('301'), row('900')], ['X', 'Y', 'W', null])
  // A removed row offers no actions, so nothing is recorded on it.
  const gone = [{ sku_id: 'R', identifier: 'C1', variant: 'C1 item', status: 'removed', tiktok_sku_id: '301' }]
  eq(gs.ourRowFor_(gone, skus, skus[2]), null)
  eq(gs.ourRowFor_(null, skus, skus[2]), null)
})

check('a row written before we kept the id is still found by seller_sku', () => {
  const { byRow } = gs.pairRows_([{ sku_id: 'a', identifier: 'B74', status: 'pushed', tiktok_sku_id: '' }],
    [{ id: '77', sellerSku: 'B74' }])
  eq(byRow.a.id, '77')
})

/**
 * The request read cache must be a saving, never a stale answer.
 *
 * `readAll_` pulls every row of a tab, and one `listingState` paid for that
 * three times over plus the whole Order Items tab — forty seconds, mid-
 * broadcast, on 15 Sep. Caching it per request is the fix; the danger is that
 * a read-then-write-then-read now gets the pre-write rows, and in this app
 * that pattern decides which variations are carried forward, where a stale
 * answer DELETES SKUs. So both halves are asserted.
 */
describe_readcache()
function describe_readcache() {
  const TAB = 'TestTab'
  let reads = 0
  let rows = []

  function fakeSheet() {
    return {
      getLastRow: () => rows.length + 1,
      getRange: (r, c, nr, nc) => ({
        getValues: () => { reads++; return rows.map((x) => [x]) },
        setValues: () => {},
        setValue: () => {},
        clearContent: () => {},
        setFontWeight() { return this },
      }),
    }
  }

  const install = () => {
    gs.__setHeaders(TAB, ['v'])
    gs.__setSheetImpl(fakeSheet)
    gs.invalidateRead_()
    reads = 0
  }

  check('reads the tab once however many times it is asked', () => {
    install()
    rows = ['a', 'b']
    eq(gs.readAll_(TAB).length, 2)
    eq(gs.readAll_(TAB).length, 2)
    eq(gs.readAll_(TAB).length, 2)
    eq(reads, 1)
  })

  check('an append is visible to the very next read', () => {
    install()
    rows = ['a']
    eq(gs.readAll_(TAB).length, 1)
    rows = ['a', 'b']
    gs.appendRows_(TAB, [['b']])
    // Would still say 1 if the write had not cleared the cache.
    eq(gs.readAll_(TAB).length, 2)
    eq(reads, 2)
  })

  check('invalidate with no argument clears every tab', () => {
    install()
    rows = ['a']
    gs.readAll_(TAB)
    gs.invalidateRead_()
    rows = ['a', 'b']
    eq(gs.readAll_(TAB).length, 2)
  })

  check('an empty tab is cached too, and not re-read', () => {
    install()
    rows = []
    eq(gs.readAll_(TAB).length, 0)
    eq(gs.readAll_(TAB).length, 0)
    eq(reads, 0)
  })
}

check('a product the caller already read is not read again', () => {
  // listingState reads the product for the screen, then reached this through
  // the sold count and read the SAME product a second time over the network,
  // on every refresh of a screen used throughout a broadcast.
  const items = [{ sku_id: '9001', seller_sku: '', listing_id: 'L1', shop_id: 'HZ', variation: 'no identifier here' }]
  const snapshot = { L1: { skus: [{ id: '9001', sellerSku: 'B74' }] } }
  const counts = gs.resolveSellerSkus_('HZ', items, snapshot)
  eq(items[0].seller_sku, 'B74')
  // Resolved from what was passed in, so nothing was fetched.
  eq(counts.tiktok, 0)
})

check('without the snapshot the same row is unresolved, not silently wrong', () => {
  // Proves the test above is measuring the snapshot and not something else:
  // with no snapshot and no Sheet row, there is nothing to resolve from.
  const items = [{ sku_id: '9001', seller_sku: '', listing_id: '', shop_id: 'HZ', variation: 'no identifier here' }]
  const counts = gs.resolveSellerSkus_('HZ', items, null)
  eq(items[0].seller_sku, '')
  eq(counts.unresolved, 1)
})

console.log('\nbuildAppendPayload_ \u2014 one identifier, one variation')

/**
 * Two phones reached B74 and TikTok took both.
 *
 * The duplicate guard compared VALUE NAMES, and a value name is the identifier
 * followed by the product name \u2014 so "B74 4 tier" and "B74 Set of 10 - Whirl
 * bowl" are different values and went straight through. The listing ended up
 * with two live SKUs both carrying seller_sku B74 (15 Sep, I12), which breaks
 * the one key this app and TikTok agree on: a stock change cannot say which it
 * means, the sold count matches both, and the screen draws two rows against one
 * number.
 */
check('refuses an identifier already on the listing, whatever it is called', () => {
  const snap = { productId: 'P', title: 't', skus: [
    sku({ id: '1', sellerSku: 'B74', valueName: 'B74 4 tier', valueId: 'v74' }),
  ] }
  // A different product name, so the value-name guard does NOT fire. This is
  // exactly the payload that got through.
  const clash = { identifier: 'B74', variantName: 'Set of 10 - Whirl bowl', price: '25', stock: 8, imageUri: 'i' }
  try {
    gs.buildAppendPayload_(snap, clash)
    throw new Error('accepted a second SKU with seller_sku B74')
  } catch (e) {
    eq(gs.codeOf_(e), 'TS-PRD-32')
  }
})

check('catches it on a carried-forward variation too', () => {
  // The under-review case: TikTok is not returning B74, so it is restated from
  // our own row rather than the snapshot. It still occupies the identifier.
  const snap = { productId: 'P', title: 't', skus: [sku({ id: '1', sellerSku: 'A1' })] }
  const alsoKeep = [{ id: '9', sellerSku: 'B74', valueName: 'B74 4 tier', skuImgUri: 'i', priceAmount: '14.88', quantity: 8 }]
  const clash = { identifier: 'B74', variantName: 'Set of 10 - Whirl bowl', price: '25', stock: 8, imageUri: 'i' }
  try {
    gs.buildAppendPayload_(snap, clash, alsoKeep)
    throw new Error('accepted a second SKU with seller_sku B74')
  } catch (e) {
    eq(gs.codeOf_(e), 'TS-PRD-32')
  }
})

check('a free identifier is still accepted', () => {
  // The other half: the guard must not refuse ordinary work. Same listing,
  // same shape, a number nobody has taken.
  const snap = { productId: 'P', title: 't', skus: [
    sku({ id: '1', sellerSku: 'B74', valueName: 'B74 4 tier', valueId: 'v74' }),
  ] }
  const fresh = { identifier: 'B76', variantName: 'Set of 10 - Whirl bowl', price: '25', stock: 8, imageUri: 'i' }
  const p = gs.buildAppendPayload_(snap, fresh)
  eq(p.skus.length, 2)
  eq(p.skus.filter((x) => !x.id)[0].seller_sku, 'B76')
})

check('the comparison ignores case, as TikTok would not', () => {
  const snap = { productId: 'P', title: 't', skus: [sku({ id: '1', sellerSku: 'B74', valueName: 'B74 4 tier', valueId: 'v' })] }
  const clash = { identifier: 'b74', variantName: 'Something else', price: '1', stock: 1, imageUri: 'i' }
  try {
    gs.buildAppendPayload_(snap, clash)
    throw new Error('accepted b74 against B74')
  } catch (e) {
    eq(gs.codeOf_(e), 'TS-PRD-32')
  }
})

console.log('\nevery action survives the GET fallback')

/**
 * Apps Script answers every request through a 302 to a GET-only host. When a
 * browser preserves the method instead of downgrading it, the client retries
 * the same call as a GET — and on that leg the body is gone. An action that
 * reads only `body.x` gets undefined for every argument.
 *
 * Found three times now: setRole ("Unknown role: undefined"), and
 * removeVariation, where Wen Xuan could not delete a variation mid-broadcast
 * and got "Unknown listing: undefined [TS-PRD-09]". Fixing them one at a time
 * is why it kept coming back, so the rule is asserted over the source of
 * route_ rather than remembered.
 *
 * `pushSku` is the one exception, and an intentional one: a photo does not fit
 * in a URL. It is protected by its idempotency key instead.
 */
check('no action reads body.x without params.x first', () => {
  const src = fs.readFileSync(path.join(DIR, 'Api.gs'), 'utf8')
  const start = src.indexOf('function route_(')
  if (start < 0) throw new Error('route_ not found')
  const body = src
    .slice(start)
    // Comments first. The doc on setRole EXPLAINS the bug using the words
    // "body.role", and a scanner that reads prose reports a fault that is not
    // there — which is how a check stops being trusted.
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

  // Split into cases so a finding can name the action it belongs to.
  const cases = body.split(/\n    case '/).slice(1)
  const EXEMPT = { pushSku: 'a photo does not fit in a URL' }
  const offenders = []

  for (const block of cases) {
    const action = block.slice(0, block.indexOf("'"))
    if (EXEMPT[action]) continue
    // Every body.x that is not already preceded by params.x ||
    const reads = block.match(/\bbody\.([a-z_]+)/g) || []
    for (const read of reads) {
      const field = read.slice('body.'.length)
      const direct = new RegExp('params\\.' + field + '\\s*\\|\\|\\s*body\\.' + field)
      // An array cannot ride in a query string as itself, so it is read the
      // other way round: the body first, then the comma-separated param.
      const array = new RegExp('body\\.' + field + '\\s*\\|\\|[\\s\\S]{0,120}params\\.' + field)
      if (!direct.test(block) && !array.test(block)) {
        offenders.push(action + ' reads ' + read + ' with no params.' + field + ' fallback')
      }
    }
  }
  if (offenders.length) throw new Error(offenders.join('; '))
})

check('the exemption is real, not a way to pass', () => {
  // If pushSku ever stops being body-only the exemption is stale and should be
  // removed; this fails loudly rather than letting it rot.
  const src = fs.readFileSync(path.join(DIR, 'Api.gs'), 'utf8')
  if (!/case 'pushSku':\s*\n\s*return json_\(pushSku_\(body, user\)\)/.test(src)) {
    throw new Error('pushSku no longer takes the whole body; revisit the exemption')
  }
})

console.log('\nthe listing SKU cache')

/**
 * A listing's rows are cached so a refresh stops reading every SKU ever
 * written — that read is what made a refresh take forty seconds once I12 held
 * 153 rows, and its cost had nothing to do with the listing being read.
 *
 * The safety is in the KEY, not in remembering to clear anything: it carries a
 * version that every write to the tab bumps, so after a write the old entry is
 * simply unreachable. That matters more than the speed does. These rows decide
 * which variations are carried forward on the next push, and TikTok deletes
 * any SKU absent from a partial edit — so a row read that no longer exists,
 * or a listing read short, DELETES variations.
 */
function describe_skucache() {
  let sheetReads = 0
  let rows = []

  const install = () => {
    gs.__setHeaders('SKUs', ['listing_id', 'identifier'])
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      getRange: () => ({
        getValues: () => { sheetReads++; return rows.map((r) => [r.listing_id, r.identifier]) },
        setValues: () => {}, setValue: () => {}, clearContent: () => {},
        setFontWeight() { return this },
      }),
    }))
    gs.invalidateRead_()
    CACHE.store = {}
    sheetReads = 0
  }

  check('reads the Sheet once, then serves the listing from cache', () => {
    install()
    rows = [{ listing_id: 'L1', identifier: 'B1' }, { listing_id: 'L2', identifier: 'A1' }]
    eq(gs.listSkus_('L1').length, 1)
    gs.invalidateRead_() // a new request; only the cache should save us now
    eq(gs.listSkus_('L1').length, 1)
    gs.invalidateRead_()
    eq(gs.listSkus_('L1').length, 1)
    eq(sheetReads, 1)
  })

  check('a write makes the cached slice unreachable', () => {
    install()
    rows = [{ listing_id: 'L1', identifier: 'B1' }]
    eq(gs.listSkus_('L1').length, 1)
    rows = [{ listing_id: 'L1', identifier: 'B1' }, { listing_id: 'L1', identifier: 'B2' }]
    gs.appendRows_('SKUs', [['L1', 'B2']])
    gs.invalidateRead_()
    // Would still say 1 if the version had not moved. Reading a listing short
    // is how a partial edit deletes the rows it did not see.
    eq(gs.listSkus_('L1').length, 2)
  })

  check('an evicted chunk reads as a miss, never as a short listing', () => {
    install()
    rows = [{ listing_id: 'L1', identifier: 'B1' }, { listing_id: 'L1', identifier: 'B2' }]
    eq(gs.listSkus_('L1').length, 2)
    // Drop one chunk, as CacheService may at any time.
    const key = Object.keys(CACHE.store).filter((k) => /:\d+$/.test(k))[0]
    delete CACHE.store[key]
    gs.invalidateRead_()
    const again = gs.listSkus_('L1')
    eq(again.length, 2)
    eq(sheetReads, 2) // it went back to the Sheet rather than trusting a fragment
  })

  check('the version survives across listings', () => {
    // A write that does not say which listings it touched (a raw append, a
    // header migration) retires every slice. Scoped writes are pinned in
    // describe_skuscope below, including a row moved between listings.
    install()
    rows = [{ listing_id: 'L1', identifier: 'B1' }, { listing_id: 'L2', identifier: 'A1' }]
    gs.listSkus_('L1')
    gs.listSkus_('L2')
    const before = gs.skuVersion_()
    gs.appendRows_('SKUs', [['L2', 'A2']])
    if (gs.skuVersion_() <= before) throw new Error('version did not move')
    rows.push({ listing_id: 'L2', identifier: 'A2' })
    gs.invalidateRead_()
    eq(gs.listSkus_('L2').length, 2)
    gs.invalidateRead_()
    eq(gs.listSkus_('L1').length, 1)
  })

  check('a listing with no rows is cached as empty, not re-read', () => {
    install()
    rows = [{ listing_id: 'L2', identifier: 'A1' }]
    eq(gs.listSkus_('L1').length, 0)
    gs.invalidateRead_()
    eq(gs.listSkus_('L1').length, 0)
    eq(sheetReads, 1)
  })
}
describe_skucache()

/**
 * A version per listing (29 Nov audit). One phone's push or confirmed_at
 * stamp used to retire the other phone's slice too, so during a two-phone
 * stream both re-read the whole SKUs tab on nearly every poll. A write that
 * knows its listings now retires only theirs, and nothing a slice depends on
 * can change without its own key moving.
 */
function describe_skuscope() {
  console.log('\nSKU slices, versioned per listing')
  const HEAD = ['sku_id', 'listing_id', 'identifier', 'status']
  let rows = []
  let fullReads = 0
  const realHeaders = gs.__headers('SKUs')
  const realSheet = gs.__getSheetImpl()
  const install = (list) => {
    rows = list.map((r) => HEAD.map((h) => (r[h] === undefined ? '' : r[h])))
    gs.__setHeaders('SKUs', HEAD)
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      getLastColumn: () => HEAD.length,
      getRange: (r, c, nr, nc) => ({
        getValues: () => {
          if (r === 1) return [HEAD.slice()]
          if (c === 1 && nc === HEAD.length) fullReads++
          return rows.slice(r - 2, r - 2 + (nr || 1)).map((x) => x.slice(c - 1, c - 1 + (nc || 1)))
        },
        setValue: (v) => { rows[r - 2][c - 1] = v },
        setValues(vals) { if (r > 1) vals.forEach((v) => rows.push(v.slice())); return this },
        setFontWeight() { return this }, clearContent() { return this },
      }),
      appendRow: () => {},
    }))
    gs.invalidateRead_()
    CACHE.store = {}
    fullReads = 0
  }
  const fresh = () => { gs.invalidateRead_(); fullReads = 0 }
  const warm = () => { gs.listSkus_('L1'); gs.listSkus_('L2'); fresh() }

  try {
    check("a push to one listing leaves the other listing's slice cached", () => {
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' },
               { sku_id: 's2', listing_id: 'L2', identifier: 'A1', status: 'pushed' }])
      warm()
      const before = gs.skuVersion_()
      gs.recordSku_({ sku_id: 's3', listing_id: 'L2', identifier: 'A2', status: 'pushed' })
      fresh()
      eq(gs.listSkus_('L1').map((r) => r.identifier), ['B1'])
      eq(fullReads, 0, "L1's slice is still good")
      eq(gs.listSkus_('L2').map((r) => r.identifier), ['A1', 'A2'], 'L2 sees its new row')
      eq(fullReads, 1)
      eq(gs.skuVersion_() > before, true, "the tab's own version still moves, for pushedToday_")
    })

    check('per-listing counters live in ONE script property, not one per listing', () => {
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' }])
      for (let i = 0; i < 5; i++) gs.recordSku_({ sku_id: 'x' + i, listing_id: 'LX' + i, identifier: 'A' + i, status: 'pushed' })
      const keys = Object.keys(authState.props)
      eq(keys.filter((k) => k.startsWith('SKUS_VERSION:')).length, 0, 'no property per listing')
      eq(keys.includes('SKUS_LISTING_VERSIONS'), true)
    })

    check('a write by older code (only SKUS_VERSION moves) still retires cached slices', () => {
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' }])
      warm()
      // What a push still running on the previous deployment does.
      authState.props.SKUS_VERSION = String(Number(authState.props.SKUS_VERSION || 0) + 1)
      rows.push(['s9', 'L1', 'B2', 'pushed'])
      fresh()
      eq(gs.listSkus_('L1').map((r) => r.identifier), ['B1', 'B2'], 'the old-code row is seen')
      // The next new-code write brings the counters back in step.
      gs.bumpSkuVersion_()
      eq(authState.props.SKUS_SCOPED_AT, authState.props.SKUS_VERSION)
    })

    check('a stamp on one listing retires only that listing', () => {
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' },
               { sku_id: 's2', listing_id: 'L2', identifier: 'A1', status: 'pushed' }])
      warm()
      gs.markSkus_([{ sku_id: 's2', status: 'removed' }])
      fresh()
      eq(gs.listSkus_('L1').length, 1)
      eq(fullReads, 0)
      eq(gs.listSkus_('L2')[0].status, 'removed', 'never the stale row')
    })

    check('a row moved between listings retires both slices', () => {
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' },
               { sku_id: 's2', listing_id: 'L2', identifier: 'A1', status: 'pushed' }])
      warm()
      gs.markSkus_([{ sku_id: 's1', listing_id: 'L2' }])
      fresh()
      eq(gs.listSkus_('L1').length, 0, 'gone from where it was')
      gs.invalidateRead_()
      eq(gs.listSkus_('L2').map((r) => r.identifier).sort(), ['A1', 'B1'], 'and seen where it went')
    })

    check('a row whose listing cannot be read for sure retires every slice', () => {
      // A 19-digit id Sheets turned into a rounded number names no slice.
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' },
               { sku_id: 's2', listing_id: 'L2', identifier: 'A1', status: 'pushed' }])
      warm()
      rows[1][1] = 1729384756123456800
      gs.markSkus_([{ sku_id: 's2', status: 'removed' }])
      fresh()
      gs.listSkus_('L1')
      eq(fullReads, 1, 'L1 is re-read as well')
    })

    check('a failed push with no listing retires every slice, as before', () => {
      install([{ sku_id: 's1', listing_id: 'L1', identifier: 'B1', status: 'pushed' }])
      gs.listSkus_('L1'); fresh()
      gs.recordSku_({ sku_id: 's9', listing_id: '', identifier: 'Z1', status: 'failed' })
      fresh()
      gs.listSkus_('L1')
      eq(fullReads, 1)
    })
  } finally {
    gs.__setHeaders('SKUs', realHeaders); gs.__setSheetImpl(realSheet); gs.invalidateRead_(); CACHE.store = {}
  }
}
describe_skuscope()

console.log('\nLive means a buyer can buy it')

/**
 * Brien's #1, and the one he called most important: *"app shows listing is
 * LIVE but actually it's still under reviewing"*.
 *
 * The cause was one read doing two jobs. `return_under_review_version=true`
 * returns the PENDING product, and the app treated presence in that as "live".
 * A product also stays ACTIVATE while an edit adding a variation to it goes
 * through review, so both signals said live while nobody could buy the thing.
 *
 * Two versions now, and four states. The line that matters is between the
 * first two: `live` means a buyer can buy it, `reviewing` means TikTok has it
 * and nobody can.
 */
const liveSku = { id: '1', sellerSku: 'B74', quantity: 8 }
const pendingSku = { id: '1', sellerSku: 'B74', quantity: 8 }

check('in the version buyers see, it is live', () => {
  const st = gs.variationState_('B74', '1', liveSku, pendingSku)
  eq(st.state, 'live')
  eq(st.buyable, true)
  eq(st.quantity, 8)
})

check('in the pending version only, it is reviewing and NOT buyable', () => {
  const st = gs.variationState_('B74', '1', undefined, pendingSku)
  eq(st.state, 'reviewing')
  eq(st.buyable, false)
  // Deliberately no quantity: the pending version carries one, and reporting
  // it invites counting on stock that is not for sale.
  eq(st.quantity, null)
  // It IS on TikTok though — the removal rule and the carry-forward depend on
  // that, and treating it as gone is what deletes a variation on the next push.
  eq(st.on_tiktok, true)
})

check('in neither version but with an id, it is pending, not lost', () => {
  const st = gs.variationState_('B74', '9001', undefined, undefined)
  eq(st.state, 'pending')
  eq(st.buyable, false)
  eq(st.on_tiktok, false)
})

check('in neither version and with no id, it was never listed', () => {
  const st = gs.variationState_('B74', '', undefined, undefined)
  eq(st.state, 'not_listed')
  eq(st.buyable, false)
})

check('the live version wins when the two disagree', () => {
  // A price or quantity edit in flight: both versions have the SKU, and the
  // buyable figure is the one buyers are actually transacting against.
  const st = gs.variationState_('B74', '1', { id: '1', sellerSku: 'B74', quantity: 3 }, { id: '1', sellerSku: 'B74', quantity: 99 })
  eq(st.state, 'live')
  eq(st.quantity, 3)
})

check('bySellerSku_ skips a SKU with no seller_sku', () => {
  // A Seller Centre row can have none. Indexing it under '' would make every
  // other blank one collide with it.
  const index = gs.bySellerSku_([{ id: '1', sellerSku: 'B74' }, { id: '2', sellerSku: '' }, null])
  eq(Object.keys(index), ['B74'])
})

console.log('\nthe background order sync')

/**
 * The sold count was frozen at whenever somebody last pressed Sync on the
 * Orders tab — which nobody does during a broadcast. It now runs on Apps
 * Script's own timer, gated on ACTIVITY rather than on the clock: a "stream
 * hours" window would need a timezone and a schedule and remembering to change
 * it, and would still miss a daytime stream while burning quota through a
 * quiet evening.
 */
const HOURS = 3600 * 1000
const NOW = Date.parse('2026-09-15T14:00:00.000Z')

check('syncs a shop that has listed recently', () => {
  eq(gs.shopsToSync_({ HZ: NOW - 1 * HOURS }, NOW), ['HZ'])
})

check('keeps watching a shop the morning after a stream', () => {
  // The hole this closes: cancellations and refunds arrive AFTER a broadcast,
  // and an export built before somebody presses Sync counts them as sold.
  eq(gs.shopsToSync_({ HZ: NOW - 20 * HOURS }, NOW), ['HZ'])
})

check('lets a shop go once a month has passed with no activity', () => {
  eq(gs.shopsToSync_({ HZ: NOW - 31 * 24 * HOURS }, NOW), [])
})

check('syncs every shop still inside the month, and only those', () => {
  eq(gs.shopsToSync_({ HZ: NOW - 1 * HOURS, PM: NOW - 2 * HOURS, TM: NOW - 800 * HOURS }, NOW),
     ['HZ', 'PM'])
})

check('a shop that has never listed is not synced', () => {
  eq(gs.shopsToSync_({ HZ: 0 }, NOW), [])
  eq(gs.shopsToSync_({ '': NOW }, NOW), [])
})

check('nothing at all is an empty list, not a crash', () => {
  // This runs fourteen hundred times a day inside a timer, and Apps Script
  // disables a trigger that keeps throwing \u2014 a sync that silently stopped
  // weeks ago is the worst version of this feature.
  eq(gs.shopsToSync_({}, NOW), [])
  eq(gs.shopsToSync_(null, NOW), [])
  eq(gs.shopsToSync_(null, NOW, null, null), [])
})

check('the boundary is inclusive, so a shop on the edge of the month still syncs', () => {
  eq(gs.shopsToSync_({ HZ: NOW - 30 * 24 * HOURS }, NOW), ['HZ'])
  eq(gs.shopsToSync_({ HZ: NOW - 30 * 24 * HOURS - 1 }, NOW), [])
})

console.log('\nhow often, by how long since the shop was active')

/**
 * One gate used to decide everything: every minute for 72 hours after a push,
 * then never. Too often for the morning after, when nobody is watching a
 * counter tick, and too short for a refund on day four, which was never read.
 * The cadence now falls away with the activity instead.
 */
const MIN = 60 * 1000

check('the cadence falls away in three steps, then stops', () => {
  eq(gs.syncEveryMinutes_(1 * HOURS), 1)
  eq(gs.syncEveryMinutes_(6 * HOURS), 1)
  eq(gs.syncEveryMinutes_(6 * HOURS + 1), 10)
  eq(gs.syncEveryMinutes_(72 * HOURS), 10)
  eq(gs.syncEveryMinutes_(72 * HOURS + 1), 60)
  eq(gs.syncEveryMinutes_(30 * 24 * HOURS), 60)
  eq(gs.syncEveryMinutes_(30 * 24 * HOURS + 1), 0)
})

check('during a stream, every firing, however recently it last ran', () => {
  eq(gs.shopsToSync_({ HZ: NOW - 2 * HOURS }, NOW, { HZ: NOW - 30 * 1000 }), ['HZ'])
})

check('the morning after, every ten minutes rather than every minute', () => {
  const active = { HZ: NOW - 20 * HOURS }
  eq(gs.shopsToSync_(active, NOW, { HZ: NOW - 3 * MIN }), [], 'ran three minutes ago')
  eq(gs.shopsToSync_(active, NOW, { HZ: NOW - 10 * MIN }), ['HZ'], 'ran ten minutes ago')
})

check('a firing a few seconds early still counts as on time', () => {
  // The timer does not fire on the second. Without slack a shop last run at
  // 10:00:05 waits for the firing near 10:11, not the one near 10:10.
  eq(gs.shopsToSync_({ HZ: NOW - 20 * HOURS }, NOW, { HZ: NOW - 9 * MIN - 40 * 1000 }), ['HZ'])
})

check('days later, refunds are still read, hourly', () => {
  const active = { HZ: NOW - 300 * HOURS }
  eq(gs.shopsToSync_(active, NOW, { HZ: NOW - 20 * MIN }), [], 'ran twenty minutes ago')
  eq(gs.shopsToSync_(active, NOW, { HZ: NOW - 60 * MIN }), ['HZ'], 'ran an hour ago')
  eq(gs.shopsToSync_(active, NOW), ['HZ'], 'never ran')
})

check('a shop with a scan to finish goes on every firing, whatever its tier', () => {
  // Otherwise a backlog in the hourly tier drains four minutes an hour.
  eq(gs.shopsToSync_({ HZ: NOW - 300 * HOURS }, NOW, { HZ: NOW - 1 * MIN }, { HZ: '{"token":"t"}' }),
     ['HZ'])
})

check('a last-run stamp from the future does not park a shop', () => {
  // A clock that jumped back must not read as "ran a moment ago" for an hour.
  eq(gs.shopsToSync_({ HZ: NOW - 20 * HOURS }, NOW, { HZ: NOW + 2 * HOURS }), ['HZ'])
})

check('noteShopActivity_ stamps the mark the gate reads', () => {
  // The helper every write that says "this shop is trading" is to call.
  const realNow = Date.now
  const realProps = authState.props
  authState.props = {}
  Date.now = () => NOW
  try {
    gs.noteShopActivity_('HZ')
    eq(authState.props.LAST_LISTED_HZ, String(NOW))
    eq(gs.lastListedAt_(), { HZ: NOW })
    eq(gs.shopsToSync_(gs.lastListedAt_(), NOW + 5 * MIN), ['HZ'])
  } finally {
    Date.now = realNow
    authState.props = realProps
  }
})

check('a push still stamps it, through the same helper', () => {
  const realNow = Date.now
  const realProps = authState.props
  const realSheet = gs.__getSheetImpl()
  authState.props = {}
  Date.now = () => NOW
  gs.__setSheetImpl(() => ({
    getLastRow: () => 1,
    getRange: () => ({ setValues() { return this } }),
  }))
  try {
    gs.recordSku_({ sku_id: 'x1', shop_id: 'PM', identifier: 'A1' })
    eq(authState.props.LAST_LISTED_PM, String(NOW))
  } finally {
    Date.now = realNow
    authState.props = realProps
    gs.__setSheetImpl(realSheet)
    gs.invalidateRead_()
  }
})

console.log('\nsyncing touches only what changed')

/**
 * Brien, 15 Sep: *"I don't know whether reading the full tab actually makes
 * sense if it's going to be growing and growing and growing. It should only
 * recognize when there's a change and not fire or do more when it doesn't
 * record a change."*
 *
 * He was right. This read every row and every column to work out which keys
 * were present, then wrote every row back — so the cost of a sync was the size
 * of everything ever synced, on a tab that only grows, every two minutes.
 *
 * It now reads ONE column, appends what is new, and writes a changed row over
 * itself. The whole-tab path survives for the one case the cheap one cannot
 * express: a key whose number of rows changed, which would need rows inserted
 * or deleted.
 */
function describe_replaceByKey() {
  let rows = []
  let reads = []
  let writes = { at: [], cleared: 0 }

  const install = () => {
    gs.__setHeaders('Orders', ['order_id', 'status'])
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      // The width asked for is the point of the change, so it is recorded.
      getRange: (r, c, nr, nc) => ({
        getValues: () => {
          reads.push({ row: r, col: c, width: nc === undefined ? 2 : nc })
          return nc === 1
            ? rows.map((x) => [x.order_id])
            : rows.map((x) => [x.order_id, x.status])
        },
        setValues: (v) => { writes.at.push({ row: r, count: v.length }) },
        setValue: () => {},
        clearContent: () => { writes.cleared++ },
        setFontWeight() { return this },
      }),
    }))
    gs.invalidateRead_()
    reads = []
    writes = { at: [], cleared: 0 }
  }

  /** Rows written starting below the last row: an append. */
  const appended = () => writes.at.filter((w) => w.row > rows.length + 1).reduce((n, w) => n + w.count, 0)
  /** Rows written starting at row 2: the whole tab, rewritten. */
  const rewritten = () => writes.at.filter((w) => w.row === 2).reduce((n, w) => n + w.count, 0)

  check('only the key column is read, not the whole tab', () => {
    install()
    rows = [{ order_id: 'o1', status: 'PAID' }, { order_id: 'o2', status: 'PAID' }]
    gs.replaceByKey_('Orders', 'order_id', [{ order_id: 'o3', status: 'PAID' }])
    // One column. This is the whole of Brien's point.
    eq(reads.every((r) => r.width === 1), true)
  })

  check('all-new orders are appended, and nothing else is touched', () => {
    install()
    rows = [{ order_id: 'o1', status: 'PAID' }, { order_id: 'o2', status: 'PAID' }]
    gs.replaceByKey_('Orders', 'order_id', [{ order_id: 'o3', status: 'PAID' }])
    eq(appended(), 1)
    eq(rewritten(), 0)
    eq(writes.at.length, 1)
  })

  check('a changed order is written over its own row, and only that row', () => {
    install()
    rows = [{ order_id: 'o1', status: 'PAID' }, { order_id: 'o2', status: 'PAID' }]
    gs.replaceByKey_('Orders', 'order_id', [{ order_id: 'o2', status: 'CANCELLED' }])
    eq(writes.at.length, 1)
    // o2 sits at sheet row 3: header, o1, o2.
    eq(writes.at[0], { row: 3, count: 1 })
    eq(rewritten(), 0)
  })

  check('new and changed together: one appended, one written in place', () => {
    install()
    rows = [{ order_id: 'o1', status: 'PAID' }]
    gs.replaceByKey_('Orders', 'order_id', [
      { order_id: 'o1', status: 'CANCELLED' },
      { order_id: 'o2', status: 'PAID' },
    ])
    eq(writes.at.length, 2)
    eq(appended(), 1)
    // o1 over itself at row 2 — which is also where a rewrite would start, so
    // the count is what tells them apart: one row, not the whole tab.
    eq(rewritten(), 1)
  })

  check('several rows under one key, all written back in place', () => {
    // An order carries a line item per unit, so a key is not one row.
    install()
    rows = [
      { order_id: 'o1', status: 'PAID' },
      { order_id: 'o1', status: 'PAID' },
      { order_id: 'o2', status: 'PAID' },
    ]
    gs.replaceByKey_('Orders', 'order_id', [
      { order_id: 'o1', status: 'CANCELLED' },
      { order_id: 'o1', status: 'CANCELLED' },
    ])
    eq(writes.at.length, 2)
    eq(writes.at.map((w) => w.row), [2, 3])
  })

  check('a key whose row count changed falls back to the full rewrite', () => {
    // The one case the cheap path cannot express: it would need a row inserted
    // or deleted. Correctness is not negotiable here — an order that gained a
    // line item must not end up recorded twice.
    install()
    rows = [{ order_id: 'o1', status: 'PAID' }, { order_id: 'o2', status: 'PAID' }]
    gs.replaceByKey_('Orders', 'order_id', [
      { order_id: 'o1', status: 'PAID' },
      { order_id: 'o1', status: 'PAID' },
    ])
    // Everything rewritten from row 2: o2 kept, plus the two new o1 rows.
    eq(rewritten(), 3)
    eq(reads.some((r) => r.width === 2), true)
  })

  check('an empty batch writes nothing and reads nothing', () => {
    install()
    rows = [{ order_id: 'o1', status: 'PAID' }]
    eq(gs.replaceByKey_('Orders', 'order_id', []), 0)
    eq(writes.at.length, 0)
    eq(reads.length, 0)
  })

  check('appending into an empty tab still works', () => {
    install()
    rows = []
    gs.replaceByKey_('Orders', 'order_id', [{ order_id: 'o1', status: 'PAID' }])
    eq(writes.at.length, 1)
    eq(writes.at[0].count, 1)
  })
}
describe_replaceByKey()

console.log('\nasking only for what changed')

/**
 * A creation-time window cannot see a cancellation — cancelling does not
 * change when an order was created — and at a two-minute cadence it re-fetches
 * every order in the window ten times over. So the sync asks what has CHANGED
 * since the last watermark, which during a quiet minute is nothing.
 *
 * The filter could not be confirmed against TikTok's documentation from here,
 * and an ignored filter does not error: it returns the most recent orders,
 * which would look like a working sync while silently missing everything. So
 * it is proven on every run rather than assumed once.
 */
const SINCE = 1_700_000_000

check('nothing changed is nothing to do', () => {
  const r = gs.changedSince_([], SINCE)
  eq(r.applied, true)
  eq(r.count, 0)
  // Unmoved, so the next run asks the same question rather than skipping a gap.
  eq(r.watermark, SINCE)
})

check('the watermark is the newest change SEEN, not the clock', () => {
  // A clock-based watermark skips anything that changed during the call
  // itself. This one cannot; at worst it re-fetches a handful next time.
  const r = gs.changedSince_([
    { id: 'a', update_time: SINCE + 10 },
    { id: 'b', update_time: SINCE + 90 },
    { id: 'c', update_time: SINCE + 40 },
  ], SINCE)
  eq(r.applied, true)
  eq(r.watermark, SINCE + 90)
  eq(r.count, 3)
})

check('an order older than the watermark means the filter was ignored', () => {
  // TikTok answering with recent orders instead of filtered ones. Nothing is
  // written from this, and the run falls back to a creation-time window.
  const r = gs.changedSince_([
    { id: 'a', update_time: SINCE + 10 },
    { id: 'old', update_time: SINCE - 5000 },
  ], SINCE)
  eq(r.applied, false)
  eq(r.stale, 1)
})

check('create_time stands in when an order carries no update_time', () => {
  const r = gs.changedSince_([{ id: 'a', create_time: SINCE + 30 }], SINCE)
  eq(r.applied, true)
  eq(r.watermark, SINCE + 30)
})

check('an order with no time at all is neither stale nor a watermark', () => {
  // Refusing it as stale would disable the cheap path for everyone on one odd
  // row; treating it as newest would skip everything after it.
  const r = gs.changedSince_([{ id: 'a' }], SINCE)
  eq(r.applied, true)
  eq(r.watermark, SINCE)
})

check('an order exactly on the watermark is not stale', () => {
  // The bound is inclusive, so the same order may come back once. Harmless,
  // and the alternative is a one-second hole in the record.
  eq(gs.changedSince_([{ id: 'a', update_time: SINCE }], SINCE).applied, true)
})

check('an order a little behind the lower bound is index lag, not an ignored filter', () => {
  // TS-ORD-25 fired 44 times on 18 days, every time for ONE order behind the
  // watermark, and every time dropped the run onto the creation-time
  // fallback, which cannot see a cancellation.
  const r = gs.changedSince_([
    { id: 'late', update_time: SINCE - 600 },
    { id: 'a', update_time: SINCE + 5 },
  ], SINCE)
  eq(r.applied, true)
  eq(r.watermark, SINCE + 5)
})

check('an hour behind is the line, and the far side of it is still the real fault', () => {
  // A literal, not the constant, so this states the rule rather than echoing
  // whatever the code currently says.
  const HOUR = 3600
  eq(gs.changedSince_([{ id: 'a', update_time: SINCE - HOUR }], SINCE).applied, true)
  eq(gs.changedSince_([{ id: 'a', update_time: SINCE - HOUR - 1 }], SINCE).applied, false)
  eq(gs.SYNC_FILTER_TOLERANCE_S, HOUR)
})

console.log('\nan order is written when it changes, not when it is asked about')

/**
 * The query's lower bound is inclusive and now reaches two minutes behind the
 * watermark on purpose, so the same few orders come back on every run. Each
 * used to be written again: the lock, the Sheet, and resolveSellerSkus_ \u2014
 * which logged TS-ORD-08 for one unresolvable line 3,747 times, every minute.
 */
check('an order whose update_time has not moved is dropped', () => {
  const seen = { o1: SINCE, o2: SINCE + 10 }
  const out = gs.dropUnchanged_([
    { id: 'o1', update_time: SINCE },          // unchanged
    { id: 'o2', update_time: SINCE + 20 },     // changed since we wrote it
    { id: 'o3', update_time: SINCE + 5 },      // never written
    { id: 'o4' },                              // no time at all: always written
  ], seen, 'id')
  eq(out.map((o) => o.id), ['o2', 'o3', 'o4'])
})

check('no memo means everything is written, as before', () => {
  eq(gs.dropUnchanged_([{ id: 'o1', update_time: SINCE }], null, 'id').length, 1)
})

check('the memo keeps the last answer and forgets what the watermark left behind', () => {
  const kept = gs.rememberSeen_(
    { old: SINCE - 500, edge: SINCE - 100 },
    [{ id: 'new', update_time: SINCE + 30 }, { id: 'lagging', update_time: SINCE - 900 }],
    'id', SINCE - 120)
  // 'old' fell behind the overlap; 'lagging' is on the page just read, which
  // is what TikTok may answer with again, so it stays whatever its age.
  eq(kept, { edge: SINCE - 100, new: SINCE + 30, lagging: SINCE - 900 })
})

check('the stored memo is the same text for the same memo, so an idle run writes nothing', () => {
  const a = gs.seenText_({ o1: SINCE, o2: SINCE + 1 }, 8000).text
  const b = gs.seenText_({ o2: SINCE + 1, o1: SINCE }, 8000).text
  eq(a, b)
  eq(JSON.parse(a).o1, SINCE)
  eq(JSON.parse(a).o2, SINCE + 1)
})

check('the memo is cut to fit a Script Property, oldest first', () => {
  // setProperty refuses a value over 9 KB with an exception and keeps the old
  // memo. Measured before the call, never discovered by it.
  const seen = {}
  for (let i = 0; i < 1000; i++) seen['5777' + String(i).padStart(14, '0')] = SINCE + i
  const out = gs.seenText_(seen, gs.SYNC_STATE_MAX_CHARS)
  eq(out.text.length <= gs.SYNC_STATE_MAX_CHARS, true, 'length ' + out.text.length)
  eq(gs.SYNC_STATE_MAX_CHARS < 9 * 1024, true)
  eq(out.dropped > 0, true)
  const back = JSON.parse(out.text)
  eq(back['5777' + String(999).padStart(14, '0')], SINCE + 999, 'the newest is kept')
  eq(back['5777' + String(0).padStart(14, '0')], undefined, 'the oldest is what goes')
})

console.log('\nthe background sync, run after run')

/**
 * Through syncRecentOrdersOnce_ itself, the function the timer calls, rather
 * than through the helpers it is made of: the helpers can all be right while
 * the sync wires them up wrong.
 *
 * The TikTok stub answers from what each request actually carried — the
 * update_time bounds in the body, the page token in the query — and returns
 * newest-CREATED first, TikTok's default and the order that makes moving a
 * watermark mid-scan unsafe. The Sheet is in memory, and each run() is a new
 * execution with its own read memo and its own clock.
 */
function describe_backgroundSync() {
  const T = 1_790_000_000
  // The overlap the spec asks for, written out rather than read back from the
  // code under test.
  const OVERLAP = 120
  const TABS = ['Orders', 'Order Items', 'Returns', 'SKUs', 'Listings']
  const st = {}
  let tabs = {}
  let logs = []
  let savedHeaders = null
  let savedProps = null
  let savedSheet = null
  let savedFetch = null

  const memSheet = (name) => {
    if (name === 'Log') return { appendRow: (r) => logs.push(r), getLastRow: () => logs.length + 1 }
    const rows = tabs[name] || (tabs[name] = [])
    const head = gs.__headers(name) || []
    return {
      getLastRow: () => rows.length + 1,
      getLastColumn: () => head.length,
      getRange(r, c, nr, nc) {
        nr = nr || 1; nc = nc || 1
        return {
          getValues: () => Array.from({ length: nr }, (_, i) => {
            const row = r + i === 1 ? head : (rows[r + i - 2] || [])
            return Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j]))
          }),
          setValues(v) {
            v.forEach((vals, i) => {
              const at = r + i - 2
              rows[at] = rows[at] || []
              vals.forEach((x, j) => { rows[at][c - 1 + j] = x })
            })
            return this
          },
          setValue(x) { rows[r - 2] = rows[r - 2] || []; rows[r - 2][c - 1] = x; return this },
          clearContent() { rows.splice(r - 2, nr); return this },
          setFontWeight() { return this },
        }
      },
    }
  }
  const rowsOf = (name) => (tabs[name] || []).map((row) => {
    const o = {}
    ;(gs.__headers(name) || []).forEach((h, i) => { o[h] = row[i] })
    return o
  })
  const putRows = (name, objs) => {
    tabs[name] = objs.map((o) => gs.__headers(name).map((h) => (o[h] === undefined ? '' : o[h])))
  }
  const warned = (code) => logs.filter((l) => String(l[4]).indexOf('[' + code + ']') === 0).length
  const searches = (kind) => st.calls.filter((c) => c.path.indexOf(kind) >= 0)

  const answer = (url, opts) => {
    const parts = url.split('?')
    const path = parts[0].replace(/^https?:\/\/[^/]+/, '')
    const query = {}
    new URLSearchParams(parts[1] || '').forEach((v, k) => { query[k] = v })
    const body = opts && typeof opts.payload === 'string' ? JSON.parse(opts.payload) : {}
    st.calls.push({ path, query, body, run: st.run })
    st.clockMs += st.perCallMs
    // A token names the run that issued it, so a test can make TikTok refuse
    // one carried over from an earlier execution.
    const token = query.page_token ? query.page_token.split(':') : null
    if (token && st.tokensDieBetweenRuns && Number(token[0]) !== st.run) {
      return { code: 36009099, message: 'page_token expired (stub)' }
    }
    const from = token ? Number(token[1]) : 0
    const size = Number(query.page_size || 50)
    const slice = (list) => ({
      items: list.slice(from, from + size),
      next: from + size < list.length ? st.run + ':' + (from + size) : '',
    })
    if (path === '/order/202309/orders/search') {
      st.orderSearches++
      if (st.onOrderSearch) st.onOrderSearch(st.orderSearches)
      if (st.failOn && st.failOn(st.orderSearches)) return { code: 12019999, message: 'stub failure' }
      const byUpdate = body.update_time_ge !== undefined
      const pool = st.ordersFor ? st.ordersFor(query.shop_cipher) : st.orders
      const list = pool.filter((o) => {
        if (byUpdate && st.ignoreUpdateFilter) return true
        return byUpdate
          ? o.update_time >= body.update_time_ge && o.update_time < body.update_time_lt
          : o.create_time >= body.create_time_ge && o.create_time < body.create_time_lt
      }).concat(byUpdate ? st.strays : [])
        .sort((a, b) => (b.create_time - a.create_time) || (a.id < b.id ? -1 : 1))
      const p = slice(list)
      return { code: 0, data: { orders: p.items, next_page_token: p.next } }
    }
    if (path === '/return_refund/202309/returns/search') {
      // A throttle, as TikTok sends it: business code 36009002 on a 200, or
      // HTTP 429. ttFetch_ asks once more, so one pass is two of these.
      const throttle = typeof st.throttleReturns === 'function' ? st.throttleReturns(query.shop_cipher) : st.throttleReturns
      if (throttle === 429) return { __http: 429, code: 1, message: 'Too many requests (stub)' }
      if (throttle) return { code: 36009002, message: 'Too many requests (stub)' }
      if (st.failReturns) return { code: 12019999, message: 'returns scope not granted (stub)' }
      const list = st.returns.filter((r) => r.update_time >= body.update_time_ge)
        .sort((a, b) => b.create_time - a.create_time)
      const p = slice(list)
      return { code: 0, data: { return_orders: p.items, next_page_token: p.next } }
    }
    if (path.indexOf('/product/202309/products/') === 0 && st.product) return { code: 0, data: st.product }
    // Get Order Detail, answered from what the request carried (ids=...).
    if (path === '/order/202309/orders' && st.detail) return st.detail(String(query.ids || '').split(','), query)
    return { code: 12052001, message: 'not stubbed: ' + path }
  }
  const reply = (body) => ({ getResponseCode: () => body.__http || 200, getContentText: () => JSON.stringify(body) })
  const tiktok = {
    fetch: (url, opts) => reply(answer(url, opts)),
    fetchAll: (batch) => batch.map((b) => reply(answer(b.url, b))),
  }

  const lineOf = (id, over) => Object.assign({
    id: 'li-' + id, product_id: 'P1', product_name: 'Mug stream', sku_id: 'S1', seller_sku: 'A1',
    sku_name: 'A1 Mug', sale_price: '10', currency: 'SGD', display_status: 'AWAITING_SHIPMENT',
  }, over)
  const order = (id, updated, over) => Object.assign({
    id, status: 'AWAITING_SHIPMENT', create_time: updated - 100, update_time: updated,
    payment: { total_amount: '10', currency: 'SGD' }, line_items: [lineOf(id)],
  }, over)
  const ret = (id, updated, lineItemId) => ({
    return_id: id, order_id: 'o-' + id, return_type: 'REFUND',
    return_status: 'RETURN_OR_REFUND_REQUEST_COMPLETE', create_time: updated - 50, update_time: updated,
    return_line_items: [{ return_line_item_id: 'rl-' + id, order_line_item_id: lineItemId || 'li-x',
      sku_id: 'S1', seller_sku: 'A1', refund_amount: { refund_total: '10', currency: 'SGD' } }],
  })

  const install = (props) => {
    if (!savedHeaders) {
      savedHeaders = {}
      TABS.forEach((t) => { savedHeaders[t] = gs.__headers(t) })
      savedProps = authState.props
      savedSheet = gs.__getSheetImpl()
      savedFetch = gs.__getUrlFetch()
    }
    TABS.forEach((t) => gs.__setHeaders(t, gs.__realHeaders[t]))
    tabs = {}; logs = []
    Object.assign(st, {
      clockMs: T * 1000, run: 0, calls: [], orders: [], returns: [], strays: [], product: null,
      perCallMs: 0, ignoreUpdateFilter: false, tokensDieBetweenRuns: false,
      orderSearches: 0, onOrderSearch: null, ordersFor: null, beforeWrite: null, failOn: null,
      throttleReturns: false, failReturns: false, detail: null,
    })
    lockState.refused = false
    lockState.acquisitions = 0
    cacheState.store = {}
    cacheState.ttl = {}
    authState.props = Object.assign({
      HZ_APP_KEY: 'k', HZ_APP_SECRET: 's', HZ_ACCESS_TOKEN: 't', HZ_SHOP_CIPHER: 'c',
      HZ_ACCESS_EXPIRES: String(T + 60 * 86400),
      // Pushed an hour ago: the every-firing tier, unless a test says otherwise.
      LAST_LISTED_HZ: String((T - 3600) * 1000),
    }, props || {})
  }
  const restore = () => {
    lockState.refused = false
    if (!savedHeaders) return
    TABS.forEach((t) => gs.__setHeaders(t, savedHeaders[t]))
    authState.props = savedProps
    gs.__setSheetImpl(savedSheet)
    gs.__setUrlFetch(savedFetch)
    savedHeaders = null
    gs.invalidateRead_()
  }
  const withClock = (fn) => {
    const realNow = Date.now
    Date.now = () => st.clockMs
    gs.invalidateRead_()
    gs.__setUrlFetch(tiktok)
    gs.__setSheetImpl(memSheet)
    try { return fn() } finally { Date.now = realNow }
  }
  /** One firing of the timer, at `atSec` (or a minute after the last). */
  const run = (atSec) => {
    st.run++
    st.clockMs = (atSec !== undefined ? atSec : Math.floor(st.clockMs / 1000) + 60) * 1000
    withClock(() => gs.syncRecentOrdersOnce_())
  }
  const test = (name, fn) => check(name, () => { try { fn() } finally { restore() } })

  test('the boundary order is written once, not once a minute', () => {
    // The live symptom: TS-ORD-08 3,747 times, one a minute, because the same
    // order with one unresolvable line was rewritten on every run.
    install()
    st.orders = [order('o1', T - 30, { line_items: [lineOf('o1', { sku_id: '', seller_sku: '', sku_name: 'Default' })] })]
    run(T)
    eq(rowsOf('Order Items').length, 1)
    eq(warned('TS-ORD-08'), 1)
    const locks = lockState.acquisitions
    const versionBefore = authState.props.ORDERS_VERSION
    run(); run(); run()
    eq(searches('orders/search').length, 4, 'TikTok is still asked every minute')
    eq(warned('TS-ORD-08'), 1, 'but the unchanged order is not written, so not logged, again')
    eq(lockState.acquisitions, locks, 'and no lock is taken for nothing')
    eq(authState.props.ORDERS_VERSION, versionBefore, 'and the sold-count cache is not retired for nothing')
  })

  test('an idle run writes no property except its own run stamp', () => {
    install()
    st.orders = [order('o1', T - 30)]
    run(T)
    const before = Object.assign({}, authState.props)
    run()
    const changed = Object.keys(Object.assign({}, before, authState.props))
      .filter((k) => before[k] !== authState.props[k])
    eq(changed, ['LAST_SYNC_RUN_HZ'])
  })

  test('a changed order is written again', () => {
    install()
    st.orders = [order('o1', T - 30)]
    run(T)
    st.orders = [order('o1', T + 20, { status: 'CANCELLED', line_items: [lineOf('o1', { display_status: 'CANCELLED' })] })]
    run()
    eq(rowsOf('Order Items').map((r) => r.status), ['CANCELLED'])
    eq(authState.props.LAST_SYNCED_HZ, String(T + 20))
  })

  test('an order TikTok indexed late is still picked up', () => {
    install()
    st.orders = [order('o1', T - 10)]
    run(T)
    eq(authState.props.LAST_SYNCED_HZ, String(T - 10))
    // Stamped BEFORE o1, but only in TikTok's search after the run that read o1.
    st.orders.push(order('late', T - 40))
    run()
    eq(rowsOf('Orders').map((r) => r.order_id).sort(), ['late', 'o1'])
    eq(searches('orders/search').pop().body.update_time_ge, T - 10 - OVERLAP)
    eq(gs.SYNC_OVERLAP_S, OVERLAP)
  })

  test('returns overlap too, and their watermark is the newest change seen, not the clock', () => {
    install({ LAST_RETURNS_HZ: String(T - 600) })
    st.returns = [ret('r1', T - 300)]
    run(T)
    eq(searches('returns/search').pop().body.update_time_ge, T - 600 - OVERLAP)
    eq(authState.props.LAST_RETURNS_HZ, String(T - 300), 'TikTok\'s stamp, not ours')
    st.returns.push(ret('r2', T - 350))
    // Ten minutes on: the returns pass runs at most every RETURNS_EVERY_MIN (30 Nov).
    run(T + 600)
    eq(rowsOf('Returns').map((r) => r.return_id).sort(), ['r1', 'r2'])
    eq(logs.filter((l) => l[2] === 'sync_returns').length, 2, 'r2 written, r1 not again')
    run(T + 1200)
    eq(logs.filter((l) => l[2] === 'sync_returns').length, 2, 'an idle run writes no returns')
  })

  test('an order a little behind the lower bound is written, without the fallback', () => {
    install({ LAST_SYNCED_HZ: String(T - 60) })
    // TikTok answers the update_time query with one order ten minutes behind it.
    st.strays = [order('lag', T - 800)]
    run(T)
    eq(warned('TS-ORD-25'), 0)
    eq(st.calls.some((c) => c.body.create_time_ge !== undefined), false, 'no creation-time fallback')
    eq(rowsOf('Orders').map((r) => r.order_id), ['lag'])
  })

  test('a filter genuinely ignored still falls back, and the returns pass still runs', () => {
    install({ LAST_SYNCED_HZ: String(T - 60) })
    st.orders = [order('fresh', T - 30), order('ancient', T - 2 * 86400)]
    st.returns = [ret('r1', T - 100)]
    st.ignoreUpdateFilter = true
    run(T)
    eq(warned('TS-ORD-25'), 1)
    eq(st.calls.some((c) => c.body.create_time_ge !== undefined), true, 'fell back to creation time')
    eq(rowsOf('Orders').map((r) => r.order_id), ['fresh'])
    eq(authState.props.LAST_SYNCED_HZ, String(T - 60), 'an ignored filter does not move the watermark')
    eq(rowsOf('Returns').map((r) => r.return_id), ['r1'], 'refunds are still read on a fallback run')
  })

  const backlog = (n) => {
    const out = []
    for (let i = 0; i < n; i++) out.push(order('b' + String(i).padStart(5, '0'), T - 86400 + 10 + i * 20))
    return out
  }

  test('a backlog past sixty pages is written as it is read, and finished on the next run', () => {
    install({ LAST_SYNCED_HZ: String(T - 86400) })
    const N = 61 * 50 + 7
    st.orders = backlog(N)
    st.perCallMs = 5000
    run(T)
    const first = rowsOf('Orders').length
    eq(warned('TS-ORD-02') + warned('TS-ORD-24'), 0, 'no give-up at sixty pages')
    eq(first > 0 && first < N, true, 'written page by page before the budget ran out: ' + first)
    eq(warned('TS-ORD-34'), 1, 'and it says it stopped')
    eq(Boolean(authState.props.SYNC_CURSOR_HZ), true, 'where it stopped is saved')
    eq(authState.props.LAST_SYNCED_HZ, String(T - 86400), 'the watermark waits for the last page')
    const lastMs = st.clockMs
    eq(lastMs - T * 1000 <= gs.SYNC_BUDGET_MS + st.perCallMs * 2, true, 'stopped near the budget')
    run()
    eq(rowsOf('Orders').length, N, 'every order, once')
    eq(new Set(rowsOf('Orders').map((r) => r.order_id)).size, N)
    eq(authState.props.SYNC_CURSOR_HZ, undefined, 'the scan is finished')
    eq(authState.props.LAST_SYNCED_HZ, String(T - 86400 + 10 + (N - 1) * 20))
    const resumed = searches('orders/search').filter((c) => c.run === 2)[0]
    eq(Boolean(resumed.query.page_token), true, 'the second run carried on, it did not start again')
  })

  test('a write refused by a busy lock loses nothing: the next run reads it again', () => {
    // TS-ORD-24 BUSY is in the live Log: a push held the lock for the length
    // of the sync's wait. Nothing is remembered as written, and no saved page
    // points past it, until it has been written — so the next run asks again
    // from the unmoved watermark.
    install({ LAST_SYNCED_HZ: String(T - 86400) })
    st.orders = backlog(120)
    st.onOrderSearch = (n) => { if (n === 2) lockState.refused = true }
    run(T)
    eq(warned('TS-ORD-24'), 1, 'the run says it failed')
    eq(rowsOf('Orders').length, 0, 'nothing was written')
    eq(authState.props.SYNC_CURSOR_HZ, undefined, 'and nothing says it was')
    lockState.refused = false
    st.onOrderSearch = null
    run()
    eq(searches('orders/search').filter((c) => c.run === 2)[0].query.page_token, undefined,
      'from the start, not from a page past what was lost')
    eq(rowsOf('Orders').length, 120)
    eq(authState.props.SYNC_CURSOR_HZ, undefined)
    eq(authState.props.LAST_SYNCED_HZ, String(T - 86400 + 10 + 119 * 20))
  })

  test('a saved page TikTok will not continue from is started again, not skipped', () => {
    install({ LAST_SYNCED_HZ: String(T - 86400) })
    st.orders = backlog(61 * 50)
    st.perCallMs = 5000
    st.tokensDieBetweenRuns = true
    run(T)
    run()
    eq(warned('TS-ORD-35'), 1)
    const second = searches('orders/search').filter((c) => c.run === 2)
    eq(Boolean(second[0].query.page_token), true, 'it tried the saved page first')
    eq(second[1].query.page_token, undefined, 'then asked again from the start')
    eq(second[1].body.update_time_ge, T - 86400 - OVERLAP, 'from the unmoved watermark')
    eq(authState.props.LAST_SYNCED_HZ, String(T - 86400))
  })

  test('the one-run-at-a-time guard lasts as long as the longest run can', () => {
    // A run may now spend SYNC_BUDGET_MS on a backlog and then do returns. A
    // five-minute guard could lapse under it and let a second run resume the
    // same saved page alongside it.
    install()
    withClock(() => gs.syncRecentOrders({ triggerUid: 'sync-trigger' }))
    eq(cacheState.ttl.sync_running, 360)
    eq(cacheState.store.sync_running, undefined, 'and it is released when the run ends')
  })

  // ── the returns pass's own pace (30 Nov) ──
  //
  // "[TS-ORD-30] HZ: returns sync failed (orders are unaffected): Error: Could
  // not read returns: Too many requests ... (TikTok 36009002)", a few times a
  // day: the pass ran on every one-minute firing through a stream.

  const returnsRuns = () => [...new Set(searches('returns/search').map((c) => c.run))]
  const paceOf = () => JSON.parse(authState.props[gs.RETURNS_PACE_KEY] || '{}')

  test('the returns wait: ten minutes, then 10, 20, 40 and at most 60 after throttles in a row', () => {
    eq([0, 1, 2, 3, 4, 5, 9].map((n) => gs.returnsWaitMin_(n)), [10, 10, 20, 40, 60, 60, 60])
    eq(gs.returnsPace_('not json'), {}, 'an unreadable pace is "none yet": the pass runs')
    eq(gs.returnsPace_('[1]'), {})
    eq(gs.returnsPace_(''), {})
    const at = T * 1000
    eq(gs.returnsDue_({}, 'HZ', at), true, 'never run: due')
    eq(gs.returnsDue_({ HZ: { at, throttles: 0 } }, 'HZ', at + 9 * 60000), false)
    eq(gs.returnsDue_({ HZ: { at: at + 5000, throttles: 0 } }, 'HZ', at + 10 * 60000), true,
      'thirty seconds of slack: a firing a few seconds early is not pushed back ten minutes')
    eq(gs.returnsDue_({ HZ: { at, throttles: 2 } }, 'HZ', at + 19 * 60000), false)
    eq(gs.returnsDue_({ HZ: { at, throttles: 2 } }, 'HZ', at + 20 * 60000), true)
    eq(gs.returnsDue_({ HZ: { at: at + 3600000, throttles: 4 } }, 'HZ', at), true, 'a stamp in the future is not waited out')
    eq(gs.returnsDue_({ TM: { at, throttles: 4 } }, 'HZ', at + 60000), true, 'per shop')
  })

  test('during a stream orders are read every minute and returns every ten', () => {
    install()
    st.orders = [order('o1', T - 30)]
    for (let i = 0; i <= 20; i++) run(T + i * 60)
    eq(new Set(searches('orders/search').map((c) => c.run)).size, 21, 'orders: every firing, unchanged')
    eq(returnsRuns(), [1, 11, 21], 'returns: at 0, 10 and 20 minutes')
    eq(warned('TS-ORD-30'), 0)
  })

  test('a shop on the ten-minute tier still reads returns every ten minutes, not every twenty', () => {
    // The pace is stamped when the shop's turn starts, so a slow orders pass
    // does not push its returns to the following turn.
    install({ LAST_LISTED_HZ: String((T - 20 * 3600) * 1000) })
    st.perCallMs = 90 * 1000
    run(T)
    for (let i = 1; i <= 20; i++) run(T + i * 60)
    eq(returnsRuns(), [1, 11, 21])
  })

  test('a throttled returns pass backs off 10, 20, 40, 60 min with one warning a step, and resets on success', () => {
    install()
    st.throttleReturns = true
    const start = T
    // Every minute for three and a quarter hours, still inside the live tier.
    for (let m = 0; m <= 195; m++) run(start + m * 60)
    eq(returnsRuns().map((r) => r - 1), [0, 10, 30, 70, 130, 190], 'minutes of each attempt')
    eq(new Set(searches('orders/search').map((c) => c.run)).size, 196, 'orders asked every minute throughout')
    eq(warned('TS-ORD-30'), 6, 'one Log line per attempt, not one per minute')
    const lines = logs.filter((l) => String(l[4]).indexOf('[TS-ORD-30]') === 0).map((l) => String(l[4]))
    eq(lines[0].indexOf('36009002') > 0, true, "TikTok's number is kept")
    eq(lines.map((l) => (l.match(/waits (\d+) min/) || [])[1]), ['10', '20', '40', '60', '60', '60'])
    eq(paceOf().HZ.throttles, 6)

    st.throttleReturns = false
    st.returns = [ret('r1', start + 100)]
    let m = 196
    while (returnsRuns().length === 6) run(start + (m++) * 60)
    eq(m - 1, 250, 'tried again 60 minutes after the last throttle')
    eq(rowsOf('Returns').map((r) => r.return_id), ['r1'])
    eq(paceOf().HZ.throttles, 0, 'a success puts it back on the normal pace')
    eq(warned('TS-ORD-30'), 6, 'and says nothing')
    for (let k = 0; k < 10; k++) run(start + (m++) * 60)
    eq(returnsRuns().length, 8, 'ten minutes later, not sixty')
  })

  test('HTTP 429 is a throttle too', () => {
    install()
    st.throttleReturns = 429
    run(T)
    eq(paceOf().HZ.throttles, 1)
    run(T + 600)
    eq(paceOf().HZ.throttles, 2)
  })

  test('a failure that is not a throttle keeps the normal pace and does not back off', () => {
    install()
    st.failReturns = true
    for (let m = 0; m <= 20; m++) run(T + m * 60)
    eq(returnsRuns(), [1, 11, 21])
    eq(paceOf().HZ.throttles, 0)
    // Logged as before; warn_ folds the same words repeated inside ten minutes.
    eq(warned('TS-ORD-30') >= 1, true)
  })

  test('every shop shares one pace property, and the pass adds no other key', () => {
    install({
      TM_APP_KEY: 'k', TM_APP_SECRET: 's', TM_ACCESS_TOKEN: 't', TM_SHOP_CIPHER: 'c-tm',
      TM_ACCESS_EXPIRES: String(T + 60 * 86400), LAST_LISTED_TM: String((T - 60) * 1000),
      PM_APP_KEY: 'k', PM_APP_SECRET: 's', PM_ACCESS_TOKEN: 't', PM_SHOP_CIPHER: 'c-pm',
      PM_ACCESS_EXPIRES: String(T + 60 * 86400), LAST_LISTED_PM: String((T - 120) * 1000),
    })
    // PM throttled, the others not: the back-off is per shop.
    st.throttleReturns = (cipher) => cipher === 'c-pm'
    const before = Object.keys(authState.props)
    for (let m = 0; m <= 10; m++) run(T + m * 60)
    const added = Object.keys(authState.props).filter((k) => before.indexOf(k) < 0)
    eq(added.filter((k) => /PACE/.test(k)), [gs.RETURNS_PACE_KEY], 'one pace key for three shops')
    eq(added.filter((k) => /RETURN/.test(k) && k !== gs.RETURNS_PACE_KEY &&
      !/^(LAST_RETURNS_|RETURNS_SEEN_)/.test(k)), [], 'and no new per-shop key')
    const pace = paceOf()
    eq(Object.keys(pace).sort(), ['HZ', 'PM', 'TM'])
    eq([pace.HZ.throttles, pace.TM.throttles, pace.PM.throttles], [0, 0, 2])
    eq(authState.props[gs.RETURNS_PACE_KEY].length < 200, true, 'a few dozen characters a shop')
    const perShop = (cipher) => [...new Set(searches('returns/search')
      .filter((c) => c.query.shop_cipher === cipher).map((c) => c.run))]
    eq(perShop('c'), [1, 11])
    eq(perShop('c-tm'), [1, 11])
    eq(perShop('c-pm'), [1, 11], 'PM: first throttle waits ten minutes, like a healthy shop')
  })

  test('a deferred or throttled pass resumes from its watermark: nothing is skipped', () => {
    install({ LAST_RETURNS_HZ: String(T - 600) })
    st.returns = [ret('r1', T - 300)]
    run(T)
    eq(authState.props.LAST_RETURNS_HZ, String(T - 300))
    // Changed while the pass is not due, and one indexed late, inside the overlap.
    st.returns.push(ret('r2', T + 100), ret('late', T - 330))
    for (let m = 1; m < 10; m++) run(T + m * 60)
    eq(searches('returns/search').filter((c) => c.run > 1).length, 0, 'deferred: not asked')
    eq(authState.props.LAST_RETURNS_HZ, String(T - 300), 'and the watermark has not moved')
    // Throttled when it comes due: the watermark still does not move.
    st.throttleReturns = true
    run(T + 600)
    eq(authState.props.LAST_RETURNS_HZ, String(T - 300))
    eq(rowsOf('Returns').map((r) => r.return_id), ['r1'])
    st.throttleReturns = false
    st.returns.push(ret('r3', T + 900))
    for (let m = 11; m <= 20; m++) run(T + m * 60)
    const resumed = searches('returns/search').filter((c) => c.run === 21)
    eq(resumed.length, 1, 'the next attempt is ten minutes after the throttle')
    eq(resumed[0].body.update_time_ge, T - 300 - OVERLAP, 'from the same watermark, with the overlap')
    eq(rowsOf('Returns').map((r) => r.return_id).sort(), ['late', 'r1', 'r2', 'r3'])
    eq(authState.props.LAST_RETURNS_HZ, String(T + 900))
  })

  test('the morning after, TikTok is asked every ten minutes, not every minute', () => {
    install({ LAST_LISTED_HZ: String((T - 20 * 3600) * 1000) })
    run(T)
    eq(searches('orders/search').length, 1)
    for (let i = 0; i < 8; i++) run()
    eq(searches('orders/search').length, 1, 'nine firings, one sync')
    run(); run()
    eq(searches('orders/search').length, 2)
  })

  test('the next listing refresh after a sync sees it, not a minute later', () => {
    install()
    st.orders = [order('o1', T - 30)]
    run(T)
    const count = () => withClock(() => gs.salesFor_(gs.variationSalesCached_('P1'), 'S1', 'A1'))
    eq(count().units, 1)
    st.orders = [order('o1', T + 20, { status: 'CANCELLED', line_items: [lineOf('o1', { display_status: 'CANCELLED' })] })]
    run()
    eq(count().units, 0, 'the cancellation shows on the very next read')
    eq(count().unsold, 1)
  })

  test('a refund written to Returns retires the cached count too', () => {
    install()
    st.orders = [order('o1', T - 30)]
    run(T)
    const count = () => withClock(() => gs.salesFor_(gs.variationSalesCached_('P1'), 'S1', 'A1'))
    eq(count().units, 1)
    st.returns = [ret('r1', T + 30, 'li-o1')]
    run(T + 600)
    eq(count().units, 0)
    eq(count().refunded, 1)
  })

  test('with nothing written, the count is kept for half an hour rather than a minute', () => {
    // Not six hours: every version leaves an entry behind, and a cache full of
    // dead ones is evicted from at will — the sync's run guard lives there.
    install()
    st.orders = [order('o1', T - 30)]
    run(T)
    withClock(() => gs.variationSalesCached_('P1'))
    const keys = Object.keys(cacheState.ttl).filter((k) => k.indexOf('sales:') === 0)
    eq(keys.length, 1)
    eq(cacheState.ttl[keys[0]], 1800)
    eq(gs.SALES_CACHE_TTL_S, 1800)
  })

  test('pages are read back to back: nothing is written between two page reads', () => {
    // A write can wait thirty seconds for the lock behind a push. If TikTok's
    // page token is a position in the results, an order on a page already
    // read that changes during that wait shifts the rest up one, and an
    // unread order is skipped for good. The reviewer's probe: 80 orders, ten
    // on page one changing before page two is fetched.
    install({ LAST_SYNCED_HZ: String(T - 86400) })
    st.orders = backlog(120)
    const writtenAt = []
    st.onOrderSearch = () => writtenAt.push(rowsOf('Orders').length)
    run(T)
    eq(writtenAt, [0, 0, 0], 'no rows written before the last page was read')
    eq(rowsOf('Orders').length, 120)
  })

  test('a shop streaming now is read first, and one catching up cannot starve it', () => {
    // HZ quiet for five days with a backlog, PM live: before, HZ went first
    // (alphabetical) and spent the whole four minutes, so PM got one page a
    // run, five minutes apart.
    install({
      LAST_SYNCED_HZ: String(T - 86400),
      LAST_LISTED_HZ: String((T - 5 * 86400) * 1000),
      PM_APP_KEY: 'k', PM_APP_SECRET: 's', PM_ACCESS_TOKEN: 't', PM_SHOP_CIPHER: 'c-pm',
      PM_ACCESS_EXPIRES: String(T + 60 * 86400),
      LAST_LISTED_PM: String((T - 60) * 1000),
      LAST_SYNCED_PM: String(T - 3600),
    })
    const hz = backlog(61 * 50)
    const pm = []
    for (let i = 0; i < 120; i++) pm.push(order('pm' + String(i).padStart(4, '0'), T - 3000 + i * 20))
    st.ordersFor = (cipher) => (cipher === 'c-pm' ? pm : hz)
    st.perCallMs = 5000
    run(T)
    const pmRows = rowsOf('Orders').filter((o) => String(o.order_id).indexOf('pm') === 0)
    eq(pmRows.length, 120, 'the live shop is fully synced in the same run')
    const first = searches('orders/search')[0]
    eq(first.query.shop_cipher, 'c-pm', 'and read first')
    const hzReads = searches('orders/search').filter((c) => c.query.shop_cipher !== 'c-pm').length
    eq(hzReads <= 10, true, 'the shop catching up got about 45 s, not 4 minutes: ' + hzReads + ' pages')
    eq(warned('TS-ORD-34') >= 1, true, 'and says it will carry on')
  })

  test('a page that fails mid-scan keeps the pages read before it, and the next run carries on there', () => {
    // Held pages are written every ten; a failure on page 5 used to drop
    // pages 1-4 — the newest orders among them — on every run it happened.
    install({ LAST_SYNCED_HZ: String(T - 86400) })
    st.orders = backlog(30 * 50)
    st.failOn = (n) => n === 5
    run(T)
    eq(warned('TS-ORD-24'), 1, 'the run says it failed')
    eq(rowsOf('Orders').length, 200, 'the four pages read before it are written')
    eq(Boolean(authState.props.SYNC_CURSOR_HZ), true, 'and the scan is saved at the page that failed')
    st.failOn = null
    run()
    eq(searches('orders/search').filter((c) => c.run === 2)[0].query.page_token, '1:200', 'it carries on there')
    eq(rowsOf('Orders').length, 1500)
  })

  test('a shop catching up stays capped even when a read has just stamped it active', () => {
    // Opening the Orders tab for HZ stamps it active. That made HZ "live" and
    // lifted its cap, and the streaming shop waited behind four minutes again.
    install({
      LAST_SYNCED_HZ: String(T - 86400),
      LAST_LISTED_HZ: String((T - 30) * 1000),
      PM_APP_KEY: 'k', PM_APP_SECRET: 's', PM_ACCESS_TOKEN: 't', PM_SHOP_CIPHER: 'c-pm',
      PM_ACCESS_EXPIRES: String(T + 60 * 86400),
      LAST_LISTED_PM: String((T - 60) * 1000),
      LAST_SYNCED_PM: String(T - 3600),
    })
    const hz = backlog(61 * 50)
    const pm = []
    for (let i = 0; i < 120; i++) pm.push(order('pm' + String(i).padStart(4, '0'), T - 3000 + i * 20))
    st.ordersFor = (cipher) => (cipher === 'c-pm' ? pm : hz)
    st.perCallMs = 5000
    run(T)
    const pmRows = rowsOf('Orders').filter((o) => String(o.order_id).indexOf('pm') === 0)
    eq(pmRows.length, 120, 'the streaming shop is fully synced')
    const hzReads = searches('orders/search').filter((c) => c.query.shop_cipher !== 'c-pm').length
    eq(hzReads <= 10, true, 'the shop catching up was capped: ' + hzReads + ' pages')
  })

  check('shopsToSync_ puts the most recently active shop first', () => {
    const now = 1_790_000_000_000
    eq(gs.shopsToSync_({ HZ: now - 3600e3, PM: now - 60e3, TM: now - 7200e3 }, now, {}, {}), ['PM', 'HZ', 'TM'])
  })

  test('the listing screen shows unpaid apart from cancelled, and the total does not move', () => {
    install()
    putRows('SKUs', [{
      sku_id: 's1', listing_id: 'P1', shop_id: 'HZ', identifier: 'A1', variant: 'Mug', price: '10',
      status: 'pushed', tiktok_sku_id: 'S1', confirmed_at: '2026-09-20T00:00:00.000Z',
      created_at: '2026-09-20T00:00:00.000Z', pushed_at: '2026-09-20T00:00:00.000Z',
    }])
    st.orders = [
      order('o1', T - 30, { status: 'DELIVERED', line_items: [lineOf('o1', { display_status: 'DELIVERED' })] }),
      order('o2', T - 40, { status: 'CANCELLED', line_items: [lineOf('o2', { display_status: 'CANCELLED' })] }),
      order('o3', T - 50, { status: 'UNPAID', line_items: [lineOf('o3', { display_status: 'UNPAID' })] }),
    ]
    run(T)
    st.product = {
      id: 'P1', title: 'Mug stream', status: 'ACTIVATE',
      skus: [{ id: 'S1', seller_sku: 'A1', price: { sale_price: '10' },
        sales_attributes: [{ id: '100089', name: 'Design', value_id: 'v1', value_name: 'A1 Mug' }],
        inventory: [{ warehouse_id: 'W1', quantity: 5 }] }],
    }
    const v = withClock(() => gs.listingState_('P1')).variants.find((x) => x.identifier === 'A1')
    eq(v.sold, 1)
    eq(v.cancelled, 1, 'cancelled is what was cancelled')
    eq(v.unpaid, 1)
    eq(v.stock_available, 5)
    // available + sold, exactly as before UNPAID had a name: whether TikTok
    // takes an unpaid unit out of stock is not confirmed either way.
    eq(v.stock_total, 6)
  })

  // ── live sales by LIVE room (29 Nov) ──

  test("a line item's room_id is stored, in a new column at the END of Order Items", () => {
    install()
    const head = gs.__headers('Order Items')
    eq(head[head.length - 1], 'room_id')
    eq(head.slice(0, -1).indexOf('line_item_id'), head.length - 2, 'every earlier column where it was')
    st.orders = [
      order('o1', T - 30, { line_items: [lineOf('o1', { room_id: '7300000000000000001' })] }),
      order('o2', T - 40),                                   // not bought in a LIVE
    ]
    run(T)
    const rows = rowsOf('Order Items')
    eq(rows.find((r) => r.order_id === 'o1').room_id, '7300000000000000001')
    eq(rows.find((r) => r.order_id === 'o2').room_id, '')
  })

  const liveSetup = () => {
    install()
    putRows('SKUs', [
      { sku_id: 's1', listing_id: 'P1', shop_id: 'HZ', identifier: 'A1', status: 'pushed', tiktok_sku_id: 'S1', created_by: 'Ela' },
      { sku_id: 's2', listing_id: 'P1', shop_id: 'HZ', identifier: 'A2', status: 'pushed', tiktok_sku_id: 'S2', created_by: 'Brien Chua' },
      { sku_id: 's3', listing_id: 'P2', shop_id: 'HZ', identifier: 'B1', status: 'pushed', tiktok_sku_id: 'S9', created_by: 'Wen Xuan' },
    ])
    const R1 = '7300000000000000001', R2 = '7300000000000000002'
    const li = (id, over) => lineOf(id, over)
    st.orders = [
      // Room 1 (Ashleah's stream, listing P1): two sold, one cancelled, one unpaid.
      order('o1', T - 3000, { line_items: [li('o1', { room_id: R1 }), li('o1b', { room_id: R1, sku_id: 'S2', seller_sku: 'A2', sale_price: '5' })] }),
      order('o2', T - 2900, { status: 'CANCELLED', line_items: [li('o2', { room_id: R1, display_status: 'CANCELLED' })] }),
      order('o3', T - 2800, { status: 'UNPAID', line_items: [li('o3', { room_id: R1, display_status: 'UNPAID' })] }),
      // Room 2 (our stream, listing P2), later.
      order('o4', T - 100, { line_items: [li('o4', { room_id: R2, product_id: 'P2', sku_id: 'S9', seller_sku: 'B1', sale_price: '7' })] }),
      // Not in a LIVE: a buyer off the shop page, listing P1.
      order('o5', T - 1000, { line_items: [li('o5')] }),
      // Bought in room 1, but 13 hours ago: outside a 12-hour window.
      order('o6', T - 60, { create_time: T - 13 * 3600, line_items: [li('o6', { room_id: R1 })] }),
    ]
    run(T)
    return { R1, R2 }
  }

  test('live sales are grouped by room, newest first, by the one sold rule', () => {
    const { R1, R2 } = liveSetup()
    const out = withClock(() => gs.liveSales_('HZ', 'P1', 12))
    eq(out.rooms.map((r) => r.room_id), [R2, '', R1], 'by last_at, newest first; blank is "not in a LIVE"')
    const r1 = out.rooms.find((r) => r.room_id === R1)
    eq([r1.sales, r1.units, r1.orders, r1.cancelled], [15, 2, 1, 2], 'cancelled includes unpaid; o6 is outside the window')
    eq(r1.listings, [{ listing_id: 'P1', units: 2 }])
    eq(r1.listers, ['Brien Chua', 'Ela'])
    eq(r1.first_at <= r1.last_at, true)
    eq(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(r1.first_at), true, r1.first_at)
    const r2 = out.rooms.find((r) => r.room_id === R2)
    eq([r2.sales, r2.units, r2.orders, r2.listers], [7, 1, 1, ['Wen Xuan']])
    eq(r2.listings, [{ listing_id: 'P2', units: 1 }])
    const none = out.rooms.find((r) => r.room_id === '')
    eq([none.units, none.sales], [1, 10])
    eq(out.room_ids_seen, true)
    // The listing over the window whatever the room: o1 (2 lines), o5 sold;
    // o2 and o3 cancelled.
    eq(out.listing, { listing_id: 'P1', sales: 25, units: 3, orders: 2, cancelled: 2, first_at: r1.first_at })
    eq(typeof out.checked_at, 'string')
  })

  test('hours widens the window, to 24 at most', () => {
    const { R1 } = liveSetup()
    const out = withClock(() => gs.liveSales_('HZ', '', 24))
    eq(out.rooms.find((r) => r.room_id === R1).units, 3, 'o6, 13 hours ago, is inside 24')
    eq(out.listing, undefined, 'no listing asked for, no fallback figure')
    eq(gs.liveSalesHours_(undefined), 12)
    eq(gs.liveSalesHours_(''), 12)
    eq(gs.liveSalesHours_('abc'), 12)
    eq(gs.liveSalesHours_(-3), 12)
    eq(gs.liveSalesHours_(48), gs.LIVE_SALES_MAX_HOURS)
    eq(gs.liveSalesHours_('6'), 6)
  })

  test('live sales are cached briefly, and a sync that writes an order is seen at once', () => {
    liveSetup()
    const first = withClock(() => gs.liveSales_('HZ', 'P1', 12))
    const keys = Object.keys(cacheState.store).filter((k) => k.indexOf('live:') === 0)
    eq(keys.length, 1)
    eq(cacheState.ttl[keys[0]], gs.LIVE_SALES_CACHE_TTL_S)
    eq(gs.LIVE_SALES_CACHE_TTL_S <= 60, true, 'briefly')
    // A second ask inside the TTL is answered from the cache, not the tab.
    tabs['Order Items'] = []
    eq(withClock(() => gs.liveSales_('HZ', 'P1', 12)), first)
    // A sync that writes bumps the orders version, so the next ask reads again.
    st.orders = [order('o9', T + 30, { line_items: [lineOf('o9', { room_id: 'R9' })] })]
    run(T + 60)
    const after = withClock(() => gs.liveSales_('HZ', 'P1', 12))
    eq(after.rooms.map((r) => r.room_id), ['R9'])
  })

  // 29 Nov audit: two phones on two listings of one shop each missed and each
  // re-read the whole Order Items tab after every sync.
  test("one read serves every listing's pill in the shop", () => {
    liveSetup()
    const p1 = withClock(() => gs.liveSales_('HZ', 'P1', 12))
    // The tab emptied: anything not served from the one entry would show it.
    const kept = tabs['Order Items']
    tabs['Order Items'] = []
    gs.invalidateRead_()
    const p2 = withClock(() => gs.liveSales_('HZ', 'P2', 12))
    const none = withClock(() => gs.liveSales_('HZ', 'P404', 12))
    const shop = withClock(() => gs.liveSales_('HZ', '', 12))
    eq(Object.keys(cacheState.store).filter((k) => k.indexOf('live:') === 0).length, 1, 'one entry for the shop')
    eq(p2.rooms, p1.rooms)
    eq([p2.listing.listing_id, p2.listing.units, p2.listing.sales, p2.listing.orders], ['P2', 1, 7, 1])
    eq(none.listing, { listing_id: 'P404', sales: 0, units: 0, orders: 0, cancelled: 0, first_at: '' })
    eq(shop.listing, undefined)
    eq('by_listing' in p2, false, 'the shape on the wire is unchanged')
    // And the same figures a fresh read gives.
    tabs['Order Items'] = kept
    cacheState.store = {}
    gs.invalidateRead_()
    eq(withClock(() => gs.liveSales_('HZ', 'P2', 12)).listing, p2.listing)
  })

  test('before TikTok sends room_id, every sale is "not in a LIVE" and the listing figure stands in', () => {
    install()
    st.orders = [order('o1', T - 30), order('o2', T - 40, { line_items: [lineOf('o2', { product_id: 'P2' })] })]
    run(T)
    const out = withClock(() => gs.liveSales_('HZ', 'P1', 12))
    eq(out.room_ids_seen, false)
    eq(out.rooms.length, 1)
    eq(out.rooms[0].room_id, '')
    eq(out.rooms[0].listers, [], 'no SKU rows: a Seller Center variation has no lister')
    eq([out.listing.units, out.listing.sales, out.listing.orders], [1, 10, 1])
  })

  test('live sales for an unknown shop are refused with a code', () => {
    install()
    let err = null
    try { withClock(() => gs.liveSales_('NOPE', '', 12)) } catch (e) { err = e }
    eq(err && gs.codeOf_(err), 'TS-ORD-39')
  })

  test('liveSales is routed for a signed-in user, from the query string alone', () => {
    liveSetup()
    const res = withClock(() => gs.route_('liveSales', { shop_id: 'HZ', listing_id: 'P1', hours: '12' }, {}, { name: 'Ela', email: 'ela@example.com', role: 'lister' }))
    const out = JSON.parse(res.text)
    eq(out.listing.listing_id, 'P1')
    eq(Array.isArray(out.rooms), true)
  })

  // ── cost per listing on the Orders screen (29 Nov) ──

  test("the Orders screen's per-listing cost: typed cost x sold units in the window", () => {
    install()
    putRows('SKUs', [
      { sku_id: 's1', listing_id: 'P1', shop_id: 'HZ', identifier: 'A1', status: 'pushed', tiktok_sku_id: 'S1', cost: '3.5', cost_currency: 'SGD', created_at: '2026-11-20T00:00:00Z' },
      { sku_id: 's2', listing_id: 'P1', shop_id: 'HZ', identifier: 'A2', status: 'pushed', tiktok_sku_id: 'S2', cost: '', cost_currency: '', created_at: '2026-11-20T00:00:00Z' },
    ])
    st.orders = [
      order('o1', T - 30, { line_items: [lineOf('o1'), lineOf('o1b')] }),                                   // 2 x A1
      order('o2', T - 40, { line_items: [lineOf('o2', { sku_id: 'S2', seller_sku: 'A2' })] }),              // A2, no cost
      order('o3', T - 50, { status: 'CANCELLED', line_items: [lineOf('o3', { display_status: 'CANCELLED' })] }), // not sold
      // Synced with a blank seller_sku: found again by TikTok's sku id.
      order('o4', T - 60, { line_items: [lineOf('o4', { seller_sku: '', sku_name: 'Default' })] }),
    ]
    run(T)
    const day = new Date((T + 8 * 3600) * 1000).toISOString().slice(0, 10)
    const out = withClock(() => gs.orderSummary_('HZ', day, '00:00', day, '23:59'))
    const p1 = out.listings.find((l) => l.listing_id === 'P1')
    eq(p1.cost_total, { amount: 10.5, currency: 'SGD', amounts: { SGD: 10.5 }, costed_units: 3, units: 4 })
    eq(p1.sold_units, 4, 'the cost uses the same sold units the screen shows')
  })

  // 29 Nov audit: the Orders screen polls every 60 s and each poll read the
  // whole Order Items tab.
  test('the orders summary is cached for a minute, and any order or SKU write is seen at once', () => {
    install()
    st.orders = [order('o1', T - 30), order('o2', T - 40)]
    run(T)
    const day = new Date((T + 8 * 3600) * 1000).toISOString().slice(0, 10)
    const ask = () => withClock(() => gs.orderSummary_('HZ', day, '00:00', day, '23:59'))
    const first = ask()
    eq(first.total_orders, 2)
    const key = Object.keys(cacheState.store).find((k) => k.indexOf('osum:') === 0)
    eq(cacheState.ttl[key], 60)
    const kept = tabs['Order Items']
    tabs['Order Items'] = []
    gs.invalidateRead_()
    eq(ask(), first, 'a second poll inside the minute reads nothing')
    eq(withClock(() => gs.orderSummary_('HZ', day, '12:00', day, '23:59')).total_orders, 0, 'another window is another question')
    gs.bumpSkuVersion_()
    eq(ask().total_orders, 0, 'a SKUs write (a cost typed) is seen on the next poll')
    tabs['Order Items'] = kept
    gs.invalidateRead_()
    st.orders = [order('o3', T + 30)]
    run(T + 60)
    eq(ask().total_orders, 3, 'so is a sync that wrote an order')
  })

  // ── per-SKU summary and the orders behind a SKU (9 Dec) ──

  const BUYER = { name: 'Jane Testbuyer', nick: 'janie_t_9931', phone: '(+65)9123-4567' }
  const skuWorld = () => {
    install()
    putRows('SKUs', [
      { sku_id: 's1', listing_id: 'P1', shop_id: 'HZ', identifier: 'A1', status: 'pushed', tiktok_sku_id: 'S1', cost: '2', cost_currency: 'USD', created_at: '2026-11-20T00:00:00Z' },
      { sku_id: 's2', listing_id: 'P1', shop_id: 'HZ', identifier: 'A2', status: 'pushed', tiktok_sku_id: 'S2', cost: '', cost_currency: '', created_at: '2026-11-20T00:00:00Z' },
    ])
    st.orders = [
      order('101', T - 30, { line_items: [lineOf('101'), lineOf('101b')] }),                                     // 2 x A1 @10, sold
      order('102', T - 40, { line_items: [lineOf('102', { sale_price: '12.5' })] }),                              // A1 @12.5, sold
      order('103', T - 50, { status: 'CANCELLED', line_items: [lineOf('103', { display_status: 'CANCELLED' })] }), // A1 cancelled
      order('104', T - 60, { line_items: [lineOf('104')] }),                                                     // A1, refunded below
      order('105', T - 70, { status: 'UNPAID', line_items: [lineOf('105', { display_status: 'UNPAID' })] }),     // A1 awaiting payment
      order('106', T - 80, { line_items: [lineOf('106', { sku_id: 'S2', seller_sku: 'A2', sku_name: 'A2 Cup' })] }), // A2, no cost
    ]
    st.returns = [ret('r1', T - 20, 'li-104')]
    run(T)
  }
  const today = () => new Date((T + 8 * 3600) * 1000).toISOString().slice(0, 10)
  const admin = { name: 'Brien', email: 'boss@example.com', role: 'admin' }
  const lister = { name: 'Ela', email: 'ela@example.com', role: 'lister' }
  const withUsers = () => {
    putRows('Users', [
      { email: admin.email, name: admin.name, role: 'admin' },
      { email: lister.email, name: lister.name, role: 'lister' },
    ])
    gs.invalidateUsersCache_()
  }
  const detailStub = (calls) => (ids) => {
    calls.push(ids)
    return { code: 0, data: { orders: ids.map((id) => ({ id, status: 'AWAITING_SHIPMENT', buyer_nickname: BUYER.nick,
      recipient_address: { name: BUYER.name, phone_number: BUYER.phone } })) } }
  }
  /** Every place the backend could have written: tabs, Log, cache, Script Properties. */
  const everywhere = () => JSON.stringify([tabs, logs, cacheState.store, authState.props])

  test('per-SKU rows: gross, cancelled, refunded, net, the typed cost as typed and net units by price', () => {
    skuWorld()
    const out = withClock(() => gs.listingOrders_('P1', today(), '00:00', today(), '23:59'))
    const a1 = out.variations.find((v) => v.seller_sku === 'A1')
    const a2 = out.variations.find((v) => v.seller_sku === 'A2')
    eq([a1.ordered_units, a1.cancelled_units, a1.unpaid_units, a1.refunded_units, a1.sold_units], [6, 2, 1, 1, 3])
    eq(a1.sold_value, 32.5)
    eq(a1.sold_prices, [[10, 2], [12.5, 1]], 'net-sold units by their own price; cancelled/refunded/unpaid earn nothing')
    eq(a1.sold_prices.reduce((n, p) => n + p[1], 0), a1.sold_units)
    eq([a1.unit_cost, a1.unit_cost_currency], [2, 'USD'], 'as typed: the screen converts with the one rate source')
    eq([a2.unit_cost, a2.unit_cost_currency], [null, ''], 'no cost typed: null, so the screen says "no cost"')
    eq(a1.key, 'S1')
    eq(out.totals.sold_units, 4, 'the totals still add the rows')
  })

  test('a variation renamed since it sold finds its cost by TikTok sku id', () => {
    skuWorld()
    putRows('SKUs', [{ sku_id: 's1', listing_id: 'P1', shop_id: 'HZ', identifier: 'F1', status: 'pushed', tiktok_sku_id: 'S1', cost: '5.2', cost_currency: 'CNY', created_at: '2026-11-20T00:00:00Z' }])
    gs.invalidateRead_()
    const out = withClock(() => gs.listingOrders_('P1', today(), '00:00', today(), '23:59'))
    const f1 = out.variations.find((v) => v.key === 'S1')
    eq([f1.seller_sku, f1.unit_cost, f1.unit_cost_currency], ['F1', 5.2, 'CNY'])
  })

  test('orders behind a SKU: one row per order, outcome by the one rule, no buyer for a lister', () => {
    skuWorld()
    withUsers()
    const calls = []
    st.detail = detailStub(calls)
    const res = withClock(() => gs.route_('skuOrders', { listing_id: 'P1', sku_key: 'S1', from_date: today(), from_time: '00:00', to_date: today(), to_time: '23:59' }, {}, lister))
    const out = JSON.parse(res.text)
    eq(out.buyers, 'admins only')
    eq(out.orders.map((o) => o.order_id), ['101', '102', '103', '104', '105'], 'newest first, A2 not included')
    const o101 = out.orders[0]
    eq([o101.qty, o101.value, o101.outcomes], [2, 20, { sold: 2 }])
    eq(out.orders.find((o) => o.order_id === '103').outcomes, { cancelled: 1 })
    eq(out.orders.find((o) => o.order_id === '104').outcomes, { refunded: 1 })
    eq(out.orders.find((o) => o.order_id === '105').outcomes, { 'awaiting payment': 1 })
    eq(out.orders.some((o) => o.buyer), false, 'a lister never gets a buyer')
    eq(calls.length, 0, 'and TikTok is not even asked')
    eq(res.text.indexOf(BUYER.name), -1)
  })

  test('orders behind a SKU: an admin gets name, nickname and phone from Get Order Detail, written NOWHERE', () => {
    skuWorld()
    withUsers()
    const before = everywhere()
    const calls = []
    st.detail = detailStub(calls)
    const res = withClock(() => gs.route_('skuOrders', { listing_id: 'P1', sku_key: 'S1', from_date: today(), from_time: '00:00', to_date: today(), to_time: '23:59' }, {}, admin))
    const out = JSON.parse(res.text)
    eq(out.buyers, 'shown')
    eq(out.orders[0].buyer, { name: BUYER.name, username: BUYER.nick, phone: BUYER.phone })
    eq(calls, [['101', '102', '103', '104', '105']], 'one call, every order of the SKU')
    const after = everywhere()
    for (const v of [BUYER.name, BUYER.nick, BUYER.phone]) eq(after.indexOf(v), -1, 'PII in a tab, Log, cache or property: ' + v)
    eq(before === after || after.length >= before.length, true)
  })

  test('the admin gate is a fresh role read: an admin demoted in the Sheet gets no buyer', () => {
    skuWorld()
    withUsers()
    putRows('Users', [{ email: admin.email, name: admin.name, role: 'lister' }])
    gs.invalidateUsersCache_()
    st.detail = detailStub([])
    const out = JSON.parse(withClock(() => gs.route_('skuOrders', { listing_id: 'P1', sku_key: 'S1', from_date: today(), from_time: '00:00', to_date: today(), to_time: '23:59' }, {}, admin)).text)
    eq(out.buyers, 'admins only')
    eq(out.orders.some((o) => o.buyer), false)
  })

  test('buyer details: batches of 50 sent together; a refusal names the code, never the data, in the Log', () => {
    install()
    const ids = Array.from({ length: 120 }, (_, i) => String(900000 + i))
    const calls = []
    st.detail = (asked) => {
      calls.push(asked.length)
      // TikTok refusing the second batch, its message echoing a buyer: must not reach the Log.
      if (asked[0] === ids[50]) return { code: 36009003, message: 'cannot show ' + BUYER.name }
      return detailStub([])(asked)
    }
    const got = withClock(() => gs.buyerDetails_('HZ', ids.concat(['not-an-id'])))
    eq(calls, [50, 50, 20])
    eq(Object.keys(got.byId).length, 70)
    eq(/TikTok 36009003/.test(got.failed[ids[60]]), true)
    eq(got.failed['not-an-id'], 'Not a TikTok order id.')
    eq(warned('TS-ORD-45'), 1)
    eq(everywhere().indexOf(BUYER.name), -1, 'TikTok\'s own message is not logged')
  })

  test('buyer details: TikTok masks or omits them, and that is what is shown', () => {
    install()
    st.detail = (asked) => ({ code: 0, data: { orders: [
      { id: asked[0], recipient_address: { name: 'J***r', phone_number: '(+65)9***67' }, buyer_nickname: '' },
      { id: asked[1], status: 'UNPAID' },
    ] } })
    const got = withClock(() => gs.buyerDetails_('HZ', ['1', '2']))
    eq(got.byId['1'], { name: 'J***r', username: '', phone: '(+65)9***67' })
    eq(got.byId['2'], { name: '', username: null, phone: '' }, 'no buyer_nickname in the reply: null, "not sent", not "hidden"')
  })

  test('a line synced with no seller_sku, under a TikTok id no row holds, still finds its cost by name (as the listing card does)', () => {
    skuWorld()
    putRows('Order Items', [{
      order_id: '7001', shop_id: 'HZ', listing_id: 'P1', sku_id: 'S9', seller_sku: '', variation: 'A1 Mug',
      quantity: 1, sale_price: '10', status: 'AWAITING_SHIPMENT', created_epoch: T - 100, line_item_id: 'x7001',
    }])
    gs.invalidateRead_()
    const out = withClock(() => gs.listingOrders_('P1', today(), '00:00', today(), '23:59'))
    const v = out.variations.find((x) => x.key === 'S9')
    eq([v.seller_sku, v.unit_cost, v.unit_cost_currency], ['A1', 2, 'USD'])
  })

  test('only the newest 200 orders of a SKU are looked up; the rest say so', () => {
    skuWorld()
    withUsers()
    putRows('Order Items', Array.from({ length: 205 }, (_, i) => ({
      order_id: String(5000 + i), shop_id: 'HZ', listing_id: 'P1', sku_id: 'S1', seller_sku: 'A1', variation: 'A1 Mug',
      quantity: 1, sale_price: '10', status: 'AWAITING_SHIPMENT', created_epoch: T - 100 - i, line_item_id: 'x' + i,
    })))
    gs.invalidateRead_()
    const calls = []
    st.detail = detailStub(calls)
    const out = JSON.parse(withClock(() => gs.route_('skuOrders', { listing_id: 'P1', sku_key: 'S1', from_date: today(), from_time: '00:00', to_date: today(), to_time: '23:59' }, {}, admin)).text)
    eq(calls.map((c) => c.length), [50, 50, 50, 50])
    eq(out.orders.filter((o) => o.buyer).length, 200)
    eq(/only the newest 200/.test(out.orders[out.orders.length - 1].buyer_missing), true)
  })

  test('skuOrders without a listing or variation is refused with a code', () => {
    install()
    let err = null
    try { withClock(() => gs.skuOrders_('', 'S1', today(), '00:00', today(), '23:59', false)) } catch (e) { err = e }
    eq(gs.codeOf_(err), 'TS-ORD-42')
    err = null
    try { withClock(() => gs.skuOrders_('P1', '', today(), '00:00', today(), '23:59', false)) } catch (e) { err = e }
    eq(gs.codeOf_(err), 'TS-ORD-43')
  })
}
describe_backgroundSync()

check('cost per listing: USD and SGD are never added; "mixed" carries the SGD part only', () => {
  const line = (o, sku, status) => ({ order_id: o, listing_id: 'L1', seller_sku: sku, sale_price: '10', status: status || 'DELIVERED', quantity: 1 })
  const listings = [{ listing_id: 'L1' }, { listing_id: 'L2' }, { listing_id: '', unattributed: true }]
  const items = [line('o1', 'A1'), line('o2', 'A1'), line('o3', 'B1'), line('o4', 'C1'), line('o5', 'A1', 'CANCELLED'),
    { order_id: 'o6', listing_id: 'L2', seller_sku: 'Z1', sale_price: '1', status: 'DELIVERED' }]
  const asked = []
  gs.attachCostTotals_(listings, items, {}, (id) => {
    asked.push(id)
    return id === 'L1'
      ? { costs: { A1: { cost: 2, currency: 'SGD' }, B1: { cost: 1.25, currency: 'USD' } }, rows: [] }
      : { costs: {}, rows: [] }
  })
  eq(listings[0].cost_total, { amount: 4, currency: 'mixed', amounts: { SGD: 4, USD: 1.25 }, costed_units: 3, units: 4 })
  eq(listings[1].cost_total, undefined, 'no cost typed on the listing: no cost_total')
  eq(listings[2].cost_total, undefined, 'an unattributed row has no listing to cost')
  eq(asked, ['L1', 'L2'], 'one cost read per listing')
})

check('cost per listing: CNY (9 Dec) is its own currency, never counted as SGD; three currencies are three parts', () => {
  const line = (o, sku, q) => ({ order_id: o, listing_id: 'L1', seller_sku: sku, sale_price: '10', status: 'DELIVERED', quantity: q || 1 })
  const costs = { A1: { cost: 2, currency: 'SGD' }, B1: { cost: 1.25, currency: 'USD' }, C1: { cost: 5.2, currency: 'CNY' }, D1: { cost: 1, currency: 'cny' } }
  const run = (items) => {
    const listings = [{ listing_id: 'L1' }]
    gs.attachCostTotals_(listings, items, {}, () => ({ costs: costs, rows: [] }))
    return listings[0].cost_total
  }
  eq(run([line('o1', 'A1'), line('o2', 'B1'), line('o3', 'C1'), line('o4', 'C1'), line('o5', 'X9')]),
    { amount: 2, currency: 'mixed', amounts: { SGD: 2, USD: 1.25, CNY: 10.4 }, costed_units: 4, units: 5 },
    'SGD 2, USD 1.25 and CNY 10.40 apart; amount is the SGD part only')
  eq(run([line('o1', 'C1'), line('o2', 'D1')]),
    { amount: 6.2, currency: 'CNY', amounts: { CNY: 6.2 }, costed_units: 2, units: 2 },
    'all CNY ("cny" typed by hand too): currency CNY, not SGD')
  eq(run([line('o1', 'B1'), line('o2', 'C1')]),
    { amount: 0, currency: 'mixed', amounts: { USD: 1.25, CNY: 5.2 }, costed_units: 2, units: 2 },
    'USD and CNY with no SGD: the SGD part is 0 and both parts are carried')
})

check('cost per listing: costs on record but none sold yet is an honest zero', () => {
  const listings = [{ listing_id: 'L1' }]
  gs.attachCostTotals_(listings, [{ order_id: 'o1', listing_id: 'L1', seller_sku: 'X9', sale_price: '3', status: 'DELIVERED' }], {},
    () => ({ costs: { A1: { cost: 2, currency: 'USD' } }, rows: [] }))
  eq(listings[0].cost_total, { amount: 0, currency: 'USD', amounts: {}, costed_units: 0, units: 1 })
})

check('a refunded unit is not costed as sold', () => {
  const listings = [{ listing_id: 'L1' }]
  gs.attachCostTotals_(listings, [
    { order_id: 'o1', listing_id: 'L1', seller_sku: 'A1', sale_price: '3', status: 'DELIVERED', line_item_id: 'li1' },
    { order_id: 'o2', listing_id: 'L1', seller_sku: 'A1', sale_price: '3', status: 'DELIVERED', line_item_id: 'li2' },
  ], { li2: 'refunded' }, () => ({ costs: { A1: { cost: 2, currency: 'SGD' } }, rows: [] }))
  eq(listings[0].cost_total, { amount: 2, currency: 'SGD', amounts: { SGD: 2 }, costed_units: 1, units: 1 })
})

console.log('\nwhat a status means for the money')

/**
 * This decides the one number a factory is paid against, so the default
 * matters more than any single entry.
 *
 * It used to be a denylist: CANCELLED, CANCEL and UNPAID were not sold, and
 * EVERYTHING else was — including every status nobody had thought of, and
 * every status TikTok might add. On a payout figure that default is the wrong
 * way round.
 *
 * The nine order statuses are TikTok's complete set, verified 15 Sep against
 * three of their own sources that agree, including a state diagram whose nodes
 * carry TikTok's internal codes (UNPAID 100 ... CANCELLED 140). Nine, no others.
 */
check('an unrecognised status is never sold', () => {
  // The whole point. A value nobody has seen must raise a question, not enter
  // a payout.
  eq(gs.lineStatusMeaning_('SOMETHING_NEW'), 'unknown')
  eq(gs.lineStatusMeaning_('REFUNDED'), 'unknown')
  eq(gs.lineStatusMeaning_('PARTIALLY_REFUNDED'), 'unknown')
})

check('a blank or missing status is unknown, not sold', () => {
  // TikTok returning nothing for a field is not evidence the money stuck.
  eq(gs.lineStatusMeaning_(''), 'unknown')
  eq(gs.lineStatusMeaning_(null), 'unknown')
  eq(gs.lineStatusMeaning_(undefined), 'unknown')
  eq(gs.lineStatusMeaning_('   '), 'unknown')
})

check('the money did not stick on these two', () => {
  eq(gs.lineStatusMeaning_('CANCELLED'), 'unsold')
  eq(gs.lineStatusMeaning_('CANCEL'), 'unsold')
})

check('UNPAID is its own outcome, not a cancellation', () => {
  // It was 'unsold', so the listing screen showed a basket waiting on payment
  // as "1 cancelled" while nobody had cancelled anything.
  eq(gs.lineStatusMeaning_('UNPAID'), 'unpaid')
})

check('ON_HOLD is held, not sold', () => {
  // Paid, but inside the buyer remorse window: TikTok's own overview says the
  // buyer may cancel "without the seller's approval" there. Committed stock,
  // not yet revenue. It counted as SOLD before.
  eq(gs.lineStatusMeaning_('ON_HOLD'), 'held')
})

check('the shipping and delivery statuses are sold', () => {
  ;['AWAITING_SHIPMENT', 'AWAITING_COLLECTION', 'PARTIALLY_SHIPPING', 'IN_TRANSIT',
    'DELIVERED', 'COMPLETED', 'TO_SHIP'].forEach(function (st) {
    eq(gs.lineStatusMeaning_(st), 'sold', st)
  })
})

check('case and whitespace do not change the answer', () => {
  eq(gs.lineStatusMeaning_(' delivered '), 'sold')
  eq(gs.lineStatusMeaning_('Cancelled'), 'unsold')
})

check('every status in the table has a meaning the counter understands', () => {
  // A typo'd value here would silently become "unknown" for every order with
  // that status — sold units quietly dropping out of a payout.
  const allowed = { sold: 1, unsold: 1, unpaid: 1, held: 1 }
  Object.keys(gs.LINE_STATUS_MEANING).forEach(function (k) {
    if (!allowed[gs.LINE_STATUS_MEANING[k]]) throw new Error(k + ' => ' + gs.LINE_STATUS_MEANING[k])
  })
})

console.log('\nno unit is ever lost')

const ln = (o) => Object.assign({
  order_id: 'o1', sku_id: '9001', seller_sku: 'B1', variation: 'B1 Mug',
  quantity: 1, sale_price: '10', status: 'DELIVERED',
}, o)

check('a blank quantity counts as one unit, not none', () => {
  // One line item is one unit. A row written before the quantity column
  // existed is padded with '', and `Number('' || 0)` made it zero — so the
  // line contributed to NOTHING: not sold, not cancelled, not revenue. It
  // vanished from the purchase order instead of appearing in a column.
  const g = gs.groupVariationSales_([ln({ quantity: '' }), ln({ quantity: undefined })])
  eq(g['9001'].units, 2)
})

check('held and unknown units are counted apart, never as sold', () => {
  const g = gs.groupVariationSales_([
    ln({}),
    ln({ status: 'ON_HOLD' }),
    ln({ status: 'WHO_KNOWS' }),
    ln({ status: 'CANCELLED' }),
  ])
  eq(g['9001'].units, 1)
  eq(g['9001'].held_units, 1)
  eq(g['9001'].unknown_units, 1)
  eq(g['9001'].unsold_units, 1)
  // And the unrecognised value is named, so the fix is a table entry rather
  // than an investigation.
  eq(Object.keys(g['9001'].unknown_statuses), ['WHO_KNOWS'])
})

check('revenue follows sold only', () => {
  const g = gs.groupVariationSales_([ln({}), ln({ status: 'ON_HOLD' }), ln({ status: 'CANCELLED' })])
  eq(g['9001'].revenue, 10)
})

check('two variations answering to one identifier report neither count', () => {
  // identifierFromVariation_ can recover the same identifier from two
  // different variations, and the last one written used to win — so a
  // variation whose TikTok id was unknown was handed ANOTHER variation's sold
  // count. A confident wrong number is worse than none, and this one is paid
  // against.
  const idx = gs.salesIndex_(gs.groupVariationSales_([
    ln({ sku_id: '9001', seller_sku: 'B1' }),
    ln({ sku_id: '9002', seller_sku: 'B1' }),
  ]))
  eq(gs.salesFor_(idx, '', 'B1'), null)
  // Addressed by its own id, each is still answerable.
  eq(gs.salesFor_(idx, '9001', 'B1').units, 1)
  eq(gs.salesFor_(idx, '9002', 'B1').units, 1)
})

console.log('\na refund the order status cannot show')

/**
 * No order status distinguishes a refund from a sale. TikTok's Order API
 * overview says three times that a fully refunded order lands in COMPLETED,
 * and the line-item display_status enum has no REFUNDED value at all — a
 * refunded line still reads DELIVERED.
 *
 * So refunds are read from /return_refund/202309/returns/search and applied
 * over the top. Every "sold" figure before this was "sold, before refunds",
 * on the number a factory is paid.
 */
check('the buyer has the money back', () => {
  eq(gs.returnStatusMeaning_('RETURN_OR_REFUND_REQUEST_COMPLETE'), 'refunded')
  eq(gs.returnStatusMeaning_('RETURN_OR_REFUND_REQUEST_SUCCESS'), 'refunded')
  eq(gs.returnStatusMeaning_('REPLACEMENT_REQUEST_REFUND_SUCCESS'), 'refunded')
})

check('a request that is open is neither sold nor lost', () => {
  ;['RETURN_OR_REFUND_REQUEST_PENDING', 'AWAITING_BUYER_SHIP', 'BUYER_SHIPPED_ITEM',
    'AWAITING_BUYER_RESPONSE'].forEach((st) => eq(gs.returnStatusMeaning_(st), 'at_risk', st))
})

check('the seller keeps it when the request is refused or withdrawn', () => {
  ;['REFUND_OR_RETURN_REQUEST_REJECT', 'REJECT_RECEIVE_PACKAGE',
    'RETURN_OR_REFUND_REQUEST_CANCEL'].forEach((st) => eq(gs.returnStatusMeaning_(st), 'kept', st))
})

check('an unrecognised return status is at risk, never kept', () => {
  // The safe direction. Treating an unknown return as "kept" would put money
  // in a payout on the strength of a string nobody has seen.
  eq(gs.returnStatusMeaning_('SOMETHING_NEW'), 'at_risk')
  eq(gs.returnStatusMeaning_(''), 'at_risk')
  eq(gs.returnStatusMeaning_(null), 'at_risk')
})

check('one return covering several line items becomes several rows', () => {
  // Each line is decided on its own, so the row key is the return LINE item.
  const rows = gs.returnRows_('HZ', [{
    return_id: 'r1', order_id: 'o1', return_type: 'REFUND',
    return_status: 'RETURN_OR_REFUND_REQUEST_COMPLETE',
    create_time: 100, update_time: 200,
    return_line_items: [
      { return_line_item_id: 'rl1', order_line_item_id: 'li1', sku_id: '9001', seller_sku: 'B1',
        refund_amount: { refund_total: '14.88', currency: 'SGD' } },
      { return_line_item_id: 'rl2', order_line_item_id: 'li2', sku_id: '9001', seller_sku: 'B1',
        refund_amount: { refund_total: '14.88', currency: 'SGD' } },
    ],
  }], 'NOW')
  eq(rows.length, 2)
  eq(rows[0].line_item_id, 'li1')
  eq(rows[1].return_line_item_id, 'rl2')
  eq(rows[0].refund_total, '14.88')
})

check('a return with no line items yields nothing rather than a blank row', () => {
  eq(gs.returnRows_('HZ', [{ return_id: 'r1', order_id: 'o1' }], 'NOW'), [])
  eq(gs.returnRows_('HZ', null, 'NOW'), [])
})

check('the worst outcome wins when one line has two returns against it', () => {
  // A rejected request followed by a successful second attempt. The unit is
  // refunded, whatever the first attempt said.
  const idx = gs.refundIndex_([
    { line_item_id: 'li1', return_status: 'REFUND_OR_RETURN_REQUEST_REJECT' },
    { line_item_id: 'li1', return_status: 'RETURN_OR_REFUND_REQUEST_COMPLETE' },
  ])
  eq(idx['li1'], 'refunded')
  // And in the other order, so it is the ranking and not the sequence.
  const other = gs.refundIndex_([
    { line_item_id: 'li2', return_status: 'RETURN_OR_REFUND_REQUEST_COMPLETE' },
    { line_item_id: 'li2', return_status: 'REFUND_OR_RETURN_REQUEST_REJECT' },
  ])
  eq(other['li2'], 'refunded')
})

check('a return row with no line item id is ignored, not indexed under blank', () => {
  eq(Object.keys(gs.refundIndex_([{ line_item_id: '', return_status: 'RETURN_OR_REFUND_REQUEST_COMPLETE' }])), [])
})

console.log('\nthe refund beats the order status')

const li = (o) => Object.assign({
  order_id: 'o1', sku_id: '9001', seller_sku: 'B1', variation: 'B1 Mug',
  quantity: 1, sale_price: '10', status: 'DELIVERED', line_item_id: 'li1',
}, o)

check('a refunded unit stops counting as sold, though it reads DELIVERED', () => {
  // The whole point. This is what a factory was being paid for.
  const g = gs.groupVariationSales_([li({})], { li1: 'refunded' })
  eq(g['9001'].units, 0)
  eq(g['9001'].refunded_units, 1)
  eq(g['9001'].revenue, 0)
})

check('an open request is counted apart from both', () => {
  const g = gs.groupVariationSales_([li({})], { li1: 'at_risk' })
  eq(g['9001'].units, 0)
  eq(g['9001'].at_risk_units, 1)
})

check('a rejected return leaves the sale alone', () => {
  const g = gs.groupVariationSales_([li({})], { li1: 'kept' })
  eq(g['9001'].units, 1)
  eq(g['9001'].refunded_units, 0)
})

check('a cancelled line stays cancelled even with a return against it', () => {
  // It was never sold, so it cannot be refunded out of a payout twice.
  const g = gs.groupVariationSales_([li({ status: 'CANCELLED' })], { li1: 'refunded' })
  eq(g['9001'].unsold_units, 0)
  eq(g['9001'].refunded_units, 1)
})

check('no refunds at all behaves exactly as before', () => {
  const g = gs.groupVariationSales_([li({})])
  eq(g['9001'].units, 1)
})

check('the sync interval is one Apps Script will actually accept', () => {
  // `everyMinutes` takes 1, 5, 10, 15 or 30 and NOTHING else. Two was asked
  // for, two is not on the list, and the trigger API reports that as an
  // exception in the editor with no clue what would have worked — which is
  // exactly the kind of thing a constant should not be able to get wrong.
  if (gs.SYNC_ALLOWED_MINUTES.indexOf(gs.SYNC_EVERY_MINUTES) < 0) {
    throw new Error(gs.SYNC_EVERY_MINUTES + ' is not one of ' + gs.SYNC_ALLOWED_MINUTES.join(', '))
  }
})

console.log('\nrestoring a removed variation')

check('the identifier is not put on the name twice', () => {
  // variantValueName_ adds the identifier when a variation is listed, and the
  // Sheet stores the result. Feeding that back through it would restore
  // "B74 4 tier" as "B74 B74 4 tier" — a variation renamed by the act of
  // putting it back.
  eq(gs.strippedVariantName_('B74 4 tier', 'B74'), '4 tier')
  eq(gs.variantValueName_('B74', gs.strippedVariantName_('B74 4 tier', 'B74')), 'B74 4 tier')
})

check('a name that does not start with the identifier is left alone', () => {
  // Listed outside the app, or renamed in Seller Centre.
  eq(gs.strippedVariantName_('Whirl bowl set', 'B74'), 'Whirl bowl set')
  // And a near-miss is not a match: B7 must not eat the 4 of B74.
  eq(gs.strippedVariantName_('B74 4 tier', 'B7'), 'B74 4 tier')
})

check('a name that is only the identifier becomes empty, not a repeat', () => {
  eq(gs.strippedVariantName_('B74', 'B74'), '')
  eq(gs.variantValueName_('B74', gs.strippedVariantName_('B74', 'B74')), 'B74')
})

check('case does not defeat it, and neither does a missing identifier', () => {
  eq(gs.strippedVariantName_('b74 4 tier', 'B74'), '4 tier')
  eq(gs.strippedVariantName_('4 tier', ''), '4 tier')
  eq(gs.strippedVariantName_('', 'B74'), '')
})

check('the removed list is short on purpose', () => {
  // 121 removed against 32 live on I12. The tab exists to undo a mistake, and
  // a mistake is noticed in the next minute or not at all.
  if (!(gs.REMOVED_RECENT > 0 && gs.REMOVED_RECENT <= 20)) {
    throw new Error('REMOVED_RECENT is ' + gs.REMOVED_RECENT)
  }
})

console.log('\norders TikTok has stopped returning')

/**
 * `replaceByKey_` only touches keys present in the incoming batch. There is no
 * delete pass and no tombstone, so an order that drops out of TikTok's results
 * sat in the Sheet at its last-seen status FOREVER — and if that was a selling
 * status, its units were counted as sold in every export made afterwards.
 *
 * The check reports rather than decides, on purpose. An absent order may have
 * been cancelled and dropped (counting it as sold overpays) or may simply be
 * missing from that response (removing it underpays). Both are wrong, and this
 * cannot tell which.
 */
check('names what the Sheet has and TikTok does not', () => {
  eq(gs.ordersMissingFromTikTok_(['o1', 'o2', 'o3'], ['o1', 'o3']), ['o2'])
})

check('nothing missing is an empty list', () => {
  eq(gs.ordersMissingFromTikTok_(['o1', 'o2'], ['o2', 'o1']), [])
})

check('an order reported once, however many line items it has', () => {
  // The Sheet holds one row per UNIT, so a three-unit order appears three
  // times. Reporting it three times would read as three missing orders.
  eq(gs.ordersMissingFromTikTok_(['o1', 'o1', 'o1', 'o2'], ['o2']), ['o1'])
})

check('extra orders on TikTok are not a fault here', () => {
  // TikTok having more than the Sheet is a sync that has not caught up, which
  // is a different problem with a different fix.
  eq(gs.ordersMissingFromTikTok_(['o1'], ['o1', 'o2', 'o3']), [])
})

check('blank ids are ignored on both sides', () => {
  eq(gs.ordersMissingFromTikTok_(['', null, 'o1'], ['o1']), [])
  eq(gs.ordersMissingFromTikTok_(['o1'], ['', null]), ['o1'])
})

check('nothing recorded means nothing to check', () => {
  eq(gs.ordersMissingFromTikTok_([], ['o1']), [])
  eq(gs.ordersMissingFromTikTok_(null, null), [])
})

console.log('\na timestamp that actually sorts')

/**
 * Sheets turns an ISO string written to a cell into a real date, so
 * `getValues()` returns a Date — and `String(date)` gives
 * "Sun Sep 13 2026 22:00:00 GMT+0800". The app sorted its listing on exactly
 * that, alphabetically, by weekday name. The 13th came before the 14th
 * because "Sun" beats "Mon".
 */
check('a Date from a cell becomes ISO', () => {
  eq(gs.isoOf_(new Date('2026-09-15T02:14:33.000Z')), '2026-09-15T02:14:33.000Z')
})

check('an ISO string is left exactly alone', () => {
  // Not re-parsed, so a value that never went through a cell cannot drift.
  eq(gs.isoOf_('2026-09-15T02:14:33.000Z'), '2026-09-15T02:14:33.000Z')
})

check('the shape that caused the bug is converted, not passed through', () => {
  const out = gs.isoOf_('Sun Sep 13 2026 22:00:00 GMT+0000')
  eq(out.slice(0, 10), '2026-09-13')
  if (out.indexOf('Sun') >= 0) throw new Error('still weekday text: ' + out)
})

check('nothing, or nonsense, is empty rather than a fake date', () => {
  // An invented timestamp would sort a row into a position it has not earned.
  eq(gs.isoOf_(''), '')
  eq(gs.isoOf_(null), '')
  eq(gs.isoOf_(undefined), '')
  eq(gs.isoOf_('not a date'), '')
  eq(gs.isoOf_(new Date('nonsense')), '')
})

check('ISO strings sort newest-first as text; the old shape inverts days', () => {
  // The property the whole listing order rests on, asserted directly.
  const days = ['2026-09-13T22:00:00.000Z', '2026-09-14T02:00:00.000Z', '2026-09-16T09:00:00.000Z']
  const iso = days.map(gs.isoOf_).sort((a, b) => b.localeCompare(a))
  eq(iso.map((d) => d.slice(0, 10)), ['2026-09-16', '2026-09-14', '2026-09-13'])

  // And the shape it replaced gets it wrong. Checking the FIRST element would
  // have proved nothing — with these three dates Wednesday happens to win on
  // 'W' alone. The inversion is between Sunday the 13th and Monday the 14th,
  // so that is the pair to assert. (The first version of this test checked
  // the wrong element and passed the broken data.)
  const raw = days.map((d) => String(new Date(d))).sort((a, b) => b.localeCompare(a))
  const dayOf = (t) => t.slice(8, 10)
  const thirteenth = raw.findIndex((t) => dayOf(t) === '13')
  const fourteenth = raw.findIndex((t) => dayOf(t) === '14')
  if (!(thirteenth < fourteenth)) {
    throw new Error('expected the raw form to put the 13th above the 14th, which is the bug')
  }
})


// ---------------------------------------------------------------------------
// One tally, two aggregators.
//
// `groupVariationSales_` feeds the listing screen; `summariseItems_` feeds the
// orders screen and the export built from it. They counted the same line items
// by two different rules — the first got the refund model and the four-way
// status table on 15 Sep, the second was still on a three-status denylist — so
// the export was paying a factory for units the listing screen had already
// written off. That is the second time the two ends of this app drifted apart
// on a payout figure, so the arithmetic is asserted here to be one function.
// ---------------------------------------------------------------------------
console.log('\none tally, shared by every aggregator')

/** Every bucket, so a new one cannot be added without this list noticing. */
const UNIT_BUCKETS = [
  'sold_units', 'cancelled_units', 'refunded_units',
  'at_risk_units', 'held_units', 'unknown_units',
]
const VALUE_BUCKETS = UNIT_BUCKETS.map((b) => b.replace('_units', '_value'))

function assertDisjoint(t, where) {
  eq(
    UNIT_BUCKETS.reduce((n, b) => n + t[b], 0),
    t.ordered_units,
    where + ': the unit buckets must sum to what was ordered',
  )
  eq(
    Math.round(VALUE_BUCKETS.reduce((n, b) => n + t[b], 0) * 100) / 100,
    Math.round(t.ordered_value * 100) / 100,
    where + ': the money buckets must sum to what was ordered',
  )
}

check('every bucket a line can land in is counted, and only one of them', () => {
  const rows = [
    line({ status: 'AWAITING_SHIPMENT' }),
    line({ order_id: 'o2', status: 'CANCELLED' }),
    line({ order_id: 'o3', status: 'UNPAID' }),
    line({ order_id: 'o4', status: 'ON_HOLD' }),
    line({ order_id: 'o5', status: 'WHAT_IS_THIS' }),
    line({ order_id: 'o6', status: 'DELIVERED', line_item_id: 'li-refund' }),
    line({ order_id: 'o7', status: 'DELIVERED', line_item_id: 'li-open' }),
  ]
  const refunds = { 'li-refund': 'refunded', 'li-open': 'at_risk' }
  const g = gs.groupVariationSales_(rows, refunds)['9001']
  assertDisjoint(g, 'groupVariationSales_')
  eq(g.ordered_units, 7)
  eq(g.sold_units, 1)
  eq(g.cancelled_units, 2)
  eq(g.held_units, 1)
  eq(g.unknown_units, 1)
  eq(g.refunded_units, 1)
  eq(g.at_risk_units, 1)
})

/**
 * The assertion that would have caught the divergence.
 *
 * Both aggregators are handed identical rows and must produce identical
 * buckets. Nothing about the shape of a purchase order makes a listing's
 * figures different from the sum of its variations' figures, and when they
 * were, the export was the side that was wrong.
 */
check('the orders screen and the listing screen bucket identically', () => {
  const rows = [
    line({ status: 'COMPLETED', sale_price: '12.50' }),
    line({ order_id: 'o2', status: 'CANCELLED', sale_price: '12.50' }),
    line({ order_id: 'o3', status: 'ON_HOLD', sale_price: '12.50' }),
    line({ order_id: 'o4', status: 'NOT_A_REAL_STATUS', sale_price: '12.50' }),
    line({ order_id: 'o5', status: 'DELIVERED', sale_price: '12.50', line_item_id: 'r1' }),
    line({ order_id: 'o6', status: 'DELIVERED', sale_price: '12.50', line_item_id: 'r2' }),
  ]
  const refunds = { r1: 'refunded', r2: 'at_risk' }

  const variation = gs.groupVariationSales_(rows, refunds)['9001']
  const listing = gs.summariseItems_(rows, refunds).listings[0]

  UNIT_BUCKETS.concat(VALUE_BUCKETS, ['ordered_units', 'ordered_value']).forEach((f) => {
    eq(listing[f], variation[f], 'the two aggregators disagree on ' + f)
  })
  assertDisjoint(listing, 'summariseItems_')
})

check('a refunded unit leaves sold without becoming cancelled', () => {
  // The whole reason a refund column has to exist. Subtracting only cancelled
  // from ordered overstates net by exactly the units nobody can see.
  const rows = [line({ status: 'COMPLETED', line_item_id: 'r1', sale_price: '20.00' })]
  const l = gs.summariseItems_(rows, { r1: 'refunded' }).listings[0]
  eq(l.ordered_units, 1)
  eq(l.cancelled_units, 0)
  eq(l.refunded_units, 1)
  eq(l.sold_units, 0, 'a refunded unit is not sold')
  eq(l.sold_value, 0, 'and the money is not in the payout')
  eq(l.ordered_units - l.cancelled_units, 1, 'total minus cancelled alone is still 1')
  assertDisjoint(l, 'a refund')
})

check('the old names still mean what every screen reads them as', () => {
  const rows = [
    line({ status: 'COMPLETED', sale_price: '10.00' }),
    line({ order_id: 'o2', status: 'CANCELLED', sale_price: '10.00' }),
  ]
  const g = gs.groupVariationSales_(rows)['9001']
  eq(g.units, g.sold_units)
  eq(g.revenue, g.sold_value)
  eq(g.unsold_units, g.cancelled_units)
  const l = gs.summariseItems_(rows).listings[0]
  eq(l.units, l.sold_units)
  eq(l.revenue, l.sold_value)
  eq(l.unsold_units, l.cancelled_units)
})

check('a blank quantity is one unit in both aggregators, not none', () => {
  // A row written before the column existed is padded with ''. Reading that as
  // zero made it contribute to no column at all — it vanished from the
  // purchase order rather than appearing in either.
  const rows = [line({ quantity: '', sale_price: '10.00' })]
  eq(gs.groupVariationSales_(rows)['9001'].sold_units, 1)
  eq(gs.summariseItems_(rows).listings[0].sold_units, 1)
})

check('a listing total is the sum of its variations, by construction', () => {
  const rows = [
    line({ sku_id: '1', seller_sku: 'A1', status: 'COMPLETED', sale_price: '10.00' }),
    line({ sku_id: '2', seller_sku: 'A2', order_id: 'o2', status: 'CANCELLED', sale_price: '7.50' }),
    line({ sku_id: '3', seller_sku: 'A3', order_id: 'o3', status: 'ON_HOLD', sale_price: '2.25' }),
  ]
  const byVariation = gs.groupVariationSales_(rows)
  const summed = Object.keys(byVariation).reduce(
    (t, k) => gs.addTally_(t, byVariation[k]), gs.emptyTally_(),
  )
  const listing = gs.summariseItems_(rows).listings[0]
  UNIT_BUCKETS.concat(['ordered_units']).forEach((f) => eq(listing[f], summed[f], f))
  eq(listing.ordered_value, Math.round(summed.ordered_value * 100) / 100)
})

// ---------------------------------------------------------------------------
// The columns a purchase order carries.
//
// Brien asked for six figures per variation and per listing. Those six are
// always present; the other four buckets appear only when they are non-zero,
// because the six stop adding up the moment one is not.
// ---------------------------------------------------------------------------
console.log('\nthe purchase order columns')

const SIX = [
  'Total sold', 'Cancelled', 'Net sold',
  'Total sales (SGD)', 'Cancelled sales (SGD)', 'Net sales (SGD)',
]

check('a clean window shows exactly the six figures that were asked for', () => {
  const cols = gs.tallyColumns_([
    Object.assign(gs.emptyTally_(), {
      ordered_units: 3, sold_units: 2, cancelled_units: 1,
      ordered_value: 30, sold_value: 20, cancelled_value: 10,
    }),
  ])
  eq(gs.tallyHeader_(cols), SIX)
})

check('a refund adds its own pair of columns, and only when there is one', () => {
  const clean = Object.assign(gs.emptyTally_(), { ordered_units: 1, sold_units: 1 })
  const refunded = Object.assign(gs.emptyTally_(), {
    ordered_units: 1, refunded_units: 1, ordered_value: 9, refunded_value: 9,
  })
  eq(gs.tallyHeader_(gs.tallyColumns_([clean])), SIX)
  eq(gs.tallyHeader_(gs.tallyColumns_([clean, refunded])), [
    'Total sold', 'Cancelled', 'Refunded', 'Net sold',
    'Total sales (SGD)', 'Cancelled sales (SGD)', 'Refunded sales (SGD)', 'Net sales (SGD)',
  ])
})

check('every column present is subtracted, and no column absent is named', () => {
  const held = Object.assign(gs.emptyTally_(), { ordered_units: 2, sold_units: 1, held_units: 1 })
  const cols = gs.tallyColumns_([held])
  const text = gs.netExplainer_(cols)
  eq(/refunded/i.test(text), false, 'no refund column, so no refund in the sentence')
  eq(/on hold/i.test(text), true, 'the on-hold column is present and must be named')
  eq(/cancelled/i.test(text), true)
})

check('the values line up with the header, column for column', () => {
  const t = Object.assign(gs.emptyTally_(), {
    ordered_units: 4, sold_units: 2, cancelled_units: 1, refunded_units: 1,
    ordered_value: 40, sold_value: 20, cancelled_value: 10, refunded_value: 10,
  })
  const cols = gs.tallyColumns_([t])
  const head = gs.tallyHeader_(cols)
  const vals = gs.tallyValues_(cols, t)
  eq(head.length, vals.length, 'a header without a value under it is a wrong sheet')
  eq(vals[head.indexOf('Total sold')], 4)
  eq(vals[head.indexOf('Cancelled')], 1)
  eq(vals[head.indexOf('Refunded')], 1)
  eq(vals[head.indexOf('Net sold')], 2)
  eq(vals[head.indexOf('Net sales (SGD)')], 20)
  // The subtraction the sheet claims to perform, performed.
  eq(
    vals[head.indexOf('Total sold')] - vals[head.indexOf('Cancelled')] -
      vals[head.indexOf('Refunded')],
    vals[head.indexOf('Net sold')],
  )
})

check('money is rounded to cents in the cells, not left as float drift', () => {
  const t = Object.assign(gs.emptyTally_(), { ordered_value: 0.1 + 0.2, sold_value: 0.1 + 0.2 })
  const cols = gs.tallyColumns_([t])
  const vals = gs.tallyValues_(cols, t)
  eq(vals[gs.tallyHeader_(cols).indexOf('Total sales (SGD)')], 0.3)
})

check('an empty export still has the six columns rather than none', () => {
  eq(gs.tallyHeader_(gs.tallyColumns_([])), SIX)
})

console.log('\nunpaid is not cancelled')

/**
 * UNPAID counted as 'unsold', so the listing screen read a basket waiting on
 * payment as "1 cancelled". It now has its own name. The money columns still
 * count it with cancelled — it is not revenue either way, and the export and
 * the orders screen have always shown it there — so it is a breakdown of
 * cancelled, not a seventh bucket, and the only place it comes back out is the
 * listing screen's per-variation figure.
 */
check('the listing screen tells an unpaid basket from a cancelled one', () => {
  const idx = gs.salesIndex_(gs.groupVariationSales_([
    line({ status: 'DELIVERED' }),
    line({ order_id: 'o2', status: 'CANCELLED' }),
    line({ order_id: 'o3', status: 'UNPAID' }),
    line({ order_id: 'o4', status: 'UNPAID' }),
  ]))
  const v = gs.salesFor_(idx, '9001', '')
  eq(v.units, 1, 'sold does not move')
  eq(v.unsold, 1, 'cancelled is only what was cancelled')
  eq(v.unpaid, 2)
})

check('an unpaid unit stays in the cancelled figures the export subtracts', () => {
  // The factory's sheet must come out exactly as it did before UNPAID had a
  // name: same columns, same Cancelled, same Net sold.
  const rows = [
    line({ status: 'COMPLETED', sale_price: '10.00' }),
    line({ order_id: 'o2', status: 'CANCELLED', sale_price: '10.00' }),
    line({ order_id: 'o3', status: 'UNPAID', sale_price: '10.00' }),
  ]
  const l = gs.summariseItems_(rows).listings[0]
  assertDisjoint(l, 'with an unpaid line')
  const cols = gs.tallyColumns_([l])
  eq(gs.tallyHeader_(cols), SIX, 'no column added for it')
  const vals = gs.tallyValues_(cols, l)
  eq(vals[SIX.indexOf('Total sold')], 3)
  eq(vals[SIX.indexOf('Cancelled')], 2)
  eq(vals[SIX.indexOf('Net sold')], 1)
  eq(vals[SIX.indexOf('Cancelled sales (SGD)')], 20)
  eq(l.unsold_units, 2, 'the orders screen still reads "2 cancelled or unpaid"')
})

check('the unpaid breakdown survives being totalled and rounded', () => {
  const rows = [
    line({ status: 'UNPAID', sale_price: '10.10' }),
    line({ order_id: 'o2', sku_id: '9002', status: 'UNPAID', sale_price: '2.25' }),
  ]
  const out = gs.summariseItems_(rows)
  eq(out.totals.unpaid_units, 2)
  eq(out.totals.unpaid_value, 12.35)
  eq(out.totals.cancelled_units, 2)
})



// ---------------------------------------------------------------------------
// The sheet is built without a width mismatch.
//
// setValues throws when the array is not exactly the width of the range, and
// exportOrders_ has no per-sheet failsafe: one mismatch kills the whole
// workbook after the photos have already been fetched. The column count is
// data-dependent — it varies with which buckets are non-zero — so the
// combinations are asserted rather than reasoned about. The three cost columns
// are always there since 29 Nov, so "costed" vs "uncosted" now only changes
// what is IN them; both are still asserted, since a blank cost row is the one
// that would come out short if the row builder ever skipped them again.
// ---------------------------------------------------------------------------
console.log('\nevery row is exactly as wide as its header')

function widthsMatch(tallies, withCost, where) {
  const cols = gs.tallyColumns_(tallies)
  const totals = tallies.reduce((a, t) => gs.addTally_(a, t), gs.emptyTally_())

  // THE EXPORT'S OWN BUILDERS, not a copy of them. A test that rebuilds the
  // header itself passes happily while the export writes something else.
  const sheets = [
    {
      name: 'Summary',
      header: gs.summaryHeader_(cols),
      rows: tallies.map((t) => gs.summaryRow_(cols, t))
        .concat([gs.summaryTotalRow_(cols, totals, 7)]),
    },
    {
      name: 'a factory sheet',
      header: gs.itemHeader_(cols),
      rows: tallies.map((t) => gs.itemRow_(cols, withCost ? Object.assign({}, t, { cost_each: 1.25, cost_currency: 'USD' }) : t))
        .concat([gs.itemTotalRow_(cols, totals, tallies)]),
    },
  ]

  sheets.forEach((sheet) => {
    sheet.rows.forEach((row, i) => {
      eq(row.length, sheet.header.length,
        where + ': ' + sheet.name + ' row ' + i + ' is not the header width')
      row.forEach((v, c) => {
        // setValues takes strings, numbers, booleans and dates. An object or
        // undefined in a cell throws and takes the workbook with it.
        const ok = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
        eq(ok, true, where + ': ' + sheet.name + ' r' + i + 'c' + c + ' is not writable')
        if (typeof v === 'number') {
          eq(isFinite(v), true, where + ': ' + sheet.name + ' r' + i + 'c' + c + ' is not finite')
        }
      })
    })
  })
}

const CLEAN = Object.assign(gs.emptyTally_(), {
  listing_id: 'L1', product_name: 'Katrin Run', order_count: 2,
  seller_sku: 'A1', variation: 'A1 Blue Mug', price: '10.00',
  ordered_units: 3, sold_units: 2, cancelled_units: 1,
  ordered_value: 30, sold_value: 20, cancelled_value: 10,
})
const MESSY = Object.assign(gs.emptyTally_(), {
  listing_id: 'L2', product_name: 'Hoi An', order_count: 5,
  seller_sku: 'B7', variation: 'B7 Rattan Tray', price: '10.00',
  ordered_units: 6, sold_units: 1, cancelled_units: 1, refunded_units: 1,
  at_risk_units: 1, held_units: 1, unknown_units: 1,
  ordered_value: 60, sold_value: 10, cancelled_value: 10, refunded_value: 10,
  at_risk_value: 10, held_value: 10, unknown_value: 10,
})

check('six columns, no cost', () => widthsMatch([CLEAN], false, 'clean/no-cost'))
check('six columns, with cost', () => widthsMatch([CLEAN], true, 'clean/cost'))
check('every bucket showing, no cost', () => widthsMatch([MESSY], false, 'messy/no-cost'))
check('every bucket showing, with cost', () => widthsMatch([MESSY], true, 'messy/cost'))
check('a clean row beside a messy one still lines up', () =>
  widthsMatch([CLEAN, MESSY], true, 'mixed'))
check('an export with no listings at all', () => widthsMatch([], true, 'empty'))

/**
 * A listing with nothing to call it by still writes a cell.
 *
 * setValues throws on undefined, and it throws AFTER every photo has been
 * fetched — so one missing field costs the whole workbook rather than one
 * blank cell. Found by pointing this test at the export's own row builders
 * instead of at a copy of them.
 */
check('a row with no name and no id is still writable', () => {
  const bare = gs.emptyTally_()
  const cols = gs.tallyColumns_([bare])
  gs.summaryRow_(cols, bare).concat(gs.itemRow_(cols, bare)).forEach((v) => {
    eq(v === undefined || v === null, false, 'setValues would throw on this cell')
  })
  eq(gs.unitPriceOf_(bare), 0, 'no units ordered is a zero price, not a division by zero')
  eq(gs.unitPriceOf_({ price: 'not a number' }), 0, 'a nonsense price is zero, not NaN')
})

check('a variation straight out of the aggregator writes cleanly', () => {
  // The fixtures above are hand-built. This one is a real tally, so a field
  // the aggregator sets and the fixtures do not cannot slip through.
  const rows = [
    line({ status: 'COMPLETED', sale_price: '12.50' }),
    line({ order_id: 'o2', status: 'CANCELLED', sale_price: '12.50' }),
    line({ order_id: 'o3', status: 'ON_HOLD', sale_price: '12.50' }),
  ]
  const byVariation = gs.groupVariationSales_(rows)
  widthsMatch(Object.keys(byVariation).map((k) => gs.roundTally_(byVariation[k])), 2.5, 'live')
  widthsMatch(gs.summariseItems_(rows).listings, null, 'live listings')
})



// ---------------------------------------------------------------------------
// The warning is bold, whatever else is above it.
//
// The bold row used to be the literal 5, on the assumption that the block above
// the table was five rows long. Adding the line that explains the subtraction
// made that assumption silently wrong — and CHECK BEFORE PAYING set in the same
// weight as everything around it is a warning nobody reads.
// ---------------------------------------------------------------------------
console.log('\nthe purchase order header block')

const SHOP = { brand: 'HOUZE' }
const SIX_COLS = gs.tallyColumns_([])

function headOf(recon) {
  return gs.summaryHeadRows_(SHOP, '6 Sep to 6 Sep', 'brien', SIX_COLS, recon)
}

check('the head says where cost comes from, and nothing about a divisor', () => {
  const text = headOf({ checked: 0, missing: [] }).rows.map((r) => r[0]).join(' | ')
  eq(/Purchase cost: as typed/.test(text), true, text)
  eq(/divisor|selling price \//i.test(text), false, text)
})

check('the bolded row is the warning, not a row number someone remembered', () => {
  const b = headOf({ checked: 0, missing: ['o1', 'o2'], units: 3 })
  eq(b.alert > 0, true, 'there is a warning, so a row must be bolded')
  eq(/CHECK BEFORE PAYING/.test(b.rows[b.alert - 1][0]), true,
    'the bolded row must be the warning itself')
})

check('a failed check is bolded too, and says it was not checked', () => {
  const b = headOf({ error: 'TikTok timed out', checked: 0, missing: [] })
  eq(/NOT CHECKED against TikTok/.test(b.rows[b.alert - 1][0]), true)
})

check('a clean check is stated but not shouted', () => {
  const b = headOf({ checked: 41, missing: [] })
  eq(b.alert, 0, 'nothing to bold when nothing is wrong')
  eq(b.rows.some((r) => /all 41 recorded line/.test(r[0])), true)
})

check('no reconciliation at all is not a crash and not a false all-clear', () => {
  const b = headOf({ checked: 0, missing: [] })
  eq(b.alert, 0)
  eq(b.rows.some((r) => /Checked against TikTok/.test(r[0])), false)
})

check('every row of the block is one writable cell', () => {
  ;[headOf({ checked: 0, missing: ['o1'], units: 1 }),
    headOf({ error: 'boom', missing: [] }),
    headOf({ checked: 3, missing: [] }),
    headOf({ checked: 0, missing: [] })].forEach((b, i) => {
    b.rows.forEach((r, j) => {
      eq(r.length, 1, 'block ' + i + ' row ' + j + ' must be exactly one cell wide')
      eq(typeof r[0], 'string', 'block ' + i + ' row ' + j + ' must be writable')
    })
  })
})

check('the subtraction it explains is the one the table performs', () => {
  // The explainer is built from the SAME columns the table is, so it can never
  // describe a sheet somebody is not looking at.
  const messy = Object.assign(gs.emptyTally_(), { ordered_units: 2, refunded_units: 1, sold_units: 1 })
  const cols = gs.tallyColumns_([messy])
  const b = gs.summaryHeadRows_(SHOP, 'w', 'brien', cols, { checked: 0, missing: [] })
  const line = b.rows.map((r) => r[0]).find((t) => /^Net sold =/.test(t))
  eq(/refunded/.test(line), true, 'the refund column is on the table, so it must be in the sentence')
  eq(gs.tallyHeader_(cols).indexOf('Refunded') >= 0, true)
})

check('and it names nothing the table does not show', () => {
  const b = headOf({ checked: 0, missing: [] })
  const line = b.rows.map((r) => r[0]).find((t) => /^Net sold =/.test(t))
  eq(/refunded|on hold|awaiting/.test(line), false)
  eq(/Net sold = total sold \u2212 cancelled\./.test(line), true)
})



check("a factory's sheet survives a listing with no name and no id", () => {
  // Same class as the Summary row, and it was still live here after that fix:
  // the first cell was `l.product_name || l.listing_id` with nothing beneath
  // it, so an undefined on both would have thrown and taken the workbook with
  // it — after every photo had already been fetched.
  const top = gs.listingTopRows_({}, undefined, SIX_COLS)
  top.forEach((r, i) => {
    eq(r.length, 1, 'row ' + i + ' must be exactly one cell wide')
    eq(typeof r[0], 'string', 'row ' + i + ' must be writable')
    eq(/undefined|null|NaN/.test(r[0]), false, 'row ' + i + ' must not print a JS value: ' + r[0])
  })
})

check('a real listing still reads as it did', () => {
  const top = gs.listingTopRows_(
    { listing_id: '123', product_name: 'Katrin Run' }, '6 Sep to 6 Sep', SIX_COLS)
  eq(top[0][0], 'Katrin Run')
  eq(/TikTok listing 123/.test(top[1][0]), true)
  eq(/6 Sep to 6 Sep/.test(top[1][0]), true)
  eq(/^Net sold =/.test(top[3][0]), true)
  eq(top[4][0], '')
})

check('the block is exactly as tall as the row maths assumes', () => {
  // h0 = top.length + 1, item rows start at h0 + 1, and each photo is anchored
  // to h0 + 1 + i. Both derive from this one length, so it is asserted rather
  // than remembered.
  eq(gs.listingTopRows_({ listing_id: 'x' }, 'w', SIX_COLS).length, 5)
})



console.log('\nthe Summary TOTAL counts each order once')

/**
 * A basket holding two listings is ONE order.
 *
 * summariseItems_ builds each listing's order_count from its own distinct
 * order ids, which is right — each factory's sheet should say how many orders
 * touched it. Summing those for the TOTAL line is NOT right: an order spanning
 * two listings adds one to each and two to the total.
 *
 * The same trap the per-listing figures were given a comment about on the way
 * in ("Distinct orders, not the sum of the per-listing counts") — and then the
 * export summed them anyway one function later.
 */
check('an order spanning two listings is one order on the TOTAL line', () => {
  const rows = [
    item({ order_id: 'O1', listing_id: 'L1' }),
    item({ order_id: 'O1', listing_id: 'L2' }),
    item({ order_id: 'O2', listing_id: 'L1' }),
    item({ order_id: 'O2', listing_id: 'L2' }),
    item({ order_id: 'O3', listing_id: 'L1' }),
  ]
  const summary = gs.summariseItems_(rows)
  eq(summary.total_orders, 3, 'three distinct baskets')
  // Each listing counts what touched it, and that is correct.
  const byId = {}
  summary.listings.forEach((l) => { byId[l.listing_id] = l.order_count })
  eq(byId.L1, 3)
  eq(byId.L2, 2)
  // Summing them would say five. The export must use the distinct count.
  eq(summary.listings.reduce((n, l) => n + l.order_count, 0), 5,
    'the sum is five, which is why summing it is wrong')
  eq(gs.summaryOrderCount_(summary.listings, summary), 3,
    'the TOTAL line must say three')
})

check('a filtered export counts only the orders on the listings it includes', () => {
  // The export can be asked for a subset of listings. The distinct count over
  // the WHOLE window would then be too high, so it is recomputed from the
  // chosen listings rather than taken from the summary wholesale.
  const rows = [
    item({ order_id: 'O1', listing_id: 'L1' }),
    item({ order_id: 'O1', listing_id: 'L2' }),
    item({ order_id: 'O9', listing_id: 'L3' }),
  ]
  const summary = gs.summariseItems_(rows)
  const chosen = summary.listings.filter((l) => l.listing_id !== 'L3')
  eq(gs.summaryOrderCount_(chosen, summary), 1,
    'O1 is the only basket on L1 and L2, and it is one order')
  eq(gs.summaryOrderCount_(summary.listings, summary), 2)
})



check('a line with no listing id is named, not renamed', () => {
  // It grouped under the invented key 'unknown', which the export then fed
  // back to listingOrders_ as a real TikTok id — matching no row, so the
  // factory sheet came out with a TOTAL and no lines under it.
  const r = gs.summariseItems_([
    item({ listing_id: '', product_name: '', quantity: 2, sale_price: '10.00' }),
  ])
  eq(r.listings[0].listing_id, '', 'a blank id stays blank')
  eq(r.listings[0].unattributed, true, 'and says so')
  eq(r.listings[0].sold_units, 2, 'while still carrying its units')

  const cols = gs.tallyColumns_(r.listings)
  const row = gs.summaryRow_(cols, r.listings[0])
  eq(row[0], 'Not attributed to a listing')
  eq(row[1], '', 'no link, because there is nothing to open')
  eq(row[2], '')
  row.forEach((v, i) => eq(v === undefined || v === null, false, 'cell ' + i + ' must be writable'))
})

check('two unattributed products stay two rows, each under its own name', () => {
  // Pooling them put one product's name over another product's money, which
  // is worse than the 'unknown' string it replaced.
  const r = gs.summariseItems_([
    item({ listing_id: '', product_name: 'Katrin Run', sku_id: 'k1', quantity: 2, sale_price: '10.00' }),
    item({ order_id: 'o2', listing_id: '', product_name: 'Hoi An', sku_id: 'h1', quantity: 3, sale_price: '20.00' }),
  ])
  eq(r.listings.length, 2, 'two products, two rows')
  r.listings.forEach((l) => {
    eq(l.unattributed, true)
    eq(l.listing_id, '', 'neither pretends to have a listing')
  })
  const byName = {}
  r.listings.forEach((l) => { byName[l.product_name] = l.sold_units })
  eq(byName['Katrin Run'], 2)
  eq(byName['Hoi An'], 3)

  const cols = gs.tallyColumns_(r.listings)
  const names = r.listings.map((l) => gs.summaryRow_(cols, l)[0]).sort()
  eq(names, ['Hoi An \u2014 not attributed to a listing', 'Katrin Run \u2014 not attributed to a listing'])
})

check('an attributed listing is labelled with its bare name on the Summary (9 Dec)', () => {
  // Every attributed row read "<name> — not attributed to a listing": the
  // suffix was keyed on having a product name, not on lacking a listing id.
  const r = gs.summariseItems_([
    item({ listing_id: '1734904181862402030', product_name: '(G) INDIA Live Stream | HOUZE Dec 2026', quantity: 2, sale_price: '10.00' }),
    item({ order_id: 'o2', listing_id: '', product_name: 'Loose product', sku_id: 'x1', quantity: 1, sale_price: '5.00' }),
    item({ order_id: 'o3', listing_id: '1734894427156678638', product_name: '', sku_id: 'y1', quantity: 1, sale_price: '5.00' }),
  ])
  const cols = gs.tallyColumns_(r.listings)
  const label = (id, name) => gs.summaryRow_(cols, r.listings.find((l) => l.listing_id === id && (name === undefined || l.product_name === name)))[0]
  eq(label('1734904181862402030'), '(G) INDIA Live Stream | HOUZE Dec 2026', 'attributed: the name, nothing added')
  eq(label('1734894427156678638'), '1734894427156678638', 'attributed with no name: the id')
  eq(label('', 'Loose product'), 'Loose product \u2014 not attributed to a listing', 'unattributed keeps its suffix')
})

check('the purchase cost TOTAL equals the sum of the column above it', () => {
  // Each row is rounded to cents before it is written, so the TOTAL is the
  // sum of those figures, never a re-derived one a cent or two away.
  const rows = [1, 2, 3].map((n) => Object.assign(gs.emptyTally_(), {
    seller_sku: 'A' + n, sold_units: 3, ordered_units: 3, sold_value: 30, ordered_value: 30,
    cost_each: 3.335, cost_currency: 'SGD',
  }))
  const cols = gs.tallyColumns_(rows)
  const header = gs.itemHeader_(cols)
  const at = header.indexOf('Purchase cost × net sold')
  const colSum = rows.reduce((n, v) => n + gs.itemRow_(cols, v)[at], 0)
  const totals = rows.reduce((a, v) => gs.addTally_(a, v), gs.emptyTally_())
  const total = gs.itemTotalRow_(cols, totals, rows)
  eq(total.length, header.length)
  eq(total[at], Math.round(colSum * 100) / 100, 'the TOTAL must be the column summed')
})



// ---------------------------------------------------------------------------
// Every listed variant must carry a photo — including ones we did not list.
//
// TikTok 12052522 applies to the WHOLE payload, and an append sends every
// existing SKU back. A7, HOUZE, 23 Sep: a variation called "test 1" had been
// added in Seller Center with no attribute image, which Seller Center allowed
// and the API will not round-trip. That listing could never be appended to
// again, and nothing in the app said why.
// ---------------------------------------------------------------------------
console.log('\na variant with no photo cannot block the whole listing')

const SNAP_IMG = 'main-img-uri'

check('an existing variation with no photo is given the product\'s main image', () => {
  const snap = {
    productId: 'P', title: 't', mainImageUri: SNAP_IMG,
    skus: [sku({ id: '1' }), sku({ id: '2', valueId: '', valueName: 'test 1', skuImgUri: '' })],
  }
  const p = gs.buildAppendPayload_(snap, addition)
  const byName = {}
  p.skus.forEach((x) => { byName[x.sales_attributes[0].value_name || x.sales_attributes[0].value_id] = x })

  // Every single variant in the payload carries an image. That is the rule.
  p.skus.forEach((x, i) => {
    const img = x.sales_attributes[0].sku_img
    eq(Boolean(img && img.uri), true, 'variant ' + i + ' must carry a photo')
  })
  eq(byName['test 1'].sales_attributes[0].sku_img.uri, SNAP_IMG, "the product's own photo, not another variant's")
})

check('a variation that already has a photo keeps it', () => {
  const snap = {
    productId: 'P', title: 't', mainImageUri: SNAP_IMG,
    skus: [sku({ id: '1', skuImgUri: 'its-own-photo' })],
  }
  const p = gs.buildAppendPayload_(snap, addition)
  eq(p.skus[0].sales_attributes[0].sku_img.uri, 'its-own-photo')
})

check('the SKU being added keeps its own photo, never the main image', () => {
  const snap = {
    productId: 'P', title: 't', mainImageUri: SNAP_IMG,
    skus: [sku({ id: '1', skuImgUri: '' })],
  }
  const p = gs.buildAppendPayload_(snap, addition)
  const added = p.skus.filter((x) => !x.id)[0]
  eq(added.sales_attributes[0].sku_img.uri, 'img-new', 'the new variant is the one photo we do know')
})

check('a removal carries photos on every remaining variant too', () => {
  // The same rule: a remove sends every SKU that stays, so one without a photo
  // fails the whole edit and the variation is never removed.
  const snap = {
    productId: 'P', title: 't', mainImageUri: SNAP_IMG,
    skus: [sku({ id: '1' }), sku({ id: '2', valueId: '', valueName: 'test 1', skuImgUri: '' }), sku({ id: '3' })],
  }
  const p = gs.buildRemovePayload_(snap, [], '3')
  eq(p.skus.length, 2)
  p.skus.forEach((x, i) => {
    eq(Boolean(x.sales_attributes[0].sku_img && x.sales_attributes[0].sku_img.uri), true,
      'remaining variant ' + i + ' must carry a photo')
  })
})

check('no main image to borrow leaves the payload untouched rather than inventing one', () => {
  // Nothing sensible to fill with. The push will be refused by TikTok with its
  // own message naming the variant, which is better than a fabricated uri.
  const skus = [{ sales_attributes: [{ value_name: 'test 1' }] }]
  eq(gs.withVariantImages_(skus, '', 'P'), [])
  eq(skus[0].sales_attributes[0].sku_img, undefined)
})

check('it reports which variations it filled, for the log', () => {
  const skus = [
    { sales_attributes: [{ value_name: 'test 1' }] },
    { sales_attributes: [{ value_name: 'ok', sku_img: { uri: 'has-one' } }] },
    { seller_sku: 'B2', sales_attributes: [{}] },
  ]
  eq(gs.withVariantImages_(skus, SNAP_IMG, 'P'), ['test 1', 'B2'])
  eq(skus[1].sales_attributes[0].sku_img.uri, 'has-one', 'the one that had a photo is untouched')
})



// ---------------------------------------------------------------------------
// "Last seen" must never make anybody wait.
//
// It ran on EVERY authenticated request and waited up to five seconds for the
// script lock — which every push, every stock change and the one-minute
// background sync all hold. So one phone pushing a variation stalled every
// other request on every phone, for a timestamp nobody reads on air.
// ---------------------------------------------------------------------------
console.log('\nlast seen costs nothing on the hot path')

check('a zero timeout means do not wait, not the five-second default', () => {
  // `timeoutMs || 5000` turned 0 into 5000. The one number that meant "never
  // wait" silently became the longest wait in the file.
  lockState.waits = []; lockState.refused = false
  gs.withScriptLockOptional_(0, () => 'ran')
  eq(lockState.waits, [0])
})

check('an omitted timeout still defaults to five seconds', () => {
  lockState.waits = []
  gs.withScriptLockOptional_(undefined, () => 'ran')
  eq(lockState.waits, [5000])
})

check('last seen never asks for a wait', () => {
  cacheState.store = {}
  lockState.waits = []; lockState.refused = false
  gs.touchLastSeen_('anthea@sheldonglobal.com')
  lockState.waits.forEach((w) => eq(w, 0, 'last seen must not wait for the lock'))
})

check('a person recorded in the last hour costs no lock at all', () => {
  cacheState.store = {}
  lockState.refused = false
  gs.touchLastSeen_('wenxuan@sheldonglobal.com')  // the first one may write
  lockState.waits = []; lockState.acquisitions = 0
  gs.touchLastSeen_('wenxuan@sheldonglobal.com')  // every one after must not
  gs.touchLastSeen_('wenxuan@sheldonglobal.com')
  eq(lockState.acquisitions, 0, 'no lock taken for a person already recorded this hour')
  eq(lockState.waits, [], 'and none even tried')
})

check('a busy lock skips the write and tries again next time', () => {
  // Remembered only once it landed, so a refused lock is not mistaken for a
  // recorded visit and the next request gets its turn.
  cacheState.store = {}
  lockState.refused = true
  gs.touchLastSeen_('brien@sheldonglobal.com')
  eq(Object.keys(cacheState.store).some((k) => k.indexOf('seen:brien') === 0), false,
    'a skipped write must not be cached as done')
  lockState.refused = false
})

check('the freshness window is an hour', () => eq(gs.LAST_SEEN_TTL_S, 3600))



// ---------------------------------------------------------------------------
// Sign-in does not re-read the Users tab on every request — safely.
//
// resolveUser_ runs on every authenticated request, and read the whole Users
// tab from the Sheet each time: 0.3-1.5s on sign-in, 0.2-1.0s on every push
// and refresh. It is now cached for a minute. These pin the rules that make
// that safe, because this is the code that decides who is allowed in.
// ---------------------------------------------------------------------------
console.log('\nthe Users tab is cached for sign-in, and never at the cost of safety')

{
  const USERS_HEADERS = ['email', 'name', 'role', 'first_seen', 'last_seen', 'approved_by', 'note']
  let userRows = []
  let userReads = 0
  const usersSheet = () => ({
    getLastRow: () => userRows.length + 1,
    getRange: (r, c, nr, nc) => ({
      getValues: () => { userReads++; return userRows.map((row) => row.slice(c - 1, c - 1 + nc)) },
      getValue: () => '',
      setValue: () => {},
      setValues: () => {},
      setFontWeight() { return this },
    }),
  })
  const person = (email, role) => [email, email.split('@')[0], role, '', '', '', '']
  const freshRequest = () => gs.invalidateRead_()  // each execution starts with no per-request memo
  const installUsers = () => {
    gs.__setHeaders('Users', USERS_HEADERS)
    gs.__setSheetImpl(usersSheet)
    cacheState.store = {}
    freshRequest()
    userReads = 0
  }

  check('a known person is found without re-reading the Sheet on the next request', () => {
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'lister')
    const afterFirst = userReads
    freshRequest()
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'lister')
    freshRequest()
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'lister')
    eq(userReads, afterFirst, 'the second and third requests must not touch the Sheet')
  })

  /**
   * A Users tab that behaves like the real one where it matters here: values
   * written with setValue sit in a buffer until SpreadsheetApp.flush(), as
   * Apps Script's do, and setRole_ finds its row with getValue.
   */
  const pending = []
  const bufferedUsersSheet = () => ({
    getLastRow: () => userRows.length + 1,
    getRange: (r, c, nr, nc) => ({
      getValues: () => { userReads++; return userRows.map((row) => row.slice(c - 1, c - 1 + (nc || 1))) },
      getValue: () => (userRows[r - 2] || [])[c - 1],
      setValue: (v) => { pending.push(() => { userRows[r - 2][c - 1] = v }) },
      setValues: (vals) => { vals.forEach((row) => pending.push(() => { userRows.push(row.slice()) })) },
      setFontWeight() { return this },
    }),
  })
  const flushUsers = () => { while (pending.length) pending.shift()() }

  check('a block made through setRole is seen on the very next request', () => {
    // Through the real setRole_, not a stand-in for what it is supposed to call.
    installUsers()
    gs.__setSheetImpl(bufferedUsersSheet)
    gs.__spreadsheetApp.flush = flushUsers
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'lister')     // warms the cache
    gs.setRole_('anthea@sheldonglobal.com', 'blocked', { email: 'brienchua@sheldonglobal.com', name: 'Brien' })
    freshRequest()
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'blocked')
    gs.__spreadsheetApp.flush = () => {}
  })

  check('a sign-in that read the tab just before a block cannot undo it', () => {
    // The race the review reproduced: a request misses the cache, reads the
    // OLD rows, and saves them AFTER setRole has cleared the cache. Clearing a
    // key cannot stop that; a version the stale copy was not saved under can.
    installUsers()
    gs.__setSheetImpl(bufferedUsersSheet)
    gs.__spreadsheetApp.flush = flushUsers
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    const racerVersion = gs.usersVersion_()                        // the racer reads the version…
    const stale = JSON.stringify(gs.usersAll_())                    // …and the old rows
    gs.setRole_('anthea@sheldonglobal.com', 'blocked', { email: 'brienchua@sheldonglobal.com', name: 'Brien' })
    CACHE.store['users:auth:v' + racerVersion] = stale               // …then saves them, late
    CACHE.store['users:auth'] = stale                                // (and under the old, unversioned key)
    freshRequest()
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'blocked', 'the late stale copy must be unreachable')
    gs.__spreadsheetApp.flush = () => {}
  })

  /** Another execution's setRole: rows changed, flushed, version bumped — with its OWN memo, not ours. */
  const blockElsewhere = (row) => {
    userRows[row][2] = 'blocked'
    authState.props.USERS_VERSION = String(Number(authState.props.USERS_VERSION || 0) + 1)
  }

  check('a block landing between the two lookups of one sign-in stays blocked', () => {
    // Sign-in looks up the owner, then the person. The first lookup memoised
    // the rows; a block landing in between must not be saved under the new
    // version from those older rows.
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    gs.findUser_('brienchua@sheldonglobal.com')     // this request's first lookup
    blockElsewhere(1)
    gs.findUser_('anthea@sheldonglobal.com')        // this request's second lookup
    freshRequest()
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'blocked', 'the next request must see the block')
  })

  check('the version is read before the rows, through the real usersForAuth_', () => {
    // The block lands while this request's Sheet read is under way. Its copy
    // must be saved under the OLD version, where nobody will look.
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    let fired = false
    gs.__setSheetImpl(() => ({
      getLastRow: () => userRows.length + 1,
      getRange: (r, c, nr, nc) => ({
        getValues: () => {
          const snap = userRows.map((row) => row.slice(c - 1, c - 1 + nc))
          if (!fired) { fired = true; blockElsewhere(1) }
          return snap
        },
        getValue: () => '', setValue: () => {}, setValues: () => {}, setFontWeight() { return this },
      }),
    }))
    gs.usersForAuth_()
    freshRequest()
    eq(gs.findUser_('anthea@sheldonglobal.com').role, 'blocked')
  })

  check('a cache that cannot store the copy costs one Sheet read per request, not two', () => {
    // The fallback promised "correct, just not faster" — not slower than
    // before there was a cache at all.
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    cacheState.failPut = (k) => k.indexOf('users:') === 0
    CACHE.store['seen:anthea@sheldonglobal.com'] = '1'
    try {
      const perRequest = []
      for (let i = 0; i < 3; i++) {
        freshRequest(); userReads = 0
        eq(gs.resolveUser_({ email: 'anthea@sheldonglobal.com', name: 'Anthea' }).role, 'lister')
        perRequest.push(userReads)
      }
      eq(perRequest, [1, 1, 1])
    } finally { cacheState.failPut = null }
  })

  check('the role is flushed to the Sheet before the cache is retired', () => {
    // Otherwise the first reader of the new version can still read the old
    // role out of a Sheet whose write is sitting in the buffer.
    installUsers()
    gs.__setSheetImpl(bufferedUsersSheet)
    const order = []
    gs.__spreadsheetApp.flush = () => { order.push('flush'); flushUsers() }
    const realProps = authState.props
    authState.props = new Proxy({}, { set: (t, k, v) => { if (k === 'USERS_VERSION') order.push('bump'); t[k] = v; return true } })
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    gs.setRole_('anthea@sheldonglobal.com', 'blocked', { email: 'brienchua@sheldonglobal.com', name: 'Brien' })
    const bump = order.indexOf('bump')
    eq(bump > 0 && order.slice(0, bump).includes('flush'), true, 'order was ' + JSON.stringify(order))
    authState.props = realProps
    gs.__spreadsheetApp.flush = () => {}
  })

  check('a demoted admin cannot use the minute-old copy to promote themselves back', () => {
    // Demoted by hand in the Sheet; sign-in's copy still says admin. setRole
    // writes the Sheet, so without a fresh check the reversal is permanent.
    installUsers()
    gs.__setSheetImpl(bufferedUsersSheet)
    gs.__spreadsheetApp.flush = flushUsers
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('rogue@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    eq(gs.findUser_('rogue@sheldonglobal.com').role, 'admin')        // cached as admin
    userRows[1][2] = 'lister'                                          // Brien's hand edit
    freshRequest()
    const stale = gs.findUser_('rogue@sheldonglobal.com')
    eq(stale.role, 'admin', 'the premise: sign-in still sees the old role')
    const rogue = { email: 'rogue@sheldonglobal.com', name: 'rogue', role: stale.role }
    const self = JSON.parse(gs.route_('setRole', {}, { email: 'rogue@sheldonglobal.com', role: 'admin' }, rogue).text)
    const other = JSON.parse(gs.route_('setRole', {}, { email: 'anthea@sheldonglobal.com', role: 'blocked' }, rogue).text)
    const list = JSON.parse(gs.route_('users', {}, {}, rogue).text)
    eq([self._status, other._status, list._status], [403, 403, 403])
    eq(userRows.map((r) => r[2]), ['admin', 'lister', 'lister'], 'nothing was written')
    gs.__spreadsheetApp.flush = () => {}
  })

  check('a real admin can still change roles', () => {
    installUsers()
    gs.__setSheetImpl(bufferedUsersSheet)
    gs.__spreadsheetApp.flush = flushUsers
    userRows = [person('brienchua@sheldonglobal.com', 'admin'), person('anthea@sheldonglobal.com', 'lister')]
    const brien = { email: 'brienchua@sheldonglobal.com', name: 'Brien', role: 'admin' }
    const r = JSON.parse(gs.route_('setRole', {}, { email: 'anthea@sheldonglobal.com', role: 'blocked' }, brien).text)
    eq(r.role, 'blocked')
    gs.__spreadsheetApp.flush = () => {}
  })

  check('two first sign-ins for the same newcomer register them once', () => {
    // The hedged whoami sends a second request on a slow first sign-in. Both
    // used to look, both see nobody, and both append — a second row setRole
    // can never reach. The look that decides must be taken under the lock.
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin')]
    const newcomer = { email: 'new.staff@sheldonglobal.com', name: 'New Staff' }
    const appendSheet = () => ({
      getLastRow: () => userRows.length + 1,
      getRange: (r, c, nr, nc) => ({
        getValues: () => { const snap = userRows.map((row) => row.slice(c - 1, c - 1 + nc)); onRead(); return snap },
        getValue: () => '', setValue: () => {},
        setValues: (vals) => { vals.forEach((row) => userRows.push(row.slice())) },
        setFontWeight() { return this },
      }),
    })
    gs.__setSheetImpl(appendSheet)
    // Dry run: how many reads does a first sign-in take outside the lock?
    let unlocked = 0
    let onRead = () => { if (!lockState.held) unlocked++ }
    const before = userRows.length
    gs.resolveUser_(newcomer)
    const decisive = unlocked
    userRows.length = before
    // Real run: the other request runs start to finish during the LAST read
    // this one takes without the lock — the read that says "absent".
    cacheState.store = {}; freshRequest()
    let seen = 0, fired = false
    onRead = () => {
      if (lockState.held || fired) return
      if (++seen === decisive) { fired = true; freshRequest(); gs.resolveUser_(newcomer) }
    }
    gs.resolveUser_(newcomer)
    const rows = userRows.filter((r) => r[0] === newcomer.email)
    eq(rows.length, 1, 'registered ' + rows.length + ' times')
  })

  check('a miss in the cache re-reads the Sheet before calling anyone new', () => {
    // Brien adds someone by hand; the cached copy has not heard of them yet.
    // Treating that as "new" would register them a second time as pending.
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin')]
    gs.findUser_('brienchua@sheldonglobal.com')      // warms the cache without Judy
    userRows.push(person('judy@sheldonglobal.com', 'lister'))
    freshRequest()
    const judy = gs.findUser_('judy@sheldonglobal.com')
    eq(Boolean(judy), true, 'a person added by hand must be found, not treated as new')
    eq(judy.role, 'lister')
  })

  check('someone genuinely absent is still reported absent', () => {
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin')]
    eq(gs.findUser_('stranger@example.com'), null)
  })

  check('registering anyone retires the cached copy', () => {
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin')]
    gs.findUser_('brienchua@sheldonglobal.com')
    const v = gs.usersVersion_()
    gs.appendRows_('Users', [person('new@sheldonglobal.com', 'pending')])
    userRows.push(person('new@sheldonglobal.com', 'pending'))
    eq(gs.usersVersion_() > v, true, 'appendRows_ to Users must move the version on')
    freshRequest(); userReads = 0
    eq(Boolean(gs.findUser_('new@sheldonglobal.com')), true)
  })

  check('the copy sign-in saves is short-lived', () => {
    // What is actually passed to the cache, not just the constant: a literal
    // six hours in usersForAuth_ passed the old version of this.
    installUsers()
    userRows = [person('brienchua@sheldonglobal.com', 'admin')]
    cacheState.ttl = {}
    gs.findUser_('brienchua@sheldonglobal.com')
    const keys = Object.keys(cacheState.ttl).filter((k) => k.indexOf('users:auth') === 0)
    eq(keys.length > 0, true, 'nothing was cached')
    keys.forEach((k) => eq(cacheState.ttl[k] > 0 && cacheState.ttl[k] <= 60, true, k + ' kept for ' + cacheState.ttl[k] + 's'))
  })
}



// ---------------------------------------------------------------------------
// A push does not search Drive for the same folder over and over.
//
// Finding the photo folder took three Drive calls, and a push saves two files
// into it (photo and thumbnail), searching from scratch both times — about
// eight sequential Drive round trips before TikTok was contacted.
// ---------------------------------------------------------------------------
console.log('\nthe photo folder is found once, not on every save')

{
  let driveCalls = 0
  let deleted = new Set()
  const folder = (id, name) => ({
    getId: () => id,
    getName: () => name,
    getFoldersByName: (n) => {
      driveCalls++
      let given = false
      return { hasNext: () => !given, next: () => { given = true; return folder(id + '/' + n, n) } }
    },
    createFolder: (n) => { driveCalls++; return folder(id + '/' + n, n) },
    createFile: (blob) => { driveCalls++; return { getUrl: () => 'https://drive/' + id } },
  })
  const fakeDrive = {
    getFolderById: (id) => {
      driveCalls++
      if (deleted.has(id)) throw new Error('No item with the given ID could be found')
      return folder(id, 'root')
    },
  }
  const installDrive = () => {
    gs.__setDriveApp(fakeDrive)
    gs.__resetPhotoFolderMemo()
    cacheState.store = {}
    deleted = new Set()
    driveCalls = 0
  }
  const newExecution = () => gs.__resetPhotoFolderMemo()   // memo is per execution; the cache is not

  check("a push's photo and thumbnail find their folder once between them", () => {
    installDrive()
    gs.datedPhotoFolder_('PM')
    const first = driveCalls
    gs.datedPhotoFolder_('PM')     // the thumbnail, same execution
    eq(driveCalls, first, 'the second save in one push must not touch Drive to find the folder')
  })

  check('a later push opens the folder by id: one call, not three', () => {
    installDrive()
    gs.datedPhotoFolder_('PM')     // first push of the day resolves it
    newExecution()
    driveCalls = 0
    gs.datedPhotoFolder_('PM')     // the next push
    eq(driveCalls, 1, 'one getFolderById from the remembered id')
  })

  check('a remembered folder that was deleted is looked up again, not lost', () => {
    installDrive()
    const f = gs.datedPhotoFolder_('PM')
    deleted.add(f.getId())
    newExecution()
    const again = gs.datedPhotoFolder_('PM')
    eq(Boolean(again), true, 'a stale id must fall back to finding the folder, never fail the save')
  })

  check('each shop has its own folder', () => {
    installDrive()
    const pm = gs.datedPhotoFolder_('PM')
    const hz = gs.datedPhotoFolder_('HZ')
    eq(pm.getId() === hz.getId(), false)
  })

  check('the remembered folder expires within the working day', () =>
    eq(gs.PHOTO_FOLDER_TTL_S <= 6 * 3600, true))

  check("tomorrow's push does not reuse today's folder", () => {
    // The TTL cannot promise this — six hours from 11pm is 5am — so the day
    // must be in the key.
    installDrive()
    const today = gs.datedPhotoFolder_('PM', new Date('2026-09-23T15:00:00Z'))   // 11pm SGT
    newExecution()
    const tomorrow = gs.datedPhotoFolder_('PM', new Date('2026-09-23T17:00:00Z')) // 1am SGT, next day
    eq(today.getId() === tomorrow.getId(), false, 'both resolved to ' + today.getId())
    eq(tomorrow.getId().indexOf('2026-09-24') >= 0, true, tomorrow.getId())
  })

  check('a changed Photos root is used at once, not after the cache expires', () => {
    // The cache outlives a re-paste; the root must be part of what it names.
    installDrive()
    const at = new Date('2026-09-23T06:00:00Z')
    gs.__setPhotosRoot('ROOT_OLD')
    gs.datedPhotoFolder_('PM', at)
    newExecution()
    gs.__setPhotosRoot('ROOT_NEW')
    const f = gs.datedPhotoFolder_('PM', at)
    eq(f.getId().indexOf('ROOT_NEW') === 0, true, 'filed under ' + f.getId())
  })
}



// ---------------------------------------------------------------------------
// The signed request is unchanged by the split into build and send.
//
// ttFetch_ built, signed, sent and parsed in one function. It is now
// ttRequest_ (build and sign) plus a send, so independent calls can go out
// in one round trip. A signing mistake here fails EVERY push with an opaque
// TikTok refusal, so the URL is compared byte for byte against a golden value
// captured from the code as it was before the split.
// ---------------------------------------------------------------------------
console.log('\nthe signed TikTok request is byte-for-byte what it was')

{
  const FIXED_MS = 1_790_000_000_000
  const sent = []
  const fakeFetch = {
    fetch: (url, opts) => {
      sent.push({ url, opts })
      return { getResponseCode: () => 200, getContentText: () => '{"code":0,"data":{"uri":"tos-u"}}' }
    },
    fetchAll: (batch) => batch.map((b) => {
      sent.push({ url: b.url, opts: b, batched: true })
      return { getResponseCode: () => 200, getContentText: () => '{"code":0,"data":{"uri":"tos-u"}}' }
    }),
  }
  const withTikTok = (fn) => {
    const realNow = Date.now
    Date.now = () => FIXED_MS
    authState.props = {
      HZ_APP_KEY: 'appkey123', HZ_APP_SECRET: 'secret456',
      HZ_ACCESS_TOKEN: 'tok789', HZ_ACCESS_EXPIRES: String(Math.floor(FIXED_MS / 1000) + 30 * 86400),
      HZ_SHOP_CIPHER: 'cipherABC',
    }
    gs.__setUrlFetch(fakeFetch)
    sent.length = 0
    try { return fn() } finally { Date.now = realNow }
  }

  /**
   * Captured from TikTok.gs as it was BEFORE the split (commit 29792ca) and
   * matched exactly by the code after it. If this ever changes, the signing
   * changed, and every push will fail at TikTok until it is explained.
   */
  const GOLDEN_URL = 'https://open-api.tiktokglobalshop.com/product/202309/products/123?app_key=appkey123&timestamp=1790000000&shop_cipher=cipherABC&category_version=v2&return_under_review_version=true&sign=56053f93a7378df83dbf2f9956eadce1d8383ae6da7efdf408142d08983d6622'

  check('a product read is signed exactly as before the split', () => {
    withTikTok(() => gs.ttFetch_('HZ', 'get', '/product/202309/products/123',
      { category_version: 'v2', return_under_review_version: 'true' }, null))
    if (process.env.PRINT_GOLDEN) console.log('GOLDEN=' + sent[0].url)
    eq(sent[0].url, GOLDEN_URL)
    eq(sent[0].opts.headers['x-tts-access-token'], 'tok789')
    eq(sent[0].opts.method, 'get')
  })

  check('building a request sends nothing', () => {
    withTikTok(() => gs.ttRequest_('HZ', 'get', '/product/202309/products/123',
      { category_version: 'v2', return_under_review_version: 'true' }, null))
    eq(sent.length, 0, 'ttRequest_ must only build, never send')
  })

  check('the request built is the one ttFetch_ sends', () => {
    const built = withTikTok(() => gs.ttRequest_('HZ', 'get', '/product/202309/products/123',
      { category_version: 'v2', return_under_review_version: 'true' }, null))
    eq(built.url, GOLDEN_URL)
  })

  check('fetchAll sends every request in ONE batch and answers in order', () => {
    const out = withTikTok(() => gs.ttFetchAll_([
      gs.ttRequest_('HZ', 'get', '/product/202309/products/1', {}, null),
      gs.ttRequest_('HZ', 'get', '/product/202309/products/2', {}, null),
    ]))
    eq(sent.filter((x) => x.batched).length, 2, 'both requests went in the batch')
    eq(sent.filter((x) => !x.batched).length, 0, 'none went one at a time')
    eq(out.length, 2)
    eq(out[0].code, 0)
    eq(sent[0].url.indexOf('/products/1?') > 0, true, 'first answer is for the first request')
  })

  check('a throttled answer in a batch is retried once, on its own', () => {
    let first = true
    const throttling = {
      fetch: (url, opts) => { sent.push({ url, retried: true }); return { getResponseCode: () => 200, getContentText: () => '{"code":0}' } },
      fetchAll: (batch) => batch.map(() => {
        const r = first ? { getResponseCode: () => 429, getContentText: () => '{"code":36009002}' }
                        : { getResponseCode: () => 200, getContentText: () => '{"code":0}' }
        first = false
        return r
      }),
    }
    const out = withTikTok(() => { gs.__setUrlFetch(throttling); return gs.ttFetchAll_([
      gs.ttRequest_('HZ', 'get', '/product/202309/products/1', {}, null),
      gs.ttRequest_('HZ', 'get', '/product/202309/products/2', {}, null),
    ]) })
    eq(out[0].code, 0, 'the throttled one was retried and succeeded')
    eq(sent.filter((x) => x.retried).length, 1, 'retried exactly once, and only that one')
  })

  check('the retry goes to the request that was throttled, and its answer lands in its own slot', () => {
    // The test above always throttles the first request and answers every URL
    // alike, so it passes whichever request is retried. Retrying the wrong
    // one is not harmless: in a push, the image-upload answer would be read
    // as the PRODUCT, whose SKU list would then be empty — and a partial edit
    // deletes every SKU it does not list.
    const retried = []
    const answerFor = (url) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ code: 0, data: { url: url.split('?')[0] } }) })
    const throttling = {
      fetch: (url) => { retried.push(url.split('?')[0]); return answerFor(url) },
      fetchAll: (batch) => batch.map((b) => b.url.indexOf('/products/2?') > 0
        ? { getResponseCode: () => 429, getContentText: () => '{"code":36009002}' }
        : answerFor(b.url)),
    }
    const out = withTikTok(() => { gs.__setUrlFetch(throttling); return gs.ttFetchAll_([
      gs.ttRequest_('HZ', 'get', '/product/202309/products/1', {}, null),
      gs.ttRequest_('HZ', 'get', '/product/202309/products/2', {}, null),
    ]) })
    eq(retried.length, 1)
    eq(retried[0].endsWith('/products/2'), true, 'retried ' + retried[0])
    eq(out[0].data.url.endsWith('/products/1'), true, 'first slot holds the first answer')
    eq(out[1].data.url.endsWith('/products/2'), true, 'second slot holds the retried answer')
  })
}



// ---------------------------------------------------------------------------
// A push sends its independent TikTok calls together.
//
// Upload the image, THEN read the product, THEN edit it — strictly one after
// another, though the first two need nothing from each other. They now go in
// one parallel batch, and only the edit waits.
// ---------------------------------------------------------------------------
console.log('\nindependent TikTok calls share one round trip')

{
  const FIXED_MS = 1_790_000_000_000
  let sent = []
  const reply = (body) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(body) })
  const PRODUCT = { code: 0, data: { id: 'P1', status: 'ACTIVATE', skus: [], main_images: [{ uri: 'main-uri' }] } }
  const IMAGE = { code: 0, data: { uri: 'tos-img' } }
  const route = (url, fail) => {
    if (url.indexOf('/images/upload') > 0) return fail === 'image' ? { code: 12052000, message: 'bad image' } : IMAGE
    if (url.indexOf('/products/') > 0) return fail === 'product' ? { code: 12052001, message: 'no such product' } : PRODUCT
    return { code: 0 }
  }
  const tiktok = (fail) => ({
    fetch: (url) => { sent.push({ url, batched: false }); return reply(route(url, fail)) },
    fetchAll: (batch) => batch.map((b) => { sent.push({ url: b.url, batched: true }); return reply(route(b.url, fail)) }),
  })
  const run = (fn, fail) => {
    const realNow = Date.now
    Date.now = () => FIXED_MS
    authState.props = {
      HZ_APP_KEY: 'k', HZ_APP_SECRET: 's', HZ_ACCESS_TOKEN: 't',
      HZ_ACCESS_EXPIRES: String(Math.floor(FIXED_MS / 1000) + 30 * 86400), HZ_SHOP_CIPHER: 'c',
    }
    gs.__setUrlFetch(tiktok(fail))
    sent = []
    try { return fn() } finally { Date.now = realNow }
  }
  const blob = () => ({ getBytes: () => [1, 2, 3] })

  check('an append uploads the image and reads both versions of the product in ONE round trip', () => {
    // Three calls, not two: the live version rides along so the edit can take
    // its prices from it (pricedFromLive_). Still one round trip.
    const out = run(() => gs.appendAssets_('HZ', blob(), 'P1'))
    eq(sent.filter((x) => x.batched).length, 3, 'every call in the batch')
    eq(sent.filter((x) => !x.batched).length, 0, 'nothing sent one at a time')
    eq(out.attributeImageUri, 'tos-img')
    eq(out.snapshot.productId, 'P1')
    eq(out.snapshot.mainImageUri, 'main-uri')
    eq(out.buyable.productId, 'P1')
  })

  check('an append onto a product with no live version still goes ahead', () => {
    // Never approved is an answer, not a failure: the append rebuilds from
    // the version under review exactly as before.
    const noLive = {
      fetch: () => { throw new Error('not expected') },
      fetchAll: (batch) => batch.map((b) => b.url.indexOf('return_under_review_version=false') > 0
        ? { getResponseCode: () => 200, getContentText: () => '{"code":12052700,"message":"no live version"}' }
        : reply(route(b.url))),
    }
    const out = run(() => { gs.__setUrlFetch(noLive); return gs.appendAssets_('HZ', blob(), 'P1') })
    eq(out.snapshot.productId, 'P1')
    eq(out.buyable, null)
  })

  check('a new listing uploads both images in ONE round trip', () => {
    const out = run(() => gs.newListingAssets_('HZ', [1, 2, 3], 'image/jpeg'))
    eq(sent.filter((x) => x.batched).length, 2)
    eq(sent.filter((x) => !x.batched).length, 0)
    eq(out.attributeImageUri, 'tos-img')
    eq(out.imageUri, 'tos-img')
  })

  check('a failed upload still reports TS-PRD-01, exactly as before', () => {
    let code = ''
    try { run(() => gs.appendAssets_('HZ', blob(), 'P1'), 'image') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-PRD-01')
  })

  check('a failed product read still reports TS-PRD-02', () => {
    let code = ''
    try { run(() => gs.appendAssets_('HZ', blob(), 'P1'), 'product') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-PRD-02')
  })

  check('the upload is ATTRIBUTE_IMAGE and the read asks for the version under review', () => {
    run(() => gs.appendAssets_('HZ', blob(), 'P1'))
    const up = sent.find((x) => x.url.indexOf('/images/upload') > 0)
    const rd = sent.find((x) => x.url.indexOf('/products/P1') > 0)
    eq(up.url.indexOf('use_case=ATTRIBUTE_IMAGE') > 0, true)
    // The live snapshot is the wrong one during a stream — see ttGetProduct_.
    eq(rd.url.indexOf('return_under_review_version=true') > 0, true)
  })

  check("a listing's two versions are read in ONE round trip", () => {
    const out = run(() => gs.productVersions_('HZ', 'P1'))
    const reads = sent.filter((x) => x.url.indexOf('/products/P1?') > 0)
    eq(reads.length, 2)
    eq(reads.every((x) => x.batched), true, 'both in the batch')
    eq(reads.some((x) => x.url.indexOf('return_under_review_version=true') > 0), true)
    eq(reads.some((x) => x.url.indexOf('return_under_review_version=false') > 0), true)
    eq(out.pending.productId, 'P1')
    eq(out.buyable.productId, 'P1')
  })

  check('the version under review is first, whichever order the batch comes back in', () => {
    // fetchAll answers in request order; this pins that the two are not swapped.
    const tagged = {
      fetch: () => { throw new Error('not expected') },
      fetchAll: (batch) => batch.map((b) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({
        code: 0, data: { id: 'P1', status: b.url.indexOf('return_under_review_version=true') > 0 ? 'UNDER_REVIEW' : 'ACTIVATE', skus: [] },
      }) })),
    }
    const out = run(() => { gs.__setUrlFetch(tagged); return gs.productVersions_('HZ', 'P1') })
    eq(out.pending.status, 'UNDER_REVIEW')
    eq(out.buyable.status, 'ACTIVATE')
  })

  check('a product with no live version still opens, with nothing buyable', () => {
    const noLive = {
      fetch: () => { throw new Error('not expected') },
      fetchAll: (batch) => batch.map((b) => b.url.indexOf('return_under_review_version=false') > 0
        ? { getResponseCode: () => 200, getContentText: () => '{"code":12052700,"message":"no live version"}' }
        : reply(PRODUCT)),
    }
    const out = run(() => { gs.__setUrlFetch(noLive); return gs.productVersions_('HZ', 'P1') })
    eq(out.pending.productId, 'P1')
    eq(out.buyable, null)
  })

  check('an unreadable product still reports TS-PRD-02', () => {
    let code = ''
    try { run(() => gs.productVersions_('HZ', 'P1'), 'product') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-PRD-02')
  })

  check('a batch that fails outright falls back to one at a time', () => {
    const broken = {
      fetch: (url) => { sent.push({ url, batched: false }); return reply(PRODUCT) },
      fetchAll: () => { throw new Error('Address unavailable') },
    }
    const out = run(() => { gs.__setUrlFetch(broken); return gs.productVersions_('HZ', 'P1') })
    eq(out.pending.productId, 'P1')
    eq(out.buyable.productId, 'P1')
    eq(sent.filter((x) => !x.batched).length, 2)
  })

  check('a listing refresh reads both versions in ONE round trip, through listingState_ itself', () => {
    // The helper test above passes even if listingState_ stops using it.
    const SKU_HEAD = ['sku_id', 'listing_id', 'shop_id', 'identifier', 'status', 'pushed_at']
    gs.__setHeaders('SKUs', SKU_HEAD)
    const tab = (name) => ({
      getLastRow: () => (name === 'SKUs' ? 2 : 1), getLastColumn: () => SKU_HEAD.length,
      getRange: (r, c, nr, nc) => ({
        getValues: () => (name === 'SKUs'
          ? (r === 1 ? [SKU_HEAD] : [['s1', 'P1', 'HZ', 'A1', 'pushed', '2026-09-23T03:00:00.000Z']])
          : [[]]),
        setValues() { return this }, setValue() { return this }, setFontWeight() { return this }, clearContent() { return this },
      }),
      appendRow: () => {},
    })
    gs.__setSheetImpl(tab)
    gs.invalidateRead_()
    cacheState.store = {}
    run(() => { try { gs.listingState_('P1') } catch (e) { /* later steps are not under test */ } })
    const reads = sent.filter((x) => x.url.indexOf('/products/P1?') > 0)
    eq(reads.length, 2, 'read ' + reads.length + ' times')
    eq(reads.every((x) => x.batched), true, 'both in one batch')
  })

  check('a real push with a photo reads each version once, in the same batch as the upload', () => {
    // Through pushSku_ itself. The tests above call the helpers directly, so
    // putting the push back on the sequential path — or having addVariation_
    // ignore the product it was handed and read it again — left them green.
    // Each version once: the one under review to rebuild from, the live one
    // for the prices (pricedFromLive_).
    const emptyTab = () => ({
      getLastRow: () => 1, getLastColumn: () => 1,
      getRange: () => ({ getValues: () => [[]], setValues() { return this }, setValue() { return this }, setFontWeight() { return this }, clearContent() { return this } }),
      appendRow: () => {},
    })
    gs.__setSheetImpl(emptyTab)
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    gs.invalidateRead_()
    const body = {
      shop_id: 'HZ', listing_id: 'P1', identifier: 'A7', variant_name: 'Blue',
      price: 10, stock: 3, photo_base64: 'AAAA', photo_mime: 'image/jpeg',
    }
    run(() => { try { gs.pushSku_(body, { email: 'b@x', name: 'Brien' }) } catch (e) { /* later steps are not under test */ } })
    const reads = sent.filter((x) => x.url.indexOf('/products/P1?') > 0 && x.url.indexOf('partial_edit') < 0)
    const upload = sent.find((x) => x.url.indexOf('/images/upload') > 0)
    eq(Boolean(upload), true, 'the push must reach the upload')
    eq(upload.batched, true, 'the upload must go in the batch')
    eq(reads.length, 2, 'the product was read ' + reads.length + ' times')
    eq(reads.every((x) => x.batched), true, 'and both reads went in the same batch')
    eq(reads.filter((x) => x.url.indexOf('return_under_review_version=true') > 0).length, 1, 'once under review')
    eq(reads.filter((x) => x.url.indexOf('return_under_review_version=false') > 0).length, 1, 'once live')
  })
}



// ---------------------------------------------------------------------------
// A big export always saves its file.
//
// 24 Sep: a five-day HOUZE export (922 orders, 1,108 items) fetched every
// variation's photo one at a time — seconds each for a Seller Center
// variation — and Google ended the run at six minutes with no file saved.
// Photos are now fetched in parallel batches, and once the photo budget is
// spent the rest are marked in their cells so the workbook is still written.
// ---------------------------------------------------------------------------
console.log('\na big export always saves its file')

{
  const png = pngBytes(300, 300)
  const blobOf = (bytes) => ({ getBytes: () => bytes })
  let batches = []
  let serial = 0
  let driveTouched = 0
  const fetcher = {
    fetch: () => { serial++; return { getResponseCode: () => 200, getBlob: () => blobOf(png), getContentText: () => '{}' } },
    fetchAll: (reqs) => { batches.push(reqs.map((r) => r.url)); return reqs.map(() => ({ getResponseCode: () => 200, getBlob: () => blobOf(png) })) },
  }
  const install = () => {
    batches = []; serial = 0; driveTouched = 0
    gs.__setUrlFetch(fetcher)
    gs.__setDriveApp({ getFileById: () => { driveTouched++; throw new Error('slow path taken') }, getFolderById: () => { driveTouched++; throw new Error('slow path taken') } })
  }
  const tiktokVar = (n) => ({ seller_sku: 'B' + n, sku_image: 'https://img.tiktok.example/' + n + '.jpeg' })
  const cells = []
  const sheet = {
    setRowHeight: () => {},
    insertImage: () => { const o = { setWidth: () => o, setHeight: () => o }; cells.push('image'); return o },
    getRange: () => { const r = { setValue: (v) => { cells.push(String(v)); return r }, setFontColor: () => r, setNote: () => r }; return r },
  }

  check('photos are fetched in parallel batches, never one request per variation', () => {
    install()
    const vars = Array.from({ length: 45 }, (_, i) => tiktokVar(i))
    const quick = gs.prefetchPhotos_(vars, {})
    eq(batches.map((b) => b.length), [20, 20, 5])
    eq(serial, 0, 'no request sent on its own')
    eq(Object.keys(quick).length, 45)
  })

  // Drive, as the parallel path sees it: metadata (thumbnailLink) for a file
  // id, then the resized image at that link. `lag` = metadata reads before a
  // file has a thumbnail; `dead` = file ids Drive answers 404 for.
  const driveFetcher = (opts) => {
    const o = Object.assign({ lag: {}, dead: {}, imgStatus: 200 }, opts || {})
    const metaReads = {}
    return {
      fetch: fetcher.fetch,
      fetchAll: (reqs) => {
        batches.push(reqs.map((r) => r.url))
        return reqs.map((r) => {
          const m = r.url.match(/\/drive\/v3\/files\/([^?]+)\?fields=thumbnailLink/)
          if (m) {
            const id = decodeURIComponent(m[1])
            if (o.dead[id]) return { getResponseCode: () => 404, getContentText: () => '{}' }
            metaReads[id] = (metaReads[id] || 0) + 1
            const link = metaReads[id] > (o.lag[id] || 0) ? 'https://lh3.example/' + id + '=s220' : undefined
            return { getResponseCode: () => 200, getContentText: () => JSON.stringify(link ? { thumbnailLink: link } : {}) }
          }
          if (r.url.indexOf('https://lh3.example/') === 0) {
            if (!r.headers || !r.headers.Authorization) throw new Error('Drive image read without auth')
            return { getResponseCode: () => o.imgStatus, getBlob: () => blobOf(png) }
          }
          return { getResponseCode: () => 200, getBlob: () => blobOf(png) }
        })
      },
    }
  }
  const ownVar = (n) => ({ seller_sku: 'P' + n, sku_image: 'https://img.tiktok.example/p' + n + '.jpeg' })
  const ownPhotos = (n, extra) => {
    const p = {}
    for (let i = 0; i < n; i++) p['P' + i] = Object.assign({ photo: 'https://drive.google.com/file/d/FILE' + i + '/view' }, extra ? extra(i) : {})
    return p
  }

  check('60 variations: the full photo is resized by Drive, all in parallel — metadata, then images', () => {
    install()
    gs.__setUrlFetch(driveFetcher())
    const vars = Array.from({ length: 60 }, (_, i) => ownVar(i))
    const quick = gs.prefetchPhotos_(vars, ownPhotos(60))
    // Six batches of 20, exactly as many as the old thumb + TikTok reads took.
    eq(batches.map((b) => b.length), [20, 20, 20, 20, 20, 20])
    eq(batches.slice(0, 3).every((b) => b.every((u) => u.indexOf('?fields=thumbnailLink') > 0)), true, 'metadata first')
    eq(batches.slice(3).every((b) => b.every((u) => /^https:\/\/lh3\.example\/FILE\d+=s400$/.test(u))), true, 'then the =s400 images')
    eq(batches.flat().some((u) => u.indexOf('tiktok') >= 0), false, "TikTok's image is not fetched when ours came back")
    eq(serial, 0, 'no request sent on its own')
    eq(driveTouched, 0, 'no DriveApp call: the slow path is not needed')
    eq(Object.keys(quick).length, 60)
    eq(Object.values(quick).every((q) => q.source === 'photo' && q.first === true), true)
  })

  check('a dead thumb link left on a row is never requested (29 Nov)', () => {
    install()
    gs.__setUrlFetch(driveFetcher({ dead: { THUMB123: true } }))
    const v = { seller_sku: 'A1', sku_image: 'https://img.tiktok.example/a1.jpeg' }
    const quick = gs.prefetchPhotos_([v], { A1: { thumb: 'https://drive.google.com/file/d/THUMB123/view', photo: 'https://drive.google.com/file/d/FULL1/view' } })
    eq(batches.flat().some((u) => u.indexOf('THUMB123') >= 0), false, JSON.stringify(batches))
    eq(quick.A1.source, 'photo')
    eq(quick.A1.first, true)
  })

  check("Drive's thumbnail lag is waited out for the whole listing at once, not per variation", () => {
    install()
    gs.__setUrlFetch(driveFetcher({ lag: { FILE1: 2 } }))     // pushed seconds ago
    const vars = [ownVar(0), ownVar(1), ownVar(2)]
    const quick = gs.prefetchPhotos_(vars, ownPhotos(3))
    eq(Object.keys(quick).sort(), ['P0', 'P1', 'P2'])
    eq(quick.P1.source, 'photo')
    // Round 1: 3 metadata + 2 images; rounds 2 and 3 re-ask for FILE1 alone.
    const metas = batches.flat().filter((u) => u.indexOf('fields=thumbnailLink') > 0)
    eq(metas.length, 3 + 1 + 1)
    eq(driveTouched, 0)
  })

  check("a photo Drive cannot resize falls back to TikTok's image, as a lesser picture", () => {
    install()
    gs.__setUrlFetch(driveFetcher({ dead: { FILE0: true }, lag: { FILE1: 99 } }))
    const quick = gs.prefetchPhotos_([ownVar(0), ownVar(1)], ownPhotos(2))
    eq(quick.P0.source, 'tiktok'); eq(quick.P0.first, false, 'the slow path still gets to try our photo')
    eq(quick.P1.source, 'tiktok'); eq(quick.P1.first, false)
    const metas = batches.flat().filter((u) => u.indexOf('FILE1?fields=thumbnailLink') > 0)
    eq(metas.length, gs.DRIVE_THUMB_ATTEMPTS, 'the lagging file is retried as often as the slow path would')
  })

  check('past the photo budget the lag is not waited out', () => {
    install()
    gs.__setUrlFetch(driveFetcher({ lag: { FILE0: 99 } }))
    gs.prefetchPhotos_([ownVar(0)], ownPhotos(1), { deadline: Date.now() - 1, skipped: 0 })
    eq(batches.flat().filter((u) => u.indexOf('fields=thumbnailLink') > 0).length, 1)
  })

  check('a failed batch answers null for each request, in order', () => {
    gs.__setUrlFetch({ fetch: fetcher.fetch, fetchAll: () => { throw new Error('Address unavailable') } })
    eq(gs.fetchAllBatched_([{ url: 'a' }, { url: 'b' }]), [null, null])
  })

  check('an image Sheets would refuse is left to the slow path, not placed', () => {
    install()
    gs.__setUrlFetch({ fetch: fetcher.fetch, fetchAll: (reqs) => reqs.map(() => ({ getResponseCode: () => 200, getBlob: () => blobOf(pngBytes(1600, 1600)) })) })
    eq(Object.keys(gs.prefetchPhotos_([tiktokVar(1)], {})).length, 0)
  })

  check("a prefetched best picture is placed without the slow path's Drive calls", () => {
    install(); cells.length = 0
    const v = tiktokVar(7)
    const quick = gs.prefetchPhotos_([v], {})
    eq(gs.placePhoto_(sheet, 5, v, {}, 'HOUZE', quick, { deadline: Date.now() + 60000, skipped: 0 }), true)
    eq(driveTouched, 0)
    eq(cells, ['image'])
  })

  check('past the photo budget, a photo is marked in its cell instead of fetched', () => {
    install(); cells.length = 0
    const budget = { deadline: Date.now() - 1, skipped: 0 }
    const v = { seller_sku: 'C1' }                      // nothing quick for it
    eq(gs.placePhoto_(sheet, 5, v, { C1: { photo: 'https://drive.google.com/file/d/FULL/view' } }, 'HOUZE', {}, budget), false)
    eq(driveTouched, 0, 'the slow path must not run once the budget is spent')
    eq(budget.skipped, 1)
    eq(cells.some((c) => c.indexOf('TS-EXP-27') >= 0), true, JSON.stringify(cells))
  })

  check('the photo budget leaves time to convert and save inside six minutes', () => {
    eq(gs.EXPORT_PHOTO_BUDGET_MS <= 4 * 60 * 1000, true)
  })

  check('a batch that fails outright costs time, not photos', () => {
    install()
    gs.__setUrlFetch({ fetch: fetcher.fetch, fetchAll: () => { throw new Error('Address unavailable') } })
    eq(Object.keys(gs.prefetchPhotos_([tiktokVar(1)], {})).length, 0)   // the slow path still has it
  })
}



// ---------------------------------------------------------------------------
// A listing renamed on TikTok is renamed in the app.
//
// Brien, 17 Oct: after renaming a listing in Seller Center, the app kept the
// name it was added under. The name was copied once and never read again.
// ---------------------------------------------------------------------------
console.log('\na listing renamed on TikTok is renamed in the app')

{
  const COLS = ['listing_id', 'shop_id', 'brand', 'product_name', 'supplier', 'created_at']
  let rows = []
  let writes = []
  const listingsTab = (name) => ({
    getLastRow: () => (name === 'Listings' ? rows.length + 1 : 1),
    getLastColumn: () => COLS.length,
    getRange: (r, c, nr, nc) => ({
      getValues: () => (name === 'Listings'
        ? (r === 1 ? [COLS] : rows.map((o) => COLS.slice(c - 1, c - 1 + nc).map((k) => (k in o ? o[k] : ''))))
        : [[]]),
      setValue: (v) => { writes.push({ tab: name, row: r, col: c, v }); if (name === 'Listings') rows[r - 2][COLS[c - 1]] = v; return {} },
      setValues() { return this }, setFontWeight() { return this }, clearContent() { return this },
    }),
    appendRow: () => {},
  })
  const FIXED_MS = 1_790_000_000_000
  let sent = []
  const reply = (body) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(body) })
  const titles = { 1001: 'New name from Seller Center', 1002: 'Second listing, unchanged' }
  const tiktok = {
    fetch: (url) => { sent.push({ url, batched: false }); return reply(answer(url)) },
    fetchAll: (batch) => batch.map((b) => { sent.push({ url: b.url, batched: true }); return reply(answer(b.url)) }),
  }
  const answer = (url) => {
    const id = (url.match(/products\/(\w+)\?/) || [])[1]
    if (!titles[id]) return { code: 12052001, message: 'no such product' }
    return { code: 0, data: { id, title: titles[id], status: 'ACTIVATE', skus: [] } }
  }
  const install = () => {
    gs.__setHeaders('Listings', COLS)
    gs.__setSheetImpl(listingsTab)
    gs.invalidateRead_()
    cacheState.store = {}
    lockState.refused = false
    writes = []; sent = []
    rows = [
      { listing_id: '1001', shop_id: 'HZ', brand: 'HOUZE', product_name: 'Old name', created_at: '2026-10-02T00:00:00Z' },
      { listing_id: '1002', shop_id: 'HZ', brand: 'HOUZE', product_name: 'Second listing, unchanged', created_at: '2026-10-01T00:00:00Z' },
    ]
  }
  const withTikTok = (fn) => {
    const realNow = Date.now
    Date.now = () => FIXED_MS
    authState.props = {
      HZ_APP_KEY: 'k', HZ_APP_SECRET: 's', HZ_ACCESS_TOKEN: 't',
      HZ_ACCESS_EXPIRES: String(Math.floor(FIXED_MS / 1000) + 30 * 86400), HZ_SHOP_CIPHER: 'c',
    }
    gs.__setUrlFetch(tiktok)
    try { return fn() } finally { Date.now = realNow }
  }

  check('a changed name is written to its own row, and only that row', () => {
    install()
    eq(gs.saveListingNames_({ 1001: 'New name from Seller Center', 1002: 'Second listing, unchanged' }), 1)
    eq(rows.map((r) => r.product_name), ['New name from Seller Center', 'Second listing, unchanged'])
    eq(writes.length, 1)
    eq([writes[0].row, writes[0].col], [2, COLS.indexOf('product_name') + 1])
  })

  check('a blank title from a failed read never blanks a good name', () => {
    install()
    eq(gs.saveListingNames_({ 1001: '', 1002: '   ' }), 0)
    eq(rows[0].product_name, 'Old name')
    eq(writes, [])
  })

  check('nothing changed means no lock and no write', () => {
    install()
    lockState.acquisitions = 0
    gs.saveListingNames_({ 1002: 'Second listing, unchanged' })
    eq(lockState.acquisitions, 0)
    eq(writes, [])
  })

  check('a name is never worth waiting for the lock: busy means try next time', () => {
    install()
    lockState.refused = true
    lockState.waits = []
    eq(gs.saveListingNames_({ 1001: 'New name from Seller Center' }), 0)
    eq(writes, [])
    eq(lockState.waits, [0], 'asked for the lock without waiting')
    lockState.refused = false
  })

  check('a listing open on a phone keeps its shop syncing every minute, at one write per five minutes', () => {
    install()
    // withTikTok installs fresh credentials, so each stamp is set inside it.
    const open = (stamp) => withTikTok(() => {
      if (stamp === undefined) delete authState.props.LAST_LISTED_HZ
      else authState.props.LAST_LISTED_HZ = String(stamp)
      try { gs.listingState_('1001') } catch (e) { /* the rest of the screen is not under test */ }
      return authState.props.LAST_LISTED_HZ
    })
    eq(open(undefined), String(FIXED_MS), 'stamped by the read')
    eq(open(FIXED_MS - 60e3), String(FIXED_MS - 60e3), 'a minute-old stamp is left alone')
    eq(open(FIXED_MS - 6 * 60e3), String(FIXED_MS), 'a six-minute-old one is refreshed')
  })

  check('opening a listing corrects its name from what TikTok just said', () => {
    install()
    withTikTok(() => { try { gs.listingState_('1001') } catch (e) { /* the rest of the screen is not under test */ } })
    eq(rows[0].product_name, 'New name from Seller Center')
  })

  check('the picker refresh reads every listing in one batch and saves the new names', () => {
    install()
    const out = withTikTok(() => gs.refreshListingNames_('HZ'))
    eq(sent.filter((x) => !x.batched).length, 0, 'no product read on its own')
    eq(sent.filter((x) => x.batched).length, 2)
    eq(out.names.find((n) => n.listing_id === '1001').product_name, 'New name from Seller Center')
    eq(rows[0].product_name, 'New name from Seller Center')
  })

  check('a listing TikTok cannot read keeps the name it has', () => {
    install()
    rows.push({ listing_id: '1009', shop_id: 'HZ', brand: 'HOUZE', product_name: 'Deleted on TikTok', created_at: '2026-09-01T00:00:00Z' })
    const out = withTikTok(() => gs.refreshListingNames_('HZ'))
    eq(rows[2].product_name, 'Deleted on TikTok')
    eq(out.names.some((n) => n.listing_id === '1009'), false)
  })

  check('reopening the picker within ten minutes does not ask TikTok again', () => {
    install()
    withTikTok(() => gs.refreshListingNames_('HZ'))
    sent = []
    withTikTok(() => gs.refreshListingNames_('HZ'))
    eq(sent.length, 0)
  })

  check('a rename saved when a listing opens is not undone by the picker\'s saved answer', () => {
    install()
    titles[1001] = 'Old name'
    withTikTok(() => gs.refreshListingNames_('HZ'))
    titles[1001] = 'Renamed after the picker last asked'
    try {
      withTikTok(() => { try { gs.listingState_('1001') } catch (e) { /* not under test */ } })
      const out = withTikTok(() => gs.refreshListingNames_('HZ'))
      eq(out.names.find((n) => n.listing_id === '1001').product_name, 'Renamed after the picker last asked')
    } finally {
      titles[1001] = 'New name from Seller Center'
    }
  })

  check('only the most recent listings are refreshed, so a long history stays cheap', () => {
    install()
    rows = Array.from({ length: gs.LISTING_NAME_REFRESH_MAX + 15 }, (_, i) => ({
      listing_id: String(1000 + i), shop_id: 'HZ', brand: 'HOUZE', product_name: 'n',
      created_at: new Date(Date.parse('2026-10-01T00:00:00Z') - i * 3600e3).toISOString(),
    }))
    withTikTok(() => gs.refreshListingNames_('HZ'))
    eq(sent.length, gs.LISTING_NAME_REFRESH_MAX)
  })

  check('the phone names the top of ITS list: only those are read, the shop\'s own, at most the cap', () => {
    install()
    rows = Array.from({ length: gs.LISTING_NAME_REFRESH_MAX + 15 }, (_, i) => ({
      listing_id: String(1000 + i), shop_id: 'HZ', brand: 'HOUZE', product_name: 'n',
      created_at: new Date(Date.parse('2026-10-01T00:00:00Z') - i * 3600e3).toISOString(),
    }))
    rows.push({ listing_id: '5001', shop_id: 'TM', brand: 'Table Matters', product_name: 'other shop', created_at: '2026-10-01T00:00:00Z' })
    // This phone's order: the OLDEST first, then another shop's, then not an id.
    const mine = ['1054', '1053', '1052', '5001', 'abc']
    const out = withTikTok(() => gs.refreshListingNames_('HZ', mine.join(',')))
    eq(sent.length, 3, 'the three asked for that are this shop\'s')
    eq(out.asked, ['1054', '1053', '1052'])
    // Asked again for the same ones: the saved answer covers them.
    sent = []
    withTikTok(() => gs.refreshListingNames_('HZ', ['1053', '1054']))
    eq(sent.length, 0)
    // Another phone's order, not covered: read afresh.
    withTikTok(() => gs.refreshListingNames_('HZ', '1000,1001'))
    eq(sent.length, 2)
    sent = []
    const many = Array.from({ length: gs.LISTING_NAME_REFRESH_MAX + 10 }, (_, i) => String(1000 + i))
    withTikTok(() => gs.refreshListingNames_('HZ', many))
    eq(sent.length, gs.LISTING_NAME_REFRESH_MAX)
  })
}



// ---------------------------------------------------------------------------
// Writing a log line never waits for anybody.
//
// logEvent_ went through appendRows_, which takes the script lock for up to
// thirty seconds. Reads that log a warning hold no lock, and some warn on
// every call — so a listing refresh during a push could wait half a minute to
// write one line. Sheet.appendRow is atomic, so a single row needs no lock.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// clientLog (3 Dec, India): a phone's own account of pushes that got no
// answer, sent once a request gets through. One Log row per batch, at most 20
// entries, rate-limited per person, behind the normal credential.
// ---------------------------------------------------------------------------
console.log('\nclientLog')

{
  const saved = gs.__getSheetImpl()
  const rows = []
  const install = () => {
    gs.__setSheetImpl(() => ({ appendRow: (r) => rows.push(r), getLastRow: () => rows.length + 1 }))
    rows.length = 0
    CACHE.store = {}
    CACHE.ttl = {}
  }
  const ela = { name: 'Ela', email: 'ela@example.com', role: 'lister' }
  const entry = (i, over) => Object.assign({
    t: Date.UTC(2026, 11, 3, 7, 48, i), action: 'pushSku', identifier: 'A' + i, ms: 120000,
    outcome: 'timeout', probe: 'server-slow', online: true, visibility: 'visible',
  }, over || {})

  check('a batch is ONE Log row, coded TS-API-07, saying what happened to each push', () => {
    install()
    const out = gs.clientLog_([entry(8), entry(9, { outcome: 'offline', probe: 'offline', online: false }),
      entry(11, { outcome: 'paused', visibility: 'hidden', ms: 400000 })], ela)
    eq(out, { ok: true, logged: 3 })
    eq(rows.length, 1)
    const detail = String(rows[0][4])
    eq(detail.indexOf('[TS-API-07] Client upload trouble: Ela, 1 timeout, 1 offline, 1 paused.'), 0, detail)
    eq(/A8 pushSku timeout 120s probe=server-slow 15:48:08/.test(detail), true, detail)
    eq(/A9 pushSku offline 120s probe=offline offline 15:48:09/.test(detail), true, detail)
    eq(/A11 pushSku paused 400s probe=server-slow hidden 15:48:11/.test(detail), true, detail)
    eq(rows[0][5], 'warn')
  })

  check('takes at most ' + gs.CLIENT_LOG_MAX + ' entries, the newest', () => {
    install()
    const many = []
    for (let i = 1; i <= 35; i++) many.push(entry(i))
    eq(gs.clientLog_(many, ela).logged, 20)
    eq(/A16 /.test(String(rows[0][4])) || /A35 /.test(String(rows[0][4])), true)
    eq(/ A15 pushSku/.test(String(rows[0][4])), false, 'the oldest are dropped')
  })

  check('a full batch of 20 long entries fits the row: the newest, last, is not cut off', () => {
    install()
    const many = []
    for (let i = 1; i <= 20; i++) {
      many.push(entry(i, { identifier: 'Z' + String(i).padStart(11, '0'), action: 'p'.repeat(40), ms: 9e12,
        probe: 'server-slow', online: false, visibility: 'hidden-during' }))
    }
    eq(gs.clientLog_(many, { name: 'N'.repeat(200), email: 'n@example.com' }).logged, 20)
    const detail = String(rows[0][4])
    eq(/Z00000000020 pppppppppppppppp timeout 999999s probe=server-slow offline was-hidden 15:48:20$/.test(detail), true, detail.slice(-200))
    eq(/Z00000000001 /.test(detail), true, 'the oldest is there too')
  })

  check('rate-limited per person: a second report within a minute writes nothing', () => {
    install()
    gs.clientLog_([entry(1)], ela)
    eq(gs.clientLog_([entry(2)], ela), { ok: true, logged: 0, limited: true })
    eq(rows.length, 1)
    gs.clientLog_([entry(3)], { name: 'Ash', email: 'ash@example.com' })
    eq(rows.length, 2, 'another person is not limited by Ela')
    const key = Object.keys(CACHE.store).find((k) => k.indexOf('clientlog:') === 0)
    eq(CACHE.ttl[key], gs.CLIENT_LOG_EVERY_S)
  })

  check('accepts the entries as a JSON string (the GET fallback), refuses anything not a list', () => {
    install()
    eq(gs.clientLog_(JSON.stringify([entry(1)]), ela).logged, 1)
    throws(() => gs.clientLog_('not json', ela), /list of entries/)
    throws(() => gs.clientLog_({ a: 1 }, ela), /list of entries/)
    eq(gs.clientLog_([], ela), { ok: true, logged: 0 })
    eq(gs.clientLog_([null, 5, 'x'], ela), { ok: true, logged: 0 })
  })

  check('junk in an entry cannot make the row lie or grow: unknown outcome is "error", fields are cut short', () => {
    const line = gs.clientLogLine_({ identifier: 'X'.repeat(200), action: 'pushSku', outcome: 'pwned', ms: 'nan', t: 'never' }, 'error')
    eq(line, 'X'.repeat(12) + ' pushSku error ?')
  })

  check('routed for an approved person, needs the normal credential, and takes no lock', () => {
    install()
    const res = JSON.parse(gs.route_('clientLog', {}, { entries: [entry(1)] }, ela).text)
    eq([res.ok, res.logged], [true, 1])
    eq(gs.WRITE_ACTIONS.clientLog, undefined, 'one Log row, not a Sheet read-modify-write')
    eq(gs.OPEN_ACTIONS.clientLog, undefined, 'not open: a phone must be signed in to report')
  })

  gs.__setSheetImpl(saved)
}

console.log('\nlogging takes no lock')

{
  const appended = []
  const logSheet = () => ({
    appendRow: (row) => appended.push(row),
    getLastRow: () => appended.length + 1,
    getRange: () => ({ getValues: () => [], setValues: () => {}, setValue: () => {}, setFontWeight() { return this } }),
  })
  const install = () => {
    gs.__setSheetImpl(logSheet)
    appended.length = 0
    lockState.waits = []
    lockState.acquisitions = 0
    lockState.refused = false
  }

  check('a log line is actually written', () => {
    // Guards against the vacuous version: before the formatDate fix this
    // threw before the write, and every test of this path passed on nothing.
    install()
    gs.logEvent_('brien', 'add_variation', 'HZ', 'A7', 'ok')
    eq(appended.length, 1, 'the row must reach the sheet')
    eq(appended[0][2], 'add_variation')
  })

  check('a log line takes no lock at all', () => {
    install()
    gs.logEvent_('brien', 'add_variation', 'HZ', 'A7', 'ok')
    eq(lockState.waits, [], 'no tryLock, so nothing can make it wait')
    eq(lockState.acquisitions, 0)
  })

  check('a warning takes no lock either', () => {
    install()
    gs.warn_('TS-ORD-27', '3 order line(s) carry no creation time')
    eq(lockState.waits, [])
    eq(appended.length, 1)
  })

  // 29 Nov audit: a listing never approved warned TS-PRD-33 on every 20 s
  // poll from every phone, one identical Log row each time.
  check('the same warning, word for word, is logged once per ten minutes', () => {
    install()
    CACHE.store = {}
    CACHE.ttl = {}
    const noLive = 'No live version for P1 (nothing buyable yet): Error: no live version (TikTok 12052700)'
    for (let i = 0; i < 5; i++) gs.warn_('TS-PRD-33', noLive)
    eq(appended.length, 1, 'five polls, one row')
    const key = Object.keys(CACHE.store).find((k) => k.indexOf('warn:TS-PRD-33:') === 0)
    eq(CACHE.ttl[key], 600)
    gs.warn_('TS-PRD-33', noLive.replace('P1', 'P2'))
    gs.warn_('TS-PRD-33', noLive, 'HZ')
    gs.warn_('TS-ORD-27', noLive)
    eq(appended.length, 4, 'another listing, shop or code is a different warning')
    delete CACHE.store[key]
    gs.warn_('TS-PRD-33', noLive)
    eq(appended.length, 5, 'and once the ten minutes are up it is logged again')
  })

  check('a cache that fails never stops a warning being logged', () => {
    install()
    const real = CACHE.failPut
    CACHE.store = {}
    CACHE.failPut = () => true
    try {
      gs.warn_('TS-PRD-33', 'x')
      gs.warn_('TS-PRD-33', 'x')
    } finally { CACHE.failPut = real }
    eq(appended.length, 2)
  })

  check('two executions that both find the Log tab missing both keep their line', () => {
    // Through the real sheet_. Execution B runs in full in the gap between A
    // looking for the tab and A creating it. Creating it without the lock made
    // A's insert throw "already exists", and logEvent_ swallowed A's line.
    const tabs = {}
    const rows = []
    let interleave = null
    const makeTab = (name) => ({
      getName: () => name,
      appendRow: (r) => rows.push(r[2]),
      getLastRow: () => 1, getLastColumn: () => 6,
      getRange: () => ({ getValues: () => [gs.HEADERS_LOG || ['time', 'actor', 'action', 'shop', 'detail', 'result']], setValues() { return this }, setFontWeight() { return this }, clearContent() { return this } }),
      setFrozenRows: () => {},
    })
    const book = {
      getSheetByName: (n) => {
        const hit = tabs[n] || null
        if (n === 'Log' && interleave) { const go = interleave; interleave = null; go() }
        return hit
      },
      insertSheet: (n) => {
        if (tabs[n]) throw new Error('A sheet with the name "' + n + '" already exists.')
        tabs[n] = makeTab(n); return tabs[n]
      },
      getSheets: () => Object.values(tabs),
      deleteSheet: () => {},
    }
    const realOpen = gs.__spreadsheetApp.openById
    gs.__spreadsheetApp.openById = () => book
    gs.__setSheetImpl(gs.__sheetReal)
    lockState.refused = false
    interleave = () => gs.logEvent_('B', 'B line', '', '', 'ok')
    gs.logEvent_('A', 'A line', '', '', 'ok')
    gs.__spreadsheetApp.openById = realOpen
    eq(rows.filter((a) => a.endsWith(' line')).sort(), ['A line', 'B line'])
  })

  check('the second look for the Log tab is taken under the lock', () => {
    // B arrives at A's re-check. If A holds the lock there, B waits its turn,
    // as a real execution would; if A does not, B creates the tab first and
    // A's insert throws — the line lost.
    const tabs = {}
    const rows = []
    let misses = 0, deferred = null
    const makeTab = (name) => ({
      getName: () => name, appendRow: (r) => rows.push(r[2]), getLastRow: () => 1, getLastColumn: () => 6,
      getRange: () => ({ getValues: () => [[]], setValues() { return this }, setFontWeight() { return this }, clearContent() { return this } }),
      setFrozenRows: () => {},
    })
    const runB = () => gs.logEvent_('B', 'B line', '', '', 'ok')
    const book = {
      getSheetByName: (n) => {
        const hit = tabs[n] || null
        if (n === 'Log' && !hit && ++misses === 2) {
          if (lockState.held) deferred = runB; else runB()
        }
        return hit
      },
      insertSheet: (n) => {
        if (tabs[n]) throw new Error('A sheet with the name "' + n + '" already exists.')
        tabs[n] = makeTab(n); return tabs[n]
      },
      getSheets: () => Object.values(tabs), deleteSheet: () => {},
    }
    const realOpen = gs.__spreadsheetApp.openById
    gs.__spreadsheetApp.openById = () => book
    gs.__setSheetImpl(gs.__sheetReal)
    lockState.refused = false
    gs.logEvent_('A', 'A line', '', '', 'ok')
    if (deferred) deferred()
    gs.__spreadsheetApp.openById = realOpen
    eq(rows.filter((a) => a.endsWith(' line')).sort(), ['A line', 'B line'])
  })

  check('a log line still lands while another write holds the lock', () => {
    // The case that used to wait up to thirty seconds and then give up.
    install()
    lockState.refused = true
    gs.logEvent_('system', 'warn', '', 'during a push', 'warn')
    eq(appended.length, 1, 'written regardless of who holds the lock')
    lockState.refused = false
  })
}



// ---------------------------------------------------------------------------
// The daily upload count is right, in the shapes the Sheet actually returns.
//
// It compared String(pushed_at) with today's date. Sheets turns the ISO string
// into a Date object, so that read "Wed Sep 23 2026 ..." and never matched; and
// a push before 8am Singapore carries yesterday's UTC date. It reported zero,
// so the low-allowance warning never showed.
// ---------------------------------------------------------------------------
console.log('\nthe daily upload count sees every push made today')

{
  // 23 Sep 2026, 14:00 Singapore = 06:00 UTC.
  const NOW = Date.parse('2026-09-23T06:00:00Z')
  let rows = []
  let reads = 0
  const skuSheet = () => ({
    getLastRow: () => rows.length + 1,
    getRange: (r, c, nr, nc) => ({
      getValues: () => { reads++; return rows.map((o) => SKU_COLS.slice(c - 1, c - 1 + nc).map((k) => (k in o ? o[k] : ''))) },
      setValues: () => {}, setValue: () => {}, setFontWeight() { return this },
    }),
  })
  const SKU_COLS = ['shop_id', 'listing_id', 'status', 'pushed_at']
  const count = (fn) => {
    const realNow = Date.now
    const RealDate = Date
    Date.now = () => NOW
    global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW) } static now() { return NOW } }
    gs.__setHeaders('SKUs', SKU_COLS)
    gs.__setSheetImpl(skuSheet)
    gs.invalidateRead_()
    cacheState.store = {}
    reads = 0
    try { return fn() } finally { Date.now = realNow; global.Date = RealDate }
  }

  check('a push the Sheet hands back as a Date object is counted', () => {
    // What Sheets actually returns for an ISO string written into a cell.
    rows = [{ shop_id: 'PM', status: 'pushed', pushed_at: new Date('2026-09-23T03:15:00Z') }]
    eq(count(() => gs.pushedToday_('PM')), 1)
  })

  check('a push before 8am Singapore counts as today, not yesterday', () => {
    // 07:00 SGT on the 23rd is 23:00 UTC on the 22nd.
    rows = [{ shop_id: 'PM', status: 'pushed', pushed_at: '2026-09-22T23:00:00.000Z' }]
    eq(count(() => gs.pushedToday_('PM')), 1)
  })

  check('yesterday in Singapore is not today', () => {
    // 23:00 SGT on the 22nd is 15:00 UTC on the 22nd.
    rows = [{ shop_id: 'PM', status: 'pushed', pushed_at: '2026-09-22T15:00:00.000Z' }]
    eq(count(() => gs.pushedToday_('PM')), 0)
  })

  check('only this shop, and only what was actually pushed', () => {
    rows = [
      { shop_id: 'PM', status: 'pushed', pushed_at: '2026-09-23T03:00:00.000Z' },
      { shop_id: 'HZ', status: 'pushed', pushed_at: '2026-09-23T03:00:00.000Z' },
      { shop_id: 'PM', status: 'failed', pushed_at: '2026-09-23T03:00:00.000Z' },
      { shop_id: 'PM', status: 'pushed', pushed_at: '' },
    ]
    eq(count(() => gs.pushedToday_('PM')), 1)
  })

  check('a stream of variations on one product is one upload, not one each', () => {
    // Counting rows would announce "further pushes will be rejected" at a
    // probation cap of 100 while pushes were still going through.
    rows = [1, 2, 3, 4, 5].map((n) => ({ shop_id: 'PM', listing_id: 'P1', status: 'pushed', pushed_at: '2026-09-23T0' + n + ':00:00.000Z' }))
    eq(count(() => gs.pushedToday_('PM')), 1)
  })

  check('variations added today to a product created yesterday are not an upload today', () => {
    rows = [
      { shop_id: 'PM', listing_id: 'P1', status: 'pushed', pushed_at: '2026-09-22T05:00:00.000Z' },
      { shop_id: 'PM', listing_id: 'P1', status: 'pushed', pushed_at: '2026-09-23T03:00:00.000Z' },
    ]
    eq(count(() => gs.pushedToday_('PM')), 0)
  })

  check('a product whose first variation was later removed still counts', () => {
    // An upload spent is not refunded.
    rows = [
      { shop_id: 'PM', listing_id: 'P1', status: 'removed', pushed_at: '2026-09-23T02:00:00.000Z' },
      { shop_id: 'PM', listing_id: 'P2', status: 'pushed', pushed_at: '2026-09-23T03:00:00.000Z' },
    ]
    eq(count(() => gs.pushedToday_('PM')), 2)
  })

  check('the count is not recomputed from the whole tab on every open', () => {
    rows = [{ shop_id: 'PM', status: 'pushed', pushed_at: '2026-09-23T03:00:00.000Z' }]
    count(() => {
      gs.pushedToday_('PM')
      gs.invalidateRead_()          // a later request
      const before = reads
      gs.pushedToday_('PM')
      eq(reads, before, 'served from cache, no Sheet read')
    })
  })

  check('any push starts a fresh count, so the cache is never behind a write', () => {
    rows = [{ shop_id: 'PM', listing_id: 'P1', status: 'pushed', pushed_at: '2026-09-23T03:00:00.000Z' }]
    count(() => {
      eq(gs.pushedToday_('PM'), 1)
      rows.push({ shop_id: 'PM', listing_id: 'P2', status: 'pushed', pushed_at: '2026-09-23T04:00:00.000Z' })
      gs.bumpSkuVersion_()          // what every SKU write does
      gs.invalidateRead_()
      eq(gs.pushedToday_('PM'), 2)
    })
  })
}



// ---------------------------------------------------------------------------
// The listing picker is newest first, not ordered by weekday.
//
// It sorted on String(created_at). Sheets hands that back as a Date object, so
// the string was "Wed Sep 23 ..." and the picker sorted by weekday name — the
// fault fixed for the variation list and left here.
// ---------------------------------------------------------------------------
console.log('\nthe listing picker is newest first')

{
  const COLS = ['listing_id', 'shop_id', 'created_at']
  let rows = []
  const listSheet = () => ({
    getLastRow: () => rows.length + 1,
    getRange: (r, c, nr, nc) => ({
      getValues: () => rows.map((o) => COLS.slice(c - 1, c - 1 + nc).map((k) => (k in o ? o[k] : ''))),
      setValues: () => {}, setValue: () => {}, setFontWeight() { return this },
    }),
  })
  const install = () => { gs.__setHeaders('Listings', COLS); gs.__setSheetImpl(listSheet); gs.invalidateRead_() }

  check('Date objects from the Sheet sort by time, not weekday name', () => {
    install()
    // Mon 21, Sun 20, Wed 23 Sep. By weekday text: Mon, Sun, Wed. By time: 23, 21, 20.
    rows = [
      { listing_id: 'MON', shop_id: 'HZ', created_at: new Date('2026-09-21T03:00:00Z') },
      { listing_id: 'SUN', shop_id: 'HZ', created_at: new Date('2026-09-20T03:00:00Z') },
      { listing_id: 'WED', shop_id: 'HZ', created_at: new Date('2026-09-23T03:00:00Z') },
    ]
    eq(gs.listListings_('HZ').map((l) => l.listing_id), ['WED', 'MON', 'SUN'])
  })

  check('a mix of Date objects and ISO strings sorts together', () => {
    install()
    rows = [
      { listing_id: 'A', shop_id: 'HZ', created_at: '2026-09-20T03:00:00.000Z' },
      { listing_id: 'B', shop_id: 'HZ', created_at: new Date('2026-09-22T03:00:00Z') },
      { listing_id: 'C', shop_id: 'HZ', created_at: '2026-09-21T03:00:00.000Z' },
    ]
    eq(gs.listListings_('HZ').map((l) => l.listing_id), ['B', 'C', 'A'])
  })

  check('a listing with no usable time sorts last', () => {
    install()
    rows = [
      { listing_id: 'NONE', shop_id: 'HZ', created_at: '' },
      { listing_id: 'OLD', shop_id: 'HZ', created_at: '2026-09-01T03:00:00.000Z' },
    ]
    eq(gs.listListings_('HZ').map((l) => l.listing_id), ['OLD', 'NONE'])
  })

  check('only the asked shop', () => {
    install()
    rows = [
      { listing_id: 'X', shop_id: 'HZ', created_at: '2026-09-20T03:00:00.000Z' },
      { listing_id: 'Y', shop_id: 'PM', created_at: '2026-09-21T03:00:00.000Z' },
    ]
    eq(gs.listListings_('HZ').map((l) => l.listing_id), ['X'])
  })
}


// ---------------------------------------------------------------------------
// Stock and price changes, end to end.
//
// Through route_ itself, which reads every argument as `params.x || body.x`,
// against a TikTok that answers from what each request carried and a SKUs tab
// laid out with the real columns. So "the payload is one SKU", "nothing was
// sent" and "the row was written" are read off what was actually sent and
// written, never rebuilt here.
// ---------------------------------------------------------------------------
console.log('\nstock and price changes, end to end')

/**
 * One table for both validators. tiktok-rules.test.ts holds the same rows
 * against validatePrice, so the phone and the backend cannot drift apart.
 */
const PRICE_FORMAT = 'Price must be a number with at most two decimal places.'
const PRICE_CEILING = 'Price must be at most 10,000 — TikTok’s ceiling for Singapore.'
const PRICE_CASES = [
  ['12.90', ''], ['9', ''], ['0.01', ''], ['10000', ''], ['10000.00', ''], [' 12.90 ', ''],
  ['', 'Price is required.'], ['   ', 'Price is required.'],
  ['0', 'Price must be more than zero.'], ['0.00', 'Price must be more than zero.'],
  ['10000.01', PRICE_CEILING], ['25000', PRICE_CEILING],
  ['-5', PRICE_FORMAT], ['18.905', PRICE_FORMAT], ['1e3', PRICE_FORMAT], ['cheap', PRICE_FORMAT],
  ['12.', PRICE_FORMAT], ['.5', PRICE_FORMAT], ['1,000', PRICE_FORMAT],
]

{
  const HEAD = gs.__SKU_HEADERS
  const user = { email: 'b@x', name: 'Brien' }
  const HOST = 'https://open-api.tiktokglobalshop.com'
  let tt, skuRows, logRows

  const rawSku = (o) => ({
    id: o.id, seller_sku: o.seller || '',
    price: { sale_price: o.price, currency: 'SGD' },
    inventory: [{ warehouse_id: 'W1', quantity: o.qty }],
    sales_attributes: [{ id: '100089', name: 'Design', value_id: o.vid || 'v' + o.id,
      value_name: o.name || ((o.seller || 'SC') + ' item'), sku_img: o.noImg ? undefined : { uri: 'img' + o.id } }]
      // Seller Center's further attributes (Color + Size), when a test gives them.
      .concat(o.extra || []),
  })
  const product = (v) => ({ code: 0, data: {
    id: 'P1', title: v.title || 'Stream', status: v.status, main_images: [{ uri: 'main' }], skus: v.skus.map(rawSku),
  } })
  const each = (body, fn) => body.skus.forEach((sent) =>
    [tt.v1, tt.v2].forEach((v) => v && v.skus.forEach((x) => { if (x.id === sent.id) fn(x, sent) })))
  // TikTok as documented and as measured: the quantity sent replaces the stock.
  const setQty = (body) => { each(body, (x, sent) => { x.qty = sent.inventory[0].quantity }); return { code: 0, data: {} } }
  // A price edit published at once to the live version, and copied to the one under review.
  const priceBoth = (body) => { each(body, (x, sent) => { x.price = sent.price.amount }); return { code: 0, data: {} } }
  // The same edit with the copy under review lagging behind.
  const priceLiveOnly = (body) => {
    body.skus.forEach((sent) => tt.v1.skus.forEach((x) => { if (x.id === sent.id) x.price = sent.price.amount }))
    return { code: 0, data: {} }
  }

  const answer = (url, opts) => {
    const where = url.split('?')[0].replace(HOST, '')
    const body = opts && typeof opts.payload === 'string' ? JSON.parse(opts.payload) : null
    if (where === '/product/202309/products/P1') {
      tt.reads++
      if (url.indexOf('return_under_review_version=false') > 0) {
        return tt.v1 ? product(tt.v1) : { code: 12052700, message: 'no live version' }
      }
      return product(tt.v2)
    }
    if (where === '/product/202309/images/upload') return { code: 0, data: { uri: 'tos-img' } }
    // Any other product read: one the test gave (tt.others), or not found.
    const other = where.match(/^\/product\/202309\/products\/(\d+|P\d+)$/)
    if (other) {
      tt.reads++
      const v = (tt.others || {})[other[1]]
      return v ? product(v) : { code: 12052001, message: 'product not found' }
    }
    // Search Products is a read, whatever its method.
    if (where === '/product/202502/products/search') {
      const token = (url.match(/[?&]page_token=([^&]*)/) || [])[1] || ''
      tt.searches.push({ token: decodeURIComponent(token), body })
      return tt.search ? tt.search(decodeURIComponent(token), body) : { code: 0, data: { products: [] } }
    }
    tt.writes.push({ path: where, body })
    if (where.endsWith('/prices/update')) return tt.onPrice(body)
    if (where.endsWith('/inventory/update')) return tt.onInventory(body)
    if (where.endsWith('/partial_edit')) return tt.onEdit ? tt.onEdit(body) : { code: 0, data: { skus: [] } }
    return { code: 0, data: {} }
  }
  // An answer may carry the HTTP status it came with (__status) and a body
  // that is not JSON at all (__raw): a gateway's 503 page, say.
  const reply = (b) => ({
    getResponseCode: () => (b && b.__status) || 200,
    getContentText: () => (b && b.__raw !== undefined ? b.__raw
      : JSON.stringify(b, (k, v) => (k === '__status' ? undefined : v))),
  })
  const fetcher = {
    fetch: (url, opts) => reply(answer(url, opts)),
    fetchAll: (batch) => batch.map((b) => reply(answer(b.url, b))),
  }

  const blank = () => ({ getValues: () => [[]], setValue() {}, setValues() { return this }, setFontWeight() { return this }, clearContent() { return this } })
  const tab = (name) => {
    if (name === 'Log') return { appendRow: (r) => logRows.push(r), getLastRow: () => 1, getLastColumn: () => 6, getRange: blank }
    if (name === 'Listings') {
      return {
        getLastRow: () => tt.listingRows.length + 1,
        getLastColumn: () => gs.__realHeaders.Listings.length,
        getRange: (r, c, nr, nc) => ({
          getValues: () => (r === 1 ? [gs.__realHeaders.Listings.slice()]
            : tt.listingRows.slice(r - 2, r - 2 + (nr || 1)).map((x) => x.slice(c - 1, c - 1 + (nc || 1)))),
          setValues(vals) { if (r > 1) vals.forEach((v) => tt.listingRows.push(v.slice())); return this },
          setValue: (v) => { tt.listingRows[r - 2][c - 1] = v },
          setFontWeight() { return this }, clearContent() { return this },
        }),
        appendRow: () => {},
      }
    }
    if (name !== 'SKUs') return { getLastRow: () => 1, getLastColumn: () => 1, getRange: blank, appendRow: () => {} }
    return {
      getLastRow: () => skuRows.length + 1,
      getLastColumn: () => HEAD.length,
      getRange: (r, c, nr, nc) => ({
        getValues: () => (r === 1 ? [HEAD.slice()]
          : skuRows.slice(r - 2, r - 2 + (nr || 1)).map((x) => x.slice(c - 1, c - 1 + (nc || 1)))),
        setValue: (v) => { if (tt.sheetFails) throw new Error('Service Spreadsheets timed out (stub)'); skuRows[r - 2][c - 1] = v },
        setValues(vals) {
          if (tt.sheetFails) throw new Error('Service Spreadsheets timed out (stub)')
          if (r > 1 && vals) vals.forEach((v) => tt.appended.push(v.slice()))
          return this
        },
        setFontWeight() { return this }, clearContent() { return this },
      }),
      appendRow: () => {},
    }
  }
  const asRow = (o) => HEAD.map((h) => (o[h] === undefined ? '' : o[h]))
  const cell = (i, field) => skuRows[i][HEAD.indexOf(field)]
  const ours = (o) => Object.assign({ listing_id: 'P1', shop_id: 'HZ', status: 'pushed' }, o)

  const A1 = { id: '9001', seller: 'A1', price: '12.90', qty: 10 }
  const B2 = { id: '9002', seller: 'B2', price: '20.00', qty: 5 }
  const SC = { id: '9003', seller: '', price: '7.50', qty: 4 }  // added in Seller Center: no row of ours
  const ROWS = [
    ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '9001', price: '12.90', stock: 10, variant: 'A1 item' }),
    ours({ sku_id: 's2', identifier: 'B2', tiktok_sku_id: '9002', price: '20.00', stock: 5, variant: 'B2 item' }),
  ]
  const copy = (list) => list.map((x) => Object.assign({}, x))

  /** v2 is the version under review; v1, the live one, defaults to the same SKUs. */
  const setup = (o = {}) => {
    const v2 = o.v2 || [A1, B2, SC]
    tt = {
      v2: { status: o.v2status || 'ACTIVATE', skus: copy(v2), title: o.title },
      v1: o.v1 === null ? null : { status: o.v1status || 'ACTIVATE', skus: copy(o.v1 || v2), title: o.title },
      reads: 0, writes: [], appended: [], events: [], searches: [], search: o.search || null,
      listingRows: (o.listings || []).map((r) => gs.__realHeaders.Listings.map((h) => (r[h] === undefined ? '' : r[h]))),
      onPrice: o.onPrice || priceBoth,
      onInventory: o.onInventory || setQty,
      onEdit: o.onEdit || null,
    }
    skuRows = (o.rows || ROWS).map(asRow)
    logRows = []
    gs.__setHeaders('SKUs', HEAD)
    gs.__setHeaders('Listings', gs.__realHeaders.Listings)
    gs.__setSheetImpl(tab)
    gs.invalidateRead_()
    cacheState.store = {}
    lockState.refused = false
    authState.props = {
      HZ_APP_KEY: 'k', HZ_APP_SECRET: 's', HZ_ACCESS_TOKEN: 't', HZ_SHOP_CIPHER: 'c',
      HZ_ACCESS_EXPIRES: String(Math.floor(Date.now() / 1000) + 30 * 86400),
    }
    gs.__setUrlFetch(fetcher)
  }
  const call = (action, body) => {
    try { return { ok: JSON.parse(gs.route_(action, {}, body, user).text) } }
    catch (e) { return { code: gs.codeOf_(e), message: e.message } }
  }
  const qtyOf = (id) => tt.v1.skus.find((x) => x.id === id).qty
  const A1_STOCK = { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001' }

  // ── stock ──────────────────────────────────────────────────────────────

  check('taking stock off sends the lower total', () => {
    // The backend already took a negative delta; this pins it now that the
    // phone sends one.
    setup()
    const out = call('setStock', Object.assign({ delta: -4, idempotency_key: 'tap-a' }, A1_STOCK))
    eq(out.ok && [out.ok.before, out.ok.after], [10, 6], JSON.stringify(out))
    eq(tt.writes.map((w) => w.body.skus[0].inventory[0].quantity), [6])
  })

  check('taking off more than TikTok holds is refused by name, and nothing is sent', () => {
    // The screen said 10, sales since left 3. "-2 is out of range" would be
    // true and useless.
    setup({ v2: [Object.assign({}, A1, { qty: 3 }), B2, SC] })
    const out = call('setStock', Object.assign({ delta: -5 }, A1_STOCK))
    eq(out.code, 'TS-STK-14', out.message)
    eq(/^Only 3 left of A1 on TikTok now, so taking 5 off would leave -2/.test(out.message), true, out.message)
    eq(tt.writes.length, 0)
  })

  check('an exact number set from a stale screen is refused, and nothing is sent', () => {
    // The harness case: shown 10, meant to take 4 off, set 6 — and TikTok had
    // sold down to 3, so the "reduction" raised it.
    setup({ v2: [Object.assign({}, A1, { qty: 3 }), B2, SC] })
    const out = call('setStock', Object.assign({ absolute: 6, expected_before: 10 }, A1_STOCK))
    eq(out.code, 'TS-STK-12', out.message)
    eq(out.message, 'Stock is now 3, not the 10 shown (sales since). Nothing was changed — check and set again.')
    eq(tt.writes.length, 0)
    eq(qtyOf('9001'), 3)
  })

  check('an exact number set from a screen that was right is written', () => {
    setup({ v2: [Object.assign({}, A1, { qty: 3 }), B2, SC] })
    const out = call('setStock', Object.assign({ absolute: 6, expected_before: 3 }, A1_STOCK))
    eq(out.ok && out.ok.after, 6, JSON.stringify(out))
  })

  // 29 Nov audit: a step is worked out from the LIVE stock. A sale lands on
  // the live copy at once; the copy under review can still show the stock
  // from before it.
  check('+1 on a sold one-piece item writes 1, not the lagging copy plus one', () => {
    setup({ v2: [Object.assign({}, A1, { qty: 1 }), B2, SC], v1: [Object.assign({}, A1, { qty: 0 }), B2, SC] })
    const out = call('setStock', Object.assign({ delta: 1, idempotency_key: 'tap-sold' }, A1_STOCK))
    eq(tt.writes.map((w) => w.body.skus[0].inventory[0].quantity), [1], 'never 2: there is one piece')
    eq(out.ok && [out.ok.before, out.ok.after, out.ok.requested], [0, 1, 1], JSON.stringify(out))
  })

  check('-1 on live 2 / review 3 writes 1, so the step is not lost', () => {
    setup({ v2: [Object.assign({}, A1, { qty: 3 }), B2, SC], v1: [Object.assign({}, A1, { qty: 2 }), B2, SC] })
    const out = call('setStock', Object.assign({ delta: -1 }, A1_STOCK))
    eq(tt.writes.map((w) => w.body.skus[0].inventory[0].quantity), [1])
    eq(out.ok && out.ok.after, 1, JSON.stringify(out))
  })

  check('the cannot-go-below-1 refusal names the live figure', () => {
    setup({ v2: [Object.assign({}, A1, { qty: 3 }), B2, SC], v1: [Object.assign({}, A1, { qty: 1 }), B2, SC] })
    const out = call('setStock', Object.assign({ delta: -1 }, A1_STOCK))
    eq(out.code, 'TS-STK-14', out.message)
    eq(/^Only 1 left of A1 on TikTok now, so taking 1 off would leave 0/.test(out.message), true, out.message)
    eq(tt.writes.length, 0)
  })

  check('a step on a variation not live yet still uses the copy under review', () => {
    setup({ v1: null })
    const out = call('setStock', Object.assign({ delta: 2 }, A1_STOCK))
    eq(out.ok && [out.ok.before, out.ok.after], [10, 12], JSON.stringify(out))
  })

  // ── listingState never queues behind a push for its stamp (29 Nov audit) ──

  const countFullReads = () => {
    const inner = tab
    const counter = { n: 0 }
    gs.__setSheetImpl((name) => {
      const t = inner(name)
      if (name !== 'SKUs') return t
      return Object.assign({}, t, {
        getRange: (r, c, nr, nc) => {
          if (r === 2 && c === 1 && nc === HEAD.length) counter.n++
          return t.getRange(r, c, nr, nc)
        },
      })
    })
    return counter
  }
  const confirmedOf = (i) => cell(i, 'confirmed_at')

  check('listingState stamps first sightings, reading the SKUs tab once', () => {
    setup()
    const reads = countFullReads()
    lockState.waits = []
    const st = gs.listingState_('P1')
    eq(Boolean(confirmedOf(0)) && Boolean(confirmedOf(1)), true, 'both rows stamped')
    eq(lockState.waits.includes(2000) && !lockState.waits.includes(30000), true,
      'waits two seconds at most, never thirty: ' + JSON.stringify(lockState.waits))
    eq(reads.n, 1, 'the stamped rows are patched in memory, not read again')
    eq(Boolean(st), true)
  })

  check('a variation renamed in Seller Center shows TikTok\'s name, not the one typed in the app (2 Dec)', () => {
    const renamed = Object.assign({}, A1, { name: 'A1 Sofa Table Antique Grey' })
    setup({ v2: [renamed, B2, SC], v1: [renamed, B2, SC] })
    const st = gs.listingState_('P1')
    const a1 = st.variants.find((v) => v.identifier === 'A1')
    eq(a1.variant, 'A1 Sofa Table Antique Grey')
  })

  check('a variation TikTok has not returned keeps the name typed in the app', () => {
    setup({ v2: [B2, SC], v1: [B2, SC] })
    const st = gs.listingState_('P1')
    const a1 = st.variants.find((v) => v.identifier === 'A1')
    eq(Boolean(a1) ? a1.variant : 'A1 item', 'A1 item')
  })

  check('listingState answers while a push holds the lock, and the stamp waits for the next poll', () => {
    setup()
    lockState.refused = true
    let st = null, err = null
    try { st = gs.listingState_('P1') } catch (e) { err = e } finally { lockState.refused = false }
    eq(err && gs.codeOf_(err), null, err && err.message)
    eq(Boolean(st), true)
    eq([confirmedOf(0), confirmedOf(1)], ['', ''], 'nothing written without the lock')
    gs.invalidateRead_()
    gs.listingState_('P1')
    eq(Boolean(confirmedOf(0)), true, 'the next poll stamps it')
  })

  check('a stock or price change keeps the shop\'s orders syncing every minute', () => {
    setup()
    delete authState.props.LAST_LISTED_HZ
    call('setStock', Object.assign({ delta: 1 }, A1_STOCK))
    eq(Boolean(authState.props.LAST_LISTED_HZ), true, 'after a stock change')
    setup()
    delete authState.props.LAST_LISTED_HZ
    call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(Boolean(authState.props.LAST_LISTED_HZ), true, 'after a price change')
  })

  check('a stock change whose read-back fails says it may have landed, under its own code', () => {
    // As TS-PRD-02 ("could not read the listing") the phone took it for a
    // failure and the next tap added the stock again.
    setup({ onInventory: (body) => { tt.throttle = true; return setQty(body) } })
    const orig = gs.__getUrlFetch()
    gs.__setUrlFetch({
      // Every read of the product after the write is throttled, past the one retry.
      fetch: (url, opts) => (tt.throttle && url.indexOf('/products/P1?') > 0
        ? { getResponseCode: () => 200, getContentText: () => JSON.stringify({ code: 36009002, message: 'throttled' }) }
        : orig.fetch(url, opts)),
      fetchAll: orig.fetchAll,
    })
    let out
    try { out = call('setStock', Object.assign({ delta: 10, idempotency_key: 'tap-r' }, A1_STOCK)) }
    finally { gs.__setUrlFetch(orig) }
    eq(out.code, 'TS-STK-18', out.message)
    eq(/may already be on TikTok/.test(out.message), true, out.message)
    eq(tt.writes.length, 1)
  })

  check('a stock write answered by a gateway page may have landed, and is not called a refusal', () => {
    // TikTok applied it; its gateway answered 504 with HTML. As TS-STK-05
    // "refused" the phone left +10 live and the next tap wrote 30, not 20.
    setup()
    const orig = gs.__getUrlFetch()
    gs.__setUrlFetch({
      fetch: (url, opts) => {
        const res = orig.fetch(url, opts)
        if (url.indexOf('/inventory/update') < 0) return res
        return { getResponseCode: () => 504, getContentText: () => '<html><body>504 Gateway Time-out</body></html>' }
      },
      fetchAll: orig.fetchAll,
    })
    let out
    try { out = call('setStock', Object.assign({ delta: 10, idempotency_key: 'tap-g' }, A1_STOCK)) }
    finally { gs.__setUrlFetch(orig) }
    eq(out.code, 'TS-STK-19', out.message)
    eq(tt.writes.length, 1)
  })

  check('a stock write answered with a server error in JSON may have landed too', () => {
    setup()
    const orig = gs.__getUrlFetch()
    gs.__setUrlFetch({
      fetch: (url, opts) => {
        const res = orig.fetch(url, opts)
        if (url.indexOf('/inventory/update') < 0) return res
        return { getResponseCode: () => 500, getContentText: () => JSON.stringify({ code: 36009004, message: 'Internal error' }) }
      },
      fetchAll: orig.fetchAll,
    })
    let out
    try { out = call('setStock', Object.assign({ delta: 10, idempotency_key: 'tap-j' }, A1_STOCK)) }
    finally { gs.__setUrlFetch(orig) }
    eq(out.code, 'TS-STK-19', out.message)
  })

  check('a clear refusal of a stock write is still a refusal', () => {
    setup({ onInventory: () => ({ code: 12052073, message: 'invalid quantity' }) })
    const out = call('setStock', Object.assign({ delta: 10 }, A1_STOCK))
    eq(out.code, 'TS-STK-05', out.message)
  })

  check('a stock change that is on TikTok is reported as done even if our Sheet then fails', () => {
    // Reported as a failure, the person taps again and it lands twice.
    setup()
    tt.sheetFails = true
    const out = call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-s' }, A1_STOCK))
    eq(out.ok && out.ok.after, 15, JSON.stringify(out))
    eq(logRows.some((r) => String(r[4]).indexOf('[TS-STK-17]') === 0), true, 'and the Sheet failure is logged')
    tt.sheetFails = false
    const again = call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-s' }, A1_STOCK))
    eq(again.ok && [again.ok.after, again.ok.deduplicated], [15, true], JSON.stringify(again))
    eq(tt.writes.length, 1)
  })

  check('a price change that is on TikTok is reported as done even if our Sheet then fails', () => {
    setup()
    tt.sheetFails = true
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.ok && out.ok.after, '9.90', JSON.stringify(out))
    eq(logRows.some((r) => String(r[4]).indexOf('[TS-PRC-13]') === 0), true)
  })

  check('an exact number set from the live figure is written even if the copy under review differs', () => {
    // The phone shows the live copy's stock. Were the copy under review ever
    // to disagree, a set made from the screen must not be refused for good.
    setup({ v2: [Object.assign({}, A1, { qty: 12 }), B2, SC], v1: [Object.assign({}, A1, { qty: 10 }), B2, SC] })
    const out = call('setStock', Object.assign({ absolute: 6, expected_before: 10 }, A1_STOCK))
    eq(out.ok && out.ok.after, 6, JSON.stringify(out))
  })

  check('a phone that sends no expected_before can still set an exact number', () => {
    setup()
    eq(call('setStock', Object.assign({ absolute: 25 }, A1_STOCK)).ok.after, 25)
  })

  check('absolute: null is no absolute at all, not "set to zero"', () => {
    setup()
    const out = call('setStock', Object.assign({ delta: 2, absolute: null }, A1_STOCK))
    eq(out.ok && out.ok.after, 12, JSON.stringify(out))
    eq(tt.writes.length, 1)
  })

  check('a repeated request key writes once, and answers with the first result', () => {
    setup()
    const first = call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-1' }, A1_STOCK))
    const again = call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-1' }, A1_STOCK))
    eq(first.ok.after, 15)
    eq(again.ok && again.ok.after, 15, JSON.stringify(again))
    eq(again.ok.deduplicated, true)
    eq(tt.writes.length, 1, 'TikTok was written ' + tt.writes.length + ' times')
    eq(qtyOf('9001'), 15)
    // A new tap is a new key, and is written.
    eq(call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-2' }, A1_STOCK)).ok.after, 20)
  })

  check('a repeat of a write TikTok took but never confirmed is refused, not resent', () => {
    // TikTok accepted the write and then reported something else, so the first
    // attempt failed AFTER the write went out. Its repeat must not write again.
    setup({ onInventory: (body) => { each(body, (x) => { x.qty = 99 }); return { code: 0, data: {} } } })
    const first = call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-x' }, A1_STOCK))
    eq(first.code, 'TS-STK-07', first.message)
    const again = call('setStock', Object.assign({ delta: 5, idempotency_key: 'tap-x' }, A1_STOCK))
    eq(again.code, 'TS-STK-13', again.message)
    eq(tt.writes.length, 1)
  })

  check('the new figure goes on the listed row, never on a removed one with the same identifier', () => {
    const removedFirst = [
      ours({ sku_id: 'gone', identifier: 'A1', tiktok_sku_id: '8001', status: 'removed', stock: 2 }),
      ours({ sku_id: 'here', identifier: 'A1', tiktok_sku_id: '9001', stock: 10 }),
    ]
    setup({ rows: removedFirst })
    call('setStock', Object.assign({ delta: 5 }, A1_STOCK))
    eq([cell(0, 'stock'), cell(1, 'stock')], [2, 15])
    // An older row with no TikTok id, addressed by identifier alone: still the
    // listed one, by its status.
    setup({ rows: [removedFirst[0], ours({ sku_id: 'here', identifier: 'A1', tiktok_sku_id: '', stock: 10 })] })
    call('setStock', { listing_id: 'P1', identifier: 'A1', delta: 1 })
    eq([cell(0, 'stock'), cell(1, 'stock')], [2, 11])
  })

  check('a variation TikTok does not return is not blamed on review', () => {
    // The read includes variations under review now, so "wait for it to go
    // live" sent people waiting for something that would never change.
    let message = ''
    try { gs.skuForStock_({ skus: [] }, 'B9', '') } catch (e) { message = e.message; eq(gs.codeOf_(e), 'TS-STK-02') }
    eq(/under review is not returned|wait for it to go live/.test(message), false, message)
  })

  // ── what the listing screen is told ─────────────────────────────────────

  check('a Seller Center variation with no seller_sku that is live reads as live, with its stock', () => {
    // Brien, 24 Oct: "120*60 Random Do Not" read Reviewing and 0 left while it
    // was live and selling. Matched on seller_sku alone, it never matched.
    setup()
    const out = call('listingState', { listing_id: 'P1' })
    const sc = out.ok.variants.find((v) => v.tiktok_sku_id === '9003')
    eq([sc.state, sc.buyable, sc.on_tiktok, sc.stock_available], ['live', true, true, 4], JSON.stringify(sc))
  })

  check('one still only in the copy under review reads as reviewing', () => {
    setup({ v1: [A1, B2] })
    const out = call('listingState', { listing_id: 'P1' })
    const sc = out.ok.variants.find((v) => v.tiktok_sku_id === '9003')
    eq([sc.state, sc.buyable, sc.stock_available], ['reviewing', false, null])
  })

  check('a row of ours whose seller_sku was cleared in Seller Center is drawn once, as ours, live', () => {
    const cleared = Object.assign({}, A1, { seller: '' })
    setup({ v2: [cleared, B2, SC] })
    const out = call('listingState', { listing_id: 'P1' })
    const a1 = out.ok.variants.filter((v) => v.tiktok_sku_id === '9001')
    eq(a1.length, 1, JSON.stringify(a1))
    eq([a1[0].external, a1[0].identifier, a1[0].state, a1[0].stock_available], [false, 'A1', 'live', 10])
  })

  check('a SKU given an identifier of ours in Seller Center is still drawn, as an external', () => {
    // 9001 renamed away from A1, and another SKU given seller_sku A1. Before,
    // that SKU was hidden by A1's identifier while A1 drew 9001: on TikTok,
    // buyable, and nowhere in the app.
    const renamed = Object.assign({}, A1, { seller: 'A1-old' })
    const taker = { id: '9050', seller: 'A1', price: '5.00', qty: 3 }
    setup({ v2: [renamed, taker, B2, SC] })
    const out = call('listingState', { listing_id: 'P1' })
    const ids = out.ok.variants.filter((v) => !v.removed && v.on_tiktok).map((v) => v.tiktok_sku_id).sort()
    eq(ids, ['9001', '9002', '9003', '9050'])
    eq(out.ok.variants.find((v) => v.tiktok_sku_id === '9050').external, true)
  })

  check('one SKU is never drawn on two rows', () => {
    // B2's SKU deleted in Seller Center and A1's seller_sku "corrected" to B2:
    // A1 is 9001 by id, and B2 must not claim 9001 by seller_sku too.
    const corrected = Object.assign({}, A1, { seller: 'B2' })
    setup({ v2: [corrected, SC] })
    const out = call('listingState', { listing_id: 'P1' })
    const drawn9001 = out.ok.variants.filter((v) => !v.removed && v.on_tiktok && v.tiktok_sku_id === '9001')
    eq(drawn9001.length, 1, JSON.stringify(drawn9001))
    eq(drawn9001[0].identifier, 'A1')
  })

  check('two older rows sharing one id each show their own variation, and nothing is written', () => {
    // x "B74 red" and y "B74 blue" both hold 7402, filled by an older build
    // from the newest B74 — blue's. Each line must show its own stock, and a
    // stock tap or Remove on a line must reach that line's SKU.
    const red = { id: '7401', seller: 'B74', name: 'B74 red', price: '10.00', qty: 3 }
    const blue = { id: '7402', seller: 'B74', name: 'B74 blue', price: '20.00', qty: 6 }
    setup({
      v2: [A1, red, blue],
      rows: [
        ROWS[0],
        ours({ sku_id: 'x', identifier: 'B74', tiktok_sku_id: '7402', variant: 'B74 red', confirmed_at: '2026-10-01T00:00:00Z' }),
        ours({ sku_id: 'y', identifier: 'B74', tiktok_sku_id: '7402', variant: 'B74 blue', confirmed_at: '2026-10-01T00:00:00Z' }),
      ],
    })
    const b74 = () => JSON.stringify(skuRows.slice(1))
    const before = b74()
    const out = call('listingState', { listing_id: 'P1' })
    const line = (name) => out.ok.variants.find((v) => v.variant === name)
    eq([line('B74 red').tiktok_sku_id, line('B74 red').stock_available], ['7401', 3])
    eq([line('B74 blue').tiktok_sku_id, line('B74 blue').stock_available], ['7402', 6])
    eq(b74(), before, 'nothing written back to either B74 row')
  })

  check('with one id on two rows, stock, price and Remove on a line reach that line\'s SKU and row', () => {
    // X "B74 4 tier" and Y "B74 Whirl" both hold 100 — X's own SKU, copied to
    // Y by an older build. Each line must show its own SKU, and what is done
    // on Y must reach 200 on TikTok AND be recorded on Y, never on X.
    const tier = { id: '100', seller: 'B74', name: 'B74 4 tier', price: '10.00', qty: 7 }
    const whirl = { id: '200', seller: 'B74', name: 'B74 Whirl', price: '20.00', qty: 2 }
    ;[[A1, whirl, tier], [A1, tier, whirl]].forEach((v2) => {
      setup({
        v2,
        rows: [
          ROWS[0],
          ours({ sku_id: 'X', identifier: 'B74', tiktok_sku_id: '100', variant: 'B74 4 tier', price: '10.00', stock: 7,
            confirmed_at: '2026-10-01T00:00:00Z' }),
          ours({ sku_id: 'Y', identifier: 'B74', tiktok_sku_id: '100', variant: 'B74 Whirl', price: '20.00', stock: 2,
            confirmed_at: '2026-10-01T00:00:00Z' }),
        ],
      })
      const order = v2.map((x) => x.id).join()
      const out = call('listingState', { listing_id: 'P1' })
      const line = (name) => out.ok.variants.find((v) => v.variant === name)
      eq([line('B74 4 tier').tiktok_sku_id, line('B74 4 tier').stock_available], ['100', 7], order)
      eq([line('B74 Whirl').tiktok_sku_id, line('B74 Whirl').stock_available], ['200', 2], order)

      const sent = call('setStock', { listing_id: 'P1', identifier: 'B74', tiktok_sku_id: '200', absolute: 5, expected_before: 2 })
      eq(sent.ok && sent.ok.after, 5, JSON.stringify(sent))
      eq([qtyOf('100'), qtyOf('200')], [7, 5], order)
      eq([cell(1, 'stock'), cell(2, 'stock')], [7, 5], 'stock recorded on Y, ' + order)

      const priced = call('setPrice', { listing_id: 'P1', identifier: 'B74', tiktok_sku_id: '200', price: '18.00', expected_before: '20.00' })
      eq(Boolean(priced.ok), true, JSON.stringify(priced))
      eq([cell(1, 'price'), cell(2, 'price')], ['10.00', '18.00'], 'price recorded on Y, ' + order)

      const removed = call('removeVariation', { listing_id: 'P1', tiktok_sku_id: '200' })
      eq(Boolean(removed.ok), true, JSON.stringify(removed))
      const edit = tt.writes.filter((w) => w.path.endsWith('/partial_edit')).pop()
      eq(edit.body.skus.map((x) => x.id).filter(Boolean).sort(), ['100', '9001'], order)
      eq([cell(1, 'status'), cell(2, 'status')], ['pushed', 'removed'], 'Y marked removed, X still listed, ' + order)
    })
  })

  check('a variation restored straight after its removal reads as in review, and its line acts on the restored SKU', () => {
    // Under review: the restored B2 (new id 9102). Live, until review passes:
    // the old B2 (9002). The line used to show 9002 as live and carry its id,
    // so Stock and Remove were refused and a price change went to the SKU
    // being replaced, and was lost when review passed.
    const restored = { id: '9102', seller: 'B2', price: '20.00', qty: 5 }
    setup({
      v2: [A1, restored, SC], v1: [A1, B2, SC],
      rows: [ROWS[0],
        ours({ sku_id: 'old', identifier: 'B2', tiktok_sku_id: '9002', price: '20.00', stock: 5, variant: 'B2 item', status: 'removed' }),
        ours({ sku_id: 's2', identifier: 'B2', tiktok_sku_id: '9102', price: '20.00', stock: 5, variant: 'B2 item' })],
    })
    const out = call('listingState', { listing_id: 'P1' })
    const b2 = out.ok.variants.filter((v) => v.identifier === 'B2' && !v.removed)
    eq(b2.map((v) => [v.state, v.tiktok_sku_id, v.stock_available]), [['reviewing', '9102', null]])
    const price = call('setPrice', { listing_id: 'P1', identifier: 'B2', tiktok_sku_id: '9102', price: '18.00', expected_before: '20.00' })
    eq(price.code, 'TS-PRC-06', 'refused before anything is sent, not sent to 9002')
    eq(tt.writes.length, 0)
    const removed = call('removeVariation', { listing_id: 'P1', tiktok_sku_id: '9102' })
    eq(Boolean(removed.ok), true, JSON.stringify(removed))
    eq([cell(1, 'status'), cell(2, 'status')], ['removed', 'removed'])
  })

  check('a variation deleted in Seller Center goes to Removed at once, though the live copy still has it in review', () => {
    // Drawn from the copy being replaced, its line showed Live with buttons
    // that could only fail: Stock and Remove refused, a price change recorded
    // nowhere.
    setup({ v2: [A1, SC], v1: [A1, B2, SC],
      rows: [ROWS[0], ours({ sku_id: 's2', identifier: 'B2', tiktok_sku_id: '9002', price: '20.00', stock: 5, variant: 'B2 item',
        confirmed_at: '2026-08-01T00:00:00Z' })] })
    const out = call('listingState', { listing_id: 'P1' })
    eq(out.ok.variants.filter((v) => v.identifier === 'B2' && !v.removed).length, 0)
    eq(cell(1, 'status'), 'removed')
    eq(logRows.filter((r) => /TS-PRD-31/.test(JSON.stringify(r))).length, 0)
  })

  check('a rename still in review never draws one SKU twice, and its actions are recorded where it is drawn', () => {
    // A row with no id; its SKU's seller_sku changed in Seller Center and a
    // rename of it still in review, so only the live copy carries our name.
    // Paired in each copy separately, 9001 was drawn as ours from the live
    // copy and again as an external from the copy under review.
    const mug = { id: '9001', seller: 'A1-L', price: '12.90', qty: 7 }
    setup({
      v2: [Object.assign({ name: 'A1 Blue Mug XL' }, mug), B2], v1: [Object.assign({ name: 'A1 Blue Mug' }, mug), B2],
      rows: [ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '', variant: 'A1 Blue Mug', price: '12.90', stock: 7,
        confirmed_at: new Date().toISOString() }), ROWS[1]],
    })
    const out = call('listingState', { listing_id: 'P1' })
    const drawn = out.ok.variants.filter((v) => !v.removed && v.on_tiktok && v.tiktok_sku_id === '9001')
    eq(drawn.length, 1, JSON.stringify(drawn))
    eq(logRows.filter((r) => /TS-PRD-31/.test(JSON.stringify(r))).length, 0)
    // Every action on that line is recorded on the same row: here, none.
    const before = JSON.stringify(skuRows)
    eq(Boolean(call('setStock', { listing_id: 'P1', identifier: '', tiktok_sku_id: '9001', absolute: 5, expected_before: 7 }).ok), true)
    eq(Boolean(call('setPrice', { listing_id: 'P1', identifier: '', tiktok_sku_id: '9001', price: '11.00', expected_before: '12.90' }).ok), true)
    eq(JSON.stringify(skuRows), before, 'neither recorded on s1')
  })

  check('a row paired by its name in the copy under review shows that SKU live, whatever the live copy calls it', () => {
    // 9001 named back to "A1 Tea Cup" in Seller Center, in review; the live
    // copy still says "Tea Cup (promo)". s1's id is stale. It is 9001 by its
    // name, and 9001 is on sale: live, 7 left — not "Reviewing" with no stock.
    const cup = { id: '9001', seller: 'A1', price: '12.00', qty: 7 }
    setup({
      v2: [Object.assign({ name: 'A1 Tea Cup' }, cup), B2], v1: [Object.assign({ name: 'Tea Cup (promo)' }, cup), B2],
      rows: [ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '8801', variant: 'A1 Tea Cup', price: '10.00',
        confirmed_at: '2026-10-01T00:00:00Z' }), ROWS[1]],
    })
    const out = call('listingState', { listing_id: 'P1' })
    const a1 = out.ok.variants.filter((v) => !v.removed && v.identifier === 'A1')
    eq(a1.map((v) => [v.state, v.tiktok_sku_id, v.stock_available, v.price, v.external]), [['live', '9001', 7, '12.00', false]])
  })

  check('a price change on an external line is never recorded on a removed row', () => {
    const mug = { id: '9001', seller: 'A1-L', price: '12.90', qty: 7 }
    setup({
      v2: [Object.assign({ name: 'A1 Blue Mug XL' }, mug), B2], v1: [Object.assign({ name: 'A1 Blue Mug' }, mug), B2],
      rows: [ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '', variant: 'A1 Blue Mug', price: '10.00',
        status: 'removed' }), ROWS[1]],
    })
    eq(Boolean(call('setPrice', { listing_id: 'P1', identifier: '', tiktok_sku_id: '9001', price: '11.00', expected_before: '12.90' }).ok), true)
    eq([cell(0, 'status'), cell(0, 'price')], ['removed', '10.00'])
  })

  check('a second record of one variation is not drawn as a line stuck on Pending', () => {
    // An older restore made a second B74 row, and the live build brought the
    // first back from Removed and filled its id: two listed rows, one name,
    // one id. One line is that SKU; the other read "Pending" for good, under
    // the same id. And with the SKU renamed in Seller Center, both did.
    // Confirmed well before this harness's clock, so past the grace period.
    const twin = (sku_id) => ours({ sku_id, identifier: 'B74', tiktok_sku_id: '7400', variant: 'B74 4 tier',
      price: '10.00', stock: 7, confirmed_at: '2026-08-01T00:00:00Z' })
    ;[['B74 4 tier', false], ['B74 renamed', true]].forEach(([name, external]) => {
      setup({ v2: [A1, { id: '7400', seller: 'B74', name, price: '10.00', qty: 7 }], rows: [ROWS[0], twin('t1'), twin('t2')] })
      const before = JSON.stringify(skuRows.slice(1))
      const out = call('listingState', { listing_id: 'P1' })
      const lines = out.ok.variants.filter((v) => !v.removed)
      eq(lines.filter((v) => v.tiktok_sku_id === '7400').map((v) => [v.state, v.external, v.stock_available]),
        [['live', external, 7]], name)
      eq(lines.filter((v) => v.state !== 'live').length, 0, name + ': nothing left pending')
      eq(JSON.stringify(skuRows.slice(1)), before, name + ': nothing written to either B74 row')
      eq(logRows.filter((r) => /TS-PRD-31/.test(JSON.stringify(r))).length, 0, name)
    })
  })

  check('no line carries an id another line shows', () => {
    // x holds 7402, which TikTok names "B74 blue", y's. x was never seen,
    // so it is not marked removed; drawn, it read "Pending" under y's id.
    setup({ v2: [A1, { id: '7402', seller: 'B74', name: 'B74 blue', price: '20.00', qty: 6 }],
      rows: [ROWS[0],
        ours({ sku_id: 'x', identifier: 'B74', tiktok_sku_id: '7402', variant: 'B74 red' }),
        ours({ sku_id: 'y', identifier: 'B74', tiktok_sku_id: '7402', variant: 'B74 blue', confirmed_at: '2026-08-01T00:00:00Z' })] })
    const out = call('listingState', { listing_id: 'P1' })
    const carrying = out.ok.variants.filter((v) => !v.removed && v.tiktok_sku_id === '7402')
    eq(carrying.map((v) => [v.variant, v.state]), [['B74 blue', 'live']])
  })

  check('two rows sharing an id: a Seller Center deletion or rename of either leaves each SKU on one line', () => {
    const red = { id: '7401', seller: 'B74', name: 'B74 red', price: '10.00', qty: 3 }
    const blue = { id: '7402', seller: 'B74', name: 'B74 blue', price: '20.00', qty: 6 }
    const rows = () => [ROWS[0],
      // Confirmed well before this harness's clock, so past the grace period.
      ours({ sku_id: 'x', identifier: 'B74', tiktok_sku_id: '7402', variant: 'B74 red', confirmed_at: '2026-08-01T00:00:00Z' }),
      ours({ sku_id: 'y', identifier: 'B74', tiktok_sku_id: '7402', variant: 'B74 blue', confirmed_at: '2026-08-01T00:00:00Z' })]
    const lines = () => call('listingState', { listing_id: 'P1' }).ok.variants.filter((v) => !v.removed)
    const seen = (ls) => ls.map((v) => [v.variant, v.state, v.tiktok_sku_id]).sort()
    // Blue renamed to navy, the rename in review: each SKU once, as ours.
    setup({ v2: [A1, red, Object.assign({}, blue, { name: 'B74 navy' })], v1: [A1, red, blue], rows: rows() })
    eq(seen(lines()), [['A1 item', 'live', '9001'], ['B74 blue', 'live', '7402'], ['B74 red', 'live', '7401']])
    eq(logRows.filter((r) => /TS-PRD-31/.test(JSON.stringify(r))).length, 0)
    // Red deleted in Seller Center, review passed: x goes to Removed, y stays.
    setup({ v2: [A1, blue], rows: rows() })
    eq(seen(lines()), [['A1 item', 'live', '9001'], ['B74 blue', 'live', '7402']])
    eq([cell(1, 'status'), cell(2, 'status')], ['removed', 'pushed'])
  })

  check('a SKU of ours already in the read under a changed seller_sku is not carried a second time', () => {
    const fresh = ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '9001', price: '12.90', stock: 10,
      pushed_at: new Date().toISOString(), confirmed_at: '' })
    setup({ rows: [fresh] })
    eq(gs.pendingToCarry_('P1', { skus: [] }).length, 1, 'not in the read, still under review: carried')
    eq(gs.pendingToCarry_('P1', { skus: [{ id: '9001', sellerSku: '' }] }).length, 0, 'in the read by id: not carried')
  })

  // ── price ──────────────────────────────────────────────────────────────

  check('validatePrice_ agrees with validatePrice case for case', () => {
    if (typeof gs.validatePrice_ !== 'function') throw new Error('validatePrice_ does not exist')
    PRICE_CASES.forEach(([input, want]) => eq(gs.validatePrice_(input), want, JSON.stringify(input)))
  })

  check('a push is held to the same price rules, before anything is sent', () => {
    setup()
    ;['10000.01', '18.905'].forEach((price) => {
      let code = ''
      try {
        gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A9', variant_name: 'Blue', price,
          stock: 3, tiktok_image_uri: 'img', idempotency_key: 'k-' + price }, user)
      } catch (e) { code = gs.codeOf_(e) }
      eq(code, 'TS-PRD-21', price)
    })
    eq(tt.writes.length, 0)
  })

  check('a price change sends one SKU to Update Price, confirms it live, and records it', () => {
    setup()
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.9', expected_before: '12.90' })
    eq(out.ok, { identifier: 'A1', tiktok_sku_id: '9001', before: '12.90', after: '9.90', requested: '9.90',
      pending_price: false, currency: 'SGD' })
    eq(tt.writes.length, 1)
    eq(tt.writes[0].path, '/product/202309/products/P1/prices/update')
    // Both versions read before, and both again after: the write is confirmed by a read.
    eq(tt.reads, 4)
    eq(cell(0, 'price'), '9.90')
    eq(cell(1, 'price'), '20.00')
    const line = logRows.find((r) => r[2] === 'set_price')
    eq(line && [line[1], line[3], line[4], line[5]], ['Brien', 'P1', 'A1: 12.90 -> 9.90 SGD', 'ok'])
  })

  check('the payload is exactly one SKU and its price, never a partial edit or stock', () => {
    setup()
    call('setPrice', { listing_id: 'P1', identifier: 'B2', tiktok_sku_id: '9002', price: '12.9', expected_before: '20.00' })
    eq(tt.writes.map((w) => w.path), ['/product/202309/products/P1/prices/update'])
    eq(tt.writes[0].body, { skus: [{ id: '9002', price: { amount: '12.90', currency: 'SGD' } }] })
  })

  check('a Seller Center variation is repriced by TikTok id, with no row of ours to touch', () => {
    setup()
    const before = JSON.stringify(skuRows)
    const out = call('setPrice', { listing_id: 'P1', identifier: '', tiktok_sku_id: '9003', price: '8', expected_before: '7.50' })
    eq(out.ok && out.ok.after, '8.00', JSON.stringify(out))
    eq(JSON.stringify(skuRows), before)
  })

  ;[12052038, 12019045].forEach((code) => {
    check('a price held by a promotion says so, keeping TikTok ' + code, () => {
      setup({ onPrice: () => ({ code, message: code === 12052038 ? 'Product price locked due to ongoing promotion.' : 'price is locked' }) })
      const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
      eq(out.code, 'TS-PRC-08', out.message)
      eq(/locked by a promotion running in Seller Center/.test(out.message || ''), true, out.message)
      eq((out.message || '').indexOf('(TikTok ' + code + ')') > 0, true, out.message)
      eq(cell(0, 'price'), '12.90')
    })
  })

  check('a live price that did not change is reported, and not sent again', () => {
    setup({ onPrice: () => ({ code: 0, data: {} }) })
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.code, 'TS-PRC-11', out.message)
    eq(tt.writes.length, 1)
    eq(cell(0, 'price'), '12.90')
  })

  check('a live price that shows a moment late is looked at again, not called a failure', () => {
    setup({ onPrice: (body) => {
      const sent = body.skus[0]
      const x = tt.v1.skus.find((k) => k.id === sent.id)
      const was = x.price
      const at = tt.reads
      // The first read back (both copies, reads at+1 and at+2) still shows the
      // old live price; the second look does not.
      Object.defineProperty(x, 'price', { configurable: true, get: () => (tt.reads > at + 2 ? sent.price.amount : was) })
      tt.v2.skus.find((k) => k.id === sent.id).price = sent.price.amount
      return { code: 0, data: {} }
    } })
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.ok && out.ok.after, '9.90', JSON.stringify(out))
    eq(tt.writes.length, 1)
    eq(tt.reads, 6)
  })

  check('a copy under review still showing the old price is flagged and logged, not failed', () => {
    setup({ onPrice: priceLiveOnly })
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.ok && [out.ok.after, out.ok.pending_price], ['9.90', true], JSON.stringify(out))
    eq(logRows.some((r) => r[5] === 'warn' && String(r[4]).indexOf('[TS-PRC-12]') === 0), true)
    eq(tt.writes.length, 1)
  })

  check('a price changed since the phone looked is refused, and nothing is sent', () => {
    setup({ v2: [Object.assign({}, A1, { price: '11.50' }), B2, SC] })
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.code, 'TS-PRC-07', out.message)
    eq(tt.writes.length, 0)
  })

  check('asking for the price it already has sends nothing', () => {
    setup()
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '12.9', expected_before: '12.90' })
    eq(out.ok && [out.ok.unchanged, out.ok.after], [true, '12.90'], JSON.stringify(out))
    eq(tt.writes.length, 0)
  })

  check('a variation still in review has no live price to change', () => {
    setup({ v1: [B2, SC] })
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.code, 'TS-PRC-06', out.message)
    eq(tt.writes.length, 0)
  })

  check('a listing with nothing live refuses before sending', () => {
    setup({ v1: null })
    const out = call('setPrice', { listing_id: 'P1', identifier: 'A1', tiktok_sku_id: '9001', price: '9.90', expected_before: '12.90' })
    eq(out.code, 'TS-PRC-05', out.message)
    eq(tt.writes.length, 0)
  })

  check('setPrice is a write on both sides, and every backend write is a client write', () => {
    const between = (text, open, close) => text.slice(text.indexOf(open), text.indexOf(close, text.indexOf(open)))
    const backend = (between(fs.readFileSync(path.join(DIR, 'Api.gs'), 'utf8'), 'var WRITE_ACTIONS = {', '};')
      .replace(/\/\/.*$/gm, '').match(/\b([A-Za-z]+):\s*1/g) || []).map((x) => x.split(':')[0])
    const client = (between(fs.readFileSync(path.join(DIR, '..', 'src', 'lib', 'script-api.ts'), 'utf8'),
      'const WRITE_ACTIONS = new Set([', '])').replace(/\/\/.*$/gm, '').match(/'([A-Za-z]+)'/g) || [])
      .map((x) => x.slice(1, -1))
    eq(backend.indexOf('setPrice') >= 0, true, 'Api.gs: ' + backend.join(', '))
    eq(backend.filter((a) => client.indexOf(a) < 0), [], 'missing from script-api.ts')
  })

  // ── cost after listing (Brien, 6 Dec) ───────────────────────────────
  //
  // "Allow us to edit the cost on the app even after we list ... if you wanna
  // be careful we can log it." Ours only: never a TikTok read or write.

  const E12 = { id: '9012', seller: 'E12', price: '15.00', qty: 3 }
  const costRows = () => [
    ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '9001', price: '12.90', stock: 10, variant: 'A1 item', cost: '2', cost_currency: 'SGD' }),
    ours({ sku_id: 's2', identifier: 'B2', tiktok_sku_id: '9002', price: '20.00', stock: 5, variant: 'B2 item' }),
    ours({ sku_id: 's3', identifier: 'E12', tiktok_sku_id: '9012', price: '15.00', stock: 3, variant: 'E12 item', cost: 4.2, cost_currency: 'SGD' }),
  ]
  const costSetup = (rows) => setup({ v2: [A1, B2, SC, E12], rows: rows || costRows() })
  const E12_COST = { listing_id: 'P1', identifier: 'E12', tiktok_sku_id: '9012' }
  const costLog = () => logRows.filter((r) => r[2] === 'set_cost').map((r) => [r[1], r[3], r[4], r[5]])

  check('setCost corrects a cost, logs who and old -> new with currency, and never touches TikTok', () => {
    costSetup()
    const out = call('setCost', Object.assign({ cost: '5.10', cost_currency: 'SGD', expected_before: '4.20', expected_currency: 'SGD' }, E12_COST))
    eq(out.ok, { identifier: 'E12', before_cost: '4.2', before_currency: 'SGD', cost: '5.10', cost_currency: 'SGD' }, JSON.stringify(out))
    eq([cell(2, 'cost'), cell(2, 'cost_currency')], ['5.10', 'SGD'])
    eq([cell(0, 'cost'), cell(1, 'cost')], ['2', ''], 'no other variation touched')
    eq(costLog(), [['Brien', 'P1', 'E12 cost: S$4.20 -> S$5.10', 'ok']])
    eq([tt.reads, tt.writes.length], [0, 0], 'no TikTok read, no TikTok write')
  })

  check('setCost sets a cost nobody knew at listing, and clears one', () => {
    costSetup()
    const set = call('setCost', { listing_id: 'P1', identifier: 'B2', cost: '3', cost_currency: 'usd', expected_before: '', expected_currency: '' })
    eq(set.ok && [set.ok.cost, set.ok.cost_currency, set.ok.before_cost], ['3', 'USD', ''], JSON.stringify(set))
    eq([cell(1, 'cost'), cell(1, 'cost_currency')], ['3', 'USD'])
    const cleared = call('setCost', Object.assign({ cost: '', cost_currency: 'SGD', expected_before: '4.2', expected_currency: 'SGD' }, E12_COST))
    eq(cleared.ok && [cleared.ok.cost, cleared.ok.cost_currency], ['', ''], JSON.stringify(cleared))
    eq([cell(2, 'cost'), cell(2, 'cost_currency')], ['', ''])
    eq(costLog().map((l) => l[2]), ['B2 cost: (none) -> US$3.00', 'E12 cost: S$4.20 -> (none)'])
  })

  check('setCost is absolute and idempotent: the same request twice is one change and one Log line', () => {
    costSetup()
    const body = Object.assign({ cost: '5.1', cost_currency: 'SGD', expected_before: '4.20', expected_currency: 'SGD' }, E12_COST)
    eq(Boolean(call('setCost', body).ok), true)
    // The retry carries the old expected_before; it is answered, not refused.
    const again = call('setCost', body)
    eq(again.ok && again.ok.unchanged, true, JSON.stringify(again))
    // Written differently, still the same cost.
    eq(call('setCost', Object.assign({}, body, { cost: '5.10' })).ok.unchanged, true)
    eq(costLog().length, 1)
    eq(cell(2, 'cost'), '5.1')
  })

  check('setCost from a stale screen is refused and nothing is written; without one it is written', () => {
    costSetup()
    // Another phone already made it 4.80; this one still showed 4.20.
    skuRows[2][HEAD.indexOf('cost')] = '4.80'
    gs.invalidateRead_(); cacheState.store = {}
    const out = call('setCost', Object.assign({ cost: '5.10', cost_currency: 'SGD', expected_before: '4.20', expected_currency: 'SGD' }, E12_COST))
    eq(out.code, 'TS-CST-04', out.message)
    eq(/now S\$4\.80, not the S\$4\.20 shown/.test(out.message), true, out.message)
    eq(cell(2, 'cost'), '4.80')
    eq(costLog(), [])
    // A currency the phone did not show is a different cost, too.
    eq(call('setCost', Object.assign({ cost: '5.10', cost_currency: 'SGD', expected_before: '4.80', expected_currency: 'USD' }, E12_COST)).code, 'TS-CST-04')
    const unchecked = call('setCost', Object.assign({ cost: '5.10', cost_currency: 'SGD' }, E12_COST))
    eq(unchecked.ok && unchecked.ok.cost, '5.10', JSON.stringify(unchecked))
  })

  check('setCost holds the listing rules: not negative, two places, at most 100,000, SGD or USD', () => {
    costSetup()
    const before = JSON.stringify(skuRows)
    ;[['-1', 'SGD'], ['4.205', 'SGD'], ['100000.01', 'SGD'], ['abc', 'SGD'], ['1,500', 'SGD'], ['5', 'EUR']].forEach(([cost, cur]) => {
      const out = call('setCost', Object.assign({ cost, cost_currency: cur }, E12_COST))
      eq(out.code, 'TS-CST-02', cost + ' ' + cur + ': ' + out.message)
    })
    eq(JSON.stringify(skuRows), before)
    eq(costLog(), [])
    // The same words as the listing's own check.
    eq(call('setCost', Object.assign({ cost: '4.205' }, E12_COST)).message,
      'Cost not saved: ' + gs.validateCost_('4.205') + ' Nothing was changed.')
    eq(call('setCost', Object.assign({ cost: '0', cost_currency: 'SGD' }, E12_COST)).ok.cost, '0', 'zero is a cost')
    eq(call('setCost', Object.assign({ cost: '100000', cost_currency: 'USD' }, E12_COST)).ok.cost, '100000')
  })

  check('setCost refuses a Seller Center variation, a removed one, and a request naming none', () => {
    costSetup(costRows().concat([ours({ sku_id: 's9', identifier: 'R7', tiktok_sku_id: '9077', status: 'removed', cost: '1' })]))
    const before = JSON.stringify(skuRows)
    eq(call('setCost', { listing_id: 'P1', identifier: '', tiktok_sku_id: '9003', cost: '1', cost_currency: 'SGD' }).code, 'TS-CST-03')
    eq(call('setCost', { listing_id: 'P1', identifier: 'R7', cost: '2', cost_currency: 'SGD' }).code, 'TS-CST-03')
    eq(call('setCost', { listing_id: 'P1', cost: '2' }).code, 'TS-CST-01')
    eq(call('setCost', { identifier: 'E12', cost: '2' }).code, 'TS-CST-01')
    eq(call('setCost', { listing_id: 'P1', identifier: 'E12' }).code, 'TS-CST-01', 'no cost at all is not a clear')
    eq(JSON.stringify(skuRows), before)
  })

  check('setCost by TikTok id alone finds our identifier', () => {
    costSetup()
    const out = call('setCost', { listing_id: 'P1', identifier: '', tiktok_sku_id: '9012', cost: '6', cost_currency: 'SGD' })
    eq(out.ok && out.ok.identifier, 'E12', JSON.stringify(out))
    eq(cell(2, 'cost'), '6')
  })

  check('setCost writes every listed row of the identifier, and leaves a removed one as it was', () => {
    // An older build could leave two listed rows on one identifier; Orders
    // reads one of them (costIndex_), so both must move.
    costSetup(costRows().concat([
      ours({ sku_id: 's4', identifier: 'E12', tiktok_sku_id: '9012', status: 'pushed', cost: '4.2', cost_currency: 'SGD', created_at: '2026-12-01T00:00:00Z' }),
      ours({ sku_id: 's5', identifier: 'E12', tiktok_sku_id: '8012', status: 'removed', cost: '9', cost_currency: 'USD' }),
    ]))
    call('setCost', Object.assign({ cost: '5', cost_currency: 'USD' }, E12_COST))
    eq([cell(2, 'cost'), cell(3, 'cost'), cell(4, 'cost')], ['5', '5', '9'])
    eq([cell(2, 'cost_currency'), cell(3, 'cost_currency'), cell(4, 'cost_currency')], ['USD', 'USD', 'USD'])
    eq(costLog(), [['Brien', 'P1', 'E12 cost: S$4.20 -> US$5.00', 'ok']])
  })

  check('setCost: duplicate listed rows with different costs; the sheet drawn from either row can save', () => {
    // The listing read sends each row's own cost, so the phone can show the
    // older row's 4.20 while Orders reads the newer row's 3. Checked against
    // the newer one alone, that row's sheet was refused for good (TS-CST-04).
    costSetup(costRows().concat([
      ours({ sku_id: 's4', identifier: 'E12', tiktok_sku_id: '9012', status: 'pushed', cost: '3', cost_currency: 'SGD', created_at: '2026-12-01T00:00:00Z' }),
    ]))
    const fromOld = call('setCost', Object.assign({ cost: '5', cost_currency: 'SGD', expected_before: '4.2', expected_currency: 'SGD' }, E12_COST))
    eq(fromOld.ok && fromOld.ok.before_cost, '3', JSON.stringify(fromOld))
    eq([cell(2, 'cost'), cell(3, 'cost')], ['5', '5'])
    eq(costLog().map((l) => l[2]), ['E12 cost: S$3.00 -> S$5.00'])
    // A figure neither row holds is still a stale screen.
    eq(call('setCost', Object.assign({ cost: '6', cost_currency: 'SGD', expected_before: '4.2', expected_currency: 'SGD' }, E12_COST)).code, 'TS-CST-04')
  })

  check('setCost: a listed row with no sku_id that Orders does not read is warned about, not failed on, and a retry is unchanged', () => {
    costSetup(costRows().concat([
      ours({ sku_id: '', identifier: 'E12', tiktok_sku_id: '9012', status: 'pushed', cost: '4.2', cost_currency: 'SGD', created_at: '' }),
    ]))
    const body = Object.assign({ cost: '5', cost_currency: 'SGD', expected_before: '4.2', expected_currency: 'SGD' }, E12_COST)
    const first = call('setCost', body)
    eq(first.ok && first.ok.cost, '5', JSON.stringify(first))
    eq([cell(2, 'cost'), cell(3, 'cost')], ['5', '4.2'])
    eq(gs.costIndex_('P1').E12, { cost: 5, currency: 'SGD' }, 'Orders reads the corrected row')
    const again = call('setCost', body)
    eq(again.ok && again.ok.unchanged, true, JSON.stringify(again))
    eq(costLog(), [['Brien', 'P1', 'E12 cost: S$4.20 -> S$5.00', 'ok']], 'one line, no error lines')
    eq(logRows.some((r) => String(r[4]).indexOf('[TS-CST-07]') === 0), true, 'the unkeyed row is said')
  })

  check('setCost: when the row Orders reads has no sku_id, nothing is written and it says so', () => {
    costSetup(costRows().concat([
      ours({ sku_id: '', identifier: 'E12', tiktok_sku_id: '9012', status: 'pushed', cost: '3', cost_currency: 'SGD', created_at: '2026-12-01T00:00:00Z' }),
    ]))
    const before = JSON.stringify(skuRows)
    const out = call('setCost', Object.assign({ cost: '5', cost_currency: 'SGD' }, E12_COST))
    eq(out.code, 'TS-CST-06', out.message)
    eq(JSON.stringify(skuRows), before)
    eq(costLog(), [])
  })

  check('the listing read sends the cost currency upper-cased, as Orders reads it', () => {
    costSetup(costRows().map((r) => (r.identifier === 'E12' ? Object.assign({}, r, { cost_currency: ' usd ' }) : r)))
    const out = call('listingState', { listing_id: 'P1' })
    const e12 = out.ok.variants.find((v) => v.identifier === 'E12')
    eq([e12.cost, e12.cost_currency], ['4.2', 'USD'], JSON.stringify(e12))
  })

  check('a negative cost is refused as negative, in the listing rules and in setCost', () => {
    eq(gs.validateCost_('-1'), 'Cost cannot be negative.')
    eq(gs.validateCost_('- 2.50'), 'Cost cannot be negative.')
    costSetup()
    eq(call('setCost', Object.assign({ cost: '-1', cost_currency: 'SGD' }, E12_COST)).message,
      'Cost not saved: Cost cannot be negative. Nothing was changed.')
  })

  check('setCost: Orders and the export cost every order of the variation at the corrected cost, past ones too', () => {
    costSetup()
    // Two E12s sold BEFORE the correction: nothing is snapshotted per order,
    // so both are costed at whatever is on record when Orders is asked.
    const items = [
      { order_id: 'o1', listing_id: 'P1', seller_sku: 'E12', sale_price: '15', status: 'DELIVERED', quantity: 1 },
      { order_id: 'o2', listing_id: 'P1', seller_sku: '', sku_id: '9012', sale_price: '15', status: 'DELIVERED', quantity: 1 },
    ]
    // Built exactly as orderSummary_ builds it.
    const costed = () => {
      const listings = [{ listing_id: 'P1' }]
      gs.attachCostTotals_(listings, items, {}, (id) => {
        const rows = gs.listSkus_(id)
        return { costs: gs.costIndex_(id, rows), rows }
      })
      return listings[0].cost_total
    }
    eq(costed(), { amount: 8.4, currency: 'SGD', amounts: { SGD: 8.4 }, costed_units: 2, units: 2 })
    const version = gs.skuVersion_()
    call('setCost', Object.assign({ cost: '5.10', cost_currency: 'SGD' }, E12_COST))
    eq(gs.skuVersion_() > version, true, "the SKUs version moved, so the Orders summary's cache key did too")
    eq(costed(), { amount: 10.2, currency: 'SGD', amounts: { SGD: 10.2 }, costed_units: 2, units: 2 })
    eq(gs.costIndex_('P1').E12, { cost: 5.1, currency: 'SGD' }, "the export's per-variation cost")
    call('setCost', Object.assign({ cost: '', cost_currency: 'SGD' }, E12_COST))
    eq(costed(), { amount: 0, currency: 'SGD', amounts: {}, costed_units: 0, units: 2 }, 'cleared: sold, and said to be uncosted')
    eq(gs.costIndex_('P1').E12, undefined, 'cleared: the export cell is blank again')
  })

  check('setCost in CNY (Brien, 9 Dec): recorded as CNY, logged as CN¥, and Orders and the export keep it apart from SGD', () => {
    costSetup()
    const out = call('setCost', Object.assign({ cost: '21.84', cost_currency: 'cny', expected_before: '4.20', expected_currency: 'SGD' }, E12_COST))
    eq(out.ok, { identifier: 'E12', before_cost: '4.2', before_currency: 'SGD', cost: '21.84', cost_currency: 'CNY' }, JSON.stringify(out))
    eq([cell(2, 'cost'), cell(2, 'cost_currency')], ['21.84', 'CNY'])
    eq(costLog(), [['Brien', 'P1', 'E12 cost: S$4.20 -> CN\u00a521.84', 'ok']])
    // Read back the way every reader reads it: the phone's row, the export's index.
    eq(gs.costIndex_('P1').E12, { cost: 21.84, currency: 'CNY' })
    // The same figure in SGD is a different cost; the same in CNY is unchanged.
    eq(call('setCost', Object.assign({ cost: '21.84', cost_currency: 'CNY' }, E12_COST)).ok.unchanged, true)
    eq(call('setCost', Object.assign({ cost: '21.84', cost_currency: 'SGD', expected_before: '21.84', expected_currency: 'USD' }, E12_COST)).code, 'TS-CST-04',
      'CNY on record, USD shown: a stale screen')
    const items = [
      { order_id: 'o1', listing_id: 'P1', seller_sku: 'E12', sale_price: '15', status: 'DELIVERED', quantity: 1 },
      { order_id: 'o2', listing_id: 'P1', seller_sku: 'A1', sale_price: '13', status: 'DELIVERED', quantity: 1 },
    ]
    const listings = [{ listing_id: 'P1' }]
    gs.attachCostTotals_(listings, items, {}, (id) => {
      const rows = gs.listSkus_(id)
      return { costs: gs.costIndex_(id, rows), rows }
    })
    eq(listings[0].cost_total, { amount: 2, currency: 'mixed', amounts: { CNY: 21.84, SGD: 2 }, costed_units: 2, units: 2 },
      'A1 S$2 and E12 CN¥21.84: never added, CNY not counted as SGD')
  })

  check('setCost through doPost: a pending person is refused (403) and nothing is written; a lister may', () => {
    costSetup()
    const users = [
      ['ela@example.com', 'Ela', 'lister', '', '', '', ''],
      ['pat@example.com', 'Pat', 'pending', '', '', '', ''],
    ]
    const usersTab = {
      getLastRow: () => users.length + 1,
      getLastColumn: () => 7,
      getRange: (r, c, nr, nc) => ({
        getValues: () => users.slice(r - 2, r - 2 + (nr || 1)).map((x) => x.slice(c - 1, c - 1 + (nc || 1))),
        setValues() { return this }, setValue() {}, setFontWeight() { return this },
      }),
      appendRow: () => {},
    }
    gs.__setSheetImpl((name) => (name === 'Users' ? usersTab : tab(name)))
    for (const u of users) cacheState.store['seen:' + u[0]] = '1'
    const post = (email) => {
      const tok = gs.issueSession_({ email, name: email }).session_token
      return JSON.parse(gs.handle_({ parameter: { action: 'setCost' }, postData: { contents: JSON.stringify(
        Object.assign({ session_token: tok, cost: '7', cost_currency: 'SGD' }, E12_COST)) } }, 'POST').text)
    }
    const refused = post('pat@example.com')
    eq([refused._status, refused.code], [403, 'AWAITING_APPROVAL'])
    eq(cell(2, 'cost'), 4.2)
    const ok = post('ela@example.com')
    eq(ok.cost, '7', JSON.stringify(ok))
    eq(cell(2, 'cost'), '7')
    eq(costLog().map((l) => [l[0], l[2]]), [['Ela', 'E12 cost: S$4.20 -> S$7.00']])
  })

  check('setCost is a write on both sides, taken under the lock', () => {
    eq(gs.WRITE_ACTIONS.setCost, 1)
    const client = fs.readFileSync(path.join(DIR, '..', 'src', 'lib', 'script-api.ts'), 'utf8')
    eq(/'setCost',/.test(client.slice(client.indexOf('const WRITE_ACTIONS = new Set(['))), true)
  })

  // ── a push never puts an old price back ───────────────────────────────

  // A1 was repriced to 9.90; the copy under review still says 12.90. R4 is
  // still in review, so it has no live price and keeps its own.
  const R4 = { id: '9004', seller: 'R4', price: '30.00', qty: 2 }
  const lagging = () => setup({
    v2: [A1, B2, SC, R4],
    v1: [Object.assign({}, A1, { price: '9.90' }), B2, Object.assign({}, SC, { price: '6.00' })],
  })
  const editedPrice = (id) => {
    const edit = tt.writes.find((w) => w.path.endsWith('/partial_edit'))
    if (!edit) throw new Error('no partial_edit was sent: ' + JSON.stringify(tt.writes.map((w) => w.path)))
    return (edit.body.skus.find((x) => x.id === id) || { price: {} }).price.amount
  }

  check('a push while the copy under review holds an older price sends the live price', () => {
    lagging()
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A7', variant_name: 'Blue', price: '10',
      stock: 3, photo_base64: 'AAAA', photo_mime: 'image/jpeg', idempotency_key: 'push-1' }, user)
    eq(editedPrice('9001'), '9.90', 'A1 sent back at the price under review')
    eq(editedPrice('9003'), '6.00')
    eq(editedPrice('9002'), '20.00')
    eq(editedPrice('9004'), '30.00', 'a variation still in review keeps its own price')
  })

  check('so does a push that brings its photo already uploaded', () => {
    lagging()
    gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A8', variant_name: 'Red', price: '10',
      stock: 3, tiktok_image_uri: 'img', idempotency_key: 'push-2' }, user)
    eq(editedPrice('9001'), '9.90')
  })

  check('a removal rebuilds at the live price too', () => {
    lagging()
    gs.removeVariation_('P1', '9002', user)
    eq(editedPrice('9001'), '9.90')
    eq(editedPrice('9002'), undefined)
  })

  check('and so does a restore', () => {
    lagging()
    skuRows.push(asRow(ours({ sku_id: 's9', identifier: 'C5', variant: 'C5 bowl', price: '15.00', stock: 4,
      status: 'removed', tiktok_image_uri: 'img-c5', removed_at: '2026-10-18T01:00:00.000Z' })))
    gs.invalidateRead_(); cacheState.store = {}
    gs.restoreVariation_('P1', 'C5', 2, user)
    eq(editedPrice('9001'), '9.90')
  })

  // ── a push echoes each live SKU's stock, not the copy under review (29 Nov) ──

  // A1 sold its last unit: the live version says 0, the copy under review
  // still says 1. India's items are all one-piece, so this is every sale.
  const soldOut = () => setup({
    v2: [Object.assign({}, A1, { qty: 1 }), B2, SC, R4],
    v1: [Object.assign({}, A1, { qty: 0 }), Object.assign({}, B2, { qty: 3 }), SC],
  })
  const editedQty = (id) => {
    const edit = tt.writes.find((w) => w.path.endsWith('/partial_edit'))
    if (!edit) throw new Error('no partial_edit was sent: ' + JSON.stringify(tt.writes.map((w) => w.path)))
    const sku = edit.body.skus.find((x) => x.id === id)
    return sku ? sku.inventory[0].quantity : undefined
  }

  check('a push sends a sold-out SKU back at its live 0, not the 1 still under review', () => {
    soldOut()
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A7', variant_name: 'Blue', price: '10',
      stock: 1, photo_base64: 'AAAA', photo_mime: 'image/jpeg', idempotency_key: 'push-q1' }, user)
    eq(editedQty('9001'), 0, 'the sold one-piece item stays sold out')
    eq(editedQty('9002'), 3, 'a live SKU takes its live stock')
    eq(editedQty('9004'), 2, 'one still in review keeps the only stock there is')
    eq(editedQty('9003'), 4, 'unchanged when the two agree')
  })

  check('a removal and a push without a photo echo the live stock too', () => {
    soldOut()
    gs.removeVariation_('P1', '9002', user)
    eq(editedQty('9001'), 0)
    soldOut()
    gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A8', variant_name: 'Red', price: '10',
      stock: 1, tiktok_image_uri: 'img', idempotency_key: 'push-q2' }, user)
    eq(editedQty('9001'), 0)
  })

  check('live stock is taken only by SKU id and only from the same warehouse', () => {
    const under = { productId: 'P1', skus: [
      { id: '1', priceAmount: '5.00', quantity: 1, warehouseId: 'W1', inventories: [{ warehouse_id: 'W1', quantity: 1 }] },
      { id: '2', priceAmount: '5.00', quantity: 4, warehouseId: 'W1' },
      { id: '3', priceAmount: '5.00', quantity: 2, warehouseId: 'W1' },
    ] }
    const live = { skus: [
      { id: '1', priceAmount: '5.00', quantity: 0, warehouseId: 'W1', inventories: [{ warehouse_id: 'W1', quantity: 0 }] },
      { id: '2', priceAmount: '5.00', quantity: 9, warehouseId: 'W2' },
    ] }
    const out = gs.pricedFromLive_(under, live)
    eq([out.skus[0].quantity, out.skus[0].inventories[0].quantity], [0, 0], 'live 0 is sent as 0')
    eq(out.skus[1].quantity, 4, 'another warehouse\'s figure is not this one\'s')
    eq(out.skus[2].quantity, 2, 'missing from the live copy: the value under review')
    eq(under.skus[0].quantity, 1, 'the snapshot itself is not changed')
    eq(gs.pricedFromLive_(under, null), under, 'no live version: as before')
  })

  // ── TikTok saying "not now" is retryable; "no" stays final (29 Nov) ──

  const sendA9 = () => {
    try { return { ok: gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A9', variant_name: 'Teal', price: '10',
      stock: 1, tiktok_image_uri: 'img', idempotency_key: 'push-t1' }, user) } }
    catch (e) { return { err: e, code: gs.codeOf_(e), answer: gs.failureDisposition_('pushSku', e, gs.codeOf_(e)) } }
  }
  const failedRows = () => logRows.filter((r) => r[5] === 'failed').length

  ;[
    ['a gateway 503 page (no JSON)', { __status: 503, __raw: '<html>503 Service Unavailable</html>' }],
    ['a 502 with a JSON body', { __status: 502, code: 1, message: 'Bad gateway' }],
    ['throttling that outlasted the backoff', { __status: 429, code: 36009002, message: 'Too many requests' }],
    ['36009002 under HTTP 200', { code: 36009002, message: 'Too many requests' }],
  ].forEach(([what, answer]) => {
    check('a push that meets ' + what + ' goes back retryable, and no failure is recorded', () => {
      setup({ onEdit: () => answer })
      const out = sendA9()
      eq(out.code, 'TS-PRD-26', out.err && out.err.message)
      eq(out.answer, { retryable: true, status: 500 })
      eq(failedRows(), 0, 'not recorded as a rejection')
      eq(tt.appended.length, 0, 'no row of any kind for a push that did not land')
    })
  })

  check('a real refusal stays final: 422, not retryable, recorded as failed', () => {
    setup({ onEdit: () => ({ code: 12052233, message: 'You haven\'t set the return warehouse' }) })
    const out = sendA9()
    eq(out.code, 'TS-PRD-26')
    eq(out.answer, { retryable: false, status: 422 })
    eq(/return warehouse/.test(out.err.message), true)
    eq(failedRows(), 1)
  })

  check('a 503 on an edit that DID land is the success, with its row written', () => {
    setup({ onEdit: (body) => {
      const added = body.skus.find((x) => !x.id)
      tt.v2.skus.push({ id: '9909', seller: added.seller_sku, price: added.price.amount, qty: 1 })
      return { __status: 503, __raw: '' }
    } })
    const out = sendA9()
    eq(out.ok && [out.ok.mode, out.ok.sku_id], ['variation_added', '9909'], out.err && out.err.message)
    const row = tt.appended.find((x) => x[HEAD.indexOf('identifier')] === 'A9')
    eq(Boolean(row), true, 'the row is written')
    eq(row[HEAD.indexOf('tiktok_sku_id')], '9909')
  })

  // 29 Nov audit: an edit that landed with its row never written (a fetch
  // timeout, a read that could not see it yet, a Sheet error after the edit)
  // comes back as a retry that finds the variation on TikTok.
  check('a retry that finds its variation on TikTok but no row of ours writes the row', () => {
    setup({ v2: [A1, B2, SC, { id: '9909', seller: 'A9', price: '10', qty: 1 }] })
    let edits = 0
    tt.onEdit = () => { edits++; return { code: 0, data: { skus: [] } } }
    const out = sendA9()
    eq(out.ok && [out.ok.deduplicated, out.ok.sku_id], [true, '9909'], out.err && out.err.message)
    eq(edits, 0, 'nothing is sent to TikTok again')
    const rows = tt.appended.filter((x) => x[HEAD.indexOf('identifier')] === 'A9')
    eq(rows.length, 1, 'exactly one row')
    eq([rows[0][HEAD.indexOf('tiktok_sku_id')], rows[0][HEAD.indexOf('status')],
      rows[0][HEAD.indexOf('idempotency_key')], rows[0][HEAD.indexOf('created_by')]],
      ['9909', 'pushed', 'push-t1', 'Brien'])
  })

  check('a repeat whose row is already written writes nothing more', () => {
    setup({
      v2: [A1, B2, SC, { id: '9909', seller: 'A9', price: '10', qty: 1 }],
      rows: ROWS.concat([ours({ sku_id: 's9', identifier: 'A9', tiktok_sku_id: '9909', price: '10', stock: 1 })]),
    })
    // No key: the one path that reaches the TikTok check with a row on file.
    const out = gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A9', variant_name: 'Teal', price: '10',
      stock: 1, tiktok_image_uri: 'img' }, user)
    eq(out.deduplicated, true)
    eq(tt.appended.length, 0)
  })

  check('the rule, on its own: only a push, only a marked error', () => {
    const marked = gs.fail_('TS-PRD-26', 'x', { transient: true })
    eq(gs.failureDisposition_('pushSku', marked, 'TS-PRD-26'), { retryable: true, status: 500 })
    eq(gs.failureDisposition_('removeVariation', marked, 'TS-PRD-26'), { retryable: false, status: 500 })
    eq(gs.failureDisposition_('pushSku', gs.fail_('TS-PRD-26', 'x', { transient: false }), 'TS-PRD-26'), { retryable: false, status: 422 })
    eq(gs.failureDisposition_('pushSku', new Error('Service error: Drive'), 'TS-UNC-00'), { retryable: true, status: 500 })
    const parsed = (status, body) => { const o = Object.assign({}, body); Object.defineProperty(o, 'httpStatus', { value: status }); return o }
    eq(gs.ttTransient_(parsed(200, { code: -1 })), true, 'no JSON')
    eq(gs.ttTransient_(parsed(504, { code: 0 })), true)
    eq(gs.ttTransient_(parsed(200, { code: 36009002 })), true)
    eq(gs.ttTransient_(parsed(200, { code: 12052233 })), false, 'a validation refusal')
    eq(gs.ttTransient_(parsed(400, { code: 12052233 })), false)
  })

  check('a failed upload or product read on a push is retryable when TikTok was unclear', () => {
    let e1 = null, e2 = null
    const gateway = { getResponseCode: () => 502, getContentText: () => '<html>bad gateway</html>' }
    setup()
    gs.__setUrlFetch({ fetch: () => gateway, fetchAll: (batch) => batch.map(() => gateway) })
    try { gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A9', variant_name: 'Teal', price: '10',
      stock: 1, photo_base64: 'AAAA', idempotency_key: 'push-t2' }, user) } catch (e) { e1 = e }
    eq(gs.codeOf_(e1), 'TS-PRD-01')
    eq(gs.failureDisposition_('pushSku', e1, 'TS-PRD-01').retryable, true)
    setup()
    gs.__setUrlFetch({ fetch: () => gateway, fetchAll: (batch) => batch.map(() => gateway) })
    try { gs.pushSku_({ shop_id: 'HZ', listing_id: 'P1', identifier: 'A9', variant_name: 'Teal', price: '10',
      stock: 1, tiktok_image_uri: 'img', idempotency_key: 'push-t3' }, user) } catch (e) { e2 = e }
    eq(gs.codeOf_(e2), 'TS-PRD-02')
    eq(gs.failureDisposition_('pushSku', e2, 'TS-PRD-02').retryable, true)
  })

  // ── the Drive archive waits for TikTok's yes (29 Nov) ──

  const drive = () => {
    let n = 0
    const folder = {
      getFoldersByName: () => ({ hasNext: () => true, next: () => folder }),
      createFolder: () => folder, getId: () => 'f1',
      createFile: () => { n++; tt.events.push('drive'); return { getUrl: () => 'https://drive.example/' + n } },
    }
    gs.__resetPhotoFolderMemoAll()
    gs.__setDriveApp({ getFolderById: () => folder })
  }
  const withPhoto = (id, key) => ({ shop_id: 'HZ', listing_id: 'P1', identifier: id, variant_name: 'Teal', price: '10',
    stock: 1, photo_base64: 'AAAA', thumb_base64: 'BBBB', photo_mime: 'image/jpeg', idempotency_key: key })

  check('the photo is archived after the edit, and its URL still reaches the row', () => {
    setup({ onEdit: () => { tt.events.push('edit'); return { code: 0, data: { skus: [] } } } })
    drive()
    gs.pushSku_(withPhoto('B1', 'push-d1'), user)
    // One file per product (29 Nov): the thumb_base64 an older phone still
    // sends is ignored, and photo_thumb_url is written blank.
    eq(tt.events, ['edit', 'drive'], 'the photo only, after TikTok said yes')
    const row = tt.appended.find((x) => x[HEAD.indexOf('identifier')] === 'B1')
    eq([row[HEAD.indexOf('photo_url')], row[HEAD.indexOf('photo_thumb_url')]],
      ['https://drive.example/1', ''])
  })

  check('no "<id> - thumb" copy is saved, even when a phone sends one (29 Nov)', () => {
    setup({ onEdit: () => { tt.events.push('edit'); return { code: 0, data: { skus: [] } } } })
    const names = []
    const folder = {
      getFoldersByName: () => ({ hasNext: () => true, next: () => folder }),
      createFolder: () => folder, getId: () => 'f1',
      createFile: (blob) => { names.push(blob && blob.getName ? blob.getName() : String(blob)); return { getUrl: () => 'https://drive.example/x' } },
    }
    gs.__resetPhotoFolderMemoAll()
    gs.__setDriveApp({ getFolderById: () => folder })
    gs.pushSku_(withPhoto('B1t', 'push-d1t'), user)
    eq(names.length, 1, JSON.stringify(names))
    eq(names.some((n) => / - thumb/.test(n)), false, JSON.stringify(names))
  })

  check('a refused edit makes no Drive save at all', () => {
    setup({ onEdit: () => { tt.events.push('edit'); return { code: 12052233, message: 'no' } } })
    drive()
    try { gs.pushSku_(withPhoto('B2x', 'push-d2'), user) } catch (e) { /* refused */ }
    eq(tt.events, ['edit'])
  })

  check('a Drive that will not save still lets the variation be recorded', () => {
    setup()
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    const out = gs.pushSku_(withPhoto('B3', 'push-d3'), user)
    eq(out.mode, 'variation_added')
    const row = tt.appended.find((x) => x[HEAD.indexOf('identifier')] === 'B3')
    eq([row[HEAD.indexOf('photo_url')], row[HEAD.indexOf('photo_thumb_url')]], ['', ''])
  })

  // ── a full listing says so before anything is uploaded (29 Nov) ──

  const hundred = (n = 100) => Array.from({ length: n }, (_, i) => ({ id: String(8000 + i), seller: 'F' + i, price: '5.00', qty: 1 }))
  // These pin the early full check at a cap of 100, which is now what a shop
  // runs at once TikTok has refused SKU 101 (LEARNED_LIMITS). The same rules
  // at the 150 tried by default are pinned after them.
  const learn100 = () => { authState.props.LEARNED_LIMITS = JSON.stringify({ HZ: { max_skus: 100 } }) }
  check('a listing last seen at 100 answers LISTING_FULL with no upload and no Drive save', () => {
    setup({ v2: hundred(), rows: [] })
    learn100()
    drive()
    gs.rememberListingCount_('P1', 100)
    let sent = []
    const inner = gs.__getUrlFetch()
    gs.__setUrlFetch({
      fetch: (u, o) => { sent.push(u); return inner.fetch(u, o) },
      fetchAll: (b) => { b.forEach((x) => sent.push(x.url)); return inner.fetchAll(b) },
    })
    let err = null
    try { gs.pushSku_(withPhoto('G1', 'push-f1'), user) } catch (e) { err = e }
    eq(err && err.code, 'LISTING_FULL', err && err.message)
    eq([err.skuCount, err.listingId], [100, 'P1'])
    eq(sent.filter((u) => u.indexOf('/images/upload') > 0).length, 0, 'the photo was not uploaded')
    eq(tt.events.filter((x) => x === 'drive').length, 0, 'nor archived')
  })

  check('the first push to find it full remembers, so the next one reads first', () => {
    setup({ v2: hundred(), rows: [] })
    learn100()
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    let err = null
    try { gs.pushSku_(withPhoto('G2', 'push-f2'), user) } catch (e) { err = e }
    eq(err && err.code, 'LISTING_FULL')
    eq(err.maxSkus, 100, 'the learned cap rides on the answer (409 max_skus)')
    eq(gs.mayBeFull_('P1', 100), true)
  })

  check('a listing remembered as full but now with room goes ahead, reading it once', () => {
    setup({ v2: hundred().slice(0, 99), rows: [] })
    learn100()
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    gs.rememberListingCount_('P1', 100)
    const out = gs.pushSku_(withPhoto('G3', 'push-f3'), user)
    eq(out.mode, 'variation_added')
    eq(tt.reads, 2, 'each version read once, not again by addVariation_')
    eq(gs.mayBeFull_('P1', 100), true, 'now 100 again')
  })

  check('a retry of the 100th is still a quiet repeat, not LISTING_FULL', () => {
    const v2 = hundred()
    setup({ v2, rows: [] })
    learn100()
    gs.rememberListingCount_('P1', 100)
    const out = gs.pushSku_(withPhoto('F99', 'push-f4'), user)
    eq(out.deduplicated, true)
  })

  check('a listing with room and no memory takes the one-round-trip path, as before', () => {
    setup()
    eq(gs.mayBeFull_('P1'), false)
  })

  check('at the 150 tried by default, 100 is not full and 150 is', () => {
    setup({ v2: hundred(150), rows: [] })
    gs.rememberListingCount_('P1', 100)
    eq(gs.mayBeFull_('P1'), false, '101 is worth trying')
    gs.rememberListingCount_('P1', 150)
    eq(gs.mayBeFull_('P1'), true)
    gs.__setDriveApp({ getFolderById: () => { throw new Error('Service error: Drive') } })
    let err = null
    try { gs.pushSku_(withPhoto('G9', 'push-f9'), user) } catch (e) { err = e }
    eq([err && err.code, err && err.maxSkus], ['LISTING_FULL', 150], err && err.message)
    eq(/full at 150 variations/.test(err.message), true, err.message)
    // Api.gs puts this cap on the 409, so the phone's banner says the right number.
    eq(/max_skus: err\.maxSkus \|\| MAX_SKUS_PER_PRODUCT/.test(fs.readFileSync(path.join(DIR, 'Api.gs'), 'utf8')), true)
  })

  // ── the owner's 150 / 80 test (6 Dec): TikTok answers, we learn ────────
  //
  // No TikTok code for "too many SKUs" or "name too long" has ever been seen
  // here, so these stub plausible wording. What is pinned is the behaviour:
  // refused past 100 for the cap -> LISTING_FULL (draft and photo kept), the
  // raw answer logged, the cap learned; anything else as before.

  const SKU_CAP = { code: 12052999, message: 'The number of SKUs exceeds the limit' }
  const NAME_LONG = { code: 12052998, message: 'The length of the sales attribute value name exceeds the maximum' }
  // TikTok as it would behave if it took the edit: the new SKU appears.
  const takes = (body) => {
    const added = body.skus.find((x) => !x.id)
    const id = String(9500 + tt.v2.skus.length)
    tt.v2.skus.push({ id, seller: added.seller_sku, price: added.price.amount, qty: 1,
      name: added.sales_attributes[0].value_name })
    return { code: 0, data: { skus: [{ id, seller_sku: added.seller_sku }] } }
  }
  const capAt = (n, refusal) => (body) => (body.skus.length > n ? refusal : takes(body))
  const push = (identifier, extra = {}) => {
    try {
      return { ok: gs.pushSku_(Object.assign({ shop_id: 'HZ', listing_id: 'P1', identifier, variant_name: 'Teal',
        price: '10', stock: 1, tiktok_image_uri: 'img', idempotency_key: 'k-' + identifier }, extra), user) }
    } catch (e) { return { err: e, code: gs.codeOf_(e), answer: gs.failureDisposition_('pushSku', e, gs.codeOf_(e)) } }
  }
  const logged = (re) => logRows.filter((r) => re.test(String(r[4])))
  const edits = () => tt.writes.filter((w) => w.path.endsWith('/partial_edit'))

  check('(a) TikTok refusing SKU 101 for the cap: LISTING_FULL at 100, logged raw, learned, nothing recorded', () => {
    setup({ v2: hundred(), rows: [], onEdit: capAt(100, SKU_CAP) })
    const out = push('A101')
    eq([out.code, out.err && out.err.maxSkus, out.err && out.err.skuCount], ['LISTING_FULL', 100, 100], out.err && out.err.message)
    eq(/full at 100 variations/.test(out.err.message), true, out.err.message)
    eq(failedRows(), 0, 'not a failed draft')
    eq(tt.appended.length, 0, 'no row of any kind')
    const warnRow = logged(/^\[TS-PRD-44\] TikTok refused SKU 101 on P1: 12052999 The number of SKUs exceeds the limit \| raw \{/)
    eq(warnRow.length, 1, JSON.stringify(logRows.map((r) => r[4])))
    eq(logged(/^TikTok refused SKU 101 on P1 \(12052999\); this shop now stops at 100/).map((r) => [r[2], r[5]]),
      [['limit_probe', 'limit_learned']])
    const learned = gs.learnedLimits_().HZ
    eq([learned.max_skus, learned.max_skus_code, learned.max_skus_on], [100, 12052999, 'P1'])
    eq(gs.maxSkusFor_('HZ'), 100)
    eq(gs.maxSkusFor_('PM'), 150, 'another shop is not capped by it')
    eq(gs.mayBeFull_('P1', 100), true, 'the next push reads before it uploads')
  })

  check('(a) after learning, the next push with a photo is refused before any upload or edit', () => {
    setup({ v2: hundred(), rows: [], onEdit: capAt(100, SKU_CAP) })
    push('A101')
    drive()
    const before = edits().length
    let uploads = 0
    const inner = gs.__getUrlFetch()
    gs.__setUrlFetch({
      fetch: (u, o) => { if (u.indexOf('/images/upload') > 0) uploads++; return inner.fetch(u, o) },
      fetchAll: (b) => { b.forEach((x) => { if (x.url.indexOf('/images/upload') > 0) uploads++ }); return inner.fetchAll(b) },
    })
    let err = null
    try { gs.pushSku_(withPhoto('A102', 'k-a102'), user) } catch (e) { err = e }
    eq([err && err.code, err && err.maxSkus], ['LISTING_FULL', 100])
    eq([uploads, edits().length - before, tt.events.filter((x) => x === 'drive').length], [0, 0, 0])
  })

  check('(a) the learned cap is what the phone is told: listingState max_skus', () => {
    setup({ v2: hundred(), rows: [ours({ sku_id: 's0', identifier: 'F0', tiktok_sku_id: '8000', price: '5.00', stock: 1 })],
      onEdit: capAt(100, SKU_CAP) })
    eq(gs.listingState_('P1').max_skus, 150)
    push('A101')
    eq(gs.listingState_('P1').max_skus, 100)
    eq(gs.listingState_('P1').value_name_max, 80)
  })

  check('(b) TikTok taking SKU 101 then 102: one limit_probe line per new high-water mark', () => {
    setup({ v2: hundred(), rows: [], onEdit: takes })
    const a = push('A101')
    eq([a.ok && a.ok.variations_now, a.ok && a.ok.remaining], [101, 49], a.err && a.err.message)
    eq(logged(/^A101 -> P1 \(101\/150\)$/).length, 1, JSON.stringify(logRows.map((r) => r[4])))
    push('A102')
    eq(logged(/^TikTok took the edit for SKU 10[12] on P1/).map((r) => [r[2], r[4], r[5]]),
      [['limit_probe', 'TikTok took the edit for SKU 101 on P1 (awaiting TikTok review; not yet confirmed live)', 'ok'],
       ['limit_probe', 'TikTok took the edit for SKU 102 on P1 (awaiting TikTok review; not yet confirmed live)', 'ok']])
    eq(gs.learnedLimits_().HZ.accepted_skus, 102)
    eq(gs.maxSkusFor_('HZ'), 150, 'acceptance never lowers the cap')
  })

  check('(b) a count already known to be accepted is not logged again', () => {
    setup({ v2: hundred(), rows: [], onEdit: takes })
    authState.props.LEARNED_LIMITS = JSON.stringify({ HZ: { accepted_skus: 120 } })
    push('A101')
    eq(logged(/^TikTok took the edit for SKU/).length, 0)
  })

  check('(c) an unrelated refusal at 101 stays final and recorded, is not learned, and is named (TS-PRD-45)', () => {
    setup({ v2: hundred(), rows: [], onEdit: () => ({ code: 12052233, message: 'You haven\'t set the return warehouse' }) })
    const out = push('A101')
    eq([out.code, out.answer], ['TS-PRD-26', { retryable: false, status: 422 }])
    eq(failedRows(), 1)
    eq(gs.maxSkusFor_('HZ'), 150)
    eq(logged(/^\[TS-PRD-45\] TikTok refused SKU 101 on P1 \(not recognised as a SKU limit; a code about the SKU itself, so final\): 12052233/).length, 1)
  })

  check('(d) limit-sounding wording at 80 SKUs is not the cap: final, as before', () => {
    setup({ v2: hundred(80), rows: [], onEdit: () => SKU_CAP })
    const out = push('A81')
    eq([out.code, out.answer], ['TS-PRD-26', { retryable: false, status: 422 }])
    eq([failedRows(), gs.maxSkusFor_('HZ'), logged(/TS-PRD-4[45]/).length], [1, 150, 0])
  })

  check('(e) a gateway error at 101 is still retryable, and teaches nothing', () => {
    setup({ v2: hundred(), rows: [], onEdit: () => ({ __status: 503, __raw: '' }) })
    const out = push('A101')
    eq([out.code, out.answer], ['TS-PRD-26', { retryable: true, status: 500 }])
    eq([failedRows(), gs.maxSkusFor_('HZ'), logged(/TS-PRD-4[45]/).length], [0, 150, 0])
  })

  check('the cap matcher: wording, codes and the 100 gate', () => {
    const r = (code, message) => ({ code, message })
    eq(gs.ttSkuCapRefusal_(r(1, 'The number of SKUs exceeds the limit'), 101), true)
    // A bare "quantity" is how TikTok words stock (review, 6 Dec): not the cap.
    eq(gs.ttSkuCapRefusal_(r(1, 'SKU quantity exceeds the maximum of 100'), 101), false)
    eq(gs.ttSkuCapRefusal_(r(1, 'The quantity of SKUs exceeds the limit'), 101), true)
    eq(gs.ttSkuCapRefusal_(r(1, 'Too many sales attribute values'), 101), true)
    eq(gs.ttSkuCapRefusal_(r(1, 'Up to 100 variants are allowed'), 101), true)
    eq(gs.ttSkuCapRefusal_(r(1, ''), 101), false, 'no message is a guess: listing-only fallback, never stored')
    eq(gs.ttSkuCapRefusal_(r(1, 'The number of SKUs exceeds the limit'), 100), false, 'never at or under 100')
    eq(gs.ttSkuCapRefusal_(r(12052055, 'SKU quantity must be within allowed limits'), 101), false, 'stock, by code')
    eq(gs.ttSkuCapRefusal_(r(1, 'Sales attribute value name length exceeds the maximum'), 101), false, 'a length problem')
    eq(gs.ttSkuCapRefusal_(r(1, 'Product images are required'), 101), false)
  })

  const LONG = 'Hand Thrown Reactive Glaze Stoneware Dinner Plate With Gold Rim'   // "A9 " + this = 66
  check('(f) a 66-character name refused for length: one retry at 50, stored as sent, learned, logged', () => {
    setup({ onEdit: (body) => {
      const added = body.skus.find((x) => !x.id)
      return added.sales_attributes[0].value_name.length > 50 ? NAME_LONG : takes(body)
    } })
    const out = push('A9', { variant_name: LONG })
    const sent = edits().map((w) => w.body.skus.find((x) => !x.id).sales_attributes[0].value_name)
    eq(sent, ['A9 ' + LONG, 'A9 Hand Thrown Reactive Glaze Stoneware Dinner'], 'once at 80, once at 50')
    eq([out.ok && out.ok.variant_name, out.ok && out.ok.name_truncated, out.ok && out.ok.name_max],
      ['A9 Hand Thrown Reactive Glaze Stoneware Dinner', true, 50], out.err && out.err.message)
    const row = tt.appended.find((x) => x[HEAD.indexOf('identifier')] === 'A9')
    eq(row[HEAD.indexOf('variant')], 'A9 Hand Thrown Reactive Glaze Stoneware Dinner')
    eq(logged(/^\[TS-PRD-46\] TikTok refused a 66-character variant name on P1: 12052998 .*; retried at 50 and TikTok took it \| raw /).length, 1)
    eq(logged(/^A9 -> P1 \(4\/150\) \(name shortened to 46: "A9 Hand Thrown/).length, 1, JSON.stringify(logRows.map((r) => r[4])))
    eq(gs.learnedLimits_().HZ.value_name_max, 50)
    eq(failedRows(), 0)
    // The next push goes straight out at 50.
    push('A10', { variant_name: LONG })
    eq(edits().slice(2).map((w) => w.body.skus.find((x) => !x.id).sales_attributes[0].value_name.length), [47])
  })

  check('(f) the retry still refuses a name that clips onto an existing one (TS-PRD-14)', () => {
    const clash = { id: '9008', seller: 'Z1', price: '5.00', qty: 1, name: 'A9 Hand Thrown Reactive Glaze Stoneware Dinner' }
    setup({ v2: [A1, B2, SC, clash], onEdit: (body) => {
      const added = body.skus.find((x) => !x.id)
      return added.sales_attributes[0].value_name.length > 50 ? NAME_LONG : takes(body)
    } })
    const out = push('A9', { variant_name: LONG })
    eq(out.code, 'TS-PRD-14', out.err && out.err.message)
    eq(edits().length, 1, 'the clashing retry is never sent')
  })

  check('(f) a second refusal on the retry is final, as any refusal', () => {
    setup({ onEdit: () => NAME_LONG })
    const out = push('A9', { variant_name: LONG })
    eq([out.code, edits().length, failedRows()], ['TS-PRD-26', 2, 1])
  })

  check('(g) a 66-character name TikTok takes is stored whole, with no retry, and logged once', () => {
    setup({ onEdit: takes })
    const out = push('A9', { variant_name: LONG })
    eq([out.ok && out.ok.variant_name, out.ok && out.ok.name_truncated], ['A9 ' + LONG, false])
    eq(edits().length, 1)
    eq(tt.appended.find((x) => x[HEAD.indexOf('identifier')] === 'A9')[HEAD.indexOf('variant')], 'A9 ' + LONG)
    eq(logged(/^TikTok accepted a 66-character variant name on P1/).length, 1)
    eq(gs.valueNameMaxFor_('HZ'), 80)
  })

  check('a name past 80 is clipped, and the reply and the Log say so', () => {
    setup({ onEdit: takes })
    const out = push('A9', { variant_name: LONG + ' And Matching Saucer In Box' })
    eq([out.ok.variant_name.length <= 80, out.ok.name_truncated], [true, true])
    eq(logged(/\(name shortened to \d+:/).length, 1)
  })

  check('the name matcher: length wording only, and only past 50', () => {
    eq(gs.ttNameLengthRefusal_(NAME_LONG, 'x'.repeat(60)), true)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'value_name is too long' }, 'x'.repeat(60)), true)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'Attribute value cannot exceed 50 characters' }, 'x'.repeat(60)), true)
    eq(gs.ttNameLengthRefusal_(NAME_LONG, 'x'.repeat(50)), false, 'not ours to retry at or under 50')
    eq(gs.ttNameLengthRefusal_({ code: 12052262, message: 'Product name length must be 25-255 characters' }, 'x'.repeat(60)), false)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'You haven\'t set the return warehouse' }, 'x'.repeat(60)), false)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'Too many sales attribute values, exceeds the maximum' }, 'x'.repeat(60)), false,
      'the SKU count, not the name')
  })

  check('(h) a new listing whose long name fails the dry run is checked again at 50 before create, under its own key', () => {
    setup()
    authState.props.HZ_WAREHOUSE_ID = 'W1'
    const sentBodies = []
    const inner = gs.__getUrlFetch()
    const route = (u, o) => {
      const where = u.split('?')[0].replace(HOST, '')
      const body = o && o.payload ? JSON.parse(o.payload) : null
      if (where === '/product/202309/categories/recommend') return reply({ code: 0, data: { leaf_category_id: 'C1' } })
      if (where === '/product/202309/categories/C1/attributes') return reply({ code: 0, data: { attributes: [] } })
      if (where === '/product/202309/products/listing_check' || where === '/product/202309/products') {
        sentBodies.push([where, body])
        const name = body.skus[0].sales_attributes[0].value_name
        if (where.endsWith('listing_check')) return reply(name.length > 50 ? NAME_LONG : { code: 0, data: {} })
        return reply({ code: 0, data: { product_id: 'P9' } })
      }
      return inner.fetch(u, o)
    }
    gs.__setUrlFetch({ fetch: route, fetchAll: (b) => b.map((x) => route(x.url, x)) })
    let out = null, err = null
    try {
      out = gs.pushSku_({ shop_id: 'HZ', identifier: 'A1', variant_name: LONG, title: 'Hand thrown stoneware livestream run',
        price: '10', stock: 1, tiktok_image_uri: 'img', idempotency_key: 'k-new' }, user)
    } catch (e) { err = e }
    eq(err, null, err && err.message)
    // One key, one body: the shorter body goes out under its own key.
    eq(sentBodies.map(([w, b]) => [w.split('/').pop(), b.skus[0].sales_attributes[0].value_name.length, b.idempotency_key]),
      [['listing_check', 66, 'k-new'], ['listing_check', 46, 'k-new-n50'], ['products', 46, 'k-new-n50']])
    eq([out.mode, out.name_truncated, out.variant_name.length], ['listing_created', true, 46])
    eq(gs.learnedLimits_().HZ.value_name_max, 50)
  })

  check('(i) restoring a variation onto a full listing answers LISTING_FULL, not TS-UNC-00', () => {
    setup({ v2: hundred(), rows: [ours({ sku_id: 'r1', identifier: 'C5', status: 'removed', price: '5.00', stock: 2,
      variant: 'C5 item', tiktok_image_uri: 'imgC5', removed_at: '2026-12-01T00:00:00Z' })] })
    authState.props.LEARNED_LIMITS = JSON.stringify({ HZ: { max_skus: 100 } })
    let err = null
    try { gs.restoreVariation_('P1', 'C5', 2, user) } catch (e) { err = e }
    eq([err && err.code, err && err.maxSkus], ['LISTING_FULL', 100], err && err.message)
  })

  check('(i) a restore TikTok refuses for the cap past 100 is learned and answered LISTING_FULL', () => {
    setup({ v2: hundred(), onEdit: capAt(100, SKU_CAP), rows: [ours({ sku_id: 'r1', identifier: 'C5', status: 'removed',
      price: '5.00', stock: 2, variant: 'C5 item', tiktok_image_uri: 'imgC5', removed_at: '2026-12-01T00:00:00Z' })] })
    let err = null
    try { gs.restoreVariation_('P1', 'C5', 2, user) } catch (e) { err = e }
    eq([err && err.code, err && err.maxSkus], ['LISTING_FULL', 100], err && err.message)
    eq(gs.maxSkusFor_('HZ'), 100)
  })

  check('(j) a Properties store that will not save never fails the push', () => {
    setup({ v2: hundred(), rows: [], onEdit: takes })
    const real = authState.props
    authState.props = new Proxy(real, { set: (t, k, v) => { if (k === 'LEARNED_LIMITS') throw new Error('Service unavailable'); t[k] = v; return true } })
    const out = push('A101')
    authState.props = real
    eq(out.ok && out.ok.variations_now, 101, out.err && out.err.message)
    eq(logged(/^TikTok took the edit for SKU 101/).length, 1, 'still logged')
  })

  check('a broken LEARNED_LIMITS value reads as nothing learned', () => {
    setup()
    authState.props.LEARNED_LIMITS = '{not json'
    eq([gs.maxSkusFor_('HZ'), gs.valueNameMaxFor_('HZ')], [150, 80])
    authState.props.LEARNED_LIMITS = JSON.stringify({ HZ: { max_skus: 500, value_name_max: 'x' } })
    eq([gs.maxSkusFor_('HZ'), gs.valueNameMaxFor_('HZ')], [150, 80], 'never above what we try')
  })

  // ── review fixes (6 Dec): never stranded, never a guess stored ─────────

  const UNCLEAR = { code: 12052777, message: 'Product information is invalid' }
  check('(k) an unclear refusal at 101 parks the draft as full on THIS listing only: logged raw, nothing stored', () => {
    setup({ v2: hundred(), rows: [], onEdit: capAt(100, UNCLEAR) })
    const out = push('A101')
    eq([out.code, out.err && out.err.maxSkus, out.err && out.err.skuCount], ['LISTING_FULL', 100, 100], out.err && out.err.message)
    eq([failedRows(), tt.appended.length], [0, 0], 'not a failed draft, no row')
    eq(logged(/^\[TS-PRD-45\] TikTok refused SKU 101 on P1 \(not recognised as a SKU limit; this listing treated as full at 100\): 12052777 Product information is invalid \| raw \{/).length, 1)
    eq(logged(/^TikTok refused SKU 101 on P1 \(12052777, unclear wording\); this listing stops at 100/).map((r) => [r[2], r[5]]),
      [['limit_probe', 'limit_unclear']])
    eq(gs.learnedLimits_().HZ, undefined, 'nothing written to LEARNED_LIMITS for a guess')
    eq([gs.maxSkusFor_('HZ'), gs.maxSkusForListing_('HZ', 'P1'), gs.maxSkusForListing_('HZ', 'P2')], [150, 100, 150])
  })

  check('(k) after an unclear refusal, the next draft of the Bulk Add parks with no upload and no edit', () => {
    setup({ v2: hundred(), rows: [ours({ sku_id: 's0', identifier: 'F0', tiktok_sku_id: '8000', price: '5.00', stock: 1 })],
      onEdit: capAt(100, UNCLEAR) })
    push('A101')
    drive()
    const before = edits().length
    let uploads = 0
    const inner = gs.__getUrlFetch()
    gs.__setUrlFetch({
      fetch: (u, o) => { if (u.indexOf('/images/upload') > 0) uploads++; return inner.fetch(u, o) },
      fetchAll: (b) => { b.forEach((x) => { if (x.url.indexOf('/images/upload') > 0) uploads++ }); return inner.fetchAll(b) },
    })
    let err = null
    try { gs.pushSku_(withPhoto('A102', 'k-a102'), user) } catch (e) { err = e }
    eq([err && err.code, err && err.maxSkus], ['LISTING_FULL', 100], err && err.message)
    eq([uploads, edits().length - before, failedRows()], [0, 0, 0])
    eq(gs.listingState_('P1').max_skus, 100, 'the counter on this listing says /100')
  })

  check('(k) an empty refusal at 101 is the same listing-only fallback, not a stored cap', () => {
    setup({ v2: hundred(), rows: [], onEdit: capAt(100, { code: 12052776, message: '' }) })
    const out = push('A101')
    eq([out.code, gs.maxSkusFor_('HZ'), gs.maxSkusForListing_('HZ', 'P1')], ['LISTING_FULL', 150, 100])
  })

  // TikTok's wording for a SKU's own data, past 100, with a code we have not
  // listed: never the cap, never stored, and final (a "(2)" would refuse it too).
  const OWN_DATA = [
    'sku stock quantity must be greater than 0',
    'The quantity of sku must be at most 999999',
    'The SKU price is more than the maximum price',
    'sku image is required, up to 9 images',
    'variant package weight exceeds the maximum',
    'sku identifier code number is invalid',
    'The value name of the sales attribute exceeds the limit',
  ]
  check('(l) the cap matcher is strict: SKU data wording is never the cap', () => {
    const r = (message) => ({ code: 12052001, message })
    OWN_DATA.concat(['Each SKU must have the same number of sales attributes']).forEach((m) => {
      eq(gs.ttSkuCapRefusal_(r(m), 101), false, m)
    })
    eq(gs.ttSkuCapRefusal_(r('Too many SKUs'), 101), true)
    eq(gs.ttSkuCapRefusal_(r('The count of variants cannot exceed 100'), 101), true)
    eq(gs.ttSkuCapRefusal_(r('A product can have up to 100 SKUs'), 101), true)
  })

  OWN_DATA.forEach((m) => {
    check('(l) "' + m + '" at 101: final, not learned, no split', () => {
      setup({ v2: hundred(), rows: [], onEdit: capAt(100, { code: 12052001, message: m }) })
      const out = push('A101')
      eq([out.code, out.answer], ['TS-PRD-26', { retryable: false, status: 422 }], out.err && out.err.message)
      eq([failedRows(), gs.maxSkusFor_('HZ'), gs.maxSkusForListing_('HZ', 'P1')], [1, 150, 150])
      eq(logged(/^\[TS-PRD-45\].*a code about the SKU itself, so final/).length, 1)
    })
  })

  check('(m) a long name refused in words with no length word is retried at 50; learned only when taken', () => {
    [{ code: 12052888, message: 'The value name of the sales attribute exceeds the limit' },
     { code: 12052887, message: 'Invalid sales attribute value' }].forEach((refusal) => {
      setup({ onEdit: (body) => {
        const added = body.skus.find((x) => !x.id)
        return added.sales_attributes[0].value_name.length > 50 ? refusal : takes(body)
      } })
      const out = push('A7', { variant_name: LONG })
      eq([out.ok && out.ok.name_truncated, out.ok && out.ok.name_max, edits().length], [true, 50, 2], out.err && out.err.message)
      eq(gs.valueNameMaxFor_('HZ'), 50)
      eq(logged(new RegExp('^\\[TS-PRD-46\\] .*: ' + refusal.code + ' .*retried at 50 and TikTok took it')).length, 1)
      // and the rest of the stream goes out at 50 at once
      push('A8', { variant_name: LONG })
      eq(edits().length, 3)
    })
  })

  check('(m) a retry at 50 that is refused too teaches nothing, and the second answer stands', () => {
    setup({ onEdit: (body) => {
      const n = body.skus.find((x) => !x.id).sales_attributes[0].value_name.length
      return n > 50 ? { code: 12052888, message: 'Invalid sales attribute value' } : { code: 12052889, message: 'Something else' }
    } })
    const out = push('A7', { variant_name: LONG })
    eq([out.code, edits().length, failedRows()], ['TS-PRD-26', 2, 1])
    eq(/Something else/.test(out.err.message), true, out.err.message)
    eq([gs.valueNameMaxFor_('HZ'), logged(/TS-PRD-46/).length], [80, 0])
  })

  check('(m) a long name refused with a code known to be about something else is not retried', () => {
    setup({ onEdit: () => ({ code: 12052233, message: 'You haven\'t set the return warehouse' }) })
    const out = push('A7', { variant_name: LONG })
    eq([out.code, edits().length, gs.valueNameMaxFor_('HZ')], ['TS-PRD-26', 1, 80])
  })

  check('(m) a name at 50 or under is never retried', () => {
    setup({ onEdit: () => ({ code: 12052888, message: 'Invalid sales attribute value' }) })
    push('A7', { variant_name: 'Teal mug' })
    eq(edits().length, 1)
  })

  check('(n) the name matcher (create, no retry possible) needs the value named with a length word', () => {
    const x = 'x'.repeat(60)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'Product name length must be 25-255 characters' }, x), false)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'Description is too long' }, x), false)
    eq(gs.ttNameLengthRefusal_({ code: 1, message: 'sales_attributes.value_name is too long' }, x), true)
    eq(gs.nameRetryWorthIt_({ code: 1, message: 'Invalid sales attribute value' }, x), true)
    eq(gs.nameRetryWorthIt_({ code: 12052055, message: 'stock' }, x), false)
    eq(gs.nameRetryWorthIt_({ code: 1, message: 'anything' }, 'x'.repeat(50)), false)
  })

  check('(n) a dry run refused in other words is checked again at 50; a second refusal teaches nothing', () => {
    setup()
    authState.props.HZ_WAREHOUSE_ID = 'W1'
    const sentBodies = []
    const inner = gs.__getUrlFetch()
    const route = (u, o) => {
      const where = u.split('?')[0].replace(HOST, '')
      const body = o && o.payload ? JSON.parse(o.payload) : null
      if (where === '/product/202309/categories/recommend') return reply({ code: 0, data: { leaf_category_id: 'C1' } })
      if (where === '/product/202309/categories/C1/attributes') return reply({ code: 0, data: { attributes: [] } })
      if (where === '/product/202309/products/listing_check' || where === '/product/202309/products') {
        sentBodies.push([where, body])
        return reply({ code: 12052887, message: 'Invalid sales attribute value' })
      }
      return inner.fetch(u, o)
    }
    gs.__setUrlFetch({ fetch: route, fetchAll: (b) => b.map((x) => route(x.url, x)) })
    let err = null
    try {
      gs.pushSku_({ shop_id: 'HZ', identifier: 'A1', variant_name: LONG, title: 'Hand thrown stoneware livestream run',
        price: '10', stock: 1, tiktok_image_uri: 'img', idempotency_key: 'k-new' }, user)
    } catch (e) { err = e }
    eq(gs.codeOf_(err), 'TS-PRD-29')
    eq(sentBodies.map(([w, b]) => [w.split('/').pop(), b.skus[0].sales_attributes[0].value_name.length]),
      [['listing_check', 66], ['listing_check', 46]], 'never to create')
    eq(gs.valueNameMaxFor_('HZ'), 80)
  })

  check('(n) one key, one body: the create key carries -n50 only when the name differs at 50', () => {
    eq(gs.createKey_('k', { identifier: 'A1', variantName: LONG, nameMax: 80 }), 'k')
    eq(gs.createKey_('k', { identifier: 'A1', variantName: LONG, nameMax: 50 }), 'k-n50')
    eq(gs.createKey_('k', { identifier: 'A1', variantName: 'Teal mug', nameMax: 50 }), 'k')
  })

  check('(o) TikTok taking the edit but leaving SKU 101 out of its answer is not logged as accepted', () => {
    setup({ v2: hundred(), rows: [], onEdit: () => ({ code: 0, data: { skus: [] } }) })
    const out = push('A101', { variant_name: LONG })
    eq(out.ok && out.ok.variations_now, 101, out.err && out.err.message)
    eq(logged(/^TikTok took the edit for SKU 101 on P1 \(awaiting/).length, 0)
    eq(logged(/^TikTok took the edit for SKU 101 on P1 but its answer leaves the new SKU out/).map((r) => r[5]), ['limit_unclear'])
    eq(logged(/^TikTok accepted a \d+-character/).length, 0)
    const learned = gs.learnedLimits_().HZ || {}
    eq([learned.accepted_skus, learned.accepted_name_len], [undefined, undefined])
  })

  check('(p) the listing read confirms past review: more than 100 buyable is logged once', () => {
    const F0 = [ours({ sku_id: 's0', identifier: 'F0', tiktok_sku_id: '8000', price: '5.00', stock: 1 })]
    setup({ v2: hundred(101), v1: hundred(101), rows: F0 })
    gs.listingState_('P1')
    gs.listingState_('P1')
    eq(logged(/^TikTok shows 101 variations live on P1: past review/).map((r) => [r[2], r[5]]), [['limit_probe', 'ok']])
    eq(gs.learnedLimits_().HZ.live_skus, 101)
    setup({ v2: hundred(101), v1: hundred(100), rows: F0 })
    gs.listingState_('P1')
    eq(logged(/^TikTok shows/).length, 0, 'under review is not live')
  })

  // ── the screen shows what a buyer pays ────────────────────────────────

  check('the listing shows the live price for a live variation, ours or Seller Center’s', () => {
    lagging()
    const st = gs.listingState_('P1')
    const by = (id) => st.variants.find((v) => v.tiktok_sku_id === id) || {}
    eq(by('9001').price, '9.90', 'ours, live: TikTok’s live price over the Sheet’s 12.90')
    eq(by('9003').price, '6.00', 'Seller Center, live: the live price over the 7.50 under review')
    eq(by('9004').price, '30.00', 'Seller Center, in review: the only price there is')
    // The phone shows the cost box only when it sees this (29 Nov).
    eq(st.cost_supported, true)
    // And which currencies, so the phone offers CNY only to a backend that takes it (9 Dec).
    eq(JSON.stringify(st.cost_currencies), JSON.stringify(['SGD', 'USD', 'CNY']))
    eq(st.variants.filter((v) => !v.external).every((v) => typeof v.push_key === 'string'), true, 'every row of ours says which push recorded it')
  })

  // ── one-off: rename a code prefix on a live listing (JP -> F, 7 Dec) ──

  {
    const run = gs.__lookup('runOneOffJob_')
    const plainPayload = gs.__lookup('buildRenamePayload_')
    const JP3 = { id: '9103', seller: 'JP3', name: 'JP3 Scented candles 3set of 4pcs each box', price: '25.00', qty: 2 }
    const JP6 = { id: '9106', seller: 'JP6', name: 'JP6 Marble Cup Coaster (Dia: 10cm)', price: '8.00', qty: 1 }
    const JP7 = { id: '9107', seller: 'JP7', name: 'JP7 Epoxy Coaster', price: '9.00', qty: 3 }
    const ROWS_RN = [
      ours({ sku_id: 's1', identifier: 'A1', tiktok_sku_id: '9001', price: '12.90', stock: 10, variant: 'A1 item' }),
      ours({ sku_id: 'r1', identifier: 'JP1', variant: 'JP1 2 set Knock down 90L with free gift', status: 'removed', tiktok_sku_id: '8801', title: 'JP1-Knock down', removed_at: '2026-12-04T01:00:00Z' }),
      ours({ sku_id: 'r2', identifier: 'JP2', variant: 'JP2 Squishies and clicker for Rahma', status: 'removed', tiktok_sku_id: '8802', removed_at: '2026-12-04T01:00:00Z' }),
      ours({ sku_id: 'r3', identifier: 'JP3', variant: 'JP3 Scented candles 3set of 4pcs each box', tiktok_sku_id: '9103', title: 'Marble Tableware' }),
      ours({ sku_id: 'r6', identifier: 'JP6', variant: 'JP6 Marble Cup Coaster (Dia: 10cm)', tiktok_sku_id: '9106' }),
      ours({ sku_id: 'r7', identifier: 'JP7', variant: 'JP7 Epoxy Coaster', tiktok_sku_id: '9107' }),
      // Another listing's removed JP1: never touched.
      ours({ sku_id: 'o1', listing_id: 'P2', identifier: 'JP1', variant: 'JP1 Other thing', status: 'removed', tiktok_sku_id: '7701' }),
    ]
    const JOB = (o = {}) => Object.assign({
      kind: 'renamePrefix', id: 'rn-' + Math.random(), mode: 'apply', shop: 'HZ', listingId: 'P1', titleHas: 'Stream',
      from: 'JP', to: 'F', targets: { 9103: 3, 9106: 6, 9107: 7 }, removed: [1, 2],
    }, o)
    // TikTok as assumed: a SKU sent by id with a new value_name and seller_sku keeps its id and takes both.
    const renameEdit = (body) => {
      each(body, (x, sent) => {
        const a = sent.sales_attributes[0]
        if (a.value_name) x.name = a.value_name
        if (sent.seller_sku !== undefined) x.seller = sent.seller_sku
      })
      return { code: 0, data: {} }
    }
    // JP6 sold out and was repriced live; the copy under review lags.
    const rnSetup = (o = {}) => setup(Object.assign({
      v2: [A1, SC, JP3, JP6, JP7],
      v1: [Object.assign({}, A1, { price: '9.90' }), SC, JP3, Object.assign({}, JP6, { price: '7.00', qty: 0 }), JP7],
      rows: ROWS_RN, onEdit: renameEdit,
    }, o))
    const edits = () => tt.writes.filter((w) => w.path.endsWith('/partial_edit'))
    const rowOf = (id) => skuRows.find((r) => r[HEAD.indexOf('sku_id')] === id)
    const field = (id, f) => rowOf(id)[HEAD.indexOf(f)]
    const oneOffLog = () => logRows.filter((r) => r[1] === 'one-off')

    check('one-off: pending are the E1-E5 cost currency fix (10 Dec), first, then the read-only scope check', () => {
      eq(gs.__lookup('ONE_OFF_JOB').map((j) => j.id), ['e1-e5-usd-2026-12-10', 'scope-check-2026-12-10b', 'sister-export-2026-12-10'])
      eq(gs.__lookup('ONE_OFF_JOB')[2].kind, 'sisterExport')
      eq(gs.__lookup('ONE_OFF_JOB')[1].kind, 'scopeCheck')
    })

    check('rename preview: reads, logs each SKU old and new and the payload, and sends NOTHING', () => {
      rnSetup()
      const out = run(JOB({ mode: 'preview' }))
      eq(out.status, 'previewed')
      eq(tt.writes.length, 0, JSON.stringify(tt.writes.map((w) => w.path)))
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.some((l) => l.indexOf('JP6 -> F6 | sku 9106 | now "JP6 Marble Cup Coaster (Dia: 10cm)" [JP6]') === 0 &&
        l.indexOf('new "F6 Marble Cup Coaster (Dia: 10cm)" [F6]') > 0), true, lines.join('\n'))
      eq(lines.some((l) => /^Planned partial_edit: 5 SKUs \(5 read, 0 carried from review\), \d+ bytes, 3 renamed/.test(l)), true, lines.join('\n'))
      eq(lines.some((l) => /every check passed$/.test(l)), true, lines.join('\n'))
      eq(lines.some((l) => /^SKUs row r1 \(removed\) JP1 -> F1/.test(l)), true)
      eq(field('r6', 'identifier'), 'JP6', 'the Sheet is not touched')
      eq(authState.props.SEQ_P1_F, undefined)
    })

    check('rename apply: one partial_edit keeping every SKU, live prices and stock, photos; only the 3 renamed', () => {
      rnSetup()
      const out = run(JOB())
      eq(out.status, 'applied', JSON.stringify(oneOffLog().map((r) => r[4] + ' | ' + r[5])))
      eq(edits().length, 1)
      const body = edits()[0].body
      eq(body.skus.map((x) => x.id), ['9001', '9003', '9103', '9106', '9107'], 'every SKU, by id, none added')
      const by = (id) => body.skus.find((x) => x.id === id)
      eq(by('9001'), { id: '9001', seller_sku: 'A1', price: { amount: '9.90', currency: 'SGD' },
        inventory: [{ warehouse_id: 'W1', quantity: 10 }],
        sales_attributes: [{ id: '100089', value_id: 'v9001', sku_img: { uri: 'img9001' } }] }, 'kept as is, at its live price')
      eq(by('9003'), { id: '9003', price: { amount: '7.50', currency: 'SGD' }, inventory: [{ warehouse_id: 'W1', quantity: 4 }],
        sales_attributes: [{ id: '100089', value_id: 'v9003', sku_img: { uri: 'img9003' } }] }, 'Seller Center SKU, no seller_sku')
      eq(by('9106'), { id: '9106', seller_sku: 'F6', price: { amount: '7.00', currency: 'SGD' },
        inventory: [{ warehouse_id: 'W1', quantity: 0 }],
        sales_attributes: [{ id: '100089', sku_img: { uri: 'img9106' }, value_name: 'F6 Marble Cup Coaster (Dia: 10cm)' }] },
        'renamed by name, no old value_id; live price and the sold-out 0')
      eq(by('9103').sales_attributes[0].value_name, 'F3 Scented candles 3set of 4pcs each box')
      eq([by('9103').seller_sku, by('9107').seller_sku], ['F3', 'F7'])
      // Against the plain restatement of the same read: only the targets differ, and only by name and seller_sku.
      const v = gs.productVersions_('HZ', 'P1')
      const plain = plainPayload(gs.pricedFromLive_(v.pending, v.buyable), [], {})
      eq(plain.skus.length, body.skus.length)
    })

    check('rename apply: only the targets differ from a plain restatement, and only by name and seller_sku', () => {
      rnSetup()
      const before = gs.productVersions_('HZ', 'P1')
      const plain = plainPayload(gs.pricedFromLive_(before.pending, before.buyable), [], {})
      tt.writes = []
      run(JOB())
      const body = edits()[0].body
      const diff = body.skus.filter((x, i) => JSON.stringify(x) !== JSON.stringify(plain.skus[i])).map((x) => x.id)
      eq(diff, ['9103', '9106', '9107'])
      body.skus.forEach((x, i) => {
        const y = JSON.parse(JSON.stringify(x))
        y.seller_sku = plain.skus[i].seller_sku
        y.sales_attributes[0] = plain.skus[i].sales_attributes[0]
        eq(y, plain.skus[i])
      })
    })

    check('rename apply: the SKUs tab rows and the counters, nothing else', () => {
      rnSetup()
      run(JOB())
      eq(['r1', 'r2', 'r3', 'r6', 'r7'].map((id) => field(id, 'identifier')), ['F1', 'F2', 'F3', 'F6', 'F7'])
      eq(field('r6', 'variant'), 'F6 Marble Cup Coaster (Dia: 10cm)')
      eq(field('r1', 'variant'), 'F1 2 set Knock down 90L with free gift')
      eq(field('r2', 'variant'), 'F2 Squishies and clicker for Rahma')
      eq(field('r1', 'title'), 'F1-Knock down', 'a title carrying the code')
      eq(field('r3', 'title'), 'Marble Tableware', 'a title without it is left alone')
      eq([field('r1', 'status'), field('r2', 'status'), field('r6', 'status')], ['removed', 'removed', 'pushed'])
      eq(field('r6', 'tiktok_sku_id'), '9106', 'the SKU id is kept')
      eq([field('o1', 'identifier'), field('o1', 'variant')], ['JP1', 'JP1 Other thing'], 'another listing untouched')
      eq(field('s1', 'identifier'), 'A1')
      eq([authState.props.SEQ_P1_F, authState.props.SEQ_P1_JP], ['7', '7'])
      eq(gs.reserveIdentifier_('P1', 'F').identifier, 'F8', 'the next F follows the renamed ones')
      eq(gs.reserveIdentifier_('P1', 'JP').identifier, 'JP8', 'a JP typed by habit never reuses an old number')
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.some((l) => /^3 of 3 renames confirmed; 5 SKUs on the listing now \(5 before\)$/.test(l)), true, lines.join('\n'))
      eq(lines.some((l) => /^JP6 -> F6 \| under review now: "F6 Marble Cup Coaster \(Dia: 10cm\)" \[F6\]/.test(l)), true)
      eq(lines.some((l) => /^SKUs tab: 5 of 5 rows renamed/.test(l)), true)
    })

    check('rename apply runs once: the same id again does nothing', () => {
      rnSetup()
      const job = JOB()
      run(job)
      tt.writes = []
      eq(run(job).status, 'done')
      eq(tt.writes.length, 0)
    })

    const refusedCleanly = (o, jobO, re) => {
      rnSetup(o)
      const out = run(JOB(jobO))
      eq(out.status, 'refused', JSON.stringify(out))
      eq(edits().length, 0, 'nothing sent')
      eq(field('r6', 'identifier'), 'JP6', 'the Sheet is not touched')
      eq(authState.props.SEQ_P1_F, undefined)
      const last = oneOffLog().map((r) => r[4]).filter((l) => /^NOTHING SENT/.test(l))
      eq(last.length, 1)
      eq(re.test(last[0]), true, last[0])
    }

    check('rename apply refuses when a target is missing from the listing', () => {
      refusedCleanly({ v2: [A1, SC, JP3, JP6], v1: [A1, SC, JP3, JP6] }, {}, /JP7 \(sku 9107\) is not on the listing/)
    })

    check('rename apply refuses when a target is already renamed', () => {
      const done6 = Object.assign({}, JP6, { seller: 'F6', name: 'F6 Marble Cup Coaster (Dia: 10cm)' })
      refusedCleanly({ v2: [A1, SC, JP3, done6, JP7], v1: [A1, SC, JP3, done6, JP7] }, {}, /JP6 \(sku 9106\) is already renamed/)
    })

    check('rename apply refuses when a target is live but its name no longer starts with its code', () => {
      const odd = Object.assign({}, JP7, { name: 'JP17 Epoxy Coaster' })
      refusedCleanly({ v2: [A1, SC, JP3, JP6, odd], v1: [A1, SC, JP3, JP6, odd] }, {}, /does not start with "JP7 "/)
    })

    check('rename apply refuses when another SKU carries a JP code, or already has a new code', () => {
      const JP9 = { id: '9109', seller: 'JP9', name: 'JP9 Plate', price: '5.00', qty: 1 }
      refusedCleanly({ v2: [A1, SC, JP3, JP6, JP7, JP9], v1: [A1, SC, JP3, JP6, JP7, JP9] }, {}, /carries a JP code and is not a target/)
      const F6 = { id: '9206', seller: 'F6', name: 'F6 Bowl', price: '5.00', qty: 1 }
      refusedCleanly({ v2: [A1, SC, JP3, JP6, JP7, F6], v1: [A1, SC, JP3, JP6, JP7, F6] }, {}, /already has the seller_sku JP6 would get/)
    })

    check('rename apply refuses when the SKUs tab already has a new code, or the wrong listing is named', () => {
      refusedCleanly({ rows: ROWS_RN.concat([ours({ sku_id: 'x', identifier: 'F2', status: 'failed' })]) }, {}, /F2 already exists on this listing/)
      refusedCleanly({}, { titleHas: 'Manu' }, /wrong listing\?/)
    })

    check('rename apply: TikTok refusing the edit changes nothing of ours', () => {
      rnSetup({ onEdit: () => ({ code: 12052251, message: 'A value for sale attribute is already in use' }) })
      const out = run(JOB())
      eq(out.status, 'refused-by-tiktok')
      eq(edits().length, 1)
      eq(field('r6', 'identifier'), 'JP6')
      eq(authState.props.SEQ_P1_F, undefined)
    })

    check('rename apply: TikTok answering 0 but showing no rename changes nothing of ours', () => {
      rnSetup({ onEdit: () => ({ code: 0, data: {} }) })
      const out = run(JOB())
      eq(out.status, 'not-confirmed', JSON.stringify(out))
      eq(edits().length, 1)
      eq(['r1', 'r2', 'r3', 'r6', 'r7'].map((id) => field(id, 'identifier')), ['JP1', 'JP2', 'JP3', 'JP6', 'JP7'])
      eq(field('r6', 'variant'), 'JP6 Marble Cup Coaster (Dia: 10cm)')
      eq([authState.props.SEQ_P1_F, authState.props.SEQ_P1_JP], [undefined, undefined])
      eq(oneOffLog().some((r) => /shows none of the renames/.test(r[4])), true)
    })

    check('rename apply: only the confirmed renames reach the SKUs tab; removed rows and counters wait for all', () => {
      // TikTok takes every name, but keeps JP7's seller_sku.
      rnSetup({ onEdit: (body) => {
        renameEdit(body)
        ;[tt.v1, tt.v2].forEach((v) => v.skus.forEach((x) => { if (x.id === '9107') x.seller = 'JP7' }))
        return { code: 0, data: {} }
      } })
      const out = run(JOB())
      eq(out.status, 'partly-applied', JSON.stringify(out))
      eq(['r3', 'r6', 'r7'].map((id) => field(id, 'identifier')), ['F3', 'F6', 'JP7'])
      eq(field('r7', 'variant'), 'JP7 Epoxy Coaster')
      eq(['r1', 'r2'].map((id) => field(id, 'identifier')), ['JP1', 'JP2'])
      eq([authState.props.SEQ_P1_F, authState.props.SEQ_P1_JP], [undefined, undefined])
      eq(oneOffLog().some((r) => /^Only 2 of 3 renames confirmed/.test(r[4])), true)
    })

    check('rename apply: TikTok giving SKU 9106 a new id is logged and the row follows it', () => {
      rnSetup({ onEdit: (body) => {
        renameEdit(body)
        ;[tt.v1, tt.v2].forEach((v) => v.skus.forEach((x) => { if (x.id === '9106') x.id = '9996' }))
        return { code: 0, data: {} }
      } })
      run(JOB())
      eq(field('r6', 'tiktok_sku_id'), '9996')
      eq(oneOffLog().some((r) => /sku 9106 NEW ID 9996/.test(r[4])), true)
    })

    check('rename: an order sold as JP6 is exported and costed as F6, by its TikTok id', () => {
      const cur = gs.__lookup('currentIdentifiers_')([
        { status: 'pushed', tiktok_sku_id: '9106', identifier: 'F6' },
        { status: 'removed', tiktok_sku_id: '8801', identifier: 'F1' },
        { status: 'pushed', tiktok_sku_id: '5', identifier: 'A5' }, { status: 'removed', tiktok_sku_id: '5', identifier: 'B5' },
        { status: 'failed', tiktok_sku_id: '6', identifier: 'C6' },
      ])
      eq(cur, { 9106: 'F6', 8801: 'F1' }, 'an id two identifiers hold names neither; a failed row names none')
      const relabel = gs.__lookup('withCurrentIdentifier_')
      eq(relabel({ sku_id: '9106', seller_sku: 'JP6' }, cur), { sku_id: '9106', seller_sku: 'F6', sold_as: 'JP6' })
      eq(relabel({ sku_id: '5', seller_sku: 'A5' }, cur), { sku_id: '5', seller_sku: 'A5' })
      const listings = [{ listing_id: 'P1' }]
      gs.attachCostTotals_(listings, [
        { order_id: 'o1', listing_id: 'P1', seller_sku: 'JP6', sku_id: '9106', sale_price: '8', status: 'DELIVERED', quantity: 2 },
      ], {}, () => ({ costs: { F6: { cost: 3, currency: 'SGD' } }, rows: [{ tiktok_sku_id: '9106', identifier: 'F6' }] }))
      eq(listings[0].cost_total, { amount: 6, currency: 'SGD', amounts: { SGD: 6 }, costed_units: 2, units: 2 })
    })

    // ── one-off: code a Seller Center listing H1..HN and prefix its title (door knob, 9 Dec) ──

    const KTITLE = 'Door Knob Premium Brass and Crystal Handles for Interior Doors'
    const K1 = { id: '7001', seller: '', name: 'Brass Door Knob Round', price: '25.00', qty: 3 }
    const K2 = { id: '7002', seller: 'DK-2', name: 'A4 Black Door Knob', price: '28.00', qty: 0 }
    const K3 = { id: '7003', seller: '', name: 'Crystal Knob', price: '30.00', qty: 5 }
    const CODES = { 7001: 1, 7002: 2, 7003: 3 }
    const CJOB = (o = {}) => Object.assign({
      kind: 'codeListing', id: 'code-' + Math.random(), mode: 'apply', shop: 'HZ', listingId: 'P1',
      prefix: 'H', titlePrefix: '(H) ', codes: CODES,
    }, o)
    // TikTok as assumed: names and seller_skus land on both versions at once; a title waits in review.
    const codeEdit = (body) => {
      each(body, (x, sent) => {
        sent.sales_attributes.forEach((a, i) => {
          if (a.value_name === undefined) return
          if (i === 0) x.name = a.value_name
          else x.extra = x.extra.map((e, j) => (j === i - 1 ? Object.assign({}, e, { value_name: a.value_name, value_id: undefined }) : e))
        })
        if (sent.seller_sku !== undefined) x.seller = sent.seller_sku
      })
      if (body.title) tt.v2.title = body.title
      return { code: 0, data: {} }
    }
    // K1 was repriced and sold one live; the copy under review lags.
    const kSetup = (o = {}) => setup(Object.assign({
      v2: [K1, K2, K3], v1: [Object.assign({}, K1, { price: '22.00', qty: 2 }), K2, K3],
      rows: [], title: KTITLE, onEdit: codeEdit,
    }, o))
    const listingIds = () => tt.listingRows.map((r) => r[gs.__realHeaders.Listings.indexOf('listing_id')])

    check('findProducts: pages the search, logs only titles with a keyword, every SKU, and sends nothing', () => {
      kSetup({ search: (token, body) => {
        if (body.status !== 'ACTIVATE') return { code: 0, data: { products: [] } }
        if (!token) return { code: 0, data: { next_page_token: 'pg2', products: [
          { id: 'P1', title: KTITLE, status: 'ACTIVATE', skus: [{}, {}, {}] },
          { id: 'P9', title: '(H) INDIA Live Stream | HOUZE Dec 2026', status: 'ACTIVATE', skus: [{}] },
        ] } }
        return { code: 0, data: { products: [{ id: 'P8', title: 'Walnut DOORKNOB set', status: 'ACTIVATE', skus: [] }] } }
      } })
      const out = run({ kind: 'findProducts', id: 'f-' + Math.random(), mode: 'preview', shop: 'HZ',
        keywords: ['door knob', 'doorknob', 'knob', 'door handle'], statuses: ['ACTIVATE', 'PENDING'] })
      eq(out.status, 'previewed', JSON.stringify(out))
      eq([out.scanned, out.matches], [3, 2])
      eq(tt.writes.length, 0, JSON.stringify(tt.writes.map((w) => w.path)))
      eq(tt.searches.map((x) => [x.body.status, x.token]), [['ACTIVATE', ''], ['ACTIVATE', 'pg2'], ['PENDING', '']])
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.some((l) => l.indexOf('Product P1 "' + KTITLE + '" | status ACTIVATE | 3 SKUs | matched "door knob" | NOT in the app') === 0), true, lines.join('\n'))
      eq(lines.some((l) => l.indexOf('P9') >= 0 && /^Product/.test(l)), false, 'the (H) INDIA listing is not a door knob')
      eq(lines.some((l) => /^Product P8 .*could not read it/.test(l)), true, 'a match that cannot be read is logged, not thrown')
      eq(lines.some((l) => l === '  P1 SKU 7001 | seller_sku "" | Design=Brass Door Knob Round | price 22.00 (live) | stock 2 (live) | image yes'), true, lines.join('\n'))
      eq(lines.some((l) => /^  P1 SKU 7002 \| seller_sku "DK-2" \| Design=A4 Black Door Knob \| price 28.00 \(live\) \| stock 0/.test(l)), true)
      eq(lines.some((l) => l.indexOf('  P1 codes in read order') === 0 && l.indexOf('{"7001":1,"7002":2,"7003":3}') > 0), true)
      eq(lines.some((l) => /^Searched ACTIVATE, PENDING: 3 products, 2 with/.test(l)), true, lines.join('\n'))
      eq(tt.listingRows.length, 0)
    })

    check('findProducts: a search TikTok refuses is logged as incomplete, never thrown', () => {
      kSetup({ search: () => ({ code: 36009002, message: 'Too many requests' }) })
      const out = run({ kind: 'findProducts', id: 'f-' + Math.random(), mode: 'preview', shop: 'HZ', keywords: ['knob'] })
      eq(out.status, 'previewed')
      eq(oneOffLog().some((r) => /INCOMPLETE: ACTIVATE: page 1 refused/.test(r[4]) && r[5] === 'problems'), true)
    })

    check('findProducts: searches WITHOUT the script lock (phones keep writing), and still runs only once', () => {
      const held = []
      kSetup({ search: () => { held.push(gs.__lookup('HELD_')); return { code: 0, data: { products: [
        { id: 'P1', title: KTITLE, status: 'ACTIVATE', skus: [{}, {}, {}] }] } } } })
      const job = { kind: 'findProducts', id: 'f-' + Math.random(), mode: 'preview', shop: 'HZ', keywords: ['knob'] }
      eq(run(job).status, 'previewed')
      eq(held, [false], 'the lock is not held while searching')
      eq(authState.props.ONE_OFF_DONE, job.id, 'claimed before it ran')
      eq(run(job).status, 'done')
      eq(tt.searches.length, 1, 'the second tick searched nothing')
    })

    check('findProducts: out of time, matches are listed by title only and the summary row is still written', () => {
      kSetup({ search: () => ({ code: 0, data: { products: [{ id: 'P1', title: KTITLE, status: 'ACTIVATE', skus: [{}] }] } }) })
      const keep = gs.__lookup('FIND_TOTAL_MS')
      gs.__lookup('FIND_TOTAL_MS = -1')
      try {
        run({ kind: 'findProducts', id: 'f-' + Math.random(), mode: 'preview', shop: 'HZ', keywords: ['knob'] })
      } finally { gs.__lookup('FIND_TOTAL_MS = ' + keep) }
      const lines = oneOffLog().map((r) => r[4])
      eq(tt.reads, 0, 'no product read in full')
      eq(lines.some((l) => /^Product P1 .*not read in full \(out of time\)$/.test(l)), true, lines.join('\n'))
      eq(lines.some((l) => /^Searched ACTIVATE: 1 products, 1 with .*INCOMPLETE: P1 not read in full: out of time/.test(l)), true, lines.join('\n'))
    })

    check('codeListing names and title: a leading code is replaced, the title prefixed once', () => {
      const name = gs.__lookup('codedName_')
      eq(name('Brass Door Knob Round', 'H', 1), 'H1 Brass Door Knob Round')
      eq(name('A4 Black Door Knob', 'H', 2), 'H2 Black Door Knob')
      eq(name('JP12  Glass knob', 'H', 12), 'H12 Glass knob')
      eq(name('4 inch knob', 'H', 3), 'H3 4 inch knob', 'a number alone is not a code')
      eq(name('Abcd5 knob', 'H', 3), 'H3 Abcd5 knob', 'four letters is not a code')
      eq(name('a4 knob', 'H', 3), 'H3 a4 knob', 'lower case is not a code')
      const title = gs.__lookup('codedTitle_')
      eq(title(KTITLE, '(H) '), '(H) ' + KTITLE)
      eq(title('(H) ' + KTITLE, '(H) '), '(H) ' + KTITLE)
      eq(title('(H)' + KTITLE, '(H) '), '(H)' + KTITLE, 'never doubled, nothing stripped')
    })

    check('codeListing preview: logs each SKU old and new, the title and the payload, and sends NOTHING', () => {
      kSetup()
      const out = run(CJOB({ mode: 'preview' }))
      eq(out.status, 'previewed')
      eq(tt.writes.length, 0, JSON.stringify(tt.writes.map((w) => w.path)))
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.some((l) => l.indexOf('H1 | sku 7001 | now "Brass Door Knob Round" [] | new "H1 Brass Door Knob Round" [H1] | 22.00, 2 in stock') === 0), true, lines.join('\n'))
      eq(lines.some((l) => l.indexOf('H2 | sku 7002 | now "A4 Black Door Knob" [DK-2] | new "H2 Black Door Knob" [H2]') === 0), true)
      eq(lines.some((l) => l === 'Title: "' + KTITLE + '" -> "(H) ' + KTITLE + '"'), true)
      eq(lines.some((l) => l === 'H2: seller_sku "DK-2" is replaced.'), true)
      eq(lines.some((l) => /^Planned partial_edit: 3 SKUs \(3 read\), title changed, attribute "Design"/.test(l)), true, lines.join('\n'))
      eq(lines.some((l) => /every check passed$/.test(l)), true, lines.join('\n'))
      eq([tt.listingRows.length, authState.props.SEQ_P1_H], [0, undefined])
    })

    check('codeListing apply: one partial_edit, every SKU at its live price, stock and photo; only names, seller_skus and title change', () => {
      kSetup()
      const before = gs.productVersions_('HZ', 'P1')
      const plain = plainPayload(gs.pricedFromLive_(before.pending, before.buyable), [], {})
      tt.writes = []
      const out = run(CJOB())
      eq(out.status, 'applied', JSON.stringify(oneOffLog().map((r) => r[4] + ' | ' + r[5])))
      eq(edits().length, 1)
      const body = edits()[0].body
      eq(Object.keys(body).sort(), ['skus', 'title'])
      eq(body.title, '(H) ' + KTITLE)
      eq(body.skus.map((x) => x.id), ['7001', '7002', '7003'], 'every SKU, by id, none added')
      eq(body.skus[0], { id: '7001', seller_sku: 'H1', price: { amount: '22.00', currency: 'SGD' },
        inventory: [{ warehouse_id: 'W1', quantity: 2 }],
        sales_attributes: [{ id: '100089', sku_img: { uri: 'img7001' }, value_name: 'H1 Brass Door Knob Round' }] },
        'live price and stock, photo kept, renamed by name with no old value_id')
      eq(body.skus[1].inventory, [{ warehouse_id: 'W1', quantity: 0 }], 'the sold-out 0 is echoed')
      eq(body.skus.map((x) => [x.seller_sku, x.sales_attributes[0].value_name]),
        [['H1', 'H1 Brass Door Knob Round'], ['H2', 'H2 Black Door Knob'], ['H3', 'H3 Crystal Knob']])
      body.skus.forEach((x, i) => {
        const y = JSON.parse(JSON.stringify(x))
        y.seller_sku = plain.skus[i].seller_sku
        if (y.seller_sku === undefined) delete y.seller_sku
        y.sales_attributes[0] = plain.skus[i].sales_attributes[0]
        eq(y, plain.skus[i], 'nothing else differs on ' + x.id)
      })
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.some((l) => /^3 of 3 codes confirmed, title confirmed; 3 SKUs on the listing now \(3 before\)$/.test(l)), true, lines.join('\n'))
    })

    check('codeListing apply: the listing is added to the Listings tab once, and the counter makes the next code H4', () => {
      kSetup()
      run(CJOB())
      eq(listingIds(), ['P1'])
      const H = gs.__realHeaders.Listings
      eq([tt.listingRows[0][H.indexOf('shop_id')], tt.listingRows[0][H.indexOf('product_name')]], ['HZ', '(H) ' + KTITLE])
      eq(authState.props.SEQ_P1_H, '3')
      eq(gs.reserveIdentifier_('P1', 'H').identifier, 'H4')
      eq(skuRows.length, 0, 'no SKUs-tab rows: addListing writes none')
      // Already on the list: not added again.
      kSetup({ listings: [{ listing_id: 'P1', shop_id: 'HZ', brand: 'HOUZE', product_name: 'old', created_at: '2026-12-01T00:00:00Z' }] })
      run(CJOB())
      eq(listingIds(), ['P1'])
      eq(oneOffLog().some((r) => /^Listings tab: already there/.test(r[4])), true)
      eq(authState.props.SEQ_P1_H, '3')
    })

    check('codeListing apply: a title already prefixed is not sent, and not doubled', () => {
      kSetup({ title: '(H) ' + KTITLE })
      const out = run(CJOB())
      eq(out.status, 'applied', JSON.stringify(oneOffLog().map((r) => r[4] + ' | ' + r[5])))
      eq(Object.keys(edits()[0].body), ['skus'])
      eq(tt.v2.title, '(H) ' + KTITLE)
    })

    check('codeListing apply on a multi-attribute listing renames only the attribute that differs per SKU', () => {
      const M = (k, model) => Object.assign({}, k, { vid: 'gold', name: 'Gold',
        extra: [{ id: '200', name: 'Model', value_id: 'm' + k.id, value_name: model }] })
      const ms = [M(K1, 'Round knob'), M(K2, 'Lever'), M(K3, 'Crystal')]
      kSetup({ v2: ms, v1: ms })
      const out = run(CJOB())
      eq(out.status, 'applied', JSON.stringify(oneOffLog().map((r) => r[4] + ' | ' + r[5])))
      const body = edits()[0].body
      eq(body.skus[0].sales_attributes, [{ id: '100089', value_id: 'gold', sku_img: { uri: 'img7001' } }, { id: '200', value_name: 'H1 Round knob' }])
      eq(body.skus.map((x) => x.sales_attributes[1].value_name), ['H1 Round knob', 'H2 Lever', 'H3 Crystal'])
      eq(body.skus.map((x) => x.sales_attributes[0].value_id), ['gold', 'gold', 'gold'], 'the shared Design is kept by id')
    })

    const codeRefused = (o, jobO, re) => {
      kSetup(o)
      const out = run(CJOB(jobO))
      eq(out.status, 'refused', JSON.stringify(out))
      eq(edits().length, 0, 'nothing sent')
      eq([tt.listingRows.length, authState.props.SEQ_P1_H], [0, undefined], 'nothing recorded')
      const last = oneOffLog().map((r) => r[4]).filter((l) => /^NOTHING SENT/.test(l))
      eq(last.length, 1)
      eq(re.test(last[0]), true, last[0])
    }

    check('codeListing apply refuses a live SKU missing from the codes, or a code for a SKU not there', () => {
      codeRefused({}, { codes: { 7001: 1, 7002: 2 } }, /SKU 7003 "Design=Crystal Knob" \[\] is on the listing but not in job.codes/)
      codeRefused({}, { codes: { 7001: 1, 7002: 2, 7003: 3, 7009: 4 } }, /job.codes names SKU 7009 \(H4\), which is not on the listing/)
      codeRefused({ v1: [K1, K2] }, {}, /SKU 7003 "Design=Crystal Knob" is not live yet/)
    })

    check('codeListing apply refuses codes that are not 1..N each once', () => {
      codeRefused({}, { codes: { 7001: 1, 7002: 1, 7003: 3 } }, /H1 is given to two SKUs \(7001 and 7002\)/)
      codeRefused({}, { codes: { 7001: 1, 7002: 2, 7003: 4 } }, /No SKU has H3/)
      codeRefused({}, { codes: { 7001: 1, 7002: 2, 7003: 2.5 } }, /not a whole number/)
    })

    check('codeListing apply refuses when a SKU already carries a target name or code', () => {
      codeRefused({ v2: [K1, K2, Object.assign({}, K3, { seller: 'H1' })] }, {}, /SKU 7003 already has seller_sku H1/)
      const done = Object.assign({}, K2, { name: 'H2 Black Door Knob' })
      codeRefused({ v2: [K1, done, K3], v1: [K1, done, K3] }, {}, /SKU 7002 is already named "H2 Black Door Knob"/)
    })

    check('codeListing apply refuses a listing that is not ACTIVATE', () => {
      codeRefused({ v1status: 'SELLER_DEACTIVATED' }, {}, /The listing is SELLER_DEACTIVATED, not ACTIVATE/)
      codeRefused({ v1: null }, {}, /No live version on TikTok/)
    })

    check('codeListing apply refuses a title the prefix would push past TikTok\'s limit', () => {
      const long = 'Door knob ' + 'x'.repeat(gs.__lookup('TITLE_MAX') - 'Door knob '.length - 2)
      codeRefused({ title: long }, {}, /breaks TikTok's title rules: Title must be at most 255 characters/)
    })

    check('codeListing apply refuses a multi-attribute listing where the naming attribute is ambiguous', () => {
      const A = (k, color) => Object.assign({}, k, { extra: [{ id: '300', name: 'Color', value_id: 'c' + k.id, value_name: color }] })
      const amb = [A(K1, 'Gold'), A(K2, 'Black'), A(K3, 'Clear')]
      codeRefused({ v2: amb, v1: amb }, {}, /Cannot tell which attribute to rename: .*Design, Color.*2 of them \(Design, Color\) differ.*ambiguous/)
      const S = (k) => Object.assign({}, k, { vid: 'gold', name: 'Gold', extra: [{ id: '300', name: 'Size', value_id: 's1', value_name: 'One' }] })
      const none = [S(K1), Object.assign(S(K2), { extra: [{ id: '300', name: 'Size', value_id: 's2', value_name: 'Two' }] }), S(K3)]
      codeRefused({ v2: none, v1: none }, {}, /Cannot tell which attribute to rename/)
    })

    check('codeListing apply: TikTok refusing the edit records nothing', () => {
      kSetup({ onEdit: () => ({ code: 12052251, message: 'A value for sale attribute is already in use' }) })
      eq(run(CJOB()).status, 'refused-by-tiktok')
      eq(edits().length, 1)
      eq([tt.listingRows.length, authState.props.SEQ_P1_H], [0, undefined])
    })

    check('codeListing apply: TikTok answering 0 with no change shown records nothing', () => {
      kSetup({ onEdit: () => ({ code: 0, data: {} }) })
      eq(run(CJOB()).status, 'not-confirmed')
      eq([tt.listingRows.length, authState.props.SEQ_P1_H], [0, undefined])
      eq(oneOffLog().some((r) => /read-back shows 0 of 3 codes/.test(r[4])), true)
    })

    check('codeListing apply runs once: the same id again does nothing', () => {
      kSetup()
      const job = CJOB()
      run(job)
      tt.writes = []
      eq(run(job).status, 'done')
      eq(tt.writes.length, 0)
    })

    // ── one-off: a unit cost on every coded Seller Center variation (door knobs, US$2.00, 9 Dec) ──

    const D1 = { id: '7001', seller: 'K1', name: 'K1 Brass Door Knob Round', price: '25.00', qty: 3 }
    const D2 = { id: '7002', seller: 'K2', name: 'K2 Black Door Knob', price: '28.00', qty: 0 }
    const D3 = { id: '7003', seller: 'K3', name: 'K3 Crystal Knob', price: '30.00', qty: 5 }
    const SJOB = (o = {}) => Object.assign({
      kind: 'seedSkuCosts', id: 'seed-' + Math.random(), mode: 'apply', shop: 'HZ', listingId: 'P1',
      prefix: 'K', cost: '2.00', currency: 'USD',
    }, o)
    const sSetup = (o = {}) => setup(Object.assign({ v2: [D1, D2, D3], rows: [], title: '(K) ' + KTITLE }, o))
    // The stub keeps appended rows apart; land them in the tab as the Sheet would.
    const land = () => {
      tt.appended.forEach((r) => skuRows.push(r))
      tt.appended = []
      gs.invalidateRead_()
      cacheState.store = {}
    }
    const U = gs.__lookup('Utilities')
    const realUuid = U.getUuid
    let uuidN = 0
    const seeded = (fn) => { U.getUuid = () => 'seed-uuid-' + (++uuidN); try { return fn() } finally { U.getUuid = realUuid } }
    const costLines = () => logRows.filter((r) => r[2] === 'set_cost').map((r) => [r[1], r[3], r[4], r[5]])
    const appendedAs = (i, f) => tt.appended[i][HEAD.indexOf(f)]

    check('seedSkuCosts: kind added', () => {
      eq(typeof gs.__lookup('seedSkuCosts_'), 'function')
    })

    check('seedSkuCosts preview: logs each SKU and the cost it would get, and writes NOTHING', () => {
      sSetup()
      const out = seeded(() => run(SJOB({ mode: 'preview' })))
      eq(out, { status: 'previewed', toWrite: 3, existing: 0 })
      eq([tt.writes.length, tt.appended.length, costLines().length], [0, 0, 0])
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.some((l) => l === 'K1 | sku 7001 | "K1 Brass Door Knob Round" [K1] | 25.00, 3 in stock | no row yet | cost (none) -> US$2.00'), true, lines.join('\n'))
      eq(lines.some((l) => /3 row\(s\) to write at US\$2\.00, 0 already there \| every check passed$/.test(l)), true, lines.join('\n'))
    })

    check('seedSkuCosts apply: one confirmed row per coded SKU, at the cost, logged as set_cost; TikTok untouched', () => {
      sSetup()
      const out = seeded(() => run(SJOB()))
      eq(out, { status: 'applied', written: 3, existing: 0 }, JSON.stringify(oneOffLog().map((r) => r[4])))
      eq(tt.writes.length, 0, 'nothing sent to TikTok')
      eq(tt.appended.length, 3)
      eq(tt.appended.map((r, i) => [appendedAs(i, 'identifier'), appendedAs(i, 'tiktok_sku_id'), appendedAs(i, 'variant'),
        appendedAs(i, 'cost'), appendedAs(i, 'cost_currency'), appendedAs(i, 'status')]),
      [['K1', '7001', 'K1 Brass Door Knob Round', '2.00', 'USD', 'pushed'], ['K2', '7002', 'K2 Black Door Knob', '2.00', 'USD', 'pushed'],
        ['K3', '7003', 'K3 Crystal Knob', '2.00', 'USD', 'pushed']])
      const r0 = (f) => appendedAs(0, f)
      eq([r0('listing_id'), r0('shop_id'), r0('brand'), r0('tiktok_product_id'), r0('created_by'), r0('price'), r0('stock')],
        ['P1', 'HZ', 'HOUZE', 'P1', 'one-off', '25.00', 3])
      eq([r0('pushed_at'), r0('tiktok_image_uri'), r0('photo_url'), r0('photo_thumb_url'), r0('idempotency_key'), r0('removed_at')], ['', '', '', '', '', ''])
      eq(Boolean(r0('confirmed_at')) && r0('confirmed_at') === r0('created_at'), true, 'confirmed, so never carried')
      eq(new Set(tt.appended.map((r, i) => appendedAs(i, 'sku_id'))).size, 3, 'each its own sku_id')
      eq(costLines(), [['one-off', 'P1', 'K1 cost: (none) -> US$2.00', 'ok'], ['one-off', 'P1', 'K2 cost: (none) -> US$2.00', 'ok'],
        ['one-off', 'P1', 'K3 cost: (none) -> US$2.00', 'ok']])
    })

    check('seedSkuCosts: TikTok is read without the script lock; the lock is held for the Sheet write', () => {
      sSetup()
      const held = []
      const fetcherNow = gs.__getUrlFetch()
      gs.__setUrlFetch({ fetch: (u, o) => { held.push(gs.__lookup('HELD_')); return fetcherNow.fetch(u, o) },
        fetchAll: (b) => { held.push(gs.__lookup('HELD_')); return fetcherNow.fetchAll(b) } })
      const before = lockState.acquisitions
      seeded(() => run(SJOB()))
      eq(held.length > 0 && held.every((h) => h === false), true, JSON.stringify(held))
      eq(lockState.acquisitions - before, 2, 'one to claim the job, one for the write')
      eq(tt.appended.length, 3)
    })

    check('seedSkuCosts: a second run (or a SKU that already has its row) writes nothing more', () => {
      sSetup()
      seeded(() => run(SJOB()))
      land()
      const out = seeded(() => run(SJOB()))
      eq(out, { status: 'nothing-to-do', written: 0, existing: 3 })
      eq(tt.appended.length, 0)
      eq(skuRows.length, 3)
      // One already there, at its own cost: kept; the others written.
      sSetup({ rows: [ours({ sku_id: 'x2', identifier: 'K2', tiktok_sku_id: '7002', variant: 'K2 Black Door Knob', cost: '1.50', cost_currency: 'SGD', confirmed_at: '2026-12-09T01:00:00Z' })] })
      const part = seeded(() => run(SJOB()))
      eq(part, { status: 'applied', written: 2, existing: 1 })
      eq(tt.appended.map((r, i) => appendedAs(i, 'identifier')), ['K1', 'K3'])
      eq(oneOffLog().some((r) => r[4] === 'K2 | sku 7002 | has row x2 with cost S$1.50: left as it is (change it with Edit cost)'), true)
    })

    const seedRefused = (o, jobO, re) => {
      sSetup(o)
      const out = seeded(() => run(SJOB(jobO)))
      eq(out.status, 'refused', JSON.stringify(out))
      eq([tt.writes.length, tt.appended.length, costLines().length], [0, 0, 0], 'nothing written')
      const last = oneOffLog().map((r) => r[4]).filter((l) => /^NOTHING WRITTEN/.test(l))
      eq(last.length, 1)
      eq(re.test(last[0]), true, last[0])
    }

    check('seedSkuCosts refuses a listing that is not ACTIVATE', () => {
      seedRefused({ v1status: 'SELLER_DEACTIVATED' }, {}, /The listing is SELLER_DEACTIVATED, not ACTIVATE/)
      seedRefused({ v1: null }, {}, /No live version on TikTok/)
    })

    check('seedSkuCosts refuses a SKU with no code, or two that disagree', () => {
      seedRefused({ v2: [D1, D2, Object.assign({}, D3, { seller: '', name: 'Crystal Knob' })] }, {},
        /SKU 7003 "Design=Crystal Knob" \[\] has no single code: no K<n> code in its seller_sku or name/)
      seedRefused({ v2: [D1, D2, Object.assign({}, D3, { seller: 'K4' })] }, {}, /SKU 7003 .*seller_sku says K4 but its name says K3/)
      seedRefused({ v2: [D1, D2, Object.assign({}, D3, { seller: 'KB3', name: 'KB3 Crystal' })] }, {}, /SKU 7003 .*has no single code/)
    })

    check('seedSkuCosts refuses codes that are not unique', () => {
      seedRefused({ v2: [D1, D2, Object.assign({}, D3, { seller: 'K2', name: 'K2 Crystal Knob' })] }, {}, /K2 is on two SKUs \(7002 and 7003\)/)
    })

    check('seedSkuCosts refuses rows that disagree with TikTok, a bad cost, or a count not expected', () => {
      seedRefused({ rows: [ours({ sku_id: 'y1', identifier: 'K1', tiktok_sku_id: '6999', variant: 'K1 old' })] }, {},
        /K1 \(sku 7001\) has 1 row\(s\) that do not match it: row y1 K1 pushed sku 6999/)
      seedRefused({ rows: [ours({ sku_id: 'y2', identifier: 'Z9', tiktok_sku_id: '7002', status: 'removed' })] }, {}, /K2 \(sku 7002\) has 1 row/)
      seedRefused({}, { cost: '2.005' }, /not one the app stores/)
      seedRefused({}, { currency: 'EUR' }, /the currency must be SGD, USD or CNY/)
      seedRefused({}, { expect: 85 }, /3 live variations, not the 85 expected/)
      seedRefused({ v2: [D1, D2, D3, { id: '7004', seller: 'K4', name: 'K4 New', price: '9.00', qty: 1 }], v1: [D1, D2, D3] }, {}, /SKU 7004 .*under review and not live/)
    })

    check('seedSkuCosts: never throws; a run is claimed once', () => {
      sSetup()
      tt.sheetFails = true
      const job = SJOB()
      const out = seeded(() => run(job))
      eq(out.status, 'error', JSON.stringify(out))
      eq(oneOffLog().some((r) => /^failed: .*timed out.*run a new preview with a new id/.test(r[4]) && r[5] === 'error'), true)
      eq(costLines().length, 0, 'no cost logged as set')
      tt.sheetFails = false
      eq(run(job).status, 'done')
    })

    // What the rows give the app: the readers, against the rows as written.
    const seedAndLand = () => { sSetup(); seeded(() => run(SJOB())); land() }

    check('seedSkuCosts rows: costIndex_ yields US$2 for each code (factory sheet and Summary)', () => {
      seedAndLand()
      eq(gs.costIndex_('P1'), { K1: { cost: 2, currency: 'USD' }, K2: { cost: 2, currency: 'USD' }, K3: { cost: 2, currency: 'USD' } })
      // The factory sheet: a line sold before the codes (seller_sku blank) is relabelled by id, then costed.
      const cur = gs.__lookup('currentIdentifiers_')(gs.listSkus_('P1'))
      const v = gs.__lookup('withCurrentIdentifier_')({ sku_id: '7002', seller_sku: '', sold_units: 3 }, cur)
      gs.__lookup('applyCosts_')([v], gs.costIndex_('P1'))
      eq([v.seller_sku, v.cost_each, v.cost_currency], ['K2', 2, 'USD'])
      eq(gs.__lookup('listingCost_')([v]), { by: { USD: 6 }, uncosted: 0 }, 'the Summary cost columns read this')
    })

    check('seedSkuCosts rows: pendingToCarry_ never carries them, even when TikTok\'s read omits them', () => {
      seedAndLand()
      eq(gs.pendingToCarry_('P1', { skus: [] }, null), [])
      eq(gs.pendingToCarry_('P1', gs.productVersions_('HZ', 'P1').pending, null), [])
    })

    check('seedSkuCosts rows: the Orders screen cost total picks them up, by seller_sku or by TikTok id', () => {
      seedAndLand()
      const listings = [{ listing_id: 'P1' }]
      gs.attachCostTotals_(listings, [
        { order_id: 'o1', listing_id: 'P1', seller_sku: 'K1', sku_id: '7001', sale_price: '25', status: 'DELIVERED', quantity: 2 },
        { order_id: 'o2', listing_id: 'P1', seller_sku: '', sku_id: '7003', sale_price: '30', status: 'DELIVERED', quantity: 1 },
      ], {}, (id) => { const rows = gs.listSkus_(id); return { costs: gs.costIndex_(id, rows), rows } })
      eq(listings[0].cost_total, { amount: 6, currency: 'USD', amounts: { USD: 6 }, costed_units: 3, units: 3 })
    })

    check('seedSkuCosts rows: the phone draws them as ours with the cost, stamps nothing, and Edit cost works', () => {
      seedAndLand()
      const st = gs.listingState_('P1')
      const by = (id) => st.variants.find((v) => v.tiktok_sku_id === id) || {}
      eq(st.variants.length, 3, 'each SKU drawn once')
      eq([by('7002').identifier, by('7002').external, by('7002').cost, by('7002').cost_currency, by('7002').state], ['K2', false, '2.00', 'USD', 'live'])
      eq(gs.__lookup('skuRowUpdates_')(gs.listSkus_('P1'), tt.v2.skus.map((x) => gs.productVersions_('HZ', 'P1').pending.skus.find((y) => y.id === x.id)), new Date().toISOString(), Date.now()), [])
      const set = call('setCost', { listing_id: 'P1', identifier: 'K2', tiktok_sku_id: '7002', cost: '2.40', cost_currency: 'USD', expected_before: '2.00', expected_currency: 'USD' })
      eq(set.ok && [set.ok.before_cost, set.ok.cost], ['2', '2.40'], JSON.stringify(set))
      eq(gs.costIndex_('P1').K2, { cost: 2.4, currency: 'USD' })
      eq(gs.costIndex_('P1').K1, { cost: 2, currency: 'USD' }, 'only K2 changed')
    })

    check('seedSkuCosts rows: the next code is K4, and one deleted in Seller Center is marked removed; its restore is refused cleanly', () => {
      seedAndLand()
      eq(gs.reserveIdentifier_('P1', 'K').identifier, 'K4')
      eq(gs.mayBeFull_('P1', 150), false)
      // Taken off in Seller Center: marked removed after the grace, then a restore is refused for want of a photo.
      skuRows.forEach((r) => { r[HEAD.indexOf('confirmed_at')] = new Date(Date.now() - 3600 * 1000).toISOString() })
      gs.invalidateRead_(); cacheState.store = {}
      const after = gs.__lookup('skuRowUpdates_')(gs.listSkus_('P1'), gs.productVersions_('HZ', 'P1').pending.skus.filter((x) => x.id !== '7003'), new Date().toISOString(), Date.now())
      eq(after.map((u) => [u.status, skuRows.find((r) => r[HEAD.indexOf('sku_id')] === u.sku_id)[HEAD.indexOf('identifier')]]), [['removed', 'K3']])
      gs.markSkus_(after)
      gs.invalidateRead_(); cacheState.store = {}
      let err = null
      try { gs.restoreVariation_('P1', 'K3', 1, user) } catch (e) { err = gs.codeOf_(e) }
      eq(err, 'TS-PRD-36')
      eq(tt.writes.length, 0)
      // And the Removed tab does not offer the Restore it would refuse.
      const removed = gs.__lookup('removedVariations_')('P1')
      eq(removed.variants.map((v) => [v.identifier, v.restorable]), [['K3', false]])
    })

    // ── one-off: E1-E5 cost typed as S$5 while the picker defaulted to SGD; it was US$5 (Brien, 10 Dec) ──

    const EL = '1734973177672599534'
    const eRow = (n, o = {}) => ours(Object.assign({ listing_id: EL, sku_id: 'e' + n, identifier: 'E' + n, tiktok_sku_id: '95' + n,
      variant: 'E' + n + ' item', cost: 5, cost_currency: 'SGD', created_at: '2026-12-08T03:00:00Z' }, o))
    const eRows = () => [1, 2, 3, 4, 5].map((n) => eRow(n)).concat([
      eRow(6, { cost: '5', cost_currency: 'SGD' }),                 // not in the job: untouched
      ours({ listing_id: 'P9', sku_id: 'o1', identifier: 'E1', tiktok_sku_id: '8801', cost: '5', cost_currency: 'SGD' }), // another listing
    ])
    const FJOB = (o = {}) => Object.assign({}, gs.__lookup('ONE_OFF_JOB')[0], { id: 'fix-' + Math.random() }, o)
    const eCost = (id) => { const r = skuRows.find((x) => x[HEAD.indexOf('sku_id')] === id); return [String(r[HEAD.indexOf('cost')]), r[HEAD.indexOf('cost_currency')]] }
    const eCostLines = () => logRows.filter((r) => r[2] === 'set_cost').map((r) => [r[1], r[3], r[4], r[5]])

    check('fixCostCurrency: ONE_OFF_JOB[0] is the E1-E5 US$5 job, in apply mode, unchanged', () => {
      const j = gs.__lookup('ONE_OFF_JOB')[0]
      eq([j.kind, j.id, j.mode, j.shop, j.listingId, j.identifiers.join(','), j.cost, j.from, j.to],
        ['fixCostCurrency', 'e1-e5-usd-2026-12-10', 'apply', 'HZ', EL, 'E1,E2,E3,E4,E5', '5', 'SGD', 'USD'])
    })

    check('fixCostCurrency apply: E1-E5 become US$5.00, one set_cost line each, nothing else touched, TikTok untouched', () => {
      setup({ rows: eRows() })
      const out = run(FJOB())
      eq(out, { status: 'applied', changed: ['E1', 'E2', 'E3', 'E4', 'E5'], skipped: [], refused: [] }, JSON.stringify(oneOffLog().map((r) => r[4])))
      ;['e1', 'e2', 'e3', 'e4', 'e5'].forEach((id) => eq(eCost(id), ['5', 'USD'], id))
      eq(eCost('e6'), ['5', 'SGD'], 'E6 is not in the job')
      eq(eCost('o1'), ['5', 'SGD'], 'another listing\'s E1')
      eq(eCostLines(), [1, 2, 3, 4, 5].map((n) => ['one-off', EL, 'E' + n + ' cost: S$5.00 -> US$5.00', 'ok']))
      const lines = oneOffLog().map((r) => r[4])
      eq([1, 2, 3, 4, 5].every((n) => lines.includes('E' + n + ': cost now US$5.00, was S$5.00.')), true, lines.join('\n'))
      eq(lines.includes('5 changed to US$5.00 (E1, E2, E3, E4, E5), 0 already US$5.00, 0 refused.'), true, lines.join('\n'))
      eq([tt.reads, tt.writes.length], [0, 0], 'no TikTok read or write')
      eq(gs.costIndex_(EL).E3, { cost: 5, currency: 'USD' }, 'Orders and the export read US$5')
    })

    check('fixCostCurrency is idempotent: the same id does nothing; a fresh id finds them settled and writes nothing', () => {
      setup({ rows: eRows() })
      const job = FJOB()
      run(job)
      const linesBefore = eCostLines().length
      eq(run(job).status, 'done')
      const again = run(FJOB())
      eq(again, { status: 'nothing-to-do', changed: [], skipped: ['E1', 'E2', 'E3', 'E4', 'E5'], refused: [] })
      eq(eCostLines().length, linesBefore, 'no second set_cost line')
      eq(oneOffLog().some((r) => r[4] === 'E1: already US$5.00. Nothing to do.'), true)
    })

    check('fixCostCurrency refuses, per row, a missing row or a cost that is not S$5.00; the others still change', () => {
      const rows = eRows().filter((r) => r.identifier !== 'E2' || r.listing_id !== EL)   // E2 missing
      rows.find((r) => r.sku_id === 'e3').cost = '6'                                     // E3 changed since: S$6
      rows.find((r) => r.sku_id === 'e4').cost_currency = 'CNY'                          // E4 in CN¥
      rows.push(ours({ listing_id: EL, sku_id: 'e5r', identifier: 'E5', status: 'removed', cost: '5', cost_currency: 'SGD' }))
      rows.find((r) => r.sku_id === 'e5').cost = ''                                      // E5 listed with no cost
      setup({ rows })
      const out = run(FJOB())
      eq(out, { status: 'applied', changed: ['E1'], skipped: [], refused: ['E2', 'E3', 'E4', 'E5'] }, JSON.stringify(oneOffLog().map((r) => r[4])))
      eq([eCost('e1'), eCost('e3'), eCost('e4'), eCost('e5'), eCost('e5r')], [['5', 'USD'], ['6', 'SGD'], ['5', 'CNY'], ['', 'SGD'], ['5', 'SGD']])
      const lines = oneOffLog().map((r) => r[4])
      eq(lines.includes('E2: no listed row on this listing. Nothing changed.'), true, lines.join('\n'))
      eq(lines.includes('E3: cost is S$6.00, not the S$5.00 this job corrects. Left as it is.'), true, lines.join('\n'))
      eq(lines.includes('E4: cost is CN¥5.00, not the S$5.00 this job corrects. Left as it is.'), true, lines.join('\n'))
      eq(lines.includes('E5: cost is (none), not the S$5.00 this job corrects. Left as it is.'), true, lines.join('\n'))
      eq(eCostLines().length, 1)
    })

    check('fixCostCurrency preview writes nothing; a bad job is refused; it never throws', () => {
      setup({ rows: eRows() })
      eq(run(FJOB({ mode: 'preview' })).status, 'previewed')
      eq(eCost('e1'), ['5', 'SGD'])
      eq(run(FJOB({ to: 'SGD' })).status, 'refused')
      eq(run(FJOB({ identifiers: [] })).status, 'refused')
      gs.__setSheetImpl(() => { throw new Error('Sheet down') })
      let threw = null, out = null
      try { out = run(FJOB()) } catch (e) { threw = e }
      gs.__setSheetImpl(tab)
      eq(threw, null, 'never throws into the deploy trigger')
      eq(['nothing-to-do', 'error'].includes(out.status), true, JSON.stringify(out))
      eq(eCostLines().length, 0)
    })

    // ── one-off: which API permissions each shop's token has (Brien, 9 Dec) ──

    const SECRETS = ['APPKEY-HZ', 'SECRET-HZ', 'ACCESS-OLD', 'REFRESH-OLD', 'ACCESS-NEW', 'REFRESH-NEW']
    const SCOPES = ['seller.product.basic', 'seller.finance.info', 'seller.order.info', 'seller.product.basic']
    // A TikTok that answers token refresh and every probe, recording each call's method.
    const scopeTT = (o = {}) => {
      const calls = []
      gs.__setUrlFetch({
        fetch: (url, opts) => {
          const where = url.split('?')[0]
          calls.push({ where, method: String((opts && opts.method) || 'get').toLowerCase(), url })
          if (where === 'https://auth.tiktok-shops.com/api/v2/token/refresh') {
            const data = { access_token: 'ACCESS-NEW', access_token_expire_in: Math.floor(Date.now() / 1000) + 7 * 86400,
              refresh_token: 'REFRESH-NEW', refresh_token_expire_in: Math.floor(Date.now() / 1000) + 60 * 86400 }
            if (o.scopes !== null) data.granted_scopes = o.scopes || SCOPES
            return reply({ code: 0, data })
          }
          const path = where.replace(HOST, '')
          if (o.answer) { const a = o.answer(path); if (a) return reply(a) }
          return reply({ code: 0, data: { statements: [{ id: 'st1', buyer: 'SECRET BUYER' }] } })
        },
        fetchAll: () => { throw new Error('not used') },
      })
      return calls
    }
    const scopeProps = () => {
      authState.props = {
        HZ_APP_KEY: 'APPKEY-HZ', HZ_APP_SECRET: 'SECRET-HZ', HZ_ACCESS_TOKEN: 'ACCESS-OLD', HZ_REFRESH_TOKEN: 'REFRESH-OLD',
        HZ_SHOP_CIPHER: 'c', HZ_ACCESS_EXPIRES: String(Math.floor(Date.now() / 1000) + 30 * 86400),
      }
    }
    const SCJOB = (o = {}) => Object.assign({}, gs.__lookup('ONE_OFF_JOB')[1], { id: 'scope-' + Math.random() }, o)
    const noSecrets = () => {
      const all = JSON.stringify(logRows)
      SECRETS.forEach((x) => eq(all.indexOf(x), -1, x + ' must never be logged'))
      eq(all.indexOf('SECRET BUYER'), -1, 'no response body is logged')
    }
    const scopeRows = () => logRows.filter((r) => r[2] === 'scopes')

    check('scopes: a refresh logs the shop\'s granted_scopes once, sorted, and again only when they change', () => {
      setup(); scopeProps()
      scopeTT()
      gs.__lookup('ttRefresh_')('HZ')
      eq(scopeRows().map((r) => [r[1], r[3], r[4], r[5]]),
        [['system', 'HZ', '3 scopes: seller.finance.info,seller.order.info,seller.product.basic', 'changed']])
      gs.__lookup('ttRefresh_')('HZ')
      gs.__lookup('ttRefresh_')('HZ')
      eq(scopeRows().length, 1, 'the same set is not logged again')
      scopeTT({ scopes: SCOPES.concat(['seller.promotion.info']) })
      gs.__lookup('ttRefresh_')('HZ')
      eq(scopeRows().length, 2)
      eq(scopeRows()[1][4], '4 scopes: seller.finance.info,seller.order.info,seller.product.basic,seller.promotion.info')
      scopeTT({ scopes: null })
      gs.__lookup('ttRefresh_')('HZ')
      eq(scopeRows().length, 2, 'no granted_scopes: nothing to compare, nothing logged')
      eq(gs.__lookup('ttRefresh_')('HZ'), 'ACCESS-NEW', 'the refresh still answers the new token')
      eq(Object.keys(authState.props).filter((k) => /SCOPE/i.test(k)), [], 'no new Script Property')
      noSecrets()
    })

    check('scopes: with the cache empty, the newest Log row for that shop is what is compared', () => {
      setup(); scopeProps()
      scopeTT()
      const old = [
        ['t', 'system', 'scopes', 'HZ', '1 scopes: seller.product.basic', 'changed'],
        ['t', 'system', 'scopes', 'TM', '3 scopes: seller.finance.info,seller.order.info,seller.product.basic', 'changed'],
        ['t', 'system', 'scopes', 'HZ', '3 scopes: seller.finance.info,seller.order.info,seller.product.basic', 'changed'],
        ['t', 'one-off', 'x', 'HZ', 'something else', 'ok'],
      ]
      gs.__setSheetImpl((name) => name === 'Log'
        ? { appendRow: (r) => logRows.push(r), getLastRow: () => old.length + 1, getLastColumn: () => 6,
            getRange: (r, c, nr, nc) => ({ getValues: () => old.slice(r - 2, r - 2 + nr).map((x) => x.slice(c - 1, c - 1 + nc)) }) }
        : tab(name))
      gs.__lookup('ttRefresh_')('HZ')
      gs.__setSheetImpl(tab)
      eq(scopeRows().length, 0, 'unchanged since the last Log row: not logged again')
    })

    check('scopeCheck: refreshes, logs scopes, probes each area with GETs only, logs ok / codes, no secrets or bodies', () => {
      setup(); scopeProps()
      const calls = scopeTT({ answer: (path) => (path === '/customer_service/202309/conversations'
        ? { code: 105005, message: 'Access denied: scope not granted' } : null) })
      const job = SCJOB()
      const out = run(job)
      eq(out.status, 'checked', JSON.stringify(out))
      eq(calls.every((c) => c.method === 'get'), true, JSON.stringify(calls.map((c) => c.method + ' ' + c.where)))
      eq(calls.filter((c) => c.where.endsWith('/token/refresh')).length, 1, 'one forced refresh')
      const probes = gs.__lookup('SCOPE_PROBES')
      eq(calls.filter((c) => c.where.indexOf(HOST) === 0).map((c) => c.where.replace(HOST, '')), probes.map((p) => p.path))
      eq(calls.filter((c) => /[?&]page_size=/.test(c.url)).every((c) => /[?&]page_size=1(&|$)/.test(c.url)), true)
      const lines = oneOffLog().filter((r) => r[2] === job.id).map((r) => r[4])
      eq(lines.includes('HZ scopes (3): seller.finance.info,seller.order.info,seller.product.basic'), true, lines.join('\n'))
      eq(lines.includes('HZ finance: statements | GET /finance/202309/statements: ok (1 statements)'), true, lines.join('\n'))
      eq(lines.includes('HZ customer service: conversations | GET /customer_service/202309/conversations: code 105005 Access denied: scope not granted'), true, lines.join('\n'))
      eq(lines.includes('HZ: 8 of 9 probes ok, refused: /customer_service/202309/conversations.'), true, lines.join('\n'))
      eq(lines.includes('TM: not connected, skipped.') && lines.includes('PM: not connected, skipped.'), true, lines.join('\n'))
      noSecrets()
    })

    check('scopeCheck: one endpoint failing (throw, non-JSON, refusal) does not stop the others', () => {
      setup(); scopeProps()
      const calls = scopeTT({ answer: (path) => {
        if (path === '/seller/202309/permissions') return { __raw: '<html>502</html>', __status: 502 }
        if (path === '/finance/202309/payments') throw new Error('Address unavailable')
        if (path === '/event/202309/webhooks') return { code: 36009004, message: 'invalid path' }
        return null
      } })
      const job = SCJOB()
      const out = run(job)
      eq(out.shops.HZ.ok.length, 6, JSON.stringify(out))
      eq(out.shops.HZ.refused, ['/seller/202309/permissions', '/finance/202309/payments', '/event/202309/webhooks'])
      const lines = oneOffLog().filter((r) => r[2] === job.id).map((r) => r[4])
      eq(lines.includes('HZ seller: permissions | GET /seller/202309/permissions: no JSON answer, HTTP 502'), true, lines.join('\n'))
      eq(lines.some((l) => /^HZ finance: payments \| GET \/finance\/202309\/payments: failed: Address unavailable/.test(l)), true, lines.join('\n'))
      eq(lines.some((l) => l.indexOf('<html>') >= 0), false, 'no body, even an error page')
      eq(calls.every((c) => c.method === 'get'), true)
    })

    check('scopeCheck: no granted_scopes is said; a failed refresh still probes with the current token', () => {
      setup(); scopeProps()
      scopeTT({ scopes: null })
      const job = SCJOB()
      run(job)
      eq(oneOffLog().some((r) => r[4] === 'HZ scopes: TikTok did not return granted_scopes'), true)
      setup(); scopeProps()
      const calls = scopeTT()
      gs.__setUrlFetch({
        fetch: (url, opts) => (url.indexOf('/token/refresh') > 0
          ? reply({ code: 36004013, message: 'refresh token invalid' }) : reply({ code: 0, data: {} })),
        fetchAll: () => { throw new Error('not used') },
      })
      const j2 = SCJOB()
      const out = run(j2)
      eq(oneOffLog().some((r) => /^HZ: token refresh failed: .*refresh token invalid/.test(r[4])), true)
      eq(out.shops.HZ.ok.length, 9)
      noSecrets()
    })

    check('scopeCheck: a network error naming the refresh or probe URL never puts its query (secret, tokens, app key) in the Log', () => {
      setup(); scopeProps()
      scopeTT()
      gs.__setUrlFetch({
        fetch: (url, opts) => { throw new Error('Address unavailable: ' + url) },
        fetchAll: () => { throw new Error('not used') },
      })
      const job = SCJOB()
      const out = run(job)
      eq(out.shops.HZ.refused.length, 9, JSON.stringify(out))
      const lines = oneOffLog().filter((r) => r[2] === job.id).map((r) => r[4])
      eq(lines.some((l) => /^HZ: token refresh failed: .*token\/refresh\?…/.test(l)), true, lines.join('\n'))
      const all = JSON.stringify(logRows)
      ;['SECRET-HZ', 'REFRESH-OLD', 'APPKEY-HZ', 'ACCESS-OLD', 'sign='].forEach((x) => eq(all.indexOf(x), -1, x + ' must never be logged'))
    })

    check('scopeCheck is idempotent by id; the list runs E1-E5 first, each once, and an old single ONE_OFF_DONE stays done', () => {
      setup({ rows: eRows() }); scopeProps()
      const calls = scopeTT()
      // The first two; the sister export (third) has its own checks below.
      const list = gs.__lookup('ONE_OFF_JOB').slice(0, 2)
      const out = run(list)
      eq(out.status, 'list')
      eq(out.results.map((r) => r.status), ['applied', 'checked'])
      const starts = oneOffLog().filter((r) => r[5] === 'start').map((r) => r[2])
      eq(starts, ['e1-e5-usd-2026-12-10', 'scope-check-2026-12-10b'], 'E1-E5 first')
      eq(authState.props.ONE_OFF_DONE, 'e1-e5-usd-2026-12-10,scope-check-2026-12-10b')
      const n = calls.length
      const again = run(list)
      eq(again.results.map((r) => r.status), ['done', 'done'])
      eq(calls.length, n, 'no second TikTok call')
      // Deployed before the list: ONE_OFF_DONE held the E1-E5 id alone.
      setup({ rows: eRows() }); scopeProps()
      scopeTT()
      authState.props.ONE_OFF_DONE = 'e1-e5-usd-2026-12-10'
      const third = run(list)
      eq(third.results.map((r) => r.status), ['done', 'checked'])
      eq(eCostLines().length, 0, 'E1-E5 not run twice')
      eq(authState.props.ONE_OFF_DONE, 'e1-e5-usd-2026-12-10,scope-check-2026-12-10b')
    })

    // ── one-off: export the hand-edited sister files to one private Drive file (10 Dec) ──

    const SCHED = '1xXu1aHkg4hLGF8BNS_7hGqF6yVh5GUFp4ORv46Nztg3SW46zfDSw4lAM'
    const AWB = '1veTZulNs9dT0MwhXDJ-FOrh4GLByt40r8-empZWOfsjniIqHSTyLwOER'
    const XJOB = (o = {}) => Object.assign({}, gs.__lookup('ONE_OFF_JOB')[2], { id: 'sx-' + Math.random() }, o)
    const sisterLive = (o = {}) => {
      const calls = []
      const content = o.content || {
        [SCHED]: [
          { name: 'appsscript', type: 'JSON', source: '{}' },
          { name: 'Code', type: 'SERVER_JS', source: 'var APP_BUILD = 1;\r\nfunction a() {}\r\n' },
          { name: 'PageJtReprint', type: 'HTML', source: '<div>reprint</div>' },
          { name: 'Other', type: 'SERVER_JS', source: 'NOT EXPORTED' },
        ],
        [AWB]: [
          { name: 'AppJs', type: 'HTML', source: '<script>var k = "app_secret=abcdef1234567890"; var o = "sk-AAAAAAAAAAAAAAAAAAAA";</script>\n' },
          { name: 'Index', type: 'HTML', source: '<html>idx</html>\n' },
        ],
      }
      gs.__setUrlFetch({
        fetch: (url, opts) => {
          const method = String((opts && opts.method) || 'get').toLowerCase()
          calls.push({ url, method })
          const m = /projects\/([^/]+)\/content/.exec(url)
          const id = m && decodeURIComponent(m[1])
          if (!id || !content[id]) return { getResponseCode: () => 404, getContentText: () => '{"error":{"message":"not found"}}' }
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ files: content[id] }) }
        },
        fetchAll: () => { throw new Error('not used') },
      })
      const drive = { created: [] }
      gs.__setDriveApp({
        createFile: (name, text, mime) => { drive.created.push({ name, text, mime }); return { getId: () => 'DRIVE-FILE-1' } },
      })
      return { calls, drive }
    }
    const sha = (t) => require('crypto').createHash('sha256').update(t, 'utf8').digest('hex')

    check('sisterExport: the four named files, as the editor has them, into ONE private plain-text Drive file; Log has id, bytes, sha256 only', () => {
      setup()
      const live = sisterLive()
      const job = XJOB()
      const out = run(job)
      gs.__setDriveApp({})
      eq(out.status, 'exported', JSON.stringify(out))
      eq(live.calls.every((c) => c.method === 'get'), true, 'reads only')
      eq(live.calls.every((c) => /\/content$/.test(c.url)), true, 'HEAD content, no versionNumber')
      eq(live.drive.created.length, 1)
      const f = live.drive.created[0]
      eq(f.name, 'Sister live export 2026-12-10 (do not share)')
      eq(f.mime, 'text/plain')
      const heads = f.text.split('\n').filter((l) => /^===== /.test(l))
      eq(heads, ['===== Scheduler/Code.gs =====', '===== Scheduler/PageJtReprint.html =====',
        '===== AWB Generator/AppJs.html =====', '===== AWB Generator/Index.html ====='])
      eq(f.text.indexOf('NOT EXPORTED'), -1, 'only the named files')
      eq(f.text.indexOf('var APP_BUILD = 1;\r\nfunction a() {}\r\n') >= 0, true, 'source exactly as read')
      eq(f.text.indexOf('abcdef1234567890'), -1, 'secret redacted')
      eq(f.text.indexOf('sk-AAAA'), -1, 'key redacted')
      eq(f.text.indexOf('app_secret=[REDACTED]') >= 0, true)
      const lines = oneOffLog().filter((r) => r[2] === job.id).map((r) => r[4])
      const all = JSON.stringify(logRows)
      ;['APP_BUILD', 'reprint', 'idx', 'abcdef', 'sk-A', '<script>'].forEach((x) => eq(all.indexOf(x), -1, x + ' must never be logged'))
      const main = lines.find((l) => l.indexOf('Drive file DRIVE-FILE-1') === 0)
      eq(!!main, true, lines.join('\n'))
      const codeText = 'var APP_BUILD = 1;\r\nfunction a() {}\r\n'
      eq(main.indexOf('Scheduler/Code.gs ' + Buffer.byteLength(codeText) + ' B sha256 ' + sha(codeText)) >= 0, true, main)
      eq(lines.includes('redacted 2'), true, lines.join('\n'))
      eq(out.redacted, 2)
    })

    check('sisterExport: a missing file or unreadable project is logged by name; nothing read means no Drive file; it never throws', () => {
      setup()
      let live = sisterLive({ content: { [SCHED]: [{ name: 'Code', type: 'SERVER_JS', source: 'x' }] } })
      const job = XJOB()
      const out = run(job)
      eq(out.status, 'partial', JSON.stringify(out))
      eq(live.drive.created.length, 1)
      const lines = oneOffLog().filter((r) => r[2] === job.id).map((r) => r[4])
      eq(lines.some((l) => /^missing: Scheduler\/PageJtReprint; AWB Generator \(not read: /.test(l)), true, lines.join('\n'))
      setup()
      live = sisterLive({ content: {} })
      eq(run(XJOB()).status, 'error')
      eq(live.drive.created.length, 0, 'no empty file')
      setup()
      live = sisterLive()
      eq(run(XJOB({ files: { 'someOtherScript': ['Code'] } })).status, 'refused')
      eq(live.calls.length, 0, 'a project outside SISTER_ALLOWED is never read')
      setup()
      sisterLive()
      gs.__setDriveApp({ createFile: () => { throw new Error('Drive down') } })
      let threw = null, o2 = null
      try { o2 = run(XJOB()) } catch (e) { threw = e }
      gs.__setDriveApp({})
      eq(threw, null)
      eq(o2.status, 'error')
      setup()
      sisterLive()
      const j = XJOB()
      eq(run(j).status, 'exported')
      eq(run(j).status, 'done', 'once per id')
      gs.__setDriveApp({})
      eq(Object.keys(authState.props).filter((k) => /SISTER|EXPORT/i.test(k)), [], 'no new Script Property')
    })
  }
}


// ---------------------------------------------------------------------------
// Taking a listing off the Live Listing list, and putting it back (Brien,
// 29 Nov). Only the two hidden_* cells change: nothing else on the row, and
// nothing on TikTok.
// ---------------------------------------------------------------------------
console.log('\nremoving a listing from the list')
describe_hideListing()
function describe_hideListing() {
  const H = gs.__realHeaders['Listings']
  let rows, writes
  const install = (seed) => {
    rows = seed.map((r) => H.map((h) => (r[h] === undefined ? '' : r[h])))
    writes = []
    gs.__setHeaders('Listings', H)
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      getRange: (r, c) => ({
        getValues: () => rows.map((x) => x.slice()),
        setValue: (v) => { writes.push([r, c, v]); rows[r - 2][c - 1] = v },
        setValues: (vs) => { vs.forEach((v) => rows.push(v.slice())) },
        clearContent: () => {}, setFontWeight() { return this },
      }),
    }))
    gs.invalidateRead_()
  }
  const col = (h) => H.indexOf(h) + 1
  const seed = [
    { listing_id: '1001', shop_id: 'HZ', brand: 'HOUZE', product_name: 'Bar stools', created_at: '2026-11-01T00:00:00Z' },
    { listing_id: '1002', shop_id: 'HZ', brand: 'HOUZE', product_name: 'Lamps', created_at: '2026-11-02T00:00:00Z' },
  ]

  check('the Listings tab has the two new columns at its end', () => {
    eq(H.slice(-2), ['hidden_at', 'hidden_by'])
  })

  check('hiding writes only hidden_at and hidden_by, on the right row', () => {
    install(seed)
    const out = gs.setListingHidden_('1002', true, 'Ela')
    eq(writes.map((w) => [w[0], w[1]]), [[3, col('hidden_at')], [3, col('hidden_by')]])
    eq(out.listing_id, '1002')
    eq(out.product_name, 'Lamps')
    eq(out.hidden_by, 'Ela')
    eq(isNaN(Date.parse(out.hidden_at)), false)
  })

  check('putting back blanks both cells', () => {
    install([Object.assign({}, seed[0], { hidden_at: '2026-11-29T01:00:00Z', hidden_by: 'Judy' })])
    const out = gs.setListingHidden_('1001', false, 'Brien')
    eq(out.hidden_at, '')
    eq(out.hidden_by, '')
    eq(writes.map((w) => w[2]), ['', ''])
  })

  check('an unknown or missing id is refused, and nothing is written', () => {
    install(seed)
    let code = ''
    try { gs.setListingHidden_('9999', true, 'Ela') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-SHT-13')
    try { gs.setListingHidden_('', true, 'Ela') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-SHT-12')
    eq(writes.length, 0)
  })

  check('adding a removed listing again puts it back rather than duplicating it', () => {
    install([Object.assign({}, seed[0], { hidden_at: '2026-11-29T01:00:00Z', hidden_by: 'Judy' })])
    const out = gs.addListing_('HZ', '1001', 'Brien', 'Bar stools')
    eq(rows.length, 1, 'no second row')
    eq(out.hidden_at, '')
    eq(out.listing_id, '1001')
  })
}

// ---------------------------------------------------------------------------
// Several listings off the list at once, and the team's shared order (Brien,
// 9 Dec). Through route_, against a Listings tab with the real columns, so the
// cells written and the Log lines are read off what happened.
// ---------------------------------------------------------------------------
console.log('\nhiding several listings at once')
describe_listingBatch()
function describe_listingBatch() {
  const H = gs.__realHeaders['Listings']
  const savedSheet = gs.__getSheetImpl()
  let rows, writes, logs, failRow
  const install = (seed) => {
    rows = seed.map((r) => H.map((h) => (r[h] === undefined ? '' : r[h])))
    writes = []
    logs = []
    failRow = -1
    gs.__setHeaders('Listings', H)
    gs.__setSheetImpl((name) => {
      if (name === 'Log') return { appendRow: (r) => logs.push(r), getLastRow: () => logs.length + 1 }
      return {
        getLastRow: () => rows.length + 1,
        getRange: (r, c, nr, nc) => ({
          getValues: () => rows.map((x) => x.slice()),
          setValue: (v) => { writes.push([r, c, [[v]]]); rows[r - 2][c - 1] = v },
          setValues: (vs) => {
            if (r - 2 === failRow) throw new Error('Service Spreadsheets timed out')
            writes.push([r, c, vs])
            vs.forEach((line, i) => line.forEach((v, j) => { rows[r - 2 + i][c - 1 + j] = v }))
          },
          clearContent: () => {}, setFontWeight() { return this },
        }),
      }
    })
    gs.invalidateRead_()
  }
  const col = (h) => H.indexOf(h) + 1
  const cell = (id, h) => rows.find((x) => x[0] === id)[col(h) - 1]
  const user = { name: 'Ela', email: 'ela@example.com', role: 'lister' }
  const call = (action, params, body) => JSON.parse(gs.route_(action, params, body || {}, user).text)
  const L = (id, extra) => Object.assign({ listing_id: id, shop_id: 'HZ', brand: 'HOUZE', product_name: 'P' + id }, extra)
  const seed = [
    L('1001', { created_at: '2026-11-01T00:00:00Z' }),
    L('1002', { created_at: '2026-11-02T00:00:00Z' }),
    L('1003', { created_at: '2026-11-03T00:00:00Z', hidden_at: '2026-11-29T01:00:00Z', hidden_by: 'Judy' }),
    L('2001', { shop_id: 'TM', brand: 'Table Matters', created_at: '2026-11-04T00:00:00Z' }),
  ]

  check('hideListings: one request hides each listing, writing only its two hidden cells, one Log line each', () => {
    install(seed)
    const out = call('hideListings', { listing_ids: '1001,1002', hidden: 'true' })
    eq(out.changed, 2)
    eq(out.failed, 0)
    eq(out.results.map((r) => [r.listing_id, r.ok, r.hidden_by]), [['1001', true, 'Ela'], ['1002', true, 'Ela']])
    eq(writes.map((w) => [w[0], w[1], w[2][0].length]), [[2, col('hidden_at'), 2], [3, col('hidden_at'), 2]])
    eq(isNaN(Date.parse(cell('1001', 'hidden_at'))), false)
    eq(cell('1001', 'product_name'), 'P1001', 'nothing else on the row')
    eq(logs.map((l) => [l[2], l[5]]), [['hide_listing', 'ok'], ['hide_listing', 'ok']])
    eq(/1001 "P1001" \(one of 2\)/.test(logs[0][4]), true)
  })

  check('hideListings is idempotent: a listing already hidden is left alone and reported unchanged', () => {
    install(seed)
    const out = call('hideListings', { listing_ids: '1003' }, { hidden: 'true' })
    eq(out.changed, 0)
    eq(out.results[0].unchanged, true)
    eq(out.results[0].hidden_by, 'Judy')
    eq(cell('1003', 'hidden_at'), '2026-11-29T01:00:00Z', 'the original time stands')
    eq(writes.length, 0)
    eq(logs.length, 0)
    // The same request twice: the second changes nothing.
    install(seed)
    call('hideListings', { listing_ids: '1001' }, { hidden: 'true' })
    const firstAt = cell('1001', 'hidden_at')
    const again = call('hideListings', { listing_ids: '1001' }, { hidden: 'true' })
    eq(again.results[0].unchanged, true)
    eq(cell('1001', 'hidden_at'), firstAt)
  })

  check('hideListings with hidden=false puts them back (the Undo), blanking both cells', () => {
    install(seed)
    const out = call('hideListings', {}, { listing_ids: ['1003', '1001'], hidden: 'false' })
    eq(out.results.map((r) => [r.listing_id, r.ok, !!r.unchanged]), [['1003', true, false], ['1001', true, true]])
    eq([cell('1003', 'hidden_at'), cell('1003', 'hidden_by')], ['', ''])
    eq(logs.map((l) => l[2]), ['show_listing'])
  })

  check('hideListings reports a failure per listing and still does the rest', () => {
    install(seed)
    failRow = 1 // 1002's row refuses the write
    const out = call('hideListings', { listing_ids: '9999,1002,1001' }, { hidden: 'true' })
    eq(out.results.map((r) => [r.listing_id, r.ok, r.code || '']), [['9999', false, 'TS-SHT-20'], ['1002', false, 'TS-SHT-16'], ['1001', true, '']])
    eq(out.changed, 1)
    eq(out.failed, 2)
    eq(cell('1001', 'hidden_by'), 'Ela')
    eq(cell('1002', 'hidden_at'), '')
    eq(logs.map((l) => l[5]), ['ok', 'error', 'error'])
  })

  check('hideListings refuses no ids, and too many, before writing anything', () => {
    install(seed)
    let code = ''
    try { call('hideListings', { listing_ids: ' , ' }, {}) } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-SHT-14', 'through route_ too')
    try { gs.setListingsHidden_('', true, 'Ela') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-SHT-14')
    try { gs.setListingsHidden_(Array.from({ length: gs.HIDE_BATCH_MAX + 1 }, (_, i) => String(i)), true, 'Ela') } catch (e) { code = gs.codeOf_(e) }
    eq(code, 'TS-SHT-15')
    eq(writes.length, 0)
    eq(gs.listingIdList_(' 1, 2,1,,3 '), ['1', '2', '3'])
  })

  check('the order of the list is not kept in the Sheet: each phone keeps its own', () => {
    eq(gs.__realHeaders['Listings'].indexOf('position'), -1, 'no shared position column')
    eq(typeof gs.reorderListings_, 'undefined')
    const out = call('reorderListings', { shop_id: 'HZ' }, { moves: '[]' })
    eq(/unknown action/i.test(out.error), true)
    eq(writes.length, 0)
  })

  check('stock per listing from a product read: units left, variations, low and out', () => {
    const sku = (q) => ({ inventory: [{ warehouse_id: 'W', quantity: q }] })
    eq(gs.listingStockFigures_([sku(0), sku(2), sku(3), sku(10)]), { left: 15, variations: 4, low: 2, out: 1 })
    eq(gs.listingStockFigures_([]), null)
    eq(gs.listingStockFigures_(undefined), null)
    eq(gs.LOW_STOCK_AT, 2)
  })

  check('hideListings is a write action, held under the lock and never replayed; reorderListings is gone', () => {
    const api = fs.readFileSync(path.join(DIR, 'Api.gs'), 'utf8')
    eq(/hideListings: 1/.test(api), true)
    eq(/reorderListings/.test(api), false)
  })

  gs.__setSheetImpl(savedSheet)
  gs.invalidateRead_()
}

// ---------------------------------------------------------------------------
// Cost per variation (Brien, 29 Nov): typed in SGD or USD when the variation
// is added, and shown in the export with its total against net sold. Never
// converted, and never a reason to refuse a push.
// ---------------------------------------------------------------------------
console.log('\ncost per variation')

check('the SKUs tab carries cost and its currency', () => {
  const H = gs.__realHeaders['SKUs']
  eq(H.indexOf('cost') >= 0 && H.indexOf('cost_currency') === H.indexOf('cost') + 1, true, H.join(','))
})

check('a cost is kept as typed, with its currency', () => {
  eq(gs.costFields_({ cost: '12.5', cost_currency: 'usd' }), { cost: '12.5', cost_currency: 'USD' })
  eq(gs.costFields_({ cost: ' 3 ', cost_currency: 'SGD' }), { cost: '3', cost_currency: 'SGD' })
})

check('a cost in CNY (Brien, 9 Dec) is kept as typed, labelled CN¥, and keyed apart from SGD', () => {
  eq(gs.costFields_({ cost: '52', cost_currency: 'cny' }), { cost: '52', cost_currency: 'CNY' })
  eq(gs.costFields_({ cost: '52', cost_currency: ' CNY ' }), { cost: '52', cost_currency: 'CNY' })
  eq(gs.costLabel_('21.8', 'CNY'), 'CN\u00a521.80')
  eq(gs.costLabel_('3', 'usd'), 'US$3.00')
  eq(gs.costLabel_('3', ''), 'S$3.00')
  eq(gs.costKey_('5.2', 'cny'), '520 CNY')
  eq(gs.costKey_('5.20', 'CNY') === gs.costKey_('5.2', 'SGD'), false, 'same figure, other currency: another cost')
  eq(gs.COST_CURRENCY_PROBLEM, 'Cost currency must be SGD, USD or CNY.')
  eq(gs.validateCost_('5.2'), '')
})

check('the app and the backend offer the same cost currencies', () => {
  const rules = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'lib', 'tiktok-rules.ts'), 'utf8')
  const m = /export const COST_CURRENCIES = \[([^\]]*)\]/.exec(rules)
  eq(Boolean(m), true, 'COST_CURRENCIES in tiktok-rules.ts')
  const app = m[1].split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean)
  eq(app, Object.keys(gs.COST_CURRENCIES))
  eq(gs.SUMMARY_COST_CURRENCIES, app, 'and the Summary has a column for each, always')
})

check('no cost, or a bad one, is blank and never stops the push', () => {
  eq(gs.costFields_({}), { cost: '', cost_currency: '' })
  ;['abc', '-1', '1.234', '100000.01', '1e3'].forEach((bad) => {
    eq(gs.costFields_({ cost: bad, cost_currency: 'SGD' }).cost, '', bad)
  })
  eq(gs.costFields_({ cost: '5', cost_currency: 'EUR' }).cost, '', 'unknown currency')
})

check('the cost index: a listed row wins over a removed one with the same identifier', () => {
  const H = ['listing_id', 'identifier', 'status', 'cost', 'cost_currency', 'created_at']
  const rows = [
    ['L9', 'A1', 'removed', '9', 'SGD', '2026-11-20T00:00:00Z'],
    ['L9', 'A1', 'pushed', '4', 'USD', '2026-11-10T00:00:00Z'],
    ['L9', 'B2', 'pushed', '', '', '2026-11-10T00:00:00Z'],
    ['L9', 'C3', 'pushed', '2.5', '', '2026-11-10T00:00:00Z'],
    ['L8', 'D4', 'pushed', '7', 'SGD', '2026-11-10T00:00:00Z'],
    // Undone and re-listed: the new row has no cost, so the old one's 6 must
    // not show through.
    ['L9', 'E5', 'removed', '6', 'SGD', '2026-11-10T00:00:00Z'],
    ['L9', 'E5', 'pushed', '', '', '2026-11-12T00:00:00Z'],
  ]
  const real = gs.__headers('SKUs'), realSheet = gs.__getSheetImpl()
  try {
    gs.__setHeaders('SKUs', H)
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      getRange: () => ({ getValues: () => rows.map((r) => r.slice()), setFontWeight() { return this } }),
    }))
    gs.invalidateRead_(); CACHE.store = {}
    const idx = gs.costIndex_('L9')
    eq(idx.A1, { cost: 4, currency: 'USD' })
    eq(idx.B2, undefined, 'no cost typed')
    eq(idx.C3, { cost: 2.5, currency: 'SGD' }, 'a blank currency is SGD')
    eq(idx.D4, undefined, 'another listing')
    eq(idx.E5, undefined, 'the listed row decides, and it has no cost')
  } finally {
    gs.__setHeaders('SKUs', real); gs.__setSheetImpl(realSheet); gs.invalidateRead_(); CACHE.store = {}
  }
})

check('the export cost columns: each, times net sold, totalled in one currency', () => {
  const cols = gs.tallyColumns_([CLEAN])
  const v = Object.assign({}, CLEAN, { cost_each: 4, cost_currency: 'USD' })
  const head = gs.itemHeader_(cols)
  const row = gs.itemRow_(cols, v)
  eq(head.slice(-3), ['Purchase cost currency', 'Purchase cost each', 'Purchase cost × net sold'])
  eq(row.slice(-3), ['USD', 4, 8])
  const tot = gs.itemTotalRow_(cols, gs.addTally_(gs.emptyTally_(), CLEAN), [v])
  eq(tot.slice(-3), ['USD', '', 8])
  eq(row.length, head.length)
  eq(tot.length, head.length)
})

check('a variation with no cost leaves the three cells blank, still the header width', () => {
  const cols = gs.tallyColumns_([CLEAN])
  const row = gs.itemRow_(cols, Object.assign({}, CLEAN))
  eq(row.slice(-3), ['', '', ''])
  eq(row.length, gs.itemHeader_(cols).length)
})

check('USD and SGD are never added together', () => {
  const rows = [
    Object.assign({}, CLEAN, { cost_each: 4, cost_currency: 'USD' }),
    Object.assign({}, MESSY, { cost_each: 2.5, cost_currency: 'SGD' }),
  ]
  eq(gs.costTotal_(rows), ['Mixed', '', 'SGD 2.50 + USD 8.00'])
  eq(gs.costTotal_([]), ['', '', ''])
})

// Owner, 29 Nov: "cost columns i want it to always show moving forward". A
// listing where nobody typed a cost still gets the three columns, blank.
check('the cost columns are always on the factory sheet, blank when nothing is costed', () => {
  const cols = gs.tallyColumns_([CLEAN])
  const head = gs.itemHeader_(cols)
  eq(head, ['Photo', 'SKU', 'Variation', 'Unit price (SGD)'].concat(gs.tallyHeader_(cols),
    ['Purchase cost currency', 'Purchase cost each', 'Purchase cost × net sold']))
  const row = gs.itemRow_(cols, CLEAN)
  eq(row.slice(-3), ['', '', ''], 'an uncosted row has blank cost cells')
  const tot = gs.itemTotalRow_(cols, gs.addTally_(gs.emptyTally_(), CLEAN), [CLEAN])
  eq(tot.slice(-3), ['', '', ''], 'nothing costed: the TOTAL cost cells are blank too')
  eq(row.length, head.length, 'row is the header width')
  eq(tot.length, head.length, 'TOTAL is the header width')
  // A costed row beside an uncosted one: the TOTAL counts only the costed one.
  const costed = Object.assign({}, MESSY, { cost_each: 3, cost_currency: 'SGD' })
  const cols2 = gs.tallyColumns_([CLEAN, MESSY])
  const tot2 = gs.itemTotalRow_(cols2, gs.addTally_(gs.addTally_(gs.emptyTally_(), CLEAN), MESSY), [CLEAN, costed])
  eq(tot2.slice(-3), ['SGD', '', 3])
  eq(tot2.length, gs.itemHeader_(cols2).length)
})

// ---------------------------------------------------------------------------
// The Summary carries each listing's cost of goods too (Brien, 9 Dec: "the
// cost of goods columns are not showing in the exported Summary tab"). Per
// currency, never converted, always present, and equal to the factory sheet's
// TOTAL because both are read from listingCost_ of the same costed rows.
// ---------------------------------------------------------------------------
console.log('\nthe Summary carries the cost of goods')

const SUM_COST_HEAD = ['Purchase cost (SGD)', 'Purchase cost (USD)', 'Purchase cost (CNY)', 'Sold variations with no cost']

// One listing's variations, as listingOrders_ hands them to the export.
function costVar(sku, sold, extra) {
  return Object.assign(gs.emptyTally_(), {
    seller_sku: sku, variation: sku, ordered_units: sold, sold_units: sold,
    ordered_value: sold * 10, sold_value: sold * 10,
  }, extra || {})
}

check('the Summary cost columns are always there, blank when nothing is costed', () => {
  const cols = gs.tallyColumns_([CLEAN])
  const cur = gs.summaryCostCurrencies_([])
  eq(cur, ['SGD', 'USD', 'CNY'])
  const head = gs.summaryHeader_(cols, cur)
  eq(head.slice(-4), SUM_COST_HEAD)
  eq(gs.summaryHeader_(cols).slice(-4), SUM_COST_HEAD, 'no currencies passed: still SGD, USD and CNY')
  const lc = gs.listingCost_([costVar('A1', 2)])
  const row = gs.summaryRow_(cols, CLEAN, cur, lc)
  eq(row.slice(-4), ['', '', '', 1], 'nothing costed: blank figures, one sold variation without a cost')
  eq(row.length, head.length)
  const tot = gs.summaryTotalRow_(cols, gs.addTally_(gs.emptyTally_(), CLEAN), 2, cur, [lc])
  eq(tot.slice(-4), ['', '', '', 1])
  eq(tot.length, head.length)
})

check("a listing's Summary cost equals its factory sheet's TOTAL", () => {
  // Odd cents so per-row rounding matters: the Summary must sum the same
  // rounded row figures the factory sheet shows, not re-derive them.
  const vars = gs.applyCosts_([costVar('A1', 3), costVar('A2', 7), costVar('A3', 1)], {
    A1: { cost: 1.335, currency: 'SGD' }, A2: { cost: 2.115, currency: 'SGD' },
  })
  const icols = gs.tallyColumns_(vars)
  const itot = gs.itemTotalRow_(icols, vars.reduce((t, v) => gs.addTally_(t, v), gs.emptyTally_()), vars)
  const r2 = (n) => Math.round(n * 100) / 100
  const rowSum = vars.map((v) => gs.itemRow_(icols, v).slice(-1)[0])
    .filter((x) => x !== '').reduce((a, b) => r2(a + b), 0)
  eq(itot.slice(-1)[0], rowSum, 'factory TOTAL is the sum of its rows')
  const lc = gs.listingCost_(vars)
  const cur = gs.summaryCostCurrencies_([lc])
  const srow = gs.summaryRow_(gs.tallyColumns_([CLEAN]), CLEAN, cur, lc)
  eq(srow.slice(-4)[0], itot.slice(-1)[0], 'Summary SGD = factory sheet TOTAL')
  eq(itot[itot.length - 3], 'SGD')
  eq(srow.slice(-4)[1], '', 'no USD cost: blank')
  eq(srow.slice(-4)[2], '', 'no CNY cost: blank')
  eq(srow.slice(-1)[0], 1, 'A3 sold with no cost')
})

check('SGD and USD stay in separate Summary columns, never added', () => {
  const vars = gs.applyCosts_([costVar('A1', 2), costVar('A2', 3)], {
    A1: { cost: 4, currency: 'USD' }, A2: { cost: 2.5, currency: 'SGD' },
  })
  const lc = gs.listingCost_(vars)
  eq(lc.by, { USD: 8, SGD: 7.5 })
  const cur = gs.summaryCostCurrencies_([lc])
  const row = gs.summaryRow_(gs.tallyColumns_([CLEAN]), CLEAN, cur, lc)
  eq(row.slice(-4), [7.5, 8, '', 0])
  // And the factory sheet says the same, in words.
  eq(gs.costTotal_(vars), ['Mixed', '', 'SGD 7.50 + USD 8.00'])
})

check('CNY (9 Dec) has its own Summary column and factory-sheet wording, never added to SGD or USD', () => {
  const vars = gs.applyCosts_([costVar('A1', 2), costVar('A2', 3), costVar('A3', 4)], {
    A1: { cost: 4, currency: 'USD' }, A2: { cost: 2.5, currency: 'SGD' }, A3: { cost: 5.2, currency: 'CNY' },
  })
  const icols = gs.tallyColumns_(vars)
  eq(gs.itemRow_(icols, vars[2]).slice(-3), ['CNY', 5.2, 20.8], 'the factory row says CNY, its cost, and cost x net sold')
  const lc = gs.listingCost_(vars)
  eq(lc.by, { USD: 8, SGD: 7.5, CNY: 20.8 })
  const cur = gs.summaryCostCurrencies_([lc])
  eq(cur, ['SGD', 'USD', 'CNY'], 'no extra column: CNY is one of the three always there')
  const cols = gs.tallyColumns_([CLEAN])
  eq(gs.summaryHeader_(cols, cur).slice(-4), SUM_COST_HEAD)
  eq(gs.summaryRow_(cols, CLEAN, cur, lc).slice(-4), [7.5, 8, 20.8, 0])
  eq(gs.costTotal_(vars), ['Mixed', '', 'CNY 20.80 + SGD 7.50 + USD 8.00'])
  const onlyCny = gs.applyCosts_([costVar('C1', 5)], { C1: { cost: 1.1, currency: 'CNY' } })
  eq(gs.costTotal_(onlyCny), ['CNY', '', 5.5], 'one currency: the TOTAL is a figure, not words')
  const tot = gs.summaryTotalRow_(cols, gs.addTally_(gs.emptyTally_(), CLEAN), 2, cur, [lc, gs.listingCost_(onlyCny)])
  eq(tot.slice(-4), [7.5, 8, 26.3, 0], 'TOTAL: CNY 20.80 + 5.50 summed in its own column')
  const head = gs.summaryHeadRows_({ brand: 'HOUZE' }, 'w', 'brien', cols, {}).rows.map((r) => r[0]).join('\n')
  eq(/SGD, USD and CNY apart, never converted/.test(head), true, head)
})

check('uncosted variations are counted only when they sold', () => {
  const vars = gs.applyCosts_([
    costVar('A1', 2), costVar('A2', 0, { ordered_units: 2, cancelled_units: 2 }),
    costVar('A3', 1), costVar('A4', 5),
  ], { A4: { cost: 0, currency: 'SGD' } })
  const lc = gs.listingCost_(vars)
  eq(lc.uncosted, 2, 'A1 and A3 sold uncosted; A2 sold nothing; A4 is costed at 0')
  eq(lc.by, { SGD: 0 }, 'a cost of 0 is a cost')
  const row = gs.summaryRow_(gs.tallyColumns_([CLEAN]), CLEAN, gs.summaryCostCurrencies_([lc]), lc)
  eq(row.slice(-4), [0, '', '', 2])
})

check('the Summary TOTAL sums each currency apart', () => {
  const a = gs.listingCost_(gs.applyCosts_([costVar('A1', 2), costVar('A2', 1)],
    { A1: { cost: 1.1, currency: 'SGD' } }))
  const b = gs.listingCost_(gs.applyCosts_([costVar('B1', 3), costVar('B2', 2)],
    { B1: { cost: 2.2, currency: 'SGD' }, B2: { cost: 5, currency: 'USD' } }))
  const c = gs.listingCost_(gs.applyCosts_([costVar('C1', 4)], {}))
  const cols = gs.tallyColumns_([CLEAN, MESSY])
  const cur = gs.summaryCostCurrencies_([a, b, c])
  const totals = gs.addTally_(gs.addTally_(gs.emptyTally_(), CLEAN), MESSY)
  const tot = gs.summaryTotalRow_(cols, totals, 3, cur, [a, b, c])
  eq(tot.slice(-4), [8.8, 10, '', 2], 'SGD 2.20 + 6.60, USD 10, A2 and C1 uncosted')
  eq(tot.length, gs.summaryHeader_(cols, cur).length)
})

check('a line with no listing id: blank cost cells, and the TOTAL still lines up', () => {
  const cols = gs.tallyColumns_([CLEAN])
  const a = gs.listingCost_(gs.applyCosts_([costVar('A1', 2)], { A1: { cost: 3, currency: 'USD' } }))
  const listingCosts = [a, null]
  const cur = gs.summaryCostCurrencies_(listingCosts)
  const head = gs.summaryHeader_(cols, cur)
  const orphan = Object.assign({}, CLEAN, { listing_id: '', product_name: 'Mystery' })
  const row = gs.summaryRow_(cols, orphan, cur, null)
  eq(row.slice(-4), ['', '', '', ''], 'no sheet, nothing to cost')
  eq(row.length, head.length)
  const tot = gs.summaryTotalRow_(cols, gs.addTally_(gs.emptyTally_(), CLEAN), 1, cur, listingCosts)
  eq(tot.slice(-4), ['', 6, '', 0])
  const onlyOrphans = gs.summaryTotalRow_(cols, gs.emptyTally_(), 0, cur, [null])
  eq(onlyOrphans.slice(-4), ['', '', '', ''])
  eq(onlyOrphans.length, head.length)
})

check('a hand-typed other currency gets its own Summary column, not dropped', () => {
  const lc = gs.listingCost_(gs.applyCosts_([costVar('A1', 2)], { A1: { cost: 3, currency: 'EUR' } }))
  const cur = gs.summaryCostCurrencies_([lc])
  eq(cur, ['SGD', 'USD', 'CNY', 'EUR'])
  const cols = gs.tallyColumns_([CLEAN])
  eq(gs.summaryHeader_(cols, cur).slice(-5),
    ['Purchase cost (SGD)', 'Purchase cost (USD)', 'Purchase cost (CNY)', 'Purchase cost (EUR)', 'Sold variations with no cost'])
  eq(gs.summaryRow_(cols, CLEAN, cur, lc).slice(-5), ['', '', '', 6, 0])
})

check('a renamed code (JP6 -> F6) is costed the same on the Summary as on its factory sheet', () => {
  // The order line still says JP6; the cost is on record under F6, found by
  // TikTok sku id the way listingOrders_ does it. A removed JP row with an
  // older, different cost must not show through, on either sheet.
  const skus = [
    { identifier: 'JP6', status: 'removed', created_at: '2026-11-01T00:00:00Z', tiktok_sku_id: '9106', cost: '9.99', cost_currency: 'USD' },
    { identifier: 'F6', status: 'pushed', created_at: '2026-12-07T00:00:00Z', tiktok_sku_id: '9106', cost: '1.25', cost_currency: 'USD' },
    { identifier: 'F7', status: 'pushed', created_at: '2026-12-07T00:00:00Z', tiktok_sku_id: '9107', cost: '2', cost_currency: 'SGD' },
  ]
  const current = gs.currentIdentifiers_(skus.filter((r) => r.status === 'pushed'))
  const vars = [
    costVar('JP6', 4, { sku_id: '9106' }), costVar('F7', 3, { sku_id: '9107' }), costVar('X9', 1, { sku_id: '9999' }),
  ].map((v) => gs.withCurrentIdentifier_(v, current))
  eq(vars[0].seller_sku, 'F6')
  gs.applyCosts_(vars, gs.costIndex_('L1', skus))
  const icols = gs.tallyColumns_(vars)
  const itot = gs.itemTotalRow_(icols, vars.reduce((t, v) => gs.addTally_(t, v), gs.emptyTally_()), vars)
  eq(itot.slice(-1)[0], 'SGD 6.00 + USD 5.00')
  const lc = gs.listingCost_(vars)
  const row = gs.summaryRow_(gs.tallyColumns_([CLEAN]), CLEAN, gs.summaryCostCurrencies_([lc]), lc)
  eq(row.slice(-4), [6, 5, '', 1], 'same SGD and USD as the factory TOTAL; X9 sold uncosted')
})

check('the head block says the Summary carries the cost totals', () => {
  const text = gs.summaryHeadRows_({ brand: 'HOUZE' }, 'w', 'brien', gs.tallyColumns_([CLEAN]), {})
    .rows.map((r) => r[0]).join('\n')
  eq(/each listing’s total below/.test(text), true, text)
  eq(/never converted/.test(text), true, text)
})


// ---------------------------------------------------------------------------
// Adding columns to a tab that is already full-width (29 Nov).
//
// Every tab was made 26 columns wide. SKUs had 25 and cost adds 2: reading the
// 27-wide header threw "outside the dimensions of the sheet" on every request
// to the tab. And the new columns are only appended, so no row is rewritten.
// ---------------------------------------------------------------------------
console.log('\nadding columns to a full-width tab')
describe_widen()
function describe_widen() {
  function fakeTab(header, rows, maxCols) {
    const grid = [header.slice()].concat(rows.map((r) => r.slice()))
    const tab = { maxCols, rowWrites: 0, headerWrites: [], inserted: [] }
    const inGrid = (c, nc) => {
      if (c + nc - 1 > tab.maxCols) throw new Error('The coordinates of the range are outside the dimensions of the sheet.')
    }
    tab.sheet = {
      getMaxColumns: () => tab.maxCols,
      insertColumnsAfter: (after, n) => { tab.inserted.push([after, n]); tab.maxCols += n },
      getLastColumn: () => Math.max(...grid.map((r) => r.length)),
      getLastRow: () => grid.length,
      getRange: (r, c, nr, nc) => {
        inGrid(c, nc || 1)
        return {
          getValues: () => grid.slice(r - 1, r - 1 + nr).map((row) =>
            Array.from({ length: nc }, (_, i) => (row[c - 1 + i] === undefined ? '' : row[c - 1 + i]))),
          setValues: (vs) => {
            if (r === 1) tab.headerWrites.push(vs[0].slice()); else tab.rowWrites += vs.length
            vs.forEach((v, i) => v.forEach((x, j) => { (grid[r - 1 + i] = grid[r - 1 + i] || [])[c - 1 + j] = x }))
            return { setFontWeight() { return this } }
          },
          clearContent: () => { if (r > 1) tab.rowWrites += nr },
          setFontWeight() { return this },
        }
      },
    }
    tab.grid = grid
    return tab
  }
  const REAL = gs.__realHeaders['SKUs']
  const OLD = REAL.slice(0, REAL.indexOf('cost'))

  check('the live SKUs shape: 25 headers in a 26-column grid gains cost without error', () => {
    eq(OLD.length, 25, 'the header before this change')
    const rows = [OLD.map((h, i) => h + '-1'), OLD.map((h, i) => h + '-2')]
    const tab = fakeTab(OLD, rows, 26)
    gs.__resetHeadersChecked()
    gs.__setHeaders('SKUs', REAL)
    gs.ensureHeaders_('SKUs', tab.sheet)
    eq(tab.maxCols >= REAL.length, true, 'the grid was widened')
    eq(tab.grid[0].slice(0, REAL.length), REAL, 'the header now reads in full')
    eq(tab.rowWrites, 0, 'appending columns rewrites no row')
    eq(tab.grid[1].slice(0, OLD.length), rows[0], 'existing rows untouched')
    eq(tab.grid[2].slice(0, OLD.length), rows[1])
  })

  check('a second request finds it current and changes nothing', () => {
    const tab = fakeTab(REAL, [REAL.map((h) => h + '-1')], 27)
    gs.__resetHeadersChecked()
    gs.ensureHeaders_('SKUs', tab.sheet)
    eq([tab.inserted.length, tab.headerWrites.length, tab.rowWrites], [0, 0, 0])
  })

  check('a re-ordered header still takes the full re-layout', () => {
    gs.__setHeaders('T2', ['b', 'a', 'c'])
    const tab = fakeTab(['a', 'b'], [['1', '2']], 26)
    gs.__resetHeadersChecked()
    gs.ensureHeaders_('T2', tab.sheet)
    eq(tab.grid[1].slice(0, 3), ['2', '1', ''])
  })

  check('Listings gains its two columns the same way', () => {
    const REALL = gs.__realHeaders['Listings']
    const OLDL = REALL.slice(0, REALL.indexOf('hidden_at'))
    const tab = fakeTab(OLDL, [OLDL.map((h) => h + '-1')], 26)
    gs.__resetHeadersChecked()
    gs.__setHeaders('Listings', REALL)
    gs.ensureHeaders_('Listings', tab.sheet)
    eq(tab.grid[0].slice(0, REALL.length), REALL)
    eq(tab.rowWrites, 0)
  })

  check('a newer build\u2019s extra columns at the end are left alone, not re-laid away', () => {
    const NEWER = REAL.concat(['some_future_column'])
    const tab = fakeTab(NEWER, [NEWER.map((h) => h + '-1')], 28)
    gs.__resetHeadersChecked()
    gs.__setHeaders('SKUs', REAL)
    gs.ensureHeaders_('SKUs', tab.sheet)
    eq([tab.headerWrites.length, tab.rowWrites], [0, 0], 'nothing rewritten')
    eq(tab.grid[1][NEWER.length - 1], 'some_future_column-1', 'its value survives')
  })

  gs.__setHeaders('SKUs', REAL)
  gs.__setHeaders('Listings', gs.__realHeaders['Listings'])
  gs.__resetHeadersChecked()
}


// ---------------------------------------------------------------------------
// Two phones, one number (audit A2-01, 29 Nov).
//
// A phone that could not reach the backend numbered a SKU itself. The
// counter never saw it and gave the same number to the other phone, and the
// second push was answered as a repeat of the first: never listed, shown as
// live. Three layers now: the counter reads the Sheet every time, takes the
// phone's own next number into account, and a different product under a
// number already listed is refused before anything is uploaded.
// ---------------------------------------------------------------------------
console.log('\ntwo phones, one number')
describe_collision()
function describe_collision() {
  const H = ['sku_id', 'listing_id', 'identifier', 'variant', 'status', 'idempotency_key', 'created_by', 'created_at']
  let rows = []
  let photoTouched = 0
  const realProps = authState.props
  const realSheet = gs.__getSheetImpl()
  const realSkus = gs.__headers('SKUs')
  const install = (seed) => {
    rows = seed.map((r) => H.map((h) => (r[h] === undefined ? '' : r[h])))
    gs.__setHeaders('SKUs', H)
    gs.__setSheetImpl(() => ({
      getLastRow: () => rows.length + 1,
      getLastColumn: () => H.length,
      getMaxColumns: () => 26,
      getRange: () => ({ getValues: () => rows.map((r) => r.slice()), setFontWeight() { return this } }),
    }))
    gs.invalidateRead_(); CACHE.store = {}
    authState.props = {}
    photoTouched = 0
  }
  const A = (id, key, extra) => Object.assign({ sku_id: 'r' + id, listing_id: 'L1', identifier: id, variant: id + ' Blue mug', status: 'pushed', idempotency_key: key, created_by: 'Ela', created_at: '2026-11-29T01:00:00Z' }, extra || {})
  const push = (over) => Object.assign({
    shop_id: 'HZ', listing_id: 'L1', identifier: 'A5', variant_name: 'Red bowl', price: '9.90', stock: 1,
    get photo_base64() { photoTouched++; return 'AAAA' }, idempotency_key: 'k-new',
  }, over || {})

  try {
    check('the counter reads the Sheet every time, not only the first', () => {
      install([A('A1', 'k1'), A('A2', 'k2')])
      eq(gs.reserveIdentifier_('L1', 'A').identifier, 'A3')
      // A4 and A5 reach the Sheet some other way (the other phone, offline,
      // then back): the counter at 3 must not hand out A4.
      rows.push(H.map((h) => A('A5', 'k5')[h] || ''))
      gs.invalidateRead_(); CACHE.store = {}
      eq(gs.reserveIdentifier_('L1', 'A').identifier, 'A6')
    })

    check("the phone's own next number is never handed out again", () => {
      install([A('A1', 'k1')])
      eq(gs.reserveIdentifier_('L1', 'A', 9).identifier, 'A9', 'the phone already used up to A8')
      eq(gs.reserveIdentifier_('L1', 'A').identifier, 'A10', 'and the counter stays above it')
      eq(gs.reserveIdentifier_('L1', 'A', 'junk').identifier, 'A11')
    })

    check('a different product under a number already listed is refused, with no photo sent', () => {
      install([A('A5', 'k-other')])
      let calls = 0
      const realFetch = gs.__getUrlFetch()
      gs.__setUrlFetch({ fetch: () => { calls++; throw new Error('no network in this test') }, fetchAll: () => { calls++; throw new Error('no network in this test') } })
      let err = null
      try { gs.pushSku_(push(), { name: 'Brien', email: 'b@x' }) } catch (e) { err = e } finally { gs.__setUrlFetch(realFetch) }
      eq(gs.codeOf_(err), 'TS-PRD-41')
      eq(/A5 is already on this listing as "A5 Blue mug", added by Ela/.test(err.message), true, err && err.message)
      eq(/NOT listed/.test(err.message), true)
      eq(calls, 0, 'refused before anything is sent to TikTok')
      eq(photoTouched <= 1, true, 'the photo is only checked for, never uploaded')
    })

    check('the same push retried is still a quiet repeat, not a refusal', () => {
      install([A('A5', 'k-new', { tiktok_product_id: 'L1' })])
      // findByIdempotencyKey_ reads every row of the tab; this one has the key.
      let err = null, out = null
      try { out = gs.pushSku_(push(), { name: 'Brien', email: 'b@x' }) } catch (e) { err = e }
      eq(err === null || gs.codeOf_(err) !== 'TS-PRD-41', true, err && err.message)
      if (out) eq(out.deduplicated, true)
    })

    check('Bulk Add reserves its whole run: the next claim starts after it', () => {
      install([A('A1', 'k1')])
      const r = gs.reserveIdentifier_('L1', 'A', 2, 5)
      eq([r.seq, r.last], [2, 6])
      eq(gs.reserveIdentifier_('L1', 'A').identifier, 'A7', 'nothing inside the run is handed out')
      eq(gs.reserveIdentifier_('L1', 'A', 0, 'junk').last, 8, 'a bad count is one number')
    })

    check('a pushed row with no key still holds its number', () => {
      install([A('A5', '')])
      let err = null
      try { gs.pushSku_(push(), { name: 'Brien', email: 'b@x' }) } catch (e) { err = e }
      eq(gs.codeOf_(err), 'TS-PRD-41')
    })

    check('a removed variation with that number does not block it', () => {
      install([A('A5', 'k-old', { status: 'removed' })])
      let err = null
      try { gs.pushSku_(push(), { name: 'Brien', email: 'b@x' }) } catch (e) { err = e }
      eq(gs.codeOf_(err) === 'TS-PRD-41', false)
    })
  } finally {
    authState.props = realProps
    gs.__setHeaders('SKUs', realSkus); gs.__setSheetImpl(realSheet); gs.invalidateRead_(); CACHE.store = {}
  }
}

// ---------------------------------------------------------------------------
// Products with two or more sales attributes (India, 2 Dec).
//
// A product made in Seller Center with Color + Pack: two SKUs share Color
// "Black w Strap" and differ by Pack. Re-sending only the first attribute
// collapsed them into duplicates and TikTok refused every append with 12052251
// "A value for sale attribute ... is already in use". Every attribute of every
// SKU is now restated; a shape that cannot be restated safely is refused.
// ---------------------------------------------------------------------------
console.log('\nmulti-attribute products — every attribute is kept')

const rawSku = (id, sellerSku, attrs, qty) => ({
  id, seller_sku: sellerSku, price: { amount: '499' },
  inventory: [{ warehouse_id: 'WH-IN', quantity: qty || 3 }], sales_attributes: attrs,
})
const color = (vid, vname, img) => ({ id: 'c1', name: 'Color', value_id: vid, value_name: vname, sku_img: { uri: img } })
const pack = (vid, vname) => ({ id: 'p1', name: 'Pack', value_id: vid, value_name: vname })
const twoAttr = (skus) => gs.ttProductFrom_({ code: 0, data: { id: 'IN1', title: 'Bottle', main_images: [{ uri: 'main' }], skus } }, 'IN1')
const india = () => twoAttr([
  rawSku('s1', 'K1', [color('cv-black', 'Black w Strap ', 'img-black'), pack('pv-1', 'Pack of 1')]),
  rawSku('s2', 'K2', [color('cv-black', 'Black w Strap ', 'img-black'), pack('pv-2', 'Pack of 2')]),
  rawSku('s3', 'K3', [color('cv-red', 'Red', 'img-red'), pack('pv-1', 'Pack of 1')]),
])
const addIn = { identifier: 'A9', variantName: 'Green', price: '15.50', stock: 30, imageUri: 'img-new' }

check('ttProductFrom_ keeps the first-attribute fields and adds every attribute', () => {
  const s = india().skus[1]
  eq([s.attributeId, s.attributeName, s.valueId, s.valueName, s.skuImgUri],
     ['c1', 'Color', 'cv-black', 'Black w Strap ', 'img-black'])
  eq(s.attributes, [
    { id: 'c1', name: 'Color', valueId: 'cv-black', valueName: 'Black w Strap ', skuImgUri: 'img-black' },
    { id: 'p1', name: 'Pack', valueId: 'pv-2', valueName: 'Pack of 2', skuImgUri: '' },
  ])
})

check('append restates every attribute of every existing SKU, by value_id', () => {
  const p = gs.buildAppendPayload_(india(), addIn, [])
  eq(p.skus.slice(0, 3).map((s) => s.sales_attributes), [
    [{ id: 'c1', value_id: 'cv-black', sku_img: { uri: 'img-black' } }, { id: 'p1', value_id: 'pv-1' }],
    [{ id: 'c1', value_id: 'cv-black', sku_img: { uri: 'img-black' } }, { id: 'p1', value_id: 'pv-2' }],
    [{ id: 'c1', value_id: 'cv-red', sku_img: { uri: 'img-red' } }, { id: 'p1', value_id: 'pv-1' }],
  ])
  eq(p.skus.filter((s) => s.id).map((s) => s.id), ['s1', 's2', 's3'])
})

check('the new SKU gets a new primary value and the first SKU\'s Pack value_id', () => {
  const p = gs.buildAppendPayload_(india(), addIn, [])
  const added = p.skus[p.skus.length - 1]
  eq(added.id, undefined)
  eq(added.seller_sku, 'A9')
  eq(added.sales_attributes, [
    { id: 'c1', value_name: 'A9 Green', sku_img: { uri: 'img-new' } },
    { id: 'p1', value_id: 'pv-1' },
  ])
})

check('a carried-forward SKU on such a product carries the first SKU\'s other values', () => {
  const p = gs.buildAppendPayload_(india(), addIn, [keep({ id: 'tt-b1', sellerSku: 'B1' })])
  const b1 = p.skus.find((s) => s.id === 'tt-b1')
  eq(b1.sales_attributes, [
    { id: 'c1', value_name: 'B1 Blue Mug', sku_img: { uri: 'img-b1' } },
    { id: 'p1', value_id: 'pv-1' },
  ])
})

check('an extra attribute without ids is restated by name', () => {
  const snap = twoAttr([
    rawSku('s1', 'K1', [color('cv-black', 'Black', 'i'), { name: 'Pack', value_name: 'Pack of 1' }]),
    rawSku('s2', 'K2', [color('cv-black', 'Black', 'i'), { name: 'Pack', value_name: 'Pack of 2' }]),
  ])
  const p = gs.buildAppendPayload_(snap, addIn, [])
  eq(p.skus[1].sales_attributes[1], { name: 'Pack', value_name: 'Pack of 2' })
  eq(p.skus[2].sales_attributes[1], { name: 'Pack', value_name: 'Pack of 1' })
})

check('the duplicate-name guard still works on the primary attribute', () =>
  throws(() => gs.buildAppendPayload_(twoAttr([
    rawSku('s1', 'K1', [color('cv-a', 'A9 Green', 'i'), pack('pv-1', 'Pack of 1')]),
    rawSku('s2', 'K2', [color('cv-a', 'A9 Green', 'i'), pack('pv-2', 'Pack of 2')]),
  ]), addIn, []), /already on this listing/))

check('the identifier guard still works on a multi-attribute product', () =>
  throws(() => gs.buildAppendPayload_(india(), { ...addIn, identifier: 'K2' }, []), /already on this listing/))

check('remove keeps every attribute on the survivors', () => {
  const p = gs.buildRemovePayload_(india(), [], 's3')
  eq(p.skus.map((s) => [s.id, s.sales_attributes]), [
    ['s1', [{ id: 'c1', value_id: 'cv-black', sku_img: { uri: 'img-black' } }, { id: 'p1', value_id: 'pv-1' }]],
    ['s2', [{ id: 'c1', value_id: 'cv-black', sku_img: { uri: 'img-black' } }, { id: 'p1', value_id: 'pv-2' }]],
  ])
})

check('remove of one of two SKUs sharing a Color keeps the other whole', () => {
  const p = gs.buildRemovePayload_(india(), [keep({ id: 'tt-b1', sellerSku: 'B1' })], 's1')
  eq(p.skus.map((s) => s.id), ['s2', 's3', 'tt-b1'])
  eq(p.skus[0].sales_attributes[1], { id: 'p1', value_id: 'pv-2' })
  eq(p.skus[2].sales_attributes[1], { id: 'p1', value_id: 'pv-2' }, 'carried takes the first survivor\'s')
})

check('restore (an append from a record) keeps every attribute too', () => {
  // restoreVariation_ builds through buildAppendPayload_; the stored variant
  // name is stripped of its identifier before it gets here.
  const p = gs.buildAppendPayload_(india(), { identifier: 'B3', variantName: 'Steel', price: '9', stock: 2, imageUri: 'img-b3' }, [])
  p.skus.forEach((s) => eq(s.sales_attributes.length, 2, (s.seller_sku || '') + ' lost an attribute'))
  eq(p.skus[3].sales_attributes, [
    { id: 'c1', value_name: 'B3 Steel', sku_img: { uri: 'img-b3' } },
    { id: 'p1', value_id: 'pv-1' },
  ])
})

console.log('\nmulti-attribute products — refused before TikTok is called')

check('SKUs with different numbers of attributes are refused', () => {
  const snap = twoAttr([
    rawSku('s1', 'K1', [color('cv-black', 'Black', 'i'), pack('pv-1', 'Pack of 1')]),
    rawSku('s2', 'K2', [color('cv-red', 'Red', 'i')]),
  ])
  let err = null
  try { gs.buildAppendPayload_(snap, addIn, []) } catch (e) { err = e }
  eq(gs.codeOf_(err), 'TS-PRD-42')
  if (!/listing made in the app/.test(err.message)) throw new Error('no advice: ' + err.message)
  if (!/K2/.test(err.message)) throw new Error('does not name the variation: ' + err.message)
  throws(() => gs.buildRemovePayload_(snap, [], 's1'), /more than one sales attribute/)
})

check('SKUs with different attribute sets are refused', () => {
  const snap = twoAttr([
    rawSku('s1', 'K1', [color('cv-black', 'Black', 'i'), pack('pv-1', 'Pack of 1')]),
    rawSku('s2', 'K2', [color('cv-red', 'Red', 'i'), { id: 'z9', name: 'Size', value_id: 'zv', value_name: 'L' }]),
  ])
  throws(() => gs.buildAppendPayload_(snap, addIn, []), /same attributes/)
})

check('SKUs leading with different attributes are refused', () => {
  const snap = twoAttr([
    rawSku('s1', 'K1', [color('cv-black', 'Black', 'i'), pack('pv-1', 'Pack of 1')]),
    rawSku('s2', 'K2', [pack('pv-2', 'Pack of 2'), color('cv-red', 'Red', 'i')]),
  ])
  throws(() => gs.buildAppendPayload_(snap, addIn, []), /same attribute/)
})

check('an extra attribute with no value is refused', () => {
  const snap = twoAttr([
    rawSku('s1', 'K1', [color('cv-black', 'Black', 'i'), { id: 'p1', name: 'Pack' }]),
    rawSku('s2', 'K2', [color('cv-red', 'Red', 'i'), pack('pv-2', 'Pack of 2')]),
  ])
  throws(() => gs.buildAppendPayload_(snap, addIn, []), /no value for Pack/)
})

check('two existing SKUs with the same full combination are refused', () => {
  const snap = twoAttr([
    rawSku('s1', 'K1', [color('cv-black', 'Black', 'i'), pack('pv-1', 'Pack of 1')]),
    rawSku('s2', 'K2', [color('cv-black', 'Black', 'i'), pack('pv-1', 'Pack of 1')]),
  ])
  throws(() => gs.buildAppendPayload_(snap, addIn, []), /same combination/)
})

console.log('\nsingle-attribute products — payloads byte-identical to before')

// Pinned from the code as it was before multi-attribute support. Every listing
// the app creates, and every live listing, takes this path.
const singleRaw = {
  code: 0,
  data: {
    id: 'P1', title: 'Mug', status: 'ACTIVATE', main_images: [{ uri: 'main' }],
    skus: [
      { id: 's1', seller_sku: 'A1', price: { amount: '10.00', sale_price: '9.90' },
        inventory: [{ warehouse_id: 'WH1', quantity: 5 }],
        sales_attributes: [{ id: '100089', name: 'Design', value_id: 'v1', value_name: 'A1 Blue', sku_img: { uri: 'i1' } }] },
      { id: 's2', seller_sku: 'A2', price: { amount: '12.00' },
        inventory: [{ warehouse_id: 'WH1', quantity: 7 }],
        sales_attributes: [{ id: '100089', name: 'Design', value_id: 'v2', value_name: 'A2 Red', sku_img: { uri: 'i2' } }] },
    ],
  },
}
const singleCarry = [{ id: 'tt-b1', sellerSku: 'B1', valueName: 'B1 Blue Mug', skuImgUri: 'img-b1', priceAmount: '199', quantity: 1 }]

check('append payload is byte-identical', () => {
  const snap = gs.ttProductFrom_(singleRaw, 'P1')
  const got = JSON.stringify(gs.buildAppendPayload_(snap, addIn, singleCarry))
  eq(got, '{"skus":[{"id":"s1","seller_sku":"A1","price":{"amount":"9.90","currency":"SGD"},"inventory":[{"warehouse_id":"WH1","quantity":5}],"sales_attributes":[{"id":"100089","value_id":"v1","sku_img":{"uri":"i1"}}]},{"id":"s2","seller_sku":"A2","price":{"amount":"12.00","currency":"SGD"},"inventory":[{"warehouse_id":"WH1","quantity":7}],"sales_attributes":[{"id":"100089","value_id":"v2","sku_img":{"uri":"i2"}}]},{"id":"tt-b1","seller_sku":"B1","price":{"amount":"199","currency":"SGD"},"inventory":[{"warehouse_id":"WH1","quantity":1}],"sales_attributes":[{"id":"100089","value_name":"B1 Blue Mug","sku_img":{"uri":"img-b1"}}]},{"seller_sku":"A9","price":{"amount":"15.50","currency":"SGD"},"inventory":[{"warehouse_id":"WH1","quantity":30}],"sales_attributes":[{"id":"100089","value_name":"A9 Green","sku_img":{"uri":"img-new"}}]}],"category_version":"v2"}')
})

check('remove payload is byte-identical', () => {
  const snap = gs.ttProductFrom_(singleRaw, 'P1')
  const got = JSON.stringify(gs.buildRemovePayload_(snap, singleCarry, 's2').skus)
  eq(got, '[{"id":"s1","seller_sku":"A1","price":{"amount":"9.90","currency":"SGD"},"inventory":[{"warehouse_id":"WH1","quantity":5}],"sales_attributes":[{"id":"100089","value_id":"v1","sku_img":{"uri":"i1"}}]},{"id":"tt-b1","seller_sku":"B1","price":{"amount":"199","currency":"SGD"},"inventory":[{"warehouse_id":"WH1","quantity":1}],"sales_attributes":[{"id":"100089","value_name":"B1 Blue Mug","sku_img":{"uri":"img-b1"}}]}]')
})

check('a snapshot without an attributes list (older shape) builds as before', () => {
  const p = gs.buildAppendPayload_({ productId: 'P', skus: [sku({ id: '1' })] }, addIn, [])
  eq(p.skus.map((s) => s.sales_attributes.length), [1, 1])
})


// --- Self-deploy (AutoDeploy.gs) ---------------------------------------------------
//
// A fake GitHub and a fake Apps Script API behind UrlFetchApp, and a fake
// ScriptApp. Every call is recorded, so "which file was replaced" and "which
// deployment moved to which version" are assertions.

console.log('\nself-deploy')
{
  const NODE_CRYPTO = require('crypto')
  const BUILD = 'abc1234 2026-12-02'
  const OLD_BUILD = 'old 2026-11-30'
  const HOUR = 60 * 60 * 1000
  const hex = (buf) => NODE_CRYPTO.createHash('sha256').update(buf).digest('hex')
  const bundleOf = (build, omit = []) => [
    '/** bundle */',
    'function doPost(e) {}',
    'function checkForDeploy_() {}',
    'function installAutoDeploy() {}',
    'function autoDeployTick() {}',
    "var note = 'café';",
    "var BACKEND_BUILD = '" + build + "';",
    '',
  ].filter((l) => !omit.some((o) => l.indexOf(o) === 0)).join('\n')
  const oldCode = "function doPost(e) {}\nvar BACKEND_BUILD = '" + OLD_BUILD + "';\n"
  const baseFiles = () => [
    { name: 'appsscript', type: 'JSON', source: '{"timeZone":"Asia/Singapore"}', createTime: 'x' },
    { name: 'Code', type: 'SERVER_JS', source: oldCode, lastModifyUser: { email: 'b' } },
    { name: 'Notes', type: 'SERVER_JS', source: '// prose about var BACKEND_BUILD is not a stamp\nfunction notes() {}' },
    { name: 'Page', type: 'HTML', source: '<p>hi</p>' },
  ]
  const plain = (files) => files.map((f) => ({ name: f.name, type: f.type, source: f.source }))
  const signed = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b))
  const execUrl = (id) => 'https://script.google.com/macros/s/' + id + '/exec'
  const wa = (id, v) => ({ deploymentId: id, deploymentConfig: { versionNumber: v },
    entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url: execUrl(id) } }] })
  const HEAD_DEP = { deploymentId: 'HEADID', deploymentConfig: { scriptId: 'SCRIPT1' },
    entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url: 'https://script.google.com/macros/s/HEADID/dev' } }] }
  const OWNER = 'owner@example.com'
  const sessionOf = (active, effective) => ({
    getActiveUser: () => ({ getEmail: () => active }),
    getEffectiveUser: () => ({ getEmail: () => effective }),
  })
  const TRIGGER = { triggerUid: '4242' }
  // A project trigger as ScriptApp returns it. The deploy trigger's uid is
  // the one TRIGGER carries; any other gets one of its own.
  const trigger = (fn, uid) => ({ getHandlerFunction: () => fn, getUniqueId: () => uid || (fn === 'autoDeployTick' ? '4242' : 'uid-' + fn) })

  function world(o = {}) {
    const text = o.bundle !== undefined ? o.bundle : bundleOf(BUILD)
    const bytes = Buffer.from(text, 'utf8')
    const manifest = { build: o.build || BUILD, sha256: o.manifestSha || hex(bytes), lines: text.split('\n').length - 1 }
    const files0 = o.files || baseFiles()
    // Versions as Google keeps them: an immutable copy of HEAD's files. The
    // web app (DEP1, or whichever o.live names) runs version 6, the old paste.
    const w = { calls: [], files: files0, triggers: (o.triggers || [trigger('autoDeployTick')]).slice(), created: [], deleted: [],
      manifest, text, logRows: [], versions: 0, contentPuts: [], serviceCalls: 0,
      versionFiles: Object.assign({ 1: plain(files0), 2: plain(files0), 6: plain(files0) }, o.versionFiles || {}), live: Object.assign({ DEP1: 6, A: 1, B: 2 }, o.live || {}) }
    const reply = (status, body, raw) => ({
      getResponseCode: () => status,
      getContentText: () => (raw !== undefined ? raw.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body)),
      getContent: () => signed(raw !== undefined ? raw : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))),
    })
    const pages = o.deploymentPages || [o.deployments || [HEAD_DEP, wa('DEP1', 6)]]
    gs.__setUrlFetch({ fetch: (url, opt = {}) => {
      const method = String(opt.method || 'get').toLowerCase()
      const call = { url, method, opt, payload: opt.payload ? JSON.parse(opt.payload) : undefined, auth: opt.headers && opt.headers.Authorization }
      w.calls.push(call)
      const key = method + ' ' + url.replace('https://script.googleapis.com/v1/projects/SCRIPT1', '')
      if (o.throwOn && o.throwOn.indexOf(url) >= 0) throw new Error('Address unavailable: ' + url)
      // A fetch that throws, as UrlFetchApp does on a timeout or "Service
      // invoked too many times". `after` lets the request land first.
      const thrower = o.throwKey && o.throwKey(key, w)
      if (thrower === 'before') throw new Error('Exception: Service invoked too many times for one day: urlfetch.')
      if (o.fail && o.fail[key]) return reply(o.fail[key].status, o.fail[key].body || { error: { message: 'stub ' + key } })
      if (url === gs.DEPLOY_MANIFEST_URL) return reply(200, manifest)
      // Sister deploy (Sister.gs) runs after a current tick: nothing listed.
      if (url === gs.SISTER_MANIFEST_URL) return reply(404, '404: Not Found')
      if (url === gs.BUNDLE_URL) return reply(200, null, bytes)
      if (url === gs.DEPLOY_REPO_API_URL) return reply(200, o.repo || { id: gs.DEPLOY_REPO_ID, full_name: 'brienchua818/tiktokshop' })
      if (key === 'get /content') return reply(200, { scriptId: 'SCRIPT1', files: w.files })
      if (key.indexOf('get /content?versionNumber=') === 0) {
        const v = Number(key.split('=')[1])
        return w.versionFiles[v] ? reply(200, { scriptId: 'SCRIPT1', files: w.versionFiles[v] }) : reply(404, { error: { message: 'no version ' + v } })
      }
      if (key === 'put /content') {
        w.contentPuts.push(call.payload.files)
        const status = o.putContent ? o.putContent(w.contentPuts.length) : 200
        if (status !== 200) return reply(status, { error: { message: 'stub put content' } })
        // The project's HEAD is what triggers run: saving it changes the
        // build the next tick executes.
        w.files = call.payload.files
        const stamp = w.files.map((f) => /^var BACKEND_BUILD = '([^'\n]*)';$/m.exec(f.source || '')).filter(Boolean)[0]
        if (stamp) gs.__setBackendBuild(stamp[1])
        if (thrower === 'after') throw new Error('Exception: Timeout: ' + url)
        return reply(200, call.payload)
      }
      if (key === 'post /versions') {
        w.versions++
        w.versionFiles[6 + w.versions] = plain(w.files)
        if (thrower === 'after') throw new Error('Exception: Timeout: ' + url)
        return reply(200, { versionNumber: 6 + w.versions })
      }
      if (key.indexOf('get /deployments/') === 0) {
        const id = decodeURIComponent(key.slice('get /deployments/'.length))
        if (w.live[id] === undefined) return reply(404, { error: { message: 'no deployment ' + id } })
        return reply(200, { deploymentId: id, deploymentConfig: { scriptId: 'SCRIPT1', versionNumber: w.live[id] } })
      }
      if (key.indexOf('get /deployments') === 0) {
        const m = /pageToken=([^&]+)/.exec(url)
        const i = m ? Number(decodeURIComponent(m[1]).replace('page', '')) : 0
        return reply(200, Object.assign({ deployments: pages[i] }, i + 1 < pages.length ? { nextPageToken: 'page' + (i + 1) } : {}))
      }
      if (key.indexOf('put /deployments/') === 0) {
        w.live[decodeURIComponent(key.slice('put /deployments/'.length))] = call.payload.deploymentConfig.versionNumber
        if (thrower === 'after') throw new Error('Exception: Timeout: ' + url)
        return reply(200, call.payload)
      }
      throw new Error('unexpected fetch ' + key)
    } })
    gs.__setScriptApp({
      getOAuthToken: () => 'oauth-token',
      getScriptId: () => 'SCRIPT1',
      getService: () => { w.serviceCalls++; return { getUrl: () => o.serviceUrl !== undefined ? o.serviceUrl : execUrl('DEP1') } },
      getProjectTriggers: () => w.triggers.slice(),
      deleteTrigger: (t) => { w.deleted.push(t.getHandlerFunction()); w.triggers.splice(w.triggers.indexOf(t), 1) },
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (n) => ({ create: () => {
        const t = trigger(fn); w.created.push({ fn, n }); w.triggers.push(t); return t } }) }) }),
    })
    gs.__setSession(o.session || sessionOf(OWNER, OWNER))
    // HEAD starts as the old paste, unless a test says otherwise.
    gs.__setBackendBuild(o.running !== undefined ? o.running : OLD_BUILD)
    w.trigger = trigger
    gs.__setSheetImpl(() => ({ appendRow: (r) => w.logRows.push(r) }))
    lockState.refused = false
    delete authState.props[gs.DEPLOY_STATE_KEY]
    // A sister-deploy key and its Drive file already made, so a current tick's
    // runSisterDeploy_ only reads its (absent) manifest.
    authState.props[gs.SISTER_KEY_PROP] = 'f'.repeat(64)
    authState.props[gs.SISTER_STATE_KEY] = JSON.stringify({ keyFileId: 'KEYFILE', keyFileCheckedAt: Date.now(),
      keyFp: require('crypto').createHmac('sha256', Buffer.from('f'.repeat(64), 'hex')).update('id').digest('hex').slice(0, 16) })
    Object.keys(CACHE.store).forEach((k) => { if (k.indexOf('warn:') === 0) delete CACHE.store[k] })
    w.api = () => w.calls.filter((c) => c.url.indexOf('script.googleapis.com') >= 0)
    w.writes = () => w.api().filter((c) => c.method !== 'get')
    w.github = () => w.calls.filter((c) => c.url.indexOf('script.googleapis.com') < 0)
    w.state = () => JSON.parse(authState.props[gs.DEPLOY_STATE_KEY] || '{}')
    w.setState = (s) => { authState.props[gs.DEPLOY_STATE_KEY] = JSON.stringify(s) }
    w.warns = () => w.logRows.filter((r) => r[2] === 'warn')
    w.noWarnCache = () => Object.keys(CACHE.store).forEach((k) => { if (k.indexOf('warn:') === 0) delete CACHE.store[k] })
    return w
  }
  const savedSheet = gs.__getSheetImpl()
  const savedFetch = gs.__getUrlFetch()
  const savedScriptApp = gs.__getScriptApp()
  const savedSession = gs.__getSession()
  const realNow = Date.now
  const at = (t, fn) => { Date.now = () => t; try { return fn() } finally { Date.now = realNow } }
  const T0 = 1_800_000_000_000

  check('the repository is fixed in code: main of brienchua818/tiktokshop, pinned by its id', () => {
    eq(gs.DEPLOY_MANIFEST_URL, 'https://raw.githubusercontent.com/brienchua818/tiktokshop/main/apps-script/DEPLOY.json')
    eq(gs.BUNDLE_URL, 'https://raw.githubusercontent.com/brienchua818/tiktokshop/main/apps-script/TikShopBackend.gs')
    eq(gs.DEPLOY_REPO_API_URL, 'https://api.github.com/repos/brienchua818/tiktokshop')
    eq(gs.DEPLOY_REPO_ID, 1357132103)
  })

  check('sha256Hex_ matches node (and so hashlib in the build) on non-ASCII bytes', () => {
    const buf = Buffer.from(bundleOf(BUILD), 'utf8')
    eq(gs.sha256Hex_(signed(buf)), hex(buf))
  })

  check('no-op when the deployed sha256, the recorded build and the running build all match main', () => {
    const w = world({ running: BUILD })
    w.setState({ sha256: w.manifest.sha256, build: BUILD, version: 6, deploymentId: 'DEP1', liveCheckedAt: Date.now() - 5 * 60 * 1000 })
    eq(gs.checkForDeploy_().status, 'current')
    eq(w.calls.map((c) => c.url), [gs.DEPLOY_MANIFEST_URL], 'one fetch: no repository check, no API call')
    eq(w.state().build, BUILD)
  })

  // ── finding 1: HEAD drift ──
  check('drift: HEAD overwritten with older code (an editor tab saved) gets the live code back, sha alone is not enough', () => {
    const w = world()
    eq(gs.checkForDeploy_().status, 'deployed')
    eq(w.live.DEP1, 7)
    // An editor tab left open saves the old paste over HEAD.
    w.files = plain(baseFiles())
    gs.__setBackendBuild(OLD_BUILD)
    const r = gs.checkForDeploy_()
    eq([r.status, r.direction, r.build, r.version], ['converged', 'back', BUILD, 7])
    eq(w.files[1].source, w.text, 'main put back over the stale HEAD, from version 7')
    eq(w.files[0].source, baseFiles()[0].source, 'appsscript.json left as HEAD has it')
    eq(w.versions, 1, 'putting it back spent no version')
    eq(gs.checkForDeploy_().status, 'current', 'and once HEAD runs main it is current')
  })

  check('drift: a recorded build other than main\'s is redeployed too', () => {
    const w = world({ running: BUILD })
    w.setState({ sha256: w.manifest.sha256, build: 'something else' })
    eq(gs.checkForDeploy_().status, 'deployed')
  })

  check('drift: an unstamped HEAD is never current', () => {
    const w = world({ running: '' })
    w.setState({ sha256: w.manifest.sha256, build: BUILD })
    eq(gs.checkForDeploy_().status, 'deployed')
  })

  check('drift: the sha is cleared before redeploying, so a failed redeploy is not read as current', () => {
    const w = world({ running: OLD_BUILD, fail: { 'post /versions': { status: 500 } } })
    w.setState({ sha256: w.manifest.sha256, build: BUILD })
    eq(gs.checkForDeploy_().code, 'TS-DEP-08')
    eq(w.state().sha256, '')
  })

  check('a bundle that does not hash to the manifest is skipped silently, nothing touched', () => {
    const w = world({ manifestSha: 'f'.repeat(64) })
    eq(gs.checkForDeploy_().status, 'mismatch')
    eq(w.api().length, 0)
    eq(w.warns().length, 0)
    eq(w.state().busyUntil, 0, 'the claim is released so the next run retries')
    eq(w.state().sha256, undefined)
  })

  // ── finding 3: the pair committed apart ──
  check('pair: the same manifest unmatched for 30 minutes warns TS-DEP-17 once, not before', () => {
    const w = world({ manifestSha: 'f'.repeat(64) })
    at(T0, () => gs.checkForDeploy_())
    w.noWarnCache()
    at(T0 + 29 * 60 * 1000, () => gs.checkForDeploy_())
    eq(w.warns().length, 0, 'main moving mid-fetch is not a fault')
    w.noWarnCache()
    at(T0 + 30 * 60 * 1000, () => gs.checkForDeploy_())
    eq(w.warns().length, 1)
    if (w.warns()[0][4].indexOf('[TS-DEP-17]') !== 0) throw new Error(w.warns()[0][4])
    w.noWarnCache()
    at(T0 + 3 * HOUR, () => gs.checkForDeploy_())
    eq(w.warns().length, 1, 'once per manifest')
  })

  check('pair: a different manifest restarts the 30 minutes', () => {
    const w = world({ manifestSha: 'f'.repeat(64) })
    w.setState({ pairSha: 'e'.repeat(64), pairSince: T0 - 5 * HOUR, pairWarned: false })
    at(T0, () => gs.checkForDeploy_())
    eq(w.warns().length, 0)
    eq([w.state().pairSha, w.state().pairSince], ['f'.repeat(64), T0])
  })

  check('a bundle without the updater is refused before any API call', () => {
    for (const omit of ['function checkForDeploy_', 'function installAutoDeploy', 'function autoDeployTick']) {
      const w = world({ bundle: bundleOf(BUILD, [omit]) })
      const r = gs.checkForDeploy_()
      eq([r.status, r.code], ['failed', 'TS-DEP-14'], omit)
      eq(w.api().length, 0, omit)
    }
  })

  check('a bundle without doPost is refused', () => {
    const w = world({ bundle: bundleOf(BUILD, ['function doPost']) })
    eq(gs.checkForDeploy_().code, 'TS-DEP-14')
    eq(w.api().length, 0)
  })

  check('a bundle stamped with another build than the manifest is refused', () => {
    const w = world({ bundle: bundleOf('zzz9999 2026-12-01'), build: BUILD })
    eq(gs.checkForDeploy_().code, 'TS-DEP-04')
    eq(w.api().length, 0)
  })

  // ── finding 7: a bundle that does not compile ──
  check('a bundle with a syntax error is refused before any API call (TS-DEP-18)', () => {
    const broken = bundleOf(BUILD).replace('function doPost(e) {}', 'function doPost(e) { if (')
    const w = world({ bundle: broken })
    eq(gs.checkForDeploy_().code, 'TS-DEP-18')
    eq(w.api().length, 0)
    eq(w.contentPuts.length, 0)
  })

  check('a bundle redeclaring a const is refused too', () => {
    const w = world({ bundle: bundleOf(BUILD) + 'const A = 1;\nconst A = 2;\n' })
    eq(gs.checkForDeploy_().code, 'TS-DEP-18')
  })

  check('deploys: exactly the stamped file replaced, every other file sent back unchanged', () => {
    const w = world()
    eq(gs.checkForDeploy_().status, 'deployed')
    const put = w.api().filter((c) => c.method === 'put' && /\/content$/.test(c.url))
    eq(put.length, 1)
    const before = baseFiles()
    const sent = put[0].payload.files
    eq(sent.map((f) => [f.name, f.type]), before.map((f) => [f.name, f.type]))
    eq(sent[1].source, w.text, 'Code replaced by the bundle')
    eq([sent[0].source, sent[2].source, sent[3].source], [before[0].source, before[2].source, before[3].source])
    eq(put[0].payload.scriptId, 'SCRIPT1')
  })

  // ── finding 2: never half-deployed ──
  check('deploys: the deployment is resolved before anything changes, then version, then the move', () => {
    const w = world()
    w.setState({ deploymentId: 'DEP1', version: 6 })
    gs.checkForDeploy_()
    const api = w.api().map((c) => c.method + ' ' + c.url.replace('https://script.googleapis.com/v1/projects/', ''))
    eq(api, ['get SCRIPT1/deployments?pageSize=50', 'get SCRIPT1/content', 'put SCRIPT1/content',
      'post SCRIPT1/versions', 'put SCRIPT1/deployments/DEP1'])
    eq(w.api()[3].payload, { description: BUILD })
    eq(w.api()[4].payload, { deploymentConfig: { scriptId: 'SCRIPT1', versionNumber: 7, manifestFileName: 'appsscript', description: BUILD } })
    if (!w.api().every((c) => c.auth === 'Bearer oauth-token')) throw new Error('an API call went without the token')
    const s = w.state()
    eq([s.sha256, s.build, s.version, s.deploymentId, s.pending], [w.manifest.sha256, BUILD, 7, 'DEP1', null])
    const row = w.logRows.filter((r) => r[1] === 'auto-deploy')[0]
    eq([row[1], row[2], row[5]], ['auto-deploy', 'deploy', 'ok'])
    if (row[4].indexOf('build ' + BUILD + ' (' + w.manifest.lines + ' lines)') !== 0) throw new Error(row[4])
    eq(gs.checkForDeploy_().status, 'current', 'and the next run is a no-op')
  })

  check('half-deploy: deployments cannot be listed, so nothing is changed at all', () => {
    const w = world({ fail: { 'get /deployments?pageSize=50': { status: 500 } } })
    eq(gs.checkForDeploy_().code, 'TS-DEP-09')
    eq(w.writes().length, 0)
    eq(w.state().pending, undefined)
  })

  check('half-deploy: no version could be cut, so HEAD gets the original files back, no pending', () => {
    const w = world({ fail: { 'post /versions': { status: 400 } } })
    eq(gs.checkForDeploy_().code, 'TS-DEP-08')
    eq(w.contentPuts.length, 2)
    eq(w.contentPuts[1], plain(baseFiles()), 'the files from the GET, exactly')
    eq(w.files, plain(baseFiles()))
    eq(w.state().pending, undefined, 'no version, so nothing pending')
    eq(w.state().sha256, undefined)
  })

  check('half-deploy: the move failed, so HEAD is restored and the version is kept as pending', () => {
    const w = world({ fail: { 'put /deployments/DEP1': { status: 500 } } })
    eq(gs.checkForDeploy_().code, 'TS-DEP-10')
    eq(w.files, plain(baseFiles()), 'HEAD runs what the web app runs')
    eq(w.state().pending, { sha256: w.manifest.sha256, version: 7 })
  })

  check('half-deploy: the put-back failing too is its own code, TS-DEP-23', () => {
    const w = world({ fail: { 'post /versions': { status: 400 } }, putContent: (n) => (n === 2 ? 503 : 200) })
    const r = gs.checkForDeploy_()
    eq(r.code, 'TS-DEP-23')
    if (!/TS-DEP-08|Could not create a version/.test(r.error)) throw new Error(r.error)
  })

  check('the /dev URL from ScriptApp is never used; the one versioned web app is', () => {
    const w = world({ serviceUrl: 'https://script.google.com/macros/s/SCRIPT1/dev' })
    gs.checkForDeploy_()
    eq(w.api().filter((c) => c.method === 'put' && /deployments/.test(c.url)).map((c) => c.url.split('/').pop()), ['DEP1'])
  })

  // ── finding 6: which deployment ──
  check('tick: the deployment recorded at install wins, even when ScriptApp points at another', () => {
    const w = world({ serviceUrl: execUrl('A'), deployments: [wa('A', 1), wa('B', 2)] })
    w.setState({ deploymentId: 'B' })
    eq(gs.checkForDeploy_().status, 'deployed')
    eq(w.api().filter((c) => c.method === 'put' && /deployments/.test(c.url)).map((c) => c.url.split('/').pop()), ['B'])
    eq(w.serviceCalls, 0, 'getUrl is for install only')
  })

  check('tick: every page of deployments is read (nextPageToken)', () => {
    const w = world({ deploymentPages: [[HEAD_DEP, wa('A', 1)], [wa('B', 2)]] })
    w.setState({ deploymentId: 'B' })
    eq(gs.checkForDeploy_().status, 'deployed')
    eq(w.api().filter((c) => c.method === 'get' && /deployments\?/.test(c.url)).length, 2)
    eq(w.api().filter((c) => c.method === 'put' && /deployments/.test(c.url)).map((c) => c.url.split('/').pop()), ['B'])
  })

  check('tick: two web-app deployments and the recorded one gone: refused before anything changes', () => {
    const w = world({ serviceUrl: execUrl('A'), deployments: [wa('A', 1), wa('B', 2)] })
    w.setState({ deploymentId: 'GONE' })
    eq(gs.checkForDeploy_().code, 'TS-DEP-11')
    eq(w.writes().length, 0)
  })

  check('two files carrying the stamp: refused, nothing saved', () => {
    const files = baseFiles().concat([{ name: 'Copy', type: 'SERVER_JS', source: oldCode }])
    const w = world({ files })
    eq(gs.checkForDeploy_().code, 'TS-DEP-06')
    eq(w.writes().length, 0)
  })

  check('a failing deploy warns once per bundle per hour, and reuses its version', () => {
    const w = world({ fail: { 'put /deployments/DEP1': { status: 500 } } })
    at(T0, () => eq(gs.checkForDeploy_().code, 'TS-DEP-10'))
    w.noWarnCache()
    at(T0 + 5 * 60 * 1000, () => eq(gs.checkForDeploy_().code, 'TS-DEP-10'))
    w.noWarnCache()
    at(T0 + 30 * 60 * 1000, () => gs.checkForDeploy_())
    eq(w.warns().length, 1, 'one warning in the first hour')
    w.noWarnCache()
    at(T0 + 61 * 60 * 1000, () => gs.checkForDeploy_())
    eq(w.warns().length, 2, 'and one more after it')
    if (w.warns()[0][4].indexOf('[TS-DEP-10]') !== 0) throw new Error(w.warns()[0][4])
    eq(w.versions, 1, 'four failed runs spent one version, not four')
    eq(w.contentPuts.length, 8, 'each run saved main and then put the original back')
    eq(w.files, plain(baseFiles()))
    eq(w.state().lastError.indexOf('[TS-DEP-10]'), 0)
    eq(w.state().sha256, undefined, 'not recorded as deployed')
  })

  check('a pending version is deployed together with saving main to HEAD', () => {
    const w = world()
    w.setState({ pending: { sha256: w.manifest.sha256, version: 9 } })
    eq(gs.checkForDeploy_().version, 9)
    eq(w.versions, 0)
    eq(w.files[1].source, w.text)
  })

  check('a new bundle failing within the hour warns at once', () => {
    const w = world({ fail: { 'get /content': { status: 403 } } })
    w.setState({ failSha: 'b'.repeat(64), failAt: Date.now() })
    gs.checkForDeploy_()
    eq(w.warns().length, 1)
  })

  // ── finding 5: trust anchor ──
  check('repo: every GitHub fetch refuses redirects', () => {
    const w = world()
    gs.checkForDeploy_()
    eq(w.github().map((c) => c.url), [gs.DEPLOY_MANIFEST_URL, gs.DEPLOY_REPO_API_URL, gs.BUNDLE_URL])
    eq(w.github().map((c) => c.opt.followRedirects), [false, false, false])
  })

  check('repo: the name now belongs to another repository id: refused, nothing fetched or changed', () => {
    const w = world({ repo: { id: 999, full_name: 'brienchua818/tiktokshop' } })
    const r = gs.checkForDeploy_()
    eq([r.status, r.code], ['failed', 'TS-DEP-20'])
    eq(w.github().map((c) => c.url), [gs.DEPLOY_MANIFEST_URL, gs.DEPLOY_REPO_API_URL])
    eq(w.api().length, 0)
    eq(w.warns().length, 1)
  })

  check('repo: a rename (301) is refused, not followed, and warned at once', () => {
    const w = world({ fail: { ['get ' + gs.DEPLOY_REPO_API_URL]: { status: 301, body: { message: 'Moved Permanently' } } } })
    const r = gs.checkForDeploy_()
    eq([r.status, r.code], ['failed', 'TS-DEP-19'])
    if (!/renamed/.test(r.error)) throw new Error(r.error)
    eq(w.api().length, 0)
    eq(w.warns().length, 1)
  })

  check('repo: GitHub\'s API rate limit (403 "rate limit") is a quiet retry', () => {
    const w = world({ fail: { ['get ' + gs.DEPLOY_REPO_API_URL]: { status: 403, body: { message: 'API rate limit exceeded for 1.2.3.4' } } } })
    eq(gs.checkForDeploy_().status, 'retry')
    eq(w.warns().length, 0)
    eq(w.state().busyUntil, 0)
  })

  // ── finding 8: transient GitHub errors ──
  check('transient: 503 / 429 / no answer on the manifest are retried quietly, with lastError', () => {
    for (const o of [{ fail: { ['get ' + gs.DEPLOY_MANIFEST_URL]: { status: 503 } } },
      { fail: { ['get ' + gs.DEPLOY_MANIFEST_URL]: { status: 429 } } },
      { throwOn: [gs.DEPLOY_MANIFEST_URL] }]) {
      const w = world(o)
      const r = at(T0, () => gs.autoDeployTick(TRIGGER))
      eq([r.status, r.code], ['retry', 'TS-DEP-01'])
      eq(w.warns().length, 0)
      eq(w.state().retrySince, T0)
      if (!/TS-DEP-01/.test(w.state().lastError)) throw new Error(w.state().lastError)
    }
  })

  check('transient: warned only once the failures have lasted 6 hours, then hourly', () => {
    const w = world({ fail: { ['get ' + gs.BUNDLE_URL]: { status: 502 } } })
    for (let m = 0; m < 6 * 60; m += 5) { w.noWarnCache(); at(T0 + m * 60 * 1000, () => gs.checkForDeploy_()) }
    eq(w.warns().length, 0, 'nothing for 5 h 55 min')
    eq(w.state().retrySince, T0)
    w.noWarnCache()
    const r = at(T0 + 6 * HOUR, () => gs.checkForDeploy_())
    eq([r.status, r.code], ['retry', 'TS-DEP-03'])
    eq(w.warns().length, 1)
    w.noWarnCache()
    at(T0 + 6 * HOUR + 5 * 60 * 1000, () => gs.checkForDeploy_())
    eq(w.warns().length, 1, 'not again within the hour')
    eq(w.state().busyUntil, 0, 'the claim is released each time')
  })

  check('transient: a successful check ends the outage clock', () => {
    const w = world({ running: BUILD })
    w.setState({ sha256: w.manifest.sha256, build: BUILD, version: 6, deploymentId: 'DEP1', retrySince: T0 - 5 * HOUR })
    eq(gs.checkForDeploy_().status, 'current')
    eq(w.state().retrySince, 0)
  })

  check('a 404 on the manifest is not transient: warned at once', () => {
    const w = world({ fail: { ['get ' + gs.DEPLOY_MANIFEST_URL]: { status: 404 } } })
    eq(gs.checkForDeploy_().code, 'TS-DEP-01')
    eq(w.warns().length, 1)
  })

  check('a run in progress keeps a second one out', () => {
    const w = world()
    w.setState({ busyUntil: Date.now() + 60000 })
    eq(gs.checkForDeploy_().status, 'busy')
    eq(w.api().length, 0)
  })

  check('a deploy writes one Script Property and no other', () => {
    world({ fail: { 'post /versions': { status: 400 } } })
    const before = Object.assign({}, authState.props)
    gs.checkForDeploy_()
    world()
    gs.checkForDeploy_()
    const changed = Object.keys(authState.props).filter((k) => authState.props[k] !== before[k])
    eq(changed, [gs.DEPLOY_STATE_KEY])
  })

  // ── finding 4: anonymous callers ──
  check('autoDeployTick does nothing unless Apps Script\'s trigger called it', () => {
    for (const e of [undefined, {}, { triggerUid: '' }, 'x', { triggerUid: 'x' }, { triggerUid: 'uid-syncRecentOrders' }]) {
      const w = world()
      eq(gs.autoDeployTick(e).status, 'refused')
      eq(w.calls.length, 0)
    }
    const w = world()
    eq(gs.autoDeployTick(TRIGGER).status, 'deployed')
  })

  check('installAutoDeploy / uninstallAutoDeploy refuse anyone but the owner in the editor', () => {
    for (const session of [sessionOf('', OWNER), sessionOf('someone@example.com', OWNER), sessionOf('', '')]) {
      const w = world({ session })
      w.triggers.push(w.trigger('autoDeployTick'))
      throws(() => gs.installAutoDeploy(), /TS-AUTH-01|owner/)
      throws(() => gs.uninstallAutoDeploy(), /owner/)
      eq(w.calls.length, 0)
      eq([w.created.length, w.deleted.length], [0, 0])
      eq(authState.props[gs.DEPLOY_STATE_KEY], undefined)
    }
    const w = world({ session: { getActiveUser: () => { throw new Error('no session') } } })
    throws(() => gs.installAutoDeploy(), /owner/)
  })

  check('the owner check compares emails case-insensitively and needs both', () => {
    gs.__setSession(sessionOf('Owner@Example.com', 'owner@example.com'))
    eq(gs.isOwnerRun_(), true)
    gs.__setSession(sessionOf('', ''))
    eq(gs.isOwnerRun_(), false)
    world()
    eq(gs.isTriggerRun_(TRIGGER, 'autoDeployTick'), true)
    eq(gs.isTriggerRun_({}, 'autoDeployTick'), false)
  })

  // ── review finding 3: the first tick deploys; nobody clicks Deploy ──
  check('installAutoDeploy: exactly one 5-minute trigger, nothing recorded as deployed, nothing deployed yet', () => {
    const w = world({ triggers: [], running: BUILD })
    w.triggers.push(w.trigger('autoDeployTick'), w.trigger('syncRecentOrders'))
    w.setState({ sha256: 'a'.repeat(64), build: 'x', version: 3, inflight: { build: 'x' } })
    const msg = gs.installAutoDeploy()
    eq(w.created, [{ fn: 'autoDeployTick', n: 5 }])
    eq(w.deleted, ['autoDeployTick'])
    eq(w.triggers.map((t) => t.getHandlerFunction()).sort(), ['autoDeployTick', 'syncRecentOrders'])
    eq([w.state().sha256, w.state().build, w.state().version, w.state().inflight, w.state().deploymentId], ['', '', undefined, null, 'DEP1'])
    for (const re of [/Auto-deploy is on/, /"Code"/, /Within 5 minutes it deploys main \(build abc1234 2026-12-02\)/,
      /no Deploy step to do by hand/, /Close this editor tab/]) {
      if (!re.test(msg)) throw new Error(re + ' not in ' + msg)
    }
    eq(w.logRows.filter((r) => r[1] === 'auto-deploy' && r[2] === 'install').length, 1)
    eq(w.writes().length, 0, 'installing deploys nothing')
    eq(gs.deployStatus_().trigger, true)
  })

  check('first tick after install, HEAD already main (the paste): no save, ONE version, deployment moved; then current', () => {
    const w = world({ running: BUILD })
    w.files = plain(baseFiles()).map((f) => (f.name === 'Code' ? Object.assign({}, f, { source: w.text }) : f))
    gs.installAutoDeploy()
    const r = gs.autoDeployTick(TRIGGER)
    eq([r.status, r.version], ['deployed', 7])
    eq(w.contentPuts.length, 0, 'HEAD already held main: nothing saved')
    eq(w.versions, 1)
    eq(w.live.DEP1, 7, 'the live deployment moved by the tick, not by hand')
    eq([w.state().version, w.state().build, w.state().sha256], [7, BUILD, w.manifest.sha256])
    const cur = gs.autoDeployTick(TRIGGER)
    eq([cur.status, cur.sister && cur.sister.status], ['current', 'none'], 'a current tick also asks for sister work (none listed)')
    at(Date.now() + 2 * HOUR, () => eq(gs.autoDeployTick(TRIGGER).status, 'current', 'and the hourly live check agrees'))
    eq(w.versions, 1, 'no second version, ever')
  })

  check('first tick after install, HEAD still the old paste: main saved, one version, moved', () => {
    const w = world()
    gs.installAutoDeploy()
    eq(gs.checkForDeploy_().status, 'deployed')
    eq([w.versions, w.live.DEP1, w.files[1].source], [1, 7, w.text])
  })

  check('first tick after install, the deployment already runs exactly main: that version is reused, none cut', () => {
    const w = world({ running: BUILD })
    const mainFiles = plain(baseFiles()).map((f) => (f.name === 'Code' ? Object.assign({}, f, { source: w.text }) : f))
    w.files = mainFiles
    w.versionFiles[6] = mainFiles
    gs.installAutoDeploy()
    const r = gs.checkForDeploy_()
    eq([r.status, r.version], ['deployed', 6])
    eq([w.versions, w.contentPuts.length, w.live.DEP1], [0, 0, 6])
    eq(gs.checkForDeploy_().status, 'current')
  })

  check('install: several web apps and getUrl names none of them: refused, with how to name it', () => {
    const w = world({ serviceUrl: 'https://script.google.com/macros/s/SCRIPT1/dev', deployments: [HEAD_DEP, wa('A', 1), wa('B', 2)] })
    throws(() => gs.installAutoDeploy(), /installAutoDeploy\('<the app's \/exec URL>'\)/)
    eq(w.created.length, 0)
    eq(authState.props[gs.DEPLOY_STATE_KEY], undefined)
  })

  check('install: several web apps, getUrl names one of them: that one', () => {
    const w = world({ serviceUrl: execUrl('B'), deployments: [wa('A', 1), wa('B', 2)] })
    gs.installAutoDeploy()
    eq(w.state().deploymentId, 'B')
  })

  check('install: several web apps, the /exec URL given picks one by entryPoints[].webApp.url', () => {
    const w = world({ serviceUrl: null, deploymentPages: [[HEAD_DEP, wa('A', 1)], [wa('B', 2)]] })
    gs.installAutoDeploy(execUrl('B') + '?action=ping')
    eq(w.state().deploymentId, 'B')
  })

  check('install: an /exec URL no deployment has is refused', () => {
    const w = world({ deployments: [wa('A', 1), wa('B', 2)] })
    throws(() => gs.installAutoDeploy(execUrl('C')), /No versioned web-app deployment/)
    eq(w.created.length, 0)
  })

  check('install: the Run button\'s event object is not taken for a URL', () => {
    const w = world()
    gs.installAutoDeploy({ authMode: 'FULL' })
    eq(w.state().deploymentId, 'DEP1')
  })

  check('installAutoDeploy with the Apps Script API off: a clear message, no trigger', () => {
    const w = world({ fail: { 'get /content': { status: 403, body: { error: { message:
      'User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings then retry.' } } } } })
    throws(() => gs.installAutoDeploy(), /script\.google\.com\/home\/usersettings/)
    eq(w.created.length, 0)
  })

  check('uninstallAutoDeploy removes only its own trigger', () => {
    const w = world()
    w.triggers.push(w.trigger('autoDeployTick'), w.trigger('syncRecentOrders'))
    gs.uninstallAutoDeploy()
    eq(w.triggers.map((t) => t.getHandlerFunction()), ['syncRecentOrders'])
  })

  // ── review finding 1: a made-up triggerUid ──
  check('isTriggerRun_: only the uid of an existing trigger for that very handler', () => {
    const w = world({ triggers: [trigger('autoDeployTick', 'T-1'), trigger('syncRecentOrders', 'T-2')] })
    eq(gs.isTriggerRun_({ triggerUid: 'T-1' }, 'autoDeployTick'), true)
    eq(gs.isTriggerRun_({ triggerUid: 'T-2' }, 'syncRecentOrders'), true)
    eq(gs.isTriggerRun_({ triggerUid: 'x' }, 'autoDeployTick'), false, 'made up')
    eq(gs.isTriggerRun_({ triggerUid: 'T-2' }, 'autoDeployTick'), false, 'another handler\'s trigger')
    eq(gs.isTriggerRun_({ triggerUid: 'T-1' }), false, 'no handler named')
    gs.__setScriptApp({ getProjectTriggers: () => { throw new Error('no authorization') } })
    eq(gs.isTriggerRun_({ triggerUid: 'T-1' }, 'autoDeployTick'), false, 'triggers unreadable: refused')
    void w
  })

  check('a made-up triggerUid from google.script.run is refused by both trigger handlers, touching nothing', () => {
    const w = world({ session: sessionOf('', OWNER), triggers: [trigger('autoDeployTick', '4242'), trigger('syncRecentOrders', '77')] })
    eq(gs.autoDeployTick({ triggerUid: 'x' }).status, 'refused')
    eq(gs.autoDeployTick({ triggerUid: '77' }).status, 'refused')
    eq(w.calls.length, 0)
    delete CACHE.store.sync_running
    CACHE.ttl = {}
    eq(gs.syncRecentOrders({ triggerUid: 'x' }), { status: 'refused' })
    eq(gs.syncRecentOrders({ triggerUid: '4242' }), { status: 'refused' })
    eq(CACHE.ttl.sync_running, undefined, 'it never reached the run guard')
    eq(authState.props[gs.DEPLOY_STATE_KEY], undefined)
  })

  // ── review finding 2: a fetch that throws, and a run that dies ──
  check('throw: POST /versions throws (service invoked too many times): HEAD put back, nothing pending, mark cleared', () => {
    const w = world({ throwKey: (k) => (k === 'post /versions' ? 'before' : '') })
    const r = gs.checkForDeploy_()
    eq([r.status, r.code], ['failed', 'TS-DEP-25'])
    eq(w.contentPuts.length, 2)
    eq(w.files, plain(baseFiles()), 'HEAD runs what the web app runs')
    eq([w.state().pending, w.state().inflight, w.state().sha256, w.state().busyUntil], [undefined, null, undefined, 0])
    eq(w.live.DEP1, 6)
  })

  check('throw: the version landed but its answer timed out: HEAD still put back', () => {
    const w = world({ throwKey: (k) => (k === 'post /versions' ? 'after' : '') })
    eq(gs.checkForDeploy_().code, 'TS-DEP-25')
    eq(w.files, plain(baseFiles()))
    eq(w.state().inflight, null)
  })

  check('throw: the save to HEAD threw after landing: put back as well', () => {
    const w = world({ throwKey: (k, ww) => (k === 'put /content' && ww.contentPuts.length === 0 ? 'after' : '') })
    eq(gs.checkForDeploy_().code, 'TS-DEP-25')
    eq(w.contentPuts.length, 2)
    eq(w.files, plain(baseFiles()))
  })

  check('throw: the move threw, HEAD put back, version kept pending and reused by the next run', () => {
    let n = 0
    const w = world({ throwKey: (k) => (k === 'put /deployments/DEP1' && ++n === 1 ? 'before' : '') })
    eq(gs.checkForDeploy_().code, 'TS-DEP-25')
    eq(w.files, plain(baseFiles()))
    eq(w.state().pending, { sha256: w.manifest.sha256, version: 7 })
    eq(gs.checkForDeploy_().status, 'deployed')
    eq([w.versions, w.live.DEP1], [1, 7])
  })

  check('throw: the put-back throws too: TS-DEP-23, the mark stays, and a later run converges forward', () => {
    let posts = 0
    let puts = 0
    const w = world({ throwKey: (k) => (k === 'post /versions' && ++posts === 1 ? 'before'
      : k === 'put /content' && ++puts === 2 ? 'before' : '') })
    const r = gs.checkForDeploy_()
    eq(r.code, 'TS-DEP-23')
    eq(w.files[1].source, w.text, 'HEAD holds main ...')
    eq(w.live.DEP1, 6, '... while the web app runs version 6')
    eq(w.state().inflight.sha256, w.manifest.sha256)
    // GitHub is down for the later run: converging does not need it.
    w.calls.length = 0
    gs.__setUrlFetch({ fetch: ((inner) => (url, opt) => {
      if (url.indexOf('githubusercontent') >= 0 || url.indexOf('api.github.com') >= 0) throw new Error('DNS error: ' + url)
      return inner(url, opt)
    })(gs.__getUrlFetch().fetch) })
    const r2 = gs.checkForDeploy_()
    eq([r2.status, r2.direction, r2.version], ['converged', 'forward', 7])
    eq(w.live.DEP1, 7)
    eq(w.calls.filter((c) => /github/.test(c.url)).length, 0, 'no GitHub at all')
    eq([w.state().sha256, w.state().build, w.state().version, w.state().inflight, w.state().pending], [w.manifest.sha256, BUILD, 7, null, null])
    eq(w.logRows.filter((x) => x[1] === 'auto-deploy' && x[2] === 'converge').length, 1)
  })

  check('six-minute kill between the save and the move (no catch ran): the next run finishes it, reusing the version', () => {
    const w = world({ running: BUILD })
    // What a run killed after POST /versions leaves: HEAD is main, version 7
    // cut (pending), the deployment still on 6, the mark set, the claim stale.
    w.files = plain(baseFiles()).map((f) => (f.name === 'Code' ? Object.assign({}, f, { source: w.text }) : f))
    w.versionFiles[7] = plain(w.files)
    w.setState({ deploymentId: 'DEP1', build: OLD_BUILD, version: 6, busyUntil: T0 - 1,
      pending: { sha256: w.manifest.sha256, version: 7 },
      inflight: { sha256: w.manifest.sha256, build: BUILD, lines: w.manifest.lines, deploymentId: 'DEP1', at: T0 - 60000 } })
    const r = at(T0, () => gs.checkForDeploy_())
    eq([r.status, r.direction, r.version], ['converged', 'forward', 7])
    eq([w.versions, w.live.DEP1, w.contentPuts.length], [0, 7, 0])
    eq(at(T0 + 60000, () => gs.checkForDeploy_()).status, 'current')
  })

  check('six-minute kill after the move, before the state was written: recorded, and current in the same run', () => {
    const w = world({ running: BUILD })
    w.files = plain(baseFiles()).map((f) => (f.name === 'Code' ? Object.assign({}, f, { source: w.text }) : f))
    w.versionFiles[7] = plain(w.files)
    w.live.DEP1 = 7
    w.setState({ deploymentId: 'DEP1', build: OLD_BUILD, version: 6, pending: { sha256: w.manifest.sha256, version: 7 },
      inflight: { sha256: w.manifest.sha256, build: BUILD, lines: w.manifest.lines, deploymentId: 'DEP1' } })
    eq(gs.checkForDeploy_().status, 'current')
    eq([w.state().sha256, w.state().build, w.state().version, w.state().inflight], [w.manifest.sha256, BUILD, 7, null])
    eq(w.writes().length, 0, 'nothing to move or save')
  })

  check('a mark whose HEAD is not the verified bundle converges back to the live version', () => {
    const w = world({ running: 'stray 2026-12-01' })
    w.files = plain(baseFiles()).map((f) => (f.name === 'Code' ? Object.assign({}, f, { source: "function doPost(e) {}\nvar BACKEND_BUILD = 'stray 2026-12-01';\n" }) : f))
    w.setState({ deploymentId: 'DEP1', inflight: { sha256: w.manifest.sha256, build: BUILD, deploymentId: 'DEP1' } })
    const r = gs.checkForDeploy_()
    eq([r.status, r.direction, r.build], ['converged', 'back', OLD_BUILD])
    eq(w.files, plain(baseFiles()))
    eq([w.versions, w.live.DEP1], [0, 6])
    eq(gs.checkForDeploy_().status, 'deployed', 'and main is then deployed the usual way')
  })

  check('a mark whose HEAD carries the build but not the bytes is not trusted forward', () => {
    const w = world({ running: BUILD })
    w.files = plain(baseFiles()).map((f) => (f.name === 'Code' ? Object.assign({}, f, { source: w.text + '// edited\n' }) : f))
    w.setState({ deploymentId: 'DEP1', inflight: { sha256: w.manifest.sha256, build: BUILD, deploymentId: 'DEP1' } })
    eq(gs.checkForDeploy_().direction, 'back')
    eq(w.files, plain(baseFiles()))
  })

  check('converging cannot read the live deployment: warned, nothing changed', () => {
    const w = world({ running: BUILD, fail: { 'get /deployments/DEP1': { status: 500 } } })
    w.setState({ deploymentId: 'DEP1', inflight: { sha256: w.manifest.sha256, build: BUILD, deploymentId: 'DEP1' } })
    eq(gs.checkForDeploy_().code, 'TS-DEP-27')
    eq(w.writes().length, 0)
    eq(w.state().busyUntil, 0)
  })

  // ── review finding 3: the deployment itself is checked, hourly ──
  check('current: once an hour the live deployment\'s version is checked; moved by hand, main goes back on version 7', () => {
    const w = world()
    at(T0, () => eq(gs.checkForDeploy_().status, 'deployed'))
    eq(w.state().liveCheckedAt, T0)
    w.live.DEP1 = 6 // someone picked version 6 in Deploy → Manage deployments
    const before = w.api().length
    at(T0 + 30 * 60 * 1000, () => eq(gs.checkForDeploy_().status, 'current', 'within the hour: not asked'))
    eq(w.api().length, before)
    const r = at(T0 + HOUR, () => gs.checkForDeploy_())
    eq([r.status, r.version], ['deployed', 7])
    eq([w.live.DEP1, w.versions], [7, 1], 'moved back to the version of main already cut: none spent')
    at(T0 + 2 * HOUR + 1, () => eq(gs.checkForDeploy_().status, 'current'))
    eq(w.api().filter((c) => /deployments\/DEP1$/.test(c.url) && c.method === 'get').length, 3,
      'the first tick\'s, then one per hour')
  })

  check('current: the hourly deployment check failing is reported, not taken as current', () => {
    const w = world()
    at(T0, () => gs.checkForDeploy_())
    w.noWarnCache()
    const fetchNow = gs.__getUrlFetch().fetch
    gs.__setUrlFetch({ fetch: (url, opt) => {
      if (/deployments\/DEP1$/.test(url) && String((opt || {}).method || 'get') === 'get') {
        return { getResponseCode: () => 403, getContentText: () => '{"error":{"message":"denied"}}' }
      }
      return fetchNow(url, opt)
    } })
    eq(at(T0 + HOUR, () => gs.checkForDeploy_()).code, 'TS-DEP-27')
  })

  // ── review finding 5: api.github.com asked once a day ──
  check('repo identity: a confirmation is kept 24 hours in the one property, then asked again', () => {
    const w = world()
    at(T0, () => gs.checkForDeploy_())
    eq(w.state().repoCheckedAt, T0)
    // A new main: deployed without asking api.github.com again.
    w.setState(Object.assign(w.state(), { sha256: '' }))
    at(T0 + 23 * HOUR, () => gs.checkForDeploy_())
    eq(w.github().filter((c) => c.url === gs.DEPLOY_REPO_API_URL).length, 1)
    w.setState(Object.assign(w.state(), { sha256: '' }))
    at(T0 + 25 * HOUR, () => gs.checkForDeploy_())
    eq(w.github().filter((c) => c.url === gs.DEPLOY_REPO_API_URL).length, 2)
    eq(w.state().repoCheckedAt, T0 + 25 * HOUR)
  })

  check('repo identity: a refusal is never cached', () => {
    const w = world({ repo: { id: 999 } })
    gs.checkForDeploy_()
    eq(w.state().repoCheckedAt, undefined)
  })

  check('deployStatus says whether the last retry was GitHub rate-limiting', () => {
    let w = world({ fail: { ['get ' + gs.DEPLOY_REPO_API_URL]: { status: 403, body: { message: 'API rate limit exceeded for 1.2.3.4' } } } })
    at(T0, () => gs.checkForDeploy_())
    let st = gs.deployStatus_()
    eq([st.last_retry_rate_limited, st.last_retry], [true, new Date(T0).toISOString()])
    w = world({ fail: { ['get ' + gs.DEPLOY_MANIFEST_URL]: { status: 429 } } })
    gs.checkForDeploy_()
    eq(gs.deployStatus_().last_retry_rate_limited, true)
    w = world({ fail: { ['get ' + gs.DEPLOY_MANIFEST_URL]: { status: 503 } } })
    gs.checkForDeploy_()
    eq(gs.deployStatus_().last_retry_rate_limited, false)
    void w
  })

  check('the real sources pass the bundle check the deploy applies to them', () => {
    gs.checkBundle_(src + "\nvar BACKEND_BUILD = '" + BUILD + "';\n", BUILD)
  })

  check('deploymentIdFromUrl_ reads /exec URLs only', () => {
    eq(gs.deploymentIdFromUrl_('https://script.google.com/macros/s/AKfy-cb_12/exec'), 'AKfy-cb_12')
    eq(gs.deploymentIdFromUrl_('https://script.google.com/a/macros/x.com/s/AKfy/exec?x=1'), 'AKfy')
    eq(gs.deploymentIdFromUrl_('https://script.google.com/macros/s/SCRIPT1/dev'), '')
  })

  check('deployStatus is admin-only', () => {
    // The Users-sheet fakes live with the role tests; here the guard is read
    // from the router itself, as the route_ shape test above does.
    const body = src.slice(src.indexOf("case 'deployStatus':"))
    const next = body.indexOf('case ', 5)
    if (!/^case 'deployStatus':\s*if \(!isAdminNow_\(user\)\) return json_\(\{ error: 'Admins only\.' \}, 403\);/.test(body.slice(0, next)))
      throw new Error(body.slice(0, next))
  })

  // ── finding 4: every public function in the bundle ──
  //
  // google.script.run, from a page the anonymous web app serves, can call any
  // top-level function whose name does not end in "_". So every one of them
  // is either doGet/doPost, a trigger handler that checks e.triggerUid, or
  // starts with requireOwnerRun_. A new public function fails this until it
  // is one of the three.
  const ENTRY_POINTS = ['doGet', 'doPost']
  const TRIGGER_HANDLERS = { exportQueueTick: /^\s*if \(!isTriggerRun_\(e, EXPORT_TRIGGER_FN\)\) return/, autoDeployTick: /^\s*if \(!isTriggerRun_\(e, DEPLOY_TRIGGER_FN\)\) return/, syncRecentOrders: /^\s*(\/\/[^\n]*\n\s*)*if \(!isTriggerRun_\(e, SYNC_TRIGGER_FN\) && !isOwnerRun_\(\)\)/ }
  const publicFns = []
  for (const f of FILES) {
    const text = fs.readFileSync(path.join(DIR, f), 'utf8')
    for (const m of text.matchAll(/^function ([A-Za-z0-9$]*[A-Za-z0-9$])\s*\(([^)]*)\)\s*\{/gm)) {
      publicFns.push({ file: f, name: m[1], body: text.slice(m.index + m[0].length) })
    }
    // A public function could also hide as a top-level var.
    for (const m of text.matchAll(/^var ([A-Za-z0-9$]*[A-Za-z0-9$])\s*=\s*function/gm)) {
      throw new Error(f + ': top-level var ' + m[1] + ' = function is public; declare it as a function with a guard')
    }
  }

  check('public functions: the audited list', () => {
    eq(publicFns.map((p) => p.name).sort(), ['authorizeAll', 'authorizeHOUZE', 'authorizePaintingMatters',
      'authorizeTableMatters', 'autoDeployTick', 'checkSetup', 'checkStockSemantics', 'doGet', 'doPost',
      'exportQueueTick', 'inspectOrders', 'inspectProduct', 'installAutoDeploy', 'installOrderSync', 'removeOrderSync',
      'setupSheets', 'syncRecentOrders', 'ttAuthorizeUrl', 'ttSelfTest', 'uninstallAutoDeploy', 'warmShop'])
  })

  check('public functions: each is an entry point, a guarded trigger handler, or owner-only first thing', () => {
    const bad = []
    for (const p of publicFns) {
      if (ENTRY_POINTS.includes(p.name)) continue
      const re = TRIGGER_HANDLERS[p.name] || new RegExp("^\\s*requireOwnerRun_\\('" + p.name + "'\\);")
      if (!re.test(p.body)) bad.push(p.file + ':' + p.name)
    }
    eq(bad, [])
  })

  check('public functions: called anonymously, each owner-only one throws TS-AUTH-01 and touches nothing', () => {
    const w = world({ session: sessionOf('', OWNER) })
    const poison = new Proxy({}, { get: () => { throw new Error('touched a service') } })
    gs.__setScriptApp(poison)
    gs.__setUrlFetch(poison)
    for (const p of publicFns) {
      if (ENTRY_POINTS.includes(p.name) || TRIGGER_HANDLERS[p.name]) continue
      let err = null
      try { gs.__lookup(p.name)('HZ') } catch (e) { err = e }
      eq(err && err.code, 'TS-AUTH-01', p.name)
    }
    eq(w.logRows.length, 0)
  })

  check('syncRecentOrders: refused for a non-trigger, non-owner call, before the run guard', () => {
    world({ session: sessionOf('', OWNER) })
    delete CACHE.store.sync_running
    CACHE.ttl = {}
    eq(gs.syncRecentOrders(), { status: 'refused' })
    eq(gs.syncRecentOrders({}), { status: 'refused' })
    eq(CACHE.ttl.sync_running, undefined, 'it never reached the run guard')
  })

  check('the OAuth callback page escapes the error it shows', () => {
    const body = tiktokSrc.slice(tiktokSrc.indexOf('Could not connect'))
    if (!/String\(err\)\.replace\(\/\[&<>"'\]\/g/.test(body.slice(0, 200))) throw new Error(body.slice(0, 200))
  })

  // ── finding 3: TikShopBackend.gs and DEPLOY.json committed together ──
  //
  // DEPLOY.json names a bundle by sha256; a commit that carries one file and
  // not the other leaves main naming a bundle it does not hold, and nothing
  // deploys (or, the other way round, a stale manifest). Checked on disk and,
  // when git is here, in HEAD.
  const pairProblems = (manifestText, bundleBuf) => {
    let m
    try { m = JSON.parse(manifestText) } catch (e) { return ['DEPLOY.json is not JSON'] }
    const problems = []
    if (m.sha256 !== hex(bundleBuf)) problems.push('sha256 ' + m.sha256 + ' is not the bundle\'s ' + hex(bundleBuf))
    const stamp = /^var BACKEND_BUILD = '([^'\n]*)';$/m.exec(bundleBuf.toString('utf8'))
    if (!stamp || m.build !== stamp[1]) problems.push('build ' + m.build + ' is not the bundle\'s ' + (stamp && stamp[1]))
    const lines = bundleBuf.toString('utf8').split('\n').length - 1
    if (m.lines !== lines) problems.push('lines ' + m.lines + ' is not the bundle\'s ' + lines)
    return problems
  }

  check('pair: the checker itself catches each kind of drift', () => {
    const b = Buffer.from(bundleOf(BUILD))
    const good = JSON.stringify({ build: BUILD, sha256: hex(b), lines: bundleOf(BUILD).split('\n').length - 1 })
    eq(pairProblems(good, b), [])
    eq(pairProblems(good, Buffer.from(bundleOf(BUILD) + '// edit\n')).length, 2, 'sha and lines')
    eq(pairProblems(good.replace(BUILD, 'other'), b).length, 1, 'build')
    eq(pairProblems('{', b), ['DEPLOY.json is not JSON'])
  })

  const MANIFEST_PATH = path.join(DIR, 'DEPLOY.json')
  const BUNDLE_PATH = path.join(DIR, 'TikShopBackend.gs')
  check('pair: DEPLOY.json on disk matches TikShopBackend.gs on disk', () => {
    if (!fs.existsSync(MANIFEST_PATH)) return
    eq(pairProblems(fs.readFileSync(MANIFEST_PATH, 'utf8'), fs.readFileSync(BUNDLE_PATH)), [])
  })

  check('pair: DEPLOY.json in HEAD matches TikShopBackend.gs in HEAD', () => {
    const { spawnSync } = require('child_process')
    const show = (p) => spawnSync('git', ['show', 'HEAD:apps-script/' + p], { cwd: DIR, maxBuffer: 64 << 20 })
    const m = show('DEPLOY.json')
    if (m.status !== 0) return // not committed yet, or no git here
    const b = show('TikShopBackend.gs')
    if (b.status !== 0) throw new Error('DEPLOY.json is committed without TikShopBackend.gs')
    eq(pairProblems(m.stdout.toString('utf8'), b.stdout), [])
  })

  // ── finding 7: the built bundle loads ──
  check('the built TikShopBackend.gs loads in a fresh context and passes its own checkBundle_', () => {
    if (!fs.existsSync(BUNDLE_PATH)) return
    const vm = require('vm')
    const text = fs.readFileSync(BUNDLE_PATH, 'utf8')
    const ctx = vm.createContext({
      LOCK_STATE: { held: false, refused: false, acquisitions: 0, waits: [] },
      AUTH_STATE: { props: {}, status: 200, bodyText: '{}', throws: false },
      CACHE_STATE: { store: {} },
      NODE_CRYPTO: require('crypto'), Buffer, console,
    })
    vm.runInContext(stubs + text, ctx, { filename: BUNDLE_PATH })
    eq(typeof ctx.doPost, 'function', 'doPost')
    // A bundle built before self-deploy existed (the one committed until this
    // feature lands) has no updater to check. Any bundle built with it, and
    // every bundle that ships with a DEPLOY.json, must have all of it.
    const selfDeploying = fs.existsSync(MANIFEST_PATH) || /^ \*\s+\d+\. AutoDeploy\.gs$/m.test(text)
    if (!selfDeploying) return
    for (const fn of ['checkForDeploy_', 'autoDeployTick', 'installAutoDeploy', 'checkBundle_']) {
      eq(typeof ctx[fn], 'function', fn)
    }
    const stamp = /^var BACKEND_BUILD = '([^'\n]*)';$/m.exec(text)
    if (!stamp) throw new Error('the bundle carries no build stamp')
    eq(ctx.BACKEND_BUILD, stamp[1])
    ctx.checkBundle_(text, stamp[1])
  })

  gs.__setSheetImpl(savedSheet)
  gs.__setUrlFetch(savedFetch)
  gs.__setScriptApp(savedScriptApp)
  gs.__setSession(savedSession)
  delete authState.props[gs.DEPLOY_STATE_KEY]
}

// ---------------------------------------------------------------------------
// The word pad (Brien approved, 5 Dec): shared words as ONE Script Property,
// edited by intent ops merged into whatever is stored now, under the lock;
// and the team's predictions counted from the SKUs and Order Items tabs,
// cached six hours.
// ---------------------------------------------------------------------------
console.log('\nword pad')

{
  const savedSheet = gs.__getSheetImpl()
  const reset = () => { delete authState.props[gs.WORDPAD_PROP]; CACHE.store = {}; CACHE.ttl = {} }
  const ela = { name: 'Ela', email: 'ela@example.com', role: 'lister' }
  const stored = () => JSON.parse(authState.props[gs.WORDPAD_PROP])
  const tab = (c, n) => c.tabs.find((t) => t.n === n)
  // The Log tab, so logEvent_ has somewhere to write.
  const logOnly = () => ({ appendRow: () => {}, getLastRow: () => 1 })
  gs.__setSheetImpl(logOnly)

  check('with nothing stored, the suggested set is served at version 0, and it is under the size cap', () => {
    reset()
    const c = gs.wordPadConfig_()
    eq(c.version, 0)
    eq(c.tabs.map((t) => t.n), ['Items', 'Material', 'Colour', 'Style', 'Offer'])
    eq(c.units, ['x', 'cm', '-', '*', 'mtr', 'pcs', 'L', 'Ltr', '( )'])
    eq(c.jump, true)
    eq(JSON.stringify(c).length < gs.WORDPAD_MAX_BYTES, true)
    eq(authState.props[gs.WORDPAD_PROP], undefined, 'a read writes nothing')
  })

  check('an edit lands in ONE Script Property and bumps the version', () => {
    reset()
    const out = gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }], ela)
    eq(out.applied, 1)
    eq(out.config.version, 1)
    eq(tab(stored(), 'Items').w.slice(-1), ['Kori plate'])
    eq(Object.keys(authState.props).filter((k) => /WORDPAD/.test(k)), [gs.WORDPAD_PROP])
  })

  check('two phones editing from the same version both land: merged by intent, not last-write-wins', () => {
    reset()
    // Both started from version 0. Phone A adds a word; phone B, unaware,
    // adds another and removes one. Both are applied to what is stored NOW.
    gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }], ela)
    const b = gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Colour', word: 'peach' }, { op: 'removeWord', tab: 'Items', word: 'Rug' }], ela)
    const c = stored()
    eq(tab(c, 'Items').w.includes('Kori plate'), true, 'phone A kept')
    eq(tab(c, 'Colour').w.includes('peach'), true, 'phone B kept')
    eq(tab(c, 'Items').w.includes('Rug'), false)
    eq(b.config.version, 2)
  })

  check('an op that no longer applies is ignored, not an error, so a retry after a lost reply is harmless', () => {
    reset()
    const ops = [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }, { op: 'removeWord', tab: 'Items', word: 'Rug' }]
    gs.wordPadEdit_(0, ops, ela)
    const again = gs.wordPadEdit_(0, ops, ela)
    eq([again.applied, again.ignored], [0, [0, 1]])
    eq(again.config.version, 1, 'nothing ran, so the version did not move')
    eq(tab(stored(), 'Items').w.filter((w) => w === 'Kori plate').length, 1)
  })

  check('a word already on another tab is not added twice (case-insensitive), nor to a tab that was removed', () => {
    reset()
    const out = gs.wordPadEdit_(0, [
      { op: 'addWord', tab: 'Style', word: 'VELVET' },
      { op: 'removeTab', name: 'Offer' },
      { op: 'addWord', tab: 'Offer', word: 'clearance' },
    ], ela)
    eq([out.applied, out.ignored], [1, [0, 2]])
  })

  check('rename, add, move and remove tabs by name; a rename onto another tab\'s name is ignored', () => {
    reset()
    gs.wordPadEdit_(0, [
      { op: 'renameTab', from: 'Colour', to: 'Colours' },
      { op: 'addTab', name: 'Glassware' },
      { op: 'moveTab', name: 'Glassware', to: 0 },
      { op: 'renameTab', from: 'Style', to: 'items' },
      { op: 'moveWord', tab: 'Items', word: 'Rug', to: 0 },
    ], ela)
    const c = stored()
    eq(c.tabs.map((t) => t.n), ['Glassware', 'Items', 'Material', 'Colours', 'Style', 'Offer'])
    eq(tab(c, 'Items').w[0], 'Rug')
    // A tab the other phone renamed meanwhile: the op aimed at the old name no longer applies.
    const late = gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Colour', word: 'peach' }], ela)
    eq(late.applied, 0)
  })

  check('the last tab cannot be removed; setList, setJump and reset', () => {
    reset()
    const names = gs.wordPadConfig_().tabs.map((t) => t.n)
    gs.wordPadEdit_(0, names.map((n) => ({ op: 'removeTab', name: n })), ela)
    eq(stored().tabs.length, 1)
    gs.wordPadEdit_(0, [{ op: 'setList', list: 'units', values: ['x', 'cm', 'mm'] }, { op: 'setJump', value: false }], ela)
    eq([stored().units, stored().jump], [['x', 'cm', 'mm'], false])
    const r = gs.wordPadEdit_(0, [{ op: 'reset' }], ela)
    eq(r.config.tabs.length, 5)
    eq(r.config.jump, true)
    eq(r.config.version, 3, 'reset is a new version, so phones adopt it: ' + r.config.version)
  })

  check('validation: a malformed op or an overlong word is refused with a code and nothing is saved', () => {
    reset()
    const code = (fn) => { try { fn() } catch (e) { return e.code } return 'no throw' }
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'explode' }], ela)), 'TS-WPD-19')
    eq(code(() => gs.wordPadEdit_(0, 'not json', ela)), 'TS-WPD-20')
    eq(code(() => gs.wordPadEdit_(0, { op: 'addWord' }, ela)), 'TS-WPD-14')
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: 'x'.repeat(31) }], ela)), 'TS-WPD-02')
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: '  ' }], ela)), 'TS-WPD-01')
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: 'a\u0007b' }], ela)), 'TS-WPD-03')
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'setList', list: 'tabs', values: [] }], ela)), 'TS-WPD-17')
    const many = []
    for (let i = 0; i < gs.WORDPAD_LIMITS.wordsPerTab; i++) many.push({ op: 'addWord', tab: 'Glass', word: 'w' + i })
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'addTab', name: 'Glass' }].concat(many.slice(0, 49)), ela)), 'no throw')
    eq(code(() => gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: 'x'.repeat(31) }, { op: 'addWord', tab: 'Glass', word: 'kept?' }], ela)), 'TS-WPD-02')
    eq(tab(stored(), 'Glass').w.length, 49, 'the refused batch saved nothing')
    eq(code(() => gs.wordPadEdit_(0, new Array(gs.WORDPAD_LIMITS.ops + 1).fill({ op: 'setJump', value: true }), ela)), 'TS-WPD-15')
  })

  check('a full tab or a full tab list makes that op ignored, and the rest of the batch still lands', () => {
    reset()
    const fill = [{ op: 'addTab', name: 'Glass' }]
    for (let i = 0; i < 49; i++) fill.push({ op: 'addWord', tab: 'Glass', word: 'w' + i })
    gs.wordPadEdit_(0, fill, ela)
    // Phone B fills the tab to 60 while phone A was offline.
    gs.wordPadEdit_(0, [50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60].map((i) => ({ op: 'addWord', tab: 'Glass', word: 'w' + i })), ela)
    eq(tab(stored(), 'Glass').w.length, 60)
    // Phone A's queued batch: a rename, a word for the full tab, a word elsewhere.
    const out = gs.wordPadEdit_(0, [
      { op: 'renameTab', from: 'Colour', to: 'Colours' },
      { op: 'addWord', tab: 'Glass', word: 'kori' },
      { op: 'addWord', tab: 'Colours', word: 'peach' },
    ], ela)
    eq([out.applied, out.ignored], [2, [1]])
    eq(tab(stored(), 'Colours').w.includes('peach'), true)
    eq(tab(stored(), 'Glass').w.includes('kori'), false)
    // And the tab list: ten tabs is the most; an eleventh is ignored, not refused.
    const tabs = []
    for (let i = stored().tabs.length; i < gs.WORDPAD_LIMITS.tabs; i++) tabs.push({ op: 'addTab', name: 'T' + i })
    gs.wordPadEdit_(0, tabs, ela)
    const more = gs.wordPadEdit_(0, [{ op: 'addTab', name: 'One too many' }, { op: 'setJump', value: false }], ela)
    eq([more.applied, more.ignored], [1, [0]])
    eq(stored().tabs.length, gs.WORDPAD_LIMITS.tabs)
  })

  check('the size cap counts UTF-8 bytes, as the 9 KB property cap does, not characters', () => {
    reset()
    eq([gs.wordPadBytes_('abc'), gs.wordPadBytes_('é'), gs.wordPadBytes_('桌'), gs.wordPadBytes_('😀')], [3, 2, 3, 4])
    // Ten tabs of 16-character CJK words: well under 8,000 characters, far over 8,000 bytes.
    const ops = []
    for (let t = 0; t < 5; t++) ops.push({ op: 'addTab', name: '表' + t })
    gs.wordPadEdit_(0, ops, ela)
    let refused = null
    for (let t = 0; t < 5 && !refused; t++) {
      const words = []
      for (let i = 0; i < 40; i++) words.push({ op: 'addWord', tab: '表' + t, word: ('桌子椅子' + t + '号' + i).padEnd(16, '桌') })
      try { gs.wordPadEdit_(0, words, ela) } catch (e) { refused = e }
    }
    eq(refused && refused.code, 'TS-WPD-13')
    eq(JSON.stringify(stored()).length < gs.WORDPAD_MAX_BYTES, true, 'by characters it would have passed')
    eq(gs.wordPadBytes_(authState.props[gs.WORDPAD_PROP]) <= gs.WORDPAD_MAX_BYTES, true)
  })

  check('a read that fails during an edit refuses it (TS-WPD-24) and never saves the suggested set over the team\'s words', () => {
    reset()
    gs.wordPadEdit_(0, [{ op: 'addTab', name: 'Kori' }, { op: 'addWord', tab: 'Kori', word: 'kori bowl' }, { op: 'removeWord', tab: 'Items', word: 'Rug' }], ela)
    const before = authState.props[gs.WORDPAD_PROP]
    authState.getThrows = { [gs.WORDPAD_PROP]: 1 }
    let err = null
    try { gs.wordPadEdit_(1, [{ op: 'addWord', tab: 'Colour', word: 'peach' }], ela) } catch (e) { err = e }
    authState.getThrows = null
    eq(err && err.code, 'TS-WPD-24')
    eq(authState.props[gs.WORDPAD_PROP], before, 'nothing written')
    // The read path still serves something, so the pad works.
    authState.getThrows = { [gs.WORDPAD_PROP]: 1 }
    eq(gs.wordPadConfig_().tabs.length, 5)
    authState.getThrows = null
    eq(stored().tabs.some((t) => t.n === 'Kori'), true)
  })

  check('a resend of ops already handled is skipped by op id, so a late reset cannot wipe newer words', () => {
    reset()
    const reset1 = [{ op: 'reset', id: 'phoneA-op-0001' }]
    gs.wordPadEdit_(0, reset1, ela)
    gs.wordPadEdit_(1, [{ op: 'addWord', tab: 'Items', word: 'kori', id: 'phoneB-op-0001' }], ela)
    // Phone A never saw its reply, so it sends the reset again.
    const again = gs.wordPadEdit_(1, reset1, ela)
    eq([again.applied, again.ignored], [0, [0]])
    eq(tab(stored(), 'Items').w.includes('kori'), true, 'phone B\'s word survives')
    eq(CACHE.store[gs.WORDPAD_SEEN_PREFIX + 'phoneA-op-0001'], '1')
    // Without an id (an older phone) it behaves as before.
    gs.wordPadEdit_(2, [{ op: 'setJump', value: false }], ela)
    eq(stored().jump, false)
  })

  check('the whole config is measured against the 9 KB property cap before it is written', () => {
    reset()
    const ops = []
    for (let t = 0; t < 5; t++) {
      ops.push({ op: 'addTab', name: 'Tab ' + t })
    }
    gs.wordPadEdit_(0, ops, ela)
    let refused = null
    for (let t = 0; t < 5 && !refused; t++) {
      const words = []
      for (let i = 0; i < 45; i++) words.push({ op: 'addWord', tab: 'Tab ' + t, word: ('t' + t + ' word ' + i + ' ').padEnd(28, 'x') })
      try { gs.wordPadEdit_(0, words, ela) } catch (e) { refused = e }
    }
    eq(refused && refused.code, 'TS-WPD-13')
    eq(gs.wordPadBytes_(authState.props[gs.WORDPAD_PROP]) <= gs.WORDPAD_MAX_BYTES, true)
  })

  check('a stored value that does not parse is reported and the suggested set served; the next edit backs it up, then repairs it', () => {
    reset()
    authState.props[gs.WORDPAD_PROP] = '{"tabs": [oops'
    eq(gs.wordPadConfig_().tabs.length, 5)
    const rows = []
    gs.__setSheetImpl(() => ({ appendRow: (r) => rows.push(r), getLastRow: () => 1 }))
    try {
      gs.wordPadEdit_(0, [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }], ela)
    } finally {
      gs.__setSheetImpl(logOnly)
    }
    eq(tab(stored(), 'Items').w.includes('Kori plate'), true)
    const backup = rows.find((r) => r[2] === 'word_pad_backup')
    eq(backup && backup[4], '{"tabs": [oops', 'the old value is kept in the Log tab')
  })

  check('wordPad and wordPadEdit need the normal credential; only the edit takes the lock', () => {
    eq(gs.OPEN_ACTIONS.wordPad, undefined)
    eq(gs.OPEN_ACTIONS.wordPadEdit, undefined)
    eq(gs.WRITE_ACTIONS.wordPad, undefined, 'a read')
    eq(gs.WRITE_ACTIONS.wordPadEdit, 1, 'read-modify-write of one property')
  })

  check('routed: a lister edits through route_ with the ops in the body or (GET leg) as a JSON param', () => {
    reset()
    gs.__setSheetImpl(() => ({ appendRow: () => {}, getLastRow: () => 1 }))
    const a = JSON.parse(gs.route_('wordPadEdit', {}, { base_version: 0, ops: [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }] }, ela).text)
    eq(a.config.version, 1)
    const b = JSON.parse(gs.route_('wordPadEdit', { base_version: '1', ops: JSON.stringify([{ op: 'addWord', tab: 'Items', word: 'Kori bowl' }]) }, {}, ela).text)
    eq(b.config.version, 2)
    gs.__setSheetImpl(savedSheet)
  })

  // Through handle_, as a phone reaches it: an approved person may edit, a
  // pending one is refused before anything is read or written.
  check('through doPost: a pending person is refused (403) and nothing is written; a lister edits', () => {
    reset()
    const users = [
      ['brienchua@sheldonglobal.com', 'Brien Chua', 'admin', '', '', 'system', ''],
      ['ela@example.com', 'Ela', 'lister', '', '', '', ''],
      ['pat@example.com', 'Pat', 'pending', '', '', '', ''],
    ]
    const fake = (name) => {
      const rows = name === 'Users' ? users : []
      return {
        getLastRow: () => rows.length + 1,
        getRange: (r, c, nr, nc) => ({ getValues: () => rows.slice(r - 2, r - 2 + (nr || 1)).map((x) => x.slice(c - 1, c - 1 + (nc || 1))) }),
        appendRow: () => {},
      }
    }
    gs.__setSheetImpl(fake)
    for (const u of users) CACHE.store['seen:' + u[0]] = '1'
    const post = (email, ops) => {
      const tok = gs.issueSession_({ email, name: email }).session_token
      const out = gs.handle_({ parameter: { action: 'wordPadEdit' }, postData: { contents: JSON.stringify({ session_token: tok, base_version: 0, ops }) } }, 'POST')
      return JSON.parse(out.text)
    }
    const refused = post('pat@example.com', [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }])
    eq([refused._status, refused.code], [403, 'AWAITING_APPROVAL'])
    eq(authState.props[gs.WORDPAD_PROP], undefined)
    const ok = post('ela@example.com', [{ op: 'addWord', tab: 'Items', word: 'Kori plate' }])
    eq(ok.config.version, 1, JSON.stringify(ok))
    const none = JSON.parse(gs.handle_({ parameter: { action: 'wordPad' } }, 'GET').text)
    eq(none._status, 401)
    gs.__setSheetImpl(savedSheet)
  })

  // ── the model ──
  const skuRows = [
    { shop_id: 'HZ', variant: 'A10 (40x40cm) Seat cushion velvet blue' },
    { shop_id: 'HZ', variant: 'A11 (40x40cm) Seat cushion velvet green' },
    { shop_id: 'HZ', variant: 'A12 (40x40cm) Seat cushion cotton floral' },
    { shop_id: 'HZ', variant: 'A13 (40x40cm)  seat cushion COTTON floral' },
    { shop_id: 'TM', variant: 'B1 Set of 6 kori plates' },
    { shop_id: 'TM', variant: 'B2 Set of 4 kori bowls' },
    { shop_id: 'TM', variant: 'B3 Set of 2 glass jars' },
    { shop_id: 'PM', variant: 'Sunset Over Hills - 60 x 90 cm' },
    { shop_id: 'PM', variant: 'P1 Monet print blue' },
  ]
  const itemRows = [
    { shop_id: 'HZ', variation: 'Default' },
    { shop_id: 'HZ', variation: 'C4 (45x45cm) Seat cushion velvet pink' },
    { shop_id: 'HZ', variation: 'C5 Set of 3 kori cups' },
    { shop_id: 'PM', variation: 'Set of 9 paintings' },
    { shop_id: 'HZ', variation: '12.90' },
  ]

  check('names: identifiers stripped, Painting Matters and junk left out, each name once case-insensitively', () => {
    const names = gs.wordPadNames_(skuRows, itemRows)
    eq(names, ['(40x40cm) Seat cushion velvet blue', '(40x40cm) Seat cushion velvet green', '(40x40cm) Seat cushion cotton floral',
      'Set of 6 kori plates', 'Set of 4 kori bowls', 'Set of 2 glass jars', '(45x45cm) Seat cushion velvet pink', 'Set of 3 kori cups'])
  })

  check('tokens and classes as the prototype builder: sizes whole, phrases kept, <DIM>/<NUM_UNIT>/<NUM>', () => {
    eq(gs.wordPadTokenize_('(40x40cm) Seat cushion velvet blue'), ['40x40cm', 'Seat cushion', 'velvet', 'blue'])
    eq(gs.wordPadTokenize_('Bundle of 2 - Bohemian Bowls w/ free gift'), ['Bundle of', '2', 'Bohemian', 'Bowls', 'w', 'free gift'])
    eq(gs.wordPadTokenize_('3pcs 35L Single Tier'), ['3pcs', '35L', 'Single', 'Tier'])
    eq([gs.wordPadClass_('40x40cm'), gs.wordPadClass_('35L'), gs.wordPadClass_('6'), gs.wordPadClass_('velvet')],
      ['<DIM>', '<NUM_UNIT>', '<NUM>', null])
  })

  check('the model counts what follows what; contexts seen under 3 times are left out', () => {
    const m = gs.wordPadModelFrom_(skuRows, itemRows)
    eq(m.names_used, 8)
    eq(m.start.slice(0, 2), [['Set of', 4], ['40x40cm', 3]])
    eq(m.next['seat cushion'], [['velvet', 3], ['cotton', 1]])
    eq(m.next['set of'], [['6', 1], ['4', 1]], 'a class shows as its two commonest concrete forms')
    eq(m.next['<NUM>'] !== undefined, true)
    eq(m.next['velvet'], [['blue', 1], ['green', 1], ['pink', 1]])
    eq(m.next['cotton'], undefined, 'seen once: not a context')
    eq(m.next2['<DIM> seat cushion'], [['velvet', 3], ['cotton', 1]])
    eq(m.next2['set of <NUM>'], [['kori', 3], ['glass', 1]])
    eq(m.next2['seat cushion velvet'], undefined, 'seen 3 times: next2 needs 4')
  })

  check('usage: each pad word counted in names listed in the last 7 and 30 days, plurals too, Painting Matters out', () => {
    const now = new Date('2026-12-05T12:00:00Z')
    const day = 86400000
    const at = (d) => new Date(now.getTime() - d * day).toISOString()
    const rows = [
      { shop_id: 'HZ', variant: 'A1 (40x40cm) Seat cushion velvet blue', created_at: at(1) },
      { shop_id: 'HZ', variant: 'A2 (40x40cm) Seat cushions velvet green', created_at: at(3) },
      { shop_id: 'HZ', variant: 'A3 Rug jute', created_at: at(10) },
      { shop_id: 'HZ', variant: 'A4 Rug jute blue', created_at: at(40) },
      { shop_id: 'TM', variant: 'B1 Set of 6 kori plates w/ free gift', created_at: new Date(now.getTime() - 2 * day) },
      { shop_id: 'PM', variant: 'Blue sea - 50x70cm', created_at: at(1) },
      { shop_id: 'HZ', variant: 'A5 Rug', created_at: '' },
    ]
    const u = gs.wordPadUsage_(rows, gs.wordPadDefault_(), now)
    eq(u['seat cushion'], [2, 2])
    eq(u['cushion'], [2, 2], 'a word inside a phrase counts too')
    eq(u['velvet'], [2, 2])
    eq(u['blue'], [1, 1], 'the 40-day-old row and the painting are left out')
    eq(u['rug'], [0, 1])
    eq(u['jute'], [0, 1])
    eq(u['plate'], [1, 1], 'plates counts for Plate')
    eq(u['w/ free gift'], [1, 1])
    eq(u['set of'], [1, 1])
    eq(u['mustard'], [0, 0], 'every word of the config is there, unused ones at 0')
    eq(Object.keys(u).length >= 100, true)
  })

  check('usage: the house abbreviations and irregular plurals count for the word (Remove unused must not take words in use)', () => {
    const now = new Date('2026-12-05T12:00:00Z')
    const at = new Date(now.getTime() - 86400000).toISOString()
    const config = { tabs: [{ n: 'Items', w: ['Cushion with insert', 'with pompoms', 'with', 'Knife', 'Black and white', 'Coaster 6 pieces'] }] }
    const rows = [
      { shop_id: 'HZ', variant: 'A1 (45x45cm) Cushion w/ insert mustard', created_at: at },
      { shop_id: 'HZ', variant: 'A2 Seat cushion w/ pompoms', created_at: at },
      { shop_id: 'HZ', variant: 'A3 Set of 6 steak knives', created_at: at },
      { shop_id: 'HZ', variant: 'A4 Rug black & white', created_at: at },
      { shop_id: 'HZ', variant: 'A5 Coaster 6 pcs', created_at: at },
    ]
    const u = gs.wordPadUsage_(rows, config, now)
    eq(u['cushion with insert'], [1, 1])
    eq(u['with pompoms'], [1, 1])
    eq(u['with'], [2, 2], 'w/ counts for with')
    eq(u['knife'], [1, 1], 'knives counts for knife')
    eq(u['black and white'], [1, 1])
    eq(u['coaster 6 pieces'], [1, 1], 'pieces counts as pcs')
  })

  check('recent: newest first, identifiers off, each name once, paintings and junk out, at most 40', () => {
    const rows = [
      { shop_id: 'HZ', variant: 'A1 (40x40cm) Seat cushion velvet blue', created_at: '2026-12-01T00:00:00Z' },
      { shop_id: 'HZ', variant: 'A2 (40x40cm) Seat cushion velvet green', created_at: '2026-12-03T00:00:00Z' },
      { shop_id: 'HZ', variant: 'A3 (40x40cm) seat cushion velvet BLUE', created_at: '2026-12-02T00:00:00Z' },
      { shop_id: 'PM', variant: 'Blue sea - 50x70cm', created_at: '2026-12-04T00:00:00Z' },
      { shop_id: 'HZ', variant: 'Default', created_at: '2026-12-04T00:00:00Z' },
    ]
    eq(gs.wordPadRecent_(rows), ['(40x40cm) Seat cushion velvet green', '(40x40cm) seat cushion velvet BLUE'])
    const many = []
    for (let i = 0; i < 60; i++) many.push({ shop_id: 'HZ', variant: 'A' + i + ' Name ' + i, created_at: new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString() })
    const r = gs.wordPadRecent_(many)
    eq(r.length, gs.WORDPAD_RECENT_MAX)
    eq(r[0], 'Name 59')
  })

  check('the model carries usage (for the config it is given) and recent names', () => {
    const m = gs.wordPadModelFrom_(skuRows, itemRows, gs.wordPadDefault_(), new Date('2026-12-05T00:00:00Z'))
    eq(typeof m.usage, 'object')
    eq(m.usage['seat cushion'], [0, 0], 'fixture rows carry no date')
    eq(m.recent.slice(0, 2), ['Set of 2 glass jars', 'Set of 4 kori bowls'])
  })

  check('wordPad answers config and model; the model is cached for six hours, chunked, and a lost chunk rebuilds it', () => {
    reset()
    gs.invalidateRead_('SKUs'); gs.invalidateRead_('Order Items')
    let reads = 0
    gs.__setSheetImpl((name) => {
      reads++
      const rows = name === 'SKUs'
        ? skuRows.map((r) => gs.__SKU_HEADERS.map((h) => (h === 'shop_id' ? r.shop_id : h === 'variant' ? r.variant : '')))
        : itemRows.map((r) => gs.__realHeaders['Order Items'].map((h) => (h === 'shop_id' ? r.shop_id : h === 'variation' ? r.variation : '')))
      return { getLastRow: () => rows.length + 1, getRange: (r, c, nr) => ({ getValues: () => rows.slice(0, nr) }) }
    })
    const first = gs.wordPad_()
    eq(first.config.tabs.length, 5)
    eq(first.model.next['seat cushion'], [['velvet', 3], ['cotton', 1]])
    eq(CACHE.store[gs.WORDPAD_MODEL_KEY], '1')
    const readsAfterFirst = reads
    gs.invalidateRead_('SKUs'); gs.invalidateRead_('Order Items')
    const second = gs.wordPad_()
    eq(reads, readsAfterFirst, 'served from the cache, no sheet read')
    eq(second.model.next, first.model.next)
    delete CACHE.store[gs.WORDPAD_MODEL_KEY + ':0']
    gs.invalidateRead_('SKUs'); gs.invalidateRead_('Order Items')
    gs.wordPad_()
    eq(reads > readsAfterFirst, true, 'a missing chunk is a miss, and the model is read again')
    gs.__setSheetImpl(savedSheet)
  })

  check('a model that cannot be built is a warning; the pad still gets its words', () => {
    reset()
    gs.invalidateRead_('SKUs'); gs.invalidateRead_('Order Items')
    gs.__setSheetImpl((name) => {
      if (name === 'SKUs' || name === 'Order Items') throw new Error('Service error: Spreadsheets')
      return { appendRow: () => {}, getLastRow: () => 1 }
    })
    const out = gs.wordPad_()
    eq(out.config.tabs.length, 5)
    eq(out.model, { start: [], next: {}, next2: {} })
    gs.__setSheetImpl(savedSheet)
  })

  check('the model for a big team stays far under the 100 KB cache value: chunked if not', () => {
    reset()
    const many = []
    for (let i = 0; i < 4000; i++) many.push({ shop_id: 'HZ', variant: 'A' + (i % 99 + 1) + ' Word' + i + ' Other' + (i % 7) + ' Third' + (i % 13) })
    gs.__setSheetImpl((name) => {
      const rows = name === 'SKUs' ? many.map((r) => gs.__SKU_HEADERS.map((h) => (h === 'shop_id' ? r.shop_id : h === 'variant' ? r.variant : ''))) : []
      return { getLastRow: () => rows.length + 1, getRange: (r, c, nr) => ({ getValues: () => rows.slice(0, nr) }) }
    })
    gs.invalidateRead_('SKUs'); gs.invalidateRead_('Order Items')
    gs.wordPad_()
    const parts = Number(CACHE.store[gs.WORDPAD_MODEL_KEY])
    eq(parts >= 1, true)
    for (let i = 0; i < parts; i++) eq(CACHE.store[gs.WORDPAD_MODEL_KEY + ':' + i].length <= 90000, true)
    gs.__setSheetImpl(savedSheet)
  })

  gs.__setSheetImpl(savedSheet)
  reset()
}


// ── Factories and one purchase order per factory (Brien, 9 Dec) ─────────
//
// One shared table (the AWB data spreadsheet's Factories tab), read here;
// a listing's factory from its id, else the "(X)" at the start of its title;
// and a queue that builds one file per factory, one at a time, claimed under
// the lock for milliseconds, with one TikTok check per batch.
{
  console.log('\nfactories and the per-factory export queue')
  const savedSheet = gs.__getSheetImpl()
  const savedScript = gs.__getScriptApp()
  const savedFetch = gs.__getUrlFetch()
  const SSA = gs.__spreadsheetApp

  const HEAD = gs.FACTORIES_HEADERS
  const table = (rows) => [HEAD].concat(rows.map((r) => [r[0], r[1], r[2] || '', '', r[3] === undefined ? 'Yes' : r[3], '']))
  const idx = (rows) => gs.factoryIndex_(gs.factoryRowsFromValues_(table(rows)).rows)

  // A Sheets layer that keeps the Log and answers the Listings tab.
  let logRows = []
  let listingsTab = []
  const fakeSheets = () => gs.__setSheetImpl((name) => {
    if (name === 'Log') return { appendRow: (r) => logRows.push(r), getLastRow: () => logRows.length + 1 }
    const rows = name === 'Listings'
      ? listingsTab.map((r) => gs.__realHeaders.Listings.map((h) => (r[h] === undefined ? '' : r[h])))
      : []
    return { getLastRow: () => rows.length + 1, getRange: (r, c, nr) => ({ getValues: () => rows.slice(0, nr) }) }
  })
  const resetFactories = () => {
    gs.__resetFactoryMemo()
    CACHE.store = {}
    logRows = []
    listingsTab = []
    gs.invalidateRead_()
    fakeSheets()
  }

  check('factory: a listing id in the table beats the title\'s letters', () => {
    const i = idx([['A', 'Malani'], ['G', 'Arawali', '1734894427156678638']])
    eq(gs.resolveFactory_('1734894427156678638', ['(A) INDIA Live Stream'], i), { factory: 'Arawali', via: 'listing_id', prefix: '' })
    eq(gs.resolveFactory_('1734894427156678000', ['(A) INDIA Live Stream'], i).factory, 'Malani', 'another id: its letters')
  })

  check('factory: the longest prefix wins, so AA is never A and OA is never O', () => {
    const i = idx([['A', 'Alpha'], ['AA', 'Double'], ['O', 'Oscar'], ['OA', 'Oscar Alpha']])
    eq(gs.resolveFactory_('1', ['(AA) INDIA Live Stream | HOUZE Dec 2026'], i).factory, 'Double')
    eq(gs.resolveFactory_('1', ['(A) INDIA Live Stream | HOUZE Dec 2026'], i).factory, 'Alpha')
    eq(gs.resolveFactory_('1', ['(OA) Ashleah_Loi'], i).factory, 'Oscar Alpha')
    eq(gs.resolveFactory_('1', ['( o ) lower case, spaced'], i).factory, 'Oscar')
  })

  check('factory: "(BRI)" is not B, and letters anywhere but the start are not a prefix', () => {
    const i = idx([['B', 'Samarth'], ['N', 'KhatriTex']])
    eq(gs.resolveFactory_('1', ['(BRI) Brass lamp'], i).factory, 'Unassigned')
    eq(gs.resolveFactory_('1', ['Bright lamp (B)'], i).factory, 'Unassigned')
    eq(gs.resolveFactory_('1', ['B: Mr Bigg'], i).factory, 'Unassigned', 'only the "(X)" form')
    eq(gs.resolveFactory_('1', ['(B) Mr Bigg | Samarth Wooden Furnitures'], i).factory, 'Samarth')
    eq(gs.resolveFactory_('1', ['(N) Ashleah_Loi INDIA Live Stream (2)'], i).factory, 'KhatriTex', 'a second copy keeps its letter')
  })

  check('factory: unknown, blank and inactive are Unassigned', () => {
    const i = idx([['Z', 'Zed', '', 'No'], ['Y', 'Yes Co']])
    eq(gs.resolveFactory_('1', ['(X) nobody'], i), { factory: 'Unassigned', via: '', prefix: '' })
    eq(gs.resolveFactory_('', [''], i).factory, 'Unassigned')
    eq(gs.resolveFactory_('1', ['(Z) inactive row'], i).factory, 'Unassigned')
    eq(gs.resolveFactory_('1', ['(Y) blank Active is active'], idx([['Y', 'Yes Co', '', '']])).factory, 'Yes Co')
  })

  check('factory table: columns by name, a number in Listing IDs is reported and not matched', () => {
    const values = [['Notes', 'Factory', 'Active', 'Prefix', 'Listing IDs'],
      ['', 'Arawali', 'Yes', 'g', '1734904181862402030, 1734973177672599534'],
      ['', 'Malani', 'Yes', 'A', 1.73489442715668e18],
      ['', '', 'Yes', 'Q', '']]
    const out = gs.factoryRowsFromValues_(values)
    eq(out.rows.map((r) => [r.prefix, r.factory, r.listing_ids]), [['G', 'Arawali', ['1734904181862402030', '1734973177672599534']], ['A', 'Malani', []]])
    eq(out.warnings.length, 1)
    eq(/lost digits/.test(out.warnings[0]), true, out.warnings[0])
    throws(() => gs.factoryRowsFromValues_([['Prefix', 'Name']]), /no "Factory" column/)
  })

  check('factory table: the 9 Dec defaults, one row per prefix', () => {
    const i = gs.factoryIndex_(gs.defaultFactoryRows_())
    eq(Object.keys(i.byPrefix).sort(), ['A', 'AA', 'B', 'C', 'D', 'E', 'F', 'G', 'J', 'K', 'M', 'N', 'O', 'OA', 'P', 'Q'])
    eq([i.byPrefix.AA, i.byPrefix.Q, i.byPrefix.OA, i.byPrefix.F, i.byPrefix.P, i.byPrefix.K],
      ['Malani', 'Natural Fibres', 'KhatriTex', 'Natural Fibres + Marble Supplier', 'Jodhpur Furniture Supplier', 'Door Knob'])
    eq(i.names, ['Malani', 'Samarth', 'Natural Fibres', 'Arawali', 'KhatriTex', 'Natural Fibres + Marble Supplier', 'Jodhpur Furniture Supplier', 'Door Knob'])
  })

  // The AWB data spreadsheet, as far as this backend touches it.
  const fakeSpreadsheet = (start) => {
    const st = { tab: start, inserted: 0, written: null, opened: 0, format: null }
    const sheet = () => ({
      getMaxRows: () => 1000,
      getRange: (r, c, nr, nc) => ({
        setValues: (v) => { st.written = v; st.tab = v.map((row) => row.slice()) },
        setNumberFormat: (f) => { st.format = [r, c, nr, nc, f] },
        setFontWeight: () => {},
      }),
      setFrozenRows: () => {},
      getDataRange: () => ({ getValues: () => st.tab.map((row) => row.slice()) }),
    })
    st.ss = {
      getSheetByName: (n) => (n === 'Factories' && st.tab ? sheet() : null),
      insertSheet: (n) => { st.inserted++; st.tab = [[]]; return sheet() },
    }
    return st
  }

  check('factory table: a missing tab is created with the defaults, ids formatted as text first', () => {
    resetFactories()
    const st = fakeSpreadsheet(null)
    SSA.openById = (id) => { st.opened++; eq(id, '1D4t3ejtfe5av0B5LOAV1jax0D4wny5VAMu6-eOa3XMs'); return st.ss }
    const t = gs.factoryTable_()
    eq(st.inserted, 1)
    eq(st.written[0], gs.FACTORIES_HEADERS)
    eq(st.written.length, gs.FACTORY_DEFAULTS.length + 1)
    eq(st.written[1], ['A', 'Malani', '', '', 'Yes', ''])
    eq(st.format && st.format[1] === 3 && st.format[4], '@', 'Listing IDs is plain text before anything is typed')
    eq([t.source, t.created, t.rows.length], ['sheet', true, 16])
    eq(logRows.some((r) => r[2] === 'factories_tab_created'), true)
    delete SSA.openById
  })

  check('factory table: an existing tab is read and never written over; cached ten minutes', () => {
    resetFactories()
    const st = fakeSpreadsheet(table([['G', 'Arawali Edited']]))
    SSA.openById = () => { st.opened++; return st.ss }
    const t = gs.factoryTable_()
    eq([st.inserted, st.written], [0, null], 'nothing written')
    eq(t.rows.map((r) => r.factory), ['Arawali Edited'])
    gs.__resetFactoryMemo()
    gs.factoryTable_()
    eq(st.opened, 1, 'the second request is served from the cache')
    eq(CACHE.ttl[gs.FACTORIES_CACHE_KEY], 600)
    delete SSA.openById
  })

  check('factory table: a spreadsheet that cannot be opened gives the defaults and a warning, never a failure', () => {
    resetFactories()
    SSA.openById = () => { throw new Error('You do not have permission to access the requested document.') }
    const t = gs.factoryTable_()
    eq(t.source, 'defaults')
    eq(t.rows.length, 16)
    eq(/permission/.test(t.error), true)
    eq(logRows.some((r) => /TS-FAC-01/.test(r[4])), true, 'logged with its code')
    const s = gs.summaryWithFactories_({ listings: [{ listing_id: '1', product_name: '(K) Door knob' }] })
    eq([s.listings[0].factory, s.factories.source], ['Door Knob', 'defaults'])
    delete SSA.openById
  })

  check('withFactories_: a title renamed after the order is placed from the Listings tab', () => {
    resetFactories()
    SSA.openById = () => { throw new Error('nope') }
    listingsTab = [{ listing_id: '1738946745075009518', product_name: '(K) HOUZE Hand Made Ceramic Door Knob, 4 cm' }]
    const s = gs.withFactories_({ listings: [
      { listing_id: '1738946745075009518', product_name: 'HOUZE Hand Made Ceramic Door Knob, 4 cm' },
      { listing_id: '1734904181862402030', product_name: '(G) INDIA Live Stream' },
      { listing_id: '', product_name: '(G) no listing id' },
      { listing_id: '9', product_name: 'Bowl' },
    ] })
    eq(s.listings.map((l) => [l.factory, l.factory_via]), [['Door Knob', 'prefix'], ['Arawali', 'prefix'], ['Arawali', 'prefix'], ['Unassigned', '']])
    delete SSA.openById
  })

  // ── the queue ─────────────────────────────────────────────────────────
  const WIN = { from_date: '2026-12-03', from_time: '00:00', to_date: '2026-12-08', to_time: '23:59' }
  const SUMMARY = () => ({
    listings: [
      { listing_id: '1734904181862402030', product_name: '(G) INDIA Live Stream', units: 30 },
      { listing_id: '1734973177672599534', product_name: '(E) INDIA Live Stream', units: 5 },
      { listing_id: '1734894427156678638', product_name: '(A) INDIA Live Stream', units: 12 },
      { listing_id: '1734000000000000001', product_name: 'Bowl with no letter', units: 2 },
      { listing_id: '', product_name: '(G) unattributed', units: 1 },
    ],
  })
  let q
  const queueWorld = (opts = {}) => {
    resetFactories()
    SSA.openById = () => { throw new Error('offline in tests') }
    authState.props = {}
    lockState.refused = false
    lockState.acquisitions = 0
    q = { reconciles: 0, exports: [], fail: opts.fail || {}, skipped: opts.skipped || {}, triggers: [], deleted: 0, created: 0, folders: {} }
    q.restore = [
      ['orderSummary_', gs.__setFn('orderSummary_', () => SUMMARY())],
      ['reconcileWindow_', gs.__setFn('reconcileWindow_', () => { q.reconciles++; return { checked: 40, missing: ['578000000000000001', '578000000000000002'], units: 3 } })],
      ['exportOrders_', gs.__setFn('exportOrders_', (shopId, ids, fd, ft, td, tt, actor, o) => {
        q.exports.push({ shopId, ids, actor, o, during: lockState.held })
        if (q.fail[o.factory]) { const e = new Error(q.fail[o.factory]); e.code = 'TS-EXP-04'; throw e }
        return { file_id: 'file-' + o.factory, photos_placed: 10, photos_missing: 1, photos_skipped: q.skipped[o.factory] || 0, listings: ids.length, units: 7 }
      })],
      ['datedExportFolder_', gs.__setFn('datedExportFolder_', () => ({
        getId: () => 'day', getName: () => '2026-12-09', getParents: () => ({ hasNext: () => false }),
        getFoldersByName: (n) => ({ hasNext: () => !!q.folders[n], next: () => q.folders[n] }),
        createFolder: (n) => { q.created++; q.folders[n] = { getId: () => 'batch-folder', getName: () => n, getParents: () => ({ hasNext: () => false }) }; return q.folders[n] },
      }))],
    ]
    gs.__setDriveApp({ getFolderById: (id) => ({ getId: () => id }) })
    gs.__setScriptApp({
      getProjectTriggers: () => q.triggers.map((h, i) => ({ getHandlerFunction: () => h, getUniqueId: () => 'export-' + i })),
      newTrigger: (h) => ({ timeBased: () => ({ everyMinutes: (m) => ({ create: () => { eq(m, 1); q.triggers.push(h) } }) }) }),
      deleteTrigger: (t) => { q.deleted++; q.triggers.splice(q.triggers.indexOf(t.getHandlerFunction()), 1) },
    })
  }
  const queueDone = () => {
    q.restore.forEach(([n, f]) => gs.__setFn(n, f))
    delete SSA.openById
    gs.__setScriptApp(savedScript)
  }
  const stored = () => JSON.parse(authState.props[gs.EXPORT_QUEUE_KEY])

  check('queue: one job per factory with orders, one TikTok check, the batch folder, the timer', () => {
    queueWorld()
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Arawali', 'Malani', 'Door Knob', 'Unassigned'], 'Brien Chua (b@x)')
      eq(b.jobs.map((j) => [j.factory, j.listing_ids]), [
        ['Arawali', ['1734904181862402030', '1734973177672599534']],
        ['Malani', ['1734894427156678638']],
        ['Unassigned', ['1734000000000000001']],
      ], 'a line with no listing id is in no factory file')
      eq(b.skipped, ['Door Knob'])
      eq(q.reconciles, 1)
      eq(q.created, 1)
      eq(Object.keys(q.folders), ['Purchase orders 2026-12-03 to 2026-12-08'])
      eq(q.triggers, ['exportQueueTick'])
      eq([b.total, b.queued, b.finished, b.requester], [3, 3, false, 'Brien Chua (b@x)'])
      eq(b.jobs[0].name, 'Arawali - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx')
      eq(stored().batches[0].reconciliation, { checked: 40, missing: ['578000000000000001', '578000000000000002'], missing_count: 2, units: 3 })
      eq(authState.props[gs.EXPORT_QUEUE_KEY].length < gs.EXPORT_QUEUE_MAX_CHARS, true)
    } finally { queueDone() }
  })

  check('queue: the same factory and window is refused while it is pending; another window is not', () => {
    queueWorld()
    try {
      gs.queueFactoryExports_('HZ', WIN, ['Arawali'], 'A')
      let err = null
      try { gs.queueFactoryExports_('HZ', WIN, ['Malani', 'Arawali'], 'B') } catch (e) { err = e }
      eq(err && err.code, 'TS-FAC-09')
      eq(/Arawali/.test(err.message), true)
      eq(q.reconciles, 1, 'refused before the TikTok scan')
      gs.queueFactoryExports_('HZ', Object.assign({}, WIN, { to_time: '20:00' }), ['Arawali'], 'B')
      gs.queueFactoryExports_('TM', WIN, ['Arawali'], 'B')
      eq(stored().batches.length, 3)
      throws(() => gs.queueFactoryExports_('HZ', WIN, ['Door Knob'], 'B'), /No orders in that window/)
      throws(() => gs.queueFactoryExports_('HZ', WIN, [], 'B'), /at least one factory/)
    } finally { queueDone() }
  })

  check('queue: jobs run one at a time, outside the lock, with the batch\'s check, folder and name', () => {
    queueWorld()
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Arawali', 'Malani'], 'Brien Chua (b@x)')
      const first = gs.runNextExportJob_(b.batch_id)
      eq([first.state, first.factory, first.ok], ['ran', 'Arawali', true])
      eq(first.batch.done, 1)
      const e = q.exports[0]
      eq(e.during, false, 'the build ran with the lock released')
      eq(e.ids, ['1734904181862402030', '1734973177672599534'])
      eq(e.actor, 'Brien Chua (b@x)', 'the requester, also when the timer runs it')
      eq([e.o.factory, e.o.filename, e.o.replace, e.o.folder.getId()],
        ['Arawali', 'Arawali - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx', true, 'batch-folder'])
      eq(e.o.reconciliation.missing_count, 2)
      gs.runNextExportJob_(b.batch_id)
      const last = gs.runNextExportJob_(b.batch_id)
      eq(last.state, 'empty')
      eq(q.reconciles, 1, 'one TikTok check for the whole batch')
      eq(q.triggers, [], 'the timer is off once nothing is pending')
      const view = gs.exportBatchStatus_(b.batch_id).batch
      eq([view.done, view.finished, view.jobs[1].url], [2, true, 'https://drive.google.com/file/d/file-Malani/view'])
      eq([view.jobs[0].photos_placed, view.jobs[0].photos_skipped, typeof view.jobs[0].elapsed_s], [10, 0, 'number'])
    } finally { queueDone() }
  })

  check('queue: a running job makes every other claim "busy"; a dead one is resumed, then failed', () => {
    queueWorld()
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Arawali', 'Malani'], 'A')
      const t0 = Date.now()
      eq(gs.claimExportJob_(b.batch_id, t0).state, 'claimed')
      eq(gs.claimExportJob_(b.batch_id, t0 + 1000).state, 'busy', 'the phone')
      eq(gs.claimExportJob_('', t0 + 1000).state, 'busy', 'the timer')
      // Killed at six minutes: claimed again (attempt 2) after seven.
      const again = gs.claimExportJob_(b.batch_id, t0 + gs.EXPORT_JOB_STALE_MS + 1)
      eq([again.state, again.index, again.batch.jobs[0].attempts], ['claimed', 0, 2])
      const dead = gs.claimExportJob_(b.batch_id, t0 + 2 * gs.EXPORT_JOB_STALE_MS + 2)
      eq([dead.state, dead.index], ['claimed', 1], 'the twice-dead job failed and the next one started')
      const job0 = stored().batches[0].jobs[0]
      eq([job0.status, job0.code], ['failed', 'TS-FAC-11'])
    } finally { queueDone() }
  })

  check('queue: a failure never stops the batch; retry requeues failed only; a done one only when named', () => {
    queueWorld({ fail: { Arawali: 'No orders in that window for those listings.' }, skipped: { Malani: 6 } })
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Arawali', 'Malani', 'Unassigned'], 'A')
      while (gs.runNextExportJob_(b.batch_id).state === 'ran') { /* drain */ }
      let v = gs.exportBatchStatus_(b.batch_id).batch
      eq(v.jobs.map((j) => j.status), ['failed', 'done', 'done'])
      eq([v.jobs[0].code, v.jobs[1].photos_skipped], ['TS-EXP-04', 6])
      eq(logRows.some((r) => r[2] === 'export_factory' && /TS-EXP-04/.test(r[4])), true, 'the failure is in the Log')
      const runs = q.exports.length
      v = gs.retryExportJobs_(b.batch_id, [], 'A')
      eq([v.requeued, v.jobs.map((j) => j.status)], [['Arawali'], ['queued', 'done', 'done']])
      eq(q.triggers, ['exportQueueTick'], 'the timer is back while something is queued')
      delete q.fail.Arawali
      while (gs.runNextExportJob_(b.batch_id).state === 'ran') { /* drain */ }
      eq(q.exports.length, runs + 1, 'done jobs were not rebuilt')
      v = gs.retryExportJobs_(b.batch_id, ['Malani'], 'A')
      eq(v.requeued, ['Malani'], 'rebuild this one: the photos it skipped')
      gs.runNextExportJob_(b.batch_id)
      eq(q.exports.slice(-1)[0].o.filename, 'Malani - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx', 'the same name, replaced')
      eq(q.reconciles, 1)
    } finally { queueDone() }
  })

  check('exportQueueTick: refused unless its own trigger; free and self-removing when the queue is empty', () => {
    queueWorld()
    try {
      eq(gs.exportQueueTick({ triggerUid: 'nope' }), { status: 'refused' })
      q.triggers.push('exportQueueTick')
      const before = lockState.acquisitions
      eq(gs.exportQueueTick({ triggerUid: 'export-0' }), { status: 'empty' })
      eq(lockState.acquisitions, before, 'no lock taken')
      eq(q.triggers, [])
      gs.queueFactoryExports_('HZ', WIN, ['Malani'], 'Brien (b@x)')
      eq(gs.exportQueueTick({ triggerUid: 'export-0' }), { status: 'ran' })
      eq(q.exports[0].actor, 'Brien (b@x)')
      eq(q.triggers, [])
    } finally { queueDone() }
  })

  check('queue: a listing first ordered after the press goes in its factory\'s file, never in two', () => {
    queueWorld()
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Arawali', 'Malani'], 'A')
      // Orders keep coming in an open window: a new (G) listing, and the
      // (A) listing now also titled (G) must stay in Malani's file only.
      gs.__setFn('orderSummary_', () => {
        const s = SUMMARY()
        s.listings.push({ listing_id: '1735000000000000777', product_name: '(G) First ordered after the press', units: 4 })
        s.listings[2].product_name = '(G) renamed'
        return s
      })
      gs.__resetFactoryMemo()
      gs.runNextExportJob_(b.batch_id)
      gs.runNextExportJob_(b.batch_id)
      eq(q.exports[0].ids, ['1734904181862402030', '1734973177672599534', '1735000000000000777'])
      eq(q.exports[1].ids, ['1734894427156678638'], 'already in Malani\'s job: not moved, not doubled')
      const v = gs.exportBatchStatus_(b.batch_id).batch
      eq([v.jobs[0].listings_added, v.jobs[1].listings_added], [1, 0])
      eq(logRows.some((r) => r[2] === 'export_factory' && /1 listing\(s\) first ordered after/.test(r[4])), true)
      // A summary that cannot be read adds nothing and fails nothing.
      gs.retryExportJobs_(b.batch_id, ['Arawali'], 'A')
      gs.__setFn('orderSummary_', () => { throw new Error('sheet down') })
      eq(gs.runNextExportJob_(b.batch_id).ok, true)
      eq(q.exports[2].ids, ['1734904181862402030', '1734973177672599534'])
    } finally { queueDone() }
  })

  check('queue: a built job is recorded even when a push holds the lock for one wait', () => {
    queueWorld()
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Malani'], 'A')
      const claim = gs.claimExportJob_(b.batch_id)
      // The first try at recording meets a busy lock; the second gets it.
      let refusals = 1
      const realUpdate = gs.__setFn('updateExportQueue_', function (fn) {
        if (refusals > 0) { refusals--; const e = new Error('BUSY: Another change is being saved right now.'); e.code = 'LISTING_BUSY'; throw e }
        return realUpdate(fn)
      })
      try {
        const out = gs.runClaimedExportJob_(claim)
        eq([out.ok, out.batch.jobs[0].status], [true, 'done'])
      } finally { gs.__setFn('updateExportQueue_', realUpdate) }
      eq(stored().batches[0].jobs[0].status, 'done', 'not left "running" to be built again')
    } finally { queueDone() }
  })

  check('queue: the timer is not taken away from a batch queued while it was being removed', () => {
    queueWorld()
    try {
      const b = gs.queueFactoryExports_('HZ', WIN, ['Malani'], 'A')
      // The last job finishes; between its "nothing pending" and the timer's
      // removal, another phone queues a batch and finds the timer in place.
      const realRemove = gs.__setFn('removeExportTrigger_', function () {
        gs.__setFn('removeExportTrigger_', realRemove)
        gs.queueFactoryExports_('HZ', WIN, ['Arawali'], 'B')
        eq(q.triggers, ['exportQueueTick'], 'the second batch saw the timer and did not add one')
        return realRemove()
      })
      try {
        eq(gs.runNextExportJob_(b.batch_id).ok, true)
      } finally { gs.__setFn('removeExportTrigger_', realRemove) }
      eq(q.triggers, ['exportQueueTick'], 'put back: a batch is pending')
      while (gs.runNextExportJob_('').state === 'ran') { /* drain */ }
      eq(q.triggers, [], 'off once nothing is pending')
    } finally { queueDone() }
  })

  check('queue: one property, measured; old finished batches go first, pending ones never', () => {
    queueWorld()
    try {
      const done = (n) => ({ id: 'old' + n, shop_id: 'HZ', window: WIN, created: n, jobs: [{ factory: 'X', ids: ['1'], status: 'done' }] })
      const pend = { id: 'now', shop_id: 'HZ', window: WIN, created: 99, jobs: [{ factory: 'Y', ids: ['2'], status: 'queued' }] }
      gs.writeExportQueue_({ v: 1, batches: [done(1), done(2), done(3), done(4), done(5), pend] })
      eq(stored().batches.map((b) => b.id), ['old3', 'old4', 'old5', 'now'], 'four kept: the oldest finished dropped, the pending one kept')
      const big = { id: 'big', shop_id: 'HZ', window: WIN, created: 100, jobs: [{ factory: 'Z'.repeat(9000), ids: ['3'], status: 'queued' }] }
      let err = null
      try { gs.writeExportQueue_({ v: 1, batches: [pend, big] }) } catch (e) { err = e }
      eq(err && err.code, 'TS-FAC-06')
      eq(stored().batches.map((b) => b.id), ['old3', 'old4', 'old5', 'now'], 'nothing written when it does not fit')
      authState.props[gs.EXPORT_QUEUE_KEY] = '{not json'
      eq(gs.readExportQueue_().batches, [])
      eq(logRows.some((r) => /TS-FAC-05/.test(r[4])), true)
    } finally { queueDone() }
  })

  check('file and folder names: factory, brand, window; one date when the window is one day', () => {
    eq(gs.factoryFilename_('Natural Fibres + Marble Supplier', 'HOUZE', WIN), 'Natural Fibres + Marble Supplier - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx')
    eq(gs.factoryFilename_('A/B: "x"', 'HOUZE', { from_date: '2026-12-08', to_date: '2026-12-08' }), 'A B x - HOUZE - Purchase order 2026-12-08.xlsx')
    eq(gs.batchFolderName_(WIN), 'Purchase orders 2026-12-03 to 2026-12-08')
  })

  check('summary head: names the factory, and reads the count of a cut-down missing list', () => {
    const cols = gs.tallyColumns_([])
    const shop = { brand: 'HOUZE' }
    const r = { checked: 40, missing: ['1', '2'], missing_count: 30, units: 3 }
    const block = gs.summaryHeadRows_(shop, 'w', 'Brien', cols, r, 'Arawali')
    eq(block.rows[0][0], 'Purchase order \u2014 HOUZE \u2014 Arawali')
    const text = block.rows.map((x) => x[0]).join('\n')
    eq(/CHECK BEFORE PAYING: 30 recorded order/.test(text), true, text)
    eq(/Orders: 1, 2 and 28 more/.test(text), true, text)
    eq(gs.summaryHeadRows_(shop, 'w', 'Brien', cols, { checked: 2, missing: [], units: 0 }).rows[0][0], 'Purchase order \u2014 HOUZE', 'unchanged without a factory')
  })

  // exportOrders_ itself, with the queue's options: the real function, its
  // Sheets/Drive/UrlFetch calls answered by fakes, the order data stood in.
  check('exportOrders_ with a factory: no TikTok scan of its own, its folder and name, the older copy trashed', () => {
    resetFactories()
    const calls = { reconcile: 0, trashed: [], created: [], described: [], firstCell: null }
    const book = (() => {
      const sheetFake = () => new Proxy({}, { get: (t, k) => {
        if (k === 'getRange') return (r, c) => {
          // Chainable, as a Range is: every call answers the range again.
          const range = new Proxy({}, { get: (t2, k2) => {
            if (k2 === 'setValues') return (v) => { if (r === 1 && c === 1 && calls.firstCell === null) calls.firstCell = v[0][0]; return range }
            return () => range
          } })
          return range
        }
        return () => sheetFake()
      } })
      return { getId: () => 'temp', getActiveSheet: () => sheetFake(), insertSheet: () => sheetFake(), getSheetByName: () => null }
    })()
    const restore = [
      ['reconcileWindow_', gs.__setFn('reconcileWindow_', () => { calls.reconcile++; return { checked: 1, missing: [], units: 0 } })],
      ['orderSummary_', gs.__setFn('orderSummary_', () => ({ from: '2026-12-03 00:00', to: '2026-12-08 23:59', total_units: 3, total_revenue: 30, total_orders: 2,
        listings: [Object.assign(gs.emptyTally_(), { listing_id: '1734904181862402030', product_name: '(G) INDIA', order_count: 2, order_ids: ['o1', 'o2'], sold_units: 3, ordered_units: 3 })] }))],
      ['listingOrders_', gs.__setFn('listingOrders_', () => ({ variations: [], totals: gs.emptyTally_() }))],
      ['costIndex_', gs.__setFn('costIndex_', () => ({}))],
      ['photoIndex_', gs.__setFn('photoIndex_', () => ({}))],
    ]
    SSA.create = () => book
    gs.__setUrlFetch({ fetch: () => ({ getBlob: () => ({ setName: () => {} }) }) })
    const old = { getId: () => 'old-file', setTrashed: (v) => calls.trashed.push(['old-file', v]) }
    const folder = {
      getId: () => 'batch-folder', getName: () => 'Purchase orders', getUrl: () => 'https://drive/folder', getParents: () => ({ hasNext: () => false }),
      createFile: () => { const f = { getId: () => 'new-file', getUrl: () => 'https://drive/new', setDescription: (d) => calls.described.push(d), setTrashed: (v) => calls.trashed.push(['new-file', v]) }; calls.created.push(f); return f },
      getFilesByName: () => { const list = [calls.created[0], old]; let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] } },
    }
    gs.__setDriveApp({ getFileById: (id) => ({ setTrashed: (v) => calls.trashed.push([id, v]) }) })
    try {
      const out = gs.exportOrders_('HZ', ['1734904181862402030'], '2026-12-03', '00:00', '2026-12-08', '23:59', 'Brien (b@x)', {
        reconciliation: { checked: 40, missing: ['1'], missing_count: 1, units: 1 },
        folder, filename: 'Arawali - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx', factory: 'Arawali', replace: true,
      })
      eq(calls.reconcile, 0, 'the batch\'s check was used')
      eq([out.name, out.file_id, typeof out.elapsed_s], ['Arawali - HOUZE - Purchase order 2026-12-03 to 2026-12-08.xlsx', 'new-file', 'number'])
      eq(calls.firstCell, 'Purchase order \u2014 HOUZE \u2014 Arawali')
      eq(calls.trashed, [['old-file', true], ['temp', true]], 'the older same-named copy, then the temporary workbook; never the new file')
      eq(/^Requested by Brien \(b@x\) on /.test(calls.described[0]), true)
      eq(logRows.some((r) => r[2] === 'export_orders' && /replaced 1 older copy, \d+s\)$/.test(r[4])), true, JSON.stringify(logRows.map((r) => r[4])))
      // Without options it is the export it always was: its own check, its own name.
      calls.trashed = []
      const plain = gs.__setFn('datedExportFolder_', () => folder)
      try {
        const again = gs.exportOrders_('HZ', [], '2026-12-03', '00:00', '2026-12-08', '23:59', 'Brien (b@x)')
        eq(calls.reconcile, 1)
        eq(/^HOUZE - Purchase order 2026-12-03 to 2026-12-08 - requested /.test(again.name), true, again.name)
        eq(calls.trashed, [['temp', true]], 'nothing else trashed')
      } finally { gs.__setFn('datedExportFolder_', plain) }
    } finally {
      restore.forEach(([n, f]) => gs.__setFn(n, f))
      delete SSA.create
      gs.__setUrlFetch(savedFetch)
    }
  })

  gs.__setSheetImpl(savedSheet)
  gs.__setScriptApp(savedScript)
  gs.__resetFactoryMemo()
  CACHE.store = {}
  authState.props = {}
}

// --- Sister deploy: the Scheduler and the AWB Generator (Sister.gs) ----------------
//
// The code of a PRIVATE repository reaches this PUBLIC one only encrypted,
// by delivery-scheduler/tools/publish_sister.py. sister-vector.json is that
// tool's output with a public TEST key: decrypting it here is the proof the
// two languages agree byte for byte.
{
  const crypto = require('crypto')
  const VEC = JSON.parse(fs.readFileSync(path.join(__dirname, 'sister-vector.json'), 'utf8'))
  const SCHED = '1xXu1aHkg4hLGF8BNS_7hGqF6yVh5GUFp4ORv46Nztg3SW46zfDSw4lAM'
  const AWB = '1veTZulNs9dT0MwhXDJ-FOrh4GLByt40r8-empZWOfsjniIqHSTyLwOER'
  const KEY_HEX = 'a'.repeat(8) + '0123456789abcdef'.repeat(3) + 'f'.repeat(8)
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest()
  const fpOf = (hex) => hmac(Buffer.from(hex, 'hex'), 'id').toString('hex').slice(0, 16)
  const KEY_FP = fpOf(KEY_HEX)
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
  // The cipher again, written from the spec in plain node, to make blobs for
  // the scenarios. The vector above is what ties it to the Python.
  function seal(keyHex, plaintext, nonce) {
    const key = Buffer.from(keyHex, 'hex')
    const kenc = hmac(key, 'enc'), kmac = hmac(key, 'mac')
    nonce = nonce || crypto.randomBytes(16)
    const pt = Buffer.from(plaintext, 'utf8')
    const ct = Buffer.alloc(pt.length)
    for (let i = 0, n = 0; i < pt.length; i += 32, n++) {
      const c = Buffer.alloc(4); c.writeUInt32BE(n)
      const ks = hmac(kenc, Buffer.concat([nonce, c]))
      for (let j = 0; j < 32 && i + j < pt.length; j++) ct[i + j] = pt[i + j] ^ ks[j]
    }
    const blob = Buffer.concat([Buffer.from('SDv1'), nonce, ct, hmac(kmac, Buffer.concat([nonce, ct]))])
    return blob.toString('base64').replace(/(.{76})/g, '$1\n') + '\n'
  }
  const key = () => gs.bytesOfHex_(KEY_HEX)
  const savedSheetSister = gs.__getSheetImpl()
  const savedFetchSister = gs.__getUrlFetch()
  const savedScriptAppSister = gs.__getScriptApp()

  check('sister: the Python vector decrypts here to the very same plaintext (CRLF, non-ASCII kept)', () => {
    const out = gs.sisterOpen_(gs.bytesOfHex_(VEC.keyHex), VEC.enc)
    eq(out, VEC.plaintext)
    eq(JSON.parse(out).files[0].source, 'function doGet() {\r\n  return "café ✓ 送货";\r\n}\r\n')
    eq(sha(Buffer.from(VEC.enc, 'ascii')), VEC.manifest.blobSha256)
    eq(VEC.manifest.blobSha256, '7540310f589586b25ce9cc9d824b5e8609ca2fac7ccb42ce4d3c53b6f277aec4', 'pinned in test_publish_sister.py too')
  })

  check('sister: Sister.gs computes the same key fingerprint as publish_sister.py (in the vector\'s plaintext and manifest)', () => {
    const fp = gs.sisterKeyFp_(gs.bytesOfHex_(VEC.keyHex))
    eq([fp, fp], [JSON.parse(VEC.plaintext).keyFp, VEC.manifest.keyFp])
    eq(fp, '8adc89f941958303', 'pinned: test_publish_sister.py prints the same')
  })

  check('sister: node\'s seal from the spec gives the Python vector\'s exact bytes', () => {
    const raw = Buffer.from(VEC.enc.replace(/\s+/g, ''), 'base64')
    eq(seal(VEC.keyHex, VEC.plaintext, raw.slice(4, 20)), VEC.enc)
  })

  check('sister: a changed bit anywhere, another key, or no blob at all is refused before decrypting', () => {
    const raw = Buffer.from(VEC.enc.replace(/\s+/g, ''), 'base64')
    for (const at of [4, 19, 20, 100, raw.length - 1]) {
      const bad = Buffer.from(raw); bad[at] ^= 1
      let err = null
      try { gs.sisterOpen_(gs.bytesOfHex_(VEC.keyHex), bad.toString('base64')) } catch (e) { err = e }
      eq(err && err.code, 'TS-SIS-04', 'bit at ' + at)
    }
    let err = null
    try { gs.sisterOpen_(key(), VEC.enc) } catch (e) { err = e }
    eq(err && err.code, 'TS-SIS-04', 'another key')
    err = null
    try { gs.sisterOpen_(key(), Buffer.from('XXv1' + 'x'.repeat(60)).toString('base64')) } catch (e) { err = e }
    eq(err && err.code, 'TS-SIS-25', 'not a blob')
  })

  check('sister: 800 KB (the Scheduler\'s size) decrypts; time printed', () => {
    const big = JSON.stringify({ s: 'function f() {}\r\n'.repeat(42200) }).slice(0, 800000)
    const enc = seal(KEY_HEX, big)
    let calls = 0
    const t = process.hrtime.bigint()
    eq(gs.sisterOpen_(key(), enc), big)
    const ms = Number(process.hrtime.bigint() - t) / 1e6
    calls = Math.ceil(big.length / 32) + 3
    console.log('         ' + Buffer.byteLength(big) + ' bytes, ' + calls + ' HMAC calls, ' + ms.toFixed(0) + ' ms in node')
  })

  // ── a world: GitHub raw, the two projects through the API, Drive, the Log ──
  const OUR_SCRIPT = 'TIKSHOP'
  const projectFiles = () => [
    { name: 'appsscript', type: 'JSON', source: '{"timeZone":"Asia/Singapore","webapp":{"access":"DOMAIN"}}' },
    { name: 'Code', type: 'SERVER_JS', source: 'function old() {}\r\n' },
    { name: 'TikTokSync', type: 'SERVER_JS', source: 'function sync() {}' },
    { name: 'PageJtCreate', type: 'HTML', source: '<p>old create</p>' },
    { name: 'PageApp', type: 'HTML', source: '<p>untouched</p>' },
  ]
  const newFiles = [
    { name: 'Code', type: 'SERVER_JS', source: 'function doGet() {}\r\n// café\r\n' },
    { name: 'PageJtCreate', type: 'HTML', source: '<p>new create</p>' },
    { name: 'PageJtWatch', type: 'HTML', source: '<p>watch</p>' },
  ]
  const dep = (id, v, extra) => Object.assign({ deploymentId: id, deploymentConfig: Object.assign({ scriptId: SCHED, versionNumber: v, manifestFileName: 'appsscript', description: 'desc ' + id }, extra || {}),
    entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url: 'https://script.google.com/macros/s/' + id + '/exec' } }] })
  function blobFor(o) {
    const doc = { format: 'sister-deploy-v1', project: 'scheduler', scriptId: o.sealScript || SCHED, build: o.sealBuild || 'abc1234 2026-12-09',
      branch: 'main', mode: o.sealMode || o.mode || 'apply', createdAt: o.createdAt || '2026-12-09T08:00:00Z',
      keyFp: o.sealFp || fpOf(o.sealKey || KEY_HEX), deployments: o.sealCount || 2, deploymentIds: o.sealIds || ['STAFF', 'API'],
      force: !!o.force, files: o.files || newFiles, deploymentAccess: o.sealAccess }
    return seal(o.sealKey || KEY_HEX, JSON.stringify(doc))
  }
  function sisterWorld(o = {}) {
    const files = o.files || newFiles
    const enc = o.enc !== undefined ? o.enc : blobFor(o)
    const entry = Object.assign({ name: 'scheduler', title: 'Scheduler', scriptId: SCHED, build: 'abc1234 2026-12-09', mode: o.mode || 'apply',
      deployments: 2, deploymentIds: ['STAFF', 'API'], keyFp: o.sealKey ? fpOf(o.sealKey) : KEY_FP, branch: 'main',
      blob: 'scheduler.enc', blobSha256: sha(Buffer.from(enc, 'ascii')),
      files: files.map((f) => ({ name: f.name, type: f.type, sha256: sha(Buffer.from(f.source, 'utf8')) })) }, o.entry || {})
    const manifest = o.manifest !== undefined ? o.manifest : { format: 'sister-deploy-v1', projects: [entry] }
    const w = { calls: [], files: projectFiles(), deps: o.deps || [
      { deploymentId: 'HEADDEP', deploymentConfig: { scriptId: SCHED, manifestFileName: 'appsscript' }, entryPoints: [{ entryPointType: 'WEB_APP' }] },
      dep('STAFF', 40), dep('API', 40), { deploymentId: 'EXEC', deploymentConfig: { versionNumber: 3 }, entryPoints: [{ entryPointType: 'EXECUTION_API' }] }],
      versions: 50, versionDescs: {}, versionFiles: { 40: projectFiles() }, logRows: [], driveFiles: o.driveFiles || [], puts: [] }
    const reply = (status, body, raw) => ({
      getResponseCode: () => status,
      getContentText: () => (raw !== undefined ? raw : typeof body === 'string' ? body : JSON.stringify(body)),
      getContent: () => Array.from(Buffer.from(raw !== undefined ? raw : JSON.stringify(body), 'utf8')).map((b) => (b > 127 ? b - 256 : b)),
    })
    gs.__setUrlFetch({ fetch: (url, opt = {}) => {
      const method = String(opt.method || 'get').toLowerCase()
      const payload = opt.payload ? JSON.parse(opt.payload) : undefined
      w.calls.push({ url, method, payload, raw: opt.payload })
      if (url === gs.SISTER_MANIFEST_URL) {
        if (w.manifestHook) { const h = w.manifestHook(w); if (h) return reply(h[0], null, h[1]) }
        return w.manifest === null ? reply(404, '404: Not Found') : reply(200, null, JSON.stringify(w.manifest))
      }
      if (url === gs.SISTER_BLOB_BASE + 'scheduler.enc') {
        if (w.blobHook) { const h = w.blobHook(w); if (h) return reply(h[0], null, h[1]) }
        return reply(200, null, w.enc)
      }
      if (url === gs.DEPLOY_REPO_API_URL) return reply(200, { id: gs.DEPLOY_REPO_ID })
      const base = 'https://script.googleapis.com/v1/projects/' + SCHED
      if (url.indexOf(base) !== 0) throw new Error('unexpected fetch ' + method + ' ' + url)
      const key = method + ' ' + url.slice(base.length)
      if (o.fail && o.fail(key, w)) return reply(500, { error: { message: 'stub ' + key } })
      if (o.throwOn && o.throwOn(key, w)) throw new Error('Timeout: ' + key)
      if (key === 'get /content') return reply(200, { scriptId: SCHED, files: w.files })
      if (key.indexOf('get /content?versionNumber=') === 0) {
        const v = Number(key.split('=')[1])
        return w.versionFiles[v] ? reply(200, { scriptId: SCHED, files: w.versionFiles[v] }) : reply(404, { error: { message: 'no version ' + v } })
      }
      if (key === 'put /content') { w.puts.push(payload.files); w.files = payload.files; return reply(200, payload) }
      if (key === 'post /versions') {
        w.versions++; w.versionDescs[w.versions] = payload.description; w.versionFiles[w.versions] = JSON.parse(JSON.stringify(w.files))
        return reply(200, { versionNumber: w.versions, description: payload.description })
      }
      if (key.indexOf('get /versions/') === 0) {
        const n = Number(key.slice(14))
        return w.versionDescs[n] !== undefined ? reply(200, { versionNumber: n, description: w.versionDescs[n] }) : reply(200, { versionNumber: n })
      }
      if (key.indexOf('get /deployments?') === 0) return reply(200, { deployments: w.deps })
      if (key.indexOf('get /deployments/') === 0) {
        const d = w.deps.filter((x) => x.deploymentId === decodeURIComponent(key.slice(17)))[0]
        if (d && w.depGetHook) { const h = w.depGetHook(d, w); if (h) return reply(200, h) }
        return d ? reply(200, d) : reply(404, { error: { message: 'no such deployment' } })
      }
      if (key.indexOf('put /deployments/') === 0) {
        const d = w.deps.filter((x) => x.deploymentId === decodeURIComponent(key.slice(17)))[0]
        d.deploymentConfig = Object.assign({}, payload.deploymentConfig)
        if (w.moveHook) w.moveHook(d, w)
        if (o.lostAnswer && o.lostAnswer(key, w)) return reply(503, { error: { message: 'backend error (the move landed)' } })
        return reply(200, d)
      }
      throw new Error('unexpected ' + key)
    } })
    gs.__setScriptApp({ getOAuthToken: () => 'oauth-token', getScriptId: () => OUR_SCRIPT })
    gs.__setDriveApp({ createFile: (name, content) => {
      if (o.driveThrows) throw new Error('Drive is down')
      w.driveFiles.push({ name, content }); return { getId: () => 'DRIVEFILE' + w.driveFiles.length } },
    getFileById: (id) => {
      const f = w.driveFiles.map((x, i) => Object.assign(x, { id: x.id || 'DRIVEFILE' + (i + 1) })).filter((x) => x.id === id)[0]
      if (!f) throw new Error('File not found: ' + id)
      return { setName: (n) => { f.name = n } }
    },
    getFilesByName: (name) => {
      if (o.driveThrows) throw new Error('Drive is down')
      const hits = w.driveFiles.map((f, i) => Object.assign({ id: f.id || 'DRIVEFILE' + (i + 1) }, f)).filter((f) => f.name === name)
      let i = 0
      return { hasNext: () => i < hits.length, next: () => { const f = hits[i++]; return {
        getId: () => f.id, isTrashed: () => !!f.trashed, getBlob: () => ({ getDataAsString: () => f.content }) } } }
    } })
    gs.__setSheetImpl(() => ({ appendRow: (r) => w.logRows.push(r) }))
    lockState.refused = false
    delete authState.props[gs.SISTER_STATE_KEY]
    if (o.noKey) delete authState.props[gs.SISTER_KEY_PROP]
    else authState.props[gs.SISTER_KEY_PROP] = KEY_HEX
    if (!o.noKey && !o.noKeyFile) authState.props[gs.SISTER_STATE_KEY] = JSON.stringify({ keyFileId: 'KEYFILE', keyFp: KEY_FP, keyFileCheckedAt: Date.now() })
    authState.props.AUTO_DEPLOY = JSON.stringify({ repoCheckedAt: Date.now() })
    w.entry = entry
    w.manifest = manifest
    w.enc = enc
    w.api = () => w.calls.filter((c) => c.url.indexOf('script.googleapis.com') >= 0)
    w.writes = () => w.api().filter((c) => c.method !== 'get')
    // The 'start' row each claimed run writes (and its tests) are checked through allRows(); rows() is the rest.
    w.allRows = () => w.logRows.filter((r) => r[1] === 'sister-deploy')
    w.rows = () => w.allRows().filter((r) => r[2] !== 'start')
    w.state = () => JSON.parse(authState.props[gs.SISTER_STATE_KEY] || '{}')
    return w
  }
  const DONE = (w) => 'abc1234 2026-12-09|' + w.entry.mode + '|' + w.entry.blobSha256
  const noKeyAnywhere = (w, keyHex) => {
    const everywhere = JSON.stringify(w.logRows) + JSON.stringify(w.calls.map((c) => [c.url, c.raw])) + JSON.stringify(w.state())
    eq(everywhere.indexOf(keyHex), -1, 'the key is in no log row, request or state')
  }

  check('sister: the first run makes the key, saves it to ONE private Drive file, logs only the file id', () => {
    const w = sisterWorld({ noKey: true, manifest: null })
    const r = gs.runSisterDeploy_()
    const hex = authState.props[gs.SISTER_KEY_PROP]
    eq(/^[0-9a-f]{64}$/.test(hex), true)
    eq(r.status, 'none')
    eq(JSON.stringify(r).indexOf(hex), -1, 'not in the result')
    eq(w.driveFiles.length, 1)
    eq(w.driveFiles[0].name, 'TikShop sister-deploy key (do not share)')
    eq(w.driveFiles[0].content.indexOf('\n' + hex + '\n') >= 0, true, 'the Drive file holds the key on its own line')
    eq(w.rows().map((x) => [x[2], x[5]]), [['key', 'ok']])
    eq(/file id DRIVEFILE1, fingerprint [0-9a-f]{16} /.test(w.rows()[0][4]), true, w.rows()[0][4])
    eq(w.driveFiles[0].content.indexOf('Fingerprint: ' + fpOf(hex)) >= 0, true, 'the Drive file says its fingerprint')
    eq(w.state().keyFp, fpOf(hex))
    eq(w.state().keyFileId, 'DRIVEFILE1')
    noKeyAnywhere(w, hex)
    eq(w.api().length, 0, 'nothing else done without a manifest')
    // and never again: same key, no second file, no second row
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(authState.props[gs.SISTER_KEY_PROP], hex)
    eq(w.driveFiles.length, 1)
    eq(w.rows().length, 1)
  })

  check('sister: an empty manifest is a no-op that still bootstraps the key', () => {
    const w = sisterWorld({ noKey: true, manifest: { format: 'sister-deploy-v1', projects: [] } })
    eq(gs.runSisterDeploy_().status, 'none')
    eq(w.driveFiles.length, 1)
    eq(w.api().length, 0)
  })

  check('sister: the committed manifest is well formed (allowed projects, sealed ids, blobs present and matching)', () => {
    const m = JSON.parse(fs.readFileSync(path.join(DIR, 'sister', 'DEPLOY.json'), 'utf8'))
    eq(m.format, 'sister-deploy-v1')
    eq(Array.isArray(m.projects), true)
    m.projects.forEach((p) => {
      eq(Object.prototype.hasOwnProperty.call(gs.SISTER_ALLOWED, p.scriptId), true, 'allowed ' + p.scriptId)
      eq(['preview', 'apply'].indexOf(p.mode) >= 0, true, 'mode')
      eq(/^[0-9a-f]{16}$/.test(p.keyFp || ''), true, 'keyFp')
      eq(Array.isArray(p.deploymentIds) && p.deploymentIds.length === p.deployments, true, 'sealed ids')
      const blob = fs.readFileSync(path.join(DIR, 'sister', p.blob), 'utf8')
      eq(require('crypto').createHash('sha256').update(blob, 'utf8').digest('hex'), p.blobSha256, 'blob sha ' + p.blob)
    })
  })

  check('sister: a Drive failure is logged without the key and tried again an hour later, never with a new key', () => {
    const w = sisterWorld({ noKey: true, manifest: null, driveThrows: true })
    gs.runSisterDeploy_()
    const hex = authState.props[gs.SISTER_KEY_PROP]
    eq(w.rows().map((x) => x[5]), ['error'])
    eq(/TS-SIS-02/.test(w.rows()[0][4]), true)
    gs.runSisterDeploy_()
    eq(w.rows().length, 1, 'not every tick')
    noKeyAnywhere(w, hex)
    const s = w.state(); s.keyFileFailAt = Date.now() - gs.SISTER_RETRY_MS - 1
    authState.props[gs.SISTER_STATE_KEY] = JSON.stringify(s)
    gs.__setDriveApp({ createFile: (name, content) => { w.driveFiles.push({ name, content }); return { getId: () => 'LATER' } } })
    gs.runSisterDeploy_()
    eq(authState.props[gs.SISTER_KEY_PROP], hex)
    eq(w.driveFiles.length, 1)
    eq(w.driveFiles[0].content.indexOf(hex) >= 0, true)
  })

  check('sister: a damaged key property is refused, never replaced', () => {
    const w = sisterWorld({ manifest: null })
    authState.props[gs.SISTER_KEY_PROP] = 'not a key'
    eq(gs.runSisterDeploy_().code, 'TS-SIS-01')
    eq(authState.props[gs.SISTER_KEY_PROP], 'not a key')
    eq(w.driveFiles.length, 0)
  })

  check('sister: preview verifies the blob, reads content and deployments, logs them, writes NOTHING', () => {
    const w = sisterWorld({ mode: 'preview' })
    const r = gs.runSisterDeploy_()
    eq(r.status, 'previewed')
    eq(w.writes().length, 0)
    eq(w.api().map((c) => c.method + ' ' + c.url.replace(/^.*\/projects\/[^/]+/, '')), ['get /content', 'get /deployments?pageSize=50', 'get /content?versionNumber=40'])
    const row = w.rows()[0]
    eq([row[2], row[5]], ['preview', 'ok'])
    for (const want of ['MAC ok', 'Code (SERVER_JS', 'PageApp (HTML', 'PageJtWatch (new)', 'STAFF v40', 'API v40', 'Nothing changed']) {
      if (row[4].indexOf(want) < 0) throw new Error('missing ' + want + ' in ' + row[4])
    }
    eq(row[4].indexOf('HEADDEP'), -1, 'HEAD is not a deployment to move')
    eq(gs.runSisterDeploy_().status, 'current', 'done once per build and mode')
  })

  check('sister: apply replaces only the named files, keeps appsscript.json and the rest, moves BOTH web apps, reads back', () => {
    const w = sisterWorld()
    const before = projectFiles()
    const r = gs.runSisterDeploy_()
    eq(r.status, 'applied')
    eq(r.version, 51)
    eq(w.puts.length, 1)
    const put = w.puts[0]
    eq(put.map((f) => f.name), ['appsscript', 'Code', 'TikTokSync', 'PageJtCreate', 'PageApp', 'PageJtWatch'])
    eq(put[0], before[0], 'appsscript.json sent back as it was')
    eq(put[2], before[2]); eq(put[4], before[4])
    eq(put[1].source, 'function doGet() {}\r\n// café\r\n', 'CRLF kept')
    eq(put[3].source, '<p>new create</p>')
    const moves = w.writes().filter((c) => c.method === 'put' && c.url.indexOf('/deployments/') >= 0)
    eq(moves.map((c) => [c.url.replace(/^.*\/deployments\//, ''), c.payload.deploymentConfig]), [
      ['STAFF', { scriptId: SCHED, versionNumber: 51, manifestFileName: 'appsscript', description: 'desc STAFF' }],
      ['API', { scriptId: SCHED, versionNumber: 51, manifestFileName: 'appsscript', description: 'desc API' }]])
    eq(w.deps.filter((d) => d.deploymentId === 'EXEC')[0].deploymentConfig.versionNumber, 3, 'not a web app: untouched')
    eq(w.rows().map((x) => [x[2], x[5]]), [['content', 'ok'], ['version', 'ok'], ['moved', 'ok'], ['moved', 'ok'], ['deploy', 'ok'], ['readback', 'ok']])
    eq(/STAFF v40->v51 \(1 of 2\)/.test(w.rows()[2][4]), true, w.rows()[2][4])
    eq(/API v40->v51 \(2 of 2\)/.test(w.rows()[3][4]), true, w.rows()[3][4])
    eq(/STAFF v40->v51, API v40->v51/.test(w.rows()[4][4]), true, w.rows()[4][4])
    eq(/confirmed: 3 files hash as published, 2 web-app deployments on v51 with their \/exec URLs unchanged/.test(w.rows()[5][4]), true, w.rows()[5][4])
    eq(w.state().projects[SCHED].done, DONE(w))
    eq(w.state().busyUntil, 0)
    noKeyAnywhere(w, KEY_HEX)
    const n = w.calls.length
    eq(gs.runSisterDeploy_().status, 'current')
    eq(w.calls.length, n + 1, 'the next tick reads the manifest only')
  })

  check('sister: a script id not on the allow-list is refused before any blob or API call', () => {
    for (const id of ['1someOtherProjectId', 'constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf', 42, null]) {
      const w = sisterWorld({ entry: { scriptId: id } })
      const r = gs.runSisterDeploy_()
      eq(r.code, 'TS-SIS-07', String(id))
      eq(w.api().length, 0)
      eq(w.calls.some((c) => c.url.indexOf('.enc') >= 0), false)
    }
  })

  check('sister: the key file\'s id not saved (lock busy) is saved without the lock; never a second Drive file', () => {
    const w = sisterWorld({ noKeyFile: true, manifest: null })
    lockState.refused = true
    gs.runSisterDeploy_()
    lockState.refused = false
    eq(w.driveFiles.length, 1)
    eq(w.state().keyFileId, 'DRIVEFILE1', 'saved by the unlocked fallback')
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.driveFiles.length, 1, 'no second copy of the key')
    eq(w.rows().map((x) => [x[2], x[5]]), [['key', 'ok']])
  })

  check('sister: a key file made earlier whose id was lost is found and reused, not made again', () => {
    const w = sisterWorld({ noKeyFile: true, manifest: null, driveFiles: [
      { id: 'TRASHED', name: 'TikShop sister-deploy key (do not share)', content: 'x\n\n' + KEY_HEX + '\n', trashed: true },
      { id: 'STALE', name: 'TikShop sister-deploy key (do not share)', content: 'x\n\n' + 'c'.repeat(64) + '\n' },
      { id: 'EARLIER', name: 'TikShop sister-deploy key (do not share)', content: 'x\n\n' + KEY_HEX + '\n' }] })
    gs.runSisterDeploy_()
    eq(w.driveFiles.length, 3, 'no file made')
    eq(w.state().keyFileId, 'EARLIER')
    eq(w.rows().map((x) => [x[2], x[5]]), [['key', 'ok']])
    eq(/file id EARLIER/.test(w.rows()[0][4]), true, w.rows()[0][4])
    noKeyAnywhere(w, KEY_HEX)
  })

  check('sister: a done that was not recorded is not applied again: already live, no version, nothing moved', () => {
    const w = sisterWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
    const s = w.state(); delete s.projects[SCHED]
    authState.props[gs.SISTER_STATE_KEY] = JSON.stringify(s)
    const n = w.writes().length
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, r.moved], ['applied', 51, 0])
    eq(w.writes().length, n, 'no PUT, no version, no move')
    eq(w.versions, 51)
    eq(w.rows().slice(-1)[0][2], 'current')
    eq(w.state().projects[SCHED].done, DONE(w))
    eq(gs.runSisterDeploy_().status, 'current')
  })

  check('sister: same files but a version not made by sister-deploy for this build is still applied', () => {
    const w = sisterWorld()
    w.files = w.files.map((f) => { const n = newFiles.filter((x) => x.name === f.name)[0]; return n ? Object.assign({}, f, { source: n.source }) : f }).concat([newFiles[2]])
    w.versionDescs[40] = 'by hand'
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, r.moved], ['applied', 51, 2])
  })

  check('sister: done and failed are recorded even while the lock is busy', () => {
    const w = sisterWorld({ fail: (key) => { if (key === 'get /deployments/API') lockState.refused = true; return false } })
    eq(gs.runSisterDeploy_().status, 'applied')
    lockState.refused = false
    eq(w.state().projects[SCHED].done, DONE(w))
    eq(w.state().busyUntil, 0, 'the claim released too')
    const w2 = sisterWorld({ fail: (key) => { if (key === 'put /deployments/API') { lockState.refused = true; return true } return false } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    lockState.refused = false
    eq(w2.state().projects[SCHED].failed, DONE(w2))
    eq(gs.runSisterDeploy_().status, 'current', 'not retried for an hour')
  })

  check('sister: a read-back that times out after every move is a warning, not a failed deploy', () => {
    const w = sisterWorld({ throwOn: (key) => key === 'get /deployments/STAFF' })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version], ['applied', 51])
    eq(w.deps.filter((d) => d.deploymentId !== 'HEADDEP' && d.deploymentId !== 'EXEC').map((d) => d.deploymentConfig.versionNumber), [51, 51])
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq(/STAFF not read back: .*Timeout/.test(rb[4]), true, rb[4])
    eq(w.rows().some((x) => x[2] === 'refused' || x[2] === 'undo'), false)
    eq(w.state().projects[SCHED].done, DONE(w))
    eq(w.state().projects[SCHED].version, 51)
    eq(gs.runSisterDeploy_().status, 'current', 'not applied again')
  })

  check('sister: the claim outlives a six-minute run; no write starts after three minutes', () => {
    const src = fs.readFileSync(path.join(DIR, 'Sister.gs'), 'utf8')
    eq(/var SISTER_CLAIM_MS = 7 \* 60 \* 1000;/.test(src), true)
    eq(/var SISTER_WRITE_BY_MS = 3 \* 60 \* 1000;/.test(src), true)
    const w = sisterWorld()
    eq(gs.runSisterDeploy_(Date.now() - 3 * 60 * 1000 - 1000).status, 'deferred')
    eq(w.writes().length, 0)
    const busy = w.state().busyUntil
    eq(busy, 0)
  })

  check('sister: a tampered blob whose hash the manifest was edited to match is refused by the MAC; no API call; retried hourly', () => {
    const good = blobFor({})
    const raw = Buffer.from(good.replace(/\s+/g, ''), 'base64'); raw[60] ^= 4
    const w = sisterWorld({ enc: raw.toString('base64') })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-04')
    eq(w.api().length, 0)
    eq(/TS-SIS-04/.test(w.rows()[0][4]), true)
    eq(gs.runSisterDeploy_().status, 'current', 'not again within the hour')
    eq(w.rows().length, 1)
    const s = w.state(); s.projects[SCHED].failedAt -= gs.SISTER_RETRY_MS + 1
    authState.props[gs.SISTER_STATE_KEY] = JSON.stringify(s)
    eq(gs.runSisterDeploy_().code, 'TS-SIS-04', 'tried again after an hour')
  })

  check('sister: a blob sealed for the other project, another build or mode, or with another key is refused', () => {
    for (const [o, code] of [[{ sealScript: AWB }, 'TS-SIS-12'], [{ sealBuild: 'old 2026-11-01' }, 'TS-SIS-12'],
      [{ sealMode: 'preview' }, 'TS-SIS-12'], [{ sealKey: 'b'.repeat(64) }, 'TS-SIS-27'],
      [{ sealKey: 'b'.repeat(64), entry: { keyFp: KEY_FP } }, 'TS-SIS-04']]) {
      const w = sisterWorld(o)
      eq(gs.runSisterDeploy_().code, code, JSON.stringify(o))
      eq(w.api().length, 0)
    }
  })

  check('sister: a file that does not hash to the manifest is refused', () => {
    const w = sisterWorld({ entry: { files: newFiles.map((f) => ({ name: f.name, type: f.type, sha256: 'e'.repeat(64) })) } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-13')
    eq(w.api().length, 0)
  })

  check('sister: an old blob replayed after a newer one is refused', () => {
    const w = sisterWorld({ createdAt: '2026-12-01T00:00:00Z' })
    authState.props[gs.SISTER_STATE_KEY] = JSON.stringify({ keyFileId: 'K', projects: { [SCHED]: { createdAt: '2026-12-05T00:00:00Z', done: 'x|apply' } } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-18')
    eq(w.writes().length, 0)
  })

  check('sister: a deployment count other than the manifest\'s is refused before any change', () => {
    const w = sisterWorld({ deps: [dep('STAFF', 40)] })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-20')
    eq(w.writes().length, 0)
  })

  check('sister: the second deployment refusing puts the first back and the old files back, and logs which moved', () => {
    const w = sisterWorld({ fail: (key) => key === 'put /deployments/API' })
    const r = gs.runSisterDeploy_()
    eq(r.code, 'TS-SIS-24')
    eq(w.deps.filter((d) => d.deploymentId === 'STAFF')[0].deploymentConfig.versionNumber, 40, 'STAFF back on v40')
    eq(w.files.map((f) => [f.name, f.source]), projectFiles().map((f) => [f.name, f.source]), 'old files back')
    const undo = w.rows().filter((x) => x[2] === 'undo')[0]
    eq(/moved before the failure: STAFF v40->v51 \| found: STAFF found on v51, put back on v40; API on v40 \(as it was\); Code, PageJtCreate, PageJtWatch put back as this run found them \| version 51 kept for the retry/.test(undo[4]), true, undo[4])
    eq(w.state().projects[SCHED].inflight, null, 'everything back: not in flight')
    eq(w.state().projects[SCHED].pending, { key: DONE(w), version: 51, versions: [51], deployments: { STAFF: 51, API: 51 } })
    eq(w.state().projects[SCHED].failed, DONE(w))
  })

  check('sister: a version that cannot be made puts the old files back; nothing moved', () => {
    const w = sisterWorld({ fail: (key) => key === 'post /versions' })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-23')
    eq(w.files.map((f) => f.source), projectFiles().map((f) => f.source))
    eq(w.writes().filter((c) => c.url.indexOf('/deployments/') >= 0).length, 0)
  })

  check('sister: appsscript.json in the blob is refused by the manifest check', () => {
    const files = newFiles.concat([{ name: 'appsscript', type: 'HTML', source: '{}' }])
    const w = sisterWorld({ files })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-08')
    eq(w.api().length, 0)
  })

  check('sister: a broken manifest is logged once an hour, not every tick', () => {
    const w = sisterWorld({ manifest: { format: 'nope' } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-06')
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.rows().length, 1)
  })

  check('sister: never throws, even when the Log tab and the network both fail', () => {
    sisterWorld()
    gs.__setUrlFetch({ fetch: () => { throw new Error('network') } })
    gs.__setSheetImpl(() => { throw new Error('Sheets down') })
    eq(gs.runSisterDeploy_().status, 'retry', 'no answer from GitHub is asked again next tick')
  })

  check('sister: autoDeployTick runs it only on a current tick, beside the one-off job, guarded', () => {
    const src = fs.readFileSync(path.join(DIR, 'AutoDeploy.gs'), 'utf8')
    const body = src.slice(src.indexOf('function autoDeployTick'), src.indexOf('function runningBuild_'))
    if (!/result\.status === 'current' && typeof runSisterDeploy_ === 'function'\) \{\s*try \{\s*result\.sister = runSisterDeploy_\(startedAt\);/.test(body)) throw new Error(body)
    if (body.indexOf('runSisterDeploy_') < body.indexOf('runOneOffJob_()')) throw new Error('after the one-off job')
  })

  check('sister: the allow-list is exactly the Scheduler and the AWB Generator', () => {
    eq(Object.keys(gs.SISTER_ALLOWED).sort(), [SCHED, AWB].sort())
  })

  // ── second review (9 Dec): every finding has its test ─────────────────
  const setState = (fn) => { const s = JSON.parse(authState.props[gs.SISTER_STATE_KEY] || '{}'); fn(s); authState.props[gs.SISTER_STATE_KEY] = JSON.stringify(s) }
  const sched = (w) => w.state().projects[SCHED]
  const versionOf = (w, id) => w.deps.filter((d) => d.deploymentId === id)[0].deploymentConfig.versionNumber
  const editFile = (files, name, source) => files.map((f) => (f.name === name ? Object.assign({}, f, { source }) : f))
  const appliedThen = (o2) => {
    // An applied build (v51 live, its hashes recorded), then a SECOND blob of another build to apply.
    const w = sisterWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
    const keep = authState.props[gs.SISTER_STATE_KEY]
    const w2 = sisterWorld(Object.assign({ sealBuild: 'def5678 2026-12-10', entry: { build: 'def5678 2026-12-10' }, createdAt: '2026-12-10T08:00:00Z',
      files: [{ name: 'Code', type: 'SERVER_JS', source: 'function v2() {}\r\n' }] }, o2 || {}))
    authState.props[gs.SISTER_STATE_KEY] = keep
    w2.files = w.files; w2.versionFiles = w.versionFiles; w2.versions = w.versions; w2.versionDescs = w.versionDescs
    w2.deps.forEach((d) => { if (d.deploymentConfig.versionNumber === 40) d.deploymentConfig.versionNumber = 51 })
    return w2
  }

  check('sister #1: an undeployed edit in the editor to a file the blob does not carry is refused (TS-SIS-26), naming it; nothing written', () => {
    const w = sisterWorld()
    w.files = editFile(w.files, 'TikTokSync', 'function sync() { BROKEN( }')
    const r = gs.runSisterDeploy_()
    eq(r.code, 'TS-SIS-26')
    eq(w.writes().length, 0)
    const row = w.rows().filter((x) => x[2] === 'refused')[0]
    eq(/TS-SIS-26.*version 40: TikTokSync/.test(row[4]), true, row[4])
  })

  check('sister #1: an appsscript.json edited in the editor but not deployed is refused too, and preview says so (warn)', () => {
    const w = sisterWorld({ mode: 'preview' })
    w.files = editFile(w.files, 'appsscript', '{"timeZone":"Asia/Singapore","webapp":{"access":"ANYONE"}}')
    eq(gs.runSisterDeploy_().status, 'previewed')
    const row = w.rows()[0]
    eq(row[5], 'warn')
    eq(/An apply would REFUSE: TS-SIS-26: .*version 40: appsscript/.test(row[4]), true, row[4])
    eq(w.writes().length, 0)
    const w2 = sisterWorld()
    w2.files = editFile(w2.files, 'appsscript', '{"timeZone":"Asia/Singapore","webapp":{"access":"ANYONE"}}')
    eq(gs.runSisterDeploy_().code, 'TS-SIS-26')
    eq(w2.writes().length, 0)
  })

  check('sister #1: the files going live are built from the deployed version, and a deleted or added file in HEAD counts', () => {
    const w = sisterWorld()
    w.files = w.files.concat([{ name: 'Scratch', type: 'SERVER_JS', source: '// half done' }])
    eq(gs.runSisterDeploy_().code, 'TS-SIS-26')
    const w2 = sisterWorld()
    w2.files = w2.files.filter((f) => f.name !== 'PageApp')
    eq(gs.runSisterDeploy_().code, 'TS-SIS-26')
    eq(/PageApp/.test(w2.rows().filter((x) => x[2] === 'refused')[0][4]), true)
  })

  check('sister #1: preview of a clean project says an apply would go ahead and that appsscript has a webapp section', () => {
    const w = sisterWorld({ mode: 'preview' })
    gs.runSisterDeploy_()
    const row = w.rows()[0]
    eq(row[5], 'ok')
    eq(/webapp section: yes\. An apply would go ahead\./.test(row[4]), true, row[4])
    const w2 = sisterWorld({ mode: 'preview' })
    w2.files = editFile(w2.files, 'appsscript', '{"timeZone":"Asia/Singapore"}'); w2.versionFiles[40] = editFile(w2.versionFiles[40], 'appsscript', '{"timeZone":"Asia/Singapore"}')
    gs.runSisterDeploy_()
    eq([w2.rows()[0][5], /webapp section: no/.test(w2.rows()[0][4])], ['warn', true])
  })

  check('sister #2: the CDN serving an older blob than DEPLOY.json is retried next tick: no failed record, no row; applied once it matches', () => {
    const w = sisterWorld()
    w.blobHook = () => [200, blobFor({ sealBuild: 'older 2026-12-08' })]
    eq(gs.runSisterDeploy_().status, 'retry')
    eq(w.api().length, 0)
    eq(w.rows().length, 0, 'no row in the first 30 minutes')
    eq(sched(w).failed, undefined)
    eq(gs.runSisterDeploy_().status, 'retry', 'tried again at once, not after an hour')
    w.blobHook = null
    eq(gs.runSisterDeploy_().status, 'applied')
  })

  check('sister #2: still unmatched after 30 minutes: ONE waiting row (warn), then quiet; never a failure', () => {
    const w = sisterWorld()
    w.blobHook = () => [200, 'x' + w.enc]
    gs.runSisterDeploy_()
    setState((s) => { s.projects[SCHED].retrySince -= gs.SISTER_WAIT_WARN_MS + 1000 })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.rows().map((x) => [x[2], x[5]]), [['waiting', 'warn']])
    eq(/TS-SIS-11.*CDN.*lasted 3\d minutes/.test(w.rows()[0][4]), true, w.rows()[0][4])
    eq(sched(w).failed, undefined)
  })

  check('sister #2: GitHub 404 right after a merge, 0, 429, 5xx and a rate-limit 403 are retries; a plain 403 is a refusal', () => {
    for (const st of [404, 429, 500, 503]) {
      const w = sisterWorld()
      w.blobHook = () => [st, 'nope']
      eq(gs.runSisterDeploy_().status, 'retry', String(st))
      eq(sched(w).failed, undefined)
    }
    const w = sisterWorld()
    w.blobHook = () => [403, '{"message":"API rate limit exceeded"}']
    eq(gs.runSisterDeploy_().status, 'retry')
    const w2 = sisterWorld()
    w2.blobHook = () => [403, 'Forbidden']
    eq(gs.runSisterDeploy_().code, 'TS-SIS-09')
    eq(sched(w2).failed, DONE(w2), 'a real refusal: the hour back-off')
  })

  check('sister #2: the manifest not answering is a retry, with one waiting row after 30 minutes', () => {
    const w = sisterWorld()
    w.manifestHook = () => [502, 'bad gateway']
    eq(gs.runSisterDeploy_().status, 'retry')
    eq(w.rows().length, 0)
    setState((s) => { s.manifestRetrySince -= gs.SISTER_WAIT_WARN_MS + 1000 })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.rows().map((x) => [x[2], x[5]]), [['waiting', 'warn']])
    eq(/TS-SIS-29/.test(w.rows()[0][4]), true)
    w.manifestHook = null
    eq(gs.runSisterDeploy_().status, 'applied')
    eq(w.state().manifestRetrySince, 0)
  })

  check('sister #2: Google answering 503 to a read before any write is a retry; a 4xx is a refusal', () => {
    const w = sisterWorld({ fail: (key) => key === 'get /content' })
    eq(gs.runSisterDeploy_().status, 'retry')
    eq(sched(w).failed, undefined)
    const w2 = sisterWorld({ throwOn: (key) => key.indexOf('get /deployments?') === 0 })
    eq(gs.runSisterDeploy_().status, 'retry', 'no answer at all')
    const w3 = sisterWorld()
    gs.__setUrlFetch({ fetch: ((orig) => (url, opt) => (url.indexOf('/content?versionNumber=') > 0 ? { getResponseCode: () => 403, getContentText: () => '{"error":{"message":"denied"}}' } : orig(url, opt)))(gs.__getUrlFetch().fetch) })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-15')
    eq(w3.writes().length, 0)
  })

  check('sister #3: the key property deleted by hand (TS-SIS-01 recovery): new key, NEW Drive file with its fingerprint, old file renamed STALE, warn row', () => {
    const w = sisterWorld({ manifest: null, driveFiles: [{ id: 'KEYFILE', name: gs.SISTER_KEY_FILE_NAME, content: 'x\nFingerprint: ' + KEY_FP + '\n\n' + KEY_HEX + '\n' }] })
    delete authState.props[gs.SISTER_KEY_PROP]
    gs.runSisterDeploy_()
    const hex = authState.props[gs.SISTER_KEY_PROP]
    eq(/^[0-9a-f]{64}$/.test(hex) && hex !== KEY_HEX, true)
    eq(w.driveFiles.length, 2)
    eq(w.driveFiles[1].content.indexOf('\n' + hex + '\n') >= 0 && w.driveFiles[1].content.indexOf('Fingerprint: ' + fpOf(hex)) >= 0, true)
    eq(w.driveFiles[0].name, gs.SISTER_KEY_FILE_NAME + ' STALE ' + KEY_FP)
    eq(w.state().keyFp, fpOf(hex))
    eq(w.state().keyFileId, 'DRIVEFILE2')
    const row = w.rows()[0]
    eq([row[2], row[5]], ['key', 'warn'])
    eq(row[4].indexOf(KEY_FP + ' -> ' + fpOf(hex)) >= 0 && /published again/.test(row[4]), true, row[4])
    noKeyAnywhere(w, hex); noKeyAnywhere(w, KEY_HEX)
    // and a blob still sealed with the OLD key is refused by name
    const w2 = sisterWorld()
    authState.props[gs.SISTER_KEY_PROP] = hex
    setState((s) => { s.keyFp = fpOf(hex); s.keyFileId = 'NEWFILE' })
    const r = gs.runSisterDeploy_()
    eq(r.code, 'TS-SIS-27')
    const ref = w2.rows().filter((x) => x[2] === 'refused')[0][4]
    eq(ref.indexOf('fingerprint is ' + KEY_FP) >= 0 && ref.indexOf('key is fingerprint ' + fpOf(hex)) >= 0 && ref.indexOf('id NEWFILE') >= 0, true, ref)
    eq(w2.calls.some((c) => c.url.indexOf('.enc') >= 0), false, 'not even fetched')
  })

  check('sister #3: the key Drive file trashed or gone is noticed by the daily check and written again (same key); a Drive outage is not', () => {
    const w = sisterWorld({ manifest: null, driveFiles: [{ id: 'KEYFILE', name: gs.SISTER_KEY_FILE_NAME, content: '\n' + KEY_HEX + '\n', trashed: true }] })
    gs.runSisterDeploy_()
    eq(w.driveFiles.length, 1, 'checked once a day, not every tick')
    setState((s) => { s.keyFileCheckedAt -= 25 * 3600 * 1000 })
    gs.runSisterDeploy_()
    eq(w.driveFiles.length, 2)
    eq(w.driveFiles[1].content.indexOf('\n' + KEY_HEX + '\n') >= 0, true)
    eq(authState.props[gs.SISTER_KEY_PROP], KEY_HEX)
    eq(w.rows().map((x) => [x[2], x[5]]), [['key', 'warn']])
    eq(/missing or in the trash.*fingerprint/.test(w.rows()[0][4]), true, w.rows()[0][4])
    gs.runSisterDeploy_()
    eq(w.driveFiles.length, 2)
    const w2 = sisterWorld({ manifest: null })
    setState((s) => { s.keyFileCheckedAt -= 25 * 3600 * 1000 })
    gs.__setDriveApp({ getFilesByName: () => { throw new Error('Drive is down') }, createFile: () => { throw new Error('no') } })
    gs.runSisterDeploy_()
    eq(w2.rows().length, 0, 'Drive down: nothing written, nothing logged')
    eq(Date.now() - w2.state().keyFileCheckedAt > 22 * 3600 * 1000, true, 'asked again in an hour')
  })

  check('sister #3: a state from before fingerprints adopts the key\'s fingerprint with one key row', () => {
    const w = sisterWorld({ manifest: null, driveFiles: [{ id: 'KEYFILE', name: gs.SISTER_KEY_FILE_NAME, content: '\n' + KEY_HEX + '\n' }] })
    authState.props[gs.SISTER_STATE_KEY] = JSON.stringify({ keyFileId: 'KEYFILE' })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.state().keyFp, KEY_FP)
    eq(w.rows().map((x) => [x[2], x[5]]), [['key', 'ok']])
    eq(w.rows()[0][4].indexOf(KEY_FP) >= 0, true)
    eq(w.driveFiles.length, 1)
  })

  check('sister #4: each applied file\'s hash is recorded; a file Brien edited in the editor since is refused (TS-SIS-28), unless --force', () => {
    const w = appliedThen()
    eq(Object.keys(sched(w).fileHashes).sort(), ['Code', 'PageJtCreate', 'PageJtWatch'])
    w.files = editFile(w.files, 'Code', 'function handFix() {} // Brien\r\n')
    eq(gs.runSisterDeploy_().code, 'TS-SIS-28')
    eq(w.writes().length, 0)
    eq(/Code in the editor/.test(w.rows().filter((x) => x[2] === 'refused')[0][4]), true)
    const w2 = appliedThen({ force: true })
    w2.files = editFile(w2.files, 'Code', 'function handFix() {} // Brien\r\n')
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version], ['applied', 52])
    eq(w2.rows().filter((x) => x[2] === 'force').map((x) => x[5]), ['warn'])
  })

  check('sister #4: a file hand-edited AND deployed by hand is refused naming the version; line endings Google changed are not an edit', () => {
    const w = appliedThen()
    w.versionFiles[52] = editFile(w.versionFiles[51], 'Code', 'function hand() {}'); w.versions = 52
    w.files = w.versionFiles[52]
    w.deps.forEach((d) => { if (d.deploymentConfig.versionNumber === 51) d.deploymentConfig.versionNumber = 52 })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-28')
    eq(/Code in deployed version 52/.test(w.rows().filter((x) => x[2] === 'refused')[0][4]), true)
    const w2 = appliedThen()
    const lf = (fs) => fs.map((f) => Object.assign({}, f, { source: f.source.replace(/\r\n/g, '\n') }))
    w2.files = lf(w2.files); w2.versionFiles[51] = lf(w2.versionFiles[51])
    eq(gs.runSisterDeploy_().status, 'applied')
  })

  check('sister #4: the hourly drift check logs a hand edit and a hand-moved deployment ONCE, and again when it is back', () => {
    const w = sisterWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
    const n = w.rows().length
    eq(gs.runSisterDeploy_().status, 'current', 'checked at the apply: not again within the hour')
    eq(w.api().filter((c) => c.method === 'get').length > 0, true)
    w.files = editFile(w.files, 'Code', 'function hand() {}')
    w.deps.filter((d) => d.deploymentId === 'STAFF')[0].deploymentConfig.versionNumber = 40
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    const r = gs.runSisterDeploy_()
    eq(r.drift.drift.length > 0, true)
    const rows = w.rows().slice(n)
    eq(rows.map((x) => [x[2], x[5]]), [['drift', 'warn']])
    eq(/TS-SIS-35.*deployment STAFF moved by hand: v51 -> v40; Code edited in the editor/.test(rows[0][4]), true, rows[0][4])
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    gs.runSisterDeploy_()
    eq(w.rows().length, n + 1, 'the same drift is not logged twice')
    w.files = w.versionFiles[51]; w.deps.filter((d) => d.deploymentId === 'STAFF')[0].deploymentConfig.versionNumber = 51
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    gs.runSisterDeploy_()
    eq(w.rows().slice(-1).map((x) => [x[2], x[5]]), [['drift', 'ok']])
    eq(w.writes().length, 4, 'the drift check never writes to the project (1 PUT, 1 version, 2 moves from the apply)')
  })

  check('sister #5/#6: the same build string published again with other files is a new blob, applied (done keyed on the blob)', () => {
    const w = sisterWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
    const keep = authState.props[gs.SISTER_STATE_KEY]
    const files2 = [{ name: 'Code', type: 'SERVER_JS', source: 'function v2() {}\r\n' }]
    const w2 = sisterWorld({ files: files2, createdAt: '2026-12-09T09:00:00Z' })
    authState.props[gs.SISTER_STATE_KEY] = keep
    w2.files = w.files; w2.versionFiles = w.versionFiles; w2.versions = w.versions; w2.versionDescs = w.versionDescs
    w2.deps.forEach((d) => { if (d.deploymentConfig.versionNumber === 40) d.deploymentConfig.versionNumber = 51 })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version], ['applied', 52])
    eq(w2.files.filter((f) => f.name === 'Code')[0].source, 'function v2() {}\r\n')
  })

  // The state and project as a run Apps Script cut off right after `at` landed.
  function cutOffAt(at) {
    let snap = null
    const w = sisterWorld({ fail: (key, w) => {
      if (key === at && !snap) { snap = { state: authState.props[gs.SISTER_STATE_KEY], files: JSON.parse(JSON.stringify(w.files)), deps: JSON.parse(JSON.stringify(w.deps)) }; return true }
      return false
    } })
    gs.runSisterDeploy_()
    authState.props[gs.SISTER_STATE_KEY] = snap.state
    setState((st) => { st.busyUntil = 0 }) // the cut-off run's claim, seven minutes later
    w.files = snap.files; w.deps.splice(0, w.deps.length, ...snap.deps)
    return w
  }

  check('sister #7: in flight is recorded BEFORE the content PUT (original hashes, deployed versions)', () => {
    const w = sisterWorld({ fail: (key, w) => { if (key === 'put /content') { const inf = JSON.parse(authState.props[gs.SISTER_STATE_KEY]).projects[SCHED].inflight; w.seen = inf } return false } })
    gs.runSisterDeploy_()
    eq([w.seen.key, w.seen.base, w.seen.deployed, Object.keys(w.seen.original).sort()], [DONE(w), 40, { STAFF: 40, API: 40 }, ['Code', 'PageJtCreate', 'PageJtWatch']])
    eq(sched(w).inflight, null, 'cleared once done')
  })

  check('sister #7: a run cut off after the PUT is carried FORWARD by the next run when that blob is still due', () => {
    const w = cutOffAt('post /versions')
    eq(sched(w).inflight.key, DONE(w))
    eq(w.files.filter((f) => f.name === 'Code')[0].source, newFiles[0].source, 'the editor holds the new files')
    const r = gs.runSisterDeploy_()
    eq([r.status, versionOf(w, 'STAFF'), versionOf(w, 'API')], ['applied', r.version, r.version])
    eq(sched(w).inflight, null)
  })

  check('sister #7: a cut-off run whose blob is no longer due is put BACK from the deployed version, and logged', () => {
    const w = cutOffAt('post /versions')
    setState((s) => { s.projects[SCHED].failed = DONE(w); s.projects[SCHED].failedAt = Date.now(); s.projects[SCHED].failCount = 1 })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.direction, r.complete], ['converged', 'back', true])
    eq(w.files.map((f) => [f.name, f.source]), projectFiles().map((f) => [f.name, f.source]).concat([]), 'files back as in v40')
    eq(sched(w).inflight, null)
    const row = w.rows().slice(-1)[0]
    eq([row[2], row[5]], ['converge', 'ok'])
    eq(/Code, PageJtCreate, PageJtWatch put back as in v40/.test(row[4]), true, row[4])
  })

  check('sister #7: a cut-off run whose moves had all landed is recorded as done, nothing moved back', () => {
    const w = cutOffAt('get /deployments/STAFF')
    eq([!!sched(w).inflight, sched(w).done, sched(w).pending.version], [true, undefined, 51])
    w.manifest = { format: 'sister-deploy-v1', projects: [] }
    const r2 = gs.runSisterDeploy_()
    eq([r2.status, r2.direction], ['converged', 'forward'], 'even with the manifest emptied')
    eq([versionOf(w, 'STAFF'), versionOf(w, 'API')], [51, 51])
    eq(sched(w).done, DONE(w))
  })

  check('sister #8: a failure past POST /versions keeps the version; the retry reuses it (no second version)', () => {
    let failMove = true
    const w = sisterWorld({ fail: (key) => failMove && key === 'put /deployments/API' })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    eq(w.versions, 51)
    failMove = false
    setState((s) => { s.projects[SCHED].failedAt -= gs.SISTER_RETRY_MS + 1 })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, w.versions], ['applied', 51, 51])
    eq(/version 51 \(made by an earlier try of this blob, checked and reused\)/.test(w.rows().filter((x) => x[2] === 'version').slice(-1)[0][4]), true)
    eq(sched(w).pending, null)
  })

  check('sister #8: a kept version that no longer holds these files is not reused', () => {
    const w = sisterWorld({ fail: (key) => key === 'put /deployments/API' })
    gs.runSisterDeploy_()
    w.versionFiles[51] = editFile(w.versionFiles[51], 'Code', 'something else')
    w.manifestHook = null
    setState((s) => { s.projects[SCHED].failedAt -= gs.SISTER_RETRY_MS + 1 })
    const r = gs.runSisterDeploy_()
    eq(r.code, 'TS-SIS-24', 'still failing the move')
    eq(w.versions, 52, 'a fresh version, not the altered one')
  })

  check('sister #8: refusals back off 1 h, 2 h, 4 h, then are given up with a TS-SIS-30 row; nothing after that', () => {
    const w = sisterWorld({ fail: (key) => key === 'post /versions' })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-23')
    eq(/Tried again in an hour \(try 1 of 4\)/.test(w.rows().slice(-1)[0][4]), true, w.rows().slice(-1)[0][4])
    for (const [h, want] of [[1, 'try 2 of 4'], [2, 'try 3 of 4']]) {
      setState((s) => { s.projects[SCHED].failedAt -= h * gs.SISTER_RETRY_MS - 60000 })
      eq(gs.runSisterDeploy_().status, 'current', 'not yet')
      setState((s) => { s.projects[SCHED].failedAt -= 60001 })
      gs.runSisterDeploy_()
      eq(w.rows().slice(-1)[0][4].indexOf(want) >= 0, true, w.rows().slice(-1)[0][4])
    }
    setState((s) => { s.projects[SCHED].failedAt -= 4 * gs.SISTER_RETRY_MS + 1 })
    eq(gs.runSisterDeploy_().status, 'gaveup')
    eq(/TS-SIS-30.*Given up on this blob after 4 tries/.test(w.rows().slice(-1)[0][4]), true)
    setState((s) => { s.projects[SCHED].failedAt -= 100 * gs.SISTER_RETRY_MS })
    const n = w.calls.length
    eq(gs.runSisterDeploy_().status, 'current')
    eq(w.calls.length, n + 1, 'given up: the manifest read only')
  })

  check('sister #9: a move whose answer was lost but which landed is found by the undo and put back', () => {
    let n = 0
    const w = sisterWorld({ lostAnswer: (key) => key === 'put /deployments/API' && n++ === 0 })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    eq([versionOf(w, 'STAFF'), versionOf(w, 'API')], [40, 40])
    const undo = w.rows().filter((x) => x[2] === 'undo')[0][4]
    eq(/STAFF found on v51, put back on v40; API found on v51, put back on v40/.test(undo), true, undo)
    eq(sched(w).inflight, null)
  })

  check('sister #9: a deployment that cannot be put back leaves the run in flight; the next tick puts it back', () => {
    let stuck = true
    const w = sisterWorld({ fail: (key, w) => (key === 'put /deployments/API') || (stuck && key === 'put /deployments/STAFF' && versionOf(w, 'STAFF') === 51) })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    eq(versionOf(w, 'STAFF'), 51)
    eq(/NOT everything is back/.test(w.rows().filter((x) => x[2] === 'undo')[0][4]), true)
    eq(!!sched(w).inflight, true)
    stuck = false
    const r = gs.runSisterDeploy_()
    eq([r.status, r.direction, r.complete], ['converged', 'back', true])
    eq(versionOf(w, 'STAFF'), 40)
    eq(sched(w).inflight, null)
  })

  check('sister #10: deferrals are counted, a deferred row at most hourly, and the 12th is a TS-SIS-31 failure with the time', () => {
    const w = sisterWorld()
    const late = () => Date.now() - gs.SISTER_WRITE_BY_MS - 1000
    eq(gs.runSisterDeploy_(late()).status, 'deferred')
    eq(gs.runSisterDeploy_(late()).status, 'deferred')
    eq(w.rows().map((x) => [x[2], x[5]]), [['deferred', 'warn']])
    setState((s) => { s.projects[SCHED].deferSince -= 55 * 60000; s.projects[SCHED].deferCount = 11 })
    const r = gs.runSisterDeploy_(late())
    eq(r.code, 'TS-SIS-31')
    eq(/Deferred 12 times over 55 minutes/.test(w.rows().slice(-1)[0][4]), true, w.rows().slice(-1)[0][4])
    eq(w.writes().length, 0)
  })

  check('sister #11: the manifest must name the deployments; ids edited in the manifest are refused, a third web app is left alone', () => {
    for (const entry of [{ deployments: undefined }, { deploymentIds: undefined }, { deploymentIds: ['STAFF'] }, { keyFp: undefined }]) {
      const w = sisterWorld({ entry })
      eq(gs.runSisterDeploy_().code, 'TS-SIS-08', JSON.stringify(entry))
      eq(w.api().length, 0)
    }
    const w = sisterWorld({ entry: { deploymentIds: ['STAFF', 'EXTRA'] } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-32')
    const w2 = sisterWorld({ entry: { deployments: 3, deploymentIds: ['STAFF', 'API', 'EXTRA'] } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-32', 'the count is sealed too')
    const w3 = sisterWorld({ deps: [dep('STAFF', 40), dep('API', 40), dep('EXTRA', 12)] })
    w3.versionFiles[12] = projectFiles()
    eq(gs.runSisterDeploy_().status, 'applied', 'a web app not sealed in the blob is not ours: left as it is')
    eq(w3.writes().filter((c) => /\/deployments\/EXTRA/.test(c.url)).length, 0)
    eq(w3.deps.filter((d) => d.deploymentId === 'EXTRA')[0].deploymentConfig.versionNumber, 12)
    eq(/other web apps left as they are/.test(w3.rows().filter((x) => x[2] === 'version')[0][4]), true)
  })

  // ── the Scheduler as it really is (TikShop Data Log, 22:39 SGT): NINE versioned web apps, two of them ours ──
  const SEAL_A = 'AKfycbxfInyJJEhK86WrCS9PxnlYRrZrbfTSX0VxmYHrMsSCVzsICkSADeulpwSFEQ7nwHoY'
  const SEAL_B = 'AKfycbw9tyJVVbNwkrZOkYf4nblhAqB9yqD7CVU3QKfdvwQ8PbxyIICNLjmMgKFczQRVrQI'
  const LIVE_OTHERS = [['AKfycbyFvJhi-tr_0', 4, ''], ['AKfycbwH8su8-GGu', 1, 'Sheldon Delivery V2'],
    ['AKfycbw3LIgP-ZW-', 3, 'Sheldon Delivery V2 Backend'], ['AKfycbxRjS4W-Jo2e', 10, 'Scheduler App v2 (staff) — roles + no popup'],
    ['AKfycbzlSkNg-UsNP', 2, 'Sheldon Delivery API'], ['AKfycbxhalAC-JEsh', 8, ''], ['AKfycbwotg_W-CsZ2', 123, 'shares v123 with ours']]
  const OTHER_IDS = LIVE_OTHERS.map((x) => x[0])
  // The API's order, ours in the middle and at the end as on the live list; plus HEAD and an API executable.
  function liveWorld(o = {}) {
    const deps = [dep(OTHER_IDS[0], 4, { description: '' }), dep(OTHER_IDS[1], 1, { description: LIVE_OTHERS[1][2] }),
      dep(SEAL_A, 123), dep(OTHER_IDS[2], 3, { description: LIVE_OTHERS[2][2] }), dep(OTHER_IDS[3], 10, { description: LIVE_OTHERS[3][2] }),
      dep(OTHER_IDS[4], 2, { description: LIVE_OTHERS[4][2] }), dep(OTHER_IDS[5], 8, { description: '' }),
      dep(OTHER_IDS[6], 123, { description: LIVE_OTHERS[6][2] }), dep(SEAL_B, 123),
      { deploymentId: 'HEADDEP', deploymentConfig: { scriptId: SCHED, manifestFileName: 'appsscript' }, entryPoints: [{ entryPointType: 'WEB_APP' }] },
      { deploymentId: 'EXEC', deploymentConfig: { versionNumber: 5 }, entryPoints: [{ entryPointType: 'EXECUTION_API' }] }]
    const ids = o.sealIds || [SEAL_A, SEAL_B]
    const w = sisterWorld(Object.assign({ deps, sealIds: ids, sealCount: ids.length, entry: { deployments: ids.length, deploymentIds: ids } }, o))
    // Every old version holds other code than HEAD and v123: the old apply read them all and refused (TS-SIS-26/-28).
    for (const [, v] of LIVE_OTHERS) if (v !== 123) w.versionFiles[v] = editFile(editFile(projectFiles(), 'TikTokSync', 'function sync() { /* v' + v + ' */ }'), 'Code', 'function old' + v + '() {}')
    w.versionFiles[123] = projectFiles()
    w.versions = 130
    w.otherVersions = () => OTHER_IDS.map((id) => w.deps.filter((d) => d.deploymentId === id)[0].deploymentConfig.versionNumber)
    w.depPuts = () => w.writes().filter((c) => c.method === 'put' && c.url.indexOf('/deployments/') >= 0).map((c) => decodeURIComponent(c.url.replace(/^.*\/deployments\//, '')))
    w.noOtherTouched = () => {
      eq(w.depPuts().filter((id) => [SEAL_A, SEAL_B].indexOf(id) < 0), [], 'no PUT ever to a deployment not sealed in the blob')
      eq(w.otherVersions(), LIVE_OTHERS.map((x) => x[1]), 'the seven other web apps on their own versions')
      eq(w.deps.filter((d) => d.deploymentId === 'EXEC')[0].deploymentConfig.versionNumber, 5)
    }
    return w
  }

  check('sister live 9: preview reads only the sealed deployments\' version, lists the 7 others as left as they are, would go ahead', () => {
    const w = liveWorld({ mode: 'preview' })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.deployments, r.others, r.refusals], ['previewed', 2, 7, []])
    eq(w.writes().length, 0)
    eq(w.api().map((c) => c.method + ' ' + c.url.replace(/^.*\/projects\/[^/]+/, '')), ['get /content', 'get /deployments?pageSize=50', 'get /content?versionNumber=123'],
      'no old version is read')
    const row = w.rows()[0]
    eq([row[2], row[5]], ['preview', 'ok'])
    eq(row[4].indexOf('it manages (sealed in the blob): ' + SEAL_A + ' v123 "desc ' + SEAL_A + '", ' + SEAL_B + ' v123 "desc ' + SEAL_B + '"') >= 0, true, row[4])
    const left = /left as they are: ([^.]*(?:\.[^ ][^.]*)*)\. /.exec(row[4])
    eq(!!left, true, row[4])
    for (const [id, v] of LIVE_OTHERS) if (left[1].indexOf(id + ' v' + v) < 0) throw new Error('missing ' + id + ' v' + v + ' in ' + left[1])
    eq(left[1].indexOf(SEAL_A), -1); eq(left[1].indexOf('HEADDEP'), -1); eq(left[1].indexOf('EXEC'), -1)
    eq(/An apply would go ahead/.test(row[4]), true, row[4])
    eq(/TS-SIS-2[068]/.test(row[4]), false, row[4])
  })

  check('sister live 9: apply moves ONLY the two sealed web apps (2 PUTs), never one of the 7 others, reads back only those', () => {
    const w = liveWorld()
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, r.moved], ['applied', 131, 2])
    eq(w.depPuts(), [SEAL_A, SEAL_B])
    w.noOtherTouched()
    eq(w.api().filter((c) => /versionNumber=(4|1|3|10|2|8)$/.test(c.url)).length, 0, 'no other web app\'s version read')
    eq(w.api().filter((c) => c.method === 'get' && c.url.indexOf('/deployments/') >= 0).map((c) => decodeURIComponent(c.url.replace(/^.*\/deployments\//, ''))),
      [SEAL_A, SEAL_B], 'read back only the sealed two')
    eq(/moving the 2 sealed web-app deployments to it \(7 other web apps left as they are\)/.test(w.rows().filter((x) => x[2] === 'version')[0][4]), true)
    eq(/2 web-app deployments on v131/.test(w.rows().filter((x) => x[2] === 'readback')[0][4]), true)
    eq(Object.keys(w.state().projects[SCHED].deployments).sort(), [SEAL_A, SEAL_B].sort())
    // the next build, with the old versions still holding other Code: not a hand edit of ours (TS-SIS-28), not drift (TS-SIS-26)
    const w2files = [{ name: 'Code', type: 'SERVER_JS', source: 'function doGet() { return 2 }' }]
    const keep = authState.props[gs.SISTER_STATE_KEY]
    const w2 = liveWorld({ files: w2files, createdAt: '2026-12-09T09:00:00Z' })
    w2.deps.forEach((d) => { if (d.deploymentId === SEAL_A || d.deploymentId === SEAL_B) d.deploymentConfig.versionNumber = 131 })
    w2.versionFiles[131] = w.versionFiles[131]; w2.files = w.files; w2.versions = 131
    authState.props[gs.SISTER_STATE_KEY] = keep
    const r2 = gs.runSisterDeploy_()
    eq([r2.status, r2.version], ['applied', 132], JSON.stringify(r2))
    eq(w2.depPuts(), [SEAL_A, SEAL_B])
    w2.noOtherTouched()
  })

  check('sister live 9: a failed second move undoes only the sealed ones; the others never see a PUT', () => {
    const w = liveWorld({ fail: (key) => key === 'put /deployments/' + SEAL_B })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    eq([SEAL_A, SEAL_B].map((id) => versionOf(w, id)), [123, 123], 'ours back on v123')
    eq(w.depPuts().filter((id) => id === SEAL_A).length, 2, 'moved, then put back')
    w.noOtherTouched()
    const undo = w.rows().filter((x) => x[2] === 'undo').slice(-1)[0][4]
    for (const id of OTHER_IDS) eq(undo.indexOf(id), -1, 'the undo never looks at ' + id)
  })

  check('sister live 9: cut off mid-apply, the next tick converges only the sealed deployments', () => {
    const w = liveWorld()
    // the record a run killed after its first move leaves: SEAL_A moved, SEAL_B not
    w.deps.filter((d) => d.deploymentId === SEAL_A)[0].deploymentConfig.versionNumber = 131
    setState((s) => { s.projects = { [SCHED]: { inflight: { key: 'other|apply|x', build: 'b', at: Date.now(), base: 123,
      deployed: { [SEAL_A]: 123, [SEAL_B]: 123 }, names: [], original: {}, newHashes: {} } } } })
    const n = w.depPuts().length
    const r = gs.runSisterDeploy_()
    eq([r.status, r.direction, r.complete], ['converged', 'back', true])
    eq(w.depPuts().slice(n), [SEAL_A])
    eq(versionOf(w, SEAL_A), 123)
    w.noOtherTouched()
  })

  check('sister live 9: the hourly drift check watches only the sealed deployments (others moved or added are not drift)', () => {
    const w = liveWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
    const n = w.rows().length
    w.deps.filter((d) => d.deploymentId === OTHER_IDS[3])[0].deploymentConfig.versionNumber = 9
    w.deps.push(dep('AKfycbNEW', 7))
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    const r = gs.runSisterDeploy_()
    eq(r.drift.drift, '', 'nothing of ours changed')
    eq(w.rows().length, n)
    w.deps.filter((d) => d.deploymentId === SEAL_B)[0].deploymentConfig.versionNumber = 123
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    eq(gs.runSisterDeploy_().drift.drift, 'deployment ' + SEAL_B + ' moved by hand: v131 -> v123')
    eq(w.depPuts(), [SEAL_A, SEAL_B], 'the drift check writes nothing')
  })

  check('sister live 9: TS-SIS-20 only when a sealed id is missing or not a versioned web app, before any change', () => {
    const cases = [
      [(w) => { w.deps.splice(w.deps.findIndex((d) => d.deploymentId === SEAL_B), 1) }, SEAL_B + ' is not a deployment of the project'],
      [(w) => { w.deps.splice(0, w.deps.length, ...w.deps.filter((d) => d.deploymentId !== SEAL_A && d.deploymentId !== SEAL_B)) }, SEAL_A + ' is not a deployment of the project; ' + SEAL_B],
      [(w) => { delete w.deps.find((d) => d.deploymentId === SEAL_A).deploymentConfig.versionNumber }, SEAL_A + ' is the HEAD (test) deployment'],
      [(w) => { w.deps.find((d) => d.deploymentId === SEAL_B).entryPoints = [{ entryPointType: 'EXECUTION_API' }] }, SEAL_B + ' is a deployment of type EXECUTION_API, not a web app'],
    ]
    for (const [mutate, want] of cases) {
      const w = liveWorld()
      mutate(w)
      eq(gs.runSisterDeploy_().code, 'TS-SIS-20', want)
      eq(w.writes().length, 0)
      const row = w.rows().filter((x) => x[2] === 'refused')[0][4]
      eq(row.indexOf(want) >= 0, true, row)
      eq(row.indexOf(OTHER_IDS[1] + ' v1 "Sheldon Delivery V2"') >= 0, true, 'the project\'s web apps listed: ' + row)
      const wp = liveWorld({ mode: 'preview' })
      mutate(wp)
      gs.runSisterDeploy_()
      eq(/An apply would REFUSE: TS-SIS-20: The blob was sealed for 2 web-app deployments/.test(wp.rows()[0][4]), true, wp.rows()[0][4])
      eq(wp.writes().length, 0)
    }
  })

  check('sister #12: read-back requires every deployment to stay a WEB_APP on its /exec URL', () => {
    const w = sisterWorld()
    w.moveHook = (d) => { if (d.deploymentId === 'API') d.entryPoints = [{ entryPointType: 'WEB_APP', webApp: { url: 'https://script.google.com/macros/s/OTHER/exec' } }] }
    eq(gs.runSisterDeploy_().status, 'applied')
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq([rb[5], /TS-SIS-33.*API web-app URL changed/.test(rb[4])], ['error', true], rb[4])
    const w2 = sisterWorld()
    w2.moveHook = (d) => { if (d.deploymentId === 'STAFF') d.entryPoints = [{ entryPointType: 'EXECUTION_API' }] }
    gs.runSisterDeploy_()
    eq(/STAFF is no longer a WEB_APP/.test(w2.rows().filter((x) => x[2] === 'readback')[0][4]), true)
  })

  // Live, twice: "[TS-SIS-33] MISMATCH: <deployment> runs v127, not v128" right after a PUT that answered 200, while the
  // deployment WAS on v128 (Google's reads lag). A mismatch is read again after 2 s, 4 s, 8 s before it is one.
  function laggingReads(w, id, stale) {
    // `stale` reads of deployment `id` after its move answer the version it had before (a stale copy, as Google did)
    let left = 0, before = 0
    w.moveHook = (d) => { if (d.deploymentId === id) { left = stale; before = before || 40 } }
    w.depGetHook = (d) => {
      if (d.deploymentId !== id || left <= 0) return null
      left--
      return Object.assign({}, d, { deploymentConfig: Object.assign({}, d.deploymentConfig, { versionNumber: before }) })
    }
  }
  function withSleeps(fn) {
    const waits = []
    const prev = gs.__setFn('sisterSleep_', (ms) => { waits.push(ms) })
    try { return [fn(), waits] } finally { gs.__setFn('sisterSleep_', prev) }
  }
  // ── per-deployment access (10 Dec incident: both Scheduler web apps moved to one version, so the API
  // web app ran with the staff access and anonymous calls — the sheet's ONEMAP_ADDR, the TikTok OAuth
  // redirect — got 401) ──
  const MANI = (access, extra) => JSON.stringify(Object.assign({ timeZone: 'Asia/Singapore', webapp: { executeAs: 'USER_DEPLOYING', access } }, extra || {}))
  const withManifest = (files, src) => editFile(files, 'appsscript', src)
  const webOf = (files) => JSON.parse(files.filter((f) => f.name === 'appsscript')[0].source).webapp
  // The incident state: both web apps on v40, whose manifest says the staff access.
  function accessWorld(o = {}) {
    const w = sisterWorld(o)
    w.files = withManifest(w.files, MANI('ANYONE'))
    w.versionFiles[40] = withManifest(w.versionFiles[40], MANI('ANYONE'))
    return w
  }
  const SPLIT = { STAFF: 'ANYONE', API: 'ANYONE_ANONYMOUS' }

  check('sister access: two web apps with different sealed access end on two versions, each with its own access', () => {
    const w = accessWorld({ sealAccess: SPLIT })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, r.moved], ['applied', 52, 2])
    eq([versionOf(w, 'API'), versionOf(w, 'STAFF')], [51, 52], 'API first (the one that needs fixing), staff last')
    eq(webOf(w.versionFiles[51]), { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' }, 'executeAs kept from the version it ran')
    eq(webOf(w.versionFiles[52]), { executeAs: 'USER_DEPLOYING', access: 'ANYONE' })
    eq(webOf(w.files), { executeAs: 'USER_DEPLOYING', access: 'ANYONE' }, 'the editor is left with the staff section')
    eq(JSON.parse(w.files.filter((f) => f.name === 'appsscript')[0].source).timeZone, 'Asia/Singapore', 'every other manifest key kept')
    for (const v of [51, 52]) {
      eq(w.versionFiles[v].filter((f) => f.name === 'Code')[0].source, newFiles[0].source, 'both versions hold the new code')
    }
    eq([w.versionDescs[51], w.versionDescs[52]], ['sister-deploy abc1234 2026-12-09 access ANYONE_ANONYMOUS', 'sister-deploy abc1234 2026-12-09 access ANYONE'])
    eq(w.puts.length, 2, 'the files with the API section, then the staff section')
    eq(w.deps.filter((d) => d.deploymentId === 'EXEC')[0].deploymentConfig.versionNumber, 3, 'not a web app: untouched')
    eq(w.rows().map((x) => [x[2], x[5]]), [['content', 'ok'], ['version', 'ok'], ['moved', 'ok'], ['content', 'ok'], ['version', 'ok'],
      ['moved', 'ok'], ['deploy', 'ok'], ['readback', 'ok']])
    eq(/saved Code, PageJtCreate, PageJtWatch \(new\); appsscript.json webapp set to access ANYONE_ANONYMOUS for API/.test(w.rows()[0][4]), true, w.rows()[0][4])
    eq(/version 51 made with access ANYONE_ANONYMOUS; moving API \(1 of the 2 sealed/.test(w.rows()[1][4]), true, w.rows()[1][4])
    eq(/appsscript.json webapp set to access ANYONE for STAFF/.test(w.rows()[3][4]), true, w.rows()[3][4])
    eq(/STAFF v40->v52 \(2 of 2\)/.test(w.rows()[5][4]), true, w.rows()[5][4])
    const rb = w.rows()[7][4]
    eq(/confirmed: 3 files hash as published, 2 web-app deployments on v52, v51 with their \/exec URLs unchanged/.test(rb), true, rb)
    eq(/STAFF access ANYONE on v52, API access ANYONE_ANONYMOUS on v51/.test(rb), true, rb)
    eq(sched(w).deployments, { STAFF: 52, API: 51 })
    eq([sched(w).version, sched(w).done, sched(w).inflight, sched(w).pending], [52, DONE(w), null, null])
    noKeyAnywhere(w, KEY_HEX)
    eq(gs.runSisterDeploy_().status, 'current')
    // done not recorded: found already live on its two versions, nothing written again
    setState((s) => { delete s.projects[SCHED] })
    const n = w.writes().length
    const again = gs.runSisterDeploy_()
    eq([again.status, again.version, again.moved, w.writes().length], ['applied', 52, 0, n])
    eq(/already live: every sealed web-app deployment runs STAFF v52, API v51/.test(w.rows().slice(-1)[0][4]), true, w.rows().slice(-1)[0][4])
    eq(sched(w).deployments, { STAFF: 52, API: 51 })
  })

  check('sister access: a preview names each web app\'s access and what it runs now', () => {
    const w = accessWorld({ sealAccess: SPLIT, mode: 'preview' })
    eq(gs.runSisterDeploy_().status, 'previewed')
    const row = w.rows()[0][4]
    eq(/Access each would run with: STAFF ANYONE \(sealed\), API ANYONE_ANONYMOUS \(sealed; v40 has ANYONE\) \(an apply makes 2 versions, one per access\)/.test(row), true, row)
    eq(w.writes().length, 0)
  })

  check('sister access: a blob without access keeps each web app\'s current access (fixed by hand: API on its own version)', () => {
    const w = accessWorld()
    // Brien's hand fix: Manage deployments > API > new version, access Anyone; the editor kept that section.
    w.versionFiles[45] = withManifest(projectFiles(), MANI('ANYONE_ANONYMOUS'))
    w.versions = 50
    w.deps.filter((d) => d.deploymentId === 'API')[0].deploymentConfig.versionNumber = 45
    w.files = withManifest(w.files, MANI('ANYONE_ANONYMOUS'))
    const r = gs.runSisterDeploy_()
    eq(r.status, 'applied', 'no TS-SIS-26: versions differing only in their webapp section are the same code')
    eq([versionOf(w, 'API'), versionOf(w, 'STAFF')], [51, 52])
    eq([webOf(w.versionFiles[51]).access, webOf(w.versionFiles[52]).access], ['ANYONE_ANONYMOUS', 'ANYONE'])
    eq(webOf(w.files).access, 'ANYONE')
    eq(sched(w).deployments, { STAFF: 52, API: 51 })
    eq(/STAFF access ANYONE on v52, API access ANYONE_ANONYMOUS on v51/.test(w.rows().filter((x) => x[2] === 'readback')[0][4]), true)
    // and the old one-version incident state without access sealed stays one version, as it is
    const w2 = accessWorld()
    eq(gs.runSisterDeploy_().version, 51)
    eq([versionOf(w2, 'STAFF'), versionOf(w2, 'API'), w2.versions], [51, 51, 51])
    eq(w2.puts[0].filter((f) => f.name === 'appsscript')[0].source, MANI('ANYONE'), 'appsscript.json byte for byte')
  })

  check('sister access: the read-back fails (TS-SIS-33) when a version does not carry the access it should', () => {
    const w = accessWorld({ sealAccess: SPLIT })
    // Google keeps the staff manifest on the API's version.
    w.moveHook = (d, w) => { if (d.deploymentId === 'API') w.versionFiles[d.deploymentConfig.versionNumber] = withManifest(w.versionFiles[d.deploymentConfig.versionNumber], MANI('ANYONE')) }
    const r = gs.runSisterDeploy_()
    eq(r.status, 'applied', 'every move landed: a read-back mismatch is reported, never undone')
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq(rb[5], 'error')
    eq(/TS-SIS-33.*MISMATCH: API runs v51 with access ANYONE, not ANYONE_ANONYMOUS/.test(rb[4]), true, rb[4])
    eq(/STAFF access ANYONE on v52/.test(rb[4]), true, rb[4])
  })

  check('sister access: a bad sealed access (unknown value, unsealed id, not a map) is refused (TS-SIS-37) before any write', () => {
    for (const bad of [{ API: 'PUBLIC' }, { OTHER: 'ANYONE' }, ['ANYONE'], 'ANYONE']) {
      const w = accessWorld({ sealAccess: bad })
      const r = gs.runSisterDeploy_()
      eq(r.code, 'TS-SIS-37', JSON.stringify(bad))
      eq(w.api().length, 0, 'refused before the project is read')
    }
  })

  check('sister access: an unreadable appsscript.json with two accesses to set is refused (TS-SIS-38), nothing written', () => {
    const w = accessWorld({ sealAccess: SPLIT })
    w.files = withManifest(w.files, '{ not json')
    w.versionFiles[40] = withManifest(w.versionFiles[40], '{ not json')
    const r = gs.runSisterDeploy_()
    eq(r.code, 'TS-SIS-38')
    eq(w.writes().length, 0)
    eq(sched(w).inflight || null, null)
  })

  check('sister access: one web app (the AWB Generator\'s shape) is one version with appsscript.json as it was', () => {
    const w = accessWorld({ sealIds: ['STAFF'], sealCount: 1, entry: { deployments: 1, deploymentIds: ['STAFF'] } })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, r.moved, w.versions], ['applied', 51, 1, 51])
    eq(w.puts.length, 1)
    eq(w.puts[0].filter((f) => f.name === 'appsscript')[0].source, MANI('ANYONE'), 'byte for byte')
    eq([versionOf(w, 'STAFF'), versionOf(w, 'API')], [51, 40], 'the unsealed one is left as it is')
    eq(w.rows().map((x) => x[2]), ['content', 'version', 'moved', 'deploy', 'readback'])
    eq(/\(every other file, and appsscript.json, as it was\)/.test(w.rows()[0][4]), true, w.rows()[0][4])
    eq(/confirmed: .*1 web-app deployments on v51 .*STAFF access ANYONE on v51/.test(w.rows()[4][4]), true, w.rows()[4][4])
    eq(sched(w).deployments, { STAFF: 51 })
  })

  check('sister access: the editor\'s webapp changed to an access no web app runs is still an undeployed edit (TS-SIS-26)', () => {
    const w = accessWorld({ sealAccess: SPLIT })
    w.files = withManifest(w.files, MANI('DOMAIN'))
    eq(gs.runSisterDeploy_().code, 'TS-SIS-26')
    eq(w.writes().length, 0)
    eq(/appsscript \(webapp access DOMAIN, which no sealed web app runs or is to run\)/.test(w.rows().filter((x) => x[2] === 'refused')[0][4]), true)
  })

  check('sister access: a failure on the second version puts BOTH back (versions, files, appsscript.json); the retry reuses both versions', () => {
    let failMove = true
    const w = accessWorld({ sealAccess: SPLIT, fail: (key) => failMove && key === 'put /deployments/STAFF' })
    const before = JSON.parse(JSON.stringify(w.files))
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    eq([versionOf(w, 'API'), versionOf(w, 'STAFF')], [40, 40], 'the API put back on v40')
    eq(w.files.map((f) => [f.name, f.source]), before.map((f) => [f.name, f.source]), 'the editor as it was, appsscript.json included')
    const undo = w.rows().filter((x) => x[2] === 'undo')[0][4]
    eq(/moved before the failure: API v40->v51 \| found: .*API found on v51, put back on v40.* \| versions 51, 52 kept for the retry/.test(undo), true, undo)
    eq(sched(w).inflight, null)
    eq(sched(w).pending, { key: DONE(w), version: 52, versions: [51, 52], deployments: { API: 51, STAFF: 52 } })
    failMove = false
    setState((s) => { s.projects[SCHED].failedAt -= gs.SISTER_RETRY_MS + 1 })
    const r = gs.runSisterDeploy_()
    eq([r.status, r.version, w.versions], ['applied', 52, 52], 'no third version')
    eq([versionOf(w, 'API'), versionOf(w, 'STAFF')], [51, 52])
    eq(w.rows().filter((x) => x[2] === 'version').slice(-2).map((x) => /checked and reused/.test(x[4])), [true, true])
  })

  check('sister access: a failure on the FIRST move puts appsscript.json back too (the editor held the API section)', () => {
    const w = accessWorld({ sealAccess: SPLIT, fail: (key) => key === 'put /deployments/API' })
    const before = JSON.parse(JSON.stringify(w.files))
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    eq(w.files.map((f) => [f.name, f.source]), before.map((f) => [f.name, f.source]))
    const undo = w.rows().filter((x) => x[2] === 'undo')[0][4]
    eq(/Code, PageJtCreate, PageJtWatch, appsscript put back as this run found them \| version 51 kept/.test(undo), true, undo)
    eq([versionOf(w, 'API'), versionOf(w, 'STAFF'), sched(w).inflight], [40, 40, null])
  })

  check('sister access: a run cut off after its last move is recorded as finished with each web app on its own version', () => {
    let snap = null
    const w = accessWorld({ sealAccess: SPLIT })
    // Cut off right after STAFF (the last) moved: the state as it was then, the project as it is.
    w.moveHook = (d) => { if (d.deploymentId === 'STAFF' && !snap) snap = authState.props[gs.SISTER_STATE_KEY] }
    gs.runSisterDeploy_()
    authState.props[gs.SISTER_STATE_KEY] = snap
    setState((st) => { st.busyUntil = 0; st.projects[SCHED].done = 'another blob' })
    // the blob is no longer due (another one published): converge, not carry forward
    w.manifest = { format: 'sister-deploy-v1', projects: [] }
    const before = w.writes().length
    gs.runSisterDeploy_()
    const row = w.rows().filter((x) => x[2] === 'converge').slice(-1)[0]
    eq(row && /had finished: every web-app deployment runs (STAFF v52, API v51|API v51, STAFF v52)\. Recorded as done/.test(row[4]), true, row && row[4])
    eq([sched(w).deployments, sched(w).inflight, w.writes().length], [{ STAFF: 52, API: 51 }, null, before])
  })

  check('sister access: a run cut off between its two versions is put back (each web app on what it ran)', () => {
    let snap = null
    const w = accessWorld({ sealAccess: SPLIT })
    w.moveHook = (d, w) => { if (d.deploymentId === 'API' && !snap) snap = { state: authState.props[gs.SISTER_STATE_KEY], files: JSON.parse(JSON.stringify(w.files)), deps: JSON.parse(JSON.stringify(w.deps)) } }
    gs.runSisterDeploy_()
    authState.props[gs.SISTER_STATE_KEY] = snap.state
    w.files = snap.files; w.deps.splice(0, w.deps.length, ...snap.deps)
    setState((st) => { st.busyUntil = 0; st.projects[SCHED].done = 'another blob' })
    w.manifest = { format: 'sister-deploy-v1', projects: [] }
    gs.runSisterDeploy_()
    eq([versionOf(w, 'API'), versionOf(w, 'STAFF')], [40, 40])
    eq(webOf(w.files).access, 'ANYONE', 'the editor\'s webapp back as it was')
    eq(w.files.filter((f) => f.name === 'Code')[0].source, projectFiles()[1].source)
    eq(sched(w).inflight, null)
  })

  check('sister access: the hourly drift check holds each web app to the version recorded for IT', () => {
    const w = accessWorld({ sealAccess: SPLIT })
    eq(gs.runSisterDeploy_().status, 'applied')
    const n = w.rows().length
    // API moved by hand onto the staff version (the incident again): drift, by name
    w.deps.filter((d) => d.deploymentId === 'API')[0].deploymentConfig.versionNumber = 52
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    gs.runSisterDeploy_()
    const rows = w.rows().slice(n)
    eq(rows.map((x) => [x[2], x[5]]), [['drift', 'warn']])
    eq(/applied build abc1234 2026-12-09 \(STAFF v52, API v51\): deployment API moved by hand: v51 -> v52/.test(rows[0][4]), true, rows[0][4])
    w.deps.filter((d) => d.deploymentId === 'API')[0].deploymentConfig.versionNumber = 51
    setState((s) => { s.projects[SCHED].driftCheckedAt -= gs.SISTER_DRIFT_EVERY_MS })
    gs.runSisterDeploy_()
    eq(w.rows().slice(-1).map((x) => [x[2], x[5]]), [['drift', 'ok']])
  })

  // ── review: anonymous access works only as "Execute as: Me" (USER_DEPLOYING); the repo does not record what
  // the staff web app runs as, and the API's other webapp keys come from the version it runs (the staff one) ──
  const MANI_AS = (executeAs, access) => JSON.stringify({ timeZone: 'Asia/Singapore', webapp: { executeAs, access } })
  function accessAsWorld(o = {}) {
    const w = sisterWorld(o)
    w.files = withManifest(w.files, MANI_AS('USER_ACCESSING', 'ANYONE'))
    w.versionFiles[40] = withManifest(w.versionFiles[40], MANI_AS('USER_ACCESSING', 'ANYONE'))
    return w
  }

  check('sister access: the staff web app runs as the user: the API version is still USER_DEPLOYING with ANYONE_ANONYMOUS', () => {
    const w = accessAsWorld({ sealAccess: SPLIT })
    const r = gs.runSisterDeploy_()
    eq([r.status, versionOf(w, 'API'), versionOf(w, 'STAFF')], ['applied', 51, 52])
    eq(webOf(w.versionFiles[51]), { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' }, 'forced: anonymous needs Execute as: Me')
    eq(webOf(w.versionFiles[52]), { executeAs: 'USER_ACCESSING', access: 'ANYONE' }, 'the staff web app keeps what it runs as')
    eq(webOf(w.files), { executeAs: 'USER_ACCESSING', access: 'ANYONE' }, 'the editor left with the staff section')
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq(rb[5], 'ok', rb[4])
    eq(/STAFF access ANYONE on v52, API access ANYONE_ANONYMOUS on v51/.test(rb[4]), true, rb[4])
    // done not recorded: found already live (the forced section is what it should carry), nothing written again
    setState((s) => { delete s.projects[SCHED] })
    const n = w.writes().length
    eq([gs.runSisterDeploy_().moved, w.writes().length], [0, n])
    // the preview says so
    const wp = accessAsWorld({ sealAccess: SPLIT, mode: 'preview' })
    gs.runSisterDeploy_()
    const row = wp.rows()[0][4]
    eq(/API ANYONE_ANONYMOUS \(sealed; v40 has ANYONE; executeAs USER_DEPLOYING, not USER_ACCESSING as the version it runs\)/.test(row), true, row)
    eq(/STAFF ANYONE \(sealed\)/.test(row), true, row)
  })

  check('sister access: the read-back fails (TS-SIS-33) when the anonymous version does not run as USER_DEPLOYING', () => {
    const w = accessAsWorld({ sealAccess: SPLIT })
    // Google keeps the staff executeAs on the API's version: the access reads right, the web app still 401s.
    w.moveHook = (d, w) => {
      if (d.deploymentId === 'API') w.versionFiles[d.deploymentConfig.versionNumber] = withManifest(w.versionFiles[d.deploymentConfig.versionNumber], MANI_AS('USER_ACCESSING', 'ANYONE_ANONYMOUS'))
    }
    eq(gs.runSisterDeploy_().status, 'applied')
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq(rb[5], 'error')
    eq(/TS-SIS-33.*MISMATCH: API runs v51 as USER_ACCESSING, not USER_DEPLOYING/.test(rb[4]), true, rb[4])
    eq(/confirmed/.test(rb[4]), false)
  })

  check('sister access: an anonymous version with USER_ACCESSING is a read-back error even with no access sealed', () => {
    const w = sisterWorld()
    w.files = withManifest(w.files, MANI_AS('USER_ACCESSING', 'ANYONE_ANONYMOUS'))
    w.versionFiles[40] = withManifest(w.versionFiles[40], MANI_AS('USER_ACCESSING', 'ANYONE_ANONYMOUS'))
    eq(gs.runSisterDeploy_().status, 'applied')
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq(rb[5], 'error')
    eq(/STAFF runs v51 with access ANYONE_ANONYMOUS with executeAs USER_ACCESSING, not USER_DEPLOYING \(anonymous calls get 401\)/.test(rb[4]), true, rb[4])
  })

  // The hand-fix state: staff on v40 (ANYONE), API on v45 (ANYONE_ANONYMOUS), the editor holding the API's section.
  function handFixWorld(editorManifest) {
    const w = accessWorld({ sealAccess: SPLIT })
    w.versionFiles[45] = withManifest(projectFiles(), MANI('ANYONE_ANONYMOUS'))
    w.versions = 50
    w.deps.filter((d) => d.deploymentId === 'API')[0].deploymentConfig.versionNumber = 45
    w.files = withManifest(w.files, editorManifest || MANI('ANYONE_ANONYMOUS'))
    return w
  }
  // The deployments as they were when the STAFF move was sent but had not landed (the hook runs after it lands).
  const unmoved = (deps) => JSON.parse(JSON.stringify(deps)).map((d) => {
    if (d.deploymentId === 'STAFF') d.deploymentConfig.versionNumber = 40
    return d
  })
  // Cut off at the STAFF move (the last step): the editor then holds the staff section, which v40 carries too.
  function cutOffAtStaffMove(w) {
    let snap = null
    w.moveHook = (d, ww) => { if (d.deploymentId === 'STAFF' && !snap) snap = { state: authState.props[gs.SISTER_STATE_KEY], files: JSON.parse(JSON.stringify(ww.files)), deps: unmoved(ww.deps) } }
    gs.runSisterDeploy_()
    w.moveHook = null
    authState.props[gs.SISTER_STATE_KEY] = snap.state
    w.files = snap.files; w.deps.splice(0, w.deps.length, ...snap.deps)
    setState((st) => { st.busyUntil = 0; st.projects[SCHED].done = 'another blob' })
    w.manifest = { format: 'sister-deploy-v1', projects: [] }
    gs.runSisterDeploy_()
    return w.rows().filter((x) => x[2] === 'converge').slice(-1)[0]
  }

  check('sister access: a cut-off run put back by a later tick restores the editor\'s OWN appsscript.json, not inf.base\'s', () => {
    const w = handFixWorld()
    const before = w.files.filter((f) => f.name === 'appsscript')[0].source
    const row = cutOffAtStaffMove(w)
    eq([versionOf(w, 'STAFF'), versionOf(w, 'API')], [40, 45], 'each back on its own version')
    eq(w.files.filter((f) => f.name === 'appsscript')[0].source, before, 'byte for byte the editor\'s (the API section), not v40\'s staff one')
    eq(w.files.filter((f) => f.name === 'Code')[0].source, projectFiles()[1].source)
    eq(sched(w).inflight, null)
    eq(/appsscript put back as in v40 \(appsscript.json as the editor had it, from v45\)/.test(row[4]), true, row[4])
  })

  check('sister access: an editor manifest no version holds byte for byte gets back its own webapp section on v40\'s manifest', () => {
    // same keys and section as v45, other formatting: no hash match, so the section is put on inf.base's manifest
    const w = handFixWorld(JSON.stringify(JSON.parse(MANI('ANYONE_ANONYMOUS')), null, 2))
    const row = cutOffAtStaffMove(w)
    eq(webOf(w.files), { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' }, 'the editor\'s webapp section, not the staff one')
    eq(JSON.parse(w.files.filter((f) => f.name === 'appsscript')[0].source).timeZone, 'Asia/Singapore')
    eq(/appsscript.json from v40 with the editor's webapp access ANYONE_ANONYMOUS/.test(row[4]), true, row[4])
    // a record made before the section was kept: inf.base's manifest, as before
    const w2 = handFixWorld(JSON.stringify(JSON.parse(MANI('ANYONE_ANONYMOUS')), null, 2))
    let snap = null
    w2.moveHook = (d, ww) => { if (d.deploymentId === 'STAFF' && !snap) snap = { state: authState.props[gs.SISTER_STATE_KEY], files: JSON.parse(JSON.stringify(ww.files)), deps: unmoved(ww.deps) } }
    gs.runSisterDeploy_()
    w2.moveHook = null
    authState.props[gs.SISTER_STATE_KEY] = snap.state
    w2.files = snap.files; w2.deps.splice(0, w2.deps.length, ...snap.deps)
    setState((st) => { st.busyUntil = 0; st.projects[SCHED].done = 'another blob'; delete st.projects[SCHED].inflight.originalWebapp })
    w2.manifest = { format: 'sister-deploy-v1', projects: [] }
    gs.runSisterDeploy_()
    eq(webOf(w2.files).access, 'ANYONE', 'old record: as in v40')
    eq(sched(w2).inflight, null)
  })

  check('sister read-back: a lagging read is read again — "confirmed (after N re-reads)", not TS-SIS-33', () => {
    const w = sisterWorld()
    laggingReads(w, 'STAFF', 2)
    const [r, waits] = withSleeps(() => gs.runSisterDeploy_())
    eq(r.status, 'applied')
    eq(waits, [2000, 4000], 'waited 2 s, then 4 s, then it matched')
    const rb = w.rows().filter((x) => x[2] === 'readback')
    eq(rb.length, 1)
    eq(rb[0][5], 'ok', rb[0][4])
    eq(/^Scheduler .*confirmed \(after 2 re-reads\): 3 files hash as published, 2 web-app deployments on v51 with their \/exec URLs unchanged \(Google lagged: STAFF read v40 first, v51 after 2 re-reads\)/.test(rb[0][4]), true, rb[0][4])
    eq(/TS-SIS-33|MISMATCH/.test(rb[0][4]), false)
    eq(w.state().projects[SCHED].done, DONE(w))
    // one lagging read: "after 1 re-read"
    const w1 = sisterWorld()
    laggingReads(w1, 'API', 1)
    const [, waits1] = withSleeps(() => gs.runSisterDeploy_())
    eq(waits1, [2000])
    eq(/confirmed \(after 1 re-read\): .*API read v40 first, v51 after 1 re-read\)/.test(w1.rows().filter((x) => x[2] === 'readback')[0][4]), true)
    // no lag: no wait, the row as before
    const w0 = sisterWorld()
    const [, waits0] = withSleeps(() => gs.runSisterDeploy_())
    eq(waits0, [])
    eq(/^Scheduler .*: confirmed: 3 files/.test(w0.rows().filter((x) => x[2] === 'readback')[0][4]), true, w0.rows().filter((x) => x[2] === 'readback')[0][4])
  })

  check('sister read-back: still on the old version after every re-read is a genuine TS-SIS-33 error', () => {
    const w = sisterWorld()
    laggingReads(w, 'STAFF', 99)
    const [r, waits] = withSleeps(() => gs.runSisterDeploy_())
    eq(r.status, 'applied', 'every deployment moved: a read-back trouble is reported, not a failed deploy')
    eq(waits, [2000, 4000, 8000])
    const rb = w.rows().filter((x) => x[2] === 'readback')[0]
    eq(rb[5], 'error')
    eq(/\[TS-SIS-33\] .*MISMATCH: STAFF runs v40, not v51 \(read 4 times over 14 s\)/.test(rb[4]), true, rb[4])
    eq(/API runs/.test(rb[4]), false, 'API is on v51')
  })

  check('sister read-back: the re-reads stay inside the time guard', () => {
    // The clock jumps to `left` ms before the guard the moment the read-back phase starts; each wait moves it by its
    // length plus 5 s (the read itself).
    function lateRun(left, stale) {
      const w = sisterWorld()
      laggingReads(w, 'STAFF', stale)
      const realNow = Date.now, plain = authState.props
      let jump = 0, shift = 0, t0 = 0
      authState.props = new Proxy(plain, { set(t, k, v) {
        t[k] = v
        if (!jump && k === gs.SISTER_STATE_KEY) { const run = JSON.parse(v).run; if (run && run.phase === 'readback') jump = gs.SISTER_STOP_BY_MS - left - (realNow() - t0) }
        return true
      } })
      Date.now = () => realNow() + jump + shift
      const prev = gs.__setFn('sisterSleep_', (ms) => { shift += ms + 5000 })
      let r
      try { t0 = realNow(); r = gs.runSisterDeploy_(t0) } finally { authState.props = plain; Date.now = realNow; gs.__setFn('sisterSleep_', prev) }
      eq(jump > 0, true, 'the clock jumped at the read-back')
      return { w, r, shift, row: w.rows().filter((x) => x[2] === 'readback')[0][4] }
    }
    // 15 s left: no room for a wait and the rows after it — one read, and the row says why
    const a = lateRun(15000, 1)
    eq([a.r.status, a.shift], ['applied', 0])
    eq(/\[TS-SIS-33\] .*STAFF runs v40, not v51 \(not read again: out of time\)/.test(a.row), true, a.row)
    // 30 s left: the 2 s wait fits (2 + 20 spare); after it (7 s gone) the 4 s one does not
    const b = lateRun(30000, 2)
    eq([b.r.status, b.shift], ['applied', 7000])
    eq(/STAFF runs v40, not v51 \(read 2 times over 2 s\)/.test(b.row), true, b.row)
    // plenty of time: all it needs
    const c = lateRun(200000, 2)
    eq(c.shift, 2000 + 4000 + 10000)
    eq(/confirmed \(after 2 re-reads\)/.test(c.row), true, c.row)
  })

  check('sister #9: while a cut-off run is being put back, no other blob is applied to that project', () => {
    let stuck = true
    const w = sisterWorld({ fail: (key, w) => (key === 'put /deployments/API') || (stuck && key === 'put /deployments/STAFF' && versionOf(w, 'STAFF') === 51) })
    gs.runSisterDeploy_()
    eq(!!sched(w).inflight, true)
    gs.runSisterDeploy_() // put back fails again (STAFF stuck): restoreAt stamped
    const n = w.writes().length
    w.manifest = { format: 'sister-deploy-v1', projects: [Object.assign({}, w.entry, { build: 'other', blobSha256: 'f'.repeat(64) })] }
    eq(gs.runSisterDeploy_().status, 'current', 'waits for the put-back instead')
    eq(w.writes().length, n)
  })

  // ── third review: a run cut off, carried forward, and failing then ends where sister-deploy started ──
  const liveOf = (w) => ['STAFF', 'API'].map((id) => versionOf(w, id))
  const codeIn = (files) => files.filter((f) => f.name === 'Code')[0].source
  // A world whose faults can be changed between ticks (w.fault), cut off right before `at` on tick 1.
  function cutOffThen(at, o2) {
    let snap = null
    const w = sisterWorld(Object.assign({ fail: (key, ww) => (ww.fault ? ww.fault(key, ww) : false) }, o2 || {}))
    if (o2 && o2.v39) w.versionFiles[39] = o2.v39
    w.fault = (key, ww) => {
      if (key === at && !snap) { snap = { state: authState.props[gs.SISTER_STATE_KEY], files: JSON.parse(JSON.stringify(ww.files)), deps: JSON.parse(JSON.stringify(ww.deps)), rows: ww.logRows.length }; return true }
      return false
    }
    gs.runSisterDeploy_()
    authState.props[gs.SISTER_STATE_KEY] = snap.state
    setState((st) => { st.busyUntil = 0 })
    w.files = snap.files; w.deps.splice(0, w.deps.length, ...snap.deps); w.logRows.length = snap.rows
    w.fault = null
    return w
  }

  check('sister #7b: killed after the first move, the carried-forward run fails the second: both web apps back on their pre-run versions, the editor too', () => {
    const w = cutOffThen('put /deployments/API', { deps: [dep('STAFF', 40), dep('API', 39)], v39: projectFiles() })
    eq(liveOf(w), [51, 39], 'the cut-off: STAFF moved, API not')
    eq(sched(w).inflight.deployed, { STAFF: 40, API: 39 })
    let seen = null
    w.fault = (key) => { if (key === 'put /deployments/API' && !seen) { seen = sched(w).inflight; return true } return false }
    const r = gs.runSisterDeploy_()
    eq(r.code, 'TS-SIS-24')
    eq(seen.deployed, { STAFF: 40, API: 39 }, 'the carried-forward run kept the record of what was live before sister-deploy')
    eq(liveOf(w), [40, 39], 'every web app back where it was before sister-deploy touched it')
    eq(codeIn(w.files), projectFiles()[1].source, 'the editor holds the pre-run code again (as in v40)')
    eq(sched(w).inflight, null, 'all back: cleared')
    const undo = w.rows().filter((x) => x[2] === 'undo').slice(-1)[0][4]
    eq(/STAFF found on v51, put back on v40; API on v39 \(as it was\); Code, PageJtCreate, PageJtWatch put back as in v40/.test(undo), true, undo)
    eq(/moved before the failure: STAFF v40->v51 \(by the cut-off run\) \|/.test(undo), true, undo)
    eq(w.rows().some((x) => x[2] === 'converge' && /carrying forward a run of this blob that was cut off.*STAFF v40, API v39/.test(x[4])), true)
  })

  check('sister #7b: killed after the content PUT, the carried-forward run fails POST /versions: the editor is put back (triggers run the live code)', () => {
    const w = cutOffThen('post /versions')
    eq(codeIn(w.files), newFiles[0].source, 'the cut-off: the editor holds the new files')
    w.fault = (key) => key === 'post /versions'
    eq(gs.runSisterDeploy_().code, 'TS-SIS-23')
    eq(w.files.map((f) => [f.name, f.source]), projectFiles().map((f) => [f.name, f.source]), 'HEAD equals the live v40 again')
    eq(liveOf(w), [40, 40])
    eq(sched(w).inflight, null)
    eq(/Code, PageJtCreate, PageJtWatch put back as in v40/.test(w.rows().filter((x) => x[2] === 'undo').slice(-1)[0][4]), true)
    // the retry after the back-off applies, and is not mistaken for a hand edit (TS-SIS-28)
    w.fault = null
    setState((st) => { st.projects[SCHED].failedAt -= gs.SISTER_RETRY_MS + 1 })
    const r = gs.runSisterDeploy_()
    eq([r.status, liveOf(w)], ['applied', [51, 51]])
    eq(w.rows().some((x) => /TS-SIS-28/.test(x[4])), false)
  })

  check('sister #7b: a carried-forward run whose put-back of the editor fails keeps the record; the next tick restores it', () => {
    const w = cutOffThen('post /versions')
    let restoreFails = true
    w.fault = (key) => key === 'post /versions' || (restoreFails && key === 'put /content')
    gs.runSisterDeploy_()
    eq(codeIn(w.files), newFiles[0].source, 'not put back yet')
    eq(!!sched(w).inflight, true, 'still in flight while the editor holds this run\'s code')
    eq(/NOT everything is back/.test(w.rows().filter((x) => x[2] === 'undo').slice(-1)[0][4]), true)
    restoreFails = false
    const r = gs.runSisterDeploy_()
    eq([r.status, r.direction, r.complete], ['converged', 'back', true])
    eq(w.files.map((f) => f.source), projectFiles().map((f) => f.source))
    eq(sched(w).inflight, null)
  })

  check('sister #7b: a first run whose own put-back of the editor fails is not cleared either', () => {
    let restoreFails = true
    let puts = 0
    const w = sisterWorld({ fail: (key) => key === 'post /versions' || (key === 'put /content' && ++puts === 2 && restoreFails) })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-23')
    eq(!!sched(w).inflight, true)
    restoreFails = false
    eq(gs.runSisterDeploy_().status, 'converged')
    eq(w.files.map((f) => f.source), projectFiles().map((f) => f.source))
  })

  check('sister #7b: the failure is in the Log before the undo starts, so a run cut off inside the undo still says why', () => {
    let rowsAtUndo = null
    const w = sisterWorld({ fail: (key, ww) => {
      if (key === 'put /deployments/API') return true
      if (key === 'put /deployments/STAFF' && versionOf(ww, 'STAFF') === 51 && !rowsAtUndo) rowsAtUndo = ww.rows().map((x) => [x[2], x[5], x[4]])
      return false
    } })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-24')
    const failed = rowsAtUndo.filter((x) => x[0] === 'failed')
    eq(failed.length, 1, 'already logged when the undo moves STAFF back')
    eq([failed[0][1], /\[TS-SIS-24\] Could not move web-app deployment API.*undoing: putting back what was live before this blob \(STAFF v40, API v40\)/.test(failed[0][2])], ['error', true], failed[0][2])
    eq(w.rows().map((x) => x[2]).slice(-3), ['failed', 'undo', 'refused'])
  })

  check('sister #1b: web apps on different versions are refused with what is really wrong (not "undeployed edits") and how to clear it', () => {
    const v39 = editFile(projectFiles(), 'TikTokSync', 'function sync() { /* older */ }')
    const w = sisterWorld({ deps: [dep('STAFF', 40), dep('API', 39)] })
    w.versionFiles[39] = v39
    eq(gs.runSisterDeploy_().code, 'TS-SIS-26')
    eq(w.writes().length, 0)
    const row = w.rows().filter((x) => x[2] === 'refused')[0][4]
    eq(/run different versions: STAFF \(desc STAFF\) runs v40, API \(desc API\) runs v39\. v39 differs from v40 in TikTokSync/.test(row), true, row)
    eq(/the editor matches v40, so nothing is undeployed/.test(row), true)
    eq(/Manage deployments/.test(row), true)
    eq(/holds changes that are not deployed/.test(row), false)
    const wp = sisterWorld({ mode: 'preview', deps: [dep('STAFF', 40), dep('API', 39)] })
    wp.versionFiles[39] = v39
    gs.runSisterDeploy_()
    eq(/An apply would REFUSE: TS-SIS-26: The web-app deployments run different versions/.test(wp.rows()[0][4]), true, wp.rows()[0][4])
    // with API moved onto v40 by hand it goes ahead
    sisterWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
  })

  check('sister #1b: an editor matching no deployed version still says it holds undeployed changes', () => {
    const w = sisterWorld({ deps: [dep('STAFF', 40), dep('API', 39)] })
    w.versionFiles[39] = projectFiles()
    w.files = editFile(w.files, 'TikTokSync', 'function sync() { BROKEN( }')
    eq(gs.runSisterDeploy_().code, 'TS-SIS-26')
    const row = w.rows().filter((x) => x[2] === 'refused')[0][4]
    eq(/holds changes that are not deployed.*version 40: TikTokSync; version 39: TikTokSync/.test(row), true, row)
    eq(/different versions/.test(row), false)
  })

  check('sister #3/#13: the recovery and branch docs say what the code does', () => {
    const doc = fs.readFileSync(path.join(DIR, 'AUTO-DEPLOY.md'), 'utf8')
    const src = fs.readFileSync(path.join(DIR, 'Sister.gs'), 'utf8')
    for (const want of ['--branch factory-awb', 'once PR #1', 'Fingerprint:', 'STALE', 'TS-SIS-27', 'TS-SIS-26', 'TS-SIS-28', 'waiting', 'drift']) {
      if (doc.indexOf(want) < 0) throw new Error('AUTO-DEPLOY.md lacks ' + want)
    }
    const t01 = src.slice(src.indexOf("fail_('TS-SIS-01'"), src.indexOf("fail_('TS-SIS-01'") + 900)
    for (const want of ['delete that property by hand', 'NEW Drive file', 'STALE', 'fingerprint', 'TS-SIS-27']) {
      if (t01.indexOf(want) < 0) throw new Error('TS-SIS-01 text lacks ' + want)
    }
  })

  // ── 10 Dec: the first real 1 MB preview went silent (killed by the six-minute limit in the keystream) ──
  const L = (name) => gs.__lookup(name)
  const realNow = Date.now
  const bigFiles = (kb) => [{ name: 'Code', type: 'SERVER_JS', source: ('function big() { return "café ✓"; }\r\n').repeat(Math.ceil(kb * 1024 / 38)) },
    { name: 'PageJtCreate', type: 'HTML', source: '<p>new create</p>' }]
  // Jump the clock the moment a phase marker for `phase` is saved to the state (as the run would see time pass in it).
  function jumpAtPhase(phase, ms) {
    const plain = authState.props
    let jumped = false
    authState.props = new Proxy(plain, { set(t, k, v) {
      t[k] = v
      if (!jumped && k === gs.SISTER_STATE_KEY) {
        const run = JSON.parse(v).run
        if (run && run.phase === phase) { jumped = true; Date.now = () => realNow() + ms }
      }
      return true
    } })
    return () => { authState.props = plain; Date.now = realNow; return jumped }
  }

  check('sister speed: the pure-JS HMAC-SHA256 is node\'s, byte for byte, at every padding edge and for a long key', () => {
    const mk = L('sisterHmacKey_'), mac = L('sisterHmac_')
    for (const keyLen of [0, 1, 32, 64, 65, 200]) {
      const k = crypto.randomBytes(keyLen)
      const st = mk(new Uint8Array(k))
      for (const n of [0, 1, 20, 31, 32, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 4097]) {
        const m = crypto.randomBytes(n)
        eq(Buffer.from(mac(st, new Uint8Array(m))).toString('hex'), hmac(k, m).toString('hex'), keyLen + '/' + n)
      }
    }
    // signed bytes (Utilities' shape) for the key and a sub-range of a bigger buffer
    const k = crypto.randomBytes(32), m = crypto.randomBytes(300)
    const signed = Array.from(k).map((b) => (b > 127 ? b - 256 : b))
    eq(Buffer.from(mac(mk(signed), new Uint8Array(m), 7, 250)).toString('hex'), hmac(k, m.subarray(7, 250)).toString('hex'))
  })

  check('sister speed: the keystream is HMAC(Kenc, nonce | uint32be(i)) for whole and partial blocks; the guard runs every 1024 blocks', () => {
    const kenc = crypto.randomBytes(32), nonce = crypto.randomBytes(16)
    for (const n of [0, 1, 31, 32, 33, 64, 1000, 32 * 1024 + 5]) {
      const ct = crypto.randomBytes(n + 9)
      const out = new Uint8Array(n)
      let checks = 0
      L('sisterKeystreamXor_')(L('sisterHmacKey_')(new Uint8Array(kenc)), new Uint8Array(nonce), new Uint8Array(ct), 4, 4 + n, out, () => checks++)
      const want = Buffer.alloc(n)
      for (let i = 0, b = 0; i < n; i += 32, b++) {
        const c = Buffer.alloc(4); c.writeUInt32BE(b)
        const ks = hmac(kenc, Buffer.concat([nonce, c]))
        for (let j = 0; j < 32 && i + j < n; j++) want[i + j] = ct[4 + i + j] ^ ks[j]
      }
      eq(Buffer.from(out).toString('hex'), want.toString('hex'), String(n))
      eq(checks, Math.max(0, Math.floor((Math.ceil(n / 32) - 1) / 1024)), 'checks at ' + n)
    }
  })

  check('sister speed: base64 straight to bytes (whitespace skipped, strict), UTF-8 back to text exactly as Buffer does', () => {
    const b64 = L('sisterBase64Bytes_'), utf8 = L('sisterUtf8_')
    for (const n of [0, 1, 2, 3, 4, 5, 100, 1001]) {
      const b = crypto.randomBytes(n)
      eq(Buffer.from(b64(b.toString('base64').replace(/(.{7})/g, '$1\r\n '))).toString('hex'), b.toString('hex'), String(n))
    }
    for (const bad of ['QUJD!', 'QQ==QQ', 'Q', 'QUJD====', 'QUJé']) {
      let err = null
      try { gs.sisterOpen_(key(), bad) } catch (e) { err = e }
      eq(err && err.code, 'TS-SIS-03', bad)
    }
    const text = 'a\r\nb café ✓ 送货 😀 \u0000 end' + 'x'.repeat(40000) + '😀'
    eq(utf8(new Uint8Array(Buffer.from(text, 'utf8'))), text)
    for (const raw of [[0xff], [0xc3], [0xe2, 0x9c], [0xed, 0xa0, 0x80], [0xc0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0x61, 0x80, 0x62],
      [0xe0, 0x80, 0x80], [0xf0, 0x80, 0x80, 0x80], [0xe2, 0x41], [0xf0, 0x9f, 0x98], [0xf5, 0x80]]) {
      eq(utf8(new Uint8Array(raw)), Buffer.from(raw).toString('utf8'), JSON.stringify(raw))
    }
  })

  check('sister speed: no Utilities call per block, no getContent() byte array, no base64Decode array on the hot path', () => {
    const src = fs.readFileSync(path.join(DIR, 'Sister.gs'), 'utf8')
    const open = src.slice(src.indexOf('function sisterOpen_'), src.indexOf('// ── the manifest'))
    for (const bad of ['Utilities.', 'hmac_(', 'newBlob', 'base64Decode', '.concat(']) {
      if (open.indexOf(bad) >= 0) throw new Error('sisterOpen_ uses ' + bad)
    }
    const files = src.slice(src.indexOf('function sisterVerifiedFiles_'), src.indexOf('function sisterApi_'))
    if (files.indexOf('getContent()') >= 0) throw new Error('the blob is hashed through getContent()')
    if (files.indexOf('textSha256_(body) !== p.blobSha256') < 0) throw new Error('the blob text is not hashed with computeDigest(text, UTF_8)')
  })

  check('sister speed: the preview counts file sizes in pure JS (no Blob.getBytes() byte array), byte-exact with Buffer', () => {
    const src = fs.readFileSync(path.join(DIR, 'Sister.gs'), 'utf8')
    const fn = src.slice(src.indexOf('function bytesOfText_'), src.indexOf('function sisterFilesText_'))
    for (const bad of ['Utilities.', 'newBlob', 'getBytes']) {
      if (fn.indexOf(bad) >= 0) throw new Error('bytesOfText_ uses ' + bad)
    }
    const prev = src.slice(src.indexOf('function sisterPreview_'), src.indexOf('function sisterPreview_') + 3000)
    if (/newBlob|getBytes/.test(prev)) throw new Error('sisterPreview_ builds a byte array')
    for (const t of ['', 'abc', 'café', '✓ 送货', '😀x😀', '\ud800', 'a\udc00b', '\ud83d', '\u0000\u007f\u0080\u07ff\u0800\uffff',
      'function f() { return "café ✓ 送货 😀"; }\r\n'.repeat(5000)]) {
      eq(L('bytesOfText_')(t), Buffer.byteLength(t, 'utf8'), JSON.stringify(t.slice(0, 20)))
    }
    eq(L('bytesOfText_')(null), 4)
    const big = 'x'.repeat(400000) + '送'.repeat(300000)
    const t0 = process.hrtime.bigint()
    eq(L('bytesOfText_')(big), 1300000)
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    if (ms > 500) throw new Error('bytesOfText_ on 700k chars took ' + ms.toFixed(0) + ' ms')
  })

  check('sister speed: a 1 MB blob verifies and decrypts in node well inside the budget, and under 3 s with --jitless', () => {
    const big = JSON.stringify({ s: 'function f() { return "café ✓ 送货"; }\r\n'.repeat(26000) })
    const enc = seal(KEY_HEX, big)
    const t = process.hrtime.bigint()
    eq(gs.sisterOpen_(key(), enc), big)
    const ms = Number(process.hrtime.bigint() - t) / 1e6
    if (ms > 1500) throw new Error('1 MB took ' + ms.toFixed(0) + ' ms in node (JIT)')
    const out = require('child_process').execFileSync(process.execPath, ['--jitless', path.join(__dirname, 'sister-bench.cjs'), String(1024 * 1024)],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const r = JSON.parse(out.trim().split('\n').pop())
    eq([r.bytes, r.jitless], [1048576, true])
    if (r.ms >= 3000) throw new Error('1 MB took ' + r.ms + ' ms --jitless: ' + out)
    console.log('         ' + Buffer.byteLength(big) + ' bytes in ' + ms.toFixed(0) + ' ms (JIT); 1 MB --jitless ' + r.ms + ' ms ' + r.phases)
  })

  check('sister visibility: a claimed run logs a start row, saves every phase while it holds the claim, and times them in the row', () => {
    const w = sisterWorld({ mode: 'preview' })
    const seen = []
    const real = gs.__getUrlFetch().fetch
    gs.__setUrlFetch({ fetch: (url, opt) => { const r = w.state().run; seen.push([r && r.phase, w.state().busyUntil > Date.now()]); return real(url, opt) } })
    eq(gs.runSisterDeploy_(Date.now() - 12000).status, 'previewed')
    const start = w.allRows().filter((x) => x[2] === 'start')
    eq(start.length, 1)
    eq(/Scheduler \(1xXu1aHk…\) build abc1234 2026-12-09: preview of scheduler\.enc, claimed 1[12] s into the tick\./.test(start[0][4]), true, start[0][4])
    eq(w.allRows()[0][2], 'start', 'first')
    // the blob fetch ran in phase 'fetch', the reads in 'content' / 'deployments', all while the claim was held
    eq(seen.filter((x) => x[0]).map((x) => x.join(':')), ['fetch:true', 'content:true', 'deployments:true', 'deployments:true'])
    const run = w.state().run
    eq([run.phase, run.outcome, run.mode, run.blob, run.name], ['done', 'previewed', 'preview', 'scheduler.enc', 'Scheduler'])
    const names = run.phases.split(', ').map((x) => x.split(' ')[0])
    for (const want of ['repo', 'fetch', 'sha', 'base64', 'mac', 'keystream', 'parse', 'filehash', 'content', 'deployments', 'assess']) {
      if (names.indexOf(want) < 0) throw new Error('no phase ' + want + ' in ' + run.phases)
    }
    eq(run.ms >= 12000, true)
    eq(/\[timings: repo \d+ ms, fetch \d+ ms, sha \d+ ms, base64 \d+ ms, mac \d+ ms, keystream \d+ ms, parse \d+ ms, filehash \d+ ms, content \d+ ms, deployments \d+ ms, assess \d+ ms; 1[23]\.\d s since the tick started\]$/.test(w.rows()[0][4]), true, w.rows()[0][4])
    eq(w.state().busyUntil, 0)
  })

  check('sister visibility: applied and failed rows carry the timings too', () => {
    const w = sisterWorld()
    eq(gs.runSisterDeploy_().status, 'applied')
    eq(/confirmed: .*\[timings: .*keystream \d+ ms.*move \d+ ms.*readback \d+ ms; \d+\.\d s since the tick started\]$/.test(w.rows().slice(-1)[0][4]), true, w.rows().slice(-1)[0][4])
    const good = blobFor({}); const raw = Buffer.from(good.replace(/\s+/g, ''), 'base64'); raw[60] ^= 4
    const w2 = sisterWorld({ enc: raw.toString('base64') })
    eq(gs.runSisterDeploy_().code, 'TS-SIS-04')
    eq(/FAILED.*TS-SIS-04.*\[timings: .*mac \d+ ms; /.test(w2.rows()[0][4]), true, w2.rows()[0][4])
    eq(w2.state().run.outcome, 'failed')
  })

  check('sister visibility: a run Apps Script killed mid-phase is reported by the next run: last phase, when, how far in', () => {
    // The state as a killed run leaves it: snapshot taken INSIDE the run (phase 'content', claim held), never finished.
    const w = sisterWorld({ mode: 'preview' })
    let snap = null
    const real = gs.__getUrlFetch().fetch
    gs.__setUrlFetch({ fetch: (url, opt) => { if (!snap && /\/content$/.test(url)) snap = authState.props[gs.SISTER_STATE_KEY]; return real(url, opt) } })
    gs.runSisterDeploy_(Date.now() - 200000)
    gs.__setUrlFetch({ fetch: real })
    const killed = JSON.parse(snap)
    eq([killed.run.phase, killed.busyUntil > Date.now()], ['content', true])
    // its claim still holds: one busy row, then quiet
    authState.props[gs.SISTER_STATE_KEY] = snap
    w.logRows.length = 0
    eq(gs.runSisterDeploy_().status, 'busy')
    eq(gs.runSisterDeploy_().status, 'busy')
    eq(w.allRows().map((x) => [x[2], x[5]]), [['busy', 'warn']])
    eq(/another run holds the claim until .*Scheduler preview, started .*phase content at 20\d s/.test(w.allRows()[0][4]), true, w.allRows()[0][4])
    // the claim lapses (seven minutes): the next run says where the killed one stopped, then does its work
    setState((s) => { s.busyUntil = Date.now() - 1 })
    eq(gs.runSisterDeploy_().status, 'previewed')
    const err = w.allRows().filter((x) => x[2] === 'error')
    eq(err.length, 1)
    eq(/^\[TS-SIS-36\] previous run started \d{4}-\d\d-\d\dT[\d:.]+Z \(Scheduler preview scheduler\.enc\) never finished; last phase content after 20\d s \(likely killed by the 6-min limit\)\. Phases done: repo \d+ ms, .*keystream \d+ ms/.test(err[0][4]), true, err[0][4])
    eq(err[0][5], 'error')
    eq(w.allRows().map((x) => x[2]), ['busy', 'error', 'start', 'preview'])
    eq(/never finished/.test(w.state().lastError), true)
    // and not again: that run finished
    setState((s) => { s.projects[SCHED].done = '' })
    gs.runSisterDeploy_()
    eq(w.allRows().filter((x) => x[2] === 'error').length, 1)
  })

  check('sister visibility: a new stuck claim gets its own busy row; a claim released normally is no killed run', () => {
    const w = sisterWorld({ mode: 'preview' })
    setState((s) => { s.busyUntil = Date.now() + 60000; s.run = { name: 'Scheduler', mode: 'preview', phase: 'mac', ms: 5000, startedAt: Date.now() } })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    setState((s) => { s.busyUntil = Date.now() + 90000 })
    gs.runSisterDeploy_()
    eq(w.allRows().map((x) => x[2]), ['busy', 'busy'])
    setState((s) => { s.busyUntil = 0; s.run.phase = 'done' })
    eq(gs.runSisterDeploy_().status, 'previewed')
    eq(w.allRows().filter((x) => x[2] === 'error').length, 0)
  })

  check('sister time guard: out of time in the keystream: TS-SIS-36 row, claim released, NOT the hour back-off; next tick goes ahead', () => {
    const files = bigFiles(80)
    const w = sisterWorld({ mode: 'preview', files })
    const undo = jumpAtPhase('keystream', gs.SISTER_STOP_BY_MS + 1000)
    let r
    try { r = gs.runSisterDeploy_() } finally { eq(undo(), true, 'the clock jumped in the keystream') }
    eq([r.status, r.code, r.phase], ['timeout', 'TS-SIS-36', 'keystream'])
    eq(w.api().length, 0, 'nothing read from the project')
    const row = w.rows().filter((x) => x[2] === 'timeout')[0]
    eq(/^Scheduler .*: \[TS-SIS-36\] out of time in phase keystream after 27\d s .*tried again next tick\. \(1 in a row; .*\[timings: .*mac \d+ ms, keystream \d+ ms; /.test(row[4]), true, row[4])
    eq(row[5], 'error')
    eq([sched(w).failed, sched(w).timeoutCount, w.state().busyUntil, w.state().run.phase, w.state().run.outcome], [undefined, 1, 0, 'done', 'timeout'])
    eq(/TS-SIS-36/.test(sched(w).lastError), true)
    eq(gs.runSisterDeploy_().status, 'previewed', 'the very next tick, not an hour later')
    eq(sched(w).timeoutCount, 0)
  })

  check('sister time guard: between phases and before each write: a tick already 4.5 min in stops at once; a late write is undone', () => {
    const src = fs.readFileSync(path.join(DIR, 'Sister.gs'), 'utf8')
    eq(/var SISTER_STOP_BY_MS = 4\.5 \* 60 \* 1000;/.test(src), true)
    const w = sisterWorld()
    const r = gs.runSisterDeploy_(Date.now() - gs.SISTER_STOP_BY_MS - 1000)
    eq([r.status, r.code, r.phase], ['timeout', 'TS-SIS-36', 'repo'])
    eq(w.calls.filter((c) => c.url === gs.SISTER_BLOB_BASE + 'scheduler.enc').length, 0)
    // past the content PUT, the clock runs out before the version: nothing more is written, the PUT is undone
    let jumped = false
    const w2 = sisterWorld({ fail: (k) => {
      if (k === 'put /content' && !jumped) { jumped = true; Date.now = () => realNow() + gs.SISTER_STOP_BY_MS + 1000 }
      return false
    } })
    let r2
    try { r2 = gs.runSisterDeploy_() } finally { Date.now = realNow }
    eq([r2.status, r2.phase], ['timeout', 'version'])
    eq(w2.writes().filter((c) => c.method === 'post').length, 0, 'no version made')
    eq(w2.writes().filter((c) => /\/deployments\//.test(c.url)).length, 0, 'nothing moved')
    eq(w2.puts.length, 2, 'the PUT, and the undo putting the files back')
    eq(w2.files.map((f) => f.source), projectFiles().map((f) => f.source))
    eq([sched(w2).inflight, sched(w2).failed, w2.state().busyUntil], [null, undefined, 0])
    eq(w2.rows().map((x) => x[2]), ['content', 'failed', 'undo', 'timeout'])
    eq(gs.runSisterDeploy_().status, 'applied')
  })

  check('sister time guard: the same blob out of time SISTER_MAX_TIMEOUTS runs in a row becomes a refusal with the back-off', () => {
    const w = sisterWorld()
    const late = () => Date.now() - gs.SISTER_STOP_BY_MS - 1000
    for (let i = 1; i < gs.SISTER_MAX_TIMEOUTS; i++) eq(gs.runSisterDeploy_(late()).status, 'timeout', String(i))
    const r = gs.runSisterDeploy_(late())
    eq([r.status, r.code], ['failed', 'TS-SIS-36'])
    eq(sched(w).failed, DONE(w))
    eq(gs.runSisterDeploy_().status, 'current', 'backing off')
  })

  check('sister visibility: retries are never silent for long: the CDN and manifest waits repeat hourly, the repository check logs hourly', () => {
    const w = sisterWorld()
    w.blobHook = () => [200, 'x' + w.enc]
    gs.runSisterDeploy_()
    setState((s) => { s.projects[SCHED].retrySince -= gs.SISTER_WAIT_WARN_MS + 1000 })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.rows().length, 1)
    setState((s) => { s.projects[SCHED].retryWarned -= gs.SISTER_QUIET_LOG_MS })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w.rows().map((x) => x[2]), ['waiting', 'waiting'])
    eq(w.allRows().filter((x) => x[2] === 'start').length, 1, 'start once an hour while it retries, not every tick')
    // the manifest
    const w2 = sisterWorld()
    w2.manifestHook = () => [502, 'bad gateway']
    gs.runSisterDeploy_()
    setState((s) => { s.manifestRetrySince -= gs.SISTER_WAIT_WARN_MS + 1000 })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    setState((s) => { s.manifestRetryWarned -= gs.SISTER_QUIET_LOG_MS })
    gs.runSisterDeploy_()
    eq(w2.rows().map((x) => x[2]), ['waiting', 'waiting'])
    // the repository check (it was silent): a row at once, then at most hourly
    const w3 = sisterWorld({ mode: 'preview' })
    authState.props.AUTO_DEPLOY = JSON.stringify({ repoCheckedAt: 0 })
    const real = gs.__getUrlFetch().fetch
    gs.__setUrlFetch({ fetch: (url, opt) => (url === gs.DEPLOY_REPO_API_URL ? { getResponseCode: () => 503, getContentText: () => 'busy' } : real(url, opt)) })
    eq(gs.runSisterDeploy_().status, 'retry')
    eq(gs.runSisterDeploy_().status, 'retry')
    eq(w3.rows().map((x) => [x[2], x[5]]), [['waiting', 'warn']])
    eq(/repository check.*TS-DEP-19.*HTTP 503.*at most hourly/.test(w3.rows()[0][4]), true, w3.rows()[0][4])
    setState((s) => { s.repoRetryLoggedAt -= gs.SISTER_QUIET_LOG_MS })
    gs.runSisterDeploy_()
    eq(w3.rows().length, 2)
    gs.__setUrlFetch({ fetch: real })
  })

  check('sister visibility: DEPLOY.json answering 404 after a manifest was seen is a row at most hourly; never seen: quiet', () => {
    const w = sisterWorld({ mode: 'preview' })
    eq(gs.runSisterDeploy_().status, 'previewed')
    eq(w.state().manifestSeenAt > 0, true)
    w.manifest = null
    eq(gs.runSisterDeploy_().status, 'none')
    eq(gs.runSisterDeploy_().status, 'none')
    eq(w.rows().filter((x) => x[2] === 'none').map((x) => x[5]), ['warn'])
    eq(/DEPLOY\.json answered 404 on main/.test(w.rows().slice(-1)[0][4]), true)
    setState((s) => { s.noneLoggedAt -= gs.SISTER_QUIET_LOG_MS })
    gs.runSisterDeploy_()
    eq(w.rows().filter((x) => x[2] === 'none').length, 2)
    const w2 = sisterWorld({ manifest: null })
    gs.runSisterDeploy_(); gs.runSisterDeploy_()
    eq(w2.rows().length, 0)
  })

  check('sister visibility: autoDeployTick logs a runSisterDeploy_ that throws; deployStatus_ has a sister block without the key', () => {
    const src = fs.readFileSync(path.join(DIR, 'AutoDeploy.gs'), 'utf8')
    const body = src.slice(src.indexOf('function autoDeployTick'), src.indexOf('function runningBuild_'))
    if (!/result\.sister = \{ status: 'error' \};\s*\/\/[^\n]*\n\s*try \{\s*logEvent_\('sister-deploy', 'error'/.test(body)) throw new Error(body)
    const w = sisterWorld()
    setState((s) => { s.projects = { [SCHED]: { failed: 'x|apply|y', failCount: 2, lastError: '[TS-SIS-04] bad', failedAt: Date.now() } } })
    gs.runSisterDeploy_()
    const st = gs.deployStatus_().sister
    eq([st.run.project, st.run.mode, st.run.phase, st.run.outcome, st.busy_until], ['Scheduler', 'apply', 'done', 'applied', ''])
    eq(/keystream \d+ ms/.test(st.run.phases), true)
    eq([st.projects.Scheduler.done, st.projects.Scheduler.failed, st.projects.Scheduler.version], [DONE(w), '', 51])
    eq(typeof st.projects.Scheduler.done_at, 'string')
    eq(JSON.stringify(gs.deployStatus_()).indexOf(KEY_HEX), -1, 'never the key')
    setState((s) => { s.busyUntil = Date.now() + 60000; s.run.phase = 'keystream' })
    eq([!!gs.deployStatus_().sister.busy_until, gs.deployStatus_().sister.run.phase], [true, 'keystream'])
  })

  gs.__setSheetImpl(savedSheetSister)
  gs.__setUrlFetch(savedFetchSister)
  gs.__setScriptApp(savedScriptAppSister)
  delete authState.props[gs.SISTER_KEY_PROP]
  delete authState.props[gs.SISTER_STATE_KEY]
  delete authState.props.AUTO_DEPLOY
  gs.__setDriveApp({})
}

// ── Factory trips: per-trip letter maps, factory locked to listing id (9 Dec) ─
//
// docs/factory-trips.md. The letter is read once, through the trip running
// when the app first meets the listing, and locked onto the listing id. These
// cases are the spec's list (section 7.2 "Tests"), against a fake "J&T AWB —
// Data" spreadsheet. Made-up listing ids; no customer data.
{
  console.log('\nfactory trips')
  const L = (name) => gs.__lookup(name)
  const SSA = gs.__spreadsheetApp
  const savedSheetFt = gs.__getSheetImpl()
  const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'factory-lock-fixture.json'), 'utf8'))
  const H = L('FT_HEADERS')
  const KEYS = L('FT_KEYS')

  // A spreadsheet as far as this code touches it: values by row, appendRow,
  // developer metadata, and a record of every write.
  const blank = (v) => v === undefined || v === null || String(v) === ''
  // `strict`: a tab has 1000 rows until grown, setValues past them throws, and
  // a digits-only string written where the column is not plain text becomes a
  // number (what Sheets does to a 19-digit id).
  const makeSS = (tabs, strict = false) => {
    const st = { tabs: {}, meta: {}, appends: [], writes: [], opened: 0, max: {}, fmt: {} }
    Object.keys(tabs).forEach((n) => { st.tabs[n] = tabs[n].map((r) => r.slice()) })
    const maxOf = (n) => (st.max[n] === undefined ? (st.max[n] = Math.max(1000, st.tabs[n].length)) : st.max[n])
    const isText = (n, row, col) => (st.fmt[n] || []).some(([c, r1, r2]) => c === col && row >= r1 && row <= r2)
    // A leading apostrophe is Sheets' "this is text" mark: kept as text, never returned.
    const coerce = (n, row, col, v) => (typeof v === 'string' && v[0] === "'" ? v.slice(1)
      : strict && typeof v === 'string' && /^\d{12,}$/.test(v) && !isText(n, row, col) ? Number(v) : v)
    const lastRow = (n) => { const t = st.tabs[n]; let k = t.length; while (k > 0 && (t[k - 1] || []).every(blank)) k--; return k }
    const lastCol = (n) => Math.max(0, ...st.tabs[n].map((r) => { let k = (r || []).length; while (k > 0 && blank(r[k - 1])) k--; return k }))
    const sheet = (n) => ({
      getName: () => n,
      getLastRow: () => lastRow(n),
      getLastColumn: () => lastCol(n),
      getMaxRows: () => maxOf(n),
      insertRowsAfter: (after, k) => { maxOf(n); st.max[n] += k },
      getDataRange: () => ({ getValues: () => {
        const lr = Math.max(lastRow(n), 1), lc = Math.max(lastCol(n), 1)
        return st.tabs[n].slice(0, lr).concat([]).map((r) => Array.from({ length: lc }, (_, i) => (r && r[i] !== undefined ? r[i] : '')))
          .concat(Array.from({ length: Math.max(0, lr - st.tabs[n].length) }, () => Array.from({ length: lc }, () => '')))
      } }),
      getRange: (r, c, nr = 1, nc = 1) => ({
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
          const row = st.tabs[n][r - 1 + i] || []; const v = row[c - 1 + j]; return v === undefined ? '' : v
        })),
        setValues: (v) => {
          if (v.length !== nr || v.some((x) => x.length !== nc)) throw new Error('setValues shape ' + n)
          if (strict && r + nr - 1 > maxOf(n)) throw new Error('Range out of bounds (' + n + ' row ' + (r + nr - 1) + ' > ' + maxOf(n) + ')')
          st.writes.push([n, r, c, nr, nc])
          for (let i = 0; i < nr; i++) {
            while (st.tabs[n].length < r + i) st.tabs[n].push([])
            const row = st.tabs[n][r - 1 + i]
            for (let j = 0; j < nc; j++) row[c - 1 + j] = coerce(n, r + i, c + j, v[i][j])
          }
        },
        setNumberFormat: (f) => { if (f === '@') for (let j = 0; j < nc; j++) (st.fmt[n] = st.fmt[n] || []).push([c + j, r, r + nr - 1]) },
        setFontWeight: () => {},
      }),
      appendRow: (row) => {
        const at = lastRow(n) + 1
        if (at > maxOf(n)) st.max[n] = at
        st.appends.push([n, row.slice()])
        st.tabs[n][at - 1] = row.map((v, j) => coerce(n, at, j + 1, v))
      },
      setFrozenRows: () => {},
      getDeveloperMetadata: () => (st.meta[n] || []).map((m) => ({ getKey: () => m.k, getValue: () => m.v, setValue: (v) => { m.v = v } })),
      addDeveloperMetadata: (k, v) => { (st.meta[n] = st.meta[n] || []).push({ k, v }) },
    })
    st.ss = { getSheetByName: (n) => (st.tabs[n] ? sheet(n) : null), insertSheet: (n) => { st.tabs[n] = [[]]; return sheet(n) } }
    st.sheet = sheet
    st.rows = (n) => { const t = st.tabs[n]; const head = t[0]; return t.slice(1, lastRow(n)).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]]))) }
    return st
  }
  const tab = (name, objs) => [H[name].slice()].concat(objs.map((o) => KEYS[name].map((k) => (o[k] === undefined ? (k === 'active' ? 'Yes' : '') : o[k] === false ? 'No' : o[k] === true ? 'Yes' : o[k]))))
  const truthTabs = (f) => ({
    'Factory list': tab('Factory list', f.factories),
    Trips: tab('Trips', f.trips),
    'Trip letters': tab('Trip letters', f.letters),
    'Listing factory': tab('Listing factory', f.ledger),
  })
  const LEGACY = (rows) => [['Prefix', 'Factory', 'Listing IDs', 'Pickup profile', 'Active', 'Notes']].concat(rows.map((r) => [r[0], r[1], r[2] || '', r[3] || '', r[4] === undefined ? 'Yes' : r[4], '']))

  // The data spreadsheet's Log, Listings and Order Items.
  let logRows = []
  let listings = []
  let items = []
  let skus = []
  const fakeData = () => gs.__setSheetImpl((name) => {
    if (name === 'Log') return { appendRow: (r) => logRows.push(r), getLastRow: () => logRows.length + 1 }
    const src = name === 'Listings' ? listings : name === 'Order Items' ? items : name === 'SKUs' ? skus : []
    const rows = src.map((r) => gs.__realHeaders[name].map((h) => (r[h] === undefined ? '' : r[h])))
    return { getLastRow: () => rows.length + 1, getRange: (r, c, nr) => ({ getValues: () => rows.slice(0, nr) }), appendRow: () => {} }
  })
  let world
  const open = (st) => { world = st; SSA.openById = () => { st.opened++; return st.ss } }
  const reset = () => {
    gs.__setFn('FT_MEMO_', null)
    gs.__resetFactoryMemo()
    CACHE.store = {}
    logRows = []
    listings = []
    items = []
    skus = []
    gs.invalidateRead_()
    lockState.refused = false
    fakeData()
  }
  const ix = (f) => L('ftIndex_')(L('ftTruthFrom_')(Object.fromEntries(Object.entries(truthTabs(f)).map(([k, v]) => [k, L('ftParseTab_')(k, v)]))))
  const ledgerRows = () => world.rows('Listing factory')
  const logged = (action) => logRows.filter((r) => r[2] === action)

  // ── the one rule, on the shared fixture ──────────────────────────────
  FIX.cases.forEach((c) => {
    check('effective lock (fixture): ' + c.why, () => {
      const i = ix(FIX)
      const r = L('ftResolve_')(i, c.listing_id, { current: c.title })
      eq([r.state, r.factory_id, r.trip_id, r.via], [c.state, c.factory_id, c.trip_id, c.via])
      if ('reason' in c) eq(r.unassigned_reason, c.reason)
      if ('conflict' in c) eq(r.conflict && { letter: r.conflict.letter, says_factory_id: r.conflict.says_factory_id }, c.conflict)
    })
  })

  check('effectiveLock_ over a whole ledger: first auto wins, last manual wins, a pin is not a lock', () => {
    const led = FIX.ledger
    eq(gs.__lookup('effectiveLock_')(led, '9000000000000000001').row.factory_id, 'F001')
    eq(gs.__lookup('effectiveLock_')(led, '9000000000000000002').row.note, 'moved again')
    eq(gs.__lookup('effectiveLock_')(led, '9000000000000000003').state, 'pinned')
    eq(gs.__lookup('effectiveLock_')(led, '1').state, 'unlocked')
  })

  // ── lock paths (3.1), pure ────────────────────────────────────────────
  check('lock paths: no letter writes nothing; a letter not in the map pins; a pinned listing locks once its trip gets the letter', () => {
    const f = JSON.parse(JSON.stringify(FIX))
    const i = ix(f)
    const decide = L('ftDecide_')
    eq(decide(i, '8000000000000000001', 'Bowl', 'added', 'B').outcome, 'no_letter')
    const pin = decide(i, '8000000000000000002', '(Q) CHINA vase', 'added', 'B')
    eq([pin.outcome, pin.row.factory_id, pin.row.trip_id, pin.row.source], ['pinned', '', 'T002', 'pin'])
    eq(decide(i, '8000000000000000003', '(B) CHINA cup', 'orders', 'B').row.factory_id, 'F011', 'active trip China: B = Lotus Weave')
    eq(decide(i, '9000000000000000001', '(B) x', 'orders', 'B').outcome, 'already', 'a lock is never touched by these paths')
    eq(decide(i, '9000000000000000003', '(Z) INDIA', 'orders', 'B').outcome, 'waiting', 'pinned to India, which has no Z yet')
    f.letters.push({ trip_id: 'T001', letter: 'Z', factory_id: 'F003' })
    const later = decide(ix(f), '9000000000000000003', '(Z) INDIA', 'orders', 'B')
    eq([later.outcome, later.row.factory_id, later.row.trip_id], ['locked', 'F003', 'T001'], 'locked through its PIN trip, not the active one')
    const noTrip = JSON.parse(JSON.stringify(FIX)); noTrip.trips.forEach((t) => { t.status = 'Closed' })
    eq(decide(ix(noTrip), '8000000000000000004', '(A) x', 'added', 'B').outcome, 'no_active_trip')
  })

  check('conflict: only through the lock\'s own trip map; a letter not on it is no conflict; manual never', () => {
    const i = ix(FIX)
    eq(L('ftResolve_')(i, '9000000000000000001', { current: '(G) renamed' }).conflict.says_factory_id, 'F003', 'India G = Arawali')
    eq(L('ftResolve_')(i, '9000000000000000001', { current: '(Q) renamed' }).conflict, null)
    eq(L('ftResolve_')(i, '9000000000000000001', { current: 'no letter now' }).conflict, null)
    eq(L('ftResolve_')(i, '9000000000000000002', { current: '(A) x' }).conflict, null)
  })

  // ── the view (section 5) ──────────────────────────────────────────────
  const INDIA = () => ({
    factories: [
      { factory_id: 'F001', name: 'Malani', pickup: 'Malani Jodhpur' },
      { factory_id: 'F002', name: 'Samarth', pickup: '' },
      { factory_id: 'F003', name: 'Arawali', pickup: 'Arawali Pickup' },
      { factory_id: 'F004', name: 'Jade Kiln', pickup: '' },
    ],
    trips: [{ trip_id: 'T001', name: 'India Dec 2026', status: 'Active', activated_at: '2026-12-01T00:00:00.000Z' },
      { trip_id: 'T002', name: 'China Dec 2026', status: 'Draft' }],
    letters: [
      { trip_id: 'T001', letter: 'A', factory_id: 'F001' }, { trip_id: 'T001', letter: 'AA', factory_id: 'F001' },
      { trip_id: 'T001', letter: 'B', factory_id: 'F002' }, { trip_id: 'T001', letter: 'E', factory_id: 'F003' },
      { trip_id: 'T001', letter: 'G', factory_id: 'F003' }, { trip_id: 'T002', letter: 'A', factory_id: 'F004' },
    ],
    ledger: [
      { listing_id: '7000000000000000001', factory_id: 'F001', trip_id: 'T001', letter: 'A', source: 'migration' },
      { listing_id: '7000000000000000002', factory_id: 'F003', trip_id: 'T001', letter: 'G', source: 'migration' },
      { listing_id: '7000000000000000003', factory_id: 'F003', trip_id: 'T001', letter: 'E', source: 'orders' },
      { listing_id: '7000000000000000004', factory_id: '', trip_id: 'T001', letter: 'Q', source: 'pin' },
    ],
  })

  check('view: the active trip\'s letters, every locked id on its factory\'s FIRST row only, unresolved pins on an Unassigned row', () => {
    const rows = L('ftViewRows_')(ix(INDIA()))
    eq(rows.map((r) => [r[0], r[1], r[2], r[4]]), [
      ['A', 'Malani', '7000000000000000001', 'Yes'], ['AA', 'Malani', '', 'Yes'], ['B', 'Samarth', '', 'Yes'],
      ['E', 'Arawali', '7000000000000000002, 7000000000000000003', 'Yes'], ['G', 'Arawali', '', 'Yes'],
      ['', 'Unassigned', '7000000000000000004', 'Yes'],
    ])
    eq(/check in TikShop/.test(rows[5][5]), true)
    eq(rows[0][3], 'Malani Jodhpur')
    eq(/^Trip India Dec 2026 · kept by TikShop/.test(rows[0][5]), true, rows[0][5])
  })

  check('view: China active keeps India\'s locked ids on letterless rows, so tonight\'s AWB Generator stays right', () => {
    const f = INDIA()
    f.trips[0].status = 'Closed'; f.trips[1].status = 'Active'
    const i = ix(f)
    const rows = L('ftViewRows_')(i)
    eq(rows.map((r) => [r[0], r[1], r[2]]), [
      ['A', 'Jade Kiln', ''],
      ['', 'Malani', '7000000000000000001'],
      ['', 'Arawali', '7000000000000000002, 7000000000000000003'],
      ['', 'Unassigned', '7000000000000000004'],
    ])
    eq(/^Locked listings only \(not on trip China Dec 2026\)/.test(rows[1][5]), true)
    // The old reader, exactly as tonight's tools run it, on this view:
    const index = gs.factoryIndex_(gs.factoryRowsFromValues_([gs.FACTORIES_HEADERS].concat(rows)).rows)
    eq(gs.resolveFactory_('7000000000000000001', ['(A) INDIA Live Stream'], index).factory, 'Malani', 'India (A) stays Malani')
    eq(gs.resolveFactory_('7000000000000000099', ['(A) CHINA Live Stream'], index).factory, 'Jade Kiln', 'a new China (A) is Jade Kiln')
    eq(L('ftVerifyView_')(i, rows, [
      { listing_id: '7000000000000000001', title: '(A) INDIA Live Stream' }, { listing_id: '7000000000000000002', title: '(G) INDIA' },
      { listing_id: '7000000000000000003', title: '(E) INDIA' }, { listing_id: '7000000000000000004', title: '(Q) INDIA pinned' },
      { listing_id: '7000000000000000099', title: '(A) CHINA new' }]), [])
  })

  check('view: ids past 49,000 characters go on continuation rows, and the old reader still finds every one', () => {
    const f = INDIA()
    const ids = []
    for (let k = 0; k < 2600; k++) ids.push(String(7100000000000000000n + BigInt(k)))
    ids.forEach((id) => f.ledger.push({ listing_id: id, factory_id: 'F002', trip_id: 'T001', letter: 'B', source: 'migration' }))
    const i = ix(f)
    const rows = L('ftViewRows_')(i)
    const sam = rows.filter((r) => r[1] === 'Samarth')
    eq(sam.length, 2, 'one letter row and one continuation row')
    eq([sam[1][0], sam[1][5]], ['', 'continued'])
    eq(sam.every((r) => r[2].length <= L('FT_CELL_MAX')), true)
    eq(L('ftVerifyView_')(i, rows, ids), [])
  })

  // ── regeneration, and foreign edits (5.2, 5.3) ───────────────────────
  check('regenerate: one setValues over the six columns, extra columns untouched, fingerprint stored as developer metadata', () => {
    reset()
    const st = makeSS(Object.assign(truthTabs(INDIA()), { Factories: [['Prefix', 'Factory', 'Listing IDs', 'Pickup profile', 'Active', 'Notes', 'Owner'],
      ['A', 'Malani', '', '', 'Yes', '', 'keep me'], ['X', 'Old', '', '', 'Yes', '', 'keep too'],
      ['Y', 'Older', '', '', 'Yes', '', ''], ['Z', 'Oldest', '', '', 'Yes', '', ''], ['W', 'Gone', '', '', 'Yes', '', ''], ['V', 'Gone2', '', '', 'Yes', '', ''], ['U', 'Gone3', '', '', 'Yes', '', '']] }))
    open(st)
    const i = ix(INDIA())
    const res = L('ftRegenerateView_')(st.ss, i, { skipImport: true })
    eq(res.rows, 6)
    const viewWrites = st.writes.filter((w) => w[0] === 'Factories')
    eq(viewWrites.length, 1, 'one call')
    eq(viewWrites[0].slice(1), [2, 1, 7, 6], 'padded down over the old rows, columns A:F')
    eq(st.tabs.Factories[1][6], 'keep me')
    eq(st.tabs.Factories[7].slice(0, 6).join(''), '', 'the old seventh row blanked, not cleared first')
    eq(st.meta.Factories.find((m) => m.k === 'tikshop_factories_view_trip').v, 'T001', 'what the view was written for')
    eq(st.meta.Factories.find((m) => m.k === 'tikshop_factories_view_sha').v, res.fingerprint)
    eq(/^[0-9a-f]{64}$/.test(res.fingerprint), true)
  })

  check('foreign edit: a new id locks as `sheet`; an id under the wrong factory is kept, warned and shows the conflict', () => {
    reset()
    const st = makeSS(Object.assign(truthTabs(INDIA()), { Factories: [['Prefix', 'Factory', 'Listing IDs', 'Pickup profile', 'Active', 'Notes']] }))
    open(st)
    L('ftRegenerateView_')(st.ss, ix(INDIA()), { skipImport: true })
    // Tonight's Manage factories, or a person: a new id on Samarth, and Malani's id moved onto Samarth too.
    const row = st.tabs.Factories.findIndex((r) => r[0] === 'B')
    st.tabs.Factories[row][2] = '7000000000000000050, 7000000000000000001'
    listings = [{ listing_id: '7000000000000000050', shop_id: 'HZ', product_name: '(B) Sheet Jug' }, { listing_id: '7000000000000000001', shop_id: 'HZ', product_name: '(A) Kept Bowl' }]
    gs.invalidateRead_()
    const before = st.appends.length
    const res = L('ftRegenerateView_')(st.ss, L('ftIndex_')(L('ftReadTruth_')(st.ss).truth), {})
    eq(res.imported.length, 2, JSON.stringify(res.imported))
    const added = st.appends.slice(before).map((a) => a[1])
    eq(added.map((r) => [r[0], r[1], r[6]]), [['7000000000000000050', 'F002', 'sheet'], ['7000000000000000001', 'F002', 'clash']])
    eq(/^clash/.test(added[1][10]), true, 'the clash row is history, not a lock')
    eq([added[0][9], added[1][9]], ['(B) Sheet Jug', '(A) Kept Bowl'], 'the Listings title on both rows: the AWB tools find the listing by it')
    const i = L('ftIndex_')(L('ftReadTruth_')(st.ss).truth)
    const kept = L('ftResolve_')(i, '7000000000000000001', { current: '(A) x' })
    eq([kept.factory, kept.conflict.source, kept.conflict.says_factory], ['Malani', 'sheet_edit', 'Samarth'], 'never switched')
    eq(L('ftResolve_')(i, '7000000000000000050', {}).factory, 'Samarth')
    eq(logRows.some((r) => /TS-TRP-03/.test(r[4])), true, 'warned')
    // The view puts the id back under Malani.
    const malani = st.tabs.Factories.find((r) => r[0] === 'A')
    eq(malani[2].indexOf('7000000000000000001') >= 0, true)
  })

  check('foreign edit: a NEW letter is added; re-pointing or switching off an existing one waits for an admin; pickup copied', () => {
    reset()
    const st = makeSS(Object.assign(truthTabs(INDIA()), { Factories: [['Prefix', 'Factory', 'Listing IDs', 'Pickup profile', 'Active', 'Notes']] }))
    open(st)
    L('ftRegenerateView_')(st.ss, ix(INDIA()), { skipImport: true })
    const at = (p) => st.tabs.Factories.findIndex((r) => r[0] === p)
    st.tabs.Factories[at('A')][1] = 'Samarth'       // A now means Samarth
    st.tabs.Factories[at('AA')][4] = 'No'           // AA switched off
    st.tabs.Factories[at('E')][3] = 'Arawali New Pickup'
    st.tabs.Factories.push(['K', 'Door Knob', '', '', 'Yes', ''])  // a new letter and factory
    const res = L('ftRegenerateView_')(st.ss, L('ftIndex_')(L('ftReadTruth_')(st.ss).truth), {})
    const i = L('ftIndex_')(L('ftReadTruth_')(st.ss).truth)
    eq(i.maps.T001.A, 'F001', 'A is NOT re-pointed by the sheet')
    eq(i.maps.T001.AA, 'F001', 'AA is NOT switched off by the sheet')
    eq(i.factoryByName['door knob'].factory_id, 'F005', 'the new factory got the next id')
    eq(i.maps.T001.K, 'F005', 'a new letter is added')
    eq(i.factoryById.F003.pickup, 'Arawali New Pickup')
    eq(logged('trip_letter_change_pending').length, 2, JSON.stringify(logRows.map((r) => r[2])))
    eq(['trip_letter_imported', 'factory_pickup_imported'].every((a) => logged(a).length === 1), true, JSON.stringify(logRows.map((r) => r[2])))
    eq(res.imported.length >= 4, true)
    const pending = JSON.parse(st.meta.Factories.find((m) => m.k === 'tikshop_factories_view_pending').v)
    eq(pending.map((p) => [p.letter, p.from_factory, p.to_factory, p.remove]), [['A', 'Malani', 'Samarth', false], ['AA', 'Malani', '', true]])
    eq(st.tabs.Factories.find((r) => r[0] === 'A')[1], 'Malani', 'the view shows the truth again')
    // The same edit seen again is not queued twice.
    st.tabs.Factories[at('A')][1] = 'Samarth'
    L('ftRegenerateView_')(st.ss, L('ftIndex_')(L('ftReadTruth_')(st.ss).truth), {})
    eq(JSON.parse(st.meta.Factories.find((m) => m.k === 'tikshop_factories_view_pending').v).length, 2)
  })

  // ── migration (section 6) ─────────────────────────────────────────────
  const migrationWorld = () => {
    reset()
    const st = makeSS({ Factories: LEGACY([
      ['A', 'Malani'], ['AA', 'Malani'], ['B', 'Samarth'], ['G', 'Arawali', '7000000000000000020'], ['E', 'Arawali', '', 'Arawali Pickup'],
      ['Z', 'Retired Co', '', '', 'No'],
    ]) })
    open(st)
    listings = [
      { listing_id: '7000000000000000010', shop_id: 'HZ', product_name: '(A) INDIA Live Stream' },
      { listing_id: '7000000000000000011', shop_id: 'HZ', product_name: '(Q) INDIA Live Stream' },
      { listing_id: '7000000000000000012', shop_id: 'TM', product_name: 'Bowl with no letter', hidden_at: '2026-12-08T00:00:00.000Z' },
    ]
    items = [
      { listing_id: '7000000000000000013', product_name: '(AA) INDIA Live Stream', created_epoch: 5 },
      { listing_id: '7000000000000000020', product_name: '(B) renamed after the order', created_epoch: 6 },
      { listing_id: '7000000000000000010', product_name: '(A) INDIA Live Stream', created_epoch: 7 },
    ]
    return st
  }

  check('migration: the dry run writes nothing and reports what it would do', () => {
    const st = migrationWorld()
    const r = L('migrateFactoryTrips_')(true, 'Brien')
    eq([r.dry_run, r.trip_created, r.activated, r.locks_added, r.pins_added, r.no_letter], [true, true, true, 3, 1, 1])
    eq(r.factories_created, ['Malani', 'Samarth', 'Arawali', 'Retired Co'])
    eq(r.letters_added, ['A Malani', 'AA Malani', 'B Samarth', 'G Arawali', 'E Arawali'], 'inactive Z is not a letter')
    eq(r.verify_mismatches, [])
    eq([Object.keys(st.tabs).sort(), st.appends.length, st.writes.length], [['Factories'], 0, 0])
  })

  check('migration: writes the truth, locks as tonight\'s tools resolve, and the old reader on the new view agrees', () => {
    const st = migrationWorld()
    const r = L('migrateFactoryTrips_')(false, 'Brien')
    eq(r.ok, true, JSON.stringify(r.verify_mismatches))
    eq(r.tabs_created, ['Factory list', 'Trips', 'Trip letters', 'Listing factory'])
    const trips = st.rows('Trips')
    eq(trips.map((t) => [t['Trip ID'], t.Trip, t.Status]), [['T001', 'India Dec 2026', 'Active']])
    const led = ledgerRows()
    eq(led.map((x) => [x['Listing ID'], x.Factory, x.Letter, x.Source]), [
      ['7000000000000000020', 'Arawali', '', 'migration'],
      ['7000000000000000010', 'Malani', 'A', 'migration'],
      ['7000000000000000011', '', 'Q', 'pin'],
      ['7000000000000000013', 'Malani', 'AA', 'migration'],
    ], 'the Listing IDs cell beats the title; (AA) is AA; Q is pinned; no letter is no row')
    const fl = st.rows('Factory list')
    eq(fl.map((f) => [f['Factory ID'], f.Factory, f.Active, f['Pickup profile']]), [
      ['F001', 'Malani', 'Yes', ''], ['F002', 'Samarth', 'Yes', ''], ['F003', 'Arawali', 'Yes', 'Arawali Pickup'], ['F004', 'Retired Co', 'No', ''],
    ])
    // The view now carries the locked ids, and tonight's readers get them.
    const view = gs.factoryRowsFromValues_(st.tabs.Factories.map((x) => x.slice(0, 6))).rows
    const index = gs.factoryIndex_(view)
    eq(gs.resolveFactory_('7000000000000000013', [''], index).factory, 'Malani')
    eq(logged('factory_trips_migrated').length, 1)
  })

  check('migration: running it again adds nothing', () => {
    const st = migrationWorld()
    L('migrateFactoryTrips_')(false, 'Brien')
    const n = ledgerRows().length
    const again = L('migrateFactoryTrips_')(false, 'Brien')
    eq([again.trip_created, again.activated, again.locks_added, again.pins_added, again.factories_created.length, again.letters_added.length],
      [false, false, 0, 0, 0, 0])
    eq(again.already_locked, 3)
    eq(ledgerRows().length, n)
    eq(st.rows('Trips').length, 1)
    eq(st.rows('Factory list').length, 4)
  })

  check('migration as a one-off kind: preview writes nothing, and no factoryTrips job is armed', () => {
    const st = migrationWorld()
    const out = L('factoryTripsJob_')({ kind: 'factoryTrips', id: 'ft-test', mode: 'preview' })
    eq([out.status, out.result.dry_run, Object.keys(st.tabs).length], ['previewed', true, 1])
    eq((L('ONE_OFF_JOB') || {}).kind === 'factoryTrips', false, 'the migration runs from the app, never armed by a deploy')
    eq(/job\.kind === 'factoryTrips'\) return factoryTripsJob_\(job\)/.test(fs.readFileSync(path.join(DIR, 'OneOff.gs'), 'utf8')), true)
  })

  // ── a migrated world for the API writes ─────────────────────────────
  const migrated = () => {
    const st = migrationWorld()
    L('migrateFactoryTrips_')(false, 'Brien')
    gs.__setFn('FT_MEMO_', null)
    CACHE.store = {}
    logRows = []
    return st
  }

  check('saveFactory: new ids are F + next, names unique, nothing deleted', () => {
    const st = migrated()
    const f = L('saveFactory_')({ name: 'Jade Kiln', pickup: 'Foshan', phone: '+86 000' }, 'Brien')
    eq([f.factory_id, f.active], ['F005', true])
    throws(() => L('saveFactory_')({ name: ' jade   kiln ' }, 'Brien'), /already a factory called Jade Kiln/)
    L('saveFactory_')({ factory_id: 'F005', name: 'Jade Kiln Co', active: 'No' }, 'Brien')
    eq(st.rows('Factory list').map((x) => x.Factory).slice(-1), ['Jade Kiln Co'])
    eq(st.rows('Factory list').length, 5)
  })

  check('free text Sheets would parse (a "+86" phone, a "-2" note, "0086…") is written as text, ids and times untouched', () => {
    const st = migrated()
    const f = L('saveFactory_')({ name: 'Jade Kiln', phone: '+86 138 0000 0000', notes: '=not a formula', contact: '0086 12' }, 'Brien')
    const rowsOut = st.writes.length
    eq(L('ftSheetText_')('+86 1'), "'+86 1")
    eq(L('ftSheetText_')('-2 cartons'), "'-2 cartons")
    eq(L('ftSheetText_')('0086 12'), "'0086 12")
    eq(L('ftSheetText_')('Jade Kiln'), 'Jade Kiln')
    eq(L('ftSheetText_')('India Dec 2026'), 'India Dec 2026')
    const row = L('ftRowFor_')('Factory list', H['Factory list'], { factory_id: 'F009', name: 'X', phone: '+1', created_at: '2026-12-09T00:00:00.000Z' })
    eq([row[0], row[5], row[8]], ['F009', "'+1", '2026-12-09T00:00:00.000Z'])
    const back = st.rows('Factory list').find((x) => x['Factory ID'] === f.factory_id)
    eq([back.Phone, back.Notes, back.Contact], ['+86 138 0000 0000', '=not a formula', '0086 12'], 'Sheets drops the apostrophe on read')
    eq(rowsOut > 0, true)
  })

  check('saveTrip: a new trip is Draft; bad, duplicate and inactive letters are refused; a stale version is refused', () => {
    const st = migrated()
    const jade = L('saveFactory_')({ name: 'Jade Kiln' }, 'Brien')
    const t = L('saveTrip_')({ name: 'China Dec 2026', letters: [{ letter: 'a', factory_id: jade.factory_id }, { letter: '(B)', factory_id: 'F002' }] }, 'Brien')
    eq([t.trip_id, t.status, t.letters.map((l) => l.letter)], ['T002', 'Draft', ['A', 'B']])
    throws(() => L('saveTrip_')({ name: 'X', letters: [{ letter: 'A1', factory_id: 'F001' }] }, 'B'), /not 1 to 4 letters/)
    throws(() => L('saveTrip_')({ name: 'X', letters: [{ letter: 'A', factory_id: 'F001' }, { letter: 'a', factory_id: 'F002' }] }, 'B'), /twice/)
    throws(() => L('saveTrip_')({ name: 'X', letters: [{ letter: 'C', factory_id: 'F004' }] }, 'B'), /inactive/)
    throws(() => L('saveTrip_')({ name: 'X', letters: [{ letter: 'C', factory_id: 'F099' }] }, 'B'), /unknown/)
    throws(() => L('saveTrip_')({ name: 'china dec 2026', letters: [] }, 'B'), /already a trip/)
    throws(() => L('saveTrip_')({ trip_id: 'T002', name: 'China Dec 2026', letters: [], expect_version: 'stale' }, 'B'), /changed .* meanwhile/)
    const again = L('saveTrip_')({ trip_id: 'T002', name: 'China Dec 2026', letters: [{ letter: 'A', factory_id: jade.factory_id }], expect_version: t.version }, 'B')
    eq(again.letters.length, 1)
    eq(st.rows('Trip letters').filter((l) => l['Trip ID'] === 'T001').length, 5, 'India\'s map untouched')
  })

  check('activateTrip: the dry run counts; a stale expected trip is refused; the swap is one write; old listings lock first', () => {
    const st = migrated()
    const jade = L('saveFactory_')({ name: 'Jade Kiln' }, 'Brien')
    const china = L('saveTrip_')({ name: 'China Dec 2026', letters: [] }, 'Brien')
    throws(() => L('activateTrip_')({ trip_id: china.trip_id, expect_active_trip_id: 'T001', dry_run: true }, 'B'), /no letters/)
    L('saveTrip_')({ trip_id: china.trip_id, name: 'China Dec 2026', letters: [{ letter: 'A', factory_id: jade.factory_id }] }, 'Brien')
    // A listing added after the migration, (B), unlocked: provisional under India today.
    listings.push({ listing_id: '7000000000000000030', shop_id: 'HZ', product_name: '(B) INDIA late add' })
    gs.invalidateRead_()
    const dry = L('activateTrip_')({ trip_id: china.trip_id, expect_active_trip_id: 'T001', dry_run: true }, 'B')
    eq([dry.dry_run, dry.locked, dry.pinned_to_old, dry.unlocked_with_letter, dry.letters.length], [true, 3, 1, 1, 1])
    throws(() => L('activateTrip_')({ trip_id: china.trip_id, expect_active_trip_id: 'T009', dry_run: false }, 'B'), /changed meanwhile/)
    const done = L('activateTrip_')({ trip_id: china.trip_id, expect_active_trip_id: 'T001', dry_run: false }, 'Brien')
    eq([done.locked_first, done.active_trip_id], [1, 'T002'])
    eq(st.rows('Trips').map((t) => [t['Trip ID'], t.Status]), [['T001', 'Closed'], ['T002', 'Active']])
    const i = L('ftIndex_')(L('ftReadTruth_')(st.ss).truth)
    eq(L('ftResolve_')(i, '7000000000000000030', { current: '(B) INDIA late add' }).factory, 'Samarth', 'locked to India before the switch')
    eq(L('ftResolve_')(i, '7000000000000000010', { current: '(A) INDIA Live Stream' }).factory, 'Malani', 'India (A) stays Malani')
    eq(L('ftResolve_')(i, '7000000000000000099', { order: '(A) CHINA' }).factory, 'Jade Kiln', 'a new (A) is China\'s')
    eq(st.tabs.Factories[1].slice(0, 2), ['A', 'Jade Kiln'], 'the view follows the new trip')
    eq(logged('trip_activated').length, 1)
    throws(() => L('activateTrip_')({ trip_id: 'T002', expect_active_trip_id: 'T002', dry_run: false }, 'B'), /already the active trip/)
  })

  check('changeListingFactory: refused when it changed meanwhile; else one manual row, a Log row, the view updated', () => {
    const st = migrated()
    throws(() => L('changeListingFactory_')({ listing_id: '7000000000000000010', factory_id: 'F002', expect_factory_id: 'F003' }, 'B'), /changed meanwhile: it is now Malani/)
    const before = ledgerRows().length
    const out = L('changeListingFactory_')({ listing_id: '7000000000000000010', factory_id: 'F002', expect_factory_id: 'F001', note: 'wrong letter' }, 'Brien')
    eq([out.state, out.factory, out.via], ['manual', 'Samarth', 'manual'])
    const last = ledgerRows().slice(-1)[0]
    eq([ledgerRows().length - before, last.Source, last.Note, last['Trip ID']], [1, 'manual', 'wrong letter', 'T001'])
    eq(/Malani -> Samarth/.test(logged('factory_changed')[0][4]), true)
    const sam = st.tabs.Factories.find((r) => r[1] === 'Samarth' && r[0] === 'B')
    eq(sam[2].indexOf('7000000000000000010') >= 0, true)
    throws(() => L('changeListingFactory_')({ listing_id: '7000000000000000010', factory_id: 'F004', expect_factory_id: 'F002' }, 'B'), /inactive/)
  })

  check('lock hooks: addListing_ locks as `added`; the create path as `created`; a second add appends nothing', () => {
    const st = migrated()
    const n = ledgerRows().length
    L('lockListingsFrom_')([{ listing_id: '7000000000000000040', title: '(B) INDIA new' }], 'added', 'Ela')
    L('lockListingsFrom_')([{ listing_id: '7000000000000000041', title: '(G) INDIA created' }], 'created', 'Ela')
    L('lockListingsFrom_')([{ listing_id: '7000000000000000040', title: '(A) renamed' }], 'added', 'Ela')
    const added = ledgerRows().slice(n)
    eq(added.map((x) => [x['Listing ID'], x.Factory, x.Source, x.By]), [
      ['7000000000000000040', 'Samarth', 'added', 'Ela'], ['7000000000000000041', 'Arawali', 'created', 'Ela']])
    const src = fs.readFileSync(path.join(DIR, 'Product.gs'), 'utf8')
    eq(/addListing_\(prefix, productId, user\.name, '', \{ source: 'created', title: input\.title \}\)/.test(src), true)
    const sheetSrc = fs.readFileSync(path.join(DIR, 'Sheet.gs'), 'utf8')
    eq(/return lockWith\(setListingHidden_\(listingId, false, actor\)\)/.test(sheetSrc), true, 'unhiding locks too')
  })

  check('lock hooks: an order sync locks listings first met in orders, newest line name first; nothing opened when nothing to lock', () => {
    const st = migrated()
    const n = ledgerRows().length
    L('lockFromOrderLines_')([
      { listing_id: '7000000000000000050', product_name: '(E) older name', created_epoch: 1 },
      { listing_id: '7000000000000000050', product_name: '(B) newest name', created_epoch: 9 },
      { listing_id: '7000000000000000010', product_name: '(B) already locked', created_epoch: 9 },
    ], 'background sync')
    eq(ledgerRows().slice(n).map((x) => [x['Listing ID'], x.Factory, x.Source]), [['7000000000000000050', 'Samarth', 'orders']])
    L('ftTruth_')()
    const opened = st.opened
    gs.__setFn('FT_MEMO_', null)
    L('lockFromOrderLines_')([{ listing_id: '7000000000000000010', product_name: '(A) x', created_epoch: 1 }], 'sync')
    eq(st.opened, opened, 'decided against the cached truth: the spreadsheet is not opened')
    eq(/lockFromOrderLines_\(itemRows, actor\);/.test(fs.readFileSync(path.join(DIR, 'Orders.gs'), 'utf8')), true)
  })

  check('lock hooks: a listing push never reads or rewrites the Listing SKUs tab under the lock', () => {
    const st = migrated()
    L('rebuildFactoriesView_')('Brien')
    skus = [{ listing_id: '7000000000000000042', tiktok_product_id: '7000000000000000042', tiktok_sku_id: '1730000000000000421', identifier: 'B1', title: '(B) INDIA pushed' }]
    gs.invalidateRead_()
    const writes = st.writes.filter((w) => w[0] === 'Listing SKUs').length
    L('lockListingsFrom_')([{ listing_id: '7000000000000000042', title: '(B) INDIA pushed' }], 'added', 'Ela')
    eq(ledgerRows().slice(-1)[0]['Listing ID'], '7000000000000000042', 'locked')
    eq(st.writes.filter((w) => w[0] === 'Listing SKUs').length, writes, 'the push did not rewrite Listing SKUs')
    L('rebuildFactoriesView_')('Brien')
    eq(st.rows('Listing SKUs').some((r) => r['SKU ID'] === '1730000000000000421'), true, 'the next owner rewrite brings it')
  })

  check('migration: a lock from the Listing IDs cell carries the Listings title (AWB title index), China active keeps it Malani', () => {
    reset()
    const st = makeSS({ Factories: LEGACY([['A', 'Malani', '7100000000000000030']]) })
    open(st)
    listings = [{ listing_id: '7100000000000000030', shop_id: 'HZ', product_name: '(A) INDIA Jug' }]
    items = []
    skus = []
    const r = L('migrateFactoryTrips_')(false, 'Brien')
    eq(r.ok, true, JSON.stringify(r.verify_mismatches))
    const row = ledgerRows().find((x) => x['Listing ID'] === '7100000000000000030')
    eq([row['Factory ID'], row.Letter, row.Title, row.Note], ['F001', '', '(A) INDIA Jug', 'Listing IDs cell'])
  })

  check('lock hooks: with the truth unreadable nothing is written (the fallback is never locked in)', () => {
    reset()
    const st = makeSS({ Factories: LEGACY([['A', 'Malani']]) })
    open(st)
    const out = L('lockListingsFrom_')([{ listing_id: '7000000000000000060', title: '(A) x' }], 'added', 'Ela')
    eq([out.skipped, st.appends.length, st.writes.length], ['legacy', 0, 0])
  })

  // ── Listing SKUs: SKU id -> listing id for exports without a Product ID (9 Dec) ──
  // TikTok's Seller Center export has "SKU ID", "Seller SKU", "Product Name", "Variation" and no "Product ID".
  // TikShop keeps "Listing SKUs" (Listing ID | SKU ID | Seller SKU | Title) so the AWB tools can find the listing.
  check('Listing SKUs: rows from our SKUs tab and every order line, one per SKU id, ids as text, newest title as sold', () => {
    const built = L('ftListingSkuRows_')([
      { listing_id: '7000000000000000010', tiktok_product_id: '7000000000000000010', tiktok_sku_id: '1730000000000000101', identifier: 'A1', title: '(A) INDIA Live Stream' },
      { listing_id: 'local-1', tiktok_product_id: '', tiktok_sku_id: '1730000000000000999', identifier: 'X1' },
      { listing_id: '7000000000000000010', tiktok_sku_id: 1730000000000000102, identifier: 'A2' },
    ], [
      { listing_id: '7000000000000000010', sku_id: '1730000000000000103', seller_sku: 'A3', product_name: '(A) INDIA Live Stream | HOUZE Dec 2026', created_epoch: 9 },
      { listing_id: '7000000000000000010', sku_id: '1730000000000000101', seller_sku: '', product_name: '(A) older name', created_epoch: 2 },
      { listing_id: '7000000000000000020', sku_id: '1730000000000000101', seller_sku: 'G1', product_name: '(G) wrong', created_epoch: 3 },
    ], { '7000000000000000010': '(A) current Listings title' })
    eq(built.rows, [
      ['7000000000000000010', '1730000000000000101', 'A1', '(A) INDIA Live Stream | HOUZE Dec 2026'],
      ['7000000000000000010', '1730000000000000103', 'A3', '(A) INDIA Live Stream | HOUZE Dec 2026'],
    ], 'a local listing id and a SKU id Sheets turned into a number are never written')
    eq(built.warnings.length, 1, 'one SKU id under two listings: the first kept, reported')
    eq(/1730000000000000101 is under listings 7000000000000000010 and 7000000000000000020/.test(built.warnings[0]), true)
  })

  check('Listing SKUs: written with the view, ids stay text, unchanged rows write nothing, and China active still finds the India lock', () => {
    const st = migrated()
    skus = [{ listing_id: '7000000000000000010', tiktok_product_id: '7000000000000000010', tiktok_sku_id: '1730000000000000101', identifier: 'A1', title: '(A) INDIA Live Stream' }]
    items = items.concat([{ listing_id: '7000000000000000013', sku_id: '1730000000000000301', seller_sku: 'AA1', product_name: '(AA) INDIA Live Stream', created_epoch: 5 }])
    gs.invalidateRead_()
    L('rebuildFactoriesView_')('Brien')
    const tabRows = st.rows('Listing SKUs')
    eq(st.tabs['Listing SKUs'][0], ['Listing ID', 'SKU ID', 'Seller SKU', 'Title'])
    eq(tabRows.map((r) => [r['Listing ID'], r['SKU ID'], r['Seller SKU']]), [
      ['7000000000000000010', '1730000000000000101', 'A1'], ['7000000000000000013', '1730000000000000301', 'AA1']])
    eq(tabRows.every((r) => typeof r['Listing ID'] === 'string' && typeof r['SKU ID'] === 'string'), true)
    eq((st.fmt['Listing SKUs'] || []).some(([c]) => c === 2), true, 'the SKU ID column formatted as text first')
    const writes = st.writes.filter((w) => w[0] === 'Listing SKUs').length
    L('rebuildFactoriesView_')('Brien')
    eq(st.writes.filter((w) => w[0] === 'Listing SKUs').length, writes, 'same rows: nothing written again')
    // China goes active: the India SKU still maps to its listing, and the listing is still Malani.
    const jade = L('saveFactory_')({ name: 'Jade Kiln' }, 'Brien')
    const trip = L('saveTrip_')({ name: 'China Dec 2026', letters: [{ letter: 'A', factory_id: jade.factory_id }] }, 'Brien')
    L('activateTrip_')({ trip_id: trip.trip_id, expect_active_trip_id: 'T001', dry_run: false }, 'Brien')
    const lid = st.rows('Listing SKUs').find((r) => r['SKU ID'] === '1730000000000000101')['Listing ID']
    const i = L('ftIndex_')(L('ftReadTruth_')(st.ss).truth)
    eq(i.activeTrip.name, 'China Dec 2026')
    eq([L('ftResolve_')(i, lid, { order: '(A) INDIA Live Stream' }).factory, L('ftResolve_')(i, lid, {}).via !== 'active_trip'], ['Malani', true])
  })

  check('Listing SKUs: an order sync with a new SKU id rewrites the tab; one already there opens nothing next time', () => {
    const st = migrated()
    L('rebuildFactoriesView_')('Brien')
    const line = { listing_id: '7000000000000000010', sku_id: '1730000000000000777', seller_sku: 'A7', product_name: '(A) INDIA Live Stream', created_epoch: 9 }
    items = items.concat([line])
    gs.invalidateRead_()
    L('lockFromOrderLines_')([line], 'background sync')
    eq(st.rows('Listing SKUs').some((r) => r['SKU ID'] === '1730000000000000777'), true)
    gs.__setFn('FT_MEMO_', null)
    L('ftTruth_')()
    const opened = st.opened
    gs.__setFn('FT_MEMO_', null)
    L('lockFromOrderLines_')([line], 'background sync')
    eq(st.opened, opened, 'remembered in the cache: the spreadsheet is not opened for a SKU id the tab has')
    eq(/ftRefreshListingSkus_\(itemRows\)/.test(fs.readFileSync(path.join(DIR, 'FactoryTrips.gs'), 'utf8')), true)
  })

  check('Listing SKUs: legacy (truth unreadable) writes no tab, and the ledger stays append-only', () => {
    reset()
    const st = makeSS({ Factories: LEGACY([['A', 'Malani']]) })
    open(st)
    skus = [{ listing_id: '7000000000000000010', tiktok_sku_id: '1730000000000000101', identifier: 'A1' }]
    L('lockListingsFrom_')([{ listing_id: '7000000000000000060', title: '(A) x' }], 'added', 'Ela')
    L('ftRefreshListingSkus_')([{ listing_id: '7000000000000000060', sku_id: '1730000000000000555' }])
    eq(st.tabs['Listing SKUs'], undefined)
    const src = fs.readFileSync(path.join(DIR, 'FactoryTrips.gs'), 'utf8')
    eq(/FT_TAB_LEDGER[^\n]*setValues/.test(src), false, 'nothing setValues the ledger')
  })

  check('Orders: locked, by hand, provisional, Unassigned and a conflict, from the locks; legacy says so', () => {
    const st = migrated()
    L('changeListingFactory_')({ listing_id: '7000000000000000013', factory_id: 'F002', expect_factory_id: 'F001' }, 'Brien')
    gs.__setFn('FT_MEMO_', null)
    listings.push({ listing_id: '7000000000000000020', shop_id: 'HZ', product_name: '(B) renamed later' })
    gs.invalidateRead_()
    const s = gs.withFactories_({ listings: [
      { listing_id: '7000000000000000010', product_name: '(A) INDIA Live Stream' },
      { listing_id: '7000000000000000013', product_name: '(AA) INDIA Live Stream' },
      { listing_id: '7000000000000000070', product_name: '(G) never met' },
      { listing_id: '7000000000000000071', product_name: '(Q) unknown letter' },
      { listing_id: '7000000000000000020', product_name: '(G) as sold' },
    ] })
    eq(s.listings.map((l) => [l.factory, l.lock, l.factory_via]), [
      ['Malani', 'locked', 'lock'], ['Samarth', 'manual', 'manual'], ['Arawali', 'unlocked', 'provisional'],
      ['Unassigned', 'unlocked', ''], ['Arawali', 'locked', 'lock']])
    eq(s.listings[3].unassigned_reason, 'letter_not_in_trip:Q@India Dec 2026')
    eq(s.listings[4].conflict.says_factory, 'Samarth', 'the title now says (B)')
    eq([s.factories.source, s.factories.active_trip], ['truth', 'India Dec 2026'])
    eq(logRows.some((r) => /TS-TRP-10/.test(r[4])), true, 'the conflict is logged')
    reset()
    SSA.openById = () => { throw new Error('offline') }
    const legacy = gs.withFactories_({ listings: [{ listing_id: '1', product_name: '(K) Door knob' }] })
    eq([legacy.listings[0].factory, legacy.factories.locks], ['Door Knob', 'legacy'])
  })

  check('Export by factory: provisional listings are locked before the files are grouped', () => {
    const st = migrated()
    const restore = [
      ['orderSummary_', gs.__setFn('orderSummary_', () => ({ listings: [
        { listing_id: '7000000000000000080', product_name: '(B) INDIA Live Stream', units: 2 },
        { listing_id: '7000000000000000010', product_name: '(A) INDIA Live Stream', units: 1 },
      ] }))],
      ['reconcileWindow_', gs.__setFn('reconcileWindow_', () => ({ checked: 1, missing: [], units: 0 }))],
      ['datedExportFolder_', gs.__setFn('datedExportFolder_', () => ({
        getId: () => 'day', getName: () => 'd', getParents: () => ({ hasNext: () => false }),
        getFoldersByName: () => ({ hasNext: () => false }),
        createFolder: (n) => ({ getId: () => 'f', getName: () => n, getParents: () => ({ hasNext: () => false }) }),
      }))],
      ['ensureExportTrigger_', gs.__setFn('ensureExportTrigger_', () => true)],
    ]
    try {
      authState.props = {}
      const b = gs.queueFactoryExports_('HZ', { from_date: '2026-12-03', to_date: '2026-12-08' }, ['Samarth', 'Malani'], 'Brien')
      eq(b.jobs.map((j) => [j.factory, j.listing_ids]), [['Samarth', ['7000000000000000080']], ['Malani', ['7000000000000000010']]])
      const lock = ledgerRows().find((x) => x['Listing ID'] === '7000000000000000080')
      eq([lock.Factory, lock.Source], ['Samarth', 'export'])
    } finally {
      restore.forEach(([n, f]) => gs.__setFn(n, f))
      authState.props = {}
    }
  })

  check('readers: factoryTrips lists trips Active first with counts; listingFactories gives history; factories says truth', () => {
    const st = migrated()
    L('saveTrip_')({ name: 'China Dec 2026', letters: [{ letter: 'A', factory_id: 'F002' }] }, 'Brien')
    gs.__setFn('FT_MEMO_', null); CACHE.store = {}
    const t = L('factoryTripsForClient_')()
    eq([t.source, t.migrated, t.active_trip_id], ['truth', true, 'T001'])
    eq(t.trips.map((x) => [x.name, x.status, x.locked_count, x.pinned_count]), [['India Dec 2026', 'Active', 3, 1], ['China Dec 2026', 'Draft', 0, 0]])
    eq(t.trips[0].letters[0], { letter: 'A', factory_id: 'F001', factory: 'Malani', active: true })
    eq(t.factories.find((f) => f.name === 'Malani').locked_count, 2)
    // Pinned and still Unassigned: listed, so the missing letter can be added from the phone.
    eq(t.waiting.map((w) => [w.listing_id, w.trip_id, !!w.letter, /^letter_not_in_trip:/.test(w.reason)]), [['7000000000000000011', 'T001', true, true]])
    const india = t.trips[0]
    L('saveTrip_')({ trip_id: 'T001', name: india.name, expect_version: india.version,
      letters: india.letters.map((l) => ({ letter: l.letter, factory_id: l.factory_id })).concat([{ letter: t.waiting[0].letter, factory_id: 'F002' }]) }, 'Brien')
    gs.__setFn('FT_MEMO_', null); CACHE.store = {}
    eq(L('factoryTripsForClient_')().waiting, [], 'its letter now resolves on its pin trip')
    const lf = L('listingFactories_')(['7000000000000000010', '7000000000000000011'], '')
    eq(lf.listings.map((x) => [x.state, x.factory, x.history.length]), [['locked', 'Malani', 1], ['pinned', 'Samarth', 1]], 'resolves through its pin trip now')
    throws(() => L('listingFactories_')(Array.from({ length: 201 }, (_, k) => String(1000000000 + k)), ''), /At most 200/)
    const f = gs.factoriesForClient_()
    eq([f.source, f.migrated, f.trips.length, f.factory_list.length], ['truth', true, 2, 4])
    eq(gs.FACTORIES_CACHE_KEY, 'factories:v2')
  })

  // ── review fixes: the switch, the migration gates, order time, the AWB reader, big ledgers ──
  const fresh = () => { gs.__setFn('FT_MEMO_', null); CACHE.store = {}; gs.invalidateRead_() }
  const truthNow = (st) => L('ftIndex_')(L('ftReadTruth_')(st.ss).truth)
  const ftName = (i, fid) => L('ftFactoryName_')(i, fid)
  const chinaTrip = (letters) => {
    const ids = {}
    Object.entries(letters).forEach(([L1, name]) => { ids[L1] = L('saveFactory_')({ name }, 'Brien').factory_id })
    const t = L('saveTrip_')({ name: 'China Dec 2026', letters: Object.entries(ids).map(([letter, factory_id]) => ({ letter, factory_id })) }, 'Brien')
    return { trip: t, ids }
  }
  const switchTo = (tripId, from = 'T001') => L('activateTrip_')({ trip_id: tripId, expect_active_trip_id: from, dry_run: false }, 'Brien')

  check('switch: a Manage factories save from a page loaded BEFORE the switch never pours India\'s letters into China', () => {
    const st = migrated()
    const loadedBefore = st.tabs.Factories.map((r) => r.slice())   // what an AWB page loaded on India holds
    const { trip, ids } = chinaTrip({ A: 'Guangzhou Ceramics' })
    switchTo(trip.trip_id)
    // That page saves after the switch: fpSaveFactories_ rewrites the six columns from what it loaded, with one edit.
    const stale = loadedBefore.map((r) => r.slice())
    stale[stale.findIndex((r) => r[0] === 'B')][3] = 'Samarth pickup typed late'
    st.tabs.Factories = stale
    fresh()
    L('ftTruth_')()                                               // a cache miss checks the view and absorbs edits
    const i = truthNow(st)
    eq(Object.keys(i.maps[trip.trip_id]), ['A'], 'China keeps only its own letters')
    eq(i.maps[trip.trip_id].A, ids.A)
    eq(i.factoryByName.samarth.pickup, '', 'nothing from the stale page')
    eq(logged('stale_factories_save_ignored').length, 1)
    fresh()
    L('lockListingsFrom_')([{ listing_id: '7000000000000000200', title: '(A) China vase' }], 'added', 'Ela')
    eq(ledgerRows().slice(-1)[0].Factory, 'Guangzhou Ceramics', 'a new China (A) is never Malani')
    eq(st.tabs.Factories[1].slice(0, 2), ['A', 'Guangzhou Ceramics'], 'the view is China\'s again')
    const india = st.tabs.Factories.find((r) => r[1] === 'Malani')
    eq([india[0], india[2].indexOf('7000000000000000010') >= 0], ['', true], 'India\'s locked ids still on the view')
  })

  check('switch: an edit made on the sheet just before the switch goes into the OLD trip, not the new one', () => {
    const st = migrated()
    const { trip } = chinaTrip({ A: 'Guangzhou Ceramics' })
    st.tabs.Factories.push(['K', 'Door Knob', '', '', 'Yes', ''])  // typed while India is still active
    switchTo(trip.trip_id)
    const i = truthNow(st)
    eq(i.maps.T001.K, i.factoryByName['door knob'].factory_id, 'India got K')
    eq(i.maps[trip.trip_id].K, undefined, 'China did not')
  })

  check('sheet letter change: waits for an admin; Apply re-points it (locks kept); Ignore drops it', () => {
    const st = migrated()
    const at = (p) => st.tabs.Factories.findIndex((r) => r[0] === p)
    st.tabs.Factories[at('B')][1] = 'Arawali'
    st.tabs.Factories[at('AA')][4] = 'No'
    fresh()
    const t = L('factoryTripsForClient_')()
    eq(t.sheet_letters.map((p) => [p.letter, p.from_factory, p.to_factory, p.remove]), [['AA', 'Malani', '', true], ['B', 'Samarth', 'Arawali', false]])
    eq(t.trips[0].letters.find((l) => l.letter === 'B').factory, 'Samarth', 'not applied by itself')
    throws(() => L('resolveSheetLetter_')({ trip_id: 'T001', letter: 'Q', decision: 'apply' }, 'Brien'), /already handled/)
    L('saveFactory_')({ factory_id: 'F003', name: 'Arawali', active: 'No' }, 'Brien')
    throws(() => L('resolveSheetLetter_')({ trip_id: 'T001', letter: 'B', decision: 'apply' }, 'Brien'), /inactive/)
    L('saveFactory_')({ factory_id: 'F003', name: 'Arawali', active: 'Yes' }, 'Brien')
    L('resolveSheetLetter_')({ trip_id: 'T001', letter: 'B', decision: 'apply' }, 'Brien')
    L('resolveSheetLetter_')({ trip_id: 'T001', letter: 'AA', decision: 'ignore' }, 'Brien')
    const i = truthNow(st)
    eq([i.maps.T001.B, i.maps.T001.AA], ['F003', 'F001'])
    eq(L('ftResolve_')(i, '7000000000000000020', { current: '(B) x' }).factory, 'Arawali', 'a lock is unchanged (it was Arawali already)')
    eq([logged('sheet_letter_applied').length, logged('sheet_letter_ignored').length], [1, 1])
    fresh()
    eq(L('factoryTripsForClient_')().sheet_letters, [])
    throws(() => L('saveFactory_')({ name: 'unassigned' }, 'Brien'), /means no factory/)
  })

  check('switch: a Manage factories save from a page loaded BEFORE the MIGRATION never pours India\'s letters into China', () => {
    const st = migrationWorld()
    const loadedBefore = st.tabs.Factories.map((r) => r.slice())   // an AWB page opened tonight, before the migration (blank Notes)
    L('migrateFactoryTrips_')(false, 'Brien')
    fresh(); logRows = []
    const { trip, ids } = chinaTrip({ A: 'Guangzhou Ceramics' })
    switchTo(trip.trip_id)
    // Days later that page saves (one pickup changed): fpSaveFactories_ writes back the old table.
    const stale = loadedBefore.map((r) => r.slice())
    stale[stale.findIndex((r) => r[0] === 'B')][3] = 'Samarth pickup typed late'
    st.tabs.Factories = stale
    fresh()
    L('ftTruth_')()
    const i = truthNow(st)
    eq(Object.keys(i.maps[trip.trip_id]), ['A'], 'China keeps only its own letters')
    eq(i.maps[trip.trip_id].A, ids.A)
    eq(i.factoryByName.samarth.pickup, '', 'nothing from the stale page')
    eq([logged('trip_letter_imported').length, logged('stale_factories_save_ignored').length], [0, 1])
    eq(logRows.some((r) => /TS-TRP-37/.test(r[4]) && /before the migration/.test(r[4])), true)
    eq(L('ftPendingLetters_')(st.sheet('Factories')), [], 'nothing queued either: the whole save is stale')
    eq(i.maps.T001.G, i.factoryByName.arawali.factory_id, 'India unchanged')
    // A China (G) listing met now is pinned to China, never Arawali.
    fresh()
    L('lockListingsFrom_')([{ listing_id: '7000000000000000300', title: '(G) CHINA teapot' }], 'orders', 'system')
    const last = ledgerRows().slice(-1)[0]
    eq([last['Listing ID'], last.Source, last['Factory ID'], last['Trip ID']], ['7000000000000000300', 'pin', '', trip.trip_id])
    eq(st.tabs.Factories[1].slice(0, 2), ['A', 'Guangzhou Ceramics'], 'the view is China\'s again')
  })

  check('a page loaded before the migration, saved while India is still active, still adds its new letter to India', () => {
    const st = migrationWorld()
    const loadedBefore = st.tabs.Factories.map((r) => r.slice())
    L('migrateFactoryTrips_')(false, 'Brien')
    fresh(); logRows = []
    const stale = loadedBefore.map((r) => r.slice())
    stale.push(['K', 'Door Knob', '', '', 'Yes', ''])
    st.tabs.Factories = stale
    fresh()
    L('ftTruth_')()
    const i = truthNow(st)
    eq(i.maps.T001.K, i.factoryByName['door knob'].factory_id)
    eq(logged('stale_factories_save_ignored').length, 0)
  })

  check('a letter typed on the sheet that a CLOSED trip maps to the same factory waits for an admin; Apply adds it', () => {
    const st = migrated()
    const { trip } = chinaTrip({ A: 'Guangzhou Ceramics' })
    switchTo(trip.trip_id)
    fresh()
    L('ftTruth_')()
    st.tabs.Factories.push(['G', 'Arawali', '', '', 'Yes', ''])       // India's G = Arawali, saved back or typed
    st.tabs.Factories.push(['K', 'Door Knob', '', '', 'Yes', ''])     // a genuinely new letter for China
    fresh()
    L('ftTruth_')()
    let i = truthNow(st)
    eq([i.maps[trip.trip_id].G, !!i.maps[trip.trip_id].K], [undefined, true])
    const p = L('ftPendingLetters_')(st.sheet('Factories'))
    eq(p.map((x) => [x.letter, x.to_factory, x.added, x.seen_on, x.from_factory_id]), [['G', 'Arawali', true, 'India Dec 2026', '']])
    eq(logRows.some((r) => /TS-TRP-49/.test(r[4])), true)
    fresh()
    eq(L('factoryTripsForClient_')().sheet_letters.length, 1)
    const r = L('resolveSheetLetter_')({ trip_id: trip.trip_id, letter: 'G', decision: 'apply' }, 'Brien')
    eq(/G = Arawali added to China Dec 2026/.test(r.said), true, r.said)
    i = truthNow(st)
    eq(i.maps[trip.trip_id].G, i.factoryByName.arawali.factory_id)
  })

  check('a torn write (Manage factories writing column by column while TikShop rewrites the view) adds no clash and no lock', () => {
    const st = migrated()
    fresh(); L('ftTruth_')()
    const indiaPage = st.tabs.Factories.map((r) => r.slice())         // an AWB page loaded after the migration
    const { trip } = chinaTrip({ A: 'Guangzhou Ceramics' })
    switchTo(trip.trip_id)
    fresh(); L('ftTruth_')()
    const chinaView = st.tabs.Factories.map((r) => r.slice())
    const n = ledgerRows().length
    // Prefix and Factory from TikShop's China view; Listing IDs, Pickup, Active and Notes from the India page.
    const rowsN = Math.max(chinaView.length, indiaPage.length)
    const torn = [chinaView[0].slice()]
    for (let k = 1; k < rowsN; k++) {
      const c = chinaView[k] || ['', '', '', '', '', '']
      const d = indiaPage[k] || ['', '', '', '', '', '']
      torn.push([c[0], c[1], d[2], d[3], d[4], d[5]])
    }
    st.tabs.Factories = torn
    fresh(); logRows = []
    L('ftTruth_')()
    eq(ledgerRows().length, n, 'no clash rows, no locks: ' + JSON.stringify(ledgerRows().slice(n)))
    const i = truthNow(st)
    eq(Object.keys(i.maps[trip.trip_id]), ['A'])
    eq(L('ftResolve_')(i, '7000000000000000010', { current: '(A) INDIA Live Stream' }).factory, 'Malani')
    eq(st.tabs.Factories.map((r) => r.slice(0, 6)), chinaView.map((r) => r.slice(0, 6)), 'the view is whole again')
  })

  check('a save landing AFTER the read-back is caught: the view is read again once the fingerprint is stored', () => {
    const st = migrated()
    fresh(); L('ftTruth_')()
    const sheetNow = st.tabs.Factories.map((r) => r.slice())
    const real = gs.__lookup('ftSetMeta_')
    let fired = false
    gs.__setFn('ftSetMeta_', (sh, k, v) => {
      real(sh, k, v)
      if (!fired && k === 'tikshop_factories_view_sha') { fired = true; st.tabs.Factories[1][5] = 'late write' }
    })
    try {
      L('ftRegenerateView_')(st.ss, truthNow(st), { skipImport: true })
    } finally { gs.__setFn('ftSetMeta_', real) }
    eq(fired, true)
    eq(st.tabs.Factories[1][5], sheetNow[1][5], 'the late write was read back and the view rewritten')
    const stored = st.meta.Factories.find((m) => m.k === 'tikshop_factories_view_sha').v
    eq(stored, L('ftViewFingerprint_')(L('ftReadViewBlock_')(st.sheet('Factories')).values), 'the stored fingerprint matches the sheet')
  })

  check('clash rows are history: sorting the Listing factory tab never makes one the lock', () => {
    const st = migrated()
    const row = st.tabs.Factories.findIndex((r) => r[0] === 'B')
    st.tabs.Factories[row][2] = '7000000000000000010'                // Malani's listing typed under Samarth
    fresh(); L('ftTruth_')()
    const clash = ledgerRows().filter((x) => x['Listing ID'] === '7000000000000000010' && x.Source === 'clash')
    eq(clash.length, 1)
    // Someone sorts the tab (Factory Z to A): the clash row now sits above the real lock.
    const head = st.tabs['Listing factory'][0]
    const body = st.tabs['Listing factory'].slice(1).filter((r) => r.some((v) => v !== '' && v !== undefined))
    const fcol = head.indexOf('Factory')
    body.sort((a, b) => String(b[fcol]).localeCompare(String(a[fcol])))
    st.tabs['Listing factory'] = [head].concat(body)
    const i = truthNow(st)
    const rows = i.byListing['7000000000000000010']
    eq(rows[0].source, 'clash', 'the clash row is first in sheet order')
    const r = L('ftResolve_')(i, '7000000000000000010', { current: '(A) INDIA Live Stream' })
    eq([r.state, r.factory, r.conflict && r.conflict.source, r.conflict && r.conflict.says_factory], ['locked', 'Malani', 'sheet_edit', 'Samarth'])
    // The first form (source `sheet`, Note "clash…") and a source typed by hand are never a lock either.
    eq(L('effectiveLockOf_')([{ factory_id: 'F002', source: 'sheet', note: 'clash: x' }, { factory_id: 'F001', source: 'migration' }]).row.factory_id, 'F001')
    eq(L('effectiveLockOf_')([{ factory_id: 'F002', source: 'Typo' }]).state, 'unlocked')
  })

  check('FactoryNames: the migration ports a letter the table lacks (as tonight\'s AWB Generator reads it), and China shadows it', () => {
    const st = migrationWorld()
    st.tabs.Factories.push(['N', 'KhatriTex', '', '', 'Yes', ''])
    st.tabs.FactoryNames = [['Key', 'Name'], ['BB', 'Khatritex'], ['E', 'Arawali'], ['TT', 'Teak Works']]
    listings.push({ listing_id: '7000000000000000040', shop_id: 'HZ', product_name: '(BB) INDIA cushion' })
    listings.push({ listing_id: '7000000000000000041', shop_id: 'HZ', product_name: '(TT) INDIA stool' })
    const legacy = L('ftReadLegacyNames_')(st.ss)
    const before = L('ftPickerIndex_')(st.tabs.Factories.slice(1), legacy)
    eq(L('ftPickerResolve_')({ listingId: '7000000000000000040', product: '(BB) INDIA cushion' }, before).factory, 'KhatriTex', 'tonight, before')
    const r = L('migrateFactoryTrips_')(false, 'Brien')
    eq([r.ok, r.verify_mismatches], [true, []])
    let i = truthNow(st)
    eq([ftName(i, i.maps.T001.BB), ftName(i, i.maps.T001.TT)], ['KhatriTex', 'Teak Works'])
    eq(L('ftResolve_')(i, '7000000000000000040', {}).factory, 'KhatriTex', 'locked as the AWB Generator showed it')
    eq(i.letterRows.T001.find((l) => l.letter === 'BB').notes, 'from the FactoryNames tab')
    // China active without E or BB: the view shadows those keys, so the old reader says Unassigned, as TikShop does.
    fresh()
    const { trip } = chinaTrip({ A: 'Guangzhou Ceramics' })
    switchTo(trip.trip_id)
    fresh(); L('ftTruth_')()
    i = truthNow(st)
    i.legacyNames = legacy
    const view = L('ftNormalView_')(L('ftReadViewBlock_')(st.sheet('Factories')).values)
    eq(view.filter((x) => x[1] === 'Unassigned' && x[0]).map((x) => x[0]).sort(), ['BB', 'E', 'TT'])
    const pix = L('ftPickerIndex_')(view, legacy)
    eq(L('ftPickerResolve_')({ listingId: '7000000000000000099', product: '(E) CHINA lamp' }, pix).factory, 'Unassigned')
    eq(L('ftResolve_')(i, '7000000000000000099', { current: '(E) CHINA lamp' }).factory, 'Unassigned')
    eq(L('ftVerifyView_')(i, view, [{ listing_id: '7000000000000000040', title: '(BB) INDIA cushion' },
      { listing_id: '7000000000000000099', title: '(E) CHINA lamp' }, { listing_id: '7000000000000000098', title: '(A) CHINA vase' }]), [])
  })

  check('migration: refused over a truth tab it cannot read (nothing rewritten); the app gets the reason, not Migrate', () => {
    const st = migrated()
    const { trip } = chinaTrip({ A: 'Guangzhou Ceramics' })
    switchTo(trip.trip_id)
    st.tabs.Trips[0][st.tabs.Trips[0].indexOf('Status')] = 'State'   // a header renamed by hand
    const before = JSON.stringify([st.tabs['Factory list'], st.tabs['Trip letters']])
    const n = ledgerRows().length
    throws(() => L('migrateFactoryTrips_')(false, 'Brien'), /cannot be read .*Nothing was written/)
    throws(() => L('migrateFactoryTrips_')(true, 'Brien'), /cannot be read/)
    throws(() => L('factoryTripsJob_')({ kind: 'factoryTrips', id: 'ft-x', mode: 'apply' }), /cannot be read/)
    eq(JSON.stringify([st.tabs['Factory list'], st.tabs['Trip letters']]), before, 'F001 is still Malani')
    eq(ledgerRows().length, n)
    fresh()
    const t = L('factoryTripsForClient_')()
    eq([t.migrated, t.unreadable, /no Status column/.test(t.why)], [false, true, true])
  })

  check('migration: refused once another trip exists or India is not active (a re-run would read China\'s view as India\'s)', () => {
    const st = migrated()
    const { trip } = chinaTrip({ X: 'Foshan Lamps' })
    throws(() => L('migrateFactoryTrips_')(true, 'Brien'), /already run/, 'a Draft trip exists')
    switchTo(trip.trip_id)
    listings.push({ listing_id: '7000000000000000210', shop_id: 'HZ', product_name: '(X) China lamp' })
    fresh()
    const n = ledgerRows().length
    throws(() => L('migrateFactoryTrips_')(false, 'Brien'), /already run/)
    eq(truthNow(st).maps.T001.X, undefined, 'India never gets China\'s X')
    eq(ledgerRows().length, n)
  })

  check('order time: an India order synced after the switch locks through India; the switch also locks Order Items listings first', () => {
    const st = migrated()
    const { trip, ids } = chinaTrip({ A: 'Guangzhou Ceramics' })
    // A listing made in Seller Center and sold while India is active: only in Order Items.
    items.push({ listing_id: '7000000000000000310', product_name: '(B) sold, not in Listings', created_epoch: Math.floor(Date.now() / 1000) - 60 })
    fresh()
    const dry = L('activateTrip_')({ trip_id: trip.trip_id, expect_active_trip_id: 'T001', dry_run: true }, 'Brien')
    eq(dry.unlocked_with_letter, 1, 'counted from Order Items')
    const done = switchTo(trip.trip_id)
    eq(done.locked_first, 1)
    let i = truthNow(st)
    eq([L('ftResolve_')(i, '7000000000000000310', {}).factory, L('ftResolve_')(i, '7000000000000000310', {}).trip_id], ['Samarth', 'T001'])
    // Fixed windows: India 1–12 Dec, China from 12 Dec.
    const tr = st.tabs.Trips
    const col = (h) => tr[0].indexOf(h)
    tr[1][col('Activated at')] = '2026-12-01T00:00:00.000Z'; tr[1][col('Closed at')] = '2026-12-12T00:00:00.000Z'; tr[1][col('History')] = ''
    tr[2][col('Activated at')] = '2026-12-12T00:00:00.000Z'
    fresh()
    const epoch = (iso) => Date.parse(iso) / 1000
    L('lockFromOrderLines_')([
      { listing_id: '7000000000000000300', product_name: '(A) India rug runner', created_epoch: epoch('2026-12-11T10:00:00Z') },
      { listing_id: '7000000000000000301', product_name: '(A) China bowl', created_epoch: epoch('2026-12-12T10:00:00Z') },
      { listing_id: '7000000000000000302', product_name: '(A) before any trip', created_epoch: epoch('2026-11-20T10:00:00Z') },
    ], 'background sync')
    i = truthNow(st)
    const got = (id) => { const r = L('ftResolve_')(i, id, {}); return [r.factory, r.trip_id] }
    eq(got('7000000000000000300'), ['Malani', 'T001'], 'placed 11 Dec, India was active')
    eq(got('7000000000000000301'), ['Guangzhou Ceramics', trip.trip_id])
    eq(got('7000000000000000302'), ['Malani', 'T001'], 'older than every trip: the first trip')
    eq(ids.A, i.maps[trip.trip_id].A)
    // The window of a closed trip is kept when it is closed.
    fresh()
    switchTo('T001', trip.trip_id)
    const hist = st.rows('Trips').find((x) => x['Trip ID'] === trip.trip_id).History
    eq(/^2026-12-12T00:00:00.000Z>/.test(hist), true, hist)
  })

  check('AWB reader parity: "G: …" titles and pick-code letters lock at migration; pinned ids say Unassigned in the AWB reader too', () => {
    const st = migrationWorld()
    listings.push({ listing_id: '7000000000000000400', shop_id: 'HZ', product_name: 'G: India lamp' })
    listings.push({ listing_id: '7000000000000000402', shop_id: 'HZ', product_name: '(Z) India odd' })
    items.push({ listing_id: '7000000000000000401', product_name: 'Brass bowl', variation: 'G12 Large', seller_sku: '', created_epoch: 8 })
    gs.invalidateRead_()
    const r = L('migrateFactoryTrips_')(false, 'Brien')
    eq(r.ok, true, JSON.stringify(r.verify_mismatches))
    const row = (id) => ledgerRows().find((x) => x['Listing ID'] === id)
    eq([row('7000000000000000400').Factory, row('7000000000000000400').Letter], ['Arawali', 'G'])
    eq([row('7000000000000000401').Factory, row('7000000000000000401').Note], ['Arawali', 'pick code letters'])
    eq(row('7000000000000000402').Source, 'pin')
    fresh(); logRows = []
    const { trip } = chinaTrip({ G: 'Foshan Lamps', Z: 'Yiwu Rugs' })
    switchTo(trip.trip_id)
    // The AWB Generator's reader (picker.js, ported) on the view after the switch:
    const pix = L('ftPickerIndex_')(st.tabs.Factories.slice(1).map((x) => x.slice(0, 6)))
    const awb = (it) => L('ftPickerResolve_')(it, pix).factory
    eq(awb({ listingId: '7000000000000000400', product: 'G: India lamp' }), 'Arawali')
    eq(awb({ listingId: '7000000000000000401', product: 'Brass bowl', code: 'G12' }), 'Arawali')
    eq(awb({ listingId: '7000000000000000402', product: '(Z) India odd' }), 'Unassigned', 'as TikShop says, not China\'s Z')
    eq(awb({ listingId: '7000000000000000499', product: '(G) China lamp' }), 'Foshan Lamps')
    // And the verify catches a disagreement: a view without the Unassigned row.
    const i = truthNow(st)
    const noRow = st.tabs.Factories.slice(1).map((x) => x.slice(0, 6)).filter((x) => x[1] !== 'Unassigned')
    eq(L('ftVerifyView_')(i, noRow, [{ listing_id: '7000000000000000402', title: '(Z) India odd' }]).map((m) => [m.lock, m.old_reader]),
      [['Unassigned', 'Yiwu Rugs']])
  })

  check('ledger past 1000 rows: the migration grows the tab, ids stay text, and a later appendRow stays text', () => {
    reset()
    const st = makeSS({ Factories: LEGACY([['A', 'Malani']]) }, true)
    open(st)
    listings = Array.from({ length: 1100 }, (_, k) => ({ listing_id: String(7200000000000000000n + BigInt(k)), shop_id: 'HZ', product_name: '(A) INDIA ' + k }))
    gs.invalidateRead_()
    const r = L('migrateFactoryTrips_')(false, 'Brien')
    eq([r.ok, r.locks_added], [true, 1100])
    eq(ledgerRows().every((x) => typeof x['Listing ID'] === 'string'), true)
    fresh()
    L('lockListingsFrom_')([{ listing_id: '7200000000000009999', title: '(A) later' }], 'added', 'Ela')
    const last = ledgerRows().slice(-1)[0]
    eq([typeof last['Listing ID'], last['Listing ID']], ['string', '7200000000000009999'])
    eq(L('ftReadTruth_')(st.ss).truth.ledger.length, 1101, 'every row reads back')
  })

  check('API: every factory-trip write is admin only, in WRITE_ACTIONS, and the client list matches', () => {
    const api = fs.readFileSync(path.join(DIR, 'Api.gs'), 'utf8')
    const writes = ['saveFactory', 'saveTrip', 'activateTrip', 'changeListingFactory', 'lockListings', 'migrateFactoryTrips', 'rebuildFactoriesView', 'resolveSheetLetter']
    writes.forEach((a) => {
      eq(gs.WRITE_ACTIONS[a], 1, a)
      const block = api.slice(api.indexOf("case '" + a + "':"), api.indexOf("case '" + a + "':") + 200)
      eq(/if \(!isAdminNow_\(user\)\) return json_\(\{ error: 'Admins only\.' \}, 403\);/.test(block), true, a + ' is admin only')
    })
    eq(gs.WRITE_ACTIONS.factoryTrips, undefined, 'a read')
    eq(gs.WRITE_ACTIONS.listingFactories, undefined, 'a read')
  })

  delete SSA.openById
  gs.__setSheetImpl(savedSheetFt)
  gs.__setFn('FT_MEMO_', null)
  gs.__resetFactoryMemo()
  CACHE.store = {}
  authState.props = {}
}


console.log('\nRates from the Profit Calculator sheet (Rates.gs)')
{
  const L = (name) => gs.__lookup(name)
  // Settings!A:B as the sheet held it on 19 Dec 2026, raw values.
  const SETTINGS = [
    ['SETTINGS  ·  every rate the calculator uses', ''], ['Gold cells are inputs.', ''], ['SETTING', 'VALUE'],
    ['USD to SGD rate', 1.3], ['CNY per SGD (1 SGD buys this many CNY)', 5.15],
    ['TikTok platform commission (Furniture, BXP)', 0.07085], ['LIVE Xtra package', 0.0327], ['Transaction fee', 0.0327],
    ['BXP Coins Cashback fee', 0.0545], ['BXP Coins Cashback cap per item', 30], ['Affiliate commission', 0.17],
    ['Affiliate commission - Streamer', 0.15], ['Affiliate commission - TAP', 0.17], ['Affiliate commission - TSP', 0.2],
    ['Output GST on sale', 0.09], ['Minimum net margin, price S$100 and up', 0.35], ['RSP rounding', 'S$100+: ends in 8'],
    ['Bulky furniture: small if CBM below', 0.4], ['Bulky furniture: medium if CBM below', 0.8],
    ['Bulky delivery - small', 30], ['Bulky delivery - medium', 60], ['Bulky delivery - large', 90],
    ['Sea freight per CBM', 4000 / 68], ['Agent fee on cost price', 0.05], ['Transport per piece (USD)', 10],
    ['Minimum net margin, price under S$100', 0.35], ['Percentage deductions before the capped cashback', 0.30625],
    ['Cashback fee = MIN(price x cashback %, cap).', ''], ['', ''],
    ['J&T LAST-MILE (TikTok Shop SG Standard Delivery)', 'SELLER FEE'],
    ['J&T: up to 1.00 kg', 2.03], ['J&T: up to 5.00 kg', 2.87], ['J&T: up to 10.00 kg', 3.38],
    ['J&T: up to 20.00 kg', 5.42], ['J&T: up to 30.00 kg', 10],
  ]
  const rows = () => SETTINGS.map((r) => r.slice())
  const setRows = (fn) => gs.__setFn('readRatesSheetRows_', fn)
  const origRows = gs.__lookup('readRatesSheetRows_')
  const origLog = gs.__lookup('logEvent_'), origWarn = gs.__lookup('warn_')
  let logs = [], warns = [], reads = 0
  gs.__setFn('logEvent_', function (actor, action, shop, detail, result) { logs.push([action, detail, result]) })
  gs.__setFn('warn_', function (code, detail) { warns.push([code, detail]) })
  const fresh = () => { CACHE.store = {}; logs = []; warns = []; reads = 0 }
  // 'Settings - MY'!A:B as the sheet holds it on 20 Dec 2026 (values raw, as getValues gives them).
  const MY_ROWS = [
    ['SETTINGS - MY  ·  every Malaysia rate', ''], ['Gold cells are inputs.', ''], ['SETTING', 'VALUE'],
    ['MYR per SGD (RM for S$1)', 3.21], ['TikTok MY commission, Home Decor, non-BXP', 0.1404],
    ['TikTok MY commission, Home Decor, BXP', 0.1134], ['TikTok MY BXP fee', 0.0486], ['TikTok MY transaction fee', 0.0378],
    ['TikTok MY platform support fee per order (RM)', 0.54], ['SST included in TikTok MY fees', 0.08],
    ['Shipping SST on the actual shipping fee', 0.06], ['Isis agency commission (MY)', 0.1], ['Affiliate commission (MY)', 0.17],
    ['Affiliate commission - Streamer', 0.15], ['Affiliate commission - TAP', 0.17], ['Affiliate commission - TSP', 0.2],
    ['Target net margin (MY)', 0.35], ['Sourcing agent fee (MY, when switched on)', 0.05],
    ['Sea freight China to Malaysia (CNY per CBM)', 780], ['Malaysian sales tax at import, wall art (reference)', 0.1],
    ['Import duty without Form E, prints and frames (reference)', 0.2], ['Default returns we pay for', 0], [],
    ['TIKTOK SHOP MY PARCEL RULES', 'VALUE'], ['Volumetric divisor (L x W x H / this)', 5000], ['Chargeable weight minimum (kg)', 1],
    ['Standard parcel limit (kg)', 15], ['Max side (cm)', 150], ['Max L + W + H (cm)', 300], [],
    ['J&T MALAYSIA RATE CARD (RM, before SST)', 'VALUE'], ['J&T MY Peninsular: up to 3 kg', 10], ['J&T MY Peninsular: 4 kg', 11.66],
    ['J&T MY Peninsular: each kg above 4 kg', 1.06], ['J&T MY to Sabah / Sarawak: first 1 kg', 15.9],
    ['J&T MY within East Malaysia: first 1 kg', 16.96], ['J&T MY East Malaysia: each 0.5 kg above 1 kg', 6.36], [],
    ['JD WAREHOUSE MALAYSIA (RM, before SST)', 'VALUE'], ['JD inbound inspect and putaway per piece', 0.54],
    ['JD outbound pick and pack per piece', 0.97], ['JD packaging per piece', 0.85], ['JD storage per CBM per day', 1.2],
    ['JD storage days per piece', 30], ['JD peak season surcharge (share of storage)', 0.1],
    ['JD return inspect and putaway per returned piece', 2], ['JD SST on every charge', 0.06], [],
    ['PAINTING SIZES (carton = what TikTok weighs; stock = what JD stores)', 'VALUE'],
  ]
  for (const [name, carton, box, stock] of [
    ['60\u00d760', 4.84, [62.5, 62.5, 6], [61, 61, 4]], ['60\u00d790', 6.12, [92.5, 62.5, 6], [91, 61, 4]],
    ['80\u00d7120', 10.14, [122.5, 82.5, 6], [121, 81, 4]], ['100\u00d7100', 11.21, [102.5, 102.5, 6], [101, 101, 4]],
    ['160\u00d760', 10.36, [162.5, 62.5, 6], [161, 61, 4]], ['140\u00d770', 10.36, [162.5, 62.5, 6], [141, 71, 4]],
  ]) {
    MY_ROWS.push(['Painting ' + name + ': carton + padding (RM)', carton])
    ;['L', 'W', 'H'].forEach((s, i) => MY_ROWS.push(['Painting ' + name + ': carton ' + s + ' (cm)', box[i]]))
    ;['L', 'W', 'H'].forEach((s, i) => MY_ROWS.push(['Painting ' + name + ': stock ' + s + ' (cm)', stock[i]]))
  }
  const myRows = () => MY_ROWS.map((r) => r.slice())
  const setMyRows = (fn) => gs.__setFn('readMyRatesSheetRows_', fn)
  const origMyRows = gs.__lookup('readMyRatesSheetRows_')
  setMyRows(() => myRows())

  check('every rate is read from the sheet, raw: 7.085% stays 0.07085, not the 7.09% it shows', () => {
    const p = L('parseRatesRows_')(rows())
    eq(p.problems, [])
    eq(p.values, L('RATES_DEFAULTS'), 'the sheet today equals the code defaults')
    eq(p.values.commission, 0.07085)
  })

  check('rows are found by label, so a row inserted above shifts nothing', () => {
    const r = rows(); r.splice(4, 0, ['MYR per SGD', 3.4], ['', ''])
    r.find((x) => x[0] === 'USD to SGD rate')[1] = 1.32
    const p = L('parseRatesRows_')(r)
    eq([p.problems, p.values.fx, p.values.cnyPerSgd, p.values.commission], [[], 1.32, 5.15, 0.07085])
  })

  check('a rate out of range or missing is a problem, and keeps the last good value, else the default', () => {
    const r = rows().filter((x) => x[0] !== 'Transaction fee')
    r.find((x) => x[0] === 'USD to SGD rate')[1] = 130 // a typo: 130 for 1.30
    const p = L('parseRatesRows_')(r)
    eq(p.problems.length, 2)
    eq(/fx: 130 is outside 0.5 to 3/.test(p.problems.join()), true, p.problems.join())
    eq(/transaction: no row/.test(p.problems.join()), true)
    const withGood = L('mergeRates_')(p, Object.assign({}, L('RATES_DEFAULTS'), { fx: 1.31, transaction: 0.03 }))
    eq([withGood.rates.fx, withGood.rates.transaction, withGood.source], [1.31, 0.03, 'cache'])
    const noGood = L('mergeRates_')(p, null)
    eq([noGood.rates.fx, noGood.rates.transaction, noGood.source], [1.3, 0.0327, 'default'])
    eq(L('mergeRates_')(L('parseRatesRows_')(rows()), null).source, 'sheet')
  })

  check('readRates_: one sheet read per ten minutes, and a changed rate is one Log row', () => {
    fresh()
    setRows(() => { reads++; return rows() })
    const a = L('readRates_')()
    eq([a.source, a.warnings, a.rates.fx, reads, logs.length, warns.length], ['sheet', [], 1.3, 1, 0, 0])
    eq(CACHE.ttl['rates:v2:merged'], 600)
    eq(CACHE.ttl['rates:v2:good'], 21600)
    L('readRates_')()
    eq(reads, 1, 'served from the cache')
    // The owner changes fx; the cached answer expires.
    delete CACHE.store['rates:v2:merged']
    setRows(() => { reads++; const r = rows(); r[3][1] = 1.32; return r })
    const b = L('readRates_')()
    eq([b.rates.fx, b.source], [1.32, 'sheet'])
    eq(logs, [['rates', 'rates: fx 1.3 -> 1.32', 'ok']])
    delete CACHE.store['rates:v2:merged']
    L('readRates_')()
    eq(logs.length, 1, 'unchanged: no second row')
  })

  check('affiliate is the row labelled exactly so, wherever the Streamer/TAP/TSP rows sit', () => {
    const r = rows()
    const base = r.findIndex((x) => x[0] === 'Affiliate commission')
    const [baseRow] = r.splice(base, 1)
    r.push(baseRow) // sorted below its three variants
    eq(L('parseRatesRows_')(r).values.affiliate, 0.17)
    const noBase = rows().filter((x) => x[0] !== 'Affiliate commission')
    const p = L('parseRatesRows_')(noBase)
    eq([p.values.affiliate, /affiliate: no row/.test(p.problems.join())], [undefined, true], 'never 0.15 or 0.20 by row order')
  })

  check('a prefix label that two rows start with is a problem, not a guess by row order', () => {
    const r = rows()
    r.find((x) => x[0] === 'Transaction fee')[0] = 'Transaction fee (TikTok)'
    r.push(['Transaction fee (old)', 0.03])
    const p = L('parseRatesRows_')(r)
    eq([p.values.transaction, /transaction: 2 rows start with/.test(p.problems.join())], [undefined, true])
    const one = rows(); one.find((x) => x[0] === 'Transaction fee')[0] = 'Transaction fee (TikTok)'
    eq(L('parseRatesRows_')(one).values.transaction, 0.0327, 'a single row that starts with the label still matches')
  })

  check('J&T card and bulky thresholds and fees come from the sheet too', () => {
    const r = rows()
    r.find((x) => x[0] === 'J&T: up to 5.00 kg')[1] = 3.1
    r.find((x) => x[0] === 'Bulky furniture: small if CBM below')[1] = 0.5
    r.find((x) => x[0] === 'Bulky delivery - large')[1] = 120
    const p = L('parseRatesRows_')(r)
    eq([p.problems, p.values.jnt5, p.values.bulkySmallBelow, p.values.bulkyLarge, p.values.jntHeavy], [[], 3.1, 0.5, 120, 10])
  })

  check('readRates_: defaults served on a cold cache are never stored as last good, so later answers still say default', () => {
    fresh()
    setRows(() => { throw new Error('timeout') })
    eq(L('readRates_')().source, 'default')
    eq(CACHE.store['rates:v2:good'], undefined, 'nothing read from the sheet, nothing kept')
    delete CACHE.store['rates:v2:merged']
    eq(L('readRates_')().source, 'default', 'not "cache" ten minutes later')
  })

  check('readRates_: a held-over value expires six hours after it was read, however often it is rewritten', () => {
    fresh()
    const realNow = Date.now
    let t = Date.UTC(2026, 11, 19, 0, 0, 0)
    Date.now = () => t
    try {
      setRows(() => { const r = rows(); r[3][1] = 1.32; return r })
      L('readRates_')()
      setRows(() => { const r = rows(); r[3][1] = 'oops'; return r })
      for (let i = 1; i <= 35; i++) { // every ten minutes for 5 h 50 min
        t += 600000; delete CACHE.store['rates:v2:merged']
        const a = L('readRates_')()
        eq([a.rates.fx, a.source], [1.32, 'cache'])
      }
      t += 20 * 60000; delete CACHE.store['rates:v2:merged']
      const late = L('readRates_')()
      eq([late.rates.fx, late.source], [1.3, 'default'], 'six hours on, the built-in figure, said so')
    } finally { Date.now = realNow }
  })

  check('readRates_: a cache eviction does not log a change the sheet never made', () => {
    fresh()
    setRows(() => { const r = rows(); r[3][1] = 1.32; return r })
    L('readRates_')()
    eq(logs.length, 0, 'first read: nothing to compare with')
    CACHE.store = {} // evicted
    L('readRates_')()
    eq(logs.length, 0, 'fx is still 1.32 on the sheet: no "1.3 -> 1.32" row')
  })

  check('readRates_: a bad value warns once (TS-RAT-01) and keeps the last good value', () => {
    fresh()
    setRows(() => rows())
    L('readRates_')()
    delete CACHE.store['rates:v2:merged']
    setRows(() => { const r = rows(); r[4][1] = 'five'; return r })
    const a = L('readRates_')()
    eq([a.source, a.rates.cnyPerSgd, warns.length, warns[0][0]], ['cache', 5.15, 1, 'TS-RAT-01'])
    eq(a.warnings, ['cnyPerSgd: not a number (five)'])
    delete CACHE.store['rates:v2:merged']
    L('readRates_')()
    eq(warns.length, 1, 'the same problem is not logged again')
  })

  check('readRates_: an unreadable sheet serves the defaults (TS-RAT-02) and never throws', () => {
    fresh()
    setRows(() => { throw new Error('You do not have permission') })
    const a = L('readRates_')()
    eq([a.source, a.rates, warns.map((w) => w[0])], ['default', L('RATES_DEFAULTS'), ['TS-RAT-02']])
    eq(/could not be read: You do not have permission/.test(a.warnings[0]), true)
  })

  check('API: rates is answered with no sign-in; nothing else became anonymous', () => {
    fresh()
    setRows(() => rows())
    const out = JSON.parse(gs.handle_({ parameter: { action: 'rates' } }, 'GET').text)
    eq([out._status, out.source, out.rates.cashbackCap, typeof out.asOf], [undefined, 'sheet', 30, 'string'])
    eq(JSON.stringify(out).indexOf(L('RATES_SHEET_ID')), -1, 'the sheet id never leaves the backend')
    eq(Object.keys(L('ANONYMOUS_ACTIONS')).sort(), ['ping', 'rates'])
    eq(gs.OPEN_ACTIONS.rates, undefined)
    eq(gs.WRITE_ACTIONS.rates, undefined)
    for (const action of ['skus', 'listings', 'users', 'factories', 'orderSummary']) {
      const r = JSON.parse(gs.handle_({ parameter: { action } }, 'GET').text)
      eq(r._status, 401, action + ' still needs sign-in')
    }
  })

  check('MY: every Settings - MY rate is read by exact label, and the sheet today equals the code defaults', () => {
    const spec = L('RATES_MY_SPEC')
    const p = L('parseRatesRows_')(myRows(), spec)
    eq(p.problems, [])
    eq(p.values, L('RATES_MY_DEFAULTS'))
    eq([spec.length, p.values['size140x70_carton'], p.values['size140x70_stockW'], p.values.affTsp], [38 + 6 * 7, 10.36, 71, 0.2])
  })

  check('MY: a prefix twin never matches ("Affiliate commission (MY)" is not "... - TAP")', () => {
    const r = myRows().filter((x) => x[0] !== 'Affiliate commission (MY)')
    r.push(['Affiliate commission (MY) old', 0.3])
    const p = L('parseRatesRows_')(r, L('RATES_MY_SPEC'))
    eq([p.values.affiliate, /affiliate: no row/.test(p.problems.join())], [undefined, true])
    const t = myRows(); t.find((x) => x[0] === 'JD storage per CBM per day')[0] = 'JD storage per CBM per day (new)'
    eq(L('parseRatesRows_')(t, L('RATES_MY_SPEC')).values.jdStoragePerCbmDay, undefined, 'exact only')
  })

  check('MY: out of range keeps the last good value, else the default; a default is never stored as good', () => {
    fresh()
    setRows(() => rows())
    setMyRows(() => { const r = myRows(); r.find((x) => x[0] === 'Target net margin (MY)')[1] = 35; return r })
    const a = L('readRates_')()
    eq([a.my.source, a.my.rates.target, a.source], ['default', 0.35, 'sheet'], 'MY problems never touch the SG source')
    eq(/target: 35 is outside 0.05 to 0.8/.test(a.my.warnings.join()), true)
    eq(warns.map((w) => [w[0], /^Rates MY: /.test(w[1])]), [['TS-RAT-03', true]])
    eq(CACHE.store['rates:v1:my:good'] && JSON.parse(CACHE.store['rates:v1:my:good']).target, undefined, 'the default is not kept as good')
    // The owner fixes it to 30%; then a later read breaks it again: 0.3 is held over.
    delete CACHE.store['rates:v2:merged']
    setMyRows(() => { const r = myRows(); r.find((x) => x[0] === 'Target net margin (MY)')[1] = 0.3; return r })
    const b = L('readRates_')()
    eq([b.my.source, b.my.rates.target], ['sheet', 0.3])
    eq(logs.filter((l) => /rates MY/.test(l[1])).length, 0, 'nothing good to compare with before')
    delete CACHE.store['rates:v2:merged']
    setMyRows(() => { const r = myRows(); r.find((x) => x[0] === 'Target net margin (MY)')[1] = 'x'; return r })
    const c = L('readRates_')()
    eq([c.my.source, c.my.rates.target], ['cache', 0.3])
    delete CACHE.store['rates:v2:merged']
    setMyRows(() => { const r = myRows(); r.find((x) => x[0] === 'Target net margin (MY)')[1] = 0.32; return r })
    L('readRates_')()
    eq(logs.filter((l) => /rates MY/.test(l[1])).map((l) => l[1]), ['rates MY: target 0.3 -> 0.32'])
  })

  check('MY: a missing tab serves the MY defaults (TS-RAT-04, "Rates MY:") and leaves Singapore alone', () => {
    fresh()
    setRows(() => rows())
    setMyRows(() => { throw new Error('no tab named Settings - MY') })
    const a = L('readRates_')()
    eq([a.source, a.warnings, a.my.source, a.my.rates], ['sheet', [], 'default', L('RATES_MY_DEFAULTS')])
    eq(warns.map((w) => w[0]), ['TS-RAT-04'])
    eq(/^Rates MY: the Settings - MY tab could not be read/.test(warns[0][1]), true)
    setMyRows(() => myRows())
  })

  check('SG answer shape unchanged: rates keeps every key, plus the three affiliate types; my sits beside it', () => {
    fresh()
    setRows(() => rows())
    const out = JSON.parse(gs.handle_({ parameter: { action: 'rates' } }, 'GET').text)
    eq([out.rates.affiliate, out.rates.affStreamer, out.rates.affTap, out.rates.affTsp], [0.17, 0.15, 0.17, 0.2])
    eq([out.my.source, out.my.rates.myrPerSgd, out.my.rates.size60x60_carton], ['sheet', 3.21, 4.84])
    eq(Object.keys(out).sort(), ['asOf', 'my', 'rates', 'source', 'warnings'])
  })

  setRows(origRows)
  setMyRows(origMyRows)
  gs.__setFn('logEvent_', origLog)
  gs.__setFn('warn_', origWarn)
  CACHE.store = {}
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n')
process.exit(fail ? 1 : 0)
