# Auto-deploy — the backend updates itself from GitHub

Once this is set up, nobody pastes the backend any more. Every five minutes
the backend reads `apps-script/DEPLOY.json` on the `main` branch of
`brienchua818/tiktokshop`. When it names a new build, the backend downloads
`TikShopBackend.gs`, checks it, saves it over its own code, makes a new
version and moves the **same** web-app deployment to it. The `/exec` URL
does not change, so the app and Partner Center keep working.

Each deploy writes a row to the Log tab (`auto-deploy`, `deploy`,
`build … (N lines)`). `?action=ping` on the `/exec` URL shows the build now
live.

## One-time setup (Brien, about five minutes, on a laptop, in one sitting)

1. **Paste the new backend once more.** This is the last paste.
   Open the TikShop Apps Script project, open `TikShopBackend.gs` (the one big code file), select everything,
   and paste the current `TikShopBackend.gs`.

2. **Paste the manifest.**
   Click **Project Settings** (the gear icon on the left), then tick
   **Show "appsscript.json" manifest file in editor**. Go back to the editor,
   open `appsscript.json`, select everything, and paste the repository's
   `apps-script/appsscript.json`.
   It adds two permissions: managing this script's code (`script.projects`)
   and its deployments (`script.deployments`). It also lists the permissions
   the backend already used, because once a manifest lists any, Google stops
   working them out by itself.

3. **Save** (Ctrl+S, or the disk icon).

4. **Turn on the Apps Script API for your account.**
   Open https://script.google.com/home/usersettings and switch
   **Google Apps Script API** to **On**.

5. **Run the installer and approve.** Back in the editor's toolbar, choose
   **installAutoDeploy** in the function list and click **Run**. Google asks
   for permission. Click **Review permissions**, choose your account, then
   **Allow**. (If you see "Google hasn't verified this app", click Advanced →
   Go to the project. It is your own script.)
   The run log should end with a line like:

   > Auto-deploy is on: every 5 minutes it checks GitHub main and keeps file
   > "Code" and web-app deployment AKfy… (same /exec URL) on it. Within 5
   > minutes it deploys main (build …) as a new version of that deployment by
   > itself. There is no Deploy step to do by hand; …

   If it stops with **TS-DEP-22**, the project has more than one web-app
   deployment and the editor cannot tell which one the app uses. Either
   archive the stale ones (Deploy → Manage deployments → Archive) and run
   again, or name the live one: add a file with
   `function installWithUrl() { return installAutoDeploy('https://script.google.com/macros/s/…/exec'); }`
   (the `/exec` URL the app uses), run **installWithUrl** once, then delete
   that file.

   If it stops with **TS-DEP-16**, the setting in step 4 is still off. Turn it
   on, wait a minute, and run again. **TS-DEP-12** means Google wants the
   Apps Script API turned on in the script's Cloud project. Open the link in
   the message, click **Enable**, wait a minute, and run again.

6. **Close the editor tab.** There is no Deploy step: within five minutes the
   first check makes a new version of `main` and moves the live web-app
   deployment to it by itself (a Log tab row `auto-deploy`, `deploy`, and
   `?action=ping` shows the new build). From now on the code in the editor is
   written by auto-deploy. A tab left open still holds this paste, and saving
   it (Ctrl+S, or clicking Run) puts that old code back. Auto-deploy notices
   within five minutes and puts back the code the web app runs, but to look
   at the code later, open it fresh.

That's it. You can check what is live in the Log tab or with `?action=ping`.

## Before renaming the GitHub account or the repository

