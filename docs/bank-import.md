# Bank import (Open Banking → Pocket Ledger)

How card and current-account transactions get from the bank into the app
automatically, how to renew or rebuild it, and the rules it applies. Written so
a new Claude chat (or a human) can maintain or replicate it without the original
conversation.

> **No secrets live in this repo.** Every key, token and ID mentioned below is
> stored in GitHub Actions secrets, Cloudflare Worker settings, the TrueLayer
> console or the user's private Firestore. Never commit any of them, and never
> commit exported transaction data.

---

## 1. The big picture

```
Bank (Lloyds card, Nationwide current a/c)
   │  Open Banking, read-only, via TrueLayer (one consent per bank, ~90 days)
   ▼
GitHub Actions "Bank sync" workflow  ── bank-sync/sync.mjs (Node, server-side)
   │  writes raw rows to Firestore: users/<uid>/importQueue/<id>  (status 'pending')
   ▼
The app (js/bankimport.js + review UI in js/app.js)
   │  cleans names, picks categories, de-duplicates, auto-skips known money,
   │  auto-accepts known merchants, shows the rest for review
   ▼
Normal Dexie `transactions` (synced to Firestore like any other transaction)
```

Who triggers a sync:

| Trigger | How |
|---|---|
| Scheduled — **7am, 1pm, 6pm UK time** | Cloudflare Worker cron (`bank-sync/worker/worker.js`) calls GitHub's `workflow_dispatch` for `bank-sync.yml` |
| ⚡ button in the app (Balance page / Bank transactions screen) | App sends the user's Firebase ID token to the same Worker, which verifies it and triggers the workflow |
| Manually | GitHub → Actions → **Bank sync** → Run workflow |

GitHub's own `schedule:` trigger is deliberately **not** used: GitHub delayed
scheduled runs by 5–7 hours. Cloudflare cron fires on time.

**Open Banking limit:** roughly **4 unattended pulls per day per account**.
Three scheduled slots leave about one ⚡ tap a day. Limits are per account, so
adding a bank doesn't eat into another bank's allowance.

---

## 2. Components and where they live

| Piece | Location | Notes |
|---|---|---|
| Consent exchange | `bank-sync/connect.mjs` | Swaps a one-time TrueLayer `code` for a refresh token; stores it in `users/<uid>/meta/<doc>` |
| Sync job | `bank-sync/sync.mjs` | Loops over every connected bank; pulls cards **and** accounts, booked **and** pending |
| Shared helpers + bank list | `bank-sync/lib.mjs` | `CONNECTIONS` registry, TrueLayer endpoints, Firestore admin init |
| Workflows | `.github/workflows/bank-connect.yml`, `bank-sync.yml` | Both `workflow_dispatch` only |
| Secure trigger | `bank-sync/worker/worker.js` | Cloudflare Worker: verifies Firebase login, holds the GitHub token, runs the cron |
| App logic | `js/bankimport.js` | Rules, dedupe, auto-skip, confirm/ignore, Firestore queue IO |
| App UI | `js/app.js` | Balance-page review stack (`populateBalanceReviewStack`), review sheet (`openBankReviewSheet`), Settings → **Bank transactions** screen (`renderBankImport`), shared card UI (`bankReviewCardHTML`, `wireBankReviewCards`) |

### Firestore layout (per user)

- `users/<uid>/meta/bankConnection` — **Lloyds** connection (original name, kept for compatibility)
- `users/<uid>/meta/bankConnection_nationwide` — **Nationwide** connection
  - fields: `refreshToken`, `label`, `bank`, `connectedAt`, `importCutoffDate`,
    `lastSyncAt`, `needsReconsent`, `lastError`
- `users/<uid>/importQueue/<id>` — one row per bank transaction
  - id = bank transaction id (Nationwide ids prefixed `nw_`; pending rows prefixed `p_`)
  - fields: `date`, `amount`, `description`, `merchant`, `bankType` (DEBIT/CREDIT),
    `bankCategory` (PURCHASE, TRANSFER, DIRECT_DEBIT…), `bankStatus` (booked/pending),
    `fingerprint`, `connection`, `accountKind` (`card`/`account`), `accountLabel`,
    `status` (**review** status: `pending` → `imported` / `ignored`), `autoSkip` (reason, if auto-skipped)

### Secrets / settings (names only — values are never in the repo)

GitHub → repo **Settings → Secrets and variables → Actions**:

| Secret | What |
|---|---|
| `TL_CLIENT_ID` | TrueLayer **Live** client ID |
| `TL_CLIENT_SECRET` | TrueLayer **Live** client secret |
| `FIREBASE_SERVICE_ACCOUNT` | Full JSON of a Firebase service-account key (Firebase console → Project settings → Service accounts → Generate new private key) |
| `FIREBASE_UID` | The user's Firebase Auth UID (Firebase console → Authentication → Users) |

Cloudflare Worker `pocket-ledger-pull` → **Settings → Variables and Secrets**:

