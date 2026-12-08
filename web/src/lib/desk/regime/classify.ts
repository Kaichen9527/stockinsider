/**
 * Market exposure call (STOCK-503, spec desk-market-regime). Pure: dated inputs in,
 * `normal | reduced | cash | unknown` out, with every factor's reading, date and points.
 *
 * `indexState`, the breadth share and the foreign-flow window are copied from
 * `market-evidence.ts` (`deriveMarketEvidence`): that module transitively imports
 * `vnext/runtime.ts`, which the desk must not load. `parity.test.ts` guards drift.
 *
 * Only missing core price data (either index, or breadth) yields `unknown`; every
 * other missing factor is a named gap that lowers confidence.
 */
import { DESK_POLICY } from '../core/policy.ts';
import { calendarDaysBetween, type IsoDate } from '../core/time.ts';
import type { DataGap, ExposureCall, ExposureLevel, FactorReading } from '../core/types.ts';

export interface DatedClose {
  date: IsoDate;
  close: number;
}
export interface Dated {
  date: IsoDate;
  value: number;
}

export const OVERSEAS_INDICES = [
  { id: 'sp500', symbol: '^GSPC', label: 'S&P 500', region: 'us' },
  { id: 'nasdaq', symbol: '^IXIC', label: '那斯達克', region: 'us' },
  { id: 'sox', symbol: '^SOX', label: '費城半導體', region: 'us' },
  { id: 'nikkei', symbol: '^N225', label: '日經 225', region: 'asia' },
  { id: 'kospi', symbol: '^KS11', label: 'KOSPI', region: 'asia' },
] as const;
export type OverseasId = (typeof OVERSEAS_INDICES)[number]['id'];

