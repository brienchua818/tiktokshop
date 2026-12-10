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
 * (the run stops itself at SISTER_STOP_BY_MS, TS-SIS-36, before Apps Script's
 * six-minute limit can kill it silently; every phase is saved to the state,
 * and a run that was killed anyway is reported by the next), and only a
 * scriptId on SISTER_ALLOWED:
 *
 *   preview  verify the blob, read the editor (HEAD), the web-app
 *            deployments sealed in the blob and the version(s) they run, log
 *            what an apply would change and whether it would refuse, and list
 *            the project's other web apps as left as they are. Writes nothing.
 *   apply    the same, then refuse when the editor holds undeployed changes to
 *            files the blob does not carry (TS-SIS-26), or a file the blob does
 *            carry was changed by hand since sister-deploy last applied it
 *            (TS-SIS-28, unless the blob was published with --force). Then
 *            mark the run in flight, PUT the files (the named ones replaced,
 *            appsscript.json and every other file as they are), make a version
 *            (or reuse the one an earlier failed try made), move every
 *            sealed web-app deployment to it, and read everything back. A
 *            failure puts back every deployment found moved and the old files.
 *            Any other deployment of the project is never moved or touched.
 *            Who may open a web app is its VERSION's appsscript.json
 *            webapp.access, so web apps needing different access (the
 *            Scheduler's staff ANYONE, API ANYONE_ANONYMOUS; sealed per
 *            deployment as deploymentAccess, else kept from each one's current
 *            version) get one version each: per access, the files with that
 *            webapp section, a version, its deployments moved (10 Dec: one
 *            version for both cost the API its anonymous access).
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
/**
 * The time guard: past this long from the TICK's start (autoDeployTick's
 * startedAt), a run stops itself (TS-SIS-36) between phases, every 1024
 * keystream blocks, and before each write, rather than be killed by Apps
 * Script at six minutes with no row written and its claim left standing.
 * Leaves 1.5 minutes for an undo and the rows.
 */
var SISTER_STOP_BY_MS = 4.5 * 60 * 1000;
/** After this many runs of one blob in a row stopped by the time guard, it is a refusal (with the back-off). */
var SISTER_MAX_TIMEOUTS = 6;
/** The silent returns ('none' on a manifest that vanished, a repository-check retry): at most one row per this long. */
var SISTER_QUIET_LOG_MS = 60 * 60 * 1000;
/**
 * Read-back of a moved deployment (13 Dec 2026): Google's deployment reads are
 * eventually consistent. Twice the read straight after a PUT that had answered
 * 200 said "runs v127, not v128" while the deployment WAS on v128 (Brien's
 * screenshot). So a version mismatch is read again after these waits before it
 * is called one; each wait only while the time guard leaves it, plus
 * SISTER_READBACK_SPARE_MS for the rows and the state after the read-back.
 */
var SISTER_READBACK_WAITS_MS = [2000, 4000, 8000];
var SISTER_READBACK_SPARE_MS = 20 * 1000;

/**
 * The run that holds the claim in THIS execution: { t0, phase, phaseStart,
 * phases: [[name, ms]], scriptId }. Null outside one, so sisterOpen_ called
 * on its own (tests, the editor) has no markers and no guard.
 */
