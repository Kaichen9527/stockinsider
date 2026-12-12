/**
 * Invented desk data for the `/desk` page tests (unit and Playwright). Symbols
 * 99xx and every number are made up; no real quote, source text or report.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DeskReport, ReportEntry, TimingComponent } from '../core/types.ts';
import { DEBATE_RUN_KIND, debateInputFingerprint, type DebateRunRecord } from '../debate/record.ts';

export const FIXTURE_DATE = '2026-12-07';
export const FIXTURE_PREVIOUS_DATE = '2026-12-04';

const meta = (kind: string, date: string) => ({
  schemaVersion: 1,
  kind,
  policyVersion: 'desk-policy-fixture',
  tradingDate: date,
  generatedAt: `${date}T21:40:00+08:00`,
  inputDates: { prices: date },
});

const timing = (withGap: boolean): TimingComponent[] => [
  { name: 'relative_strength_short', group: 'technical', rawValue: 0.12, points: 12, maxPoints: 15, detail: '20 日相對大盤 +12.0%' },
  { name: 'macd', group: 'technical', rawValue: 'bullish_cross', points: 10, maxPoints: 10, detail: 'DIF 1.82 / MACD 1.40' },
  { name: 'kd', group: 'technical', rawValue: 72.1, points: 6, maxPoints: 10, detail: 'K 72.1 / D 65.4' },
  { name: 'foreign_net_short', group: 'chips', rawValue: 1520, points: 8, maxPoints: 10, detail: '外資 5 日 +1,520 張' },
  withGap
    ? { name: 'margin_change', group: 'chips', rawValue: null, points: null, maxPoints: 5, gap: { dataset: 'margin', reason: '融資餘額 2026-12-07 尚未公布', lastSeen: '2026-12-04' } }
    : { name: 'margin_change', group: 'chips', rawValue: -0.03, points: 4, maxPoints: 5, detail: '融資 20 日 -3.0%' },
];

const valuation = (close: number, baseUpside: number, origin: 'investanchors' | 'forward_earnings_bridge') => ({
  scenarios: [
    { scenario: 'bear' as const, eps: 8, pe: 12, target: 96, upside: 96 / close - 1 },
    { scenario: 'base' as const, eps: 9, pe: 14, target: 126, upside: baseUpside },
    { scenario: 'bull' as const, eps: 10, pe: 16, target: 160, upside: 160 / close - 1 },
  ],
  epsClass: origin === 'investanchors' ? ('sourced' as const) : ('system' as const),
  forwardPe: { bear: close / 8, base: close / 9, bull: close / 10, formula: `收盤 ${close} ÷ 預估 EPS 9 = ${Math.round((close / 9) * 100) / 100}` },
  epsSource: origin === 'investanchors' ? '定錨 2027 EPS 預估' : '系統估算：財報橋接未來四季 EPS',
  epsDate: '2026-11-20',
  peBand: { p25: 12, p50: 14, p75: 16, sampleSize: 60 },
  eps: {
    kind: origin === 'investanchors' ? ('source' as const) : ('mechanical' as const),
    origin,
    basis: origin === 'investanchors' ? ('fiscal_year' as const) : ('next_four_quarters' as const),
    period: origin === 'investanchors' ? '2027' : '2026-10-01..2027-09-30',
    eps: { bear: 8, base: 9, bull: 10 },
    date: '2026-11-20',
    citation: origin === 'investanchors' ? 'https://example.invalid/investanchors/article/1' : 'twse:BWIBBU_ALL',
    quote: origin === 'investanchors' ? '測試引文：明年 EPS 8~10 元' : null,
    shares: null,
    ...(origin === 'investanchors'
      ? {}
      : {
          system: {
            label: '系統估算' as const,
            formula: '系統估算（基準）：預估歸屬普通股淨利 9000 ÷ 稀釋加權股數 1000 = EPS 9',
            cutoff: '2026-12-07',
            latestReportedPeriodEnd: '2026-09-30',
            factsUsed: 48,
            factsExcludedAfterCutoff: 3,
            fingerprint: 'abcdef012345'.repeat(5).slice(0, 64),
            assumptions: [{ key: 'revenue_growth', scenarios: { bear: -0.08, base: 0, bull: 0.08 }, basis: '測試假設：營收成長' }],
          },
        }),
  },
  peBandRange: { from: '2021-12-31', to: '2026-11-30', sampling: 'month_end' as const },
  close,
  baseUpside,
  gate: 0.15,
  passesGate: true,
  modelVersion: 'fixture',
});

const entry = (over: Partial<ReportEntry> & Pick<ReportEntry, 'symbol' | 'name' | 'rank'>): ReportEntry => ({
  board: 'TWSE',
  launchTrigger: { type: 'limit_up', date: FIXTURE_DATE },
  valuation: valuation(100, 0.26, 'investanchors'),
  baseUpside: 0.26,
  timingScore: 40,
  timingMaxAvailable: 45,
  timing: timing(false),
  entryZone: { low: 97.5, high: 100 },
  stop: { price: 93.2, atr: 3.4 },
  mentions: [],
  flags: [],
  reasons: ['已發動：漲停（2026-12-07）', '基準上檔 +26.0%（門檻 15%）'],
  since: FIXTURE_DATE,
  referenceOnly: false,
  ...over,
});

export function fixtureReport(date = FIXTURE_DATE): DeskReport {
  const top10: ReportEntry[] = [
    entry({
      symbol: '9901',
      name: '測試甲',
      rank: 1,
      timing: timing(true),
      mentions: [
        { source: 'telegram:Gooaye', publishedAt: '2026-12-06T08:00:00+08:00', url: 'https://t.me/s/example/1' },
        { source: 'investanchors', publishedAt: '2026-11-20T09:30:00+08:00', url: 'https://example.invalid/investanchors/article/1' },
      ],
      since: FIXTURE_PREVIOUS_DATE,
    }),
    entry({
      symbol: '9902',
      name: '測試乙',
      rank: 2,
      board: 'TPEx',
      launchTrigger: { type: 'volume_breakout', date: '2026-12-03' },
      valuation: valuation(105, 0.2, 'forward_earnings_bridge'),
      baseUpside: 0.2,
      timingScore: 31,
      entryZone: null,
      stop: null,
      flags: ['wait: locked_limit_up'],
    }),
    entry({ symbol: '9903', name: '測試丙', rank: 3, timingScore: 28, baseUpside: 0.17 }),
  ];
  return {
    ...meta('desk-report', date),
    kind: 'desk-report',
    exposure: {
      level: 'reduced',
      confidence: 0.8,
      score: 1,
      factors: [
        { factor: 'index_trend', value: 'MA20 > MA60', date, contribution: '多頭排列', points: 2 },
        { factor: 'breadth', value: 0.42, date, contribution: '上漲家數偏少', points: -1 },
        { factor: 'foreign_futures_oi', value: null, date: null, contribution: null, points: null, gap: { dataset: 'taifex', reason: '期交所未平倉資料抓取失敗' } },
      ],
      gaps: [{ dataset: 'taifex', reason: '期交所未平倉資料抓取失敗' }],
    },
    referenceOnly: false,
    thresholds: { topN: 10, minBaseUpside: 0.15, minAverageTurnoverTwd: 50_000_000, launchedWindowTradingDays: 10, sourceHealthMaxAgeDays: 2 },
    top10,
    watchlist: [
      { symbol: '9911', name: null, addedOn: '2026-12-01', reason: 'no_price_data', mentions: [{ source: 'ptt', publishedAt: '2026-12-01T12:00:00+08:00' }] },
      { symbol: '9912', name: '測試觀察', addedOn: '2026-12-02', reason: 'no_trigger', mentions: [{ source: 'telegram:John', publishedAt: '2026-12-05T21:00:00+08:00' }] },
      // Launched, but only a historical EPS: waits on the watch list for a verifiable forward EPS.
      { symbol: '9921', name: '測試動能', kind: 'forward_eps_missing', addedOn: '2026-12-07', reason: 'historical_eps_only', missingInput: '可核實的前瞻 EPS（只有歷史 EPS）', mentions: [{ source: 'telegram:Gooaye', publishedAt: '2026-12-07T07:00:00+08:00' }] },
    ],
    momentumOnly: [
      {
        ...entry({ symbol: '9921', name: '測試動能', rank: null }),
        valuation: null,
        valuationNullReason: 'historical_eps_only',
        baseUpside: null,
        timingScore: null,
        timingMaxAvailable: null,
        timing: [],
        entryZone: null,
        stop: null,
        since: null,
        reasons: ['已發動：漲停（2026-12-07）', '估值無法計算：只有歷史 EPS', '不進 Top 10'],
        mentions: [{ source: 'telegram:Gooaye', publishedAt: '2026-12-07T07:00:00+08:00' }],
      },
    ],
    cheapValue: [
      { symbol: '9931', name: '測試便宜', board: 'TWSE', pe: 7.8, peBand: { p25: 9.1, sampleSize: 60 }, launched: false, reasons: ['本益比 7.8 ≤ 自身五年 25 百分位 9.1', '未發動：僅列於便宜價值，不進 Top 10'] },
      { symbol: '9932', name: '測試便宜二', board: 'TPEx', pe: 6.5, peBand: null, launched: null, reasons: ['本益比 6.5 ≤ 0.7 × 市場中位數'] },
    ],
    funnel: { scanned: 1800, launched: 42, valued: 30, passedValuationGate: 8, timed: 6, tradable: 3, listed: 3 },
    excludedByGate: { launched: 1758, valuation: 12, valuation_gate: 22, timing: 2, tradable: 3, rank: 0 },
    shortfall: '只有 3 檔通過全部關卡（名額 10 檔），未補足。',
    sourceHealth: [
      { source: 'telegram', ok: true, checkedAt: `${date}T21:20:00+08:00`, detail: 'telegram: 3 channels, 41 posts', ageDays: 0, stale: false },
      { source: 'investanchors', ok: true, checkedAt: '2026-12-03T21:20:00+08:00', detail: 'investanchors: 2 articles', ageDays: 4, stale: true },
      { source: 'ptt', ok: false, checkedAt: '', detail: 'ptt: not connected yet (STOCK-506)', ageDays: null, stale: true },
    ],
    inputs: {
      market: { tradingDate: date, policyVersion: 'desk-policy-fixture', generatedAt: `${date}T21:36:00+08:00` },
      launched: { tradingDate: date, policyVersion: 'desk-policy-fixture', generatedAt: `${date}T21:37:00+08:00` },
      cheapValue: { tradingDate: date, policyVersion: 'desk-policy-fixture', generatedAt: `${date}T21:39:00+08:00` },
    },
    previousDate: FIXTURE_PREVIOUS_DATE,
    entered: [{ symbol: '9902', name: '測試乙', rank: 2, since: date, reason: '進榜：已發動' }],
    exited: [{ symbol: '9909', name: '測試退', rank: null, since: '2026-11-28', exitedOn: date, failedGate: 'valuation_gate', reason: '退榜：基準上檔未達門檻 — 基準上檔 +9.0% 未達門檻 15%' }],
    gaps: [{ dataset: 'step/ingest', reason: '測試缺口：TPEx 融資資料未更新', lastSeen: '2026-12-04' }],
  };
}

/** An older report whose cheap-value step did not run. */
export function fixturePreviousReport(): DeskReport {
  const report = fixtureReport(FIXTURE_PREVIOUS_DATE);
  return {
    ...report,
    top10: report.top10.slice(0, 1).map((item) => ({ ...item, since: FIXTURE_PREVIOUS_DATE })),
    cheapValue: [],
    inputs: { ...report.inputs, cheapValue: null },
    previousDate: null,
    entered: [],
    exited: [],
    shortfall: null,
  };
}

