/**
 * Self-deploy: the backend updates itself from the public repository.
 *
 * Why
 * ---
 * Every fix used to wait for Brien to paste TikShopBackend.gs into the editor
 * and click Deploy → Manage deployments → Edit → New version. A fix merged at
 * night went live whenever he next sat at a laptop, and "did you paste it yet"
 * was a question only he could answer.
 *
 * How
 * ---
 * A time trigger (autoDeployTick, every five minutes) reads
 * apps-script/DEPLOY.json on main — { build, sha256, lines }, written by
 * build-single-file.py next to the bundle. It is current only when that
 * sha256 is the one last deployed AND the code running (the project's HEAD,
 * which is what triggers execute) carries the manifest's build. Otherwise it
 * confirms the repository is still the one with DEPLOY_REPO_ID, fetches the
 * bundle, checks that its bytes hash to exactly that sha256, sanity-checks and
 * compiles it, and then, through the Apps Script API with the script's own
 * OAuth token:
 *
 *   1. GET  projects/{id}/deployments      the live web-app deployment,
 *                                          before anything is changed
 *   2. GET  projects/{id}/content          the project's files (kept, to undo)
 *   3. PUT  projects/{id}/content          the ONE file holding BACKEND_BUILD
 *                                          replaced; every other file (and
 *                                          appsscript.json) sent back as is
 *   4. POST projects/{id}/versions         an immutable version of that code
 *   5. PUT  projects/{id}/deployments/{d}  the LIVE web-app deployment moved
 *                                          to the version — same /exec URL
 *
 * If 3, 4 or 5 fails — an error answer, or a fetch that THROWS (a timeout,
 * "Service invoked too many times") — the files from 2 are PUT back, so HEAD
 * never runs code the web app does not.
 *
 * A run can also die where no catch runs: the six-minute limit. So before 3
 * the run is marked in the state (`inflight`), and every run starts by
 * checking that HEAD's build is the build the live deployment runs. When they
 * differ it converges before anything else, without GitHub
 * (convergeHeadAndLive_): forward — a version of HEAD, the deployment moved to
 * it — when HEAD is exactly the verified bundle that was being deployed;
 * otherwise back — HEAD's backend file restored from the live version.
 *
 * The first tick after installAutoDeploy does the first deploy itself: a
 * version of main, and the live deployment moved to it. Nobody clicks Deploy.
 * Once an hour a current check also asks Google which version the deployment
 * runs, so one moved by hand is noticed and put back on main.
 *
 * What it will not do
 * -------------------
 * - Take its source from anywhere but the constants below. The repository is
 *   fixed in code, never read from a request or a property, pinned by its
 *   numeric id, and no GitHub redirect is followed.
 * - Run for anyone but its trigger (autoDeployTick needs the triggerUid of
 *   this project's own autoDeployTick trigger) or the owner in the editor
 *   (install/uninstall): the web app is anonymous.
 * - Deploy a bundle whose bytes do not hash to the manifest's sha256. A
 *   mismatch normally means main moved between the two fetches (or the CDN
 *   served one file fresher than the other); the next run simply retries.
 * - Deploy a bundle that lacks doPost, its own build stamp, or this updater,
 *   or that does not compile. A deploy that removed or broke the updater
 *   would be the last one ever.
 * - Touch appsscript.json. Scopes are granted by Brien, in person; a pushed
 *   manifest that asked for more would just break every trigger until he
 *   re-authorised. So a build that needs a NEW scope still needs him.
 * - Create a second deployment. The /exec URL belongs to the deployment and
 *   is baked into the app and Partner Center (README: "keep the same
 *   deployment").
 *
 * State lives in ONE Script Property, AUTO_DEPLOY, as JSON — the deployed
 * sha256, build and version, the deploy in flight, the last check of the
 * live deployment and of the repository's identity, the last error and when
 * it was last warned about — so the project's property list does not grow.
 *
 * Locking: the script lock is held only for the property read-modify-write,
 * never across a network call, so a deploy never makes a push wait. Two runs
 * that overlap are kept apart by a claim stamp in the same property.
 *
 * Set up once, by hand: AUTO-DEPLOY.md, then run installAutoDeploy().
 */

var DEPLOY_MANIFEST_URL = 'https://raw.githubusercontent.com/brienchua818/tiktokshop/main/apps-script/DEPLOY.json';
var BUNDLE_URL = 'https://raw.githubusercontent.com/brienchua818/tiktokshop/main/apps-script/TikShopBackend.gs';

/**
 * The trust anchor. A GitHub account or repository name can be given up and
 * claimed by someone else, and raw.githubusercontent.com would then serve
 * THEIR files at the URLs above. The repository's numeric id never moves to
 * another repository, so before every deploy the name is checked to still
 * belong to this id. A rename answers with a redirect, which is not followed.
 * (`gh api repos/brienchua818/tiktokshop --jq .id`, read 2 Dec 2026.)
 */
var DEPLOY_REPO_API_URL = 'https://api.github.com/repos/brienchua818/tiktokshop';
var DEPLOY_REPO_ID = 1357132103;

var SCRIPT_API_BASE = 'https://script.googleapis.com/v1/projects/';
var DEPLOY_STATE_KEY = 'AUTO_DEPLOY';

/**
 * The trigger's handler. Public, without the trailing underscore, because
 * Apps Script treats a name ending in "_" as private and a trigger pointed at
 * one fails with "Script function not found".
 */
var DEPLOY_TRIGGER_FN = 'autoDeployTick';
var DEPLOY_EVERY_MINUTES = 5;

/** One warning per bundle per hour; a failing deploy retries every 5 min. */
var DEPLOY_WARN_EVERY_MS = 60 * 60 * 1000;

/**
 * GitHub answering 429 or 5xx (or not at all) is GitHub's weather, not a
 * fault here: the run is retried in five minutes and only noted in lastError.
 * It is warned about once it has lasted this long.
 */
var DEPLOY_RETRY_WARN_AFTER_MS = 6 * 60 * 60 * 1000;