var SISTER_RUN_ = null;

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
    sisterManifestReached_(manifest);
    if (!manifest) sisterManifestGone_(Date.now());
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
    var claim = sisterClaim_(work, now, t0);
    if (!claim || claim.busy) return { status: 'busy' };
    var out = { status: 'error' };
    SISTER_RUN_ = { t0: t0, phase: '', phaseStart: Date.now(), phases: [], scriptId: work.restore || work.p.scriptId };
    try {
      if (work.restore) {
        sisterPhase_('converge', true);
        out = sisterConverge_(work.restore, now);
        return out;
      }
      try {
        sisterPhase_('repo');
        checkRepoIdentity_(now);
      } catch (e) {
        if (e && e.outOfTime) { out = sisterOutOfTime_(work.p, e); return out; }
        // GitHub's weather (rate limit, 5xx): asked again next tick; a row at most hourly.
        if (e && e.retry) { out = sisterRepoRetry_(e, Date.now()); return out; }
        throw e;
      }
      out = sisterProject_(work.p, key, t0);
      return out;
    } finally {
      var end = Date.now();
      var phases = SISTER_RUN_ ? SISTER_RUN_.phases.concat(SISTER_RUN_.phase ? [[SISTER_RUN_.phase, end - SISTER_RUN_.phaseStart]] : []) : [];
      SISTER_RUN_ = null;
      saveSisterState_(function (s) {
        s.busyUntil = 0;
        if (s.run) {
          s.run.phase = 'done';
          s.run.phaseAt = end;
          s.run.ms = end - t0;
          s.run.phases = sisterPhasesText_(phases);
          s.run.outcome = (out && out.status) || 'error';
        }
      });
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
 * Take the run's claim (busyUntil). Under the same write:
 *   - a previous run that never finished (its phase is not 'done' and its
 *     claim has expired: Apps Script killed it) is found, and reported in an
 *     error row naming its last phase;
 *   - a claim still held is reported in ONE 'busy' row per claim, so a stuck
 *     claim is never silent for seven minutes;
 *   - this run is recorded (state.run) for the phase markers and the status.
 * Then a 'start' row. Returns { busy } or { ok }; null when the lock was busy.
 */
function sisterClaim_(work, now, t0) {
  var p = work.p || null;
  var scriptId = work.restore || p.scriptId;
  var k = p ? sisterKeyOf_(p) : 'converge';
  var mode = p ? p.mode : 'converge';
  var killed = null;
  var holder = null;
  var logStart = true;
  var got = updateSisterState_(function (s) {
    if (s.busyUntil && s.busyUntil > now) {
      if (s.busyLoggedFor === s.busyUntil) return false;
      s.busyLoggedFor = s.busyUntil;
      holder = { until: s.busyUntil, run: s.run ? JSON.parse(JSON.stringify(s.run)) : null };
      return { busy: true };
    }
    var prev = s.run;
    if (prev && prev.phase && prev.phase !== 'done') killed = JSON.parse(JSON.stringify(prev));
    // A blob retried or deferred every tick (the CDN, GitHub's weather) says 'start' once an hour, not every five minutes.
    if (!killed && prev && prev.key === k && (prev.outcome === 'retry' || prev.outcome === 'deferred') && s.startLoggedKey === k &&
        s.startLoggedAt && now - s.startLoggedAt < SISTER_QUIET_LOG_MS) logStart = false;
    if (logStart) { s.startLoggedAt = now; s.startLoggedKey = k; }
    s.busyUntil = now + SISTER_CLAIM_MS;
    s.busyLoggedFor = 0;
    s.run = { scriptId: scriptId, name: SISTER_ALLOWED[scriptId] || '?', mode: mode, blob: p ? p.blob : '', build: p ? p.build : '',
      key: k, startedAt: now, tickAt: t0, phase: 'claimed', phaseAt: now, ms: now - t0, phases: '', outcome: '' };
    if (killed) {
      s.lastError = ('[TS-SIS-36] previous run (started ' + sisterIso_(killed.startedAt) + ') never finished; last phase ' +
        killed.phase).slice(0, 300);
      s.lastErrorAt = now;
    }
    return { ok: true };
  });
  if (!got) return null;
  var title = (SISTER_ALLOWED[scriptId] || '?') + ' (' + scriptId.slice(0, 8) + '…)' + (p ? ' build ' + p.build : '');
  if (got.busy) {
    var r = holder.run || {};
    logEvent_('sister-deploy', 'busy', '', title + ': not started: another run holds the claim until ' + sisterIso_(holder.until) +
      ' (' + (r.name || '?') + ' ' + (r.mode || '') + ', started ' + sisterIso_(r.startedAt) + ', phase ' + (r.phase || '?') +
      ' at ' + Math.round((Number(r.ms) || 0) / 1000) + ' s). If it was killed, the claim lapses then and the next run ' +
      'says where it stopped. One row per claim.', 'warn', 1000);
    return got;
  }
  if (killed) {
    logEvent_('sister-deploy', 'error', '', '[TS-SIS-36] previous run started ' + sisterIso_(killed.startedAt) + ' (' +
      (killed.name || '?') + ' ' + (killed.mode || '') + (killed.blob ? ' ' + killed.blob : '') + ') never finished; last phase ' +
      killed.phase + ' after ' + Math.round((Number(killed.ms) || 0) / 1000) + ' s (likely killed by the 6-min limit). ' +
      'Phases done: ' + (killed.phases || 'none') + '. This run starts again.', 'error', 1000);
  }
  if (logStart) {
    logEvent_('sister-deploy', 'start', '', title + ': ' + mode + (p ? ' of ' + p.blob : '') + ', claimed ' +
      Math.round((now - t0) / 1000) + ' s into the tick.', 'ok', 1000);
  }
  return got;
}

/**
 * The time guard stopped the run (TS-SIS-36). Not a refusal of the blob:
 * logged, recorded, and tried again next tick (no hour back-off). After
 * SISTER_MAX_TIMEOUTS in a row for one blob it is a refusal like any other.
 */
function sisterOutOfTime_(p, err) {
  var k = sisterKeyOf_(p);
  var st0 = (readSisterState_().projects || {})[p.scriptId] || {};
  if (st0.timeoutKey === k && (Number(st0.timeoutCount) || 0) + 1 >= SISTER_MAX_TIMEOUTS) {
    // Out of time SISTER_MAX_TIMEOUTS runs in a row: not the weather; a refusal, with the back-off.
    err.message += ' (' + SISTER_MAX_TIMEOUTS + ' runs in a row: now a refusal)';
    return sisterFailed_(p, err);
  }
  var count = 1;
  var line = '[' + codeOf_(err) + '] ' + err.message;
  saveSisterState_(function (s) {
    s.projects = s.projects || {};
    var st = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
    count = st.timeoutKey === k ? (Number(st.timeoutCount) || 0) + 1 : 1;
    st.timeoutKey = k;
    st.timeoutCount = count;
    st.lastError = line.slice(0, 300);
    st.lastErrorAt = Date.now();
  });
  sisterLog_(p, 'timeout', line + ' (' + count + ' in a row; at ' + SISTER_MAX_TIMEOUTS + ' it is a refusal with the ' +
    'hour back-off).' + sisterTimings_(), 'error');
  return { status: 'timeout', code: codeOf_(err), count: count, phase: err.phase };
}

/** The repository check could not be made (GitHub's weather): retried next tick; a 'waiting' row at most hourly. */
function sisterRepoRetry_(err, now) {
  var logNow = false;
  saveSisterState_(function (s) {
    if (s.repoRetryLoggedAt && now - s.repoRetryLoggedAt < SISTER_QUIET_LOG_MS) return false;
    s.repoRetryLoggedAt = now;
    logNow = true;
  });
  var line = '[' + codeOf_(err) + '] ' + err.message;
  if (logNow) {
    logEvent_('sister-deploy', 'waiting', '', 'The repository check (is brienchua818/tiktokshop still this repository?) got no ' +
      'answer from GitHub: ' + line + '. Nothing is deployed until it answers; asked again every tick, this row at most hourly.', 'warn', 1000);
  } else {
    console.warn('sister-deploy (will retry): ' + line);
  }
  return { status: 'retry', code: codeOf_(err) };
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

/**
 * The manifest could not be read (GitHub 0/429/5xx): retry next tick; one
 * 'waiting' row after 30 minutes, then one an hour while it lasts.
 */
function sisterManifestRetry_(err, now) {
  var warn = false;
  var since = now;
  saveSisterState_(function (s) {
    if (!s.manifestRetrySince) {
      s.manifestRetrySince = now;
      s.manifestRetryWarned = false;
    } else if (!s.manifestRetryWarned && now - s.manifestRetrySince >= SISTER_WAIT_WARN_MS) {
      s.manifestRetryWarned = now;
      warn = true;
    } else if (s.manifestRetryWarned && now - Number(s.manifestRetryWarned) >= SISTER_QUIET_LOG_MS) {
      s.manifestRetryWarned = now;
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

/**
 * The manifest answered again: forget an outage (one state write, only when
 * there was one), and remember once that a manifest has been seen, so a
 * later 404 is a vanished manifest worth a row (sisterManifestGone_).
 */
function sisterManifestReached_(manifest) {
  var s0 = readSisterState_();
  var seen = !!(manifest && manifest.projects && manifest.projects.length) && !s0.manifestSeenAt;
  if (!s0.manifestRetrySince && !seen) return;
  saveSisterState_(function (s) {
    s.manifestRetrySince = 0;
    s.manifestRetryWarned = false;
    if (seen) s.manifestSeenAt = Date.now();
  });
}

/**
 * DEPLOY.json answered 404 ('none'): quiet on a backend that never saw a
 * manifest listing a project, but once one was seen, a row at most hourly,
 * so a manifest that vanished (or a URL that broke) is not silent.
 */
function sisterManifestGone_(now) {
  var s0 = readSisterState_();
  if (!s0.manifestSeenAt || (s0.noneLoggedAt && now - s0.noneLoggedAt < SISTER_QUIET_LOG_MS)) return;
  saveSisterState_(function (s) { s.noneLoggedAt = now; });
  logEvent_('sister-deploy', 'none', '', 'apps-script/sister/DEPLOY.json answered 404 on main (it was there ' +
    sisterIso_(s0.manifestSeenAt) + ' or later): nothing is deployed until it is back. This row at most hourly.', 'warn', 1000);
}

// ── where a run is: phase markers and the time guard ────────────────

/**
 * Enter phase `name`: the previous phase's time is recorded, the time guard
 * checked (unless `noCheck`), and the phase saved to the SISTER_DEPLOY state
 * (state.run) so a run Apps Script kills still says where it was. Cheap: one
 * short-lock read-modify-write of one property. No-op outside a claimed run.
 */
function sisterPhase_(name, noCheck) {
  var r = SISTER_RUN_;
  if (!r) return;
  var now = Date.now();
  if (r.phase) r.phases.push([r.phase, now - r.phaseStart]);
  r.phase = name;
  r.phaseStart = now;
  if (!noCheck) sisterCheckTime_(name);
  var summary = sisterPhasesText_(r.phases);
  try {
    var saved = updateSisterState_(function (s) {
      if (!s.run) return false;
      s.run.phase = name;
      s.run.phaseAt = now;
      s.run.ms = now - r.t0;
      s.run.phases = summary;
    }, 500);
    if (saved === undefined) console.warn('sister-deploy: phase ' + name + ' not saved (the lock was busy)');
  } catch (e) {
    console.warn('sister-deploy: phase ' + name + ' not saved: ' + String((e && e.message) || e).slice(0, 200));
  }
}

/** Throws TS-SIS-36 when the claimed run is past SISTER_STOP_BY_MS from the tick's start. */
function sisterCheckTime_(phase) {
  var r = SISTER_RUN_;
  if (!r) return;
  var el = Date.now() - r.t0;
  if (el <= SISTER_STOP_BY_MS) return;
  throw fail_('TS-SIS-36', 'out of time in phase ' + phase + ' after ' + Math.round(el / 1000) + ' s (the run stops itself ' +
    'at ' + (SISTER_STOP_BY_MS / 60000) + ' minutes from the tick\'s start, before Apps Script\'s six-minute limit ends it ' +
    'without a word). Not a refusal of the blob: tried again next tick.', { outOfTime: true, phase: phase });
}

/** "fetch 120 ms, sha 31 ms, ..." for the rows. */
function sisterPhasesText_(phases) {
  return phases.map(function (x) { return x[0] + ' ' + x[1] + ' ms'; }).join(', ');
}

/** The phase timings so far, closing the current phase, as a row suffix: " [timings: ...; 2.4 s since the tick started]". */
function sisterTimings_() {
  var r = SISTER_RUN_;
  if (!r) return '';
  var now = Date.now();
  var list = r.phases.concat(r.phase ? [[r.phase, now - r.phaseStart]] : []);
  return ' [timings: ' + (sisterPhasesText_(list) || 'none') + '; ' + ((now - r.t0) / 1000).toFixed(1) + ' s since the tick started]';
}

/** Milliseconds the time guard still allows this run (Infinity outside a claimed run). */
function sisterTimeLeftMs_() {
  var r = SISTER_RUN_;
  return r ? SISTER_STOP_BY_MS - (Date.now() - r.t0) : Infinity;
}

/** A pause; its own function so a test can stand in for it (and move the clock). */
function sisterSleep_(ms) {
  Utilities.sleep(ms);
}

function sisterIso_(ms) {
  return ms ? new Date(Number(ms)).toISOString() : '?';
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

// ── pure-JS SHA-256 / HMAC-SHA256 ─────────────────────────────────────
//
// Why not Utilities: the first real 1 MB preview was killed by the six-minute
// limit inside the keystream. Each Utilities.computeHmacSha256Signature call
// is a JS -> Java -> JS round trip of byte arrays; 24,000 of them (one per 32
// bytes) plus million-element JS arrays took minutes. Here every keystream
// block is two SHA-256 compressions on typed arrays with the HMAC key's
// inner and outer states computed ONCE, so the bytes never leave JS. The
// output is byte for byte HMAC-SHA256 (the Python vector test pins it).

var SISTER_SHA_K_ = null;
var SISTER_SHA_W_ = null;
var SISTER_SHA_IV_ = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

function sisterShaTables_() {
  if (SISTER_SHA_K_) return;
  SISTER_SHA_K_ = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  SISTER_SHA_W_ = new Int32Array(64);
}

/** One SHA-256 compression of the 16 words already in W[0..15] into state H (Int32Array(8)). */
function sisterShaRounds_(H, W) {
  var K = SISTER_SHA_K_;
  var t, x, y;
  for (t = 16; t < 64; t++) {
    x = W[t - 15];
    y = W[t - 2];
    W[t] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[t - 7] +
      (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[t - 16] | 0;
  }
  var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
  var t1, t2;
  for (t = 0; t < 64; t++) {
    t1 = h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[t] + W[t] | 0;
    t2 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c)) | 0;
    h = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0;
  }
  H[0] = H[0] + a | 0; H[1] = H[1] + b | 0; H[2] = H[2] + c | 0; H[3] = H[3] + d | 0;
  H[4] = H[4] + e | 0; H[5] = H[5] + f | 0; H[6] = H[6] + g | 0; H[7] = H[7] + h | 0;
}

/** Compress the 64 bytes of `bytes` (Uint8Array or byte array; signed is fine) at offset `o` into H. */
function sisterShaBlock_(H, bytes, o) {
  var W = SISTER_SHA_W_;
  for (var t = 0; t < 16; t++, o += 4) {
    W[t] = ((bytes[o] & 255) << 24) | ((bytes[o + 1] & 255) << 16) | ((bytes[o + 2] & 255) << 8) | (bytes[o + 3] & 255);
  }
  sisterShaRounds_(H, W);
}

/**
 * Finish a SHA-256 whose state H0 has already absorbed `prefixLen` bytes (a
 * multiple of 64) over msg[from..to). Returns the 32-byte digest (Uint8Array).
 */
function sisterShaFinish_(H0, prefixLen, msg, from, to) {
  var H = new Int32Array(H0);
  var n = to - from;
  var o = from;
  for (; o + 64 <= to; o += 64) sisterShaBlock_(H, msg, o);
  var rest = to - o;
  var tail = new Uint8Array(rest + 9 > 64 ? 128 : 64);
  for (var i = 0; i < rest; i++) tail[i] = msg[o + i] & 255;
  tail[rest] = 0x80;
  var bits = (prefixLen + n) * 8;
  var L = tail.length;
  tail[L - 1] = bits & 255;
  tail[L - 2] = (bits >>> 8) & 255;
  tail[L - 3] = (bits >>> 16) & 255;
  tail[L - 4] = (bits >>> 24) & 255;
  tail[L - 5] = Math.floor(bits / 4294967296) & 255;
  for (i = 0; i < L; i += 64) sisterShaBlock_(H, tail, i);
  var out = new Uint8Array(32);
  for (i = 0; i < 8; i++) {
    out[4 * i] = H[i] >>> 24; out[4 * i + 1] = (H[i] >>> 16) & 255; out[4 * i + 2] = (H[i] >>> 8) & 255; out[4 * i + 3] = H[i] & 255;
  }
  return out;
}

/** An HMAC-SHA256 key's inner and outer states, computed once: { i, o } (Int32Array(8) each). */
function sisterHmacKey_(key) {
  sisterShaTables_();
  var k = key;
  if (k.length > 64) k = sisterShaFinish_(new Int32Array(SISTER_SHA_IV_), 0, key, 0, key.length);
  var ip = new Uint8Array(64);
  var op = new Uint8Array(64);
  for (var i = 0; i < 64; i++) {
    var b = i < k.length ? k[i] & 255 : 0;
    ip[i] = b ^ 0x36;
    op[i] = b ^ 0x5c;
  }
  var hi = new Int32Array(SISTER_SHA_IV_);
  var ho = new Int32Array(SISTER_SHA_IV_);
  sisterShaBlock_(hi, ip, 0);
  sisterShaBlock_(ho, op, 0);
  return { i: hi, o: ho };
}

/** HMAC-SHA256 of msg[from..to) (whole msg when omitted) under a sisterHmacKey_ state. Uint8Array(32). */
function sisterHmac_(st, msg, from, to) {
  if (from == null) { from = 0; to = msg.length; }
  var inner = sisterShaFinish_(st.i, 64, msg, from, to);
  return sisterShaFinish_(st.o, 64, inner, 0, 32);
}

/**
 * out[i] = ct[from + i] XOR keystream, where keystream block n is
 * HMAC(Kenc, nonce | uint32be(n)). Two compressions per 32 bytes, no
 * allocation in the loop. `check` (optional) is called every 1024 blocks.
 */
function sisterKeystreamXor_(st, nonce, ct, from, to, out, check) {
  sisterShaTables_();
  var W = SISTER_SHA_W_;
  var H = new Int32Array(8);
  var Hi = st.i, Ho = st.o;
  var n0 = ((nonce[0] & 255) << 24) | ((nonce[1] & 255) << 16) | ((nonce[2] & 255) << 8) | (nonce[3] & 255);
  var n1 = ((nonce[4] & 255) << 24) | ((nonce[5] & 255) << 16) | ((nonce[6] & 255) << 8) | (nonce[7] & 255);
  var n2 = ((nonce[8] & 255) << 24) | ((nonce[9] & 255) << 16) | ((nonce[10] & 255) << 8) | (nonce[11] & 255);
  var n3 = ((nonce[12] & 255) << 24) | ((nonce[13] & 255) << 16) | ((nonce[14] & 255) << 8) | (nonce[15] & 255);
  var len = to - from;
  for (var i = 0, n = 0; i < len; i += 32, n++) {
    if ((n & 1023) === 0 && n && check) check();
    // inner: 64 key bytes already absorbed, then nonce(16) | n(4), padded: 84 bytes = 672 bits
    W[0] = n0; W[1] = n1; W[2] = n2; W[3] = n3; W[4] = n; W[5] = 0x80000000 | 0;
    W[6] = 0; W[7] = 0; W[8] = 0; W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0; W[15] = 672;
    H[0] = Hi[0]; H[1] = Hi[1]; H[2] = Hi[2]; H[3] = Hi[3]; H[4] = Hi[4]; H[5] = Hi[5]; H[6] = Hi[6]; H[7] = Hi[7];
    sisterShaRounds_(H, W);
    // outer: 64 key bytes, then the 32-byte inner digest, padded: 96 bytes = 768 bits
    W[0] = H[0]; W[1] = H[1]; W[2] = H[2]; W[3] = H[3]; W[4] = H[4]; W[5] = H[5]; W[6] = H[6]; W[7] = H[7];
    W[8] = 0x80000000 | 0; W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0; W[15] = 768;
    H[0] = Ho[0]; H[1] = Ho[1]; H[2] = Ho[2]; H[3] = Ho[3]; H[4] = Ho[4]; H[5] = Ho[5]; H[6] = Ho[6]; H[7] = Ho[7];
    sisterShaRounds_(H, W);
    var end = len - i < 32 ? len - i : 32;
    var o = from + i;
    if (end === 32) {
      for (var w = 0; w < 8; w++) {
        var h = H[w], q = o + 4 * w, r = i + 4 * w;
        out[r] = ct[q] ^ (h >>> 24);
        out[r + 1] = ct[q + 1] ^ (h >>> 16);
        out[r + 2] = ct[q + 2] ^ (h >>> 8);
        out[r + 3] = ct[q + 3] ^ h;
      }
    } else {
      for (var j = 0; j < end; j++) out[i + j] = ct[o + j] ^ (H[j >> 2] >>> (24 - 8 * (j & 3)));
    }
  }
  return out;
}

/**
 * Strict standard base64 (whitespace skipped, '=' padding only at the end)
 * straight into a Uint8Array: no million-element JS array. Throws (plain Error) when it is not base64.
 */
function sisterBase64Bytes_(text) {
  var map = new Int16Array(256);
  var abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var i;
  for (i = 0; i < 256; i++) map[i] = -1;
  for (i = 0; i < 64; i++) map[abc.charCodeAt(i)] = i;
  map[32] = map[9] = map[10] = map[13] = map[12] = map[11] = -2;
  map[61] = -3;
  var s = String(text);
  var out = new Uint8Array(Math.floor(s.length * 3 / 4) + 3);
  var acc = 0, bits = 0, k = 0, pad = 0;
  for (i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    var v = c < 256 ? map[c] : -1;
    if (v >= 0) {
      if (pad) throw new Error('data after "=" padding');
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[k++] = (acc >>> bits) & 255;
      }
    } else if (v === -3) {
      pad++;
    } else if (v !== -2) {
      throw new Error('character ' + i + ' is not a base64 character');
    }
  }
  if (pad > 2 || bits >= 6) throw new Error('its length or padding is wrong');
  return out.subarray(0, k);
}

/**
 * UTF-8 bytes (Uint8Array) to a string, in chunks. A malformed sequence
 * becomes U+FFFD per maximal subpart, as the WHATWG decoder (and node's
 * Buffer) does. Only a published, MAC-verified plaintext reaches it.
 */
function sisterUtf8_(b) {
  var parts = [];
  var buf = new Uint16Array(16388);
  var n = 0;
  var len = b.length;
  for (var i = 0; i < len;) {
    var c = b[i];
    var cp;
    if (c < 0x80) {
      cp = c;
      i++;
    } else {
      var need = 0, lo = 0x80, hi = 0xbf;
      if (c >= 0xc2 && c <= 0xdf) { need = 1; cp = c & 0x1f; }
      else if (c >= 0xe0 && c <= 0xef) { need = 2; cp = c & 0x0f; if (c === 0xe0) lo = 0xa0; if (c === 0xed) hi = 0x9f; }
      else if (c >= 0xf0 && c <= 0xf4) { need = 3; cp = c & 0x07; if (c === 0xf0) lo = 0x90; if (c === 0xf4) hi = 0x8f; }
      if (!need) {
        cp = 0xfffd;
        i++;
      } else {
        var j = 1;
        for (; j <= need; j++) {
          var d = i + j < len ? b[i + j] : -1;
          if (d < lo || d > hi) break;
          lo = 0x80;
          hi = 0xbf;
          cp = (cp << 6) | (d & 0x3f);
        }
        if (j <= need) cp = 0xfffd;
        i += j;
      }
    }
    if (cp > 0xffff) {
      cp -= 0x10000;
      buf[n++] = 0xd800 | (cp >> 10);
      buf[n++] = 0xdc00 | (cp & 0x3ff);
    } else {
      buf[n++] = cp;
    }
    if (n >= 16384) {
      parts.push(String.fromCharCode.apply(null, buf.subarray(0, n)));
      n = 0;
    }
  }
  if (n) parts.push(String.fromCharCode.apply(null, buf.subarray(0, n)));
  return parts.join('');
}

/**
 * Verify and decrypt one blob (its base64 text). Returns the plaintext
 * string. Throws TS-SIS-03 / -25 / -04 when it is not base64, not a blob, or
 * the tag does not verify; nothing is decrypted then. Pure JS over typed
 * arrays (see above); phase markers and the time guard (sisterPhase_,
 * sisterCheckTime_) apply only inside a claimed run.
 */
function sisterOpen_(keyBytes, base64Text) {
  sisterPhase_('base64');
  var raw;
  try {
    raw = sisterBase64Bytes_(base64Text);
  } catch (e) {
    throw fail_('TS-SIS-03', 'The blob is not base64: ' + String((e && e.message) || e).slice(0, 100));
  }
  var magic = asciiBytes_(SISTER_MAGIC);
  if (raw.length < magic.length + 16 + 32 || !sameBytes_(raw.subarray(0, magic.length), magic)) {
    throw fail_('TS-SIS-25', 'The blob does not start with ' + SISTER_MAGIC + ', or is too short to be one.');
  }
  var key = sisterHmacKey_(keyBytes);
  var kenc = sisterHmacKey_(sisterHmac_(key, asciiBytes_('enc')));
  var kmac = sisterHmacKey_(sisterHmac_(key, asciiBytes_('mac')));
  var ctFrom = magic.length + 16;
  var ctTo = raw.length - 32;
  sisterPhase_('mac');
  // nonce | ct is one contiguous run of raw: hashed in place, never copied.
  if (!sameBytes_(sisterHmac_(kmac, raw, magic.length, ctTo), raw.subarray(ctTo))) {
    throw fail_('TS-SIS-04', 'The blob\'s MAC does not verify: it was changed, damaged, or sealed with ' +
      'another key. Nothing was decrypted or deployed.');
  }
  sisterPhase_('keystream');
  var pt = new Uint8Array(ctTo - ctFrom);
  sisterKeystreamXor_(kenc, raw.subarray(magic.length, ctFrom), raw, ctFrom, ctTo, pt,
    function () { sisterCheckTime_('keystream'); });
  sisterPhase_('parse');
  return sisterUtf8_(pt);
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
  var text = sisterTitle_(p) + ': ' + detail;
  // A long row (a preview listing many files) is cut in the middle, so its timings at the end are kept.
  var at = text.lastIndexOf(' [timings: ');
  if (text.length > 3000 && at > 0) {
    var tail = text.slice(at);
    text = text.slice(0, 3000 - tail.length - 1) + '…' + tail;
  }
  logEvent_('sister-deploy', action, '', text, result, 3000);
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
    sisterPhase_('record', true);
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
      st.timeoutKey = '';
      st.timeoutCount = 0;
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
    if (e && e.outOfTime) return sisterOutOfTime_(p, e);
    return sisterFailed_(p, e);
  }
}

/** A refusal: recorded as failed for this blob, with the back-off (1 h, 2 h, 4 h) and the give-up. Logged. */
function sisterFailed_(p, e) {
  var k = sisterKeyOf_(p);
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
    st.lastErrorAt = Date.now();
    st.deferCount = 0;
    st.timeoutKey = '';
    st.timeoutCount = 0;
  });
  var tail;
  if (count >= SISTER_MAX_FAILS) {
    tail = ' ' + '[' + 'TS-SIS-30] ' + fail_('TS-SIS-30', 'Given up on this blob after ' + count + ' tries: it is not ' +
      'tried again. Fix the cause, then publish again (a new blob starts over).').message;
  } else {
    tail = ' Tried again in ' + sisterHours_(SISTER_RETRY_MS * Math.pow(2, count - 1)) + ' (try ' + count + ' of ' +
      SISTER_MAX_FAILS + ').';
  }
  sisterLog_(p, p.mode === 'apply' ? 'refused' : 'preview', 'FAILED, nothing more done: ' + reason + tail + sisterTimings_(), 'error');
  return { status: count >= SISTER_MAX_FAILS ? 'gaveup' : 'failed', code: codeOf_(e) };
}

/**
 * Not a failure: the CDN served a DEPLOY.json and a blob that do not match
 * yet, or GitHub / Google did not answer before anything was written. Asked
 * again next tick; one 'waiting' row once it has lasted 30 minutes, then one
 * an hour while it lasts.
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
      st.retryWarned = now;
      warn = true;
    } else if (st.retryWarned && now - Number(st.retryWarned) >= SISTER_QUIET_LOG_MS) {
      // Still not over: once an hour, so a retry that lasts all evening is never silent.
      st.retryWarned = now;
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
  sisterPhase_('fetch');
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
  sisterPhase_('sha');
  // The text, hashed as UTF-8 by Utilities in one call: base64 is ASCII, so these are the bytes GitHub served,
  // without the response's bytes as a million-element JS array.
  if (textSha256_(body) !== p.blobSha256) {
    throw fail_('TS-SIS-11', p.blob + ' does not hash to the manifest\'s blobSha256 yet (GitHub\'s CDN caches each file ' +
      'for 5 minutes, so one may be newer than the other; or main moved between the two reads; or the pair was not ' +
      'committed together).', { retry: true });
  }
  var plain = JSON.parse(sisterOpen_(key.bytes, body));
  sisterPhase_('filehash');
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
    branch: plain.branch || '', access: sisterSealedAccess_(plain.deploymentAccess, sealedIds) };
}

/** The "Who has access" values a blob may seal per deployment (appsscript.json webapp.access). */
var SISTER_ACCESS_VALUES = ['ANYONE', 'ANYONE_ANONYMOUS', 'DOMAIN'];

/**
 * Apps Script takes access ANYONE_ANONYMOUS ("Anyone") only with executeAs
 * USER_DEPLOYING ("Execute as: Me"): with USER_ACCESSING nobody is signed in
 * to run as, and anonymous calls still get 401. A section sealed
 * ANYONE_ANONYMOUS is given USER_DEPLOYING (sisterAssess_), and the read-back
 * checks it (sisterReadBack_).
 */
var SISTER_ANON_EXECUTE_AS = 'USER_DEPLOYING';

/** The problem with a webapp section's executeAs for its access, or '' (none, or not ANYONE_ANONYMOUS). */
function sisterExecuteAsProblem_(webapp) {
  if (!webapp || webapp.access !== 'ANYONE_ANONYMOUS' || webapp.executeAs === SISTER_ANON_EXECUTE_AS) return '';
  return 'access ANYONE_ANONYMOUS with executeAs ' + String(webapp.executeAs || '(not set)') + ', not ' +
    SISTER_ANON_EXECUTE_AS + ' (anonymous calls get 401)';
}

/**
 * The blob's per-deployment access ({ id: 'ANYONE' | 'ANYONE_ANONYMOUS' |
 * 'DOMAIN' }), or null when it seals none (each deployment then keeps the
 * access its current version has). Every key must be a sealed deployment id
 * and every value one of SISTER_ACCESS_VALUES, else TS-SIS-37.
 */
function sisterSealedAccess_(raw, sealedIds) {
  if (raw === undefined || raw === null) return null;
  var bad = [];
  var out = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) bad.push('it is not a map of deployment id to access');
  else {
    Object.keys(raw).forEach(function (id) {
      if (sealedIds.indexOf(id) < 0) bad.push(id + ' is not one of the sealed deployments');
      else if (SISTER_ACCESS_VALUES.indexOf(raw[id]) < 0) bad.push(id + ' has "' + String(raw[id]).slice(0, 40) + '"');
      else out[id] = raw[id];
    });
  }
  if (bad.length) {
    throw fail_('TS-SIS-37', 'The per-deployment access sealed in the blob is not usable: ' + bad.join('; ') +
      ' (allowed: ' + SISTER_ACCESS_VALUES.join(', ') + '). Fix deploymentAccess in publish_sister.py and publish again. Refusing.');
  }
  return out;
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

/**
 * Every deployment of the project, as { id, version, web, kind, manifestFileName, description, url }:
 * `version` 0 for HEAD, `web` true for a WEB_APP entry point, `kind` what it is in words.
 */
function sisterDeployments_(p) {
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
      var points = d.entryPoints || [];
      var web = points.filter(function (e) { return e.entryPointType === 'WEB_APP'; })[0];
      var version = Number(cfg.versionNumber) || 0;
      out.push({ id: d.deploymentId, version: version, web: !!web,
        kind: !version ? 'the HEAD (test) deployment' : web ? 'a versioned web app' :
          'a deployment of type ' + (points.map(function (e) { return e.entryPointType; }).join(' + ') || 'none') + ', not a web app',
        manifestFileName: cfg.manifestFileName || 'appsscript', description: cfg.description || '',
        url: (web && web.webApp && web.webApp.url) || '' });
    });
    token = r.body.nextPageToken || '';
    if (!token) break;
  }
  return out;
}

