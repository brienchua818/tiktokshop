# Factory trips: per-trip letter maps, factory locked to the listing

Spec, 9 Dec 2026. Approved by Brien ("Sounds good. Build it."). This document is
the contract for the TikShop backend (`apps-script/`), the TikShop app (`src/`)
and, later, the delivery-scheduler readers (last section). Where this text and
the code disagree, one of them is a defect.

## 1. The problem, in one paragraph

A listing title starts with a letter in brackets, "(G) INDIA Live Stream …", and
the letter means a factory. Today that meaning is one fixed table (the
"Factories" tab: G = Arawali). But letters are reused: on the India trip A is
Malani; on the China trip this weekend (12–13 Dec) A, B, C are three Chinese
factories; on the next India trip A, B, C may be the same Indian factories in a
different order. Reading the letter every time therefore gives the wrong
factory the moment the next trip starts, and India orders still being packed
would move to Chinese factories.

The fix: **the letter is read once**, through the map of the trip that is
running when the app first meets the listing, and the answer is **locked onto
the TikTok listing id**. From then on every tool (purchase orders, AWBs,
cancellations, dashboards) asks "listing id → locked factory", never the letter.

## 2. Where the data lives

All tables are tabs of the shared spreadsheet **"J&T AWB — Data"** (the one that
already holds "Factories"; id `FACTORIES_SHEET_DEFAULT_ID` in `Factories.gs`,
overridable by the existing Script Property `FACTORIES_SHEET_ID`). Nothing new
goes into the TikShop Data spreadsheet and **no new Script Property is added**.

Four new tabs hold the truth. The old "Factories" tab becomes a **view** of
that truth, kept valid for the readers that exist tonight.

Every tab is read **by header name** (case-insensitive, trimmed), never by
position, as the Factories tab already is. A column added later goes at the
end. Id columns (Listing ID, Factory ID, Trip ID) are formatted plain text
(`@`) when the tab is created, before any value is written, so a 19-digit
listing id never becomes a number. A cell that reads back as a number in an id
column is reported (TS-TRP warning) and the row ignored, as the Factories
reader does today.

### 2.1 "Factory list" — the master list of factories

| Column | Meaning |
| --- | --- |
| Factory ID | Stable id, `F001`, `F002`, … Never reused, never changed, never renamed. |
| Factory | Display name, unique among all rows (case-insensitive, spaces collapsed). This is the name every old reader, file name and AWB sees. |
| Pickup profile | Same meaning as the Factories tab's column (the AWB tools' pickup profile name). |
| Address | Free text, optional. |
| Contact | Person, optional. |
| Phone | Optional. Business phone of the factory, never a buyer's. |
| Active | `Yes` / `No`. Blank is Yes (same rule as `factoryActive_`). Inactive = cannot be given a new letter; existing locks stay valid. |
| Notes | Free text. |
| Created at | ISO timestamp. |
| Created by | App user name. |

Rules:
- New id = `F` + (highest existing number + 1), zero-padded to 3. Computed
  under the TikShop script lock (only TikShop writes this tab).
- Renaming changes Factory only. Past AWB rows and past files keep the old name
  (they are records); the view, new files and new AWBs use the new name.
- A factory is never deleted, only made inactive (a lock may point at it).

### 2.2 "Trips" — one row per trip

| Column | Meaning |
| --- | --- |
| Trip ID | Stable id, `T001`, `T002`, … Never reused. |
| Trip | Name, unique (case-insensitive): "India Dec 2026", "China Dec 2026". |
| Status | `Draft` / `Active` / `Closed`. |
| Activated at | ISO timestamp of the latest activation; blank if never. |
| Activated by | App user name. |
| Closed at | ISO timestamp when it stopped being active; blank while Draft/Active. |
| Created at | ISO timestamp. |
| Created by | App user name. |
| Notes | Free text. |
| History | Past Active windows, `from>to; from>to` (ISO), appended when the trip is closed. Readers that do not know it ignore it. |

Rules:
- **Exactly one trip is Active** once migration has run. Activation is a swap
  done in one write under the script lock: the new trip becomes Active, the
  old Active becomes Closed. There is no "deactivate" without activating
  another trip.
- A Closed trip can be activated again (its row goes back to Active; Closed at
  is cleared; Activated at/by updated).
- A reader that finds **no** Active row uses "no active trip" (every unlocked
  letter is Unassigned) and warns (TS-TRP). A reader that finds **more than
  one** (a hand edit) uses the one with the latest Activated at and warns;
  it never merges maps.

### 2.3 "Trip letters" — each trip's letter → factory map

| Column | Meaning |
| --- | --- |
| Trip ID | Which trip. |
| Letter | 1–4 letters A–Z, upper case, no brackets ("A", "AA", "OA"). |
| Factory ID | The factory this letter means on this trip. |
| Factory | The factory's name, written for people reading the sheet. Informational: readers resolve by Factory ID. |
| Notes | Free text. |

Rules:
- (Trip ID, Letter) is unique. Several letters may point at one factory
  (India: E, G and M are all Arawali). A letter must be exact: "(AA)" is AA,
  never A; "(BRI)" is nobody's (same as `titlePrefix_` + exact match today).
- Only active factories can be given a letter. A letter whose factory was made
  inactive later still resolves (the trip was planned with it) and the Trips
  screen shows the factory as inactive.
- Rows for one trip are written together: saving a trip's map deletes that
  trip's rows and writes the new set in one `setValues` (TikShop only, under
  the script lock).

### 2.4 "Listing factory" — the lock ledger (append-only)

| Column | Meaning |
| --- | --- |
| Listing ID | TikTok product id, text. |
| Factory ID | The locked factory. **Blank on a pin row** (see below). |
| Factory | The factory's name at the time of writing (informational). |
| Trip ID | The trip whose map was used (or that was active, for manual rows). |
| Trip | The trip's name (informational). |
| Letter | The title letter that was read; blank when none (manual, migration from a Listing IDs cell). |
| Source | `created` / `added` / `orders` / `export` / `migration` / `sheet` / `awb` / `pin` / `manual` / `clash` (meanings below). |
| Locked at | ISO timestamp. |
| By | App user name, or `system`, or the tool name (`AWB Generator`, `Scheduler`). |
| Title | The title the letter was read from (product name, no buyer data). |
| Note | Free text: the reason typed on Change factory; the clash on a conflict import. |

