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
 * Every key has a public FINGERPRINT, the first 16 hex characters of
 * HMAC(K, "id"): in the Drive file, in the state, in the Log, printed by the
 * publisher and carried by the manifest, so a blob sealed with an old key is
 * refused by name (TS-SIS-27), never as a mere bad MAC.
 *
 *   apps-script/sister/DEPLOY.json   public manifest: per project its name,
 *                                    scriptId, build, branch, mode, the key
 *                                    fingerprint, the web-app deployment ids
 *                                    and count, the blob's file name and
 *                                    sha256, and each file's name, type and
 *                                    plaintext sha256. No code.
 *   apps-script/sister/<name>.enc    base64 of  "SDv1" | nonce(16) | ct | tag(32)
 *
 * The cipher, with only what Apps Script offers (HMAC-SHA256, SHA-256; no AES):
 *   Kenc = HMAC(K, "enc"),  Kmac = HMAC(K, "mac")
 *   keystream block i = HMAC(Kenc, nonce | uint32be(i)), 32 bytes each
 *   ct  = plaintext XOR keystream          (HMAC as a PRF in counter mode)
 *   tag = HMAC(Kmac, nonce | ct)           (encrypt-then-MAC, the whole blob)
 * The tag is checked, in constant time, BEFORE anything is decrypted; then
 * every file's sha256 against the manifest. The plaintext also names the
 * scriptId, build, branch, mode, creation time, key fingerprint and the
 * web-app deployment ids, so a blob cannot be replayed onto the other
 * project, under another build or mode, older than the last one applied, or
 * against deployments the manifest (which is not secret and not signed) was
 * edited to describe.
 *
 * The run
 * -------
 * autoDeployTick calls runSisterDeploy_() after a 'current' tick, beside
 * runOneOffJob_(). It never throws. With no key yet it makes one (and the
 * Drive file) first; once a day it checks the Drive file is still there and
 * writes a new one if it is not. Then at most ONE project with work per tick
 * (the run stays well inside six minutes), and only a scriptId on
 * SISTER_ALLOWED:
 *
 *   preview  verify the blob, read the editor (HEAD), every web-app
 *            deployment and the version(s) they run, log what an apply would
 *            change and whether it would refuse. Writes nothing.
 *   apply    the same, then refuse when the editor holds undeployed changes to
 *            files the blob does not carry (TS-SIS-26), or a file the blob does
 *            carry was changed by hand since sister-deploy last applied it
 *            (TS-SIS-28, unless the blob was published with --force). Then
 *            mark the run in flight, PUT the files (the named ones replaced,
 *            appsscript.json and every other file as they are), make a version
 *            (or reuse the one an earlier failed try made), move every
 *            web-app deployment to it, and read everything back. A failure
 *            puts back every deployment found moved and the old files.
 *
 * What is NOT a failure: GitHub's CDN serving a DEPLOY.json and a blob that
 * do not match yet (raw.githubusercontent.com caches each URL for 300 s), or
 * GitHub/Google not answering before anything was written. Those are tried
 * again next tick, and one 'waiting' row is logged if they last 30 minutes.
 * A real refusal (bad MAC, wrong key, wrong project or build, an API 4xx, a
 * write that failed) is tried again after 1, 2, then 4 hours, and given up
 * after SISTER_MAX_FAILS tries for the same blob, with a row saying so.
 *
 * Each step is a Log tab row, actor 'sister-deploy'. State is ONE Script
 * Property, SISTER_DEPLOY (JSON); the key is the other. The key is never
 * logged, returned, or written anywhere but that property and that Drive file.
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