/** Every versioned web-app deployment: { id, version, manifestFileName, description, url }. Never HEAD. */
function sisterWebApps_(p) {
  return sisterDeployments_(p).filter(function (d) { return d.web && d.version; });
}

// UTF-8 byte count in pure JS: Blob.getBytes() would hand the whole file across as a plain JS byte
// array just to print its size (about 2.6 million elements per Scheduler preview). A lone surrogate
// counts 3 (U+FFFD), as node's Buffer does.
function bytesOfText_(text) {
  var s = String(text), n = s.length, bytes = n, i, c, d;
  for (i = 0; i < n; i++) {
    c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) { bytes += 1; continue; }
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { bytes += 2; i++; continue; }
    }
    bytes += 2;
  }
  return bytes;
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

/**
 * The names, outside `skip`, of files that differ between a and b (type or
 * source; missing on one side). With `sansWebapp`, appsscript.json is
 * compared without its "webapp" section (who may open each web app is set
 * per deployment, so it is no undeployed edit).
 */
function sisterDiffNames_(a, b, skip, sansWebapp) {
  var names = [];
  (a || []).concat(b || []).forEach(function (f) {
    if (names.indexOf(f.name) < 0 && !Object.prototype.hasOwnProperty.call(skip, f.name)) names.push(f.name);
  });
  return names.filter(function (n) {
    if (sansWebapp && n === 'appsscript') return sisterManifestSansWebapp_(a) !== sisterManifestSansWebapp_(b);
    return sisterFileHash_(a, n) !== sisterFileHash_(b, n);
  });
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
 * The "webapp" section of a file list's appsscript.json: { state, webapp }.
 * state 'yes' (webapp the object), 'no' (no section), 'none' (no
 * appsscript.json) or 'unreadable'; webapp is null unless 'yes'.
 */
function sisterWebappOf_(files) {
  var src = sisterManifestOf_(files);
  if (src === null) return { state: 'none', webapp: null };
  try {
    var m = JSON.parse(src);
    if (!m || typeof m !== 'object' || Array.isArray(m)) return { state: 'unreadable', webapp: null };
    return m.webapp && typeof m.webapp === 'object' ? { state: 'yes', webapp: m.webapp } : { state: 'no', webapp: null };
  } catch (e) {
    return { state: 'unreadable', webapp: null };
  }
}

/** JSON with object keys sorted: two webapp sections compare equal whatever order Google keeps their keys in. */
function sisterCanon_(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x === undefined ? null : x);
  if (Array.isArray(x)) return '[' + x.map(sisterCanon_).join(',') + ']';
  return '{' + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ':' + sisterCanon_(x[k]); }).join(',') + '}';
}

