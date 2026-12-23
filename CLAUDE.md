# CLAUDE.md — Pocket Ledger

Guidance for Claude when working in this repo. Read this first.

## What this is
**Pocket Ledger** (internal Dexie DB name `PocketLedger`; SW cache `pocket-ledger-vN`) is a
personal-finance **PWA** for a single household. It tracks a daily spending
allowance, recurring income/expenses, big one-off costs spread across a date
range, net wealth across accounts, and a set of "financial goals" trackers
(mortgage, Help to Buy, investments, charity, pension). It also holds a bespoke
**Bank of Gilulu** ledger for money held on behalf of friends/family, with
interest. Built by David Gilani for personal use. Hosted on **GitHub Pages from
`main`** and installed to the home screen on phone + desktop.

The core idea: instead of a monthly budget, the app computes a **daily
allowance** and a **rolling balance** — "am I ahead or behind today?" — after
accounting for recurring items, savings targets, and big expenses smeared evenly
across their date range so they don't distort any single day.

## Architecture (keep to this)
- **Vanilla JS, ES modules, no build step, no framework.** Do not introduce a
  bundler, TypeScript, or a UI framework. Match the surrounding style.
- **Files:**
  - `index.html` — shell + failsafe SW registration + CDN script tags.
  - `js/app.js` — **the whole UI** (~8.6k lines): every `render*` view, every
    `open*` bottom-sheet editor, navigation, gestures. This is where almost all
    feature work happens.
  - `js/db.js` — Dexie schema (versioned `db.version(N).stores(...)`), the
    `SEED_CATEGORIES` / `SEED_ACCOUNTS` seed data, and `initDB`.
  - `js/engine.js` — pure budget maths: daily allowance, rolling balance, cycle
    breakdown, and `generateDistributionChildren` (big-expense day slices).
  - `js/utils.js` — date/money helpers (`today`, `addDays`, `diffDays`,
    `fmt`, `fmtDate`, `cycleForDate`, `delegate`, …). Prefer these over inline
    re-implementations.
  - `js/firebase.js` — Firebase app/auth/Firestore init and re-exports.
  - `js/sync.js` — Firestore sync (see **Sync model** below).
  - `css/app.css` — all styles.
  - `js/bankimport.js` — bank-import rules engine and review-queue logic
    (see **Bank import** below).
  - `sw.js` — service worker: **network-first** for same-origin app files
    (cache as offline fallback), cache-first for the version-pinned CDN libs.
  - `bank-sync/` — server-side Open Banking importer run by GitHub Actions
    (`connect.mjs`, `sync.mjs`, `lib.mjs`) plus the Cloudflare Worker
    (`worker/worker.js`) that schedules syncs and backs the in-app ⚡ button.
  - `.github/workflows/` — `bank-connect.yml`, `bank-sync.yml` (manual /
    Worker-triggered only).
  - `docs/` — detailed guides: `bank-import.md`, `mortgage-and-equity.md`.
  - `tests/` — Playwright regression tests + perf benchmark with stubbed
    Firebase and synthetic data; run `tests/run.sh` (see `tests/README.md`).
  - `migrate/extract.py` — one-off local importer for legacy data (not in CI).
- **Runtime deps via CDN** (cached by the SW): Dexie 3.2.4 and Chart.js 4.4.0.
  Charts use Chart.js; there is no hand-rolled SVG charting here.
- **Local-first storage:** everything lives in **IndexedDB via Dexie**. Firestore
  is an optional cloud mirror for multi-device sync, not the source of truth.

## Navigation & UI patterns
- **Never `delegate(viewContainer, …)`.** `#view` persists between screens, so
  each render would add another listener (v119 opened one stacked editor per past
  visit, so ✓ had to be tapped repeatedly). Attach to the screen's own element.
- **Close sheets after the local save; never `await queueWrite`/`queueDelete`** in
  a UI handler. Firestore confirms only once the server answers, which can be
  never on a poor connection. Repeat taps on `*-save` / `*-del` / `*-delete`
  buttons inside a sheet are ignored for 700 ms, so keep to those id endings.
- `navigate(view, params, isBack)` drives all screen changes; `renderView` is a
  `switch` over view keys → `render<View>()`. A `navStack` records history so the
  top-left back button (`goBack()`) returns where the user actually came from
  (e.g. Daily Budget vs Settings). `scrollPositions` saves/restores scroll.
- **Swipe-right from the left edge** = back, on pages listed in the `BACKABLE`
  set inside `enableSwipeBack()`. Add new back-capable views there.
- **Bottom sheets** (`.sheet-overlay` / `.sheet`) are the standard editor UI.
  Reuse the shared pickers: `openDatePicker(currentDate, maxDate, onSelect)`
  (tap a day to select & close), `openAmountPad` / numpad, `openCategoryPicker`.
- **Transaction logging** (`openEntry`) is unified: the same sheet logs a normal
  expense/income and — via the compact **"Distribute over multiple days"**
  toggle beneath the note — a big expense / extra income. Editing a big expense
  or extra income opens this same sheet with the toggle pre-flicked. Keep these
  consistent: one layout for all four cases.
