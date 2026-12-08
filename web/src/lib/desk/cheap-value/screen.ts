/**
 * Cheap-value tab (STOCK-514, desk-funnel-ranking "Separate Cheap-Value Candidates").
 *
 * A separate track from the launched gate: a stock here may or may not have
 * launched. Non-launched cheap stocks appear ONLY in this list: the Top 10 is
 * built from the launched scan's valuation, which never reads this module.
 * Every threshold comes from `DESK_POLICY.cheapValue` / `.valuation` / `.launched`.
 *
 * Pure. A missing input is a named gap (the stock is excluded with the reason),
 * never an invented value.
 */
import { DESK_POLICY } from '../core/policy.ts';
import { peBandFrom, type PeObservation } from '../valuation/pe-history.ts';

export type CheapValueExclusion =
  | 'eps_missing'
  | 'eps_not_positive'
  | 'pe_missing'
  | 'pe_history_insufficient'
  | 'pe_above_own_history_percentile'
  | 'pe_above_market_multiple'
  | 'market_median_pe_missing'
  | 'revenue_missing'
  | 'revenue_yoy_negative'
  | 'liquidity_below_gate'
  | 'liquidity_missing';

export const CHEAP_VALUE_EXCLUSION_TEXT: Record<CheapValueExclusion, string> = {
  eps_missing: 'EPS 缺資料',
  eps_not_positive: '近四季 EPS 非正（交易所不計本益比）：週期性或轉機股無法用本益比判斷便宜，自動排除',
  pe_missing: '本益比缺資料',
  pe_history_insufficient: '自身歷史本益比樣本不足',
  pe_above_own_history_percentile: `本益比高於自身 ${DESK_POLICY.cheapValue.ownHistoryYears} 年第 ${DESK_POLICY.cheapValue.ownHistoryPercentile} 百分位`,
  pe_above_market_multiple: `本益比高於市場中位數的 ${DESK_POLICY.cheapValue.maxMarketMedianMultiple} 倍`,
  market_median_pe_missing: '市場中位數本益比缺資料',
  revenue_missing: '近三月營收年增缺資料',
  revenue_yoy_negative: '近三月營收年增為負',
  liquidity_below_gate: '流動性未達標（20 日平均成交值）',
  liquidity_missing: '流動性缺資料',
};

export interface CheapValueInput {
  symbol: string;
  name: string;
  /** Trailing-four-quarter EPS (NT$). `not_positive` = the exchange prints no P/E; `null` = not available. */
  trailingEps: number | 'not_positive' | null;
  /** Current P/E. `null` = not available. */
  pe: number | null;
  /** The stock's own month-end P/E observations. */
  peHistory: readonly PeObservation[];
  /** Market median P/E on the trading date. */
  marketMedianPe: number | null;
  /** Monthly revenue YoY (fraction, e.g. 0.12 = +12%), most recent last. */
  revenueYoy: readonly (number | null)[];
  /** 20-day average turnover (NT$). `null` = not available. */
  averageTurnoverTwd: number | null;
  /** From the day's launched scan; `null` = no scan stored. Never a condition. */
  launched: boolean | null;
}

export interface CheapValueResult {
  symbol: string;
  name: string;
  passes: boolean;
  /** Set when `passes` is false: the first failed condition. */
  exclusion: CheapValueExclusion | null;
  /** Human-readable reasons, pass or fail, in evaluation order. */
  reasons: string[];
  launched: boolean | null;
  peBand: { p25: number; sampleSize: number } | null;
}

const { cheapValue, valuation, launched: launchedPolicy } = DESK_POLICY;

/** Absorbs binary rounding only (17 x 0.7 = 11.899999999999999), so "at the limit" passes. */
const ROUNDING = 1e-9;

export function screenCheapValue(input: CheapValueInput): CheapValueResult {
  const reasons: string[] = [];
  const base = { symbol: input.symbol, name: input.name, launched: input.launched };
  const fail = (exclusion: CheapValueExclusion, peBand: CheapValueResult['peBand'] = null): CheapValueResult => {
    reasons.push(CHEAP_VALUE_EXCLUSION_TEXT[exclusion]);
    return { ...base, passes: false, exclusion, reasons, peBand };
  };

  if (input.trailingEps === 'not_positive') return fail('eps_not_positive');
  if (input.trailingEps === null || !Number.isFinite(input.trailingEps)) return fail('eps_missing');
  if (input.trailingEps <= 0) return fail('eps_not_positive');
  reasons.push(`近四季 EPS ${input.trailingEps} 為正`);

  if (input.pe === null || !Number.isFinite(input.pe) || input.pe <= 0) return fail('pe_missing');

  // Own-history band over month-end observations (`peBandFrom` applies the
  // minimum sample); the percentile is the cheap-value one.
  const band = peBandFrom(input.peHistory, { ...valuation, bearPercentile: cheapValue.ownHistoryPercentile });
  if (!band) return fail('pe_history_insufficient');
  const peBand = { p25: band.p25, sampleSize: band.sampleSize };
  if (input.pe > band.p25) return fail('pe_above_own_history_percentile', peBand);
  reasons.push(`本益比 ${input.pe} ≤ 自身 ${cheapValue.ownHistoryYears} 年第 ${cheapValue.ownHistoryPercentile} 百分位 ${band.p25}`);

  if (input.marketMedianPe === null || !(input.marketMedianPe > 0)) return fail('market_median_pe_missing', peBand);
  if (input.pe > input.marketMedianPe * cheapValue.maxMarketMedianMultiple + ROUNDING) return fail('pe_above_market_multiple', peBand);
  reasons.push(`本益比 ≤ 市場中位數 ${input.marketMedianPe} × ${cheapValue.maxMarketMedianMultiple}`);

  const revenue = input.revenueYoy.slice(-cheapValue.revenueMonths);
  if (revenue.length < cheapValue.revenueMonths || revenue.some((value) => value === null || !Number.isFinite(value))) {
    return fail('revenue_missing', peBand);
  }
  const values = revenue as number[];
  const averageYoy = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (averageYoy < cheapValue.minRevenueYoy - ROUNDING) return fail('revenue_yoy_negative', peBand);
  reasons.push(`近 ${cheapValue.revenueMonths} 月營收年增平均 ${(averageYoy * 100).toFixed(1).replace(/^-(0\.0)$/u, '$1')}%`);

  if (input.averageTurnoverTwd === null || !Number.isFinite(input.averageTurnoverTwd)) return fail('liquidity_missing', peBand);
  if (input.averageTurnoverTwd < launchedPolicy.minAverageTurnoverTwd) return fail('liquidity_below_gate', peBand);
  reasons.push(`流動性達標（20 日平均成交值 ≥ NT$${launchedPolicy.minAverageTurnoverTwd.toLocaleString('en-US')}）`);

  if (input.launched === false) reasons.push('未發動：僅列於便宜價值，不進 Top 10');
  if (input.launched === null) reasons.push('發動狀態未知（當日沒有 launched 掃描）');
  return { ...base, passes: true, exclusion: null, reasons, peBand };
}

/** Cheap-value list (passing stocks, sorted by symbol) plus the excluded rows with reasons. Pure. */
export function cheapValueList(inputs: readonly CheapValueInput[]): { list: CheapValueResult[]; excluded: CheapValueResult[] } {
  const results = inputs.map(screenCheapValue);
  return {
    list: results.filter((result) => result.passes).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    excluded: results.filter((result) => !result.passes),
  };
}
