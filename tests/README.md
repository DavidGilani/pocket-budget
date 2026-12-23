# Pocket Ledger test harness

Headless-Chromium (Playwright) tests that load the real app from a local web
server, with **stubbed Firebase** (an in-memory Firestore in `window.__fsStore`,
signed-in user `u1`) and **local copies of Dexie / Chart.js** (CDNs are often
blocked in sandboxes). All data here is **synthetic** — never put real
transactions, names or account details in these files (this folder is public
via GitHub Pages).

## Run

```bash
tests/run.sh          # syntax check + unit checks + browser regression tests (~1 min)
tests/run.sh bench    # …plus the performance benchmark (~5 min)
```

`run.sh` installs `dexie@3.2.4` + `chart.js@4.4.0` into `tests/.deps/` on first
run, links a global Playwright into `tests/node_modules/` (both git-ignored),
starts `python3 -m http.server` on port 8765 (override with `PORT=`), and runs
each script. Each browser test prints a JSON report; **`"errors": []` must be
empty** (it collects uncaught page errors) and the values should match below.

| Script | What it checks | Expected |
|---|---|---|
| `known-money-unit.mjs` | `knownMoneyReason` auto-skip rules (bankimport.js) | card repayment / transfers / recurring / overpayment → a reason; one-off spend, friend payment, credit-card item → `REVIEW` |
| `bg-series-unit.mjs` | Bank of Gilulu `bgSeries` vs the original day-by-day interest loop | `max difference £ 0` |
| `nw-test.mjs` | Nationwide + Lloyds queue, auto-skip of known money, expired-consent banner | 2 review cards (Tesco, John Lewis); 2 auto-skips; banner only when `expired: true` |
| `ignore-test.mjs` | "Always ignore" amount-limited rules (±10%), Ignored merchants list | £905 "bills" auto-ignored next month, £45/£120 payments still reviewable as income |
| `moved-test.mjs` | Pending charge moved to an earlier date, then booked | Keeps the moved date, 1 copy only (`bankDate` reconcile) |
| `taxexp-test.mjs` | Business expenses: JSON import, monthly pro-rating, business-use %, missing £ amount, duplicate-safe re-import | 3 rows, total £220.00, still 3 after re-import (updated, not duplicated), Tax returns row shows "(3, 1 to check) £220.00" |
| `entry-test.mjs` | ✓ closes an editor first time (stacked listeners, cloud never answering, repeat taps), list refresh after an edit, day "+" date, daily entries self-heal, late search, backup covers every table | Every value checks itself; `errors` must be empty |
| `deals-test.mjs` | Deals planner: import (and re-import), look/end months, account rates merged and superseded ones skipped, yearly renewals roll on, Balance reminder and hiding it | Every value checks itself; `errors` must be empty |
| `autosync-test.mjs` | Returning to the app fetches changes and redraws; once a minute at most; waits for an open sheet; no connection doesn't skip changes; fast device clock; Settings options and Backup & repair page | Every value checks itself; `errors` must be empty |
| `bench.mjs` | Seeds ~20k transactions, 300 big expenses, BoG, import queue; times cold start + every view at 4× CPU throttle | See baseline below; `txCountAfter` must equal the seeded count (no loss/duplication) |

### Performance baseline (v113, 4× CPU throttle, ~20k transactions)
Cold start → Balance ≈ 1.1 s · second open ≈ 0.5 s · any view switch < 1 s
(bank import ≈ 0.8–1 s, Bank of Gilulu ≈ 0.5 s, Analysis ≈ 0.6–0.9 s) ·
review stack ≈ 0.3–1.4 s. Before v113 bank import took ~100 s and the review
stack ~60 s (full-table scans), so a big jump here means a regression.

## Writing a new test
Copy `moved-test.mjs` as a template: seed Firestore via `ctx.addInitScript`
(`window.__fsStore = new Map(Object.entries(seed))`), seed Dexie with
`new Dexie('PocketLedger').open()` inside `page.evaluate`, drive the UI with
`window.app.navigate(view)` and selectors, and wait on the
`pl:rendered` DOM event (`detail` = view name) that `renderView` dispatches when
a view has finished rendering.
