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

### Requirement: Keep Source Estimates Separate From Mechanical Estimates
The system SHALL store source-provided estimates (定錨 articles, broker summaries) as separate labelled rows carrying their EPS, P/E, publication date and citation, and SHALL prefer a source estimate over the mechanical estimate only when it carries a dated, cited EPS.

#### Scenario: 定錨 article with EPS and P/E
- **WHEN** an article provides a forward EPS and target P/E with a publication date
- **THEN** the system shows it as its own row beside the mechanical scenario and uses it as the base case

#### Scenario: Source estimate without citation
- **WHEN** a source states a target price but no EPS basis
- **THEN** the system shows it as an unverified note and does not use it as the base case

### Requirement: Gate Promotion on Base-Case Upside
The system SHALL promote a launched stock to the timing stage only when its base-case upside versus the latest close is at least 15%, and SHALL list stocks without a computable valuation as momentum-only and ineligible for the Top 10.

#### Scenario: Upside below the gate
- **WHEN** base-case upside is 8%
- **THEN** the stock is not promoted and appears with its upside and the gate value

#### Scenario: No valuation
- **WHEN** a launched stock has `valuation: null`
- **THEN** it appears in the momentum-only list with the missing input named