- **Priority: the whole logging interface must fit without scrolling.** When
  adding fields to `openEntry`, keep it compact.

## Domain model (key tables)
- `transactions` — variable income/expenses. Types: `expense`, `income`,
  and the auto-generated `distributed_expense` / `distributed_income`.
- `distributions` — a "big expense" or "extra income": a total spread over
  `[startDate, endDate]`. Its per-day slices are **child transactions** carrying
  a `distributionId`.
- `categories` — `isIncome` and `isArchived` flags decide which picker a category
  appears in. Seeded from `SEED_CATEGORIES`; **existing installs need a data
  migration** to change categories (see below).
- `recurringIncome` / `recurringExpenses` — with a `frequency`
  (monthly/quarterly/yearly), pro-rated across the cycle.
- `savingsTargets`, `accounts`, `accountSnapshots`, `accountRates`,
  `accountTransfers`, and the financial-goals logs (`mortgageOverpayments`,
  `helpToBuyPayments`, `investmentContributions`, `charityDonations`,
  `apcPurchases`).
- `taxExpenses` — consultancy business expenses for Self Assessment (Tax
  returns → Business expenses). Filed by `taxYear` (the year claimed, which can
  differ from `date`); `amount` is sterling paid (null until known for
  foreign-currency invoices); `businessPct`; `recurringMonthly` rows are
  counted per payment inside the tax year (`taxExpenseClaim`). Real receipts are
  loaded by the in-app JSON import, never committed (the repo is public).
- `deals` — offers/contracts with an end date (Settings → Deals & rate changes):
  `name`, `type`, `terms`, `after`, `endDate`, `lookWeeks` (notice before the
  end), `repeatsYearly`. `loadDeals()` merges these with each active account's
  latest `accountRates` period, and drives the planner and the Balance-page
  reminder. The user's real deals are entered in the app, never committed.
- `friendHoldings` / `friendTransactions` — **Bank of Gilulu**. One holding per
  person; interest is simple interest split across global rate periods
  (`bgRatePeriods` setting). The summary view aggregates every holding and charts
  the combined total (with each account overlaid as its own line).

## Distribution children — critical constraint
Child transactions (`distributed_expense` / `distributed_income`) are
**regenerated locally on every device from their parent `distribution`** and are
**NEVER uploaded to Firestore**. Their local auto-increment ids collide with real
transaction ids on other devices, so writing a delete **tombstone** for a child
once wiped real transactions on another device. Rules:
- Never `queueWrite` / `queueDelete` a child transaction. `sync.js` guards
  `transactions` writes/deletes by skipping any record with a `distributionId`,
  and the uploader filters them out — keep those guards.
- On edit/delete of a distribution, delete its children **locally only**.
- `ensureDistributionChildren()` (non-destructive; runs every app open) and
  `regenerateAllDistributionChildren()` (post-sync) rebuild missing children;
  the latter also rebuilds any set without exactly one child per day. Always go
  through `rebuildDistributionChildren(id)` (atomic).
  The post-sync rebuild is **incremental**: it stores a signature of each
  distribution's child-affecting fields in localStorage (`pl.distChildSigs`) and
  only rebuilds distributions whose signature changed or whose children are
  missing, plus deletes orphaned children. If `generateDistributionChildren`
  starts reading a new field, add it to `distSig`.

## Sync model (`js/sync.js`)
- Local-first: writes go to Dexie immediately, then `queueWrite`/`queueDelete`
  fire-and-forget to Firestore; failures queue in `syncQueue` for retry.
- Deletes are **tombstones** (`{_deleted:true}`), pulled and applied on other
  devices. `pullFromFirestore` is incremental via a `lastSyncAt` watermark that
  only advances if every table pulls cleanly; `downloadAllFromCloud` is a full
  restore.
- `autoSync()` (app.js) runs `syncChanges()` whenever the app is returned to, at
  most once a minute, and waits while anything is being edited (`isEditing()`).
  The pull looks back 5 minutes before the watermark (clock differences) and only
  counts records that really changed. A Firestore answer with
  `metadata.fromCache` means offline: never advance the watermark on it.
- Rarely needed tools (diagnostics, full re-download / re-upload, restore) live in
  Settings → Backup & repair (`renderBackupRepair`).
- Firestore has a free-tier daily write quota. Uploads resume from a saved cursor
  and upload smallest/most-precious tables first (`transactions` last). Don't
  restructure this without keeping the resume behaviour.
- Any new table must be added to **both** `TABLES` and `UPLOAD_ORDER`.

