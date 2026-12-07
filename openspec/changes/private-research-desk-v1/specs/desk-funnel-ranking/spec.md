## ADDED Requirements

### Requirement: Assemble the Funnel Into One Daily Report
The system SHALL run market exposure, launched scan, source intake, valuation and timing in order and SHALL write `report.json` and `report.md` for the trading day, containing the exposure call, the Top 10, the watchlist, the momentum-only list, the cheap-value list and source-health lines.

#### Scenario: Normal run
- **WHEN** `npm run desk -- run` is executed for the latest trading day
- **THEN** both report files are written under the private data directory with the trading date, policy version and input dates

#### Scenario: Fewer than ten qualify
- **WHEN** fewer than ten stocks pass all gates
- **THEN** the report lists only those that pass and states how many were excluded at each gate

### Requirement: Rank Deterministically
The system SHALL order Top 10 members by timing score, then base-case upside, then symbol, and SHALL keep a daily snapshot with the reason for every entry and exit.

#### Scenario: Tie on timing score
- **WHEN** two stocks have equal timing scores
- **THEN** the higher base-case upside ranks first, and equal upside falls back to symbol order

#### Scenario: Stock leaves the list
- **WHEN** a previous Top 10 member no longer qualifies
- **THEN** the snapshot records the exit date and the failed gate

### Requirement: Keep Thresholds in One Policy File
The system SHALL read every funnel threshold from a single policy file and SHALL record the policy version in each report.

#### Scenario: Owner changes the upside gate
- **WHEN** the base-case upside gate in the policy file is changed from 15% to 20%
- **THEN** the next report applies 20% and records the new policy version

### Requirement: Separate Cheap-Value Candidates
The system SHALL publish cheap-value candidates in their own list, selected by P/E at or below the stock's five-year 25th percentile and at or below 0.7 times the market median, positive trailing-four-quarter EPS, non-negative three-month revenue growth and the liquidity gate, without requiring the launched condition.

#### Scenario: Cheap stock that has not launched
- **WHEN** a stock meets the cheap-value criteria but has not launched
- **THEN** it appears in the cheap-value list and not in the Top 10