Run **uninstallAutoDeploy** first. The backend reads
`github.com/brienchua818/tiktokshop` by name and checks that the name still
belongs to the same repository (by GitHub's numeric id). After a rename it
refuses to deploy (`TS-DEP-19`), and if someone else ever took the old name
it would refuse their code (`TS-DEP-20`), but the code would then need a new
address and a manual paste anyway.

Recommended: turn on **branch protection for `main`** on GitHub (Settings →
Branches → Add rule: require a pull request, no force pushes, and **require
status checks to pass** with the **backend** check selected). Whatever lands
on `main` goes live within five minutes. The `backend` check
(`.github/workflows/backend.yml`, on every pull request and push to `main`)
runs `python3 apps-script/build-single-file.py --check` (TikShopBackend.gs and
DEPLOY.json are one pair) and `node apps-script/test/run.cjs` (which also loads
the bundle and runs its own checks on it), so a pair committed apart or a
failing suite cannot be merged.

## What it will and will not do

- It only reads from `main` of this one public repository. That address is
  written into the code, and no request can change it. It checks the
  repository is still the same one (GitHub id 1357132103) before deploying,
  at most once a day (GitHub limits how often Google's shared servers may ask),
  and it never follows a GitHub redirect.
- Only its own timer and you, in the editor, can run it. The web app is open
  to anyone, so every function that is not part of the app's API refuses
  other callers (`TS-AUTH-01`), and the timer's function accepts only the id
  of its own timer.
- It deploys all or nothing: if Google refuses the new version or the move,
  or does not answer at all, the editor's code is put back as it was, so the
  timer and the app always run the same build. If a run is cut off half way
  (Apps Script stops any run after six minutes), the next run notices that
  the editor and the web app hold different builds and finishes the deploy,
  or puts the editor's code back, before anything else. It does that without
  GitHub.
- Once an hour it also asks Google which version the web app really runs. If
  someone moved it by hand, `main` goes back on (reusing the version it
  already made).
- It deploys only a bundle that compiles.
- It deploys only a bundle whose SHA-256 matches `DEPLOY.json`, and only if
  that bundle still contains `doPost`, its build stamp and the updater itself.
- It replaces only the one script file that holds `var BACKEND_BUILD`. If the
  project has two such files, or none, it refuses and logs a warning.
- It never changes `appsscript.json`. If a future build needs a **new**
  permission, that build needs you once more: paste the manifest and approve.
- When something fails, it writes one warning an hour (`TS-DEP-…`, see
  `ERROR-CODES.md`) and tries again every five minutes. GitHub being briefly
  down or busy (HTTP 429 or 5xx, or its rate limit) is only noted in the
  status (`deployStatus` says whether the last retry was a rate limit); it
  warns once that has lasted about six hours.
- If `DEPLOY.json` on `main` names a bundle `main` does not hold for 30
  minutes, it warns once (`TS-DEP-17`): the two files were committed apart.
- Every deploy uses one of the project's versions, the first one included
  (the first check after installing makes exactly one). Google allows **200 per
  project**. If a deploy fails with TS-DEP-08, delete old versions under
  Project History.

## Turning it off

In the editor, choose **uninstallAutoDeploy** and click **Run**. The trigger is
removed and the code already live stays as it is. To turn it back on, run
**installAutoDeploy** again.

For the developer: a deploy goes out when `apps-script/TikShopBackend.gs` and
`apps-script/DEPLOY.json` from the same `python3 apps-script/build-single-file.py`
run are both committed to `main`. Commit them together, always in the same
commit; `node apps-script/test/run.cjs` fails when the two disagree, on disk
or in HEAD.

## Sister projects: the Scheduler and the AWB Generator

The same trigger also deploys two other Apps Script projects of Brien's, built
from the private repository `brienchua818/delivery-scheduler`: the Scheduler
(both web-app deployments, staff and API) and the AWB Generator. Nobody pastes
those any more either. Code: `Sister.gs`.

Because this repository is public and that one is not, their code is
committed here only encrypted:

- `apps-script/sister/DEPLOY.json`: per project its name, script id, build,
  the delivery-scheduler branch it was published from, mode (`preview` or
  `apply`), the key fingerprint, the web-app deployment ids and their count,
  the blob's name and sha256, and each file's name, type and sha256. No code.
- `apps-script/sister/<name>.enc`: the files, encrypted and authenticated
  (HMAC-SHA256 in counter mode, then HMAC-SHA256 over the whole blob; Apps
  Script has no AES). Written by `tools/publish_sister.py` in
  delivery-scheduler. The sealed plaintext repeats the script id, build,
  branch, mode, key fingerprint and deployment ids, and carries `force`.

**Which delivery-scheduler branch to publish from.** `main`, once PR #1
(`factory-awb`) is merged. Until then tonight's code is on `factory-awb`:
publish with `--branch factory-awb`. The publisher refuses unless that branch
is checked out, nothing under `scheduler-gas/` or `awb-generator/` is changed
or untracked, HEAD is pushed (in `origin/<branch>` after a fetch), and `--out`
is `apps-script/sister` of a `brienchua818/tiktokshop` checkout.

**The key.** The first current tick after this code is live makes a random
key, keeps it in Script Property `SISTER_DEPLOY_KEY`, and saves one copy in
Brien's Drive as **TikShop sister-deploy key (do not share)** (private, not
shared). Every key has a public **fingerprint** (first 16 hex characters of
HMAC(K, "id")): written in that Drive file (`Fingerprint: …`), kept in the
state, shown in the Log tab's `sister-deploy` / `key` row with the file's id
(never the key), printed by `publish_sister.py`, and carried by DEPLOY.json.
A blob sealed with any other key is refused as `TS-SIS-27`, naming the
fingerprint the backend expects and the Drive file id holding it. Once a day
the backend checks that file is still there; if it was trashed or deleted it
writes it again (same key) and logs a `key` row (warn).

**Recovering a damaged key** (`TS-SIS-01`: the property is not 64 hex
characters). Delete Script Property `SISTER_DEPLOY_KEY` by hand (Project
Settings > Script Properties). The next tick makes a new key, writes a NEW
Drive file with it and its fingerprint, renames the old file
`… STALE <old fingerprint>`, and logs a `key` row (warn) `old -> new`
fingerprint. Then read the new file (the one whose `Fingerprint:` line matches
that row) and publish every project again; `publish_sister.py` prints the
fingerprint it sealed with, which must match.

**What a run does.** After a current tick, only for the two script ids fixed
in `SISTER_ALLOWED`, one project per tick.

**Only the sealed deployments are sister-deploy's.** A project can have more
web-app deployments than the ones sealed in the blob: the Scheduler has NINE
versioned web apps (old pinned ones such as "Sheldon Delivery V2", "Sheldon
Delivery API" or "Scheduler App v2 (staff)", which other apps or people may
still use), and only the two v123 ones sealed by `publish_sister.py`
(`PROJECTS.scheduler`) are sister-deploy's. Every check below (undeployed
editor changes, hand edits), every move, the undo, the read-back and the
hourly drift check look at the sealed deployments and their versions ONLY.
Every other deployment is listed in the `preview` row as "Other web-app
deployments, left as they are: ..." and is never read for drift, moved, put
back or written to: sister-deploy sends no request that changes it, whatever
version it runs (even one that shares the sealed ones' version).

- `preview`: checks the blob (sha256, key fingerprint, MAC, every file's
  hash, the sealed deployments), reads the editor (HEAD), the sealed web-app
  deployments and the version(s) they run, and logs what an apply would change,
  the other web apps it leaves as they are,
  whether `appsscript.json` has a `webapp` section, and whether an apply would
  refuse and why (`TS-SIS-20`, `-26`, `-28`). Changes nothing.
- `apply`: the same checks, then refuses (nothing written) when
  - a deployment id sealed in the blob is missing from the project, or is not
    a versioned web app (the HEAD deployment, or an API executable / add-on)
    (`TS-SIS-20`, naming the id and listing the project's web apps; a manifest
    edited to name other ids is `TS-SIS-32`). Other web apps the project has
    are no reason to refuse;
  - the editor holds changes that are not deployed in files the blob does not
    carry, `appsscript.json` included (`TS-SIS-26`, naming the files): an
    apply builds what goes live from the DEPLOYED version, and would
    otherwise ship those undeployed edits. When the editor matches one
    deployed version but the sealed web apps run DIFFERENT versions that differ in
    such a file (say staff on v40, API on v39), the same code says so instead,
    naming each web app's version and the files: nothing is undeployed, so
    put the web apps on versions with the same files by hand (Deploy > Manage
    deployments; each keeps its own access) or publish those files too.
    The `webapp` section of `appsscript.json` is NOT compared here: who may
    open each web app is set per deployment (below);
  - a file the blob carries was changed by hand since sister-deploy last
    applied it, in the editor or in a version Brien deployed himself
    (`TS-SIS-28`, naming the file), unless it was published with `--force`.

  Otherwise it marks the run **in flight** (the deployed versions and each
  named file's hash) BEFORE the first write, saves only the named files (every
  other file and `appsscript.json` as they are), makes a version (or reuses
  the one an earlier failed try of the same blob made, after reading it back),
  moves every sealed web-app deployment to it (same `/exec` URLs), and reads files
  and deployments back: each must still be a `WEB_APP` on its old URL, on the
  new version, and that version's `appsscript.json` must give it the access it
  should have (`TS-SIS-33` otherwise; the row says `ID access X on vN` for each).

  **Each web app keeps its own access.** "Who has access" is the deployed
  version's `appsscript.json` `webapp.access`, so two web apps on ONE version
  share it. The Scheduler's two need different ones: staff `ANYONE` (any
  Google account), API `ANYONE_ANONYMOUS` (anyone: the staff sheet's
  `ONEMAP_ADDR` and the TikTok OAuth redirect call it signed out). On 10 Dec
  both were moved to one version and the API answered 401 (every postal
  lookup in the sheet read "LOOKUP UNAVAILABLE"). So `publish_sister.py`
  seals `deploymentAccess` per deployment (`PROJECTS.scheduler`; a bad one is
  `TS-SIS-37`); without it (the AWB Generator) each deployment keeps the
  `webapp` section its current version has, so a hand fix in Manage
  deployments is kept. The deployments are grouped by the section they need,
  and per group the editor's files are saved with that `webapp` section
  (every other manifest key as it was), a version made (described
  `sister-deploy <build> access <X>` when there is more than one group) and
  that group's deployments moved to it; the first sealed deployment's group
  (staff) goes last, so the editor is left with its section. One group (the
  AWB Generator, or web apps that share one access) is exactly the one version
  it always was, `appsscript.json` byte for byte. An `appsscript.json` that
  cannot be parsed when a section must be set is `TS-SIS-38` (none at all:
  `TS-SIS-39`), refused before any write. The editor's own `webapp` section
  counts as an undeployed edit (`TS-SIS-26`) only when no sealed web app runs
  or is to run it. Apps Script takes `ANYONE_ANONYMOUS` only with `executeAs`
  `USER_DEPLOYING` ("Execute as: Me"), and a sealed section's other keys come
  from the version the web app runs now (in the 10 Dec state, the staff one,
  whose `executeAs` the repo does not record), so a section sealed
  `ANYONE_ANONYMOUS` is always given `USER_DEPLOYING` (the preview says so when
  it differs from the version it runs), and the read-back checks `executeAs`
  too: a web app on `ANYONE_ANONYMOUS` that does not run as `USER_DEPLOYING` is
  `TS-SIS-33`, sealed or not. The in-flight record keeps the editor's own
  `webapp` section, so a `converge` put-back (which has no copy of the editor's
  files) restores `appsscript.json` as the editor had it: from the first
  pre-run version whose manifest hashes the same, else the live version's with
  the editor's section, not whichever web app's section that version carries.
  The in-flight record, the reuse of an earlier try's
  versions, the undo and `converge` work per deployment (`pending.deployments`:
  the version each one goes to), and the hourly drift check holds each web app
  to the version recorded for IT. Google's deployment reads lag a move, so a
  deployment that reads back on its old version is read again after 2 s, 4 s and
  8 s (each wait only while the time guard leaves 20 s spare); matching then is
  `confirmed (after N re-reads)`, still off is the `TS-SIS-33` error. Each deployment gets its own `moved` row
  the moment it moves. If anything fails, the undo asks EVERY sealed deployment where
  it is (a move whose answer was lost may have landed), moves back each one
  found moved, puts the old files back, and the `undo` row says what it found.
  A `failed` row (error, with the code) is written first, before the undo
  starts. The in-flight record is cleared only when every deployment is back
  on its pre-run version and no named file in the editor still holds the
  run's code; otherwise the next tick keeps putting it back (`converge`).
  If the files are already this build and every sealed web app already runs a
  version sister-deploy made for it, with the access it should have, the row is
  `current` and nothing is made or moved.