/**
 * A bundle that does not hash to DEPLOY.json is normally main moving between
 * the two fetches, gone by the next run. The same manifest still unmatched
 * after this long means the pair was not committed together.
 */
var DEPLOY_PAIR_WARN_AFTER_MS = 30 * 60 * 1000;

/**
 * How often a run that finds main current also asks Google which version the
 * live deployment runs. Someone moving it by hand (Deploy → Manage
 * deployments) is otherwise invisible: the sha and the build still match.
 */
var DEPLOY_LIVE_CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * How long a confirmed repository identity is trusted. Unauthenticated
 * api.github.com calls share an hourly quota per IP, and Apps Script's IPs
 * are shared with everyone else's scripts, so asking on every deploy is
 * asking to be rate-limited. The name changing hands AND a bundle landing
 * there inside one day is the window this leaves open.
 */
var DEPLOY_REPO_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

/** How long one run's claim keeps a second run out. A run takes seconds. */
var DEPLOY_CLAIM_MS = 4 * 60 * 1000;

/** What a deployable bundle must contain, besides its own build stamp. */
var DEPLOY_REQUIRED = ['function doPost', 'function checkForDeploy_', 'function installAutoDeploy',
  'function ' + DEPLOY_TRIGGER_FN];

/** The stamp line the build appends. Line-anchored so prose cannot match it. */
var BUILD_STAMP_RE = /^var BACKEND_BUILD = '([^'\n]*)';$/m;

/**
 * Trigger handler. Never throws: a trigger that throws emails Brien.
 *
 * Only Apps Script's own trigger gets past the first line. The web app is
 * anonymous and serves HtmlService pages, from which google.script.run can
 * call any public function with any argument, { triggerUid: 'x' } included;
 * isTriggerRun_ accepts only the uid of this project's autoDeployTick trigger.
 */
function autoDeployTick(e) {
  if (!isTriggerRun_(e, DEPLOY_TRIGGER_FN)) return { status: 'refused' };
  var startedAt = Date.now();
  var result;
  try {
    result = checkForDeploy_();
  } catch (err) {
    console.error('auto-deploy: ' + err);
    return { status: 'error', error: String(err) };
  }
  // A pending one-off job (OneOff.gs) runs only on code that is current, so
  // never half way through a deploy. It never throws.
  if (result && result.status === 'current' && typeof runOneOffJob_ === 'function') {
    result.oneOff = runOneOffJob_();
  }
  // The Scheduler and the AWB Generator (Sister.gs), on the same terms: only
  // on current code, and a failure there never touches this deploy. It never
  // throws either; the try is for a bundle that predates it.
  if (result && result.status === 'current' && typeof runSisterDeploy_ === 'function') {
    try {
      result.sister = runSisterDeploy_(startedAt);
    } catch (err) {
      console.error('sister-deploy: ' + err);
      result.sister = { status: 'error' };
      // It never throws by design; if it ever does, the Log says so rather than only the execution log.
      try {
        logEvent_('sister-deploy', 'error', '', 'runSisterDeploy_ threw (a bug; nothing it did after that is known): ' +
          String((err && err.message) || err).slice(0, 500), 'error', 1000);
      } catch (ignored) { /* never throw from the trigger */ }
    }
  }
  return result;
}

/** The build of the code this run is executing: the project's HEAD. */
function runningBuild_() {
  return typeof BACKEND_BUILD === 'string' ? BACKEND_BUILD : '';
}

/**
 * One check. Returns { status, ... } for tests and the editor:
 *   current    main is what is deployed AND what this code is
 *   converged  HEAD and the live deployment ran different builds (a run that
 *              died half way, or an editor tab's save) and now run one;
 *              direction 'forward' or 'back'
 *   busy       another run holds the claim, or the lock was not free
 *   mismatch   the bundle did not hash to the manifest's sha256 (retry later)
 *   retry      GitHub answered 429/5xx or not at all (retry later)
 *   deployed   a new version is live
 *   failed     something refused; warned once per bundle per hour
 */
function checkForDeploy_() {
  var now = Date.now();

  // HEAD (what the triggers run) and the live deployment (what the web app
  // runs) apart: settled first, and without GitHub, so an outage there cannot
  // keep them apart. Nothing to settle costs nothing: no API call.
  if (needsConverge_(readDeployState_())) {
    if (!claimDeployRun_(now)) return { status: 'busy' };
    var settled;
    try {
      settled = convergeHeadAndLive_(now);
    } catch (e) {
      return e && e.retry ? deployRetry_(e, now) : deployFailed_('converge', e, now);
    }
    releaseDeployClaim_();
    if (settled) return settled;
  }

  var manifest;
  try {
    manifest = fetchDeployManifest_();
  } catch (e) {
    return e && e.retry ? deployRetry_(e, now) : deployFailed_('manifest', e, now);
  }

  // Current only when all three agree: what was deployed, what main names,
  // and what this code IS. Triggers run the project's HEAD, so if HEAD was
  // overwritten (an editor tab left open saves its stale copy), the sha alone
  // would call it current while the triggers ran old code for ever. Main wins.
  var state = readDeployState_();
  if (state.sha256 && state.sha256 === manifest.sha256) {
    if (runningBuild_() === manifest.build && state.build === manifest.build) {
      var live = liveVersionCheck_(state, now);
      if (live.error) return live.error.retry ? deployRetry_(live.error, now) : deployFailed_(manifest.sha256, live.error, now);
      if (live.ok) {
        updateDeployState_(function (s) {
          s.lastCheck = now;
          s.lastError = '';
          s.retrySince = 0;
          if (live.checked) s.liveCheckedAt = now;
        });
        return { status: 'current', build: manifest.build };
      }
      // Moved by hand, or rolled back. Main goes back on — on the version of
      // main already cut, so putting it back spends none.
      updateDeployState_(function (s) {
        s.sha256 = '';
        s.liveCheckedAt = 0;
        s.pending = s.version ? { sha256: manifest.sha256, version: s.version } : null;
      });
      console.warn('auto-deploy: the web app runs version ' + live.version + ', not ' + state.version +
        ' (build ' + manifest.build + '); redeploying main');
    } else {
      updateDeployState_(function (s) { s.sha256 = ''; });
      console.warn('auto-deploy: this code is ' + (runningBuild_() || 'unstamped') + ', main is ' +
        manifest.build + '; redeploying main');
    }
  }

  // Claim the run, so two overlapping triggers cannot both deploy.
  if (!claimDeployRun_(now)) return { status: 'busy' };

  try {
    checkRepoIdentity_(now);
    var bundle = fetchBundle_();
    if (bundle.sha256 !== manifest.sha256) return deployPairMismatch_(manifest, now);
    checkBundle_(bundle.text, manifest.build);
    var result = deployBundle_(bundle.text, manifest, readDeployState_());
    recordDeployed_(manifest, result, Date.now());
    logEvent_('auto-deploy', 'deploy', '',
      'build ' + manifest.build + ' (' + manifest.lines + ' lines) as version ' + result.versionNumber, 'ok');
    return { status: 'deployed', build: manifest.build, version: result.versionNumber };
  } catch (e) {
    return e && e.retry ? deployRetry_(e, now) : deployFailed_(manifest.sha256, e, now);
  }
}