/** "ANYONE_ANONYMOUS" for a webapp section, "(no webapp section)" for none. */
function sisterAccessText_(webapp) {
  return webapp ? String(webapp.access || '(no access set)') : '(no webapp section)';
}

/**
 * The appsscript.json source with its "webapp" section set to `webapp` (removed
 * for null), every other key as it was. The source itself when the section is
 * already that, so a project whose deployments all keep their access is
 * written byte for byte as before. TS-SIS-38 when it cannot be read.
 */
function sisterManifestWith_(src, webapp) {
  var m;
  try { m = JSON.parse(src); } catch (e) { m = null; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    throw fail_('TS-SIS-38', 'appsscript.json in the editor is not readable JSON, so the web apps\' access (its "webapp" ' +
      'section) cannot be set per deployment. Fix it in the editor (Project Settings > Show appsscript.json) and publish ' +
      'again. Nothing was changed.');
  }
  var had = m.webapp && typeof m.webapp === 'object' ? m.webapp : null;
  if (sisterCanon_(had) === sisterCanon_(webapp)) return src;
  if (webapp) m.webapp = JSON.parse(JSON.stringify(webapp));
  else delete m.webapp;
  return JSON.stringify(m, null, 2);
}

/** `files` (copied) with appsscript.json's webapp section set to `webapp`. TS-SIS-38 when it has none to set. */
function sisterFilesWithWebapp_(files, webapp) {
  var hit = false;
  var out = files.map(function (f) {
    if (f.name !== 'appsscript' || f.type !== 'JSON') return { name: f.name, type: f.type, source: f.source };
    hit = true;
    return { name: f.name, type: f.type, source: sisterManifestWith_(String(f.source), webapp) };
  });
  if (!hit && webapp) {
    throw fail_('TS-SIS-39', 'The project has no appsscript.json, so the web apps\' access cannot be set per deployment. ' +
      'Nothing was changed.');
  }
  return out;
}