## Bank import (Open Banking) — read docs/bank-import.md
Lloyds credit card and Nationwide current account transactions are pulled via
TrueLayer by a GitHub Actions job, scheduled at 7am/1pm/6pm UK by a Cloudflare
Worker, queued in Firestore (`users/<uid>/importQueue`) and reviewed in the app
(Balance-page stack, Settings → Bank transactions). Each bank's consent expires
every ~90 days and must be renewed via the **Bank connect** workflow.
`docs/bank-import.md` has the full architecture, secrets (names only), renewal
steps, how to add a bank, the de-duplication/auto-skip rules, troubleshooting
and how to rebuild it from scratch. Never commit tokens, keys or transaction data.

## Mortgage free / equity — read docs/mortgage-and-equity.md
Projection lines (planned vs current pace) and Rich's equity-stake formula.

## Making changes / release checklist
Push directly to `main`; GitHub Pages auto-deploys. On **every** push, without
exception:
1. **Bump the SW cache version** in `sw.js` (`pocket-ledger-vN` → `vN+1`). The
   cache-first SW won't serve new code until the cache name changes.
2. **Update the settings footer** in `js/app.js` — the line
   `App updated: <D Mon YYYY> at <HH:MM> BST/GMT (vN)`. Use **UK time**
   (`TZ='Europe/London' date '+%-d %b %Y at %H:%M %Z'`) and match the new vN.
3. Syntax-check before pushing: `node --check js/app.js` (and any other edited
   JS). Prefer targeted find-and-replace over large rewrites.
   For anything touching bank import, distributions, Bank of Gilulu or
   rendering, run `tests/run.sh` (and `tests/run.sh bench` for performance
   work) and check every report has `"errors": []`. Add a test for new
   behaviour where practical — synthetic data only.
4. For category/data changes that must reach existing installs, add a
   `runDataMigrations()` step gated on the `dataVersion` setting (seeds only run
   on a fresh install). New Dexie object stores need a new `db.version(N)`.

## Performance rules (learned the hard way — see v113)
The real database holds tens of thousands of transactions; test against
`tests/bench.mjs` (~20k) rather than a near-empty install.
- **Never scan `db.transactions` in full** (`toArray()`/`filter()` on the whole
  table) on a hot path or inside a loop. Use an index: `where('date')`,
  `where('distributionId')`, `where('bankFingerprint').above('')` (imported
  rows only), `orderBy(<index>).uniqueKeys()`. A v111 full scan per queued bank
  item made Bank transactions take ~100 s.
- One range query bucketed in memory beats N sequential per-month queries.
- `renderView` is race-safe: each render has a sequence number, a stale render
  can't overwrite a newer view, the spinner only shows after 150 ms, and it
  dispatches `pl:rendered` (detail = view) when done. Keep that when editing it.
- Dexie's `.filter()` walks a cursor row by row. For a range, read it with
  `.toArray()` and filter the array. Use `calcRollingBalances(dates)` for several
  balances at once (one read) instead of looping `calcRollingBalance`.
- `fetchReviewable()` (bankimport.js) de-duplicates concurrent calls — the
  Balance stack and Bank transactions page share one Firestore read.
- Bank of Gilulu balances come from `bgSeries(txs, ratePeriods, toDate)` — one
  daily pass returning `valueAt(date)`; don't call `bgCompoundedTotal` per row /
  per chart point.

## Smaller features worth knowing about
- **Amount pad combine modes** (net-wealth snapshots): add several values
  (e.g. multiple credit cards) or subtract one (a mortgage payment not yet
  taken) before saving.
- **Money friends owe**: entries can be undone, logged as income when repaid, or
  let go (treated as an extra cost, or as already counted).
- **Mortgage free chart**: pinch-to-zoom (`enablePinchZoom`), planned vs
  current-pace lines — details in `docs/mortgage-and-equity.md`.

## PWA update propagation (mobile vs desktop)
The SW serves same-origin app files network-first (so an online device gets the
latest code), but a new SW still has to install and take over: it caches the new files, and
`skipWaiting()` + `clients.claim()` take over — but an already-open page keeps
running old code until a reload after the new worker is in control. Desktop
reloads naturally; an installed mobile PWA resumes frozen and rarely re-checks,
so it can lag. `index.html` handles this: it calls `reg.update()` on focus /
visibility change, and auto-reloads once on `controllerchange` (guarded against
loops and first-install). Keep this logic. Note: a phone stuck on an *older*
version can't benefit from a newer fix until it's manually force-relaunched once
(fully close from the app switcher and reopen, twice if needed).

## Security / privacy
- This app holds **real personal financial data**. Treat it as private.
- **Never commit or push** files containing personal financial data, e.g.
  `finance/migrate/migration-data.json`, `finance/migrate/extra-income-patch.json`,
  or any similar exported dataset / Firebase credential / service-account key.
- Firebase web config in `js/firebase.js` is a public client config (fine to
  ship); real access is gated by Firebase Auth + security rules.

## Conventions
- Money via `fmt()` / `bgFmt()`; dates via the `utils.js` helpers and ISO
  `YYYY-MM-DD` strings throughout. `today()` is the single source of "now".
- UK English in UI text. Currency is GBP (£).
- Keep commit messages descriptive and prefixed with the version, e.g.
  `v58: <summary>`.
