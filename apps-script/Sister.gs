/**
 * Sister deploy: the backend also updates the Scheduler and the AWB Generator.
 *
 * Why
 * ---
 * Brien, 9 Dec 2026: "Yes to self update. U should be able to update
 * yourself." The Scheduler and the AWB Generator are two other Apps Script
 * projects of his, built from the PRIVATE repository
 * brienchua818/delivery-scheduler. Every change to them waited for him to
 * paste files into the editor and move each web-app deployment by hand.
 * This backend already deploys itself through the Apps Script API as him
 * (AutoDeploy.gs), with the script.projects and script.deployments scopes, so
 * it can deploy them too.
 *
 * Why encrypted
 * -------------
 * This repository is PUBLIC; delivery-scheduler is not. So its code reaches
 * this backend only encrypted, under a key that exists in two places: Script
 * Property SISTER_DEPLOY_KEY, and one private file in Brien's Drive named
 * "TikShop sister-deploy key (do not share)", which Claude reads (Google Drive
 * connector) to encrypt with delivery-scheduler/tools/publish_sister.py.
 *
 *   apps-script/sister/DEPLOY.json   public manifest: per project its name,
 *                                    scriptId, build, mode, expected number of
 *                                    web-app deployments, the blob's file name
 *                                    and sha256, and each file's name, type
 *                                    and plaintext sha256. No code.
 *   apps-script/sister/<name>.enc    base64 of  "SDv1" | nonce(16) | ct | tag(32)
 *
 * The cipher, with only what Apps Script offers (HMAC-SHA256, SHA-256; no AES):
 *   Kenc = HMAC(K, "enc"),  Kmac = HMAC(K, "mac")
 *   keystream block i = HMAC(Kenc, nonce | uint32be(i)), 32 bytes each
 *   ct  = plaintext XOR keystream          (HMAC as a PRF in counter mode)
 *   tag = HMAC(Kmac, nonce | ct)           (encrypt-then-MAC, the whole blob)
 * The tag is checked, in constant time, BEFORE anything is decrypted; then
 * every file's sha256 against the manifest. The plaintext also names the
 * scriptId, build, mode and creation time, so a blob cannot be replayed onto
 * the other project, under another build or mode, or older than the last one
 * applied (the manifest itself is not secret and not signed).
 *
 * The run
 * -------
 * autoDeployTick calls runSisterDeploy_() after a 'current' tick, beside
 * runOneOffJob_(). It never throws. With no key yet it makes one (and the
 * Drive file) first: that is all it does while the manifest lists nothing.
 * Then at most ONE project with work per tick (the run stays well inside six
 * minutes), and only a scriptId on SISTER_ALLOWED:
 *
 *   preview  verify the blob, GET content and deployments, log what would
 *            change. Writes nothing to the project.
 *   apply    verify the blob; GET content; GET deployments (count must match
 *            the manifest); PUT content with ONLY the named files replaced or
 *            added (appsscript.json and every other file sent back as they
 *            are); POST a version; PUT every versioned web-app deployment to
 *            it, keeping its manifest file name and description; then read
 *            content and deployments back. Any failure before every
 *            deployment moved puts back the ones that moved and the old
 *            files, and logs which moved.
 *
 * Each step is a Log tab row, actor 'sister-deploy'. A failure is tried again
 * at most once an hour for the same build. State is ONE Script Property,
 * SISTER_DEPLOY (JSON); the key is the other. The key is never logged,
 * returned, or written anywhere but that property and that Drive file.
 */

var SISTER_MANIFEST_URL = 'https://raw.githubusercontent.com/brienchua818/tiktokshop/main/apps-script/sister/DEPLOY.json';
var SISTER_BLOB_BASE = 'https://raw.githubusercontent.com/brienchua818/tiktokshop/main/apps-script/sister/';
var SISTER_KEY_PROP = 'SISTER_DEPLOY_KEY';
var SISTER_STATE_KEY = 'SISTER_DEPLOY';
var SISTER_KEY_FILE_NAME = 'TikShop sister-deploy key (do not share)';
var SISTER_FORMAT = 'sister-deploy-v1';
var SISTER_MAGIC = 'SDv1';

/**
 * The only projects this backend will ever write to, fixed in code. A
 * manifest naming any other scriptId is refused, whatever else it says.
 */
var SISTER_ALLOWED = {
  '1xXu1aHkg4hLGF8BNS_7hGqF6yVh5GUFp4ORv46Nztg3SW46zfDSw4lAM': 'Scheduler',
  '1veTZulNs9dT0MwhXDJ-FOrh4GLByt40r8-empZWOfsjniIqHSTyLwOER': 'AWB Generator'
};

