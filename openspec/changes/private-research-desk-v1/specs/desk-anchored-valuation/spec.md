## ADDED Requirements

### Requirement: Compute Bear, Base and Bull Targets From Forward EPS and P/E
The system SHALL compute bear, base and bull target prices as scenario forward EPS multiplied by a scenario P/E, where scenario P/E is the 25th, 50th and 75th percentile of the stock's own historical P/E with at least 48 observations, and SHALL show the EPS source, the P/E band and its sample size.

#### Scenario: Complete inputs
- **WHEN** a forward EPS with a dated source and at least 48 historical P/E points exist
- **THEN** the system outputs three target prices, the upside of each versus the latest close, and the inputs used

#### Scenario: Non-positive EPS
- **WHEN** the forward EPS for any scenario is zero or negative
- **THEN** the system outputs `valuation: null` for that stock and does not fabricate a target

#### Scenario: Insufficient P/E history
- **WHEN** fewer than 48 historical P/E points exist
- **THEN** the system outputs `valuation: null` with reason `insufficient_pe_history`

#### Scenario: P/E observations are month-ends
- **WHEN** the P/E band is built
- **THEN** one observation is the official P/E on the last stored trading day of a calendar month within the policy window (default 60 months), so 48 observations means four years; daily prints inside a month are not extra observations, months with a blank P/E (trailing EPS ≤ 0) are counted and excluded, and the band's sample size and date range are shown

#### Scenario: EPS bases are kept apart
- **WHEN** an EPS is chosen for the scenarios
- **THEN** it is exactly one of a full fiscal year, the next four adjacent quarters, or (mechanical fallback) the trailing four quarters implied by the same day's official close and P/E; a single quarter, half year or year-to-date figure is never annualised, and an EPS derived from income uses a share count of the same period

#### Scenario: Trailing EPS that is not a fair forward proxy
- **WHEN** no usable source estimate exists and the trailing EPS changed by more than the policy limit (default ±50%) against the official print about 12 months earlier, or that earlier print is missing or blank
- **THEN** the system outputs `valuation: null` with reason `trailing_eps_unstable` or `trailing_eps_unverified`, names forward EPS as the missing input, and shows the change it measured

### Requirement: Keep Source Estimates Separate From Mechanical Estimates
The system SHALL store source-provided estimates (定錨 articles, broker summaries) as separate labelled rows carrying their EPS, P/E, publication date and citation, and SHALL prefer a source estimate over the mechanical estimate only when it carries a dated, cited EPS.

#### Scenario: 定錨 article with EPS and P/E
- **WHEN** an article provides a forward EPS and target P/E with a publication date
- **THEN** the system shows it as its own row beside the mechanical scenario and uses it as the base case

#### Scenario: Source estimate without citation
- **WHEN** a source states a target price but no EPS basis
- **THEN** the system shows it as an unverified note and does not use it as the base case

#### Scenario: Source estimate without a usable basis
- **WHEN** a source EPS lacks a publication date, a link and quote, an estimate (not reported) basis, a forward annual period, or is older than the policy age limit (default 180 days)
- **THEN** the system shows the row with the reason and uses the mechanical estimate instead

### Requirement: Gate Promotion on Base-Case Upside
The system SHALL promote a launched stock to the timing stage only when its base-case upside versus the latest close is at least 15%, and SHALL list stocks without a computable valuation as momentum-only and ineligible for the Top 10.

#### Scenario: Upside below the gate
- **WHEN** base-case upside is 8%
- **THEN** the stock is not promoted and appears with its upside and the gate value

#### Scenario: No valuation
- **WHEN** a launched stock has `valuation: null`
- **THEN** it appears in the momentum-only list with the missing input named

### Requirement: Qualify Only on a Verifiable Forward EPS
The system SHALL give a valuation to a stock only when its EPS is one of two verifiable forward kinds, and SHALL treat a stock with neither as having `valuation: null`. (Supersedes the trailing-EPS fallback and the stability guard above: a trailing EPS is a historical figure, never a forward one.)

1. **Sourced** — a dated, cited, forward annual EPS estimate from 定錨, a broker summary or the owner worksheet (the existing "usable source row" rules).
2. **System** — the system's own positive next-four-quarter EPS, built from reported quarterly facts that were published on or before the trading date plus the stated projection assumptions, so that anyone with the same facts and cutoff recomputes the same number.
3. **Neither** (only a historical / trailing EPS, or inputs that cannot support either kind) — `valuation: null`.

Both qualifying kinds SHALL pass the same gates as before: base-case upside versus the close of at least 15% and the original timing conditions. The unrounded upside is compared with the gate.

#### Scenario: Only a trailing EPS exists
- **WHEN** the only EPS is the exchange-implied trailing EPS (close / official P/E), whatever its stability
- **THEN** the system outputs `valuation: null` with reason `historical_eps_only`, shows the trailing EPS as a labelled historical reference, and names the missing input

#### Scenario: Reported facts cannot support a system estimate
- **WHEN** reported quarterly facts exist but fewer than eight adjacent quarters were published by the trading date, or the bridge's own consistency checks fail
- **THEN** the system outputs `valuation: null` with reason `system_eps_insufficient` and the list of what is missing

#### Scenario: Latest reported quarter too old
- **WHEN** the latest reported quarter ended more than the policy limit (default 200 days) before the trading date
- **THEN** the system outputs `valuation: null` with reason `system_eps_stale`; exactly the limit still qualifies

#### Scenario: Data published after the cutoff
- **WHEN** a fact has no publication date or was published after the trading date
- **THEN** the system ignores it, counts it as excluded after the cutoff, and the estimate is identical to one computed without it

#### Scenario: Both kinds present
- **WHEN** a usable source EPS and a system EPS both exist
- **THEN** the source EPS is the base case and the system EPS stays beside it as a labelled row

### Requirement: Show Forward P/E and Label System Estimates
The system SHALL output, for every valued stock, Forward P/E (latest close divided by forecast EPS) for the three scenarios, the EPS period, its date and source, the bear / base / bull targets and the technical and chips sub-scores. A system-computed value SHALL be labelled `系統估算` and SHALL print its formula, cutoff date, number of facts used and excluded after the cutoff, assumptions and a recompute fingerprint.

#### Scenario: Stock with a system estimate
- **WHEN** the base case is a system estimate
- **THEN** the report shows `系統估算`, the arithmetic (projected net income / diluted shares = EPS), Forward P/E = close / EPS, the period and the date of the last filing used

### Requirement: Watch Launched Stocks Without a Forward EPS
The system SHALL list a launched stock with `valuation: null` on the watch list with the reason and the missing input, and SHALL NOT admit it to the Top 10.

#### Scenario: Launched stock with only historical EPS
- **WHEN** a launched stock has only a historical EPS
- **THEN** the watch list shows it as "待補前瞻 EPS" with the reason `historical_eps_only` and what to supply