/** A refused blob is tried again after this long, doubling each time (1 h, 2 h, 4 h). */
var SISTER_RETRY_MS = 60 * 60 * 1000;
/** After this many refusals of the same blob it is given up (logged); a new publish starts again. */
var SISTER_MAX_FAILS = 4;
/** GitHub or Google not answering, or the CDN pair not matching, for this long: one 'waiting' row. */
var SISTER_WAIT_WARN_MS = 30 * 60 * 1000;
/** A run that reaches the write point too late is deferred; this many deferrals of one blob is a failure. */
var SISTER_MAX_DEFERS = 12;
/** At most one 'deferred' row per this long. */
var SISTER_DEFER_LOG_MS = 60 * 60 * 1000;
/** How often an applied project is checked for hand edits and hand-moved deployments. */
var SISTER_DRIFT_EVERY_MS = 60 * 60 * 1000;
/** How often the key's Drive file is checked to be there (not trashed, still this key). */
var SISTER_KEY_CHECK_MS = 24 * 60 * 60 * 1000;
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
    var manifest;
    try {
      manifest = fetchSisterManifest_();
    } catch (e) {
      // GitHub's weather: asked again next tick, one row if it lasts 30 minutes.
      if (e && e.retry) return sisterManifestRetry_(e, Date.now());
      throw e;
    }
    sisterManifestReached_();
    var listed = manifest ? manifest.projects : [];
    if (!key) return listed.length ? { status: 'nokey' } : { status: 'none', key: false };
    var state = readSisterState_();
    var now = Date.now();
    // Even with nothing listed: a run cut off mid-apply is still put right.
    var work = sisterNextWork_(listed, state, now);
    if (!work) {
      var drift = sisterDriftCheck_(now);
      var idle = listed.length ? { status: 'current' } : { status: 'none', key: true };
      if (drift) idle.drift = drift;
      return idle;
    }
    var claimed = updateSisterState_(function (s) {
      if (s.busyUntil && s.busyUntil > now) return false;
      s.busyUntil = now + SISTER_CLAIM_MS;
    });
    if (!claimed) return { status: 'busy' };
    try {
      if (work.restore) return sisterConverge_(work.restore, now);
      try {
        checkRepoIdentity_(now);
      } catch (e) {
        // GitHub's weather (rate limit, 5xx): asked again next tick, quietly.
        if (e && e.retry) return { status: 'retry', code: codeOf_(e) };
        throw e;
      }
      return sisterProject_(work.p, key, t0);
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

/**
 * What this tick does. A project left in flight by a run that ended early
 * comes first: carried forward when the manifest still lists that very blob
 * and it is due, else put back (sisterConverge_). Then the first project due.
 */
function sisterNextWork_(listed, state, now) {
  var projects = state.projects || {};
  var ids = Object.keys(projects);
  for (var i = 0; i < ids.length; i++) {
    var st = projects[ids[i]];
    if (!st || !st.inflight || !sisterAllowed_(ids[i])) continue;
    var p = listed.filter(function (x) { return x.scriptId === ids[i]; })[0];
    if (p && sisterKeyOf_(p) === st.inflight.key && sisterDue_(p, state, now)) return { p: p };
    if (st.inflight.restoreAt && now - st.inflight.restoreAt < 4 * 60 * 1000) continue;
    return { restore: ids[i] };
  }
  // A project still being put back is never given a new blob meanwhile.
  var due = listed.filter(function (p) { return !(projects[p.scriptId] || {}).inflight && sisterDue_(p, state, now); });
  return due.length ? { p: due[0] } : null;
}

/** The manifest could not be read (GitHub 0/429/5xx): retry next tick; one 'waiting' row after 30 minutes. */
function sisterManifestRetry_(err, now) {
  var warn = false;
  var since = now;
  saveSisterState_(function (s) {
    if (!s.manifestRetrySince) {
      s.manifestRetrySince = now;
      s.manifestRetryWarned = false;
    } else if (!s.manifestRetryWarned && now - s.manifestRetrySince >= SISTER_WAIT_WARN_MS) {
      s.manifestRetryWarned = true;
      warn = true;
    }
    since = s.manifestRetrySince;
  });
  if (warn) {
    logEvent_('sister-deploy', 'waiting', '', '[' + codeOf_(err) + '] ' + err.message + ' This has lasted ' +
      Math.round((now - since) / 60000) + ' minutes; still asked again every tick. Nothing is deployed until it answers.', 'warn', 1000);
  } else {
    console.warn('sister-deploy (will retry): ' + err.message);
  }
  return { status: 'retry', code: codeOf_(err) };
}

/** The manifest answered again: forget an outage (one state write, only when there was one). */
function sisterManifestReached_() {
  if (!readSisterState_().manifestRetrySince) return;
  saveSisterState_(function (s) { s.manifestRetrySince = 0; s.manifestRetryWarned = false; });
}

// ── the key ───────────────────────────────────────────────────────────

/**
 * The key as { bytes, fp, fileId }, made on the first run that finds none.
 * Its Drive file is written when there is none yet, when the key in the
 * property is not the one the state last saw (the property was deleted and
 * remade, or set by hand: a NEW file is written, the old one renamed STALE),
 * and when the daily check finds the file missing or in the trash. A property
 * that is not a key is refused until someone deletes it by hand (TS-SIS-01).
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
      'sister-deploy key. It is never replaced by itself. To recover: delete that property by hand (Project ' +
      'Settings > Script Properties). The next run makes a new key, writes a NEW Drive file "' + SISTER_KEY_FILE_NAME +
      '" holding it and its fingerprint, renames the old file STALE, and logs a sister-deploy / key row with the new ' +
      'fingerprint. Then publish every project again with publish_sister.py --key-file <the new file>: blobs sealed ' +
      'with the old key are refused (TS-SIS-27) and name the fingerprint they expect.');
  }
  var bytes = bytesOfHex_(hex);
  var fp = sisterKeyFp_(bytes);
  var state = readSisterState_();
  var now = Date.now();
  var driveWait = state.keyFileFailAt && now - state.keyFileFailAt < SISTER_RETRY_MS;
  if (state.keyFp && state.keyFp !== fp) {
    if (!driveWait) writeSisterKeyFile_(hex, fp, { replaced: state.keyFp, oldFileId: state.keyFileId });
  } else if (!state.keyFileId) {
    if (!driveWait) writeSisterKeyFile_(hex, fp, {});
  } else if (!state.keyFp) {
    // A state from before fingerprints: adopt it, say it once. The daily check below confirms the file.
    saveSisterState_(function (s) { s.keyFp = fp; });
    logEvent_('sister-deploy', 'key', '', 'The sister-deploy key\'s fingerprint is ' + fp + ' (Drive file id ' +
      state.keyFileId + '). publish_sister.py prints the fingerprint of the key it seals with; they must match. ' +
      'The key itself is not logged.', 'ok');
  } else if (!driveWait && !(state.keyFileCheckedAt && now - state.keyFileCheckedAt < SISTER_KEY_CHECK_MS)) {
    sisterCheckKeyFile_(hex, fp, now);
  }
  var after = readSisterState_();
  return { bytes: bytes, fp: fp, fileId: after.keyFileId || '' };
}

/** The key's public fingerprint: the first 16 hex characters of HMAC(K, "id"). Same in publish_sister.py. */
function sisterKeyFp_(keyBytes) {
  return hexOfDigest_(hmac_(keyBytes, asciiBytes_('id'))).slice(0, 16);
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
 * The id of a Drive file, not in the trash, named SISTER_KEY_FILE_NAME and
 * holding this key. '' when there is none; null when Drive could not say.
 */
function findSisterKeyFile_(hex) {
  try {
    var it = DriveApp.getFilesByName(SISTER_KEY_FILE_NAME);
    while (it.hasNext()) {
      var f = it.next();
      if (f.isTrashed && f.isTrashed()) continue;
      if (String(f.getBlob().getDataAsString('UTF-8')).indexOf('\n' + hex + '\n') >= 0) return f.getId();
    }
    return '';
  } catch (e) {
    console.warn('sister-deploy: could not look for the key file: ' + String((e && e.message) || e).slice(0, 200));
    return null;
  }
}

/** Once a day: is the key's Drive file still there? Missing or trashed: a new one is written. */
function sisterCheckKeyFile_(hex, fp, now) {
  var found = findSisterKeyFile_(hex);
  if (found === null) {
    // Drive did not answer: asked again in an hour, not tomorrow.
    saveSisterState_(function (s) { s.keyFileCheckedAt = now - SISTER_KEY_CHECK_MS + SISTER_RETRY_MS; });
    return;
  }
  if (found) {
    var before = readSisterState_().keyFileId;
    saveSisterState_(function (s) { s.keyFileId = found; s.keyFileCheckedAt = now; });
    if (before !== found) {
      logEvent_('sister-deploy', 'key', '', 'The sister-deploy key (fingerprint ' + fp + ') is in Drive file id ' + found +
        ' (the state named ' + (before || 'none') + '); recorded it. The key itself is not logged.', 'ok');
    }
    return;
  }
  writeSisterKeyFile_(hex, fp, { missing: true });
}

/**
 * The one copy outside Script Properties: a private file in the owner's Drive.
 * Logs its id and the key's fingerprint, never the key. An earlier copy of
 * this key is reused, never made again.
 */
function writeSisterKeyFile_(hex, fp, why) {
  var found = findSisterKeyFile_(hex);
  if (found) {
    var kept = saveSisterState_(function (s) {
      s.keyFileId = found; s.keyFp = fp; s.keyFileAt = Date.now(); s.keyFileCheckedAt = Date.now(); s.keyFileFailAt = 0;
    });
    if (!kept) {
      console.warn('sister-deploy: key file ' + found + ' found again; its id is still not saved');
      return found;
    }
    logEvent_('sister-deploy', 'key', '', 'The sister-deploy key\'s Drive file "' + SISTER_KEY_FILE_NAME + '" already ' +
      'exists, file id ' + found + ', fingerprint ' + fp + '; recorded it (no second copy made). The key itself is not logged.', 'ok');
    return found;
  }
  var id = '';
  try {
    var file = DriveApp.createFile(SISTER_KEY_FILE_NAME,
      'TikShop sister-deploy key. Do not share, move to a shared drive, or paste anywhere.\n' +
      'It lets the TikShop backend decrypt the Scheduler and AWB Generator code it deploys.\n' +
      'Fingerprint: ' + fp + '  (publish_sister.py prints it; DEPLOY.json carries it; they must match)\n' +
      'Made ' + new Date().toISOString() + ' by the TikShop backend (Sister.gs).\n\n' + hex + '\n');
    id = file.getId();
  } catch (e) {
    var code = 'TS-SIS-02';
    saveSisterState_(function (s) { s.keyFileFailAt = Date.now(); });
    logEvent_('sister-deploy', 'key', '', '[' + code + '] The sister-deploy key (fingerprint ' + fp + ') exists but its ' +
      'Drive file could not be made: ' + String((e && e.message) || e).slice(0, 200) + '. Tried again in an hour.', 'error');
    return '';
  }
  var stale = '';
  if (why.oldFileId && why.oldFileId !== id) {
    try {
      DriveApp.getFileById(why.oldFileId).setName(SISTER_KEY_FILE_NAME + ' STALE ' + (why.replaced || 'old key'));
      stale = ' The old file ' + why.oldFileId + ' was renamed "… STALE ' + (why.replaced || 'old key') + '".';
    } catch (e2) {
      stale = ' The old file ' + why.oldFileId + ' could not be renamed STALE (' + String((e2 && e2.message) || e2).slice(0, 100) +
        '): use the file whose text says "Fingerprint: ' + fp + '".';
    }
  }
  var saved = saveSisterState_(function (s) {
    s.keyFileId = id; s.keyFp = fp; s.keyFileAt = Date.now(); s.keyFileCheckedAt = Date.now(); s.keyFileFailAt = 0;
  });
  var reason = why.replaced ? 'The key in Script Property ' + SISTER_KEY_PROP + ' changed (fingerprint ' + why.replaced +
    ' -> ' + fp + '): every project must be published again with the new file. ' :
    why.missing ? 'The key\'s Drive file was missing or in the trash; wrote it again (same key, fingerprint ' + fp + '). ' : '';
  logEvent_('sister-deploy', 'key', '', reason + (why.replaced || why.missing ? 'Saved' : 'Made the sister-deploy key and saved') +
    ' it in your Drive as "' + SISTER_KEY_FILE_NAME + '", file id ' + id + ', fingerprint ' + fp +
    ' (private, not shared). The key itself is not logged.' + stale +
    (saved ? '' : ' Its file id could not be recorded just now; the next run finds this same file rather than ' +
      'making another.'), why.replaced || why.missing || !saved ? 'warn' : 'ok');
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

/**
 * The manifest's projects, checked; null when there is none on main (404:
 * nothing to do). GitHub not answering is thrown with `retry` (next tick).
 */
function fetchSisterManifest_() {
  var res = githubFetch_(SISTER_MANIFEST_URL);
  var status = res ? res.getResponseCode() : 0;
  if (status === 404) return null;
  if (status !== 200) {
    throw fail_('TS-SIS-29', 'Could not read apps-script/sister/DEPLOY.json from GitHub: ' + githubStatusText_(res) + '.',
      { retry: true });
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
  var n = Number(p.deployments);
  var ok = typeof p.build === 'string' && p.build &&
    (p.mode === 'preview' || p.mode === 'apply') &&
    /^[a-z0-9][a-z0-9-]*\.enc$/.test(String(p.blob)) &&
    /^[0-9a-f]{64}$/.test(String(p.blobSha256)) &&
    /^[0-9a-f]{16}$/.test(String(p.keyFp)) &&
    Array.isArray(p.files) && p.files.length > 0 &&
    p.files.every(function (f) {
      return f && /^[A-Za-z0-9_][A-Za-z0-9_ .\/-]*$/.test(String(f.name)) && f.name !== 'appsscript' &&
        (f.type === 'SERVER_JS' || f.type === 'HTML') && /^[0-9a-f]{64}$/.test(String(f.sha256));
    }) &&
    typeof p.deployments === 'number' && n >= 1 && n <= 10 && Math.floor(n) === n &&
    Array.isArray(p.deploymentIds) && p.deploymentIds.length === n &&
    p.deploymentIds.every(function (id) { return /^[A-Za-z0-9_-]+$/.test(String(id)); });
  if (!ok) {
    throw fail_('TS-SIS-08', 'Manifest project "' + name + '" lacks a build, mode (preview or apply), blob, ' +
      'blobSha256, keyFp, files, deployments or deploymentIds (one id per deployment), or names appsscript.json, ' +
      'which is never deployed. Publish it again with the current publish_sister.py.');
  }
}

/** What 'done' and 'failed' are keyed on: the same build string published twice is still two blobs. */
function sisterKeyOf_(p) {
  return p.build + '|' + p.mode + '|' + p.blobSha256;
}

/**
 * Whether `p` still has work: not done for this blob, and, when it was
 * refused, its back-off (1 h, 2 h, 4 h) over and not given up.
 */
function sisterDue_(p, state, now) {
  var st = (state.projects || {})[p.scriptId] || {};
  var k = sisterKeyOf_(p);
  if (st.done === k) return false;
  if (st.failed === k) {
    var count = Number(st.failCount) || 1;
    if (count >= SISTER_MAX_FAILS) return false;
    if (st.failedAt && now - st.failedAt < SISTER_RETRY_MS * Math.pow(2, count - 1)) return false;
  }
  return true;
}

// ── one project ────────────────────────────────────────────────────────

function sisterTitle_(p) {
  return SISTER_ALLOWED[p.scriptId] + ' (' + p.scriptId.slice(0, 8) + '…) build ' + p.build;
}

function sisterLog_(p, action, detail, result) {
  logEvent_('sister-deploy', action, '', sisterTitle_(p) + ': ' + detail, result, 3000);
}

function sisterHours_(ms) {
  var h = ms / 3600000;
  return h === 1 ? 'an hour' : h + ' hours';
}

/** One project's preview or apply. Records done/failed in the state; never throws. */
function sisterProject_(p, key, t0) {
  var k = sisterKeyOf_(p);
  try {
    var verified = sisterVerifiedFiles_(p, key);
    var out = p.mode === 'apply' ? sisterApply_(p, verified, t0) : sisterPreview_(p, verified);
    if (out.status === 'deferred') return sisterDeferred_(p);
    var now = Date.now();
    var saved = saveSisterState_(function (s) {
      s.projects = s.projects || {};
      var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
      st.done = k;
      st.doneAt = now;
      st.failed = '';
      st.failCount = 0;
      st.retryKey = '';
      st.deferKey = '';
      st.deferCount = 0;
      if (p.mode === 'apply') {
        st.build = p.build;
        st.version = out.version;
        st.createdAt = out.createdAt;
        // Merged: a later blob carrying fewer files keeps the others' last-applied hashes.
        st.fileHashes = Object.assign({}, st.fileHashes || {}, out.fileHashes);
        st.deployments = out.deployments;
        st.inflight = null;
        st.pending = null;
        st.driftCheckedAt = now;
        st.driftSig = '';
      }
    });
    if (!saved) sisterLog_(p, 'state', 'done, but that could not be recorded: the next run checks the project ' +
      'and finds this build already live rather than deploying it again', 'warn');
    return out;
  } catch (e) {
    if (e && e.retry) return sisterRetry_(p, e);
    var reason = ('[' + codeOf_(e) + '] ' + (e && e.message ? e.message : e)).replace(/[.\s]*$/, '.');
    var count = 1;
    saveSisterState_(function (s) {
      s.projects = s.projects || {};
      var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
      count = st.failed === k ? (Number(st.failCount) || 1) + 1 : 1;
      st.failed = k;
      st.failCount = count;
      st.failedAt = Date.now();
      st.lastError = reason.slice(0, 300);
      st.deferCount = 0;
    });
    var tail;
    if (count >= SISTER_MAX_FAILS) {
      tail = ' ' + '[' + 'TS-SIS-30] ' + fail_('TS-SIS-30', 'Given up on this blob after ' + count + ' tries: it is not ' +
        'tried again. Fix the cause, then publish again (a new blob starts over).').message;
    } else {
      tail = ' Tried again in ' + sisterHours_(SISTER_RETRY_MS * Math.pow(2, count - 1)) + ' (try ' + count + ' of ' +
        SISTER_MAX_FAILS + ').';
    }
    sisterLog_(p, p.mode === 'apply' ? 'refused' : 'preview', 'FAILED, nothing more done: ' + reason + tail, 'error');
    return { status: count >= SISTER_MAX_FAILS ? 'gaveup' : 'failed', code: codeOf_(e) };
  }
}

/**
 * Not a failure: the CDN served a DEPLOY.json and a blob that do not match
 * yet, or GitHub / Google did not answer before anything was written. Asked
 * again next tick; one 'waiting' row once it has lasted 30 minutes.
 */
function sisterRetry_(p, err) {
  var now = Date.now();
  var k = sisterKeyOf_(p);
  var warn = false;
  var since = now;
  saveSisterState_(function (s) {
    s.projects = s.projects || {};
    var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
    if (st.retryKey !== k) {
      st.retryKey = k;
      st.retrySince = now;
      st.retryWarned = false;
    } else if (!st.retryWarned && now - st.retrySince >= SISTER_WAIT_WARN_MS) {
      st.retryWarned = true;
      warn = true;
    }
    since = st.retrySince || now;
    st.lastRetry = ('[' + codeOf_(err) + '] ' + err.message).slice(0, 300);
  });
  if (warn) {
    sisterLog_(p, 'waiting', '[' + codeOf_(err) + '] ' + err.message + ' This has lasted ' + Math.round((now - since) / 60000) +
      ' minutes; still asked again every tick. Nothing was changed.', 'warn');
  } else {
    console.warn('sister-deploy (will retry): ' + err.message);
  }
  return { status: 'retry', code: codeOf_(err) };
}

/** The run reached the write point too late. Counted; a row at most hourly; too many is a failure. */
function sisterDeferred_(p) {
  var now = Date.now();
  var k = sisterKeyOf_(p);
  var count = 1;
  var since = now;
  var logNow = false;
  saveSisterState_(function (s) {
    s.projects = s.projects || {};
    var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
    if (st.deferKey !== k) {
      st.deferKey = k;
      st.deferCount = 0;
      st.deferSince = now;
      st.deferLoggedAt = 0;
    }
    st.deferCount = (Number(st.deferCount) || 0) + 1;
    count = st.deferCount;
    since = st.deferSince || now;
    if (!st.deferLoggedAt || now - st.deferLoggedAt >= SISTER_DEFER_LOG_MS) {
      st.deferLoggedAt = now;
      logNow = true;
    }
  });
  var minutes = Math.round((now - since) / 60000);
  if (count >= SISTER_MAX_DEFERS) {
    var err = fail_('TS-SIS-31', 'Deferred ' + count + ' times over ' + minutes + ' minutes: every run reached the ' +
      'write point more than ' + (SISTER_WRITE_BY_MS / 60000) + ' minutes in (the tick before it, or GitHub and ' +
      'Google, were slow), so nothing was ever written.');
    throw err; // inside sisterProject_'s try: recorded as a refusal, with its back-off
  }
  if (logNow) {
    sisterLog_(p, 'deferred', 'not started: the run was already past ' + (SISTER_WRITE_BY_MS / 60000) + ' minutes ' +
      '(deferral ' + count + ' of at most ' + SISTER_MAX_DEFERS + ', for ' + minutes + ' minutes so far). Nothing ' +
      'written; the next tick tries again.', 'warn');
  }
  return { status: 'deferred', count: count };
}

/**
 * Fetch the blob, check its sha256, key fingerprint and tag, decrypt, and
 * check what it holds against the manifest. Returns { files, createdAt,
 * force, deploymentIds }. A blob GitHub did not serve (yet), or one that does
 * not hash to the manifest (the CDN caches each URL 300 s), is thrown with
 * `retry`: asked again next tick, not a refusal.
 */
function sisterVerifiedFiles_(p, key) {
  if (p.keyFp !== key.fp) {
    throw fail_('TS-SIS-27', 'apps-script/sister/' + p.blob + ' was sealed with the key whose fingerprint is ' + p.keyFp +
      ', but this backend\'s key is fingerprint ' + key.fp + ' (the Drive file "' + SISTER_KEY_FILE_NAME + '"' +
      (key.fileId ? ', id ' + key.fileId : '') + ', whose text says "Fingerprint: ' + key.fp + '"). Publish again with ' +
      'that file\'s key. Nothing was decrypted.');
  }
  var res = githubFetch_(SISTER_BLOB_BASE + p.blob);
  var status = res ? res.getResponseCode() : 0;
  if (status !== 200) {
    var text = res ? String(res.getContentText('UTF-8') || '') : '';
    // 404 right after a merge, 0, 429, 5xx, a rate-limit 403: GitHub's weather.
    var transient = githubTransient_(status) || status === 404 || githubRateLimited_(status, text);
    throw fail_('TS-SIS-09', 'Could not read apps-script/sister/' + p.blob + ': ' + githubStatusText_(res) + '.',
      transient ? { retry: true } : null);
  }
  var body = res.getContentText('UTF-8');
  if (body.length > SISTER_MAX_BLOB_CHARS) throw fail_('TS-SIS-10', p.blob + ' is ' + body.length + ' characters, over the limit.');
  if (sha256Hex_(res.getContent()) !== p.blobSha256) {
    throw fail_('TS-SIS-11', p.blob + ' does not hash to the manifest\'s blobSha256 yet (GitHub\'s CDN caches each file ' +
      'for 5 minutes, so one may be newer than the other; or main moved between the two reads; or the pair was not ' +
      'committed together).', { retry: true });
  }
  var plain = JSON.parse(sisterOpen_(key.bytes, body));
  if (!plain || plain.format !== SISTER_FORMAT || plain.scriptId !== p.scriptId || plain.build !== p.build ||
      plain.mode !== p.mode || typeof plain.createdAt !== 'string' || !Array.isArray(plain.files) ||
      plain.keyFp !== key.fp) {
    throw fail_('TS-SIS-12', 'The blob was sealed for another project, build, mode or key than the manifest says ' +
      '(it says ' + [plain && plain.scriptId, plain && plain.build, plain && plain.mode, plain && plain.keyFp].join(' / ') + '). Refusing.');
  }
  var sealedIds = Array.isArray(plain.deploymentIds) ? plain.deploymentIds.map(String) : null;
  if (Number(plain.deployments) !== Number(p.deployments) || !sealedIds || sealedIds.length !== Number(plain.deployments) ||
      sealedIds.slice().sort().join(',') !== p.deploymentIds.map(String).sort().join(',')) {
    throw fail_('TS-SIS-32', 'The web-app deployments sealed in the blob (' + plain.deployments + ': ' +
      (sealedIds ? sealedIds.join(', ') : 'none') + ') are not the ones the manifest lists (' + p.deployments + ': ' +
      p.deploymentIds.join(', ') + '). The manifest is not signed; the blob is. Refusing.');
  }
  var bad = [];
  if (plain.files.length !== p.files.length) bad.push(plain.files.length + ' files, manifest lists ' + p.files.length);
  p.files.forEach(function (want, i) {
    var f = plain.files[i];
    if (!f || f.name !== want.name || f.type !== want.type) bad.push('file ' + (i + 1) + ' is not ' + want.name);
    else if (textSha256_(f.source) !== want.sha256) bad.push(want.name + ' does not hash to the manifest');
  });
  if (bad.length) throw fail_('TS-SIS-13', 'The decrypted files do not match the manifest: ' + bad.join('; ') + '.');
  return { files: plain.files, createdAt: plain.createdAt, force: plain.force === true, deploymentIds: sealedIds,
    branch: plain.branch || '' };
}

/** One call to the Apps Script API on a sister project. Throws TS-SIS-14 (retry) only when no answer came. */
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
      path.replace(/\?.*$/, '') + '): ' + String((e && e.message) || e).slice(0, 200), { retry: true });
  }
  var status = res.getResponseCode();
  var text = res.getContentText() || '';
  var body = null;
  try { body = text ? JSON.parse(text) : {}; } catch (e) { body = null; }
  return { ok: status >= 200 && status < 300, status: status, body: body, text: text };
}

/** Google's own trouble (429, 5xx): worth asking again next tick when nothing was written yet. */
function sisterApiTransient_(r) {
  return !!r && (r.status === 429 || r.status >= 500);
}

/** The editor's files (HEAD), or a version's when `versionNumber` is given. */
function sisterContent_(p, versionNumber) {
  var r = sisterApi_(p.scriptId, 'get', '/content' + (versionNumber ? '?versionNumber=' + encodeURIComponent(versionNumber) : ''));
  if (!r.ok || !r.body || !Array.isArray(r.body.files)) {
    throw fail_('TS-SIS-15', 'Could not read the project' + (versionNumber ? '\'s version ' + versionNumber : '') +
      ' through the Apps Script API: ' + apiReason_(r) +
      (r.status === 403 || r.status === 404 ? ' (is it still Brien\'s, and is the Apps Script API on for him?)' : ''),
      sisterApiTransient_(r) ? { retry: true } : null);
  }
  return r.body.files;
}

/** Every versioned web-app deployment: { id, version, manifestFileName, description, url }. Never HEAD. */
function sisterWebApps_(p) {
  var out = [];
  var token = '';
  for (var page = 0; page < 20; page++) {
    var r = sisterApi_(p.scriptId, 'get', '/deployments?pageSize=50' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    if (!r.ok || !r.body) {
      throw fail_('TS-SIS-16', 'Could not list the project\'s deployments: ' + apiReason_(r),
        sisterApiTransient_(r) ? { retry: true } : null);
    }
    (r.body.deployments || []).forEach(function (d) {
      var cfg = d.deploymentConfig || {};
      var web = (d.entryPoints || []).filter(function (e) { return e.entryPointType === 'WEB_APP'; })[0];
      if (web && cfg.versionNumber) {
        out.push({ id: d.deploymentId, version: Number(cfg.versionNumber),
          manifestFileName: cfg.manifestFileName || 'appsscript', description: cfg.description || '',
          url: (web.webApp && web.webApp.url) || '' });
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
 * The hash a file is compared by: sha256 of its source with CRLF read as LF,
 * because Google may store line endings its own way and that is no edit.
 */
function sisterHash_(source) {
  return textSha256_(String(source == null ? '' : source).replace(/\r\n/g, '\n'));
}

/** sisterHash_ of the file named `name` in `files`, or 'absent'. */
function sisterFileHash_(files, name) {
  var f = (files || []).filter(function (x) { return x.name === name; })[0];
  return f ? f.type + ':' + sisterHash_(f.source) : 'absent';
}

/** The names, outside `skip`, of files that differ between a and b (type or source; missing on one side). */
function sisterDiffNames_(a, b, skip) {
  var names = [];
  (a || []).concat(b || []).forEach(function (f) {
    if (names.indexOf(f.name) < 0 && !Object.prototype.hasOwnProperty.call(skip, f.name)) names.push(f.name);
  });
  return names.filter(function (n) { return sisterFileHash_(a, n) !== sisterFileHash_(b, n); });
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

/** Whether an appsscript.json source has a "webapp" section: 'yes', 'no', or 'unreadable'. */
function sisterWebappSection_(files) {
  var src = sisterManifestOf_(files);
  if (src === null) return 'no appsscript.json';
  try {
    var m = JSON.parse(src);
    return m && typeof m === 'object' && m.webapp ? 'yes' : 'no';
  } catch (e) {
    return 'unreadable';
  }
}

/**
 * Everything an apply decides on, read without writing:
 *   head        the editor's files (GET content)
 *   webApps     every versioned web-app deployment
 *   versions    the distinct versions they run, and `deployed[v]` each one's files
 *   base        the files of the first deployment's version: what is LIVE
 *   plan        base with the blob's files replaced: what goes live
 *   headDrift   per deployed version, files the blob does NOT carry (appsscript
 *               included) in which the editor differs from it: undeployed edits
 *               an apply would otherwise ship (TS-SIS-26)
 *   handEdits   files the blob carries that were changed by hand since
 *               sister-deploy last applied them (TS-SIS-28)
 *   idProblem   the deployments are not the ones sealed in the blob (TS-SIS-20)
 */
function sisterAssess_(p, verified, st) {
  var head = sisterContent_(p);
  var webApps = sisterWebApps_(p);
  var versions = [];
  webApps.forEach(function (d) { if (versions.indexOf(d.version) < 0) versions.push(d.version); });
  var deployed = {};
  versions.forEach(function (v) { deployed[v] = sisterContent_(p, v); });

  var ids = webApps.map(function (d) { return d.id; });
  var sealed = verified.deploymentIds || [];
  var idProblem = '';
  if (ids.slice().sort().join(',') !== sealed.slice().sort().join(',')) {
    idProblem = 'The project has ' + webApps.length + ' web-app deployments (' + (sisterWebAppsText_(webApps) || 'none') +
      '); the blob was sealed for ' + sealed.length + ' (' + sealed.join(', ') + ')';
  }

  var named = {};
  verified.files.forEach(function (f) { named[f.name] = true; });
  var headDrift = [];
  versions.forEach(function (v) {
    var names = sisterDiffNames_(head, deployed[v], named);
    if (names.length) headDrift.push({ version: v, names: names });
  });

  var last = st && st.fileHashes ? st.fileHashes : null;
  var handEdits = [];
  verified.files.forEach(function (f) {
    var nh = f.type + ':' + sisterHash_(f.source);
    var lh = last ? last[f.name] : '';
    var hh = sisterFileHash_(head, f.name);
    versions.forEach(function (v) {
      var dh = sisterFileHash_(deployed[v], f.name);
      if (lh && dh !== lh && dh !== nh) handEdits.push(f.name + ' in deployed version ' + v);
    });
    var headOk = hh === nh || (lh && hh === lh) ||
      versions.some(function (v) { return sisterFileHash_(deployed[v], f.name) === hh; });
    if (!headOk) handEdits.push(f.name + ' in the editor (saved, not deployed)');
  });

  var base = versions.length ? deployed[versions[0]] : head;
  return {
    head: head, webApps: webApps, versions: versions, deployed: deployed, base: base,
    plan: sisterNextFiles_(base, verified.files), headDrift: headDrift, handEdits: handEdits, idProblem: idProblem,
    webapp: sisterWebappSection_(head)
  };
}

function sisterHeadDriftText_(drift) {
  return drift.map(function (d) { return 'version ' + d.version + ': ' + d.names.join(', '); }).join('; ');
}

/**
 * The TS-SIS-26 text, for the case that holds. When the editor matches one
 * deployed version and another web app runs a version that differs from it,
 * nothing is undeployed: the web apps run different versions, and only
 * putting them on one version (or publishing those files) clears it. Only
 * when the editor matches NO deployed version does it hold undeployed edits.
 */
function sisterHeadDriftMessage_(a) {
  var clean = a.versions.filter(function (v) {
    return !a.headDrift.some(function (d) { return d.version === v; });
  });
  if (clean.length) {
    var runs = a.webApps.map(function (d) { return d.id + ' (' + (d.description || 'web app') + ') runs v' + d.version; }).join(', ');
    var differs = a.headDrift.map(function (d) {
      return 'v' + d.version + ' differs from v' + clean[0] + ' in ' + d.names.join(', ');
    }).join('; ');
    return { split: true, text: 'The web-app deployments run different versions: ' + runs + '. ' + differs +
      ', files this blob does not carry; the editor matches v' + clean[0] + ', so nothing is undeployed, but an apply ' +
      'puts every web app on one new version and would change those files on the ones not on v' + clean[0] + '. ' +
      'Move every web app to the same version by hand first (Apps Script editor > Deploy > Manage deployments: ' +
      'edit each, pick one version), or put those files in delivery-scheduler and publish them with the rest; ' +
      'then publish again.' };
  }
  return { split: false, text: 'The editor (HEAD) holds changes that are not deployed, in files this blob does not ' +
    'carry: ' + sisterHeadDriftText_(a.headDrift) + '. An apply saves the editor\'s files and deploys them, so it ' +
    'would ship those too. Deploy or undo them in the editor (or put them in delivery-scheduler and publish them), ' +
    'then publish again.' };
}

function sisterPreview_(p, verified) {
  var st = (readSisterState_().projects || {})[p.scriptId] || {};
  var a = sisterAssess_(p, verified, st);
  var sizes = verified.files.map(function (f) {
    var c = a.base.filter(function (x) { return x.name === f.name; })[0];
    return f.name + ' ' + (c ? bytesOfText_(c.source || '') : 'new') + ' -> ' + bytesOfText_(f.source) + ' B';
  });
  var refusals = [];
  if (!a.webApps.length) refusals.push('TS-SIS-19: no versioned web-app deployment');
  if (a.idProblem) refusals.push('TS-SIS-20: ' + a.idProblem);
  if (a.headDrift.length) {
    refusals.push('TS-SIS-26: ' + sisterHeadDriftMessage_(a).text);
  }
  if (a.handEdits.length) {
    refusals.push('TS-SIS-28' + (verified.force ? ' overridden by --force' : '') + ': changed by hand since ' +
      'sister-deploy applied it: ' + a.handEdits.join(', '));
  }
  var blocking = refusals.filter(function (r) { return r.indexOf('overridden') < 0; });
  sisterLog_(p, 'preview', 'blob verified (key ' + p.keyFp + ', MAC ok, ' + verified.files.length + ' files hash ok' +
    (verified.branch ? ', from branch ' + verified.branch : '') + (verified.force ? ', --force' : '') + '). Live now (version ' +
    (a.versions.join(', ') || 'none') + '): ' + sisterFilesText_(a.base) + '. Would replace: ' +
    (a.plan.changed.length ? a.plan.changed.join(', ') : 'nothing (already the same)') + ' [' + sizes.join('; ') + ']. ' +
    'Web-app deployments: ' + (sisterWebAppsText_(a.webApps) || 'none') + '. appsscript.json has a webapp section: ' +
    a.webapp + '. ' + (refusals.length ? 'An apply would ' + (blocking.length ? 'REFUSE' : 'go ahead') + ': ' +
    refusals.join(' | ') + '. ' : 'An apply would go ahead. ') + 'Nothing changed.',
    blocking.length || a.webapp !== 'yes' ? 'warn' : 'ok');
  return { status: 'previewed', files: a.base.length, deployments: a.webApps.length, refusals: refusals };
}

function sisterApply_(p, verified, t0) {
  var state = readSisterState_();
  var st = (state.projects || {})[p.scriptId] || {};
  if (st.createdAt && verified.createdAt < st.createdAt) {
    throw fail_('TS-SIS-18', 'The blob was sealed ' + verified.createdAt + ', before the one applied last (' +
      st.createdAt + '): an old blob put back. Refusing.');
  }
  var a = sisterAssess_(p, verified, st);
  var webApps = a.webApps;
  if (!webApps.length) throw fail_('TS-SIS-19', 'The project has no versioned web-app deployment to move.');
  if (a.idProblem) throw fail_('TS-SIS-20', a.idProblem + '. Refusing before any change.');
  if (a.headDrift.length) {
    throw fail_('TS-SIS-26', sisterHeadDriftMessage_(a).text + ' Nothing was changed.');
  }
  if (a.handEdits.length && !verified.force) {
    throw fail_('TS-SIS-28', 'Changed by hand since sister-deploy last applied it (Brien edited it in the editor): ' +
      a.handEdits.join(', ') + '. Deploying would overwrite that edit. Copy it into delivery-scheduler and publish ' +
      'again, or publish with --force to overwrite it. Nothing was changed.');
  }
  if (sisterManifestOf_(a.plan.files) !== sisterManifestOf_(a.base)) {
    throw fail_('TS-SIS-21', 'appsscript.json would change; it is never deployed this way. Refusing.');
  }
  var k = sisterKeyOf_(p);
  var newHashes = {};
  verified.files.forEach(function (f) { newHashes[f.name] = f.type + ':' + sisterHash_(f.source); });
  var deployedMap = {};
  webApps.forEach(function (d) { deployedMap[d.id] = d.version; });

  var live = sisterAlreadyLive_(p, a, newHashes);
  if (live) {
    sisterLog_(p, 'current', 'already live: every web-app deployment runs v' + live + ' ("sister-deploy ' + p.build +
      '"), which holds these files. No version made, nothing moved.', 'ok');
    var liveMap = {};
    webApps.forEach(function (d) { liveMap[d.id] = live; });
    return { status: 'applied', version: live, moved: 0, createdAt: verified.createdAt, fileHashes: newHashes, deployments: liveMap };
  }
  if (Date.now() - t0 > SISTER_WRITE_BY_MS) return { status: 'deferred' };

  if (a.handEdits.length) {
    sisterLog_(p, 'force', 'published with --force: overwriting what was changed by hand: ' + a.handEdits.join(', '), 'warn');
  }
  var headPlan = sisterNextFiles_(a.head, verified.files);
  // A run of this very blob that Apps Script cut off: its record says what was live BEFORE sister-deploy
  // touched anything, so it is kept as it is. Re-marking it from the half-applied project would make the
  // undo put things back to the half-applied state (a web app left on the new build, the editor holding
  // undeployed files) and then call that 'as it was'.
  var prior = st.inflight && st.inflight.key === k ? st.inflight : null;
  var inf = prior || { key: k, build: p.build, at: Date.now(), base: a.versions[0], deployed: deployedMap,
    names: verified.files.map(function (f) { return f.name; }), original: {}, newHashes: newHashes };
  if (!prior) verified.files.forEach(function (f) { inf.original[f.name] = sisterFileHash_(a.head, f.name); });
  // The editor's files as this run found them: what its own undo puts back. A carried-forward run did not see
  // them (the cut-off run had saved over them), so its undo restores from the version that was live (inf.base).
  var original = prior ? null : a.head.map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
  // In flight BEFORE the first write: a run Apps Script ends here is put right by the next (sisterConverge_).
  var marked = saveSisterState_(function (s) {
    s.projects = s.projects || {};
    var x = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
    if (x.inflight && x.inflight.key === k) { x.inflight.carried = (Number(x.inflight.carried) || 0) + 1; return; }
    x.inflight = inf;
  });
  if (!marked) throw fail_('TS-SIS-34', 'Could not record the run as in flight (Script Properties did not save); nothing was written.');
  if (prior) {
    sisterLog_(p, 'converge', 'carrying forward a run of this blob that was cut off (started ' +
      new Date(Number(prior.at) || Date.now()).toISOString() + '); what was live before it: ' +
      Object.keys(prior.deployed || {}).map(function (id) { return id + ' v' + prior.deployed[id]; }).join(', ') +
      '. A failure now puts everything back to that.', 'ok');
  }

  var version = 0;
  var moved = [];
  function undo(err) {
    err.retry = false; // past the first write: a refusal, never a quiet retry
    // The failure is in the Log before anything else is tried: a run cut off inside the undo still says why.
    sisterLog_(p, 'failed', '[' + codeOf_(err) + '] ' + err.message + ' | undoing: putting back what was live before ' +
      'this blob (' + Object.keys(inf.deployed || {}).map(function (id) { return id + ' v' + inf.deployed[id]; }).join(', ') + ')', 'error');
    var back = sisterPutBack_(p, inf, webApps, original);
    var found = back.notes;
    var allBack = back.allBack;
    // Cleared only when every deployment is on its pre-run version and no named file still holds this
    // run's code; else sisterConverge_ keeps at it on later ticks.
    if (allBack) saveSisterState_(function (s) { var x = (s.projects || {})[p.scriptId]; if (x) x.inflight = null; });
    sisterLog_(p, 'undo', '[' + codeOf_(err) + '] ' + err.message + ' | moved before the failure: ' +
      (moved.length ? moved.map(function (m) {
        return m.dep.id + ' v' + m.from + '->v' + m.to + (m.already ? (prior ? ' (by the cut-off run)' : ' (already)') : '');
      }).join(', ') : 'none') +
      ' | found: ' + found.join('; ') + (allBack ? '' : ' | NOT everything is back: the next run tries again') +
      (version ? ' | version ' + version + ' kept for the retry (no new version then)' : ''), 'error');
    return err;
  }

  try {
    if (headPlan.changed.length) {
      var put = sisterApi_(p.scriptId, 'put', '/content', { scriptId: p.scriptId, files: headPlan.files });
      if (!put.ok) throw fail_('TS-SIS-22', 'Could not save the files: ' + apiReason_(put));
    }
    sisterLog_(p, 'content', headPlan.changed.length ? 'saved ' + headPlan.changed.join(', ') + ' (every other file, and appsscript.json, as it was)' :
      'the files were already this build; nothing saved', 'ok');
    version = sisterReusableVersion_(p, st, k, headPlan.files);
    var reused = !!version;
    if (!version) {
      var ver = sisterApi_(p.scriptId, 'post', '/versions', { description: 'sister-deploy ' + p.build });
      version = ver.ok && ver.body ? Number(ver.body.versionNumber) || 0 : 0;
      if (!version) {
        throw fail_('TS-SIS-23', 'Could not create a version (a project holds at most 200; delete old ones under ' +
          'Project History if that is the reason): ' + apiReason_(ver));
      }
      // Kept at once: a later failure reuses it rather than burning another of the 200.
      saveSisterState_(function (s) { var x = (s.projects || {})[p.scriptId]; if (x) x.pending = { key: k, version: version }; });
    }
    sisterLog_(p, 'version', 'version ' + version + (reused ? ' (made by an earlier try of this blob, checked and reused)' : ' made') +
      '; moving ' + webApps.length + ' web-app deployments to it', 'ok');
    webApps.forEach(function (d) {
      if (d.version === version) {
        sisterLog_(p, 'moved', d.id + ' already on v' + version + ' (' + (moved.length + 1) + ' of ' + webApps.length + ')', 'ok');
        moved.push({ dep: d, from: Number((inf.deployed || {})[d.id]) || d.version, to: version, already: true });
        return;
      }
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
  var map = {};
  webApps.forEach(function (d) { map[d.id] = version; });
  return { status: 'applied', version: version, moved: moved.length, createdAt: verified.createdAt, fileHashes: newHashes, deployments: map };
}

/**
 * The version an earlier try of this very blob made (state.pending), when it
 * still holds exactly the files about to go live; else 0. Read back before
 * reuse, so a version is never trusted on the state's word alone.
 */
function sisterReusableVersion_(p, st, k, files) {
  var pend = st.pending;
  if (!pend || pend.key !== k || !pend.version) return 0;
  try {
    var vf = sisterContent_(p, pend.version);
    return sisterDiffNames_(vf, files, {}).length ? 0 : Number(pend.version);
  } catch (e) {
    return 0;
  }
}

/**
 * The version every web-app deployment already runs, when it holds these
 * files and was made by sister-deploy for this build; else 0. So a run whose
 * 'done' could not be recorded is not applied again (one more version, every
 * deployment moved again) on the next tick.
 */
function sisterAlreadyLive_(p, a, newHashes) {
  if (!a.webApps.length || a.versions.length !== 1) return 0;
  var v = a.versions[0];
  var files = a.deployed[v];
  var same = Object.keys(newHashes).every(function (n) { return sisterFileHash_(files, n) === newHashes[n]; });
  if (!same) return 0;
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
 * version, that it is still a WEB_APP, and that its /exec URL is the one it
 * had. Logged; a mismatch is an error row, not an undo (the version is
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
      var web = r.ok && r.body ? (r.body.entryPoints || []).filter(function (e) { return e.entryPointType === 'WEB_APP'; })[0] : null;
      if (r.ok && !web) problems.push(d.id + ' is no longer a WEB_APP deployment');
      else if (web && d.url && (web.webApp && web.webApp.url) !== d.url) {
        problems.push(d.id + ' web-app URL changed: ' + d.url + ' -> ' + ((web.webApp && web.webApp.url) || 'none'));
      }
    } catch (e) {
      problems.push(d.id + ' not read back: ' + String((e && e.message) || e).slice(0, 150));
    }
  });
  sisterLog_(p, 'readback', problems.length ? '[TS-SIS-33] ' + fail_('TS-SIS-33', 'MISMATCH: ' + problems.join('; ')).message :
    'confirmed: ' + files.length + ' files hash as published, ' + webApps.length + ' web-app deployments on v' + version +
    ' with their /exec URLs unchanged' + (notes.length ? ' (' + notes.join('; ') + ')' : ''), problems.length ? 'error' : 'ok');
  return problems;
}

// ── a run that ended early ─────────────────────────────────────────────

/**
 * Put a project back to what in-flight record `inf` says was live before
 * sister-deploy touched it. Shared by an apply's own undo and by
 * sisterConverge_, so both end in the same place:
 *   - every deployment in inf.deployed is ASKED where it is (a move whose
 *     answer was lost may have landed) and moved back when it is off the
 *     version it was on before the run;
 *   - every named file that still holds what the run saved (inf.newHashes)
 *     is restored: from `sourceFiles` (the editor as the failing run found
 *     it) when given, else from the version that was live (inf.base). A file
 *     changed by someone since is left alone, and said so.
 * Returns { notes, allBack }; allBack is false while anything is not back
 * (the caller then keeps the record, and a later tick tries again).
 */
function sisterPutBack_(p, inf, webApps, sourceFiles) {
  var notes = [];
  var allBack = true;
  Object.keys(inf.deployed || {}).forEach(function (id) {
    var was = Number(inf.deployed[id]);
    var known = (webApps || []).filter(function (x) { return x.id === id; })[0] || null;
    var now = 0;
    var cfg = null;
    try {
      var g = sisterApi_(p.scriptId, 'get', '/deployments/' + encodeURIComponent(id));
      if (g.status === 404) { notes.push(id + ' not found'); allBack = false; return; }
      cfg = g.ok && g.body && g.body.deploymentConfig ? g.body.deploymentConfig : null;
      now = cfg ? Number(cfg.versionNumber) || 0 : 0;
    } catch (e1) { now = 0; }
    if (now === was) { notes.push(id + ' on v' + was + ' (as it was)'); return; }
    var dep = known || { id: id, manifestFileName: (cfg && cfg.manifestFileName) || 'appsscript', description: (cfg && cfg.description) || '' };
    var back;
    try { back = sisterMove_(p, dep, was); } catch (e2) { back = { ok: false, status: 0, body: null, text: e2.message }; }
    if (!back.ok) allBack = false;
    notes.push(id + ' found on ' + (now ? 'v' + now : 'an unreadable version') +
      (back.ok ? ', put back on v' + was : ', NOT put back (wanted v' + was + '): ' + apiReason_(back)));
  });
  try {
    var head = sisterContent_(p);
    var restore = [];
    (inf.names || []).forEach(function (name) {
      var h = sisterFileHash_(head, name);
      if (h === (inf.original || {})[name]) return;            // never changed, or already back
      if (h !== (inf.newHashes || {})[name]) { notes.push(name + ' left as it is (changed since the run)'); return; }
      restore.push(name);
    });
    if (restore.length) {
      var src = sourceFiles || sisterContent_(p, inf.base);
      var next = head.map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
      restore.forEach(function (name) {
        var b = src.filter(function (f) { return f.name === name; })[0];
        var at = -1;
        next.forEach(function (f, i) { if (f.name === name) at = i; });
        if (b && at >= 0) next[at] = { name: b.name, type: b.type, source: b.source };
        else if (b) next.push({ name: b.name, type: b.type, source: b.source });
        else if (at >= 0) next.splice(at, 1);
      });
      var put = sisterApi_(p.scriptId, 'put', '/content', { scriptId: p.scriptId, files: next });
      var from = sourceFiles ? 'as this run found them' : 'as in v' + inf.base;
      if (put.ok) notes.push(restore.join(', ') + ' put back ' + from);
      else { allBack = false; notes.push(restore.join(', ') + ' NOT put back: ' + apiReason_(put)); }
    }
  } catch (e3) {
    allBack = false;
    notes.push('the editor\'s files NOT put back: ' + String((e3 && e3.message) || e3).slice(0, 200));
  }
  return { notes: notes, allBack: allBack };
}

/**
 * A project left in flight whose blob is no longer due (another build
 * published, or it is backing off after a refusal). Either the interrupted
 * apply had finished (every deployment on its version: recorded as done) or
 * it is put back: each deployment found off the version it was on is moved
 * back, and each named file still holding what the run saved is restored
 * from the version that was live (a file changed since is left alone, and
 * said so). Logs what it found. Retried on later ticks until everything is
 * back; an error row at most hourly.
 */
function sisterConverge_(scriptId, now) {
  var st = (readSisterState_().projects || {})[scriptId] || {};
  var inf = st.inflight;
  if (!inf) return { status: 'current' };
  var p = { scriptId: scriptId, build: inf.build || '?' };
  try {
    var webApps = sisterWebApps_(p);
    var ids = Object.keys(inf.deployed || {});
    var pend = st.pending && st.pending.key === inf.key ? Number(st.pending.version) : 0;
    var finished = pend && ids.length && ids.every(function (id) {
      var d = webApps.filter(function (x) { return x.id === id; })[0];
      return d && d.version === pend;
    });
    if (finished) {
      saveSisterState_(function (s) {
        var x = s.projects[scriptId];
        x.done = inf.key; x.doneAt = now; x.build = inf.build; x.version = pend;
        x.fileHashes = Object.assign({}, x.fileHashes || {}, inf.newHashes || {});
        x.deployments = {}; ids.forEach(function (id) { x.deployments[id] = pend; });
        x.inflight = null; x.pending = null; x.failed = ''; x.failCount = 0; x.driftCheckedAt = now; x.driftSig = '';
      });
      sisterLog_(p, 'converge', 'the run that was cut off had finished: every web-app deployment runs v' + pend +
        '. Recorded as done; nothing moved.', 'ok');
      return { status: 'converged', direction: 'forward', version: pend };
    }
    var back = sisterPutBack_(p, inf, webApps, null);
    var notes = back.notes;
    var allBack = back.allBack;
    saveSisterState_(function (s) {
      var x = s.projects[scriptId];
      if (allBack) x.inflight = null; else x.inflight.restoreAt = now;
    });
    sisterLog_(p, 'converge', 'a run was cut off mid-apply (blob ' + String(inf.key).split('|').slice(0, 2).join(' ') +
      '); putting back what it changed: ' + (notes.join('; ') || 'nothing had changed') +
      (allBack ? '. Everything is as it was.' : '. NOT everything is back; tried again next tick.'), allBack ? 'ok' : 'error');
    return { status: 'converged', direction: 'back', complete: allBack };
  } catch (e) {
    var logNow = false;
    saveSisterState_(function (s) {
      var x = s.projects[scriptId];
      if (!x || !x.inflight) return false;
      x.inflight.restoreAt = now;
      if (!x.inflight.restoreLoggedAt || now - x.inflight.restoreLoggedAt >= SISTER_RETRY_MS) { x.inflight.restoreLoggedAt = now; logNow = true; }
    });
    var line = '[' + codeOf_(e) + '] ' + (e && e.message ? e.message : e);
    if (logNow) sisterLog_(p, 'converge', 'a run was cut off mid-apply; putting it back failed: ' + line + '. Tried again next tick.', 'error');
    else console.warn('sister-deploy converge: ' + line);
    return { status: 'error', code: codeOf_(e) };
  }
}

// ── hand edits and hand moves, hourly ─────────────────────────────────

/**
 * At most one applied project per call, each at most hourly: are its
 * web-app deployments still on the versions sister-deploy left them on, and
 * do the editor's copies of the files it deployed still hold what it
 * deployed? A row (warn) once per change; a row (ok) when it is back.
 */
function sisterDriftCheck_(now) {
  var state = readSisterState_();
  var projects = state.projects || {};
  var pick = '';
  Object.keys(projects).forEach(function (id) {
    var st = projects[id];
    if (!sisterAllowed_(id) || !st || !st.deployments || st.inflight) return;
    if (st.driftCheckedAt && now - st.driftCheckedAt < SISTER_DRIFT_EVERY_MS) return;
    if (!pick || (st.driftCheckedAt || 0) < (projects[pick].driftCheckedAt || 0)) pick = id;
  });
  if (!pick) return null;
  var st0 = projects[pick];
  var p = { scriptId: pick, build: st0.build || '?' };
  saveSisterState_(function (s) { s.projects[pick].driftCheckedAt = now; });
  try {
    var webApps = sisterWebApps_(p);
    var head = sisterContent_(p);
    var diffs = [];
    Object.keys(st0.deployments).forEach(function (id) {
      var d = webApps.filter(function (x) { return x.id === id; })[0];
      if (!d) diffs.push('deployment ' + id + ' is gone');
      else if (d.version !== Number(st0.deployments[id])) diffs.push('deployment ' + id + ' moved by hand: v' + st0.deployments[id] + ' -> v' + d.version);
    });
    webApps.forEach(function (d) {
      if (!Object.prototype.hasOwnProperty.call(st0.deployments, d.id)) diffs.push('a new web-app deployment ' + d.id + ' (v' + d.version + ')');
    });
    Object.keys(st0.fileHashes || {}).forEach(function (name) {
      var h = sisterFileHash_(head, name);
      if (h !== st0.fileHashes[name]) diffs.push(name + (h === 'absent' ? ' deleted' : ' edited') + ' in the editor');
    });
    var sig = diffs.join('; ');
    if (sig === (st0.driftSig || '')) return { scriptId: pick, drift: sig };
    saveSisterState_(function (s) { s.projects[pick].driftSig = sig; });
    if (sig) {
      sisterLog_(p, 'drift', '[TS-SIS-35] ' + fail_('TS-SIS-35', 'Changed by hand since sister-deploy applied build ' + p.build +
        ' (v' + st0.version + '): ' + sig + '. The next apply refuses a hand-edited file (TS-SIS-28) unless it is published ' +
        'with --force, and moves every web-app deployment to its new version.').message, 'warn');
    } else {
      sisterLog_(p, 'drift', 'back as sister-deploy left it (v' + st0.version + ').', 'ok');
    }
    return { scriptId: pick, drift: sig };
  } catch (e) {
    console.warn('sister-deploy drift check: ' + String((e && e.message) || e).slice(0, 200));
    return null;
  }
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
 * A state write that must land (the key file's id, done, failed, in flight):
 * under the lock when it is free within 10 s, else read-modify-write without
 * it. Only Sister.gs writes SISTER_DEPLOY, and only one run works at a time
 * (busyUntil), so the unlocked fallback loses nothing in practice. True when
 * written.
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