/**
 * Whether `scriptId` is one of SISTER_ALLOWED's OWN keys. A plain lookup
 * would also let inherited names through ('constructor', 'toString',
 * '__proto__'), and the allow-list must hold even when everything else is wrong.
 */
function sisterAllowed_(scriptId) {
  return typeof scriptId === 'string' && Object.prototype.hasOwnProperty.call(SISTER_ALLOWED, scriptId);
}

/** A failed build is tried again after this long, not on every tick. */
var SISTER_RETRY_MS = 60 * 60 * 1000;
/**
 * One run's claim, so two overlapping ticks never deploy the same project.
 * Longer than the six-minute execution limit, so the claim outlives a run
 * Apps Script kills (whose finally never runs).
 */
var SISTER_CLAIM_MS = 7 * 60 * 1000;
/**
 * No write is started this late into a run; the next tick picks it up. Three
 * minutes leaves the content PUT, the version and each deployment move about
 * a minute each before the six-minute limit.
 */
var SISTER_WRITE_BY_MS = 3 * 60 * 1000;
/** A bigger blob is refused: about 4x the Scheduler's 800 KB. */
var SISTER_MAX_BLOB_CHARS = 4 * 1024 * 1024;

/** Called by autoDeployTick when the code is current. Never throws; never returns the key. */
function runSisterDeploy_(startedAt) {
  var t0 = startedAt || Date.now();
  try {
    var key = ensureSisterKey_();
    var manifest = fetchSisterManifest_();
    if (!manifest || !manifest.projects.length) return { status: 'none', key: !!key };
    if (!key) return { status: 'nokey' };
    var state = readSisterState_();
    var now = Date.now();
    var due = manifest.projects.filter(function (p) { return sisterDue_(p, state, now); });
    if (!due.length) return { status: 'current' };
    var claimed = updateSisterState_(function (s) {
      if (s.busyUntil && s.busyUntil > now) return false;
      s.busyUntil = now + SISTER_CLAIM_MS;
    });
    if (!claimed) return { status: 'busy' };
    try {
      try {
        checkRepoIdentity_(now);
      } catch (e) {
        // GitHub's weather (rate limit, 5xx): asked again next tick, quietly.
        if (e && e.retry) return { status: 'retry', code: codeOf_(e) };
        throw e;
      }
      return sisterProject_(due[0], key, t0);
    } finally {
      saveSisterState_(function (s) { s.busyUntil = 0; });
    }
  } catch (e) {
    var line = '[' + codeOf_(e) + '] ' + (e && e.message ? e.message : e);
    try {
      // The same refusal (a broken manifest, a damaged key) once an hour, not every five minutes.
      var fresh = updateSisterState_(function (s) {
        if (s.lastError === line && s.lastErrorAt && Date.now() - s.lastErrorAt < SISTER_RETRY_MS) return false;
        s.lastError = line;
        s.lastErrorAt = Date.now();
      }, 10000);
      if (fresh) logEvent_('sister-deploy', 'error', '', line, 'error', 1000);
      else console.warn('sister-deploy: ' + line);
    } catch (ignored) { /* never throw into the deploy trigger */ }
    return { status: 'error', code: codeOf_(e) };
  }
}

// ── the key ───────────────────────────────────────────────────────────

/**
 * The key as signed bytes, made on the first run that finds none, and its
 * Drive file made once. Never replaced: a project whose property is damaged
 * is refused until someone deletes the property by hand.
 */
function ensureSisterKey_() {
  var props = PropertiesService.getScriptProperties();
  var hex = props.getProperty(SISTER_KEY_PROP);
  if (!hex) {
    // Under the lock, re-read: two ticks must not each make a different key.
    withScriptLockOptional_(10000, function () {
      hex = props.getProperty(SISTER_KEY_PROP);
      if (!hex) {
        hex = newSisterKeyHex_();
        props.setProperty(SISTER_KEY_PROP, hex);
      }
    });
    if (!hex) return null; // the lock was busy; the next tick makes it
  }
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw fail_('TS-SIS-01', 'Script Property ' + SISTER_KEY_PROP + ' is not 64 hex characters, so it is not a ' +
      'sister-deploy key. It is never replaced by itself: delete the property by hand to make a new one ' +
      '(then the old Drive file is stale and every blob must be published again).');
  }
  var state = readSisterState_();
  if (!state.keyFileId && !(state.keyFileFailAt && Date.now() - state.keyFileFailAt < SISTER_RETRY_MS)) {
    writeSisterKeyFile_(hex);
  }
  return bytesOfHex_(hex);
}

/**
 * 32 random bytes. Utilities.getUuid() is a version-4 UUID (122 random bits
 * from Java's SecureRandom); four of them, hashed, are 256 bits of key.
 */