| Name | What |
|---|---|
| `GITHUB_TOKEN` (secret) | Fine-grained PAT: **this repo only**, permission **Actions: Read and write** |
| `ALLOWED_EMAIL` | The Google account the app signs in with (only this user can trigger pulls) |
| `FIREBASE_PROJECT_ID` | `pocket-budget-d42a7` |
| `GITHUB_REPO` | `DavidGilani/pocket-budget` |
| `ALLOWED_ORIGIN` | The app's origin, e.g. `https://davidgilani.github.io` |
| `SYNC_HOURS_UK` (optional) | Scheduled UK hours, default `7,13,18` |

Cloudflare Worker **Settings → Triggers → Cron Triggers**: `0 6,7,12,13,17,18 * * *`

App settings (Dexie `settings`, synced): `bankPullUrl` (the Worker URL, entered on
the Bank transactions screen), `bankAutoAccept` (auto-accept toggle).

---

## 3. Renewing a bank (every ~90 days)

UK Open Banking consents expire after about 90 days. When one does, the sync
fails with `invalid_grant` (or 401/403), the sync job sets `needsReconsent` on
that bank's meta doc, and the app shows an orange **"<bank> connection expired"**
notice on the Balance page and the Bank transactions screen.

1. **Get the Live client ID:** TrueLayer console (console.truelayer.com) → toggle
   **Live** (top right) → **Settings** → copy the client ID (not the secret).
2. **Open the consent link** (replace `YOUR_LIVE_CLIENT_ID`):
   ```
   https://auth.truelayer.com/?response_type=code&client_id=YOUR_LIVE_CLIENT_ID&scope=info%20accounts%20balance%20cards%20transactions%20offline_access&redirect_uri=https://console.truelayer.com/redirect-page&providers=uk-ob-all%20uk-oauth-all
   ```
3. Pick the bank (Lloyds → the **credit card**; Nationwide → the **current
   account**), log in on the bank's own page, approve read-only access.
4. You land on `https://console.truelayer.com/redirect-page?code=…`. Copy the value
   after `code=` (up to any `&`). **It expires within minutes.**
5. GitHub → **Actions → Bank connect → Run workflow**: choose the **bank**
   (`lloyds` / `nationwide`), paste the code, run. Green tick = done.
6. Tap ⚡ in the app (or run **Bank sync**) to confirm; "Last checked" on the Bank
   transactions screen shows a time per bank.

If step 5 fails, the code expired — repeat from step 2 and run it immediately.
Reconnecting keeps the bank's original `importCutoffDate`.

---

## 4. Adding another bank

1. Add an entry to `CONNECTIONS` in `bank-sync/lib.mjs`:
   ```js
   barclays: { doc: 'bankConnection_barclays', label: 'Barclays current account', idPrefix: 'bc_' },
   ```
   The `idPrefix` must be unique so queue ids can't collide.
2. Add the key to the `bank` choice `options` in `.github/workflows/bank-connect.yml`.
3. Release (see §8), then follow §3 choosing the new bank. Its go-live cutoff is the
   day of first connection, so older transactions aren't imported.

Nothing else needs changing: `sync.mjs` loops over `CONNECTIONS`; the app reads
every `meta/bankConnection*` doc (`getBankMeta`). If it's a **current account**,
the auto-skip rules (§6) apply automatically because rows have `accountKind: 'account'`.

---

## 5. Rebuilding from scratch (replicating in another app)

1. **TrueLayer:** create an account at console.truelayer.com. Use **Sandbox**
   first (mock bank: provider `uk-cs-mock`, login `john` / `doe`; auth host
   `auth.truelayer-sandbox.com`, API host `api.truelayer-sandbox.com`), then
   **Live**. In each environment: enable the **Data API** product, register the
   redirect URI `https://console.truelayer.com/redirect-page`, generate a client
   secret (shown once). *GoCardless Bank Account Data (Nordigen) was the first
   choice but closed to new sign-ups.*
2. **Firebase** (free Spark plan is enough — no Cloud Functions are used):
   generate a service-account key; note the user's UID.
3. **GitHub secrets** as in §2. Copy `bank-sync/` and both workflows.
4. **Cloudflare Worker** (free): Workers & Pages → Create → *Start with Hello
   World* (not "connect to GitHub") → paste `bank-sync/worker/worker.js` → set the
   variables/secret in §2 → add the cron trigger. Paste the Worker URL into the
   app's Bank transactions screen ("Instant pull endpoint").
5. Connect each bank (§3). Set the **Import spend from** date on the Bank
   transactions screen to the go-live day so nothing already logged by hand is
   duplicated.

Why this shape: a static PWA can't hold secrets, and free Firebase can't call
external APIs, so the bank calls run in GitHub Actions and the only "server" is a
free Cloudflare Worker that verifies the user's Firebase ID token (RS256 against
Google's public keys, checks `aud`/`iss`/`exp`/email) before triggering GitHub.

---

## 6. The rules the app applies (js/bankimport.js)