**Rows are never edited or deleted.** A change is a new row. That is what makes
concurrent writers from three Apps Script projects safe without a shared lock
(section 4).

Row kinds:
- **Auto lock**: Factory ID set, Source one of `created`, `added`, `orders`,
  `export`, `migration`, `sheet`, `awb`.
- **Manual lock**: Factory ID set, Source `manual` (Change factory, or "Keep"
  on a conflict).
- **Pin**: Factory ID blank, Source `pin`. "This listing was first seen during
  trip T with a letter T's map does not have." It fixes **which trip's map**
  will be used, not a factory.
- **Clash**: Source `clash`, Factory ID = the factory the Factories sheet
  claimed for an already locked listing (5.3). **History only: never a lock**,
  wherever it sits in the tab; readers use it only for the conflict badge.
  (Review fix, 9 Dec: clashes were first written as source `sheet`, an auto
  source, so sorting the tab could put one above the real lock and switch
  the listing. A `sheet` row whose Note starts "clash" is read as a clash too.)
  A row with any Source not listed above is ignored by the rule.

**Do not sort or filter-in-place this tab.** The rule below is by sheet order,
because rows are only ever appended: a row seen first stays first. Ordering
by `Locked at` instead was considered and rejected — a row appended late with
an earlier timestamp (two projects racing) would then displace a lock readers
already acted on. (A sort can still reorder two auto rows or two manual
rows; clash rows, the routine case, are safe whatever the order.)

**Effective state of a listing** (the one function every reader implements,
`effectiveLock_` in TikShop, `fpEffectiveLock_` in table.gs, tested on the same
fixture):

1. If any manual row exists → the **last** manual row (sheet order) wins.
2. Else if any auto row exists → the **first** auto row (sheet order) wins
   (auto = Factory ID set and Source one of the auto sources; a clash row never).
   Later auto rows for the same listing are ignored (they are the losers of a
   race, or a re-run) and are shown in the listing's history only.
3. Else if a pin row exists → state `pinned` to the **first** pin row's trip:
   the factory is resolved at read time through **that trip's** map (not the
   active trip's). If it now resolves (Brien added the letter to that trip),
   the next TikShop write path that meets the listing appends an auto lock
   with that trip.
4. Else → `unlocked`: resolved provisionally through the active trip's map
   (section 3.3), never written by a read.

Result shape: `{ listing_id, state: 'locked'|'manual'|'pinned'|'unlocked',
factory_id, factory, trip_id, trip, letter, source, locked_at, by }`, factory
`Unassigned` / factory_id `''` when nothing resolves.

### 2.5 "Listing SKUs" — SKU id → listing id (maintained by TikShop)

TikTok's Seller Center order export, which Bulk Upload and Create & Print
read, has **no "Product ID" column**. Each line carries "SKU ID" (one per
variation), "Seller SKU", "Product Name" and "Variation". Without the listing
id the lock index in 2.4 can't be used. The AWB tools would read the title's
letter through the active trip, so once China is active an India "(A) …"
listing locked to Malani would read as China's A. TikShop already knows every
SKU id of every listing (its SKUs tab and every synced order line), so it
keeps a fifth tab:

| Listing ID | SKU ID | Seller SKU | Title |
|---|---|---|---|

- One row per SKU id. Ids are plain text, and only 10+ digit TikTok ids are
  written: a local listing id, or an id Sheets has turned into a number, is
  left out. Title is the newest order line name, else the Listings title.
- Sources: the SKUs tab (`tiktok_product_id` / `listing_id`,
  `tiktok_sku_id`, `identifier`, `title`), then Order Items (`listing_id`,
  `sku_id`, `seller_sku`, `product_name`). If one SKU id is under two
  listings, the first is kept and the clash is logged (TS-TRP-50).
- This is **not** the ledger. TikShop rewrites it whole, with one setValues
  and only when its rows changed (fingerprint in the tab's developer
  metadata, no Script Property). That happens with every owner rewrite of
  the Factories view (5.2: a trip, its letters, a factory, Change factory,
  the migration, Rebuild), and after an order sync that brings a SKU id the
  tab does not have yet (`ftRefreshListingSkus_`). Never on the lock path of
  a listing push or an order sync (`ftRegenerateView_(…, { skipSkus: true })`):
  reading the SKUs and Order Items tabs whole there would lengthen the script
  lock every push waits on. SKU ids already seen are remembered in
  CacheService, so a routine sync opens nothing.
- Every ledger row carries the listing's Title, so a listing with no SKU id
  in this tab yet is still found by its exact title: the migration's
  "Listing IDs cell" locks and the rows taken in from the Factories sheet
  (`sheet`, `clash`) take the Listings title (else the title as sold).
- If the truth can't be read (3.7), the tab isn't written.
- The AWB tools only read it. If it's missing, they resolve as in 8.1
  without the SKU step.

## 3. Rules

### 3.1 When TikShop locks a listing

A lock is written (appended) only on these write paths, each already a write:

| Moment | Where in code | Source | Title read |
| --- | --- | --- | --- |
| Listing created by the app (first push creates the TikTok product) | `Product.gs` create path, right after `addListing_(prefix, productId, …)` | `created` | the title sent to TikTok (`input.title`) |
| Listing added to the app's Listings (picker or typed id), or unhidden | `addListing_` in `Sheet.gs` (new row, and the "put back" branch) | `added` | the name from the picker, else the TikTok lookup already made there |
| First seen in orders | end of `syncOrders_` (after its rows are written), for each distinct listing id in the synced window that has no effective lock | `orders` | the order line's `product_name` (the title as sold), else the Listings tab's current title |
| Export by factory queued | `queueFactoryExports_`, before jobs are built, for every listing in the window | `export` | as `orders` |
| Migration | section 6 | `migration` | section 6 |
| Imported from a hand edit of the Factories view | section 5.3 | `sheet` | — |

