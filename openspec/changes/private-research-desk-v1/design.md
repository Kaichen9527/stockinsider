## Context

`41f2415` already contains working pieces — official TWSE/TPEx/MOPS fetchers, a rule-based market classifier, EPS×P/E scenario builders, 16 transparent technical/chips rules, Telegram and PTT parsers — but every path to a published ranking passes through rights flags, review receipts and fail-closed gates that were built for a public release. The desk keeps the pure computation and drops the gates.

## Goals / Non-Goals

**Goals**
- One command (`npm run desk -- run`) produces `report.json` and `report.md` for the latest trading day from real data.
- Every threshold lives in one policy file so the owner can tune the funnel without code changes.
- Every number in the report is traceable to a dated input; gaps are shown, never filled with invented values.

**Non-Goals**
- Reusing the launch-radar writer, ledger, receipts, evidence-ref or `pull_request_target` gate machinery.
- Any network exposure of private data.

## Decisions

- **Local-only boundary.** Code lives in the public repo; data does not. `DESK_DATA_DIR` must be outside the repository; the CLI refuses to start if it resolves inside the working tree. `/desk` returns 404 unless the request host is loopback and `DESK_PAGE_ENABLED=1`. The server must also listen on 127.0.0.1 only (`next dev|start --hostname 127.0.0.1`): Host and `X-Forwarded-For` are client-controlled and Next keeps a client-sent `X-Forwarded-For`, so on an all-interfaces bind a LAN client could claim loopback; the gate reads Next's `__NEXT_PRIVATE_ORIGIN` and fails closed (404) unless it is a 127.0.0.0/8 literal.
- **No gate imports.** `web/src/lib/desk/**` must not import `vnext/runtime.ts`, `source-policy.ts` or any `opportunity-v3/**` module. A test scans imports and fails on a violation. Pure helpers (`market-evidence.ts`, `tw-market.ts` parsers, `candidate-valuation.ts`, `valuation-engine-v2.ts`, `forward-earnings-bridge.ts`, `technical-indicator-adapter.ts`, `indicatorts`) may be imported; where a helper pulls a gate module transitively, the desk copies the function into `desk/core/`.
- **Launched gate (default policy).** A stock is "launched" when, within the last 10 trading days, it printed at least one limit-up close (using the official daily limit price) **or** closed above the prior 25-day high on volume ≥ 1.4× the prior 50-day average volume, and its 20-day average turnover is ≥ NT$50M. Stocks mentioned by sources but not launched go to the **watchlist** and are promoted automatically on launch. The full market is also scanned daily, so launched stocks no source mentioned still become candidates.
- **Market exposure.** Output is `normal | reduced | cash`, derived from index trend (MA20/MA60/slope), breadth, foreign net flow, margin balance change, foreign futures open interest, overseas indices and market P/E percentile. Missing optional factors reduce confidence but do not block; missing core price data returns `unknown`. `cash` shows an explicit "no new positions" banner and the Top 10 is still computed for reference.
- **Anchored valuation.** Base-case target = forward EPS × target P/E, with bear/base/bull EPS and P/E taken from the stock's own historical P/E (25th/50th/75th percentile, ≥ 48 points). Source-provided estimates (定錨 articles, broker summaries) are kept as separate, labelled rows and take precedence over mechanical estimates only when they carry a dated, cited EPS. Non-positive EPS or insufficient history yields `valuation: null`; such a stock is listed under "momentum-only (no valuation)" and is **not** eligible for the Top 10. Promotion requires base-case upside ≥ 15%.
- **Technical timing.** Score components: trend/relative strength, MACD (12-26-9) state, KD, RSI, MA stack, volume ratio, ATR-based risk, plus chips (foreign and investment-trust 5/20-day net, margin change). The score orders candidates that passed valuation; it does not override the valuation gate. Each candidate gets a reference entry zone and an ATR stop; these are research signals, not instructions.
- **Cheap-value tab.** Criteria (defaults): P/E ≤ own five-year 25th percentile **and** ≤ 0.7 × market median, trailing-four-quarter EPS positive, last-three-month revenue YoY ≥ 0, liquidity gate met. No launched requirement.
- **Debate.** A TradingAgents-style set of roles (fundamentals, news/sources, technical, bull, bear, risk manager) is run through `claude -p` and `codex exec` using the owner's subscriptions. Run only on request, only for the final shortlist (≤ 12), three calls per stock (bull, bear, risk-manager verdict). Every result records run date, input fingerprint and per-model token/request usage; the page shows "last debated" and flags "inputs changed since" but never re-runs on its own. The debate can veto or downgrade a stock but cannot add one.
- **Sources.** Telegram via `t.me/s/<channel>` with pagination; PTT via the existing article parser; 定錨 via a Playwright-driven browser profile that the owner logs into once (`desk login investanchors`), after which the desk only reads article pages, rate-limited and with a daily cap. Raw text is stored locally; the database stores extracted symbols, thesis lines, EPS/P/E assumptions and source dates. Freshness: a source mention counts for 30 days; older mentions count only with a dated catalyst inside the next six months (fixes the inverted window found in review of `41f2415`, P1-2).
- **Pattern hold-above-breakout.** The "hold above breakout" check must score once a breakout has been held for 1–5 sessions (fixes review P1-1 of `41f2415`).
- **Scheduling.** A launchd plist is generated but never installed by an agent. Daily run at 21:35 Asia/Taipei on trading days; the scheduled run never calls an AI CLI.

## Risks / Trade-offs

- Member-site automation may breach 定錨 terms — accepted by the owner; mitigated by owner-session login, low rate, local-only storage.
- Telegram public pages and PTT markup can change — parsers are fixture-tested and failures surface as source-health lines in the report.
- Launched-only gating misses early movers — mitigated by the watchlist and the cheap-value tab.
- Subscription CLIs consume the owner's normal quota — mitigated by manual trigger, ≤ 12 stocks, and visible usage accounting.
- Mechanical P/E-band valuation is crude for cyclicals and turnarounds — mitigated by `valuation: null` for non-positive EPS and by showing the band and its sample size.

## Open Questions

- 定錨's own valuation worksheet structure: recovered from `git show 93e44475:.agent/reports/2026-09-06-investanchors-method-audit.md` and confirmed against a real logged-in article in STOCK-508.
- Which 股市爆料同學會 and 麻紗宅在家 access paths are usable: answered by research cards STOCK-509 and STOCK-510 before any connector is built.
