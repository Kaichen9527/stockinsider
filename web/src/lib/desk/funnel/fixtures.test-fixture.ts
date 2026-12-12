/** Invented step documents for the funnel tests; no real quotes. */
import { DESK_POLICY_VERSION } from '../core/policy.ts';
import type { ExposureLevel } from '../core/types.ts';
import type { CheapValueDocument } from '../cheap-value/run.ts';
import type { LaunchedDocument } from '../launched/run.ts';
import type { ExposureDocument } from '../regime/run.ts';
import type { TimingDocument } from '../timing/run.ts';
import type { ValuationDocument } from '../valuation/run.ts';

export const D = '2026-12-07';
export const PREV = '2026-12-04';

export const meta = (kind: string, policyVersion = DESK_POLICY_VERSION, date = D) => ({
  schemaVersion: 1, kind, policyVersion, tradingDate: date, generatedAt: `${date}T21:40:00+08:00`, inputDates: { prices: date },
});

export interface Spec {
  symbol: string;
  /** Base-case upside; null = valuation null (momentum-only). */
  upside: number | null;
  /** Timing score; null = insufficient history. */
  score?: number | null;
  eligible?: boolean;
}

const valuationOf = (upside: number, date: string) => ({
  scenarios: [{ scenario: 'base', eps: 10, pe: 12, target: 120, upside }], epsClass: 'system', forwardPe: { bear: 12.5, base: 10, bull: 8, formula: '收盤 100 ÷ 預估 EPS 10 = 10' },
  epsSource: '系統估算：財報橋接未來四季 EPS 2026-10-01..2027-09-30', epsDate: date,
  peBand: { p25: 10, p50: 12, p75: 14, sampleSize: 60 },
  eps: {
    kind: 'mechanical', origin: 'forward_earnings_bridge', basis: 'next_four_quarters', period: '2026-10-01..2027-09-30', date, citation: 'forward-earnings-bridge facts: f1',
    system: { label: '系統估算', formula: '系統估算（基準）：預估淨利 10000 ÷ 稀釋加權股數 1000 = EPS 10', cutoff: date, latestReportedPeriodEnd: '2026-09-30', factsUsed: 48, factsExcludedAfterCutoff: 0, fingerprint: 'f'.repeat(64), assumptions: [] },
  }, peBandRange: { from: '2021-12-31', to: '2026-11-30', sampling: 'month_end' },
  close: 100, baseUpside: upside, gate: 0.15, passesGate: upside >= 0.15, modelVersion: 'test',
});

const timingOf = (score: number | null, date: string) => ({
  state: score === null ? 'insufficient_history' : 'scored', modelVersion: 'test', barCount: score === null ? 200 : 262, minBars: 240, asOf: date,
  score, technicalScore: score, chipsScore: score === null ? null : 0, maxScore: 100, maxAvailable: 100, chipsComplete: true, gaps: [],
  components: score === null ? [] : [
    { name: 'macd', group: 'technical', rawValue: 'golden cross', points: 8, maxPoints: 10 },
    { name: 'foreign_net_short', group: 'chips', rawValue: 1200, points: 5, maxPoints: 10 },
  ],
  close: 100, atr: 3, plan: score === null ? null : { basis: 'research_reference', label: 'x', entryReference: 100, entryZone: { low: 97, high: 100 }, stop: { price: 94, atr: 3, atrDays: 14, multiple: 2 } },
});

export function documents(specs: Spec[], options: { notLaunched?: number; policyVersion?: string; watchlist?: string[]; date?: string } = {}) {
  const date = options.date ?? D;
  const base = (spec: Spec) => ({
    symbol: spec.symbol, name: `測試${spec.symbol}`, board: 'TWSE', launchTrigger: { type: 'limit_up', date },
    flags: spec.eligible === false ? ['status: disposition until 2026-12-20'] : [],
  });
  const launched = {
    ...meta('desk-launched-scan', options.policyVersion, date), kind: 'desk-launched-scan',
    scanned: specs.length + (options.notLaunched ?? 100),
    launched: specs.map((spec) => ({ ...base(spec), top10Eligible: spec.eligible !== false, mentions: [], promotion: null })),
    watchlist: (options.watchlist ?? []).map((symbol) => ({ symbol, name: `測試${symbol}`, addedOn: PREV, mentions: [{ source: 'telegram:Gooaye', publishedAt: `${PREV}T08:00:00+08:00` }], reason: 'no_trigger' })),
    watchlistDropped: [], insufficientHistory: [], counts: {}, gaps: [],
  } as unknown as LaunchedDocument;
  const valued = specs.map((spec) => ({
    ...base(spec),
    stage: spec.upside === null ? 'momentum_only' : spec.upside >= 0.15 ? 'promoted' : 'below_gate',
    top10Eligible: spec.eligible !== false && spec.upside !== null,
    valuation: spec.upside === null ? null : valuationOf(spec.upside, date),
    nullReason: spec.upside === null ? 'historical_eps_only' : null,
    missingInput: spec.upside === null ? 'verifiable forward EPS (only historical EPS exists)' : null,
  }));
  const valuation = {
    ...meta('desk-valuation', options.policyVersion, date), kind: 'desk-valuation', gate: 0.15,
    promoted: valued.filter((item) => item.stage === 'promoted'),
    belowGate: valued.filter((item) => item.stage === 'below_gate'),
    momentumOnly: valued.filter((item) => item.stage === 'momentum_only'),
    peHistory: {}, counts: {}, gaps: [], inputErrors: [],
  } as unknown as ValuationDocument;
  const timed = specs.filter((spec) => spec.upside !== null && spec.upside >= 0.15).map((spec) => ({
    ...base(spec), stage: 'promoted', baseUpside: spec.upside, passesGate: true, top10Eligible: spec.eligible !== false,
    timing: timingOf(spec.score === undefined ? 50 : spec.score, date), rank: null, notOrderedReason: null, notes: [],
  }));
  const timing = {
    ...meta('desk-timing', options.policyVersion, date), kind: 'desk-timing', modelVersion: 'test', maxScore: 100, valuationGate: 0.15,
    ordered: timed.filter((item) => item.timing.state === 'scored' && item.top10Eligible),
    notOrdered: timed.filter((item) => !(item.timing.state === 'scored' && item.top10Eligible)),
    notScored: [], counts: {}, gaps: [],
  } as unknown as TimingDocument;
  return { launched, valuation, timing };
}

export const exposureDoc = (level: ExposureLevel = 'normal', date = D) =>
  ({ ...meta('desk-exposure', DESK_POLICY_VERSION, date), kind: 'desk-exposure', exposure: { level, confidence: 0.9, factors: [], gaps: [], score: 3 } }) as unknown as ExposureDocument;

export const cheapDoc = (date = D) =>
  ({
    ...meta('desk-cheap-value', DESK_POLICY_VERSION, date), kind: 'desk-cheap-value', scanned: 200, marketMedianPe: 17, revenueMonths: ['2026-08', '2026-09', '2026-10'],
    list: [{ symbol: '1234', name: '便宜股', board: 'TWSE', pe: 8, peBand: { p25: 9, sampleSize: 60 }, launched: false, passes: true, exclusion: null, reasons: ['未發動：僅列於便宜價值，不進 Top 10'] }],
    excluded: [], excludedCounts: {}, gaps: [],
  }) as unknown as CheapValueDocument;


export const symbols = (count: number) => Array.from({ length: count }, (_, i) => String(1100 + i));