/** Take the run, unless another holds it. False when it is taken or the lock was busy. */
function claimDeployRun_(now) {
  return !!updateDeployState_(function (s) {
    if (s.busyUntil && s.busyUntil > now) return false;
    s.busyUntil = now + DEPLOY_CLAIM_MS;
    s.lastCheck = now;
    return true;
  });
}

function releaseDeployClaim_() {
  updateDeployState_(function (s) { s.busyUntil = 0; }, 10000);
}

/** `manifest` ({ sha256, build, lines }) is live as result.versionNumber. */
function recordDeployed_(manifest, result, when) {
  updateDeployState_(function (s) {
    s.sha256 = manifest.sha256;
    s.build = manifest.build;
    s.lines = manifest.lines;
    s.version = result.versionNumber;
    s.deploymentId = result.deploymentId;
    s.deployedAt = when;
    s.liveCheckedAt = when;
    s.busyUntil = 0;
    s.lastError = '';
    s.failSha = '';
    s.failAt = 0;
    s.retrySince = 0;
    s.pairSha = '';
    s.pairSince = 0;
    s.pairWarned = false;
    s.pending = null;
    s.inflight = null;
  }, 10000);
}

/**
 * At most once an hour: is the live deployment still on the version recorded?
 * { ok: true, checked } when it is (or it is not time to ask), { ok: false,
 * version } when it is not, { error } when Google could not say.
 */
function liveVersionCheck_(state, now) {
  if (state.liveCheckedAt && now >= state.liveCheckedAt && now - state.liveCheckedAt < DEPLOY_LIVE_CHECK_EVERY_MS) {
    return { ok: true, checked: false };
  }
  var version;
  try {
    version = deployedVersion_(state.deploymentId || webAppDeploymentId_(''));
  } catch (e) {
    return { error: e };
  }
  return version === Number(state.version) ? { ok: true, checked: true } : { ok: false, version: version };
}

/**
 * Worth an API call: a deploy was in flight when its run ended, or the code
 * this run executes (HEAD) is not the build the live deployment was last
 * recorded running. Neither recorded yet (just installed): nothing to settle.
 */
function needsConverge_(state) {
  return !!state.inflight || (!!state.build && runningBuild_() !== state.build);
}

/** The build a script source is stamped with, or ''. */
function stampOf_(source) {
  var m = BUILD_STAMP_RE.exec(String(source || ''));
  return m ? m[1] : '';
}

/**
 * Make HEAD and the live deployment run one build again. Needs no GitHub.
 *
 * Reads what the live deployment runs (GET deployments/{id} → versionNumber,
 * GET content?versionNumber=N) and what HEAD holds (GET content), then:
 *
 *   - the same build: nothing to move. A run that died after the move, or
 *     whose put-back did land; the state is brought up to date.
 *   - forward: HEAD is byte for byte the bundle the interrupted run had
 *     verified (its sha256 in `inflight`). A version of it (the pending one,
 *     if it was cut), and the deployment moved to it.
 *   - back: anything else. HEAD's backend file gets the live version's back;
 *     every other file, appsscript.json included, is left as HEAD has it. A
 *     newer main is then deployed by the next run the usual way.
 *
 * Returns null when there was nothing to move, so the caller carries on with
 * the usual check in the same run.
 */