How the factory is chosen on those paths, for a listing with **no** effective
lock (an existing lock is never touched by these paths):
1. Title letter = `ftTitleLetter_(title)`: "(G) …" (`titlePrefix_`), else the
   old "G: …" form, exactly as the AWB tools' `picker.js` reads a title. When
   the title has none, the order lines' pick code / seller SKU letters (G12 →
   G) count, when all of that listing's lines agree on one letter (again as
   `picker.js` does). Review fix, 9 Dec: TikShop read only "(G)", so "G: …"
   and code-only listings were never locked and drifted to the next trip's
   letters in the AWB Generator.
1a. **Which trip's map:** the trip that was Active when the listing's
   **first order in hand was placed** (`created_epoch` against the trips'
   windows: Activated at…Closed at plus History; older than every window → the
   first trip), else the active trip. So an India order placed 11 Dec but
   first synced after the switch to China on 12 Dec locks through India.
   Paths without an order time (created, added) use the active trip.
2. No letter → **no row written**. The listing stays `unlocked` (Unassigned
   until it gets a letter). A listing without a letter has no factory meaning,
   so there is nothing to protect from trip changes; when it is renamed with a
   letter, the trip active then decides.
3. Letter in the **active** trip's map → append an **auto lock** (factory, trip,
   letter, title).
4. Letter not in the active trip's map → append a **pin** (trip = active trip),
   unless the listing already has a pin. Shown as Unassigned. **Never guessed**
   from another trip or from the old table.
5. For a `pinned` listing: letter in the pin trip's map → append an auto lock
   with the pin trip. Otherwise nothing.
6. No active trip → nothing is written (Unassigned, warning TS-TRP).

Reads never write: `orderSummary`, `listingFactories`, `factories`, the export
build itself (`runNextExportJob`) resolve with `effectiveLock_` and the
provisional rule below. Locking happens only on the write paths above, so the
Orders poll stays a read and cannot contend for the lock.

A listing locked by `orders` or `export` during a sync that runs after a trip
switch is still locked through its pin, if it has one; a listing first seen
after the switch belongs to the new trip. That is the rule Brien gave: the
letter is read through the trip running when the app first meets the listing.

### 3.2 Exports, files, dashboards

- `withFactories_` (Orders screen, export grouping) resolves every listing with
  `effectiveLock_`; `factory` is the factory **name** (so queued batches,
  file names and the app's grouping keep working), plus new fields
  `factory_id`, `trip`, `lock` (`locked`/`manual`/`pinned`/`unlocked`) and
  `conflict` (section 3.4). `factory_via` gains `lock`, `manual`, `pinned`,
  `provisional`; `listing_id` and `prefix` are no longer sent.
- `queueFactoryExports_` locks first (3.1), then groups by locked factory, so a
  file is never built from a provisional answer that could change.
- The old `factoryIndex_`/`resolveFactory_` stay only for migration (6) and
  for the fallback in 3.5.

### 3.3 Unassigned and provisional

- `unlocked` with a letter in the active trip's map: shown as that factory
  with a dashed chip "not locked yet", `factory_via: 'provisional'`. It locks
  on the next write path (3.1). The Orders screen groups it under that factory;
  pressing Export locks it.
- `unlocked` without a letter, `pinned` that does not resolve, or no active
  trip: factory **Unassigned**, with a reason: `no_letter`,
  `letter_not_in_trip:<letter>@<trip>`, `no_active_trip`. Unassigned is
  shown and counted, never dropped and never guessed.

### 3.4 Conflicts (title letter disagrees with the lock)

- Computed at read time, never stored: for a listing with an **auto** lock,
  read its current title's letter (Listings tab current title, else the
  newest order line name). If that letter resolves **in the lock's trip map**
  to a different factory than the lock → `conflict: { letter, says_factory_id,
  says_factory }`. The lock is not changed.
- A letter not in the lock's trip map, or no letter at all, is not a conflict
  (titles get renamed; the lock is the record).
- A **manual** lock never shows a conflict: it is the deliberate answer. Its
  chip reads "set by hand".
- Each conflict is logged once per (listing, letter) per day (cache key; no
  property): `warn_('TS-TRP-..', 'Listing … is locked to Malani (India Dec
  2026) but its title now says (B) = Samarth; kept Malani')`.
- Resolution (admin): **Keep <locked>** = append a `manual` row with the same
  factory (silences it, recorded), or **Change to <title's factory>** = append
  a `manual` row with that factory. Both go through Change factory (3.5).

### 3.5 Change factory

- Admin only (role `admin`; listers see the chip and history, not the button).
- Request carries `listing_id`, `factory_id`, `note` (optional free text), and
  `expect_factory_id` (the factory the phone showed). Under the script lock the
  ledger is re-read fresh; if the effective factory is no longer
  `expect_factory_id` → refused (TS-TRP, "changed meanwhile, now X"), nothing
  written.
- Writes one `manual` row (trip = the listing's current lock trip, else the
  active trip), a Log tab row `factory_changed` with old → new and the note,
  regenerates the view (5.2), busts caches.
- Effect: future exports, the Orders screen and (after the scheduler changes)
  new AWBs. Files already built and AWB rows already made are records and are
  not rewritten; the confirm sheet says so.
- Changing back is another manual row. The listing's history sheet shows every
  row.

### 3.6 Trip switching