/**
 * The hash of an appsscript.json source with its "webapp" section left out:
 * two versions that differ ONLY in who may open the web app are the same
 * code, and each deployment keeps its own access (sisterAssess_). Unreadable
 * JSON is hashed as it is.
 */
function sisterManifestSansWebapp_(files) {
  var src = sisterManifestOf_(files);
  if (src === null) return 'absent';
  try {
    var m = JSON.parse(src);
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      delete m.webapp;
      return 'JSON:' + textSha256_(sisterCanon_(m));
    }
  } catch (e) { /* hashed as it is below */ }
  return sisterFileHash_(files, 'appsscript');
}

/**
 * Everything an apply decides on, read without writing. sister-deploy manages
 * ONLY the web-app deployments sealed in the blob: every other deployment of
 * the project (old pinned web apps other people may use, HEAD, API
 * executables) is listed in the preview and never read for drift, moved, put
 * back or read back.
 *   head        the editor's files (GET content)
 *   webApps     the sealed deployments, each a versioned web app (in the API's order)
 *   others      every other versioned web-app deployment: left as they are
 *   versions    the distinct versions the sealed ones run, and `deployed[v]` each one's files
 *   base        the files of the first deployment's version: what is LIVE
 *   plan        base with the blob's files replaced: what goes live
 *   headDrift   per deployed version, files the blob does NOT carry (appsscript
 *               included) in which the editor differs from it: undeployed edits
 *               an apply would otherwise ship (TS-SIS-26)
 *   handEdits   files the blob carries that were changed by hand since
 *               sister-deploy last applied them (TS-SIS-28)
 *   idProblem   a sealed deployment is missing, or is not a versioned web app (TS-SIS-20)
 *   sections    per sealed deployment id, { webapp, current, from }: the
 *               appsscript.json "webapp" section its version must carry
 *               (who may open it), what its current version carries, and
 *               where the wanted one came from ('blob' when the blob seals
 *               its access, else its current version 'vN'); forcedFrom is
 *               the executeAs it would have had when a sealed
 *               ANYONE_ANONYMOUS section is set to USER_DEPLOYING, else ''
 *   groups      the sealed deployments grouped by wanted section, in the
 *               blob's order (the first holds the first sealed deployment,
 *               staff): [{ key, webapp, deps }]. One group: one new version,
 *               as always; two: one version each.
 *
 * appsscript.json's webapp section is compared out of headDrift: each web
 * app's access lives in its own version's manifest (10 Dec: the staff and
 * API Scheduler web apps need different access, so their versions differ
 * there and only there).
 */