function newSisterKeyHex_() {
  var material = [Utilities.getUuid(), Utilities.getUuid(), Utilities.getUuid(), Utilities.getUuid(),
    String(Date.now()), String(Math.random())].join('|');
  return textSha256_(material);
}

/**
 * The id of a Drive file, not in the trash, already named SISTER_KEY_FILE_NAME
 * and holding this key: made by an earlier run whose state write did not get
 * through. '' when there is none (or Drive cannot say).
 */
function findSisterKeyFile_(hex) {
  try {
    var it = DriveApp.getFilesByName(SISTER_KEY_FILE_NAME);
    while (it.hasNext()) {
      var f = it.next();
      if (f.isTrashed && f.isTrashed()) continue;
      if (String(f.getBlob().getDataAsString('UTF-8')).indexOf('\n' + hex + '\n') >= 0) return f.getId();
    }
  } catch (e) {
    console.warn('sister-deploy: could not look for an existing key file: ' + String((e && e.message) || e).slice(0, 200));
  }
  return '';
}

/**
 * The one copy outside Script Properties: a private file in the owner's Drive.
 * Logs its id, never the key. An earlier copy of this key (state not saved
 * then) is reused, never made again.
 */
function writeSisterKeyFile_(hex) {
  var found = findSisterKeyFile_(hex);
  if (found) {
    var kept = saveSisterState_(function (s) { s.keyFileId = found; s.keyFileAt = Date.now(); s.keyFileFailAt = 0; });
    if (!kept) {
      console.warn('sister-deploy: key file ' + found + ' found again; its id is still not saved');
      return found;
    }
    logEvent_('sister-deploy', 'key', '', 'The sister-deploy key\'s Drive file "' + SISTER_KEY_FILE_NAME + '" already ' +
      'exists, file id ' + found + '; recorded it (no second copy made). The key itself is not logged.', 'ok');
    return found;
  }
  var id = '';
  try {
    var file = DriveApp.createFile(SISTER_KEY_FILE_NAME,
      'TikShop sister-deploy key. Do not share, move to a shared drive, or paste anywhere.\n' +
      'It lets the TikShop backend decrypt the Scheduler and AWB Generator code it deploys.\n' +
      'Made ' + new Date().toISOString() + ' by the TikShop backend (Sister.gs).\n\n' + hex + '\n');
    id = file.getId();
  } catch (e) {
    var code = 'TS-SIS-02';
    saveSisterState_(function (s) { s.keyFileFailAt = Date.now(); });
    logEvent_('sister-deploy', 'key', '', '[' + code + '] The sister-deploy key exists but its Drive file could not be ' +
      'made: ' + String((e && e.message) || e).slice(0, 200) + '. Tried again in an hour.', 'error');
    return '';
  }
  var saved = saveSisterState_(function (s) { s.keyFileId = id; s.keyFileAt = Date.now(); s.keyFileFailAt = 0; });
  logEvent_('sister-deploy', 'key', '', 'Made the sister-deploy key and saved it in your Drive as "' +
    SISTER_KEY_FILE_NAME + '", file id ' + id + ' (private, not shared). The key itself is not logged.' +
    (saved ? '' : ' Its file id could not be recorded just now; the next run finds this same file rather than ' +
      'making another.'), saved ? 'ok' : 'warn');
  return id;
}

// ── the cipher (mirrors publish_sister.py byte for byte) ───────────────

/** Signed bytes (-128..127), the form Utilities takes and returns. */
function signedByte_(b) {
  b &= 255;
  return b > 127 ? b - 256 : b;
}

function bytesOfHex_(hex) {
  var out = [];
  for (var i = 0; i < hex.length; i += 2) out.push(signedByte_(parseInt(hex.substr(i, 2), 16)));
  return out;
}

function asciiBytes_(text) {
  var out = [];
  for (var i = 0; i < text.length; i++) out.push(signedByte_(text.charCodeAt(i)));
  return out;
}

function hmac_(key, bytes) {
  return Utilities.computeHmacSha256Signature(bytes, key);
}

/** Equal byte arrays, in time that does not depend on where they differ. */
function sameBytes_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]) & 255;
  return diff === 0;
}

/**
 * Verify and decrypt one blob (its base64 text). Returns the plaintext
 * string. Throws TS-SIS-03 / -04 when it is not a blob or the tag does not
 * verify; nothing is decrypted then.
 */