/** 9901 debated on current inputs, 9902 debated on older inputs, 9903 never debated. */
export function fixtureDebate(report: DeskReport): DebateRunRecord {
  const [first, second] = report.top10;
  return {
    ...meta(DEBATE_RUN_KIND, report.tradingDate),
    kind: DEBATE_RUN_KIND,
    runAt: `${report.tradingDate}T22:10:00+08:00`,
    requestCap: 36,
    requestsUsed: 6,
    stocks: [
      { symbol: first.symbol, name: first.name, reportDate: report.tradingDate, verdict: 'keep', reasons: ['空方未推翻 EPS 依據'], inputFingerprint: debateInputFingerprint(first), usage: [{ model: 'claude-sonnet-5-5', cli: 'claude', requests: 3, inputTokens: 18000, outputTokens: 2400 }] },
      { symbol: second.symbol, name: second.name, reportDate: FIXTURE_PREVIOUS_DATE, verdict: 'downgrade', reasons: ['漲停鎖死，追價風險高'], inputFingerprint: 'fixture-old-inputs', usage: [{ model: 'gpt-6.1-terra', cli: 'codex', requests: 3, inputTokens: null, outputTokens: null }] },
    ],
    notDebated: [{ symbol: '9903', reason: '達到每次請求上限' }],
    usage: [
      { model: 'claude-sonnet-5-5', cli: 'claude', requests: 3, inputTokens: 18000, outputTokens: 2400 },
      { model: 'gpt-6.1-terra', cli: 'codex', requests: 3, inputTokens: null, outputTokens: null },
    ],
  };
}

/** Writes the fixture data dir layout (`reports/<date>/report.json`, `debates/*.json`). */
export function writeDeskFixture(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const write = (relative: string, value: unknown) => {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  };
  const report = fixtureReport();
  write(`reports/${FIXTURE_DATE}/report.json`, report);
  write(`reports/${FIXTURE_PREVIOUS_DATE}/report.json`, fixturePreviousReport());
  write(`debates/${FIXTURE_DATE}T221000.json`, fixtureDebate(report));
}
