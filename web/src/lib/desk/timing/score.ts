/**
 * Technical and chips timing score for one stock (spec: desk-technical-timing). Pure.
 *
 * Formulas reuse `indicatorts` (MACD, RSI, SMA; KD = its `kdj` definition on the
 * latest windows, see `latestKd`) and the Wilder ATR adapter,
 * the volume-ratio definition of `technical-features-v2.ts`, and the transparent
 * "trend / relative strength / foreign and trust 5- and 20-day net" rules of
 * `vnext/launch-score-rules.ts`. That module pulls gate code transitively, so the
 * rules are re-stated here from the policy instead of imported.
 *
 * Every component carries its raw value and its points. A component whose input
 * is missing scores `null` with a gap; its points are never redistributed, so a
 * stock with missing chips can score at most the points of what is present.
 * Scores are rule-derived research signals, not probabilities.
 */
import { macd, rsi, sma } from 'indicatorts';
import { wilderAtr } from '../../technical-indicator-adapter.ts';
import { DESK_POLICY } from '../core/policy.ts';
import type { IsoDate } from '../core/time.ts';
import type { DataGap, TimingComponent } from '../core/types.ts';

export const TIMING_MODEL_VERSION = 'desk-timing-v1';

/** One session on a single price basis (see `launched/series.ts`). */
export interface TimingBar {
  date: IsoDate;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DatedClose {
  date: IsoDate;
  close: number;
}

/** Net shares for one session; `null` = the session's document or the stock's row is missing. */
export interface FlowSession {
  date: IsoDate;
  foreignNet: number | null;
  trustNet: number | null;
}

/** Margin balance (lots) at the close of a session; `null` = missing. */
export interface MarginSession {
  date: IsoDate;
  marginBalance: number | null;
}

export interface TimingInput {
  bars: readonly TimingBar[];
  /** Board index closes, oldest first; empty = index not stored. */
  index: readonly DatedClose[];
  /** The last `chipsLongDays` sessions of the calendar, oldest first. */
  flows: readonly FlowSession[];
  /** The last `chipsLongDays + 1` sessions (start balance + window), oldest first. */
  margin: readonly MarginSession[];
  /** Reason the chips inputs are missing entirely (e.g. documents not stored). */
  chipsUnavailable?: { institutional?: string; margin?: string };
}

export interface ReferencePlan {
  /** Always `research_reference`: a research signal, not an instruction. */
  basis: 'research_reference';
  label: string;
  /** Latest close the zone and stop are measured from. */
  entryReference: number;
  entryZone: { low: number; high: number };
  stop: { price: number; atr: number; atrDays: number; multiple: number };
}

export type TimingState = 'scored' | 'insufficient_history';

export interface TimingResult {
  state: TimingState;
  modelVersion: string;
  barCount: number;
  minBars: number;
  asOf: IsoDate | null;
  /** Sum of awarded points; null when `insufficient_history`. */
  score: number | null;
  technicalScore: number | null;
  chipsScore: number | null;
  /** Policy maximum (100); unchanged by gaps. */
  maxScore: number;
  /** Maximum of the components that were computable (score can reach at most this). */
  maxAvailable: number;
  /** True when every chips component was computable. */
  chipsComplete: boolean;
  components: TimingComponent[];
  gaps: DataGap[];
  close: number | null;
  atr: number | null;
  plan: ReferencePlan | null;
}

type PointsKey = keyof typeof DESK_POLICY.technical.points;
/** Rounded, with `-0` folded to `0`. */
const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits || 0;
/** Float noise allowance for line-over-line comparisons (MACD vs signal, K vs D). */
const EPSILON = 1e-9;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const num = (value: number, digits = 2) => round(value, digits).toFixed(digits);

/** Last value of an indicator series, null when the series is shorter than its warm-up. */
function last(values: readonly number[], warmUp: number): number | null {
  if (values.length < warmUp) return null;
  const value = values.at(-1);
  return finite(value) ? value : null;
}

/**
 * Latest K and D of indicatorts `kdj` (K = SMA(RSV, kDays), D = SMA(K, dDays)),
 * computed from the full-window RSVs the latest values depend on (the last
 * `rsvDays + kDays + dDays - 2` bars). `kdj` keeps running sums, so one flat
 * high-low window anywhere in the history (a one-price session at the start of
 * the series is enough) yields a NaN RSV that would poison every later K and D.
 * Null only when a window inside that dependency range is flat.
 */
export function latestKd(highs: readonly number[], lows: readonly number[], closes: readonly number[], config: { rsvDays: number; kDays: number; dDays: number }): { k: number; d: number } | null {
  const { rsvDays, kDays, dDays } = config;
  const rsvCount = kDays + dDays - 1;
  if (closes.length < rsvDays + rsvCount - 1) return null;
  const rsv: number[] = [];
  for (let end = closes.length - rsvCount; end < closes.length; end += 1) {
    const highest = Math.max(...highs.slice(end - rsvDays + 1, end + 1));
    const lowest = Math.min(...lows.slice(end - rsvDays + 1, end + 1));
    if (!(highest > lowest)) return null;
    rsv.push((100 * (closes[end] - lowest)) / (highest - lowest));
  }
  const kSeries = sma(rsv, { period: kDays }).slice(kDays - 1);
  const k = kSeries.at(-1);
  const d = sma(kSeries, { period: dDays }).at(-1);
  return finite(k) && finite(d) ? { k, d } : null;
}

function median(values: readonly number[]): number | null {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const maxPointsOf = (key: PointsKey) => DESK_POLICY.technical.points[key][0];

export const TIMING_MAX_SCORE = (Object.keys(DESK_POLICY.technical.points) as PointsKey[]).reduce((total, key) => total + maxPointsOf(key), 0);

function component(
  key: PointsKey,
  name: string,
  group: 'technical' | 'chips',
  rawValue: number | string | null,
  grade: 'full' | 'partial' | 'none' | DataGap,
  detail?: string,
): TimingComponent {
  const [full, partial] = DESK_POLICY.technical.points[key];
  const base: TimingComponent = { name, group, rawValue, maxPoints: full, points: null };
  if (detail) base.detail = detail;
  if (typeof grade === 'object') return { ...base, rawValue: null, gap: grade };
  return { ...base, points: grade === 'full' ? full : grade === 'partial' ? partial : 0 };
}

const gap = (dataset: string, reason: string, lastSeen?: IsoDate | null): DataGap => (lastSeen === undefined ? { dataset, reason } : { dataset, reason, lastSeen });

function relativeStrength(bars: readonly TimingBar[], index: readonly DatedClose[], days: number) {
  const end = bars.at(-1)!;
  const start = bars[bars.length - 1 - days];
  const byDate = new Map(index.map((row) => [row.date, row.close]));
  const indexEnd = byDate.get(end.date);
  const indexStart = byDate.get(start.date);
  if (!finite(indexEnd) || !finite(indexStart) || indexStart <= 0) {
    const missing = [!finite(indexEnd) ? end.date : null, !finite(indexStart) ? start.date : null].filter(Boolean).join(', ');
    return { gap: gap('index', `board index close missing for ${missing}`, index.at(-1)?.date ?? null) };
  }
  const stock = end.close / start.close - 1;
  const market = indexEnd / indexStart - 1;
  return { excess: stock - market, stock, market, from: start.date };
}

function flowWindow(flows: readonly FlowSession[], field: 'foreignNet' | 'trustNet', days: number, unavailable: string | undefined) {
  if (unavailable) return { gap: gap('institutional', unavailable) };
  const window = flows.slice(-days);
  if (window.length < days) return { gap: gap('institutional', `only ${window.length} of ${days} sessions stored`) };
  const missing = window.filter((row) => !finite(row[field])).map((row) => row.date);
  if (missing.length === window.length) return { gap: gap('institutional', `no ${field} for the stock in any of the last ${days} sessions`) };
  if (missing.length) return { gap: gap('institutional', `${field} missing on ${missing.join(', ')}`) };
  return { net: window.reduce((total, row) => total + (row[field] as number), 0), from: window[0].date };
}

function marginChange(margin: readonly MarginSession[], days: number, unavailable: string | undefined) {
  if (unavailable) return { gap: gap('margin', unavailable) };
  if (margin.length < days + 1) return { gap: gap('margin', `only ${margin.length} of ${days + 1} sessions stored`) };
  const start = margin[margin.length - 1 - days];
  const end = margin.at(-1)!;
  if (!finite(start.marginBalance) || !finite(end.marginBalance)) {
    const missing = [start, end].filter((row) => !finite(row.marginBalance)).map((row) => row.date);
    return { gap: gap('margin', `margin balance missing on ${missing.join(', ')}`) };
  }
  // (end - start) / start, not end / start - 1: on integer lots the quotient is the
  // correctly rounded ratio, so exactly +10% equals the policy's 0.1 (1100 / 1000 - 1
  // would be 0.10000000000000009 and fall out of the partial band).
  const change = start.marginBalance === 0 ? (end.marginBalance === 0 ? 0 : Number.POSITIVE_INFINITY) : (end.marginBalance - start.marginBalance) / start.marginBalance;
  return { change, start: start.marginBalance, end: end.marginBalance, from: start.date };
}

function technicalComponents(bars: readonly TimingBar[], index: readonly DatedClose[]): { components: TimingComponent[]; atr: number | null; ma20: number | null } {
  const p = DESK_POLICY.technical;
  const closes = bars.map((bar) => bar.close);
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const close = closes.at(-1)!;
  const out: TimingComponent[] = [];

  // Trend: close vs the long MA, and whether the long MA rises.
  const longMa = sma(closes, { period: p.trendMaDays });
  const ma = last(longMa, p.trendMaDays);
  const maPrior = longMa.length >= p.trendMaDays + p.trendSlopeLookbackDays ? longMa.at(-1 - p.trendSlopeLookbackDays)! : null;
  if (ma === null) out.push(component('trend_close_above_ma', `trend_close_above_ma${p.trendMaDays}`, 'technical', null, gap('prices', 'insufficient_history')));
  else {
    const distance = close / ma - 1;
    out.push(component('trend_close_above_ma', `trend_close_above_ma${p.trendMaDays}`, 'technical', round(distance), distance > 0 ? 'full' : 'none', `收盤 ${num(close)} / MA${p.trendMaDays} ${num(ma)}`));
  }
  if (ma === null || !finite(maPrior)) out.push(component('trend_ma_rising', `trend_ma${p.trendMaDays}_rising_${p.trendSlopeLookbackDays}d`, 'technical', null, gap('prices', 'insufficient_history')));
  else {
    const slope = ma - maPrior;
    out.push(component('trend_ma_rising', `trend_ma${p.trendMaDays}_rising_${p.trendSlopeLookbackDays}d`, 'technical', round(slope), slope > 0 ? 'full' : 'none', `MA${p.trendMaDays} ${num(ma)} vs ${p.trendSlopeLookbackDays} 日前 ${num(maPrior)}`));
  }

  // Relative strength vs the stock's own board index.
  for (const [key, days] of [['relative_strength_short', p.relativeStrengthShortDays], ['relative_strength_long', p.relativeStrengthLongDays]] as const) {
    const name = `relative_strength_${days}d`;
    const result = relativeStrength(bars, index, days);
    if ('gap' in result) out.push(component(key, name, 'technical', null, result.gap!));
    else out.push(component(key, name, 'technical', round(result.excess), result.excess > 0 ? 'full' : 'none', `個股 ${num(result.stock * 100, 1)}% − 指數 ${num(result.market * 100, 1)}%（自 ${result.from}）`));
  }

  // MACD (12-26-9): histogram sign and the MACD line vs zero.
  const m = macd(closes, { fast: p.macd.fast, slow: p.macd.slow, signal: p.macd.signal });
  const warmUp = p.macd.slow + p.macd.signal;
  const macdLine = last(m.macdLine, warmUp);
  const signal = last(m.signalLine, warmUp);
  const macdName = `macd_${p.macd.fast}_${p.macd.slow}_${p.macd.signal}`;
  if (macdLine === null || signal === null) out.push(component('macd', macdName, 'technical', null, gap('prices', 'macd_not_computable')));
  else {
    const histogram = macdLine - signal;
    const priorHistogram = m.macdLine.at(-2)! - m.signalLine.at(-2)!;
    const state = histogram > EPSILON ? (macdLine > 0 ? 'above_signal_above_zero' : 'above_signal_below_zero') : 'below_signal';
    const cross = histogram > EPSILON && priorHistogram <= EPSILON ? '；今日黃金交叉' : histogram <= EPSILON && priorHistogram > EPSILON ? '；今日死亡交叉' : '';
    out.push(
      component('macd', macdName, 'technical', round(histogram), state === 'above_signal_above_zero' ? 'full' : state === 'above_signal_below_zero' ? 'partial' : 'none', `${state}：DIF ${num(macdLine)} / MACD ${num(signal)}${cross}`),
    );
  }

  // KD: K above D, not overbought.
  const kd = latestKd(highs, lows, closes, p.kd);
  const kdName = `kd_${p.kd.rsvDays}_${p.kd.kDays}_${p.kd.dDays}`;
  if (kd === null) out.push(component('kd', kdName, 'technical', null, gap('prices', 'kd_not_computable: flat high-low range')));
  else {
    const { k: kValue, d: dValue } = kd;
    const grade = kValue > dValue + EPSILON ? (kValue < p.kdOverboughtAt ? 'full' : 'partial') : 'none';
    out.push(component('kd', kdName, 'technical', round(kValue, 2), grade, `K ${num(kValue, 1)} / D ${num(dValue, 1)}`));
  }

  // RSI.
  const rsiValue = last(rsi(closes, { period: p.rsiDays }), p.rsiDays + 1);
  if (rsiValue === null) out.push(component('rsi', `rsi_${p.rsiDays}`, 'technical', null, gap('prices', 'rsi_not_computable')));
  else {
    const grade = rsiValue >= p.rsiFullLow && rsiValue <= p.rsiFullHigh ? 'full' : rsiValue > p.rsiFullHigh && rsiValue <= p.rsiOverheatedAbove ? 'partial' : 'none';
    out.push(component('rsi', `rsi_${p.rsiDays}`, 'technical', round(rsiValue, 2), grade));
  }

  // MA stack: close > MA5 > MA20 > MA60, counted as ordered adjacent pairs.
  const stackValues = p.maStackDays.map((days) => last(sma(closes, { period: days }), days));
  const stackName = `ma_stack_${p.maStackDays.join('_')}`;
  if (stackValues.some((value) => value === null)) out.push(component('ma_stack', stackName, 'technical', null, gap('prices', 'insufficient_history')));
  else {
    const chain = [close, ...(stackValues as number[])];
    const ordered = chain.slice(1).filter((value, i) => chain[i] > value).length;
    const pairs = chain.length - 1;
    out.push(
      component('ma_stack', stackName, 'technical', ordered, ordered === pairs ? 'full' : ordered === pairs - 1 ? 'partial' : 'none', `收盤 ${num(close)} / ${p.maStackDays.map((days, i) => `MA${days} ${num(stackValues[i]!)}`).join(' / ')}`),
    );
  }

  // Volume ratio (latest / median of the last N, as technical-features-v2).
  const volumes = bars.slice(-p.volumeMedianDays).map((bar) => bar.volume);
  const med = volumes.length === p.volumeMedianDays ? median(volumes) : null;
  if (med === null || med <= 0) out.push(component('volume_ratio', `volume_ratio_${p.volumeMedianDays}d_median`, 'technical', null, gap('prices', 'volume_median_not_computable')));
  else {
    const ratio = bars.at(-1)!.volume / med;
    out.push(component('volume_ratio', `volume_ratio_${p.volumeMedianDays}d_median`, 'technical', round(ratio, 3), ratio >= p.volumeRatioMin ? 'full' : 'none'));
  }

  // ATR risk: ATR(14) as a fraction of the close.
  const atr = wilderAtr(bars.map((bar) => ({ high: bar.high, low: bar.low, close: bar.close })), p.atrDays);
  if (atr === null) out.push(component('atr_risk', `atr_risk_${p.atrDays}`, 'technical', null, gap('prices', 'atr_not_computable')));
  else {
    const share = atr / close;
    out.push(component('atr_risk', `atr_risk_${p.atrDays}`, 'technical', round(share), share <= p.atrRiskLowPct ? 'full' : share <= p.atrRiskHighPct ? 'partial' : 'none', `ATR ${num(atr)} / 收盤 ${num(close)}`));
  }

  return { components: out, atr, ma20: last(sma(closes, { period: 20 }), 20) };
}

function chipsComponents(input: TimingInput): TimingComponent[] {
  const p = DESK_POLICY.technical;
  const out: TimingComponent[] = [];
  const unavailable = input.chipsUnavailable ?? {};
  const flows = [
    ['foreign_net_short', 'foreignNet', 'foreign', p.chipsShortDays],
    ['foreign_net_long', 'foreignNet', 'foreign', p.chipsLongDays],
    ['trust_net_short', 'trustNet', 'trust', p.chipsShortDays],
    ['trust_net_long', 'trustNet', 'trust', p.chipsLongDays],
  ] as const;
  for (const [key, field, owner, days] of flows) {
    const name = `${owner}_net_${days}d`;
    const result = flowWindow(input.flows, field, days, unavailable.institutional);
    if ('gap' in result) out.push(component(key, name, 'chips', null, result.gap!));
    else out.push(component(key, name, 'chips', result.net, result.net > 0 ? 'full' : 'none', `${result.from} 起 ${days} 日淨${result.net >= 0 ? '買' : '賣'} ${Math.abs(result.net).toLocaleString('en-US')} 股`));
  }
  const name = `margin_change_${p.chipsLongDays}d`;
  const margin = marginChange(input.margin, p.chipsLongDays, unavailable.margin);
  if ('gap' in margin) out.push(component('margin_change', name, 'chips', null, margin.gap!));
  else {
    const grade = margin.change <= 0 ? 'full' : margin.change <= p.marginChaseMaxPct ? 'partial' : 'none';
    const raw = Number.isFinite(margin.change) ? round(margin.change) : 'from_zero';
    out.push(component('margin_change', name, 'chips', raw, grade, `融資餘額 ${margin.start} → ${margin.end} 張（自 ${margin.from}）`));
  }
  return out;
}

const PLAN_LABEL = '研究參考，非交易指示';

/** Reference entry zone and ATR stop, measured from the latest close. */
export function referencePlan(close: number, atr: number | null, ma20: number | null): ReferencePlan | null {
  const p = DESK_POLICY.technical;
  if (!finite(close) || close <= 0 || atr === null || !(atr > 0)) return null;
  const atrFloor = close - p.entryZoneAtrMultiple * atr;
  const low = ma20 !== null && ma20 < close ? Math.max(atrFloor, ma20) : atrFloor;
  const stop = close - p.atrStopMultiple * atr;
  if (!(low > 0) || !(stop > 0)) return null;
  return {
    basis: 'research_reference',
    label: PLAN_LABEL,
    entryReference: round(close, 2),
    entryZone: { low: round(low, 2), high: round(close, 2) },
    stop: { price: round(stop, 2), atr: round(atr, 4), atrDays: p.atrDays, multiple: p.atrStopMultiple },
  };
}

export function scoreTiming(input: TimingInput): TimingResult {
  const p = DESK_POLICY.technical;
  const bars = input.bars;
  const base = { modelVersion: TIMING_MODEL_VERSION, barCount: bars.length, minBars: p.minBars, asOf: bars.at(-1)?.date ?? null, maxScore: TIMING_MAX_SCORE };
  if (bars.length < p.minBars) {
    return {
      ...base,
      state: 'insufficient_history',
      score: null,
      technicalScore: null,
      chipsScore: null,
      maxAvailable: 0,
      chipsComplete: false,
      components: [],
      gaps: [gap('prices', `insufficient_history: ${bars.length} of ${p.minBars} daily bars on one price basis`)],
      close: bars.at(-1)?.close ?? null,
      atr: null,
      plan: null,
    };
  }
  const technical = technicalComponents(bars, input.index);
  const chips = chipsComponents(input);
  const components = [...technical.components, ...chips];
  const sum = (list: readonly TimingComponent[]) => list.reduce((total, item) => total + (item.points ?? 0), 0);
  const close = bars.at(-1)!.close;
  return {
    ...base,
    state: 'scored',
    score: sum(components),
    technicalScore: sum(technical.components),
    chipsScore: sum(chips),
    maxAvailable: components.reduce((total, item) => total + (item.points === null ? 0 : item.maxPoints!), 0),
    chipsComplete: chips.every((item) => item.points !== null),
    components,
    gaps: components.flatMap((item) => (item.gap ? [{ ...item.gap, dataset: `${item.gap.dataset}:${item.name}` }] : [])),
    close,
    atr: technical.atr === null ? null : round(technical.atr),
    plan: referencePlan(close, technical.atr, technical.ma20),
  };
}
