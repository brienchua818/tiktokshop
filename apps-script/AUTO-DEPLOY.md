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
  mode (`preview` or `apply`), how many web-app deployments it must have, the
  blob's name and sha256, and each file's name, type and sha256. No code.
- `apps-script/sister/<name>.enc`: the files, encrypted and authenticated
  (HMAC-SHA256 in counter mode, then HMAC-SHA256 over the whole blob; Apps
  Script has no AES). Written by `tools/publish_sister.py` in
  delivery-scheduler.

**The key.** The first current tick after this code is live makes a random
key, keeps it in Script Property `SISTER_DEPLOY_KEY`, and saves one copy in
Brien's Drive as **TikShop sister-deploy key (do not share)** (private, not
shared). The Log tab gets one row, `sister-deploy` / `key`, with that file's
id, never the key. The key is never made again; if the property is ever
damaged, the backend refuses (`TS-SIS-01`) until someone deletes it by hand,
after which every blob must be published again with the new key.

**What a run does.** After a current tick, only for the two script ids fixed
in `SISTER_ALLOWED`, one project per tick:

- `preview`: checks the blob (sha256, MAC, every file's hash), reads the
  project's files and deployments, and logs what an apply would change.
  Changes nothing.
- `apply`: the same checks, then saves only the named files (every other file
  and `appsscript.json` sent back as they are), makes a version, moves every
  versioned web-app deployment to it (same `/exec` URLs), and reads files and
  deployments back. Each deployment gets its own `moved` row the moment it
  moves, so even a run Apps Script cuts off says which moved. If anything
  fails before every deployment moved, the moved ones and the old files are
  put back, and the `undo` row says which moved. A read-back trouble after
  every move is a `readback` warning, never a failed deploy. If the files are
  already this build and every web app already runs the version sister-deploy
  made for it, the row is `current` and nothing is made or moved.

Every step is a Log tab row with actor `sister-deploy` (`key`, `preview`,
`content`, `version`, `moved`, `deploy`, `readback`, `current`, `undo`, `refused`,
`state`, `error`). A
failed build is tried again at most once an hour. State is one Script
Property, `SISTER_DEPLOY`. A project whose script properties need changing
still needs Brien: the API cannot set another project's properties, so such
values ship as defaults in code.

With `"projects": []` in the manifest (as committed now) the run only makes
the key.