function sisterAssess_(p, verified, st) {
  sisterPhase_('content');
  var head = sisterContent_(p);
  sisterPhase_('deployments');
  var all = sisterDeployments_(p);
  var sealed = (verified.deploymentIds || []).map(String);
  var isSealed = {};
  sealed.forEach(function (id) { isSealed[id] = true; });
  var webApps = all.filter(function (d) { return isSealed[d.id] && d.web && d.version; });
  var others = all.filter(function (d) { return !isSealed[d.id] && d.web && d.version; });
  var problems = [];
  sealed.forEach(function (id) {
    var d = all.filter(function (x) { return x.id === id; })[0];
    if (!d) problems.push(id + ' is not a deployment of the project');
    else if (!d.web || !d.version) problems.push(id + ' is ' + d.kind);
  });
  var idProblem = problems.length ? 'The blob was sealed for ' + sealed.length + ' web-app deployments (' +
    sealed.join(', ') + '), but ' + problems.join('; ') + ' (the project\'s versioned web apps: ' +
    (sisterWebAppsText_(webApps.concat(others)) || 'none') + ')' : '';

  // Only the sealed deployments' versions: another web app pinned to an old version is not ours to compare.
  var versions = [];
  webApps.forEach(function (d) { if (versions.indexOf(d.version) < 0) versions.push(d.version); });
  var deployed = {};
  versions.forEach(function (v) { deployed[v] = sisterContent_(p, v); });

  var named = {};
  verified.files.forEach(function (f) { named[f.name] = true; });
  var headDrift = [];
  versions.forEach(function (v) {
    var names = sisterDiffNames_(head, deployed[v], named, true);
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

  // Who may open each web app: the blob's sealed access when it has one, else what its version has now.
  var baseWeb = sisterWebappOf_(base).webapp;
  var access = verified.access || null;
  var sections = {};
  webApps.forEach(function (d) {
    var cur = sisterWebappOf_(deployed[d.version]);
    var current = cur.state === 'unreadable' ? baseWeb : cur.webapp;
    var sealedOne = access && Object.prototype.hasOwnProperty.call(access, d.id);
    var wantWeb = sealedOne ? Object.assign({}, current || baseWeb || {}, { access: access[d.id] }) : current;
    // Every other key comes from the version it runs now, which may be another web app's (10 Dec: the API on the
    // staff version). Anonymous access works only as USER_DEPLOYING, whatever the staff web app runs as.
    var forced = '';
    if (sealedOne && wantWeb.access === 'ANYONE_ANONYMOUS' && wantWeb.executeAs !== SISTER_ANON_EXECUTE_AS) {
      forced = String(wantWeb.executeAs || '(not set)');
      wantWeb.executeAs = SISTER_ANON_EXECUTE_AS;
    }
    sections[d.id] = {
      webapp: wantWeb,
      current: current,
      from: sealedOne ? 'blob' : 'v' + d.version,
      forcedFrom: forced
    };
  });
  var groups = [];
  sealed.forEach(function (id) {
    var d = webApps.filter(function (x) { return x.id === id; })[0];
    if (!d) return;
    var key = sisterCanon_(sections[id].webapp);
    var g = groups.filter(function (x) { return x.key === key; })[0];
    if (!g) groups.push(g = { key: key, webapp: sections[id].webapp, deps: [] });
    g.deps.push(d);
  });
  // The editor's own webapp section is no undeployed edit when it is one a sealed web app runs or is to run
  // (an apply leaves the editor with the first one's). Any other (access changed in the editor, never
  // deployed) is: an apply would overwrite it, so it is refused like any other undeployed edit (TS-SIS-26).
  var headWeb = sisterWebappOf_(head);
  if (headWeb.state !== 'unreadable' && webApps.length && !webApps.some(function (d) {
    var hk = sisterCanon_(headWeb.webapp);
    return hk === sisterCanon_(sections[d.id].current) || hk === sisterCanon_(sections[d.id].webapp);
  })) {
    var what = 'appsscript (webapp access ' + sisterAccessText_(headWeb.webapp) + ', which no sealed web app runs or is to run)';
    versions.forEach(function (v) {
      var e = headDrift.filter(function (x) { return x.version === v; })[0];
      if (!e) headDrift.push(e = { version: v, names: [] });
      if (e.names.indexOf('appsscript') < 0) e.names.push(what);
    });
  }
  sisterPhase_('assess');
  return {
    head: head, webApps: webApps, others: others, versions: versions, deployed: deployed, base: base,
    plan: sisterNextFiles_(base, verified.files), headDrift: headDrift, handEdits: handEdits, idProblem: idProblem,
    webapp: sisterWebappSection_(head), sections: sections, groups: groups
  };
}

/** "STAFF ANYONE (v40), API ANYONE_ANONYMOUS (sealed; v40 has ANYONE)" for the rows. */
function sisterAccessPlanText_(a) {
  return a.webApps.map(function (d) {
    var sec = a.sections[d.id];
    var want = sisterAccessText_(sec.webapp);
    var now = sisterAccessText_(sec.current);
    var run = sec.forcedFrom ? '; executeAs ' + SISTER_ANON_EXECUTE_AS + ', not ' + sec.forcedFrom + ' as the version it runs' : '';
    return d.id + ' ' + want + (sec.from === 'blob' ? ' (sealed' + (now === want ? '' : '; v' + d.version + ' has ' + now) + run + ')' :
      ' (as v' + d.version + ')');
  }).join(', ');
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
      'puts every web app on a new version built from the editor (each keeping its own access) and would change those ' +
      'files on the ones not on v' + clean[0] + '. ' +
      'Put every web app on a version with the same files by hand first (Apps Script editor > Deploy > Manage ' +
      'deployments: edit each, pick such a version; each keeps its own access), or put those files in ' +
      'delivery-scheduler and publish them with the rest; ' +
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
  if (a.idProblem) refusals.push('TS-SIS-20: ' + a.idProblem);
  else if (!a.webApps.length) refusals.push('TS-SIS-19: no versioned web-app deployment');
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
    'Web-app deployments it manages (sealed in the blob): ' + (sisterWebAppsText_(a.webApps) || 'none') + '. ' +
    (a.others.length ? 'Other web-app deployments, left as they are: ' + sisterWebAppsText_(a.others) + '. ' : '') +
    (a.webApps.length ? 'Access each would run with: ' + sisterAccessPlanText_(a) + ' (an apply makes ' + a.groups.length + ' version' +
      (a.groups.length === 1 ? '' : 's') + ', one per access). ' : '') +
    'appsscript.json has a webapp section: ' +
    a.webapp + '. ' + (refusals.length ? 'An apply would ' + (blocking.length ? 'REFUSE' : 'go ahead') + ': ' +
    refusals.join(' | ') + '. ' : 'An apply would go ahead. ') + 'Nothing changed.' + sisterTimings_(),
    blocking.length || a.webapp !== 'yes' ? 'warn' : 'ok');
  return { status: 'previewed', files: a.base.length, deployments: a.webApps.length, others: a.others.length, refusals: refusals };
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
  if (a.idProblem) throw fail_('TS-SIS-20', a.idProblem + '. Refusing before any change.');
  if (!webApps.length) throw fail_('TS-SIS-19', 'The project has no versioned web-app deployment to move.');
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
  var firstId = a.groups[0].deps[0].id;

  var live = sisterAlreadyLive_(p, a, newHashes);
  if (live) {
    var liveVs = sisterDistinct_(Object.keys(live).map(function (id) { return live[id]; }));
    sisterLog_(p, 'current', 'already live: every sealed web-app deployment runs ' +
      (liveVs.length === 1 ? 'v' + liveVs[0] : webApps.map(function (d) { return d.id + ' v' + live[d.id]; }).join(', ')) +
      ' ("sister-deploy ' + p.build + '"), which holds these files, with its access (' + sisterAccessPlanText_(a) +
      '). No version made, nothing moved.' + sisterTimings_(), 'ok');
    return { status: 'applied', version: live[firstId], moved: 0, createdAt: verified.createdAt, fileHashes: newHashes, deployments: live };
  }
  if (Date.now() - t0 > SISTER_WRITE_BY_MS) return { status: 'deferred' };
  sisterPhase_('write');

  if (a.handEdits.length) {
    sisterLog_(p, 'force', 'published with --force: overwriting what was changed by hand: ' + a.handEdits.join(', '), 'warn');
  }
  var headPlan = sisterNextFiles_(a.head, verified.files);
  // One step per distinct access: the editor's files with appsscript.json's webapp section set to it, a version of
  // them, that group's deployments moved to it. The first group (the first sealed deployment, staff) goes LAST, so
  // the editor is left with its section. One group (every web app keeps one access; the AWB Generator) is one
  // step with appsscript.json exactly as it was: the deploy it always was. Built before any write: an unreadable
  // appsscript.json (TS-SIS-38) is refused with nothing changed.
  var keepManifest = a.groups.length === 1 && sisterWebappOf_(headPlan.files).state === 'unreadable';
  var steps = a.groups.slice(1).concat(a.groups.slice(0, 1)).map(function (g) {
    return { g: g, files: keepManifest ? headPlan.files : sisterFilesWithWebapp_(headPlan.files, g.webapp) };
  });
  var manifests = sisterDistinct_(steps.map(function (x) { return sisterFileHash_(x.files, 'appsscript'); }));
  // A run of this very blob that Apps Script cut off: its record says what was live BEFORE sister-deploy
  // touched anything, so it is kept as it is. Re-marking it from the half-applied project would make the
  // undo put things back to the half-applied state (a web app left on the new build, the editor holding
  // undeployed files) and then call that 'as it was'.
  var prior = st.inflight && st.inflight.key === k ? st.inflight : null;
  var inf = prior || { key: k, build: p.build, at: Date.now(), base: a.versions[0], deployed: deployedMap,
    names: verified.files.map(function (f) { return f.name; }), original: {}, newHashes: newHashes,
    manifests: manifests, originalManifest: sisterFileHash_(a.head, 'appsscript') };
  // The editor's own webapp section (a few bytes, not the file): a put-back with no copy of the editor's files
  // (sisterConverge_) rebuilds appsscript.json with it, not with whichever web app's section inf.base carries.
  var headWebNow = sisterWebappOf_(a.head);
  if (!prior && headWebNow.state !== 'unreadable') inf.originalWebapp = headWebNow.webapp;
  if (!prior) verified.files.forEach(function (f) { inf.original[f.name] = sisterFileHash_(a.head, f.name); });
  else inf.manifests = sisterDistinct_((prior.manifests || []).concat(manifests));
  // The editor's files as this run found them: what its own undo puts back. A carried-forward run did not see
  // them (the cut-off run had saved over them), so its undo restores from the version that was live (inf.base).
  var original = prior ? null : a.head.map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
  // In flight BEFORE the first write: a run Apps Script ends here is put right by the next (sisterConverge_).
  var marked = saveSisterState_(function (s) {
    s.projects = s.projects || {};
    var x = s.projects[p.scriptId] = s.projects[p.scriptId] || {};
    if (x.inflight && x.inflight.key === k) {
      x.inflight.carried = (Number(x.inflight.carried) || 0) + 1;
      x.inflight.manifests = sisterDistinct_((x.inflight.manifests || []).concat(manifests));
      return;
    }
    x.inflight = inf;
  });
  if (!marked) throw fail_('TS-SIS-34', 'Could not record the run as in flight (Script Properties did not save); nothing was written.');
  if (prior) {
    sisterLog_(p, 'converge', 'carrying forward a run of this blob that was cut off (started ' +
      new Date(Number(prior.at) || Date.now()).toISOString() + '); what was live before it: ' +
      Object.keys(prior.deployed || {}).map(function (id) { return id + ' v' + prior.deployed[id]; }).join(', ') +
      '. A failure now puts everything back to that.', 'ok');
  }

  var pend = st.pending && st.pending.key === k ? st.pending : null;
  var candidates = pend ? sisterDistinct_([].concat(pend.versions || [], pend.version ? [pend.version] : [])
    .map(Number).filter(function (v) { return v > 0; })) : [];
  var made = [];      // the versions this run put deployments on, in order
  var targets = {};   // deployment id -> the version it goes to
  var moved = [];
  function undo(err) {
    err.retry = false; // past the first write: a refusal, never a quiet retry
    // The failure is in the Log before anything else is tried: a run cut off inside the undo still says why.
    sisterLog_(p, 'failed', '[' + codeOf_(err) + '] ' + err.message + ' | undoing: putting back what was live before ' +
      'this blob (' + Object.keys(inf.deployed || {}).map(function (id) { return id + ' v' + inf.deployed[id]; }).join(', ') + ')' +
      sisterTimings_(), 'error');
    sisterPhase_('undo', true);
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
      (made.length ? ' | version' + (made.length === 1 ? ' ' : 's ') + made.join(', ') + ' kept for the retry (no new version then)' : ''), 'error');
    return err;
  }

  try {
    var cur = a.head;
    steps.forEach(function (step, si) {
      var g = step.g;
      var ids = g.deps.map(function (d) { return d.id; }).join(', ');
      var accessText = sisterAccessText_(g.webapp);
      var changed = sisterDiffNames_(cur, step.files, {});
      if (changed.length) {
        sisterCheckTime_('write');
        var put = sisterApi_(p.scriptId, 'put', '/content', { scriptId: p.scriptId, files: step.files });
        if (!put.ok) throw fail_('TS-SIS-22', 'Could not save the files: ' + apiReason_(put));
      }
      var manifestChanged = changed.indexOf('appsscript') >= 0;
      var codeNames = si === 0 ? headPlan.changed : changed.filter(function (n) { return n !== 'appsscript'; });
      var codeSaved = changed.some(function (n) { return n !== 'appsscript'; });
      cur = step.files;
      var parts = [];
      if (codeSaved) parts.push('saved ' + codeNames.join(', '));
      if (manifestChanged) parts.push('appsscript.json webapp set to access ' + accessText + ' for ' + ids);
      sisterLog_(p, 'content', parts.length ? parts.join('; ') + (manifestChanged ? ' (every other file, and every other ' +
        'appsscript.json key, as it was)' : ' (every other file, and appsscript.json, as it was)') :
        'the files were already this build' + (steps.length > 1 ? ' with access ' + accessText : '') + '; nothing saved', 'ok');

      var version = sisterReusableVersion_(p, candidates.filter(function (v) { return made.indexOf(v) < 0; }), step.files);
      var reused = !!version;
      if (!version) {
        sisterPhase_('version');
        var ver = sisterApi_(p.scriptId, 'post', '/versions', { description: 'sister-deploy ' + p.build +
          (steps.length > 1 ? ' access ' + accessText : '') });
        version = ver.ok && ver.body ? Number(ver.body.versionNumber) || 0 : 0;
        if (!version) {
          throw fail_('TS-SIS-23', 'Could not create a version (a project holds at most 200; delete old ones under ' +
            'Project History if that is the reason): ' + apiReason_(ver));
        }
      }
      made.push(version);
      g.deps.forEach(function (d) { targets[d.id] = version; });
      // Kept at once: a later failure reuses it rather than burning another of the 200, and a run cut off
      // after the last move is recognised as finished (sisterConverge_) by every deployment's own version.
      var pendNow = { key: k, version: version, versions: sisterDistinct_(candidates.concat(made)), deployments: Object.assign({}, targets) };
      saveSisterState_(function (s) { var x = (s.projects || {})[p.scriptId]; if (x) x.pending = pendNow; });
      sisterLog_(p, 'version', 'version ' + version + (reused ? ' (made by an earlier try of this blob, checked and reused)' : ' made') +
        (steps.length > 1 ? ' with access ' + accessText + '; moving ' + ids + ' (' + g.deps.length + ' of the ' + webApps.length +
          ' sealed web-app deployments) to it' : '; moving the ' + webApps.length + ' sealed web-app deployments to it') +
        (a.others.length ? ' (' + a.others.length + ' other web apps left as they are)' : ''), 'ok');
      g.deps.forEach(function (d) {
        if (d.version === version) {
          sisterLog_(p, 'moved', d.id + ' already on v' + version + ' (' + (moved.length + 1) + ' of ' + webApps.length + ')', 'ok');
          moved.push({ dep: d, from: Number((inf.deployed || {})[d.id]) || d.version, to: version, already: true });
          return;
        }
        sisterPhase_('move');
        var r = sisterMove_(p, d, version);
        if (!r.ok) throw fail_('TS-SIS-24', 'Could not move web-app deployment ' + d.id + ' to version ' + version + ': ' + apiReason_(r));
        moved.push({ dep: d, from: d.version, to: version });
        // One row per move as it happens: if Apps Script ends the run here, the Log says which moved.
        sisterLog_(p, 'moved', d.id + ' v' + d.version + '->v' + version + ' (' + moved.length + ' of ' + webApps.length + ')', 'ok');
      });
    });
  } catch (e) {
    throw undo(e);
  }
  sisterLog_(p, 'deploy', 'every sealed web-app deployment moved: ' +
    moved.map(function (m) { return m.dep.id + ' v' + m.from + '->v' + m.to; }).join(', '), 'ok');
  var wanted = {};
  webApps.forEach(function (d) { wanted[d.id] = a.sections[d.id].webapp; });
  try {
    sisterPhase_('readback', true);
    sisterReadBack_(p, verified.files, webApps, targets, wanted);
  } catch (e) {
    // Every deployment has moved: a read-back trouble is reported, never a failed deploy.
    sisterLog_(p, 'readback', 'not read back (the deploy itself went through): ' + String((e && e.message) || e).slice(0, 200), 'warn');
  }
  var map = {};
  webApps.forEach(function (d) { map[d.id] = targets[d.id]; });
  return { status: 'applied', version: targets[firstId], moved: moved.length, createdAt: verified.createdAt, fileHashes: newHashes,
    deployments: map };
}

