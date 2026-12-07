## ADDED Requirements

### Requirement: Read Telegram Public Channels
The system SHALL read the public pages of the configured Telegram channels (股癌 `Gooaye`, John `johnstock888`, and the 定錨 channel), following pagination back to the configured look-back window, and SHALL store raw text only under the private data directory.

#### Scenario: Channel page read
- **WHEN** a configured channel page is fetched
- **THEN** the system records each post's id, original publication time, text hash and extracted stock symbols

#### Scenario: Page unavailable or structure changed
- **WHEN** a page cannot be fetched or parsed
- **THEN** the system records a source-health failure with the reason and continues with other sources

### Requirement: Extract Stock Mentions Deterministically
The system SHALL identify a stock only from a four-digit code present in the official stock master or from an exact name or alias match, and SHALL NOT guess a symbol from ambiguous text.

#### Scenario: Ambiguous name
- **WHEN** a post contains a name that matches more than one listed company
- **THEN** the system records the mention as unresolved and does not assign a symbol

### Requirement: Apply the 30-Day Freshness Rule
The system SHALL count a source mention for 30 days from its original publication time, and SHALL count an older mention only when it carries a dated catalyst within the next six months.

#### Scenario: Old mention without catalyst
- **WHEN** a mention is older than 30 days and has no dated catalyst in the next six months
- **THEN** the system does not count it toward candidacy

#### Scenario: Repost
- **WHEN** a post reposts earlier content
- **THEN** the original publication date is kept and the repost is not counted as new attention

### Requirement: Read 定錨 Through the Owner's Own Login
The system SHALL read 定錨 member articles only through a browser profile the owner logged into with `desk login investanchors`, SHALL never store or request the owner's password, and SHALL rate-limit requests and cap daily article reads.

#### Scenario: Session expired
- **WHEN** the stored browser session is no longer logged in
- **THEN** the system stops reading, reports `login_required` and does not retry in a loop

#### Scenario: Article read
- **WHEN** a new article is opened with a valid session
- **THEN** the system stores the text locally and extracts symbols, thesis lines, EPS and P/E assumptions with the article's publication date

### Requirement: Keep Private Content Out of the Repository
The system SHALL refuse to run when the private data directory resolves inside the git working tree, and SHALL never write raw source text, cookies or reports into tracked paths.

#### Scenario: Data directory inside the repository
- **WHEN** `DESK_DATA_DIR` resolves inside the repository
- **THEN** the command exits with an error and writes nothing
