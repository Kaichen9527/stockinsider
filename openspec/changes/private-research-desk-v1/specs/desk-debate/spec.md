## ADDED Requirements

### Requirement: Run the Multi-Role Debate Only On Request
The system SHALL run the multi-role debate only when the owner triggers it, SHALL limit a run to at most 12 stocks from the final shortlist, and SHALL NOT start a debate from the scheduled daily run.

#### Scenario: Scheduled run
- **WHEN** the daily post-close run executes
- **THEN** no AI command-line tool is invoked

#### Scenario: Manual run with more than twelve candidates
- **WHEN** the owner triggers a debate and the shortlist has more than 12 stocks
- **THEN** the system debates the 12 highest-ranked and lists the rest as not debated

### Requirement: Debate With Bull, Bear and Risk Roles
The system SHALL, for each stock, obtain a bull case, a bear case and a risk-manager verdict from the configured subscription command-line tools, each grounded only in the stock's report inputs.

#### Scenario: Verdict produced
- **WHEN** the three calls complete for a stock
- **THEN** the system stores the three texts and a verdict of `keep`, `downgrade` or `veto`

#### Scenario: Debate cannot add a stock
- **WHEN** the debate favours a stock that did not pass the funnel gates
- **THEN** the stock remains excluded

### Requirement: Record Date, Input Fingerprint and Per-Model Usage
The system SHALL record for every debate the run date, a fingerprint of the inputs, and the usage consumed by each model (requests and tokens where reported), and the report page SHALL show the last debate date and usage for each stock.

#### Scenario: Debate completed
- **WHEN** a debate run finishes
- **THEN** the run record lists date, input fingerprint, model names and per-model usage

#### Scenario: Inputs changed after the debate
- **WHEN** a stock's report inputs differ from the recorded fingerprint
- **THEN** the page shows "inputs changed since last debate" and does not re-run automatically

### Requirement: Stop at the Owner's Usage Cap
The system SHALL stop a debate run when the configured per-run request cap is reached and SHALL report which stocks were not debated.

#### Scenario: Cap reached
- **WHEN** the per-run request cap is reached before all stocks are debated
- **THEN** the run stops and the remaining stocks are listed as not debated