export interface RegimeInputs {
  tradingDate: IsoDate;
  /** Trading days ending on `tradingDate`, oldest first. */
  sessions: readonly IsoDate[];
  taiex: readonly DatedClose[];
  tpex: readonly DatedClose[];
  /** Stocks above their 20-day average on `tradingDate`, both boards; null = not computable. */
  breadth: { numerator: number; observed: number; eligible: number } | null;
  breadthGapReason?: string;
  /** TWSE + TPEx foreign net NT$, only days where both boards are known. */
  foreignFlows: readonly Dated[];
  /** TWSE margin amount (NT$ thousands). */
  margin: readonly Dated[];
  /** Foreign TAIEX-futures net open interest (contracts). */
  futures: readonly Dated[];
  overseas: Partial<Record<OverseasId, readonly DatedClose[]>>;
  /** Daily median P/E of all listed stocks. */
  marketPe: readonly Dated[];
  /** Why a fetch failed, by dataset; shown on the gap instead of a generic reason. */
  fetchFailures?: Record<string, string>;
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

export function indexState(values: readonly DatedClose[]) {
  const { trendShortMaDays: short, trendLongMaDays: long, slopeLookbackDays: lookback } = DESK_POLICY.market;
  const sorted = [...new Map(values.map((row) => [row.date, row])).values()].sort((a, b) => a.date.localeCompare(b.date));
  const closes = sorted.map((row) => row.close);
  const avg = (period: number) => (closes.length >= period ? mean(closes.slice(-period)) : null);
  const ma20 = avg(short);
  const ma60 = avg(long);
  const prior60 = closes.length >= long + lookback ? mean(closes.slice(-long - lookback, -lookback)) : null;
  return {
    bars: closes.length,
    close: closes.at(-1) ?? null,
    ma20,
    ma60,
    ma60Slope: ma60 != null && prior60 != null && prior60 !== 0 ? (ma60 - prior60) / prior60 : null,
    asOf: sorted.at(-1)?.date ?? null,
  };
}

const fmt = (value: number, digits = 2) => value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const pct = (fraction: number, digits = 1) => `${(fraction * 100).toFixed(digits)}%`;
const signed = (value: number, digits = 0) => `${value > 0 ? '+' : ''}${fmt(value, digits)}`;
const yi = (twd: number) => `${signed(twd / 1e8, 1)} 億`;

interface Read {
  reading: FactorReading;
  gap?: DataGap;
}

function missing(factor: string, dataset: string, reason: string, rows: readonly { date: IsoDate }[] = []): Read & { gap: DataGap } {
  const lastSeen = rows.reduce<IsoDate | null>((latest, row) => (!latest || row.date > latest ? row.date : latest), null);
  const gap: DataGap = { dataset, reason, lastSeen };
  return { reading: { factor, value: null, date: lastSeen, contribution: null, points: null, gap }, gap };
}

function found(factor: string, value: number | string, date: IsoDate, points: number | null, contribution: string): Read {
  return { reading: { factor, value, date, points, contribution } };
}

/** Values on `tradingDate` and `back` sessions earlier. */
function valuesAt(rows: readonly Dated[], sessions: readonly IsoDate[], backs: readonly number[]): number[] | null {
  const byDate = new Map(rows.map((row) => [row.date, row.value]));
  const out = backs.map((back) => byDate.get(sessions[sessions.length - 1 - back]));
  return out.every((value) => value !== undefined) ? (out as number[]) : null;
}

function trendFactor(label: string, dataset: string, bars: readonly DatedClose[], input: RegimeInputs) {
  const { trendLongMaDays: long, slopeLookbackDays: lookback, minIndexBars } = DESK_POLICY.market;
  const byDate = new Map(bars.map((bar) => [bar.date, bar]));
  // Walk back from the trading day and stop at the first hole: an average over non-consecutive sessions is wrong.
  const run: DatedClose[] = [];
  for (const date of input.sessions.slice(-(long + lookback)).reverse()) {
    const bar = byDate.get(date);
    if (!bar) break;
    run.unshift(bar);
  }
  const state = indexState(run);
  if (state.close == null || state.ma20 == null || state.ma60 == null || state.bars < minIndexBars) {
    const reason = byDate.has(input.tradingDate)
      ? `only ${state.bars} consecutive sessions up to ${input.tradingDate}; ${minIndexBars} needed`
      : `no index bar for ${input.tradingDate}`;
    return { ...missing(label, dataset, reason, bars.filter((bar) => bar.date <= input.tradingDate)), state: null };
  }
  const sign = (up: boolean) => (up ? 1 : -1);
  const aboveShort = state.close >= state.ma20;
  const aboveLong = state.close >= state.ma60;
  const points = sign(aboveShort) + sign(aboveLong) + (state.ma60Slope == null ? 0 : sign(state.ma60Slope >= 0));
  const slope = state.ma60Slope == null ? 'MA60 斜率資料不足' : `MA60 斜率 ${state.ma60Slope >= 0 ? '↑' : '↓'} ${pct(state.ma60Slope, 2)}`;
  const text = `收 ${fmt(state.close)}｜MA20 ${fmt(state.ma20)}｜MA60 ${fmt(state.ma60)}｜${slope}`;
  const why = `${aboveShort ? '站上' : '跌破'} MA20、${aboveLong ? '站上' : '跌破'} MA60`;
  return { ...found(label, text, input.tradingDate, points, why), state };
}

function breadthFactor(input: RegimeInputs): Read & { share: number | null } {
  const label = '市場寬度（站上 20 日均線家數比）';
  const policy = DESK_POLICY.market;
  const breadth = input.breadth;
  if (!breadth || breadth.eligible <= 0 || breadth.observed <= 0) {
    return { ...missing(label, 'prices', input.breadthGapReason ?? `no daily prices for ${input.tradingDate}`), share: null };
  }
  const coverage = breadth.observed / breadth.eligible;
  if (coverage < policy.breadthMinCoverage) {
    return { ...missing(label, 'prices', `breadth coverage ${pct(coverage)} below ${pct(policy.breadthMinCoverage)}`), share: null };
  }
  const share = breadth.numerator / breadth.observed;
  const points = share >= policy.breadthStrongAtLeast ? 2 : share < policy.breadthWeakBelow ? -2 : 0;
  const why = points > 0 ? '多數個股偏多' : points < 0 ? '多數個股偏弱' : '中性';
  return { ...found(label, `${pct(share)}（${breadth.numerator}/${breadth.observed}，涵蓋 ${pct(coverage)}）`, input.tradingDate, points, why), share };
}

function foreignFlowFactor(input: RegimeInputs): Read {
  const label = '外資現貨買賣超（上市＋上櫃）';
  const days = DESK_POLICY.market.foreignFlowDays;
  const values = valuesAt(input.foreignFlows, input.sessions, Array.from({ length: days }, (_, back) => back));
  if (!values) {
    return missing(label, 'foreign_flow', input.fetchFailures?.foreign_flow ?? `needs both boards for the last ${days} sessions`, input.foreignFlows);
  }
  const sum = values.reduce((total, value) => total + value, 0);
  const points = Math.sign(sum);
  return found(label, `當日 ${yi(values[0])}｜${days} 日合計 ${yi(sum)}`, input.tradingDate, points, points > 0 ? `${days} 日淨買超` : points < 0 ? `${days} 日淨賣超` : '持平');
}

function marginFactor(input: RegimeInputs): Read {
  const label = '融資餘額變化（上市金額）';
  const { marginShortDays: short, marginLongDays: long, marginOverheatPct } = DESK_POLICY.market;
  const values = valuesAt(input.margin, input.sessions, [0, short, long]);
  const index = valuesAt(input.taiex.map((bar) => ({ date: bar.date, value: bar.close })), input.sessions, [0, short]);
  if (!values || !index || values[1] <= 0 || values[2] <= 0) {
    return missing(label, 'margin', `needs margin totals for today, ${short} and ${long} sessions ago`, input.margin);
  }
  const [now, shortAgo, longAgo] = values;
  const shortChange = now / shortAgo - 1;
  const longChange = now / longAgo - 1;
  const indexChange = index[0] / index[1] - 1;
  let points = 0;
  let why = '中性';
  if (indexChange < 0 && shortChange > 0) [points, why] = [-1, '指數跌、融資增'];
  else if (longChange >= marginOverheatPct) [points, why] = [-1, `${long} 日融資增幅過熱`];
  else if (indexChange > 0 && shortChange <= 0) [points, why] = [1, '指數漲、融資未增'];
  const text = `${fmt(now / 1e5, 1)} 億｜${short} 日 ${signed(shortChange * 100, 2)}%｜${long} 日 ${signed(longChange * 100, 2)}%`;
  return found(label, text, input.tradingDate, points, why);
}

function futuresFactor(input: RegimeInputs): Read {
  const label = '外資台指期淨未平倉';
  const { futuresChangeDays: days, futuresChangeContracts: threshold } = DESK_POLICY.market;
  const values = valuesAt(input.futures, input.sessions, [0, days]);
  if (!values) return missing(label, 'futures_oi', input.fetchFailures?.futures_oi ?? `needs today and ${days} sessions ago`, input.futures);
  const change = values[0] - values[1];
  const points = change >= threshold ? 1 : change <= -threshold ? -1 : 0;
  const why = points > 0 ? '淨部位明顯回補' : points < 0 ? '淨部位明顯轉空' : '變化不大';
  return found(label, `${signed(values[0])} 口｜${days} 日增減 ${signed(change)} 口`, input.tradingDate, points, why);
}

/** One informational row per index, then one scoring row for the group. */
function overseasFactors(input: RegimeInputs): { rows: Read[]; missingShare: number } {
  const policy = DESK_POLICY.market;
  const rows: Read[] = [];
  const above: boolean[] = [];
  let latest: IsoDate | null = null;
  for (const index of OVERSEAS_INDICES) {
    // At the Taiwan evening of day D the US session of D has not closed yet.
    const bars = (input.overseas[index.id] ?? [])
      .filter((bar) => (index.region === 'us' ? bar.date < input.tradingDate : bar.date <= input.tradingDate))
      .sort((a, b) => a.date.localeCompare(b.date));
    const last = bars.at(-1);
    const dataset = `overseas_${index.id}`;
    const stale = last && calendarDaysBetween(last.date, input.tradingDate) > policy.overseasMaxStaleDays;
    if (!last || bars.length < policy.overseasMaDays || stale) {
      const reason = stale ? `latest bar ${last.date} is too old` : (input.fetchFailures?.[dataset] ?? `fewer than ${policy.overseasMaDays} closes`);
      rows.push(missing(index.label, dataset, reason, bars));
      continue;
    }
    const ma = mean(bars.slice(-policy.overseasMaDays).map((bar) => bar.close));
    const change = bars.length > 1 ? last.close / bars.at(-2)!.close - 1 : 0;
    above.push(last.close >= ma);
    if (!latest || last.date > latest) latest = last.date;
    rows.push(found(index.label, `${fmt(last.close)}（${signed(change * 100, 2)}%）｜MA${policy.overseasMaDays} ${fmt(ma)}`, last.date, null, last.close >= ma ? '站上均線' : '跌破均線'));
  }
  const total = OVERSEAS_INDICES.length;
  const label = '海外指數合計';
  if (above.length < policy.overseasMinAvailable) {
    rows.push(missing(label, 'overseas', `only ${above.length}/${total} indices available`));
    return { rows, missingShare: 1 };
  }
  const up = above.filter(Boolean).length;
  const share = up / above.length;
  const points = share >= policy.overseasStrongShare ? 1 : share <= policy.overseasWeakShare ? -1 : 0;
  rows.push(found(label, `${up}/${above.length} 站上 MA${policy.overseasMaDays}`, latest!, points, points > 0 ? '海外偏多' : points < 0 ? '海外偏弱' : '分歧'));
  return { rows, missingShare: (total - above.length) / total };
}

function marketPeFactor(input: RegimeInputs): Read {
  const label = '大盤本益比位階（全市場中位數）';
  const policy = DESK_POLICY.market;
  const window = new Set(input.sessions.slice(-policy.peLookbackDays));
  const rows = input.marketPe.filter((row) => window.has(row.date));
  const today = rows.find((row) => row.date === input.tradingDate);
  if (!today || rows.length < policy.peMinObservations) {
    const reason = today ? `only ${rows.length} observations; ${policy.peMinObservations} needed` : `no valuation data for ${input.tradingDate}`;
    return missing(label, 'valuation', reason, rows);
  }
  const percentile = (rows.filter((row) => row.value <= today.value).length / rows.length) * 100;
  const points = percentile >= policy.peExpensivePercentile ? -1 : percentile <= policy.peCheapPercentile ? 1 : 0;
  const why = points < 0 ? '位階偏高' : points > 0 ? '位階偏低' : '位階中性';
  return found(label, `中位 ${fmt(today.value)} 倍｜近 ${rows.length} 日第 ${percentile.toFixed(0)} 百分位`, input.tradingDate, points, why);
}

export function classifyExposure(input: RegimeInputs): ExposureCall {
  if (input.sessions.at(-1) !== input.tradingDate) throw new Error('desk_regime_sessions_must_end_on_trading_date');
  const policy = DESK_POLICY.market;
  const taiex = trendFactor('加權指數趨勢', 'index/TWSE', input.taiex, input);
  const tpex = trendFactor('櫃買指數趨勢', 'index/TPEx', input.tpex, input);
  const breadth = breadthFactor(input);
  const flow = foreignFlowFactor(input);
  const margin = marginFactor(input);
  const futures = futuresFactor(input);
  const overseas = overseasFactors(input);
  const pe = marketPeFactor(input);
  const reads: Read[] = [taiex, tpex, breadth, flow, margin, futures, ...overseas.rows, pe];
  const factors = reads.map((read) => read.reading);
  const gaps = reads.flatMap((read) => (read.gap ? [read.gap] : []));

  if (!taiex.state || !tpex.state || breadth.share == null) {
    return { level: 'unknown', confidence: 0, score: null, factors, gaps };
  }
  const score = factors.reduce((sum, factor) => sum + (factor.points ?? 0), 0);
  const breakdown = taiex.state.close! < taiex.state.ma60! && tpex.state.close! < tpex.state.ma60! && breadth.share < policy.breadthCashBelow;
  const level: ExposureLevel = breakdown
    ? 'cash'
    : score >= policy.normalMinScore && taiex.state.close! >= taiex.state.ma60!
      ? 'normal'
      : 'reduced';
  const optionalMissing = [margin, futures, pe].filter((read) => read.gap).length + overseas.missingShare;
  const penalty = (flow.gap ? policy.confidencePenaltyForeignFlow : 0) + optionalMissing * policy.confidencePenaltyOptional;
  return { level, confidence: Math.round(Math.max(0, 1 - penalty) * 100) / 100, score, factors, gaps };
}
