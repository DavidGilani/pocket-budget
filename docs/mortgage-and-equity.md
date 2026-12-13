# Mortgage free page — projections and Rich's equity

All of this is computed in `computeMortgageProjection()` and drawn by
`renderMortgageFree()` / `drawMortgageChart()` in `js/app.js`.

## Inputs

- **Mortgage account** (`accounts`, type `mortgage`) and its latest
  **net-wealth snapshot** (balance stored negative) — the "anchor" balance.
- **Rate record** (`accountRates` for the mortgage): `rate` (e.g. 3.91%) and
  `monthlyPayment` (standard payment, e.g. £1,073.17).
- **Logged overpayments** (`mortgageOverpayments`: `date`, `myAmount`,
  `richAmount`). Overpayments dated after the anchor snapshot are subtracted to
  estimate today's balance. Logging one also records David's share as an
  `accountTransfers` row (current account → mortgage).
- Settings: `mortgageMyOverpayment`, `mortgageRichOverpayment` (planned monthly
  overpayments), and the equity settings below.

## Projections (chart lines)

`amortiseMortgage(principal, rate, standard, overpay)` runs month by month.

| Line | Monthly payment assumed |
|---|---|
| **Planned mortgage free** (green) | standard + planned overpayments (both settings) |
| **Current pace** (blue) | standard + *average monthly overpayment actually logged* since the pace start (`mtgBaselineDate`, default 26 Jul 2026) |
| **Standard only** (red dashed) | standard payment only |
| **Actual** (orange dots) | net-wealth snapshots since Jun 2021 |

The chart supports pinch-zoom / pan / double-tap reset (`enablePinchZoom()`).

## Rich's equity stake

Agreed method (frozen baseline + principal-based split since):

- **Banked baseline** (settings): `mtgBaselineDate`, `mtgBaselineEquityPct`
  (e.g. 11.4036% as of 31/07/2026 — 6.4036% from contributions since Sep 2022
  plus 5% staircasing), `mtgBaselineBalance` (owed at baseline, e.g.
  £183,025.17), `mtgOriginalValue` (£450,000), `mtgStdSplitRich` (Rich's % of the
  regular payment), `mtgValuation` (current valuation, editable on the page).
- Since the baseline:
  - `P` = principal actually paid down = baseline balance − latest snapshot balance
    (0 until a snapshot newer than the baseline exists)
  - `B` / `D` = Rich's / David's logged overpayments (100% principal)
  - regular-payment principal = `P − B − D`, split by `mtgStdSplitRich`
  - **Rich's principal = B + (P − B − D) × split** (if B + D > P, the paydown is
    split between B and D in proportion)
- **Rich's total equity % = baseline % + Rich's principal ÷ original value**
- **Rich owns £ = valuation × total equity %**

Overpayments therefore count in full; regular payments count only for their
principal share. Total equity created is unaffected by the split.
