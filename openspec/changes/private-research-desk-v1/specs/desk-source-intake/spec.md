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

### Requirement: Read Podcast Transcripts Locally (STOCK-520)
The system SHALL read 股癌 (Gooaye) first; 投資癮 and 財報狗 SHALL stay registered but disabled until the owner reviews the 股癌 results. Audio SHALL be transcribed only on the owner's Mac with the local mlx-whisper model, with no paid API, at most three new episodes per run, newest first, limited to the look-back window. Transcript text SHALL be stored only under the private data directory and the downloaded audio SHALL be deleted after transcription, keeping its SHA-256.

#### Scenario: Episode already transcribed on the external disk
- **WHEN** `<show>-ep<N>-transcript.private.json` and a receipt naming the same feed URL and audio SHA-256 exist in the import folder (default: the 2026-11-25 source-replay folder, which holds 股癌 EP717 with 2,348 segments)
- **THEN** the system imports it for the feed episode with the same number, records the source file hash and does not transcribe the episode again

#### Scenario: Receipt does not match
- **WHEN** the receipt is missing or names another feed or audio hash
- **THEN** the transcript is not imported and the show's health line reports the reason

#### Scenario: Simplified transcript
- **WHEN** a transcript (imported or new) is in Simplified Chinese
- **THEN** every segment is converted to Taiwan Traditional (OpenCC `s2twp`) before stock matching, and the stored transcript is the converted text

#### Scenario: Stocks and spoken time codes
- **WHEN** an episode transcript is stored
- **THEN** the system records, without transcript text, each stock found by the deterministic extractor with its first spoken range, number of segments and up to ten merged ranges; a four-digit number counts as a code only with a marker, parentheses or its own name next to it, and other bare numbers are recorded as unresolved `bare_number`

#### Scenario: Mention freshness and locator
- **WHEN** podcast mentions are read for an as-of day
- **THEN** each counts under the 30-day rule from the episode's publication time, and its link carries the first spoken second as `#t=<seconds>`

#### Scenario: Transcription or feed failure
- **WHEN** the feed, the audio download, the local runtime or the transcript validation fails
- **THEN** the system records a source-health failure with the reason, deletes any downloaded audio, and continues with the remaining episodes and sources

### Requirement: Read Threads Public Discussion Through the Official Keyword Search (STOCK-526)
The system SHALL read Threads only through the official Graph API with the existing scope (`threads_basic` to identify the token owner, `threads_keyword_search` for public posts), using an owner-provided token from `DESK_THREADS_ACCESS_TOKEN` or `<login-state>/threads/access-token.json`, and SHALL never write the token to a file, health line or log. Only posts by accounts other than the token owner SHALL count.

#### Scenario: Public post read
- **WHEN** a keyword search returns a post with id, author, Threads permalink, a past timestamp and a stock found by the deterministic extractor
- **THEN** the system stores the text privately and records the post id, author, permalink, original publication time, first-seen time, matched keywords and symbols, and the post enters the candidate mentions as `threads:@<author>` under the 30-day rule

#### Scenario: Same post or same text again
- **WHEN** the same post id is returned by another keyword or a later run, or another post carries the same text
- **THEN** the post is kept once with its first-seen time, and a later copy is a duplicate that keeps the earliest publication time and adds no mention

#### Scenario: Token reads only the owner's posts, is missing or is rejected
- **WHEN** no token is configured, the token is rejected, keyword-search permission is missing, or the search returns only the owner's own posts or no post with a confirmed symbol
- **THEN** the system records a failing source-health line naming the source gap and the condition that lifts it, adds no mention, and Threads does not count as source coverage