**Names & categories** — `proposeForItem()`:
- `normaliseDescriptor()` strips Lloyds/Nationwide noise (URLs, digits, `GB`, `LTD`…).
- Learned rules (from the user's confirms, table `merchantRules`) win over
  `SEED_RULES` (Tesco, Amazon, TfL, Uber…). Amount rules: TfL **£1.85 or £1.75 =
  "Bus"**, any other TfL amount = "Tube".
- `promptDetail` merchants (Amazon, PayPal, Apple…) always go to review.
- Only **costs** teach rules (learning from a refund would mis-file future purchases).
- "Always ignore" asks for a scope: **only payments of about this amount**
  (±10%, stored as its own `merchantRules` row with `ignore: true, amount,
  tolerancePct` — e.g. Rich's monthly bills payment, while his other payments
  still come through as income) or **every payment** from that merchant
  (`ignore: true`, no amount). Rules are listed under "Ignored merchants" on the
  Bank transactions screen, where they can be removed or limited to an amount
  (`ignoreRuleMatches`, `addIgnoreRule`, `removeIgnoreRule`).

**Cost or income** — `deriveIsDebit()`: the bank's `transaction_type` is
authoritative (DEBIT = cost, CREDIT = refund/income); amount sign only if missing.
The review card also has a Cost/Income toggle.

**Spend date** — `spendDateFor()`: TfL's overnight "TFL TRAVEL CH" charge is moved
back one day to the day of travel. Reviewers can change any date on the card.

**Duplicates** — `confirmImport()` / `findPendingTwin()` / server `bookedTwinNear()`:
- Same bank id already imported → skip.
- A **booked** row whose pending twin (same amount, pending dated up to **7 days
  before**, 1 day slack) was already imported → upgrade that record in place,
  keeping the earlier (spend) date, category and note. Never shown.
  Matching uses the **bank's** date (`bankDate`, stored on every import), not the
  transaction's `date`, because the user may move a transaction (e.g. into last
  month). If they did, their date is kept. Older imports without `bankDate` fall
  back to their `createdAt` date.
- A **pending** row is a new spend unless it's the same merchant, amount and day
  already logged (a re-fetch). A second pending charge for an identical amount on
  another day is a genuine second spend.
- Limitation: charges whose amount changes on settling (fuel pre-auths, tips)
  can't be matched.

**Auto-skip (current accounts only)** — `knownMoneyReason()`, applied in
`fetchReviewable()`; rows are marked `ignored` with an `autoSkip` reason and listed
on the Bank transactions screen for 2 weeks:
- `bankCategory` TRANSFER (own accounts); credit-card repayments (description
  contains "Lloyds" / "credit card" / "card payment");
- active **recurring expenses** (exact amount; shared items also at full amount)
  and **recurring income** (±2%);
- **mortgage overpayments** (your share, ±7 days) and **logged transfers** (±3 days).

**Auto-accept** (toggle on the Bank transactions screen): high-confidence, no
detail needed, not a possible manual duplicate → added automatically.

**Go-live cutoff**: each bank's `importCutoffDate` (set at first connect); the app
also has an editable "Import spend from" date.

**Review UI behaviour worth knowing**: Confirm/Ignore don't wait for Firestore's
server acknowledgement (that stalled on mobile) — rows are tracked locally as
actioned; unsaved edits on cards survive list refreshes (`reviewEdits`).

---

## 7. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Bank sync run failed, log says `invalid_grant` | Consent expired → §3 |
| ⚡ says "No pull endpoint set" | Paste the Worker URL on the Bank transactions screen |
| ⚡ says "not allowed" / 401 | Worker `ALLOWED_EMAIL` doesn't match the app's Google login, or `FIREBASE_PROJECT_ID` wrong |
| ⚡ says "github 401/403/404" | Worker `GITHUB_TOKEN` expired or lacks Actions write, or `GITHUB_REPO` wrong |
| No scheduled runs | Worker cron trigger missing, or old worker code without `scheduled()` deployed |
| A duplicate came through | Check §6 duplicate rules; amount changed on settling? Delete the extra by hand |
| Something was wrongly auto-skipped | It's in the "skipped automatically" list; add it by hand. Consider tightening `knownMoneyReason()` |

Check runs: `gh api "repos/DavidGilani/pocket-budget/actions/workflows/bank-sync.yml/runs?per_page=5"`
and a job log via `gh api repos/<owner>/<repo>/actions/jobs/<job_id>/logs`. The
sync logs counts only, never transaction contents.

---

## 8. Releasing changes

App files (`js/`, `css/`, `index.html`) follow the release checklist in
`CLAUDE.md` (bump `sw.js` cache version + settings footer every push).
`bank-sync/` and workflow changes take effect on the next run — no app release
needed. **Worker changes must be pasted into the Cloudflare dashboard and
deployed by hand**; the copy in this repo is the source of truth.

Changes have been verified with a headless-Chromium harness (Playwright) that
serves the app locally, stubs the Firebase SDK modules with an in-memory
Firestore, and serves Dexie/Chart.js from npm (CDNs may be blocked in sandboxes). It lives in `tests/` — run `tests/run.sh`; `nw-test`, `ignore-test`,
`moved-test` and `known-money-unit` cover this pipeline (see `tests/README.md`).