function sisterOpen_(keyBytes, base64Text) {
  var raw;
  try {
    raw = Utilities.base64Decode(String(base64Text).replace(/\s+/g, ''));
  } catch (e) {
    throw fail_('TS-SIS-03', 'The blob is not base64: ' + String(e).slice(0, 100));
  }
  var magic = asciiBytes_(SISTER_MAGIC);
  if (raw.length < magic.length + 16 + 32 || !sameBytes_(raw.slice(0, magic.length), magic)) {
    throw fail_('TS-SIS-25', 'The blob does not start with ' + SISTER_MAGIC + ', or is too short to be one.');
  }
  var nonce = raw.slice(magic.length, magic.length + 16);
  var ct = raw.slice(magic.length + 16, raw.length - 32);
  var tag = raw.slice(raw.length - 32);
  var kenc = hmac_(keyBytes, asciiBytes_('enc'));
  var kmac = hmac_(keyBytes, asciiBytes_('mac'));
  if (!sameBytes_(hmac_(kmac, nonce.concat(ct)), tag)) {
    throw fail_('TS-SIS-04', 'The blob\'s MAC does not verify: it was changed, damaged, or sealed with ' +
      'another key. Nothing was decrypted or deployed.');
  }
  var pt = new Array(ct.length);
  var block = nonce.concat([0, 0, 0, 0]);
  for (var i = 0, n = 0; i < ct.length; i += 32, n++) {
    block[16] = signedByte_(n >>> 24);
    block[17] = signedByte_(n >>> 16);
    block[18] = signedByte_(n >>> 8);
    block[19] = signedByte_(n);
    var ks = hmac_(kenc, block);
    var end = Math.min(32, ct.length - i);
    for (var j = 0; j < end; j++) pt[i + j] = signedByte_(ct[i + j] ^ ks[j]);
  }
  return Utilities.newBlob(pt).getDataAsString('UTF-8');
}

// ── the manifest ───────────────────────────────────────────────────────

/** The manifest's projects, checked; null when there is none on main (nothing to do). */
function fetchSisterManifest_() {
  var res = githubFetch_(SISTER_MANIFEST_URL);
  var status = res ? res.getResponseCode() : 0;
  if (status === 404) return null;
  if (status !== 200) {
    console.warn('sister-deploy: manifest ' + githubStatusText_(res));
    return null; // GitHub's weather: the next tick asks again
  }
  var m;
  try {
    m = JSON.parse(res.getContentText('UTF-8'));
  } catch (e) {
    throw fail_('TS-SIS-05', 'apps-script/sister/DEPLOY.json is not valid JSON: ' + String(e).slice(0, 100));
  }
  if (!m || m.format !== SISTER_FORMAT || !Array.isArray(m.projects)) {
    throw fail_('TS-SIS-06', 'apps-script/sister/DEPLOY.json is not a ' + SISTER_FORMAT + ' manifest.');
  }
  m.projects.forEach(checkSisterEntry_);
  return m;
}

function checkSisterEntry_(p) {
  var name = p && p.name ? String(p.name) : '?';
  if (!p || !sisterAllowed_(p.scriptId)) {
    throw fail_('TS-SIS-07', 'Manifest project "' + name + '" names script ' + (p && p.scriptId) +
      ', which is not on SISTER_ALLOWED. Only the Scheduler and the AWB Generator can be deployed.');
  }
  var ok = typeof p.build === 'string' && p.build &&
    (p.mode === 'preview' || p.mode === 'apply') &&
    /^[a-z0-9][a-z0-9-]*\.enc$/.test(String(p.blob)) &&
    /^[0-9a-f]{64}$/.test(String(p.blobSha256)) &&
    Array.isArray(p.files) && p.files.length > 0 &&
    p.files.every(function (f) {
      return f && /^[A-Za-z0-9_][A-Za-z0-9_ .\/-]*$/.test(String(f.name)) && f.name !== 'appsscript' &&
        (f.type === 'SERVER_JS' || f.type === 'HTML') && /^[0-9a-f]{64}$/.test(String(f.sha256));
    }) &&
    (p.deployments === undefined || (Number(p.deployments) >= 1 && Number(p.deployments) <= 10));
  if (!ok) {
    throw fail_('TS-SIS-08', 'Manifest project "' + name + '" lacks a build, mode (preview or apply), blob, ' +
      'blobSha256 or files, or names appsscript.json, which is never deployed.');
  }
}

/** Whether `p` still has work: not done for this build and mode, and not failed within the hour. */
function sisterDue_(p, state, now) {
  var st = (state.projects || {})[p.scriptId] || {};
  if (st.done === p.build + '|' + p.mode) return false;
  if (st.failed === p.build + '|' + p.mode && st.failedAt && now - st.failedAt < SISTER_RETRY_MS) return false;
  return true;
}

// ── one project ────────────────────────────────────────────────────────

