## ADDED Requirements

### Requirement: Produce a Three-Level Market Exposure Call
The system SHALL classify the Taiwan market as `normal`, `reduced` or `cash` for each trading day, using index trend, market breadth, foreign net flow, margin balance change, foreign futures open interest, overseas indices and market P/E percentile, and SHALL show every factor's reading and date.

#### Scenario: All core factors available
- **WHEN** TAIEX and TPEx price history, breadth and foreign flow for the latest trading day are present
- **THEN** the system outputs one of the three levels together with each factor's value, date and contribution

#### Scenario: Both indices below the 60-day average and breadth under 35%
- **WHEN** TAIEX and TPEx closes are below their 60-day averages and breadth above the 20-day average is below 35%
- **THEN** the system outputs `cash`

#### Scenario: Optional factor missing
- **WHEN** margin, futures open interest, overseas indices or P/E percentile is unavailable
- **THEN** the system still outputs a level, marks the missing factor as a gap and lowers the stated confidence

#### Scenario: Foreign flow missing
- **WHEN** foreign net flow is unavailable but both index histories and breadth are present
- **THEN** the system still outputs a level, marks the gap and lowers the stated confidence more than for an optional factor

#### Scenario: Core price data missing
- **WHEN** index price history for the latest trading day is unavailable
- **THEN** the system outputs `unknown` and names the missing dataset

### Requirement: Show Exposure Without Hiding the Ranking
The system SHALL still compute and display the Top 10 when the exposure call is `cash`, accompanied by an explicit "no new positions" banner.

#### Scenario: Cash call with a computed Top 10
- **WHEN** the exposure call is `cash`
- **THEN** the report shows the banner and the Top 10 labelled "reference only"
