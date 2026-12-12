# Forward EPS qualification (STOCK-527)

A stock reaches the Top 10 only on a **verifiable forward EPS**. Three classes:

| Class | What it is | Qualifies? |
|---|---|---|
| 1 `sourced` | Dated, cited, forward annual EPS from 定錨, a broker summary or the owner worksheet (`sources/estimates.json`, 定錨 article extractions) | yes |
| 2 `system` | The system's next-four-quarter EPS, recomputed from reported quarterly facts **published on or before the trading date** and stated assumptions (`valuation/system-eps.ts`, reusing `forward-earnings-bridge.ts`) | yes |
| 3 | Only a historical / trailing EPS (close ÷ official P/E), or inputs too thin for 1 or 2 | no — `valuation: null`, listed on the watch list as 待補前瞻 EPS with the reason |

Classes 1 and 2 face the same gates: base-case upside ≥ 15 % (unrounded) and the original timing conditions. If both exist, the source EPS is the base case and the system EPS is shown beside it.

## Output per stock

Forward P/E (= latest close ÷ forecast EPS; bear / base / bull), EPS period, date, source, the three scenario targets, and the technical / chips sub-scores. A system value is labelled **系統估算** with: the formula (`預估歸屬普通股淨利 ÷ 稀釋加權股數 = EPS`), the cutoff date, facts used / excluded after the cutoff, the assumptions (revenue growth, margins, expense ratio, below-operating residual, share change) and a SHA-256 fingerprint of the used facts.

## Class 3 reasons (`nullReason`)

| Reason | Meaning |
|---|---|
| `historical_eps_only` | A trailing EPS exists; no sourced or system forward EPS |
| `system_eps_insufficient` | Facts exist but not eight adjacent quarters were public by the cutoff, or the bridge's consistency checks failed (`systemGap.detail` lists what) |
| `system_eps_stale` | Latest reported quarter ended > `valuation.systemEpsMaxLatestQuarterAgeDays` (200) days before the cutoff |
| `non_positive_eps` / `no_eps_estimate` / `insufficient_pe_history` / `no_latest_close` | unchanged |

`trailing_eps_unstable` / `trailing_eps_unverified` are no longer produced (the trailing EPS cannot qualify at all); old reports containing them still render.

## Facts file

`DESK_DATA_DIR/financials/facts/<symbol>.json` — a JSON array of `ReportedFinancialFact` (see `web/src/lib/forward-earnings-bridge.ts`): `factId`, `factKey` (`quarterly_revenue`, `quarterly_gross_profit`, `quarterly_operating_income`, `quarterly_net_income_attributable_to_common`, `diluted_weighted_average_shares`, `quarterly_diluted_eps`, optional pretax / tax / minority keys), `periodStart` (quarter start), `periodEnd`, `value`, and **`filingPublishedAt`** (required: a fact without it is treated as unknown-when-public and ignored). Malformed rows are reported in the valuation document's `inputErrors`, never guessed.

Cutoff rule: `filingPublishedAt` date ≤ trading date **and** `periodEnd` ≤ trading date. Facts filed later (new quarters, restatements) cannot change an earlier day's ranking; re-running a past date reproduces its estimate and fingerprint.

## Not in this card

Nothing yet writes `financials/facts/*.json` from MOPS; until that ingest exists, class 2 is empty in production and only class 1 qualifies (the facts reader and the whole path are exercised by the tests with synthetic quarters).