/** The values of `list` once each, in first-seen order. */
function sisterDistinct_(list) {
  var out = [];
  (list || []).forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); });
  return out;
}

/**
 * Of `candidates` (versions an earlier try of this very blob made, from
 * state.pending), the one that holds exactly `files` (appsscript.json
 * included, so its access too); else 0. Read back before reuse, so a version
 * is never trusted on the state's word alone.
 */
function sisterReusableVersion_(p, candidates, files) {
  for (var i = 0; i < (candidates || []).length; i++) {
    try {
      var vf = sisterContent_(p, candidates[i]);
      if (!sisterDiffNames_(vf, files, {}).length) return Number(candidates[i]);
    } catch (e) { /* not readable: not reused */ }
  }
  return 0;
}

/**
 * Per sealed deployment, the version it already runs ({ id: version }), when
 * every one runs a version that holds these files, carries the access it
 * should (sisterAssess_'s sections) and was made by sister-deploy for this
 * build; else null. So a run whose 'done' could not be recorded is not
 * applied again (more versions, every deployment moved again) on the next tick.
 */
function sisterAlreadyLive_(p, a, newHashes) {
  if (!a.webApps.length) return null;
  var out = {};
  var desc = {};
  var want = 'sister-deploy ' + p.build;
  for (var i = 0; i < a.webApps.length; i++) {
    var d = a.webApps[i];
    var files = a.deployed[d.version];
    var same = Object.keys(newHashes).every(function (n) { return sisterFileHash_(files, n) === newHashes[n]; });
    if (!same) return null;
    if (sisterCanon_(sisterWebappOf_(files).webapp) !== sisterCanon_(a.sections[d.id].webapp)) return null;
    if (desc[d.version] === undefined) {
      var r = sisterApi_(p.scriptId, 'get', '/versions/' + d.version);
      var text = r.ok && r.body ? String(r.body.description || '') : '';
      desc[d.version] = text === want || text.indexOf(want + ' access ') === 0;
    }
    if (!desc[d.version]) return null;
    out[d.id] = d.version;
  }
  return out;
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
 * version (targets[id]), that the version's appsscript.json gives it the
 * access it should have (wanted[id], a webapp section; null: not checked)
 * and runs as it should (wanted[id].executeAs; ANYONE_ANONYMOUS only as
 * USER_DEPLOYING, sisterExecuteAsProblem_),
 * that it is still a WEB_APP, and that its /exec URL is the one it had.
 * Logged, with "ID access X on vN" per deployment; a mismatch is an error
 * row, not an undo (the version is already live and verified on the way
 * in). A deployment that reads back on another version is read again after
 * SISTER_READBACK_WAITS_MS (Google's reads lag a PUT): matching then is
 * "confirmed (after N re-reads)"; still off after every wait the time guard
 * allows is the TS-SIS-33 error.
 */
function sisterReadBack_(p, files, webApps, targets, wanted) {
  var problems = [];
  var notes = [];
  var rereads = 0;
  var lagged = [];
  var accessNotes = [];
  var versionWeb = {};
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
  var readDep = function (d) {
    var r = sisterApi_(p.scriptId, 'get', '/deployments/' + encodeURIComponent(d.id));
    return { r: r, v: r.ok && r.body && r.body.deploymentConfig ? Number(r.body.deploymentConfig.versionNumber) : 0 };
  };
  webApps.forEach(function (d) {
    var version = Number(targets[d.id]);
    try {
      var x = readDep(d), first = x.v, tries = 0, waited = 0;
      while (x.v !== version && tries < SISTER_READBACK_WAITS_MS.length &&
             sisterTimeLeftMs_() > SISTER_READBACK_WAITS_MS[tries] + SISTER_READBACK_SPARE_MS) {
        sisterSleep_(SISTER_READBACK_WAITS_MS[tries]);
        waited += SISTER_READBACK_WAITS_MS[tries];
        tries++;
        rereads++;
        x = readDep(d);
      }
      if (tries && x.v === version) lagged.push(d.id + ' read v' + (first || '?') + ' first, v' + version + ' after ' + tries + ' re-read' + (tries === 1 ? '' : 's'));
      if (x.v !== version) {
        problems.push(d.id + ' runs v' + (x.v || '?') + ', not v' + version +
          (tries ? ' (read ' + (tries + 1) + ' times over ' + Math.round(waited / 1000) + ' s)' :
            SISTER_RUN_ && sisterTimeLeftMs_() <= SISTER_READBACK_WAITS_MS[0] + SISTER_READBACK_SPARE_MS ? ' (not read again: out of time)' : ''));
      } else {
        // Who may open it is the version's appsscript.json webapp.access (10 Dec: the API web app needs ANYONE_ANONYMOUS).
        if (versionWeb[version] === undefined) {
          try { versionWeb[version] = sisterWebappOf_(sisterContent_(p, version)); } catch (e4) { versionWeb[version] = null; }
        }
        var got = versionWeb[version];
        var want = wanted ? wanted[d.id] : null;
        if (!got) problems.push(d.id + ' access on v' + version + ' not read back');
        else {
          accessNotes.push(d.id + ' access ' + sisterAccessText_(got.webapp) + ' on v' + version);
          if (want && (!got.webapp || got.webapp.access !== want.access)) {
            problems.push(d.id + ' runs v' + version + ' with access ' + sisterAccessText_(got.webapp) + ', not ' + sisterAccessText_(want));
          } else if (want && want.executeAs && got.webapp.executeAs !== want.executeAs) {
            problems.push(d.id + ' runs v' + version + ' as ' + String(got.webapp.executeAs || '(not set)') + ', not ' + want.executeAs);
          } else if (sisterExecuteAsProblem_(got.webapp)) {
            problems.push(d.id + ' runs v' + version + ' with ' + sisterExecuteAsProblem_(got.webapp));
          }
        }
      }
      var r = x.r;
      var web = r.ok && r.body ? (r.body.entryPoints || []).filter(function (e) { return e.entryPointType === 'WEB_APP'; })[0] : null;
      if (r.ok && !web) problems.push(d.id + ' is no longer a WEB_APP deployment');
      else if (web && d.url && (web.webApp && web.webApp.url) !== d.url) {
        problems.push(d.id + ' web-app URL changed: ' + d.url + ' -> ' + ((web.webApp && web.webApp.url) || 'none'));
      }
    } catch (e) {
      problems.push(d.id + ' not read back: ' + String((e && e.message) || e).slice(0, 150));
    }
  });
  if (lagged.length) notes.push('Google lagged: ' + lagged.join('; '));
  var vs = sisterDistinct_(webApps.map(function (d) { return Number(targets[d.id]); }));
  sisterLog_(p, 'readback', problems.length ? '[TS-SIS-33] ' + fail_('TS-SIS-33', 'MISMATCH: ' + problems.join('; ') +
      (accessNotes.length ? ' (read: ' + accessNotes.join(', ') + ')' : '')).message :
    'confirmed' + (rereads ? ' (after ' + rereads + ' re-read' + (rereads === 1 ? '' : 's') + ')' : '') + ': ' + files.length + ' files hash as published, ' + webApps.length + ' web-app deployments on v' + vs.join(', v') +
    ' with their /exec URLs unchanged' + (notes.length ? ' (' + notes.join('; ') + ')' : '') + '. ' + accessNotes.join(', ') +
    sisterTimings_(), problems.length ? 'error' : 'ok');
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
 *     it) when given, else from the version that was live (inf.base), with
 *     appsscript.json as the editor had it (sisterOriginalManifest_). A file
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
    // appsscript.json, when the run set its webapp section (one per access) and it still holds one of those.
    var mh = sisterFileHash_(head, 'appsscript');
    if (inf.originalManifest && mh !== inf.originalManifest && (inf.manifests || []).indexOf(mh) >= 0 &&
        (inf.names || []).indexOf('appsscript') < 0) restore.push('appsscript');
    if (restore.length) {
      var src = sourceFiles || sisterContent_(p, inf.base);
      var manifestNote = '';
      if (!sourceFiles && restore.indexOf('appsscript') >= 0) {
        var om = sisterOriginalManifest_(p, inf, src);
        if (om.file) src = src.filter(function (f) { return f.name !== 'appsscript'; }).concat([om.file]);
        manifestNote = om.note;
      }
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
      if (put.ok) notes.push(restore.join(', ') + ' put back ' + from + (manifestNote ? ' (' + manifestNote + ')' : ''));
      else { allBack = false; notes.push(restore.join(', ') + ' NOT put back: ' + apiReason_(put)); }
    }
  } catch (e3) {
    allBack = false;
    notes.push('the editor\'s files NOT put back: ' + String((e3 && e3.message) || e3).slice(0, 200));
  }
  return { notes: notes, allBack: allBack };
}

