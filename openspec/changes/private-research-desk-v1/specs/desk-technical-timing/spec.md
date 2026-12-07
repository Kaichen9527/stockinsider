## ADDED Requirements

### Requirement: Score Technical and Chips Timing With Traceable Components
The system SHALL compute a timing score from trend and relative strength, MACD (12-26-9) state, KD, RSI, moving-average stack, volume ratio and ATR-based risk, plus chips from foreign and investment-trust 5-day and 20-day net flows and margin balance change, and SHALL expose each component's value and points.

#### Scenario: All inputs present
- **WHEN** at least 240 daily bars and the institutional and margin series exist
- **THEN** the system outputs the total and each component with its raw value

#### Scenario: Missing chips series
- **WHEN** institutional or margin data for the stock is missing
- **THEN** the system outputs the technical components, marks chips as a gap, and does not redistribute the missing weight

### Requirement: Provide Reference Entry Zone and Stop
The system SHALL provide for each ranked stock a reference entry zone and an ATR(14)-based stop level, labelled as research references.

#### Scenario: Ranked stock
- **WHEN** a stock enters the Top 10
- **THEN** the report shows the entry zone, the stop level and the ATR used

### Requirement: Order, Not Override
The system SHALL use the timing score only to order stocks that have passed the valuation gate, and SHALL NOT admit a stock that failed it.

#### Scenario: High timing score, failed valuation
- **WHEN** a stock has a high timing score but base-case upside below 15%
- **THEN** the stock does not appear in the Top 10