function sisterTitle_(p) {
  return SISTER_ALLOWED[p.scriptId] + ' (' + p.scriptId.slice(0, 8) + '…) build ' + p.build;
}

function sisterLog_(p, action, detail, result) {
  logEvent_('sister-deploy', action, '', sisterTitle_(p) + ': ' + detail, result, 3000);
}

/** One project's preview or apply. Records done/failed in the state; never throws. */
function sisterProject_(p, key, t0) {
  try {
    var files = sisterVerifiedFiles_(p, key);
    var out = p.mode === 'apply' ? sisterApply_(p, files, t0) : sisterPreview_(p, files);
    if (out.status === 'deferred') return out;
    var saved = saveSisterState_(function (s) {
      s.projects = s.projects || {};
      var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
      st.done = p.build + '|' + p.mode;
      st.doneAt = Date.now();
      st.failed = '';
      if (p.mode === 'apply') {
        st.build = p.build;
        st.version = out.version;
        st.createdAt = out.createdAt;
      }
    });
    if (!saved) sisterLog_(p, 'state', 'done, but that could not be recorded: the next run checks the project ' +
      'and finds this build already live rather than deploying it again', 'warn');
    return out;
  } catch (e) {
    var reason = '[' + codeOf_(e) + '] ' + (e && e.message ? e.message : e);
    saveSisterState_(function (s) {
      s.projects = s.projects || {};
      var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
      st.failed = p.build + '|' + p.mode;
      st.failedAt = Date.now();
      st.lastError = reason.slice(0, 300);
    });
    sisterLog_(p, p.mode === 'apply' ? 'refused' : 'preview', 'FAILED, nothing more done (tried again in an hour): ' + reason, 'error');
    return { status: 'failed', code: codeOf_(e) };
  }
}

/**
 * Fetch the blob, check its sha256 and tag, decrypt, and check what it holds
 * against the manifest. Returns { files: [{ name, type, source }], createdAt }.
 */
function sisterVerifiedFiles_(p, key) {
  var res = githubFetch_(SISTER_BLOB_BASE + p.blob);
  var status = res ? res.getResponseCode() : 0;
  if (status !== 200) throw fail_('TS-SIS-09', 'Could not read apps-script/sister/' + p.blob + ': ' + githubStatusText_(res));
  var text = res.getContentText('UTF-8');
  if (text.length > SISTER_MAX_BLOB_CHARS) throw fail_('TS-SIS-10', p.blob + ' is ' + text.length + ' characters, over the limit.');
  if (sha256Hex_(res.getContent()) !== p.blobSha256) {
    throw fail_('TS-SIS-11', p.blob + ' does not hash to the manifest\'s blobSha256 (main moved between the two ' +
      'reads, or the pair was not committed together).');
  }
  var plain = JSON.parse(sisterOpen_(key, text));
  if (!plain || plain.format !== SISTER_FORMAT || plain.scriptId !== p.scriptId || plain.build !== p.build ||
      plain.mode !== p.mode || typeof plain.createdAt !== 'string' || !Array.isArray(plain.files)) {
    throw fail_('TS-SIS-12', 'The blob was sealed for another project, build or mode than the manifest says ' +
      '(it says ' + [plain && plain.scriptId, plain && plain.build, plain && plain.mode].join(' / ') + '). Refusing.');
  }
  var bad = [];
  if (plain.files.length !== p.files.length) bad.push(plain.files.length + ' files, manifest lists ' + p.files.length);
  p.files.forEach(function (want, i) {
    var f = plain.files[i];
    if (!f || f.name !== want.name || f.type !== want.type) bad.push('file ' + (i + 1) + ' is not ' + want.name);
    else if (textSha256_(f.source) !== want.sha256) bad.push(want.name + ' does not hash to the manifest');
  });
  if (bad.length) throw fail_('TS-SIS-13', 'The decrypted files do not match the manifest: ' + bad.join('; ') + '.');
  return { files: plain.files, createdAt: plain.createdAt };
}