Set active (admin) on trip B while A is active:
- Before the write the phone shows a confirm sheet with figures from the
  backend (`activateTrip` with `dry_run: true`): B's letters; how many
  listings are locked (unaffected); how many are **pinned to A** (they keep
  using A's map); how many **unlocked with a letter** exist in the Listings
  registry (provisional under A today — these would be read through B's map
  after the switch). The sheet offers **"Lock them to A first"** (default on),
  which runs the 3.1 locking for those listings with trip A before switching.
- The unlocked listings counted and locked to A are those of the Listings
  registry **and** of Order Items (a listing made in Seller Center and sold
  during A is A's too).
- Before the swap, the view is regenerated **for A** (5.2), so an edit typed
  on the sheet while A was active is absorbed into A, never into B.
- The write: B → Active, A → Closed (same `setValues`; A's window appended to
  its History), Log row `trip_activated`, view regenerated (5.2) with B's
  letters, caches busted.
- After the switch: locked listings unchanged; pinned listings resolve through
  their pin trip; listings first met from now on use B.
- Refused (TS-TRP) when `expect_active_trip_id` is not the active trip
  (someone switched meanwhile), when B has no letters, or when a letter of B
  points at a missing factory.

### 3.7 Fallback when the truth cannot be read

If the spreadsheet cannot be opened, or a truth tab is missing or has no
usable header (before migration, or a bad hand edit), TikShop falls back to
exactly today's behaviour (Factories tab, `resolveFactory_`, then
`FACTORY_DEFAULTS`), marks `source: 'legacy'` on the answer, logs TS-TRP once
per cache period, and **writes no lock** (a lock taken from the fallback could
be wrong and would be permanent). The Orders screen shows "Factory locks
unavailable — showing the Factories table". Same rule as today: the Orders
screen never breaks over a lookup table.

## 4. Concurrent writers and race safety

Writers to "J&T AWB — Data": the TikShop backend; the Scheduler and the AWB
Generator (two separate Apps Script projects, each with its own script lock —
LockService does not cross projects). Rules:

| Tab | Who writes | How |
| --- | --- | --- |
| Factory list, Trips, Trip letters | TikShop only | under TikShop's script lock (`WRITE_ACTIONS`); full rewrites of the rows it owns |
| Listing factory | TikShop; later the two AWB tools | **`appendRow` only, one row per call** (documented atomic: no other write can land between finding the last row and writing it). Never `setValues` at `getLastRow()+1`, never an edit or delete. One exception: the migration may write its rows in blocks of `setValues`, because before section 8 ships no other project writes this tab. |
| Factories (the view) | TikShop regenerates it; tonight's AWB tools may still save it via Manage factories; people may hand-edit | see 5.2 / 5.3 |

Why append-only is enough: two writers locking the same listing at once both
append; the effective rule (first auto row wins; last manual row wins) gives
every reader the same answer from the same sheet, whatever the interleaving.
A loser's row is harmless history. Before appending, TikShop re-reads the
ledger fresh (not from cache) under its own lock, so TikShop never appends a
second auto row for a listing it can see is locked.

Ledger size: one row per listing plus rare manual rows. Read whole
(`getDataRange`) and cached 10 minutes in CacheService (chunked like the SKU
cache if over 90 KB), cache busted on every TikShop write. Readers in the AWB
tools read it uncached per request (they are not polled).

Measured limits to record in `apps-script/LIMITS.md` with sources: Sheets cell
50,000 characters (the view's Listing IDs cell); `appendRow` atomicity;
CacheService 100 KB per value, 6 h max TTL; spreadsheet 10 million cells.

## 5. The "Factories" tab as a maintained view (backward compatibility)

The AWB Generator deployed tonight, the Scheduler and TikShop's old code read
"Factories" (`Prefix | Factory | Listing IDs | Pickup profile | Active |
Notes`) and prefer Listing IDs over Prefix. The view keeps that contract, so
every existing reader gets the locked answer **without a change**.

### 5.1 Contents

Rows, in this order:
1. One row per letter of the **active trip**, sorted by the trip's row order:
   `Prefix` = letter, `Factory` = factory name, `Pickup profile` = the factory's,
   `Active` = `Yes`, `Notes` = `Trip <name> · kept by TikShop, edit in the
   app`. `Listing IDs` = every listing whose effective lock is that factory,
   written on the factory's **first** row only (its other letters' rows leave
   it blank; old readers index ids per row, so one copy is enough and no clash
   is reported).
2. One row per factory that has locked listings but **no letter** on the
   active trip (an India factory while China is active): `Prefix` blank,
   `Listing IDs` = its locked listings, `Active` = `Yes`, `Notes` = `Locked
   listings only (not on trip <name>)`. Old readers: an empty prefix matches
   no title, and the ids still resolve — exactly what keeps India orders right
   in tonight's AWB Generator while China is the active trip.
3. If a factory's ids exceed one cell (measured: the joined text over 49,000
   characters, about 2,300 ids), the rest go on continuation rows with the same
   Factory, blank Prefix and Notes `continued`. Old readers accept repeated
   factory names.

4. One row (plus continuations) `Prefix` blank, `Factory` **`Unassigned`**,
   `Listing IDs` = every **pinned** listing whose pin trip still lacks its
   letter, Notes `Pinned to a trip without their letter · check in TikShop`.
   Old readers prefer Listing IDs over the letter, and "Unassigned" is their
   own name for no factory, so they say Unassigned too — instead of reading a
   pinned India "(Z)" through China's Z after the switch. A pinned listing
   whose pin trip now has its letter is written under that factory (the next
   write path locks it there). "Unassigned" can never be a factory name.

5. **FactoryNames shadows.** For every FactoryNames key (1–4 letters) the
   active trip does **not** have: `Prefix` = key, `Factory` = `Unassigned`,
   Notes `Old FactoryNames letter, not on the active trip · kept by TikShop`.
   Old readers use FactoryNames only for a key the view lacks, so while China
   is active a "(E) CHINA …" title can no longer resolve to India's Arawali
   through it; they say Unassigned, as TikShop does.