function convergeHeadAndLive_(now) {
  var s = readDeployState_();
  var inflight = s.inflight || null;
  var deploymentId = (inflight && inflight.deploymentId) || s.deploymentId || webAppDeploymentId_('');
  var liveVersion = deployedVersion_(deploymentId);

  var files = projectContent_();
  var target = backendFileIndex_(files);
  var headSource = String(files[target].source || '');
  var headBuild = stampOf_(headSource);

  var liveFiles = projectContent_(liveVersion);
  var liveFile = liveFiles.filter(function (f) { return f.type === 'SERVER_JS' && f.name === files[target].name; })[0] ||
    liveFiles.filter(function (f) { return f.type === 'SERVER_JS' && stampOf_(f.source); })[0];
  if (!liveFile) {
    throw fail_('TS-DEP-28', 'Version ' + liveVersion + ', which the web app runs, has no script file "' +
      files[target].name + '" and none carrying the BACKEND_BUILD stamp, so HEAD cannot be matched to it.');
  }
  var liveBuild = stampOf_(liveFile.source);

  if (headBuild && headBuild === liveBuild) {
    var finished = !!(inflight && inflight.build === headBuild);
    updateDeployState_(function (st) {
      if (finished) {
        st.sha256 = inflight.sha256;
        st.lines = inflight.lines;
        st.pending = null;
        st.deployedAt = st.deployedAt || now;
      } else if (st.build !== liveBuild) {
        st.sha256 = '';
      }
      st.build = liveBuild;
      st.version = liveVersion;
      st.deploymentId = deploymentId;
      st.liveCheckedAt = now;
      st.inflight = null;
    }, 10000);
    return null;
  }

  if (inflight && headBuild === inflight.build && textSha256_(headSource) === inflight.sha256) {
    var version = s.pending && s.pending.sha256 === inflight.sha256 ? s.pending.version : 0;
    if (!version) version = cutVersion_(inflight);
    moveDeployment_(deploymentId, version, inflight.build);
    recordDeployed_(inflight, { versionNumber: version, deploymentId: deploymentId }, now);
    logEvent_('auto-deploy', 'converge', '', 'finished the interrupted deploy of build ' + inflight.build +
      ': the web app moved from version ' + liveVersion + ' to version ' + version, 'ok');
    return { status: 'converged', direction: 'forward', build: inflight.build, version: version };
  }

  var next = files.map(function (f, i) {
    return { name: f.name, type: f.type, source: i === target ? liveFile.source : f.source };
  });
  var put = scriptApi_('put', '/content', { scriptId: ScriptApp.getScriptId(), files: next });
  if (!put.ok) {
    throw fail_('TS-DEP-29', 'Could not put the code the web app runs (build ' + (liveBuild || 'unstamped') +
      ', version ' + liveVersion + ') back in the editor: ' + apiReason_(put));
  }
  updateDeployState_(function (st) {
    if (st.build !== liveBuild) st.sha256 = '';
    st.build = liveBuild;
    st.version = liveVersion;
    st.deploymentId = deploymentId;
    st.liveCheckedAt = now;
    st.inflight = null;
    st.busyUntil = 0;
  }, 10000);
  logEvent_('auto-deploy', 'converge', '', 'the editor held build ' + (headBuild || 'unstamped') +
    ', the web app runs build ' + (liveBuild || 'unstamped') + ' (version ' + liveVersion +
    '): the editor\'s backend file was put back to match', 'ok');
  return { status: 'converged', direction: 'back', build: liveBuild, version: liveVersion };
}

/**
 * The bundle on main does not hash to DEPLOY.json. Normally main moved
 * between the two fetches, or the CDN served one file fresher than the other,
 * and the next run gets a matching pair. The SAME manifest unmatched for half
 * an hour is TikShopBackend.gs and DEPLOY.json committed apart: warned once.
 */
function deployPairMismatch_(manifest, now) {
  var warnNow = false;
  updateDeployState_(function (s) {
    s.busyUntil = 0;
    s.retrySince = 0;
    s.lastError = 'bundle and DEPLOY.json differ (main moved mid-fetch, or they were committed apart); retrying';
    if (s.pairSha !== manifest.sha256) {
      s.pairSha = manifest.sha256;
      s.pairSince = now;
      s.pairWarned = false;
    } else if (!s.pairWarned && now - (s.pairSince || now) >= DEPLOY_PAIR_WARN_AFTER_MS) {
      s.pairWarned = true;
      warnNow = true;
    }
  });
  if (warnNow) {
    warn_('TS-DEP-17', 'Auto-deploy: for 30 minutes DEPLOY.json on main (build ' + manifest.build +
      ') has named a bundle main does not hold. TikShopBackend.gs and DEPLOY.json must be committed ' +
      'together, from one build-single-file.py run. Nothing is deployed until they are.');
  }
  return { status: 'mismatch' };
}

/**
 * GitHub was briefly unavailable. Noted in lastError, retried in five
 * minutes, and warned about only once it has lasted DEPLOY_RETRY_WARN_AFTER_MS
 * (the first failure's time is kept in the same JSON property).
 */
function deployRetry_(err, now) {
  var code = codeOf_(err);
  var message = String((err && err.message) || err).slice(0, 300);
  var since = now;
  updateDeployState_(function (s) {
    s.busyUntil = 0;
    s.lastError = '[' + code + '] ' + message + ' (retrying)';
    if (!s.retrySince) s.retrySince = now;
    since = s.retrySince;
    // Shown by deployStatus: a rate limit is Google's shared IPs spending
    // GitHub's anonymous quota, not GitHub being down.
    s.lastRetryAt = now;
    s.lastRetryRateLimited = !!(err && err.rateLimited);
  });
  if (now - since >= DEPLOY_RETRY_WARN_AFTER_MS) {
    var out = deployFailed_('retry', err, now, true);
    out.status = 'retry';
    return out;
  }
  console.warn('[' + code + '] auto-deploy (will retry): ' + message);
  return { status: 'retry', code: code, error: message };
}

/**
 * Record a failure; warn about it once per bundle per hour.
 *
 * The warn stamp lives in the same JSON property as everything else, so a
 * failure that repeats every five minutes is one Log row an hour, not twelve,
 * and does not add a property per failure.
 */
function deployFailed_(sha, err, now, keepRetry) {
  var code = codeOf_(err);
  var message = String((err && err.message) || err).slice(0, 300);
  var shouldWarn = false;
  updateDeployState_(function (s) {
    s.busyUntil = 0;
    s.lastError = '[' + code + '] ' + message;
    if (!keepRetry) s.retrySince = 0;
    if (s.failSha !== sha || !s.failAt || now - s.failAt >= DEPLOY_WARN_EVERY_MS) {
      s.failSha = sha;
      s.failAt = now;
      shouldWarn = true;
    }
  });
  if (shouldWarn) warn_(code, 'Auto-deploy: ' + message);
  else console.warn('[' + code + '] auto-deploy: ' + message);
  return { status: 'failed', code: code, error: message };
}

// ── fetching from the repository ─────────────────────────────────────

/**
 * GET from GitHub without following redirects: a renamed or moved repository
 * answers 301, and following it would deploy from wherever it now points.
 * Returns null when the request did not complete (DNS, timeout, reset).
 */
function githubFetch_(url, headers) {
  var options = { muteHttpExceptions: true, followRedirects: false };
  if (headers) options.headers = headers;
  try {
    return UrlFetchApp.fetch(url, options);
  } catch (e) {
    console.warn('auto-deploy: no answer from ' + url + ': ' + e);
    return null;
  }
}

/** Worth retrying quietly: rate limited, GitHub's own error, or no answer. */
function githubTransient_(status) {
  return status === 0 || status === 429 || status >= 500;
}

