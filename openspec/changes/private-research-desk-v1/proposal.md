## Why

The "launch radar" line (issue #385, tickets #386–#405, draft PRs #384…#423) was built as a public product release. In three weeks of review it produced 2 closed tickets of 20, a first-release ticket on HOLD, a failed exact review of `41f2415` (2 × P1) and **no published ranking at all** — the last UI snapshot shows "Top 10: 0 / 10". Roughly 35–45% of `scripts/` and 25–35% of `migrations/` exist for gates and receipts rather than research.

The owner's actual need is a **private research desk**: one command that reads the Taiwan market, finds stocks that have *already started to move*, values them the way 定錨 (InvestAnchors) values companies, times them with technicals and chips, lets a multi-role AI debate veto the weak ones, and prints a Top 10 with reasons. The desk runs only on the owner's Mac, is never published, and is therefore not subject to release gates.

Guiding observation (owner, quoting 股癌): stocks are rarely catchable at the low; the higher-win-rate setup is a stock that has already printed one or two limit-up days, analysed for what comes next (valuation) and timed with technicals.

## What Changes

- Add a new local-only research line, `desk`, inside the existing repository on branch `desk/main` (cut from `41f2415`). The launch-radar line is frozen, not deleted.
- Add a funnel: market exposure → launched-stock gate → anchored valuation (≥ 15% base upside) → technical/chips timing → AI debate veto → Top 10.
- Add a separate "cheap value" tab for stocks that are cheap versus the market and their own history, exempt from the launched gate.
- Add source intake for Telegram public channels (股癌, John, 定錨), PTT Stock, the 定錨 member site (via the owner's own login), 股市爆料同學會 and 麻紗宅在家; Podcast transcripts come last.
- Add a manual, usage-metered multi-role debate run through the owner's subscription CLIs (`claude -p`, `codex exec`), modelled on TradingAgents (Apache-2.0).
- Add a local-only `/desk` page and a Markdown report, produced after each trading day's close.
- Reuse pure functions from the existing code (market evidence, official data parsers, EPS×P/E scenario builders, launch patterns, `indicatorts`) and **do not** import gate modules.

## Capabilities

### New Capabilities
- `desk-market-regime`
- `desk-launched-scan`
- `desk-source-intake`
- `desk-anchored-valuation`
- `desk-technical-timing`
- `desk-funnel-ranking`
- `desk-debate`
- `desk-private-report`

### Modified Capabilities
- None. Existing specs stay untouched; legacy and launch-radar specs are frozen as `compat-only`.

## Non-Goals

- Order placement, position management, intraday trading.
- Public release, deployment to Contabo, publication of any ranking or report.
- Personalised investment advice: output is a rule-derived research signal.
- Probability forecasts; scores are not probabilities.
- Resolving the launch-radar review/CI HOLD (#404, #405, #412); those tickets are deferred, not closed.

## Impact

- Code: new `web/src/lib/desk/**`, `web/src/app/desk/**`, `scripts/desk/**`; root `package.json` gains `desk` and `test:desk` scripts.
- Data: private data lives under `DESK_DATA_DIR` (default `/Volumes/1TB_MacBook/04 StockInsider/desk/`); login state lives under `~/.stockinsider-desk/`. **The repository is public: raw source text, member content, cookies and daily reports are never committed.**
- Dependencies: no new runtime dependency is required; `indicatorts` already provides `macd`, `kdj`, `stoch`.
- Operations: one launchd timer on the owner's Mac (installed by the owner), no VPS changes.
- Compliance: the owner accepts the member-site terms risk for automated reading of 定錨 articles; the desk reads only pages the owner's own logged-in browser session can open, rate-limited, and stores text locally only.