Listing IDs are joined with `", "` (what `fpSaveFactories_` writes). Unlocked
listings are **not** written (their answer is not final; old readers resolve
their letter through the active trip's letters, as TikShop does).
Inactive factories with locks are still written with `Active = Yes`: old
readers skip inactive rows entirely, which would drop their locked ids.

The header row is left as it is (columns found by name; a missing one is
appended, as `fpSaveFactories_` does). Extra columns a person added are not
touched; their cells on rewritten rows are left as they were.

### 5.2 Regeneration: when and how

When (TikShop, at the end of the same request, still under the script lock):
- after any write to Factory list, Trips (activation) or Trip letters, and
  after any lock or manual row in Listing factory (a pin alone does not
  regenerate: pins are not in the view);
- after migration;
- on demand: `rebuildFactoriesView` (admin, Factories screen "Rebuild sheet
  view");
- when a foreign edit is detected (5.3).
Bulk paths (a sync locking 40 listings) regenerate **once** at the end, not
per row.

How:
1. Compute the expected rows from the truth (fresh read).
2. Read the six columns of the tab. If they differ from the fingerprint TikShop
   stored last time → foreign edit: run 5.3 first, then recompute.
3. Write the six columns in **one** `setValues` per contiguous column block
   (normally A:F, one call), padding with blank rows down to the previous last
   data row, instead of `clearContent` then write: a reader between two calls
   never sees an empty table. Listing IDs column formatted `@` first.
4. Store the fingerprint: SHA-256 (hex) of the six columns as written, kept as
   **Developer Metadata** on the Factories sheet (key
   `tikshop_factories_view_sha`). Not a Script Property; old tools do not
   touch developer metadata. Also stored: the trip the view was written for
   (`tikshop_factories_view_trip`) and its letter rows as written
   (`tikshop_factories_view_rows`: prefix, factory, pickup, active), which is
   what 5.3 diffs against.
5. Read the block back **after** step 4 (tonight's Manage factories writes the
   six columns one `setValues` at a time, so part of its save can land after a
   read-back taken earlier); if it does not match what was written (another
   project saved at the same moment), go to 5.3 against the rows just written,
   rewrite, store, and read back again — twice at most. Still mismatched →
   warn TS-TRP-04 and leave it for the next detection (the truth is
   unaffected; only old readers would see the other write).

### 5.3 Foreign edits (old Manage factories, hand edits): absorbed, never lost

Tonight's AWB Generator and Scheduler can save the tab through Manage factories
(`fpSaveFactories_` rewrites the six columns from what they read), and people
can type in the sheet. Detection: on a TikShop factory read with a cache miss
(at most every 10 minutes), and before every regeneration, the six columns are
hashed and compared with the stored fingerprint. On a difference, TikShop
diffs the tab against the rows **as it last wrote them** (not today's truth:
a whole table saved back from an AWB page counts only for the rows someone
changed) and imports:

- **Listing id present in the tab under factory X, not expected there:**
  - listing has no effective lock → append an auto lock, source `sheet`,
    trip = active trip, factory X (created in Factory list if the name is new).
  - listing locked to X already → nothing.
  - listing locked to Y ≠ X → **not switched**: Log warning TS-TRP ("Factories
    sheet says X, locked to Y; kept Y — use Change factory"), and the listing
    shows the conflict badge with `source: sheet_edit` until resolved.
- **Prefix row (letter L → factory X) changed since TikShop wrote the view:**
  - **Never across a trip switch.** If the view was last written for another
    trip than the active one, or the row's Notes say `Trip <other trip> · kept
    by TikShop` (an AWB page loaded before the switch and saved after it),
    no letter is imported: Log `stale_factories_save_ignored`, warning TS-TRP-37.
    (Review fix, 9 Dec: India's letters were being poured into China.)
  - **Never from a page loaded before the migration.** A whole table in which
    no row carries any of TikShop's view notes (5.1) is the old table: it
    belongs to the migration trip ("India Dec 2026"). While that trip is
    active it is imported as below; while another trip is active it is
    ignored like a save across a switch (letters and pickups; TS-TRP-37
    "a page loaded before the migration"). (Second review, 9 Dec.)
  - L absent from the active trip's map **and mapped to the same factory on a
    Closed trip** → not added: queued for an admin like a re-pointed letter
    (`added: true`, `seen_on`: that trip), warning TS-TRP-49. Apply adds it.
  - L absent from the active trip's map → added to it (factory created if
    new), Log `trip_letter_imported`.
  - L mapped to Y ≠ X, or `Active = No` on a mapped letter → **not applied**.
    Queued for an admin (Developer Metadata `tikshop_factories_view_pending`,
    shown under More → Factories & trips → Conflicts as "Sheet changed letter
    L", with **Apply** / **Ignore**, action `resolveSheetLetter`), Log
    `trip_letter_change_pending`. Apply re-points or removes the letter on
    that trip (refused if the letter changed meanwhile); locks already made
    with L are never changed.
- **Pickup profile** differing on a changed row of the active trip → copied
  to Factory list.
- **Torn rows.** A row whose TikShop note does not fit its Prefix and Factory
  (a `Trip X` row whose letter X does not map to that factory, a `Locked
  listings only` row with a letter, a `continued` row not under a fitting row
  of the same factory) is a write torn between two tools, or a re-pointed
  letter (queued above anyway): its Listing IDs and Pickup are not read at
  all — no lock, no clash row.
- Rows of factory `Unassigned` are the view's own (5.1 item 4 and the
  FactoryNames shadows) and are never imported.
- **Rows or ids missing** from the tab that the truth has → ignored; the
  regeneration puts them back.

Then the view is regenerated. Every import is one Log row (who: `sheet`), so
nothing a person typed is silently dropped and nothing locked is silently
switched.

Once section 8 ships, Manage factories in the AWB tools stops writing this tab
(it links to TikShop instead), and foreign edits become hand edits only.

## 6. Migration: "India Dec 2026"

Action `migrateFactoryTrips` (admin), with `dry_run` (default true in the UI:
the first press shows the figures, the second writes). Runs under the TikShop
script lock; idempotent — running it again changes nothing that was done and
only finishes what was not.

**Gates** (review fix, 9 Dec; the API action, the dry run and the one-off job
alike, refused TS-TRP):
- a truth tab that **exists but cannot be parsed** (a header renamed by hand)
  → refused, nothing written. Rewriting from an empty truth would hand out
  F001… again and silently re-map every sold listing locked to the old F001.
  The app then shows the parse error, not the Migrate button.
- once **another trip exists**, or "India Dec 2026" is **not the active
  trip** → refused. The "old table" is then a view of another trip's letters.
- a re-run (India the only trip, Active) **never adds letters** to the trip;
  differences are reported in `letters_conflicting`.

Steps:

1. **Tabs.** Create "Factory list", "Trips", "Trip letters", "Listing factory"
   if missing (headers bold, frozen, id columns `@`). Existing tabs are never
   cleared.
2. **Read the old table** with the existing `loadFactoryTable_` (Factories
   tab, or created with `FACTORY_DEFAULTS` if missing, as today). Keep the
   parsed rows and `factoryIndex_` (the old index) in memory; this exact index
   is what tonight's tools use. **Plus the FactoryNames tab** (Key → Name, same
   spreadsheet): tonight's AWB Generator (`FP.index(rows, legacyNames())`) and
   Scheduler still read it for a letter key the Factories tab lacks, the name
   spelled as a Factories row of the same name. `ftPickerIndex_` ports that
   fallback (second review, 9 Dec: without it a "(BB) …" listing that tonight
   resolved to KhatriTex through FactoryNames was pinned, and the verify did
   not see the changed answer). Such a key becomes a letter of India Dec 2026
   (step 4, Notes "from the FactoryNames tab"), and its factory joins the
   Factory list if new.
3. **Factory list.** One factory per distinct Factory name (first appearance
   order; active if any of its rows is active), pickup profile from its first
   row with one, Notes from its rows. Matched by name (case-insensitive):
   an existing factory of that name is reused, not duplicated.
4. **Trip.** A trip named "India Dec 2026" (matched by name; created if
   missing, Created by = the admin). Its letters = every **active** old row
   with a prefix → that row's factory. Letters already on the trip are kept;
   a letter already mapped differently is reported in the result and **not**
   overwritten. An old prefix claimed by two factories (an old clash) follows
   `factoryIndex_` (first row wins), as tonight's tools do.
5. **Activate.** If no trip is Active, "India Dec 2026" becomes Active. If
   another trip is already Active, it is left as it is and reported.
6. **Lock current India listings.** Candidates, de-duplicated by listing id:
   (a) every id in an old row's Listing IDs cell; (b) every listing in
   TikShop's Listings registry (all shops, hidden included); (c) every distinct
   listing id in Order Items. For each candidate with no effective lock, the
   factory is computed **exactly as today's Export by factory does**
   — corrected 9 Dec to **exactly as the AWB Generator's reader does**
   (`ftPickerResolve_`, a port of `picker.js` index/resolve): the listing id
   cell first, then "(X)" or "X:" in the newest order line's name (then the
   Listings tab's current title), then the pick code / seller SKU letters:
   - resolved via the id cell → auto lock, source `migration`, Letter blank;
   - resolved via the title letter → auto lock, source `migration`, Letter =
     that letter, Title = the title used;
   - a letter that does not resolve → pin to India Dec 2026;
   - no letter → nothing (unlocked; see 3.1 step 2).
   Rows written in blocks (section 4 exception), trip = India Dec 2026.
7. **View.** Regenerate the Factories view (5.2). Its letters are the same as
   before; its Listing IDs cells now carry every locked listing.
8. **Verify.** For **every** candidate (locked, pinned and unlocked), the
   answer of the **AWB tools' reader** (`ftPickerIndex_` + `ftPickerResolve_`,
   the `picker.js` port) on the **new view** must equal TikShop's answer. Any mismatch is listed in
   the result and logged TS-TRP; the migration result is `ok: false` and the
   UI shows the list: each listing, its lock and what tonight's tools read.
   On the dry run "Write it" waits for "I checked these"; after the write the
   list stays on the screen, each with Open (its factory sheet), until "Done
   checking". (Expected: none.)
9. **Result**: `{ dry_run, factories_created, factories_reused, trip_id,
   trip_created, letters_added, letters_conflicting[], activated, locks_added,
   pins_added, already_locked, no_letter, verify_mismatches[] }`, and one Log
   row `factory_trips_migrated` with the counts.

Order: migrate in the app **before** creating the China trip. Then Trips → New
trip "China Dec 2026", type A, B, C → factories (adding them to the Factory
list), Set active before the 12 Dec stream.

## 7. TikShop: API actions and screens

### 7.1 Actions (`Api.gs` `route_`)

Every argument read as `params.x || body.x` (the GET-replay rule). Writes are
added to `WRITE_ACTIONS` in `Api.gs` **and** in `src/lib/script-api.ts`
(identical lists, enforced by the existing test). Admin-only actions refuse
other roles with the existing role check. New code in a new file
`apps-script/FactoryTrips.gs`, error area **TRP** ("Factory trips: master
list, trip letter maps, listing locks, the Factories view (FactoryTrips.gs)")
added to `AREAS` in `build-error-codes.py`; the file added to
`build-single-file.py` after `Factories.gs`.

| Action | Kind | Role | Arguments | Answer |
| --- | --- | --- | --- | --- |
| `factories` (existing) | read | any | — | as today, plus `factory_list`, `trips` (with `letters`), `active_trip_id`, `conflicts` (count), `source` (`truth`/`legacy`/`defaults`), `migrated` (bool) |
| `factoryTrips` | read | any | — | `{ factories: [...], trips: [{ trip_id, name, status, activated_at, activated_by, letters: [{ letter, factory_id, factory, active }], locked_count, pinned_count }], active_trip_id, view: { fingerprint_ok, last_written } }` |
| `saveFactory` | write | admin | `factory_id?` (blank = new), `name`, `pickup`, `address`, `contact`, `phone`, `active`, `notes` | the factory row; name clash → TS-TRP |
| `saveTrip` | write | admin | `trip_id?` (blank = new), `name`, `notes`, `letters: [{ letter, factory_id }]`, `expect_version` (the trip's letters hash the phone loaded) | the trip; stale version, bad letter, duplicate letter, unknown/inactive factory → TS-TRP |
| `activateTrip` | write | admin | `trip_id`, `expect_active_trip_id`, `lock_previous` (bool, default true), `dry_run` | dry run: the figures of 3.6; else the new state |
| `listingFactories` | read | any | `listing_ids` (comma list, ≤ 200) or `shop_id` | `[effective state + conflict + reason + history (rows)]` |
| `changeListingFactory` | write | admin | `listing_id`, `factory_id`, `expect_factory_id`, `note` | the new effective state |
| `lockListings` | write | admin | `listing_ids` (≤ 200) | per id: `locked`/`pinned`/`already`/`no_letter` |
| `migrateFactoryTrips` | write | admin | `dry_run` | section 6 result |
| `rebuildFactoriesView` | write | admin | — | `{ rows, imported: [...], fingerprint }` |
| `resolveSheetLetter` | write | admin | `trip_id`, `letter`, `decision` (`apply`/`ignore`) | a letter change seen on the sheet (5.3), applied or dropped |

`orderSummary` listings gain `factory_id`, `trip`, `lock`, `conflict`,
`unassigned_reason` (3.2, 3.3). `src/lib/api.ts` types extended; old fields
kept optional so a phone on an older bundle still renders.

Caches: one CacheService key `factrips:v1` (the four tabs, parsed), 10
minutes, busted on every write above; `FACTORIES_CACHE_KEY` bumped to
`factories:v2` so no old cached table is served after release.

### 7.2 Screens (`src/`)

Mobile first: iPhone 320–430 px, iPad 834 px; Classic and Studio looks; dark
and light; every target at least 44 px; no sideways scroll; long factory names
wrap, never truncate the letter. All on existing patterns (`src/more/Users.tsx`
for list + sheet, `src/orders/FactoryExport.tsx` chips).

1. **More → "Factories & trips"** (new row, `src/more/FactoryTrips.tsx`):
   - The active trip is shown wherever a listing gets its letter: a "Trip:
     China Dec 2026" pill (amber "No active trip" when none) on the Live
     listing header and the create screen, and the trip's name in the More
     row's detail — so the trip in force is seen before anything locks.
   - Top: the active trip as a card: name, "Active since <date> by <name>",
     letter count, locked count; buttons **Edit letters**, **Switch trip**.
   - **Trips** list: one card per trip, Active first, then Draft, then Closed
     (newest first); status pill; "A Malani · B Samarth · …" summary, wrapping.
     **New trip** button (admin).
   - **Factory list** section: rows name, pickup profile, Active/Inactive pill;
     tap → edit sheet (admin); **Add factory**.
   - **Conflicts (n)** row when n > 0 → list of listing, locked factory, "title
     says (B) = Samarth", buttons **Keep Malani** / **Change to Samarth**.
   - Admin tools: **Migrate India Dec 2026** (visible until migrated; dry run
     first, then "Write it"), **Rebuild sheet view**.
   - Listers see everything read-only, no buttons.
2. **New / Edit trip** (full-screen sheet): Trip name; letter map as rows
   `[Letter input, 1–4 letters, auto upper-case] [Factory select] [Remove]`;
   **Add letter**; **Copy letters from…** (another trip, then edit); inline
   errors (duplicate letter, empty factory, inactive factory); **Save**. A new
   factory can be added from the select ("+ New factory…") without leaving.
   On a Draft trip: **Save and set active**.
3. **Set active** confirm sheet: section 3.6 figures in plain words, the
   "Lock them to <old trip> first" switch (on), **Set <trip> active**.
4. **Per-listing factory chip** — in the listing header of Live listing
   (`ListingDetail.tsx`) and on each listing row of the Orders screen:
   - locked: solid chip "Arawali";
   - manual: solid chip "Arawali · by hand";
   - provisional: dashed chip "Arawali · not locked yet";
   - Unassigned: dashed amber chip "Unassigned" (reason on tap);
   - conflict: the chip plus a red badge "(B)?".
   Tap → **Listing factory** sheet: factory, trip, letter, source, locked at,
   by; the conflict in words; history rows; **Change factory** (admin) →
   factory select + note → confirm ("Future exports and new AWBs use
   Samarth. Files and AWBs already made keep Arawali.").
5. **Orders → Export by factory**: groups by locked factory as today; an
   "Unassigned (n)" group lists why; provisional listings show the dashed chip;
   the export press locks them (3.1).

UI audit: a `trips` check in `tools/ui-audit.mjs` (`AUDIT_ONLY=trips`) with
fixtures for: two trips (one Active, one Draft), a factory list of 8, a trip
editor with 16 letters, a conflict, the set-active sheet, and the four chip
states on the Orders screen — across the audit's devices, both looks, both
themes: no horizontal overflow, targets ≥ 44 px, text not clipped.

Tests: `apps-script/test/` cases for `effectiveLock_` (first auto wins, last
manual wins, pin resolves through its trip not the active one, reused letters
across two trips), lock paths (no letter → nothing; letter not in map → pin;
pinned then letter added → lock), conflicts (only in lock's trip map; manual
never), view generation (letters + ids on first row, letterless factory rows,
continuation over 49,000 chars, old reader on the view == locks), foreign edit
import (new id → lock; id on wrong factory → kept + warning; letter change →
map change, locks untouched), migration idempotency (run twice → second run
adds nothing), activation swap and stale `expect_active_trip_id`. Vitest for
the screens and chip states. No live Google or TikTok calls; fixtures use
made-up listing ids and no customer data.

## 8. delivery-scheduler changes (to do after tonight)

Not part of tonight's AWB Generator deploy. Tonight's build keeps reading the
Factories view unchanged and gets the locked answers through Listing IDs
(section 5). These changes go in `shared-ui/factory-picker/table.gs` and
`picker.js` (copied by `build.py` into `scheduler-gas/Code.gs` and
`awb-generator/Code.gs`), after TikShop's migration has run.

### 8.1 Reading (table.gs)

- New `fpReadTruth_(ss)` → `{ factories, trips, activeTrip, letters,
  ledger, source }` reading "Factory list", "Trips", "Trip letters", "Listing
  factory" by header name, same parsing rules as TikShop (ids as text, number
  cells reported). If any of the four tabs is missing or unreadable →
  `source: 'legacy'` and everything below falls back to `fpReadFactories_`
  exactly as today.
- New `fpEffectiveLock_(ledger, listingId)` — the rule of 2.4, same fixture
  tests as TikShop's `effectiveLock_` (copy the fixture file into the repo's
  tests).
- New `fpResolve_(truth, { listingId, title, code, tripId })` → `{ factory_id,
  factory, trip_id, trip, via, letter, reason }`, in this order:
  1. **Listing factory lock** for `listingId` (`via: 'lock'` / `'manual'`);
  2. a **pin** → that trip's map with the title letter (`via: 'pinned'`);
  3. the **order's trip** when known (`tripId`, from an AWB row already made
     for this order or its other part) → that trip's map with the title
     letter, then the code letters (`via: 'trip'`);
  4. the **active trip** map with the title letter, then the code letters
     (`via: 'active_trip'`);
  5. **Unassigned** with the reason (`no_letter`, `letter_not_in_trip`,
     `no_active_trip`). Never the old Factories prefixes once `source` is
     `truth`.
- **Finding the listing id when the export has no Product ID** (2.5). Before
  step 1, `fpListingOf_` works out the item's listing in this order:
  1. the export's Product ID, if it is a TikTok id (10+ digits, text). A
     number the sheet reader shortened ("1.73848E+18") is not an id: it is
     ignored and the next steps run;
  2. the export's **SKU ID**, looked up in "Listing SKUs";
  3. an exact match of the **title** (case and spacing ignored) against the
     ledger rows' Title and the Listing SKUs titles, used only when exactly
     one listing matches. If several listings match and their locks all name
     one factory, that factory is used, with the trip of their locks (the
     first listing's when they differ), so later parts of the order keep it.
     Otherwise the item is **Unassigned**, with reason `ambiguous_title:N`,
     and flagged. It is never guessed;
  4. none of these → the item is **Unassigned** (reason `unverified`) and
     flagged **"unverified listing"**: what its letter would read as through
     the trip is only shown ("(A) would be Jade Kiln on China Dec 2026"),
     never used. Unassigned and its unverified listings are never ticked by
     default, so no AWB is made for a guessed factory. To make it, lock the
     listing in TikShop (or let the order sync bring its SKU id) and reload.
  A listing found by title is resolved, but no `awb` lock is written for it
  (8.2): only a Product ID or SKU ID is certain enough for that. Legacy
  (no truth) is unchanged and nothing is flagged.
- `fpFactoryOfCodes_(picklist, …)` uses the same trip map (the order's trip,
  else the active trip) instead of the Factories prefixes; unchanged contract
  ("every code's letters are one factory, else ''").
- `fpFactoriesForClient_` returns the truth (factories with ids, the active
  trip's letters, and a compact lock index `{ listingId: factory_id }` for the
  listings on the page) plus the old `rows` shape for the picker's fallback.
- `picker.js` `resolve()` takes the lock index first, then the trip letters
  (`via: 'lock' | 'trip' | 'title' | 'code'`), Unassigned otherwise; a title
  letter disagreeing with a lock shows the conflict badge (never switches).

### 8.2 Writing

- **Manage factories** (Create & Print, Bulk Upload) stops writing the
  Factories tab: `fpSaveFactories_` is removed from the UI path; the screen
  shows the active trip's letters read-only with "Edit in TikShop → More →
  Factories & trips". (Until then, saves are absorbed by 5.3.)
- When an AWB is made for an order whose listing is **unlocked** and the
  resolution came from step 3 or 4, the tool appends one lock row to "Listing
  factory" with `appendRow` (never `setValues`): Source `awb`, By `AWB
  Generator` / `Scheduler`, trip = the trip used, letter, title. Pins are not
  written by the AWB tools. Before appending, re-read the ledger uncached; if
  a lock now exists, use it instead.
- **AWB rows store factory + trip at creation.** Columns appended at the END
  of the header (existing readers find columns by name, so nothing shifts):
  - JT Watch: `factoryId`, `tripId`, `trip` (the existing `factory` column
    keeps the name);
  - the AWB Generator's generation log (saveGeneration) and Create & Print's
    created rows: `factoryId`, `tripId`, `trip` next to their factory name;
  - SplitParts: `Factory ID`, `Trip ID` after `Saved`.
  Values come from `fpResolve_` at creation and are never recomputed: a later
  Change factory does not rewrite an AWB already made (the confirm sheet in
  TikShop says so).
- Cancellations, remakes (`fpRemakeOf_`), resends and the Delivery Updater use
  the **stored** `factoryId`/`trip` of the row they act on, never a fresh
  resolution of the letter; a remake copies them from the cancelled row. Rows
  made before this change (no `factoryId`) resolve once through `fpResolve_`
  and show "(resolved now)" in the UI.
- Split parts (`" - n/total"`) are counted by factory **id**, not name, so a
  rename between parts cannot split one factory in two.

### 8.3 Checks for that change

- `build.py --check` clean; the shared fixture tests for `fpEffectiveLock_`
  and `fpResolve_` pass in the repo's test runner.
- With the truth tabs removed, both tools behave exactly as tonight's build
  (legacy fallback).
- India listing locked to Malani, China trip active with A = a Chinese
  factory: an India order of "(A) …" resolves to Malani in both tools.
- An AWB made, then Change factory in TikShop: the AWB row keeps the old
  factory; its remake keeps it too; a new order of that listing gets the new
  one.