/**
 * GitHub's answer for "too many requests from this IP": 429, or 403 with
 * "rate limit" in the message (its primary and secondary limits both say so).
 */
function githubRateLimited_(status, text) {
  return status === 429 || (status === 403 && /rate limit/i.test(String(text || '')));
}

function githubStatusText_(res) {
  return res ? 'HTTP ' + res.getResponseCode() : 'no answer';
}

function fetchDeployManifest_() {
  var res = githubFetch_(DEPLOY_MANIFEST_URL);
  var status = res ? res.getResponseCode() : 0;
  if (status !== 200) {
    throw fail_('TS-DEP-01', 'Could not read DEPLOY.json from GitHub: ' + githubStatusText_(res),
      { retry: githubTransient_(status), rateLimited: githubRateLimited_(status, res && res.getContentText()) });
  }
  var m;
  try {
    m = JSON.parse(res.getContentText('UTF-8'));
  } catch (e) {
    throw fail_('TS-DEP-02', 'DEPLOY.json is not valid JSON: ' + e);
  }
  if (!m || typeof m.build !== 'string' || !m.build ||
      !/^[0-9a-f]{64}$/.test(String(m.sha256)) || !(Number(m.lines) > 0)) {
    throw fail_('TS-DEP-13', 'DEPLOY.json lacks build, sha256 or lines.');
  }
  return { build: m.build, sha256: m.sha256, lines: Number(m.lines) };
}

/** The bundle's text and the SHA-256 of its exact bytes as served. */
function fetchBundle_() {
  var res = githubFetch_(BUNDLE_URL);
  var status = res ? res.getResponseCode() : 0;
  if (status !== 200) {
    throw fail_('TS-DEP-03', 'Could not read TikShopBackend.gs from GitHub: ' + githubStatusText_(res),
      { retry: githubTransient_(status), rateLimited: githubRateLimited_(status, res && res.getContentText()) });
  }
  return { text: res.getContentText('UTF-8'), sha256: sha256Hex_(res.getContent()) };
}

/**
 * Refuse unless brienchua818/tiktokshop is still repository DEPLOY_REPO_ID.
 * Unauthenticated GitHub API calls share a per-IP hourly quota, and Apps
 * Script's IPs are shared, so a 403 that says "rate limit" is a retry too.
 *
 * A confirmation is kept for DEPLOY_REPO_CHECK_EVERY_MS (in the same JSON
 * property), so a busy day of merges asks api.github.com once, not per deploy.
 */
function checkRepoIdentity_(now) {
  now = now || Date.now();
  var checkedAt = Number(readDeployState_().repoCheckedAt) || 0;
  if (checkedAt && now >= checkedAt && now - checkedAt < DEPLOY_REPO_CHECK_EVERY_MS) return;
  var res = githubFetch_(DEPLOY_REPO_API_URL, { Accept: 'application/vnd.github+json' });
  var status = res ? res.getResponseCode() : 0;
  var text = res ? String(res.getContentText('UTF-8') || '') : '';
  if (status !== 200) {
    var moved = status >= 300 && status < 400;
    throw fail_('TS-DEP-19', 'Could not confirm github.com/brienchua818/tiktokshop is still this backend\'s ' +
      'repository: ' + githubStatusText_(res) +
      (moved ? ' (a redirect: the account or repository was renamed. Auto-deploy does not follow it; ' +
        'see AUTO-DEPLOY.md)' : ''),
      { retry: githubTransient_(status) || githubRateLimited_(status, text), rateLimited: githubRateLimited_(status, text) });
  }
  var body = null;
  try { body = JSON.parse(text); } catch (e) { body = null; }
  var id = body && body.id;
  if (Number(id) !== DEPLOY_REPO_ID) {
    throw fail_('TS-DEP-20', 'github.com/brienchua818/tiktokshop is repository ' + id + ', not ' + DEPLOY_REPO_ID +
      ', the one this backend is built from. The name now belongs to another repository; refusing to deploy from it.');
  }
  updateDeployState_(function (s) { s.repoCheckedAt = now; }, 10000);
}

/** Hex SHA-256 of a byte array. Apps Script returns signed bytes. */
function sha256Hex_(bytes) {
  return hexOfDigest_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
}

/** Hex SHA-256 of a string's UTF-8 bytes: the same value sha256Hex_ gives for the bytes GitHub served. */
function textSha256_(text) {
  return hexOfDigest_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8));
}