/** One call to the Apps Script API on a sister project. Throws TS-SIS-14 only when no answer came. */
function sisterApi_(scriptId, method, path, payload) {
  var options = {
    method: method,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  };
  if (payload !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  var res;
  try {
    res = UrlFetchApp.fetch(SCRIPT_API_BASE + encodeURIComponent(scriptId) + path, options);
  } catch (e) {
    throw fail_('TS-SIS-14', 'The Apps Script API did not answer (' + String(method).toUpperCase() + ' ' +
      path.replace(/\?.*$/, '') + '): ' + String((e && e.message) || e).slice(0, 200));
  }
  var status = res.getResponseCode();
  var text = res.getContentText() || '';
  var body = null;
  try { body = text ? JSON.parse(text) : {}; } catch (e) { body = null; }
  return { ok: status >= 200 && status < 300, status: status, body: body, text: text };
}

function sisterContent_(p) {
  var r = sisterApi_(p.scriptId, 'get', '/content');
  if (!r.ok || !r.body || !Array.isArray(r.body.files)) {
    throw fail_('TS-SIS-15', 'Could not read the project through the Apps Script API: ' + apiReason_(r) +
      (r.status === 403 || r.status === 404 ? ' (is it still Brien\'s, and is the Apps Script API on for him?)' : ''));
  }
  return r.body.files;
}

/** Every versioned web-app deployment: { id, version, manifestFileName, description }. Never HEAD. */
function sisterWebApps_(p) {
  var out = [];
  var token = '';
  for (var page = 0; page < 20; page++) {
    var r = sisterApi_(p.scriptId, 'get', '/deployments?pageSize=50' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    if (!r.ok || !r.body) throw fail_('TS-SIS-16', 'Could not list the project\'s deployments: ' + apiReason_(r));
    (r.body.deployments || []).forEach(function (d) {
      var cfg = d.deploymentConfig || {};
      var web = (d.entryPoints || []).some(function (e) { return e.entryPointType === 'WEB_APP'; });
      if (web && cfg.versionNumber) {
        out.push({ id: d.deploymentId, version: Number(cfg.versionNumber),
          manifestFileName: cfg.manifestFileName || 'appsscript', description: cfg.description || '' });
      }
    });
    token = r.body.nextPageToken || '';
    if (!token) break;
  }
  return out;
}

function bytesOfText_(text) {
  return Utilities.newBlob(String(text)).getBytes().length;
}

function sisterFilesText_(files) {
  return files.map(function (f) { return f.name + ' (' + f.type + ', ' + bytesOfText_(f.source || '') + ' B)'; }).join(', ');
}

function sisterWebAppsText_(webApps) {
  return webApps.map(function (d) { return d.id + ' v' + d.version + (d.description ? ' "' + d.description + '"' : ''); }).join(', ');
}

/**
 * The project's file list with the named files replaced (or added), the rest
 * untouched. Refuses a file whose name exists with another type.
 */
function sisterNextFiles_(current, files) {
  var next = current.map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
  var changed = [];
  files.forEach(function (f) {
    var hit = -1;
    next.forEach(function (c, i) { if (c.name === f.name) hit = i; });
    if (hit >= 0 && next[hit].type !== f.type) {
      throw fail_('TS-SIS-17', 'The project has a ' + next[hit].type + ' file named ' + f.name + '; the blob\'s is ' + f.type + '. Refusing.');
    }
    if (hit < 0) { next.push({ name: f.name, type: f.type, source: f.source }); changed.push(f.name + ' (new)'); }
    else if (next[hit].source !== f.source) { next[hit].source = f.source; changed.push(f.name); }
  });
  return { files: next, changed: changed };
}

function sisterManifestOf_(files) {
  var m = files.filter(function (f) { return f.name === 'appsscript' && f.type === 'JSON'; })[0];
  return m ? String(m.source) : null;
}

function sisterPreview_(p, verified) {
  var current = sisterContent_(p);
  var webApps = sisterWebApps_(p);
  var plan = sisterNextFiles_(current, verified.files);
  var sizes = verified.files.map(function (f) {
    var c = current.filter(function (x) { return x.name === f.name; })[0];
    return f.name + ' ' + (c ? bytesOfText_(c.source || '') : 'new') + ' -> ' + bytesOfText_(f.source) + ' B';
  });
  var countOk = p.deployments === undefined || webApps.length === Number(p.deployments);
  sisterLog_(p, 'preview', 'blob verified (MAC ok, ' + verified.files.length + ' files hash ok). Project now: ' +
    sisterFilesText_(current) + '. Would replace: ' + (plan.changed.length ? plan.changed.join(', ') : 'nothing (already the same)') +
    ' [' + sizes.join('; ') + ']. Web-app deployments: ' + (sisterWebAppsText_(webApps) || 'none') +
    (countOk ? '' : ' (manifest expects ' + p.deployments + ': an apply would refuse)') + '. Nothing changed.',
    countOk ? 'ok' : 'warn');
  return { status: 'previewed', files: current.length, deployments: webApps.length };
}

function sisterApply_(p, verified, t0) {
  var state = readSisterState_();
  var st = (state.projects || {})[p.scriptId] || {};
  if (st.createdAt && verified.createdAt < st.createdAt) {
    throw fail_('TS-SIS-18', 'The blob was sealed ' + verified.createdAt + ', before the one applied last (' +
      st.createdAt + '): an old blob put back. Refusing.');
  }
  var current = sisterContent_(p);
  var webApps = sisterWebApps_(p);
  if (!webApps.length) throw fail_('TS-SIS-19', 'The project has no versioned web-app deployment to move.');
  if (p.deployments !== undefined && webApps.length !== Number(p.deployments)) {
    throw fail_('TS-SIS-20', 'The project has ' + webApps.length + ' web-app deployments (' + sisterWebAppsText_(webApps) +
      '), the manifest expects ' + p.deployments + '. Refusing before any change.');
  }
  var plan = sisterNextFiles_(current, verified.files);
  if (sisterManifestOf_(plan.files) !== sisterManifestOf_(current)) {
    throw fail_('TS-SIS-21', 'appsscript.json would change; it is never deployed this way. Refusing.');
  }
  var live = sisterAlreadyLive_(p, plan, webApps);
  if (live) {
    sisterLog_(p, 'current', 'already live: the files are this build and every web-app deployment runs v' + live +
      ' ("sister-deploy ' + p.build + '"). No version made, nothing moved.', 'ok');
    return { status: 'applied', version: live, moved: 0, createdAt: verified.createdAt };
  }
  if (Date.now() - t0 > SISTER_WRITE_BY_MS) return { status: 'deferred' };

  var original = current.map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
  var moved = [];
  var wrote = false;
  function undo(err) {
    var notes = [];
    moved.slice().reverse().forEach(function (m) {
      try {
        var back = sisterMove_(p, m.dep, m.from);
        notes.push(m.dep.id + (back.ok ? ' back on v' + m.from : ' NOT put back (still on v' + m.to + '): ' + apiReason_(back)));
      } catch (e2) { notes.push(m.dep.id + ' NOT put back (still on v' + m.to + '): ' + e2.message); }
    });
    if (wrote) {
      try {
        var r = sisterApi_(p.scriptId, 'put', '/content', { scriptId: p.scriptId, files: original });
        notes.push(r.ok ? 'the old files put back' : 'the old files NOT put back: ' + apiReason_(r));
      } catch (e3) { notes.push('the old files NOT put back: ' + e3.message); }
    }
    sisterLog_(p, 'undo', '[' + codeOf_(err) + '] ' + err.message + ' | moved before the failure: ' +
      (moved.length ? moved.map(function (m) { return m.dep.id + ' v' + m.from + '->v' + m.to; }).join(', ') : 'none') +
      ' | ' + (notes.length ? notes.join('; ') : 'nothing to undo'), 'error');
    return err;
  }

  var version;
  try {
    if (plan.changed.length) {
      wrote = true;
      var put = sisterApi_(p.scriptId, 'put', '/content', { scriptId: p.scriptId, files: plan.files });
      if (!put.ok) throw fail_('TS-SIS-22', 'Could not save the files: ' + apiReason_(put));
    }
    sisterLog_(p, 'content', plan.changed.length ? 'saved ' + plan.changed.join(', ') + ' (every other file, and appsscript.json, as it was)' :
      'the files were already this build; nothing saved', 'ok');
    var ver = sisterApi_(p.scriptId, 'post', '/versions', { description: 'sister-deploy ' + p.build });
    version = ver.ok && ver.body ? Number(ver.body.versionNumber) || 0 : 0;
    if (!version) {
      throw fail_('TS-SIS-23', 'Could not create a version (a project holds at most 200; delete old ones under ' +
        'Project History if that is the reason): ' + apiReason_(ver));
    }
    sisterLog_(p, 'version', 'version ' + version + ' made; moving ' + webApps.length + ' web-app deployments to it', 'ok');
    webApps.forEach(function (d) {
      var r = sisterMove_(p, d, version);
      if (!r.ok) throw fail_('TS-SIS-24', 'Could not move web-app deployment ' + d.id + ' to version ' + version + ': ' + apiReason_(r));
      moved.push({ dep: d, from: d.version, to: version });
      // One row per move as it happens: if Apps Script ends the run here, the Log says which moved.
      sisterLog_(p, 'moved', d.id + ' v' + d.version + '->v' + version + ' (' + moved.length + ' of ' + webApps.length + ')', 'ok');
    });
  } catch (e) {
    throw undo(e);
  }
  sisterLog_(p, 'deploy', 'every web-app deployment moved: ' +
    moved.map(function (m) { return m.dep.id + ' v' + m.from + '->v' + m.to; }).join(', '), 'ok');
  try {
    sisterReadBack_(p, verified.files, webApps, version);
  } catch (e) {
    // Every deployment has moved: a read-back trouble is reported, never a failed deploy.
    sisterLog_(p, 'readback', 'not read back (the deploy itself went through): ' + String((e && e.message) || e).slice(0, 200), 'warn');
  }
  return { status: 'applied', version: version, moved: moved.length, createdAt: verified.createdAt };
}

/**
 * The version every web-app deployment already runs, when the files are
 * already this build and that version was made by sister-deploy for this
 * build; else 0. So a run whose 'done' could not be recorded is not applied
 * again (one more version, every deployment moved again) on the next tick.
 */
function sisterAlreadyLive_(p, plan, webApps) {
  if (plan.changed.length || !webApps.length) return 0;
  var v = webApps[0].version;
  if (!v || webApps.some(function (d) { return d.version !== v; })) return 0;
  var r = sisterApi_(p.scriptId, 'get', '/versions/' + v);
  return r.ok && r.body && r.body.description === 'sister-deploy ' + p.build ? v : 0;
}

/** PUT one deployment onto `version`, keeping its manifest file and description. */
function sisterMove_(p, dep, version) {
  return sisterApi_(p.scriptId, 'put', '/deployments/' + encodeURIComponent(dep.id), {
    deploymentConfig: {
      scriptId: p.scriptId,
      versionNumber: version,
      manifestFileName: dep.manifestFileName || 'appsscript',
      description: dep.description || ''
    }
  });
}

/**
 * Read the project back: every deployed file's hash, and every deployment's
 * version. Logged; a mismatch is an error row, not an undo (the version is
 * already live and verified on the way in).
 */
function sisterReadBack_(p, files, webApps, version) {
  var problems = [];
  var notes = [];
  try {
    var now = sisterContent_(p);
    files.forEach(function (f) {
      var c = now.filter(function (x) { return x.name === f.name; })[0];
      if (!c) { problems.push(f.name + ' missing'); return; }
      var want = textSha256_(f.source);
      if (textSha256_(c.source) === want) return;
      // Google may store line endings its own way; the code is the same.
      if (String(c.source).replace(/\r\n/g, '\n') === String(f.source).replace(/\r\n/g, '\n')) notes.push(f.name + ' line endings normalised by Google');
      else problems.push(f.name + ' differs');
    });
  } catch (e) {
    problems.push('content not read back: ' + e.message);
  }
  webApps.forEach(function (d) {
    try {
      var r = sisterApi_(p.scriptId, 'get', '/deployments/' + encodeURIComponent(d.id));
      var v = r.ok && r.body && r.body.deploymentConfig ? Number(r.body.deploymentConfig.versionNumber) : 0;
      if (v !== version) problems.push(d.id + ' runs v' + (v || '?') + ', not v' + version);
    } catch (e) {
      problems.push(d.id + ' not read back: ' + String((e && e.message) || e).slice(0, 150));
    }
  });
  sisterLog_(p, 'readback', problems.length ? 'MISMATCH: ' + problems.join('; ') :
    'confirmed: ' + files.length + ' files hash as published, ' + webApps.length + ' deployments on v' + version +
    (notes.length ? ' (' + notes.join('; ') + ')' : ''), problems.length ? 'error' : 'ok');
  return problems;
}

// ── state: one JSON Script Property ──────────────────────────────────

function readSisterState_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(SISTER_STATE_KEY);
    var s = raw ? JSON.parse(raw) : {};
    return s && typeof s === 'object' ? s : {};
  } catch (e) {
    return {};
  }
}

