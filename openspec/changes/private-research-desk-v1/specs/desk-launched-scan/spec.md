## ADDED Requirements

### Requirement: Detect Already-Launched Stocks
The system SHALL scan all TWSE and TPEx common stocks daily and flag a stock as launched when, within the last 10 trading days, it closed at the official limit-up price at least once, or closed above the prior 25-day high on volume at least 1.4 times the prior 50-day average volume, and its 20-day average turnover is at least NT$50 million.

#### Scenario: Limit-up inside the window
- **WHEN** a stock closed at its official limit-up price on any of the last 10 trading days and meets the turnover gate
- **THEN** the system flags it as launched and records the trigger date and type

#### Scenario: Volume breakout
- **WHEN** a stock closed above the prior 25-day high with volume at least 1.4 times the prior 50-day average and meets the turnover gate
- **THEN** the system flags it as launched with trigger type `volume_breakout`

#### Scenario: Insufficient history
- **WHEN** fewer bars exist than a rule needs
- **THEN** the system does not flag the stock and records the reason `insufficient_history`

#### Scenario: Disposition or suspension
- **WHEN** a stock is under disposition or suspended
- **THEN** the system keeps it out of the Top 10 and lists it with the status

### Requirement: Compare Prices on One Basis
The system SHALL compare breakout highs and moving averages on the latest price basis, re-basing earlier bars when the official reference or limit prices of a session differ from the previous close, and SHALL judge limit-up closes on the unadjusted quote.

#### Scenario: Ex-dividend or split day
- **WHEN** a stock's official reference price differs from its previous close
- **THEN** earlier bars are scaled to the new reference and the re-base is not read as a breakout or a fall

#### Scenario: Unexplained jump
- **WHEN** a close falls outside what the official limits allow
- **THEN** earlier bars are not used and the stock records the jump date

### Requirement: Score Hold-Above-Breakout
The system SHALL award the hold-above-breakout component when, within 1 to 5 sessions after a qualifying breakout, closes stay at or above the breakout price.

#### Scenario: Breakout held for three sessions
- **WHEN** a qualifying breakout is followed by three closes at or above the breakout price
- **THEN** the hold component scores and is listed in the reasons

### Requirement: Mark Overheated and Unfillable Setups
The system SHALL mark a launched stock as waiting when close is more than 15% above its 20-day average, more than 10% above the breakout price, or locked at limit-up.

#### Scenario: Locked limit-up
- **WHEN** a stock closes locked at limit-up with no tradeable volume
- **THEN** the system keeps it eligible for ranking but marks it `wait: locked_limit_up`

### Requirement: Keep Mentioned-but-Not-Launched Stocks on a Watchlist
The system SHALL place stocks mentioned by sources but not launched on a watchlist and SHALL promote them to the candidate set automatically on the day they become launched.

#### Scenario: Watchlist stock launches
- **WHEN** a watchlist stock meets the launched rule
- **THEN** the system promotes it to candidates and records the promotion date
