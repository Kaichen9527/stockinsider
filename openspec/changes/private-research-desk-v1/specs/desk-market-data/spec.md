## ADDED Requirements

### Requirement: Land Full-Market Daily Data Locally
The system SHALL fetch, for every TWSE and TPEx four-digit common stock, daily prices, official limit prices, institutional flows, margin balances and P/E, P/B and yield, plus per-board index bars, dispositions and suspensions, and SHALL write them only under `DESK_DATA_DIR`, one document per dataset, board and period, each naming its provider, authority tier, source URL and response hash.

#### Scenario: Latest trading day
- **WHEN** `npm run desk -- ingest --days 1` runs after the close
- **THEN** each daily dataset of both boards for the latest closed trading day of the official calendar is stored, and the run report lists per-dataset counts

#### Scenario: TPEx limit prices
- **WHEN** the limit prices of a TPEx session D are needed
- **THEN** the system derives them from the official next-session limits published with the quotes of the previous trading day and labels them `official_derived`

### Requirement: Backfill 250 Trading Days, Resumably and Politely
The system SHALL backfill 250 trading days by default, newest first, using the official holiday schedule; SHALL space requests per host; SHALL stop a host after repeated block pages; SHALL accept a request budget; and SHALL skip any dataset day already stored as `complete` or `no_session`, so a re-run issues no request for it and never duplicates rows.

#### Scenario: Interrupted backfill
- **WHEN** a backfill stops on its request budget or is killed
- **THEN** the next run resumes from the missing documents and converges to the same files

#### Scenario: Re-run over a stored window
- **WHEN** the same window is ingested again
- **THEN** no request is made for stored days and no stored file is rewritten

### Requirement: Mark Missing Data, Never Invent It
The system SHALL store a dataset day it cannot acquire as `status: gap` with no rows, the reason and every attempt, and SHALL retry gaps on later runs. A scheduled trading day that TWSE reports as having no session SHALL be stored as `no_session` for every dataset of both boards and removed from the trading calendar. A response for a different session than requested SHALL never be stored under the requested date.

#### Scenario: Exchange-reported closure
- **WHEN** TWSE answers "no data" for a scheduled weekday at least two days in the past
- **THEN** every dataset of both boards for that day is `no_session`, none is reported as a gap, and later runs skip the day

#### Scenario: Not yet published
- **WHEN** the latest session's data is not yet published
- **THEN** the day is a retryable gap with reason `official_not_yet_published`, not a closure

### Requirement: Official Routes First, FinMind Only as Labelled Fallback
The system SHALL use the token-free official TWSE and TPEx routes first, SHALL call FinMind only after an official failure that is not an official "no data" answer and only when `FINMIND_API_TOKEN` is set, SHALL send the token only in a request header, and SHALL label fallback documents `provider: finmind`, `authority: finmind_fallback` with the upstream exchange.

#### Scenario: Official route answers
- **WHEN** the official route returns the session's rows
- **THEN** no FinMind request is made

#### Scenario: No token configured
- **WHEN** the official route fails and no FinMind token is set
- **THEN** the day is stored as a gap whose attempts include a FinMind `not_configured` entry