- A run Apps Script cuts off mid-apply is put right by the next tick
  (`converge` row): carried forward when the same blob is still due (keeping
  the cut-off run's record of what was live BEFORE sister-deploy touched it,
  so a failure of the carried-forward run puts every web app and the editor
  back to that, not to the half-applied state), recorded
  as done when every deployment had already moved, else put back (deployments
  moved back, the named files restored from the deployed version; a file
  changed since is left alone and named).

**Waiting is not failing.** GitHub's CDN caches each file for 5 minutes, so
right after a merge DEPLOY.json and a blob may not match, or the blob may 404.
That, and GitHub or Google answering 0/429/5xx before anything was written, is
tried again next tick, quietly; one `waiting` row (warn) if it lasts 30
minutes, then one an hour while it lasts (the repository check's own retry:
a row at once, then hourly). A real refusal (bad MAC, wrong key, wrong project or build, an API
4xx, a write that failed) is tried again after 1, 2, then 4 hours, and given
up after 4 tries with a `TS-SIS-30` row: publish again to retry. A run that
reaches the write point after 3 minutes is `deferred` (a row at most hourly);
12 deferrals of one blob is a failure, `TS-SIS-31`, giving the time.

**Never silent, never killed (10 Dec).** The first real preview of a 1 MB
blob went silent: Apps Script's six-minute limit killed the run inside the
keystream (about 24,000 separate `Utilities.computeHmacSha256Signature` calls,
each a JS to Java round trip), and a killed run writes no row and leaves its
claim for 7 minutes. Now:

- The cipher is pure JS over typed arrays (HMAC-SHA256 with the key's
  inner/outer states computed once; base64 decoded once into a Uint8Array;
  the blob hashed as text with one `computeDigest`). Byte for byte the same
  (the Python vector test pins it). A 1 MB blob: about 0.1 s in node, about
  1.3 s in `node --jitless` (`node apps-script/test/sister-bench.cjs`).
- Each claimed run logs a `start` row (project, mode, blob, how far into the
  tick), and saves its phase to `SISTER_DEPLOY` (`run`: repo, fetch, sha,
  base64, mac, keystream, parse, filehash, content, deployments, assess, then
  write, version, move, readback for an apply) with the elapsed time. The
  preview, failed, refused, timeout and readback rows end with the timings.
- A run that never finished (its phase is not `done` and its claim has
  lapsed) is reported by the next one: an `error` row, `TS-SIS-36`, "previous
  run started X never finished; last phase Y after Z s (likely killed by the
  6-min limit)". A claim still held is one `busy` row per claim.
- The time guard: 4.5 minutes from the tick's start (`SISTER_STOP_BY_MS`),
  checked between phases, every 1024 keystream blocks and before each write.
  Over it, the run stops itself (`TS-SIS-36` "out of time in phase X after N
  s", a `timeout` row), undoes any write, releases the claim, and the next
  tick tries again (no hour back-off; 6 in a row for one blob is a refusal).
- A DEPLOY.json that answers 404 after one was seen: a `none` row hourly.
- The About screen's `deployStatus` has a `sister` block: the claim, the last
  run's phase, time and outcome, the last error, and per project done /
  failed / last error. Never the key.

**Hand edits are watched.** Hourly, for each applied project, the backend
checks the sealed web-app deployments are on the versions it left them on (a
web app it does not manage, moved or added, is not drift) and the
editor's copies of the files it deployed are unchanged, and logs a `drift` row
(warn, `TS-SIS-35`) once per change, and an `ok` one when it is back.

Every step is a Log tab row with actor `sister-deploy` (`key`, `preview`,
`content`, `version`, `moved`, `deploy`, `readback`, `current`, `force`,
`failed`, `undo`, `refused`, `converge`, `waiting`, `deferred`, `drift`, `state`,
`start`, `busy`, `timeout`, `none`, `error`). 'done' is keyed on build, mode and the blob's sha256, so the same
build string published twice is two blobs. State is one Script Property,
`SISTER_DEPLOY`. A project whose script properties need changing still needs
Brien: the API cannot set another project's properties, so such values ship as
defaults in code.

With `"projects": []` in the manifest (as committed now) the run only makes
the key (and checks its Drive file daily).
