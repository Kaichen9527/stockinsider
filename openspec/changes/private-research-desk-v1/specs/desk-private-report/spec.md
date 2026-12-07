## ADDED Requirements

### Requirement: Serve the Report Page Only on the Local Machine
The system SHALL serve `/desk` only when `DESK_PAGE_ENABLED=1` and the request host is loopback, and SHALL return 404 otherwise.

#### Scenario: Non-loopback request
- **WHEN** the page is requested through a non-loopback host
- **THEN** the response is 404 with no report content

### Requirement: Show Seven Tabs
The page SHALL provide tabs for market, Top 10, cheap value, watchlist, momentum-only, source activity, and debate with usage.

#### Scenario: Top 10 tab
- **WHEN** the owner opens the Top 10 tab
- **THEN** each stock shows launch trigger, valuation scenarios with their inputs, timing components, entry zone, stop, source mentions with dates, and the debate verdict with its date

#### Scenario: Missing data
- **WHEN** an input for a displayed stock is missing
- **THEN** the page names the gap and does not show an invented value

### Requirement: Schedule the Daily Run After the Close
The system SHALL provide a generated launchd definition that runs the daily report at 21:35 Asia/Taipei on trading days and SHALL skip non-trading days, and agents SHALL NOT install it.

#### Scenario: Holiday
- **WHEN** the scheduled time falls on a market holiday
- **THEN** the run exits without writing a new report

### Requirement: Track Outcomes of Listed Stocks
The system SHALL record 5, 20 and 60 trading-day returns and excess return versus the market for each Top 10 entry, and SHALL record which of +20% or −15% was reached first within 20 trading days, split by launch trigger type.

#### Scenario: Entry reaches +20% first
- **WHEN** a listed stock's close reaches +20% before −15% inside 20 trading days
- **THEN** the outcome is recorded as a success with the date

#### Scenario: Both barriers touched on one day with unknown order
- **WHEN** both barriers are touched on the same day and the order is unknown
- **THEN** the outcome is recorded as indeterminate and not as a success

### Requirement: Never Publish
The system SHALL NOT upload, deploy or commit reports, raw source text or session data.

#### Scenario: Git status after a run
- **WHEN** a daily run finishes
- **THEN** the repository working tree has no new tracked or untracked files from the run