/**
 * The editor's appsscript.json as it was before the run, for a put-back that
 * has no copy of the editor's files (sisterConverge_): { file, note }.
 * inf.base's manifest is only right when the editor carried ITS webapp
 * section; with the web apps on different versions (staff ANYONE, API
 * ANYONE_ANONYMOUS) it may have carried the other one. So: the first version
 * a sealed deployment ran before the run whose appsscript.json hashes as the
 * editor's did (inf.originalManifest), else inf.base's with the editor's own
 * webapp section (inf.originalWebapp), else inf.base's as it is (a record
 * made before the section was kept). `baseFiles` are inf.base's files.
 */
function sisterOriginalManifest_(p, inf, baseFiles) {
  var mine = function (files) { return (files || []).filter(function (f) { return f.name === 'appsscript'; })[0] || null; };
  var vs = sisterDistinct_([Number(inf.base)].concat(Object.keys(inf.deployed || {}).map(function (id) {
    return Number(inf.deployed[id]);
  })).filter(function (v) { return v > 0; }));
  for (var i = 0; i < vs.length; i++) {
    var files = vs[i] === Number(inf.base) ? baseFiles : null;
    if (!files) { try { files = sisterContent_(p, vs[i]); } catch (e) { files = null; } }
    if (files && inf.originalManifest && sisterFileHash_(files, 'appsscript') === inf.originalManifest) {
      return { file: mine(files), note: 'appsscript.json as the editor had it, from v' + vs[i] };
    }
  }
  var b = mine(baseFiles);
  if (b && Object.prototype.hasOwnProperty.call(inf, 'originalWebapp')) {
    try {
      return { file: { name: b.name, type: b.type, source: sisterManifestWith_(String(b.source), inf.originalWebapp) },
        note: 'appsscript.json from v' + inf.base + ' with the editor\'s webapp access ' + sisterAccessText_(inf.originalWebapp) };
    } catch (e2) { /* unreadable: as in inf.base below */ }
  }
  return { file: b, note: '' };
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
    var target = sisterPendingTargets_(st.pending && st.pending.key === inf.key ? st.pending : null, ids);
    var finished = target && ids.length && ids.every(function (id) {
      var d = webApps.filter(function (x) { return x.id === id; })[0];
      return d && d.version === target[id];
    });
    if (finished) {
      var vs = sisterDistinct_(ids.map(function (id) { return target[id]; }));
      saveSisterState_(function (s) {
        var x = s.projects[scriptId];
        x.done = inf.key; x.doneAt = now; x.build = inf.build; x.version = target[ids[0]];
        x.fileHashes = Object.assign({}, x.fileHashes || {}, inf.newHashes || {});
        x.deployments = {}; ids.forEach(function (id) { x.deployments[id] = target[id]; });
        x.inflight = null; x.pending = null; x.failed = ''; x.failCount = 0; x.driftCheckedAt = now; x.driftSig = '';
      });
      sisterLog_(p, 'converge', 'the run that was cut off had finished: every web-app deployment runs ' +
        (vs.length === 1 ? 'v' + vs[0] : ids.map(function (id) { return id + ' v' + target[id]; }).join(', ')) +
        '. Recorded as done; nothing moved.', 'ok');
      return { status: 'converged', direction: 'forward', version: target[ids[0]] };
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

/**
 * Where an apply of this blob puts each deployment ({ id: version }), from
 * its state.pending: `deployments` (one version per access), or the single
 * `version` of a record written before there was more than one. Null while
 * any of `ids` has no version yet (the run was cut off before making it).
 */
function sisterPendingTargets_(pend, ids) {
  if (!pend) return null;
  var out = {};
  var all = ids.every(function (id) {
    var v = pend.deployments ? Number(pend.deployments[id]) || 0 : Number(pend.version) || 0;
    out[id] = v;
    return v > 0;
  });
  return all ? out : null;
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
    // Only the deployments sister-deploy moved: any other web app (old pinned ones, new ones) is not its own.
    Object.keys(st0.fileHashes || {}).forEach(function (name) {
      var h = sisterFileHash_(head, name);
      if (h !== st0.fileHashes[name]) diffs.push(name + (h === 'absent' ? ' deleted' : ' edited') + ' in the editor');
    });
    var sig = diffs.join('; ');
    if (sig === (st0.driftSig || '')) return { scriptId: pick, drift: sig };
    saveSisterState_(function (s) { s.projects[pick].driftSig = sig; });
    if (sig) {
      sisterLog_(p, 'drift', '[TS-SIS-35] ' + fail_('TS-SIS-35', 'Changed by hand since sister-deploy applied build ' + p.build +
        ' (' + sisterLeftText_(st0) + '): ' + sig + '. The next apply refuses a hand-edited file (TS-SIS-28) unless it is published ' +
        'with --force, and moves every sealed web-app deployment to a new version with its own access.').message, 'warn');
    } else {
      sisterLog_(p, 'drift', 'back as sister-deploy left it (' + sisterLeftText_(st0) + ').', 'ok');
    }
    return { scriptId: pick, drift: sig };
  } catch (e) {
    console.warn('sister-deploy drift check: ' + String((e && e.message) || e).slice(0, 200));
    return null;
  }
}

/** "v51" when every deployment was left on one version, else "STAFF v52, API v51". */
function sisterLeftText_(st) {
  var deps = st.deployments || {};
  var ids = Object.keys(deps);
  var vs = sisterDistinct_(ids.map(function (id) { return Number(deps[id]); }));
  if (vs.length > 1) return ids.map(function (id) { return id + ' v' + deps[id]; }).join(', ');
  return 'v' + (vs[0] || st.version);
}

// ── for the About screen (deployStatus_) ──────────────────────────────

/**
 * The sister block of deployStatus_: the claim, where the last run got to,
 * the last error, and per project done / failed / last error. Built from
 * named fields only, so nothing else in the state (and never the key, which
 * is not in it) reaches the app.
 */
function sisterStatus_() {
  try {
    var s = readSisterState_();
    var run = s.run || null;
    var projects = {};
    Object.keys(s.projects || {}).forEach(function (id) {
      if (!sisterAllowed_(id)) return;
      var st = s.projects[id] || {};
      projects[SISTER_ALLOWED[id]] = {
        script_id: id,
        done: st.done || '',
        done_at: st.doneAt ? sisterIso_(st.doneAt) : '',
        failed: st.failed || '',
        fail_count: Number(st.failCount) || 0,
        failed_at: st.failedAt ? sisterIso_(st.failedAt) : '',
        last_error: st.lastError || '',
        timeouts: Number(st.timeoutCount) || 0,
        in_flight: !!st.inflight,
        version: Number(st.version) || 0
      };
    });
    return {
      busy_until: s.busyUntil && s.busyUntil > Date.now() ? sisterIso_(s.busyUntil) : '',
      run: run ? {
        project: run.name || '', mode: run.mode || '', blob: run.blob || '', build: run.build || '',
        started_at: run.startedAt ? sisterIso_(run.startedAt) : '',
        phase: run.phase || '', phase_at: run.phaseAt ? sisterIso_(run.phaseAt) : '',
        ms: Number(run.ms) || 0, phases: run.phases || '', outcome: run.outcome || ''
      } : null,
      last_error: s.lastError || '',
      last_error_at: s.lastErrorAt ? sisterIso_(s.lastErrorAt) : '',
      key_fp: s.keyFp || '',
      projects: projects
    };
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 200) };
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
