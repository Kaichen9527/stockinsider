## 1. Foundation

- [x] 1.1 STOCK-501 Skeleton, policy file, data directory guard, shared formats, `npm run desk` and `npm run test:desk`
- [x] 1.2 STOCK-502 Full-market daily data and 250-day backfill (prices, institutional, margin, P/E, indices, limit prices, disposition/suspension), resumable and rate-limited

## 2. Market and launched scan

- [x] 2.1 STOCK-503 Market exposure: normal / reduced / cash with per-factor readings and gaps
- [x] 2.2 STOCK-504 Launched scan (limit-up or volume breakout), hold-above-breakout scoring, overheated markers

## 3. Sources

- [x] 3.1 STOCK-505 Telegram public channels: 股癌, John, 定錨
- [ ] 3.2 STOCK-506 PTT Stock
- [x] 3.3 STOCK-507 定錨 reader and one-time login tool (synthetic-page tests only)
- [ ] 3.4 STOCK-508 Real 定錨 login, valuation-method write-up, valuation worksheet template (owner step)
- [ ] 3.5 STOCK-509 研究: 股市爆料同學會 access paths
- [x] 3.6 STOCK-510 研究: 麻紗宅在家 content paths
- [x] 3.7 STOCK-520 Podcast transcripts (local transcription; last) — 股癌 only; 投資癮 / 財報狗 registered, off until owner review
- [x] 3.8 STOCK-526 Threads public keyword search (official API, owner token) — `desk sources threads`; `sources/threads/{posts,raw,health}.json`; own-posts-only / missing token = source gap with lifting condition (real read-back pending owner token)

## 4. Valuation and timing

- [x] 4.1 STOCK-511 Anchored valuation: EPS × P/E three scenarios, 15% gate, source-estimate rows (month-end P/E band; `ingest --month-end`; trailing-EPS stability guard)
- [x] 4.2 STOCK-512 Technical and chips timing score (MACD, KD, RSI, MA stack, volume, ATR, relative strength; foreign/trust flows, margin) — `desk timing`; rubric in policy `technical`, orders valuation passers only
- [x] 4.3 STOCK-514 Cheap-value tab filter — `desk cheap-value`; adds MOPS monthly revenue to `ingest` (`--datasets revenue`)
- [x] 4.4 STOCK-527 Qualify the ranking on a verifiable forward EPS — sourced (定錨 / broker) or system-recomputed next-four-quarter EPS; trailing-only stocks go to the watch list with the missing input; Forward P/E and `系統估算` output; facts file `financials/facts/<symbol>.json`; see `docs/desk/forward-eps.md`

## 5. Ranking, debate, report

- [x] 5.1 STOCK-513 Funnel: Top 10, watchlist, momentum-only list, daily snapshots, entry/exit reasons — `desk run` writes `reports/<date>/report.{json,md}` + `snapshot.json`; policy `funnel.sourceHealthMaxAgeDays`
- [x] 5.2 STOCK-515 研究: debate approach trial (TradingAgents reference, `claude -p`, `codex exec`, usage measurement)
- [ ] 5.3 STOCK-516 Debate run: manual trigger, ≤ 12 stocks, usage accounting, stale-input flag
- [x] 5.4 STOCK-517 Local `/desk` page (seven tabs), loopback-only — `DESK_PAGE_ENABLED=1` + loopback host (proxy 404 + page check); reads `reports/<date>/report.json` and `debates/*.json` (read contract `desk/debate/record.ts` for STOCK-516); tests `web/playwright.desk.config.ts`
- [ ] 5.5 STOCK-518 Post-close daily run (launchd plist generated, installed by owner)
- [x] 5.6 STOCK-519 Outcome tracking: 5/20/60-day returns, excess versus market, +20% / −15% first touch — `desk outcomes` (also runs after `desk run`); `outcomes/{ledger,outcomes}.json` + `.md`; see `docs/desk/outcomes.md`

## 6. Acceptance

- [ ] 6.1 STOCK-500 First hand-run research note in the Claude desktop conversation (owner-attended)
- [ ] 6.2 STOCK-521 Two consecutive real trading days of reports reviewed by the owner
