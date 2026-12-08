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

### Requirement: Fixed, Policy-Owned Scoring Rubric
The system SHALL score timing out of 100 points using one rubric whose thresholds and points live in the policy file (`technical` section), technical 70 and chips 30:

| Component | Rule (full / partial / 0) | Points |
| --- | --- | --- |
| `trend_close_above_ma200` | close > MA200 | 5 / – / 0 |
| `trend_ma200_rising_5d` | MA200 today > MA200 5 sessions ago | 5 / – / 0 |
| `relative_strength_20d` | 20-bar return minus own-board index return > 0 | 5 / – / 0 |
| `relative_strength_63d` | 63-bar return minus own-board index return > 0 | 5 / – / 0 |
| `macd_12_26_9` | DIF > signal and DIF > 0 / DIF > signal, DIF ≤ 0 / else | 10 / 5 / 0 |
| `kd_9_3_3` | K > D and K < 80 / K > D, K ≥ 80 / else | 10 / 5 / 0 |
| `rsi_14` | 50 ≤ RSI ≤ 70 / 70 < RSI ≤ 80 / else | 10 / 5 / 0 |
| `ma_stack_5_20_60` | close > MA5 > MA20 > MA60 all three pairs / two pairs / else | 10 / 5 / 0 |
| `volume_ratio_20d_median` | latest volume / median of last 20 ≥ 1.2 | 5 / – / 0 |
| `atr_risk_14` | ATR(14)/close ≤ 3.5% / ≤ 6% / else | 5 / 2 / 0 |
| `foreign_net_5d`, `foreign_net_20d` | net shares over the window > 0 | 5 each |
| `trust_net_5d`, `trust_net_20d` | net shares over the window > 0 | 5 each |
| `margin_change_20d` | margin balance change ≤ 0 / ≤ +10% / else | 10 / 5 / 0 |

MACD, KD, RSI and SMA come from `indicatorts`; ATR is the Wilder ATR adapter. A component whose input is missing scores `null` with a gap; the total is the plain sum of awarded points and is never rescaled.

#### Scenario: Fewer than 240 daily bars
- **WHEN** a stock has fewer than 240 daily bars on one price basis
- **THEN** the system returns `insufficient_history` with no score, no components and no entry zone, and the stock is not ordered

#### Scenario: Reference entry zone and stop
- **WHEN** a stock is scored and ATR(14) is computable
- **THEN** the entry zone is [max(close − 1×ATR, MA20 when below close), close], the stop is close − 2×ATR, and both are labelled `research_reference`