/** Read-modify-write under the script lock, held only for this. Returns what `fn` returned (false: not written). */
function updateSisterState_(fn, waitMs) {
  return withScriptLockOptional_(waitMs == null ? 2000 : waitMs, function () {
    var s = readSisterState_();
    var out = fn(s);
    if (out !== false) PropertiesService.getScriptProperties().setProperty(SISTER_STATE_KEY, JSON.stringify(s));
    return out === undefined ? true : out;
  });
}

/**
 * A state write that must land (the key file's id, done, failed): under the
 * lock when it is free within 10 s, else read-modify-write without it. Only
 * Sister.gs writes SISTER_DEPLOY, and only one run works at a time (busyUntil),
 * so the unlocked fallback loses nothing in practice. True when written.
 */
function saveSisterState_(fn) {
  var out = updateSisterState_(fn, 10000);
  if (out !== undefined) return true;
  try {
    var s = readSisterState_();
    if (fn(s) !== false) PropertiesService.getScriptProperties().setProperty(SISTER_STATE_KEY, JSON.stringify(s));
    console.warn('sister-deploy: the script lock was busy; state saved without it');
    return true;
  } catch (e) {
    console.warn('sister-deploy: state not saved: ' + String((e && e.message) || e).slice(0, 200));
    return false;
  }
}