function hexOfDigest_(digest) {
  return digest.map(function (b) {
    var v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

/** Refuse a bundle that would break the backend or this updater. */
function checkBundle_(text, build) {
  var stamp = BUILD_STAMP_RE.exec(text);
  if (!stamp || stamp[1] !== build) {
    throw fail_('TS-DEP-04', 'The bundle is not stamped with build ' + build +
      (stamp ? ' (it says ' + stamp[1] + ')' : '') + '; refusing to deploy it.');
  }
  var missing = DEPLOY_REQUIRED.filter(function (needle) { return text.indexOf(needle) < 0; });
  if (missing.length) {
    throw fail_('TS-DEP-14', 'The bundle lacks ' + missing.join(', ') +
      '; deploying it would break the backend or remove the updater. Refusing.');
  }
  // Compiled, not run: a syntax error saved over the project would stop every
  // trigger, this one included, so nothing could ever deploy the fix.
  try {
    new Function(text); // eslint-disable-line no-new-func
  } catch (e) {
    throw fail_('TS-DEP-18', 'The bundle does not compile (' + String(e).slice(0, 200) + '); refusing to deploy it.');
  }
}

// ── the Apps Script API ──────────────────────────────────────────────

/**
 * One call to the Apps Script API as the script's owner. Never throws on HTTP
 * status; a request that does not complete (a timeout, "Service invoked too
 * many times") throws TS-DEP-25, which deployBundle_ undoes like any refusal.
 */
function scriptApi_(method, path, payload) {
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
    res = UrlFetchApp.fetch(SCRIPT_API_BASE + ScriptApp.getScriptId() + path, options);
  } catch (e) {
    throw fail_('TS-DEP-25', 'The Apps Script API did not answer (' + String(method).toUpperCase() + ' ' +
      path.replace(/\?.*$/, '') + '): ' + String((e && e.message) || e).slice(0, 200));
  }
  var status = res.getResponseCode();
  var text = res.getContentText() || '';
  var body = null;
  try { body = text ? JSON.parse(text) : {}; } catch (e) { body = null; }
  return { ok: status >= 200 && status < 300, status: status, body: body, text: text };
}

/** "HTTP 403: <Google's message>" for an error line. */
function apiReason_(r) {
  var msg = r.body && r.body.error && r.body.error.message ? r.body.error.message : r.text;
  return 'HTTP ' + r.status + ': ' + String(msg || '').slice(0, 200);
}

/** The one server_js file holding the build stamp, by index into files. */
function backendFileIndex_(files) {
  var hits = [];
  (files || []).forEach(function (f, i) {
    if (f.type === 'SERVER_JS' && BUILD_STAMP_RE.test(String(f.source || ''))) hits.push(i);
  });
  if (hits.length !== 1) {
    throw fail_('TS-DEP-06', (hits.length ? hits.length + ' script files carry' : 'No script file carries') +
      ' the BACKEND_BUILD stamp, so which one to replace is not clear. Keep the backend in exactly one file.');
  }
  return hits[0];
}

/** The project's files, as the API holds them: HEAD, or the given version. */
function projectContent_(versionNumber) {
  var r = scriptApi_('get', '/content' + (versionNumber ? '?versionNumber=' + encodeURIComponent(versionNumber) : ''));
  if (!r.ok || !r.body) {
    throw fail_('TS-DEP-05', 'Could not read this project' + (versionNumber ? '\'s version ' + versionNumber : '') +
      ' through the Apps Script API: ' + apiReason_(r));
  }
  return r.body.files || [];
}

/** The version a deployment runs, from GET deployments/{id}. */
function deployedVersion_(deploymentId) {
  var r = scriptApi_('get', '/deployments/' + encodeURIComponent(deploymentId));
  var version = r.ok && r.body && r.body.deploymentConfig ? Number(r.body.deploymentConfig.versionNumber) || 0 : 0;
  if (!version) {
    throw fail_('TS-DEP-27', 'Could not tell which version web-app deployment ' + deploymentId + ' runs: ' +
      (r.ok ? 'it names none' : apiReason_(r)));
  }
  return version;
}

/** An immutable version of HEAD, remembered as pending for `bundle` ({ sha256, build }) until it is live. */
function cutVersion_(bundle) {
  var ver = scriptApi_('post', '/versions', { description: bundle.build });
  if (!ver.ok || !ver.body || !ver.body.versionNumber) {
    throw fail_('TS-DEP-08', 'Could not create a version (a project holds at most 200; delete old ones ' +
      'under Project History if that is the reason): ' + apiReason_(ver));
  }
  var versionNumber = ver.body.versionNumber;
  updateDeployState_(function (s) { s.pending = { sha256: bundle.sha256, version: versionNumber }; }, 10000);
  return versionNumber;
}

/** Move the live web-app deployment to `versionNumber`: same deployment, same /exec URL. */
function moveDeployment_(deploymentId, versionNumber, build) {
  var dep = scriptApi_('put', '/deployments/' + encodeURIComponent(deploymentId), {
    deploymentConfig: {
      scriptId: ScriptApp.getScriptId(),
      versionNumber: versionNumber,
      manifestFileName: 'appsscript',
      description: build
    }
  });
  if (!dep.ok) {
    throw fail_('TS-DEP-10', 'Could not move the web app to version ' + versionNumber + ': ' + apiReason_(dep));
  }
}

/** The deployment id inside a web app URL (…/macros/s/<id>/exec, or …/a/macros/<domain>/s/<id>/exec), or ''. */
function deploymentIdFromUrl_(url) {
  var m = /\/macros\/(?:[^\/]+\/)?s\/([^\/]+)\/exec\b/.exec(String(url || ''));
  return m ? m[1] : '';
}

/** A web app URL without query, fragment or trailing slash, for comparing. */
function normaliseExecUrl_(url) {
  return String(url || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
}

/**
 * Every versioned web-app deployment, across every page of the listing, as
 * { id, urls }. Never the HEAD (/dev) deployment, which has no version.
 */
function listWebAppDeployments_() {
  var out = [];
  var token = '';
  for (var page = 0; page < 20; page++) {
    var r = scriptApi_('get', '/deployments?pageSize=50' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    if (!r.ok || !r.body) throw fail_('TS-DEP-09', 'Could not list deployments: ' + apiReason_(r));
    (r.body.deployments || []).forEach(function (d) {
      var versioned = d.deploymentConfig && d.deploymentConfig.versionNumber;
      var webApps = (d.entryPoints || []).filter(function (p) { return p.entryPointType === 'WEB_APP'; });
      if (versioned && webApps.length) {
        out.push({ id: d.deploymentId, urls: webApps.map(function (p) { return p.webApp && p.webApp.url ? p.webApp.url : ''; }) });
      }
    });
    token = r.body.nextPageToken || '';
    if (!token) break;
  }
  return out;
}

function deploymentIds_(webApps) {
  return webApps.map(function (d) { return d.id; });
}

/**
 * The deployment a TICK moves: the one recorded at install whenever it still
 * exists, else the only versioned web app there is. Never ScriptApp's URL —
 * run from a trigger it is not the app's, and it is what install is for.
 */
function webAppDeploymentId_(known) {
  var ids = deploymentIds_(listWebAppDeployments_());
  if (known && ids.indexOf(known) >= 0) return known;
  if (ids.length === 1) return ids[0];
  throw fail_('TS-DEP-11', ids.length
    ? ids.length + ' web-app deployments exist and the one recorded at install is not among them. ' +
      'Run installAutoDeploy again (AUTO-DEPLOY.md).'
    : 'This project has no versioned web-app deployment to update.');
}

/**
 * The deployment INSTALL records: the one whose /exec URL was passed, else
 * the one ScriptApp reports, else the only one. Several, and nothing to tell
 * them apart: refused, with how to name it.
 */
function installDeploymentId_(execUrl) {
  var webApps = listWebAppDeployments_();
  var ids = deploymentIds_(webApps);
  if (execUrl) {
    var want = normaliseExecUrl_(execUrl);
    var wantId = deploymentIdFromUrl_(want);
    var hit = webApps.filter(function (d) {
      return d.id === wantId || d.urls.some(function (u) { return u && normaliseExecUrl_(u) === want; });
    });
    if (hit.length !== 1) {
      throw fail_('TS-DEP-21', 'No versioned web-app deployment of this project has the URL ' + want +
        '. Copy it from Deploy → Manage deployments (it ends in /exec) and run again.');
    }
    return hit[0].id;
  }
  var fromUrl = '';
  try { fromUrl = deploymentIdFromUrl_(ScriptApp.getService().getUrl()); } catch (e) { fromUrl = ''; }
  if (fromUrl && ids.indexOf(fromUrl) >= 0) return fromUrl;
  if (ids.length === 1) return ids[0];
  if (!ids.length) {
    throw fail_('TS-DEP-24', 'This project has no versioned web-app deployment yet. Deploy it once by hand ' +
      '(Deploy → New deployment → Web app), then run installAutoDeploy.');
  }
  throw fail_('TS-DEP-22', ids.length + ' web-app deployments exist and the editor cannot tell which one the app ' +
    'uses. Either archive the stale ones (Deploy → Manage deployments → Archive) and run installAutoDeploy again, ' +
    'or name the live one: add a file with  function installWithUrl() { return installAutoDeploy(\'<the app\'s ' +
    '/exec URL>\'); }  run installWithUrl once, then delete that file.');
}

/**
 * Replace the backend file, cut a version, move the live deployment to it —
 * all or nothing.
 *
 * The deployment is resolved FIRST, so a project where that fails is left
 * exactly as it was. The project's HEAD is what triggers run, so if saving,
 * cutting the version or moving the deployment then fails — refused, or a
 * fetch that throws — HEAD gets the original source back (from the same GET)
 * before the error is thrown: triggers never run code the web app does not.
 *
 * The six-minute limit ends a run where no catch runs. So the deploy is
 * marked in the state (`inflight`: the verified bundle's sha256 and build,
 * and the deployment) BEFORE HEAD changes, and the next run converges from
 * that mark (convergeHeadAndLive_).
 *
 * A version that was created but never deployed is remembered in
 * state.pending and reused for the same bundle, because a project holds at
 * most 200 versions and a deploy failing every five minutes must not spend
 * them.
 */
function deployBundle_(text, manifest, state) {
  var deploymentId = webAppDeploymentId_(state.deploymentId);
  var pending = state.pending && state.pending.sha256 === manifest.sha256 ? state.pending.version : 0;

  // No version recorded (the first tick after installAutoDeploy): if the
  // deployment already runs exactly this bundle, that version is reused and
  // none is cut — the install-time guard against deploying an identical copy.
  if (!pending && !state.version) {
    var liveVersion = deployedVersion_(deploymentId);
    var liveFiles = projectContent_(liveVersion);
    if (liveFiles.some(function (f) { return f.type === 'SERVER_JS' && String(f.source || '') === text; })) {
      pending = liveVersion;
    }
  }

  var files = projectContent_();
  var target = backendFileIndex_(files);
  var original = files.map(function (f) { return { name: f.name, type: f.type, source: f.source }; });
  var changed = String(files[target].source || '') !== text;

  var marked = updateDeployState_(function (s) {
    s.inflight = { sha256: manifest.sha256, build: manifest.build, lines: manifest.lines,
      deploymentId: deploymentId, at: Date.now() };
  }, 10000);
  if (!marked) {
    throw fail_('TS-DEP-26', 'Could not record the deploy before starting it (the script lock stayed busy); ' +
      'nothing was changed. The next run tries again.', { retry: true });
  }

  // True from the moment the save is SENT: a save whose answer never came
  // (it threw) may still have landed.
  var saved = false;

  function clearInflight() {
    updateDeployState_(function (s) { s.inflight = null; }, 10000);
  }

  function undo(err) {
    // HEAD already held this bundle before the run: the mark stays, so the
    // next run finishes moving the deployment to it, GitHub or not.
    if (!changed) return err;
    if (!saved) { clearInflight(); return err; }
    var back;
    try {
      back = scriptApi_('put', '/content', { scriptId: ScriptApp.getScriptId(), files: original });
    } catch (e) {
      back = { ok: false, status: 0, body: null, text: String((e && e.message) || e) };
    }
    if (back.ok) { clearInflight(); return err; }
    // The mark stays: the next run sees HEAD and the web app apart and converges.
    return fail_('TS-DEP-23', String(err.message || err) + ' — and the previous code could not be put back (' +
      apiReason_(back) + '), so the editor holds build ' + manifest.build + ' while the web app runs the ' +
      'previous version. The next run converges them.');
  }

  var versionNumber = pending;
  try {
    if (changed) {
      var next = original.map(function (f, i) {
        return { name: f.name, type: f.type, source: i === target ? text : f.source };
      });
      saved = true;
      var put = scriptApi_('put', '/content', { scriptId: ScriptApp.getScriptId(), files: next });
      if (!put.ok) {
        saved = false;
        throw fail_('TS-DEP-07', 'Could not save the new code: ' + apiReason_(put));
      }
    }
    if (!versionNumber) versionNumber = cutVersion_(manifest);
    moveDeployment_(deploymentId, versionNumber, manifest.build);
  } catch (err) {
    throw undo(err);
  }
  return { versionNumber: versionNumber, deploymentId: deploymentId };
}

// ── state: one JSON Script Property ──────────────────────────────────

function readDeployState_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(DEPLOY_STATE_KEY);
    var s = raw ? JSON.parse(raw) : {};
    return s && typeof s === 'object' ? s : {};
  } catch (e) {
    return {};
  }
}

/**
 * Read-modify-write the state under the script lock, held only for this.
 * `fn` mutates the state; returning false leaves it unwritten. Returns what
 * `fn` returned, or undefined when the lock was not free within `waitMs`.
 */
function updateDeployState_(fn, waitMs) {
  return withScriptLockOptional_(waitMs == null ? 2000 : waitMs, function () {
    var s = readDeployState_();
    var out = fn(s);
    if (out !== false) PropertiesService.getScriptProperties().setProperty(DEPLOY_STATE_KEY, JSON.stringify(s));
    return out === undefined ? true : out;
  });
}

// ── setup, run once by hand ──────────────────────────────────────────

/**
 * Turn self-deploy on. Run ONCE from the editor (AUTO-DEPLOY.md).
 *
 * Proves the Apps Script API answers for this project before installing
 * anything, so a missing setting is a clear message now rather than a warning
 * row every hour later.
 *
 * Deploys nothing itself. It records main as NOT yet deployed (no sha256,
 * no version), so the first tick — within DEPLOY_EVERY_MINUTES — cuts one
 * version of main and moves the live deployment to it: no Deploy click. When
 * HEAD already holds main (the paste just made), that tick saves nothing and
 * cuts exactly one version; from then on the run finds it current and cuts
 * none. Installing again does the same: one version, never a loop.
 *
 * `execUrl` is needed only when the project has several versioned web-app
 * deployments: the /exec URL the app uses names the one to keep updating.
 * The Run button passes nothing (or an event object), which is fine.
 */
function installAutoDeploy(execUrl) {
  requireOwnerRun_('installAutoDeploy');
  var probe = scriptApi_('get', '/content');
  if (probe.status === 403 || probe.status === 401) {
    var why = apiReason_(probe);
    var userSetting = /User has not enabled|usersettings/i.test(probe.text);
    if (!userSetting && /has not been used in project|is disabled|SERVICE_DISABLED/i.test(probe.text)) {
      throw fail_('TS-DEP-12', 'The Apps Script API is not enabled in this script\'s Google Cloud project. ' +
        'Open the link in this message in a browser signed in as you, click Enable, wait a minute and run ' +
        'installAutoDeploy again. ' + why);
    }
    throw fail_('TS-DEP-16', 'The Apps Script API is turned off for your account. Turn on "Google Apps Script API" ' +
      'at https://script.google.com/home/usersettings , wait a minute, then run installAutoDeploy again. (' + why + ')');
  }
  if (!probe.ok || !probe.body) {
    throw fail_('TS-DEP-15', 'Could not read this project through the Apps Script API: ' + apiReason_(probe));
  }
  var files = probe.body.files || [];
  var target = files[backendFileIndex_(files)];
  var deploymentId = installDeploymentId_(typeof execUrl === 'string' ? execUrl : '');

  var removed = removeAutoDeployTriggers_();
  ScriptApp.newTrigger(DEPLOY_TRIGGER_FN).timeBased().everyMinutes(DEPLOY_EVERY_MINUTES).create();

  // Nothing counts as deployed yet: the first tick deploys main itself.
  var manifest = null;
  try { manifest = fetchDeployManifest_(); } catch (e) { manifest = null; }
  updateDeployState_(function (s) {
    s.sha256 = '';
    s.build = '';
    delete s.version;
    delete s.lines;
    s.deploymentId = deploymentId;
    s.installedAt = Date.now();
    s.busyUntil = 0;
    s.lastError = '';
    s.failSha = '';
    s.failAt = 0;
    s.retrySince = 0;
    s.pairSha = '';
    s.pairSince = 0;
    s.pairWarned = false;
    s.pending = null;
    s.inflight = null;
    s.liveCheckedAt = 0;
    s.repoCheckedAt = 0;
  }, 10000);

  var message = 'Auto-deploy is on: every ' + DEPLOY_EVERY_MINUTES + ' minutes it checks GitHub main and keeps ' +
    'file "' + target.name + '" and web-app deployment ' + deploymentId + ' (same /exec URL) on it.' +
    (removed ? ' Replaced ' + removed + ' existing trigger(s).' : '') +
    (manifest ? ' Within ' + DEPLOY_EVERY_MINUTES + ' minutes it deploys main (build ' + manifest.build + ') ' +
      'as a new version of that deployment by itself. There is no Deploy step to do by hand; the Log tab ' +
      'shows an auto-deploy row when it is live.'
      : ' DEPLOY.json could not be read yet; the trigger keeps trying, and deploys main by itself once it can.') +
    ' Close this editor tab now: saving from it would overwrite what auto-deploy put live (the backend puts ' +
    'it back within five minutes).';
  logEvent_('auto-deploy', 'install', '', message, 'ok');
  console.log(message);
  return message;
}

/** Turn self-deploy off. The deployed code stays as it is. */
function uninstallAutoDeploy() {
  requireOwnerRun_('uninstallAutoDeploy');
  var removed = removeAutoDeployTriggers_();
  var message = 'Auto-deploy is off (removed ' + removed + ' trigger(s)).';
  logEvent_('auto-deploy', 'uninstall', '', message, 'ok');
  return message;
}

function removeAutoDeployTriggers_() {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === DEPLOY_TRIGGER_FN) {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  return removed;
}

/** For the app's About screen (admin-only `deployStatus`). */
function deployStatus_() {
  var s = readDeployState_();
  var trigger = false;
  try {
    trigger = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === DEPLOY_TRIGGER_FN; });
  } catch (e) { trigger = false; }
  return {
    build: runningBuild_() || 'unstamped',
    deployed_build: s.build || '',
    deployed_version: s.version || 0,
    last_check: s.lastCheck ? new Date(s.lastCheck).toISOString() : '',
    last_error: s.lastError || '',
    // The last quiet retry, and whether GitHub was rate-limiting this IP.
    last_retry: s.lastRetryAt ? new Date(s.lastRetryAt).toISOString() : '',
    last_retry_rate_limited: !!s.lastRetryRateLimited,
    in_flight: !!s.inflight,
    trigger: trigger,
    // The Scheduler and the AWB Generator (Sister.gs): where the last run got to. Never the key.
    sister: typeof sisterStatus_ === 'function' ? sisterStatus_() : null
  };
}
