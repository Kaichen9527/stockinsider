/**
 * Pure view helpers for the `/desk` page: tab ids, labels and number formats.
 * A missing value never becomes a number here: formatters return null and the
 * page renders the gap with its reason.
 */
import type { DeskReport, ExposureLevel, LaunchTrigger, SourceMention, Symbol4 } from '../core/types.ts';
import type { DebateUsage } from '../debate/record.ts';

export const DESK_TABS = [
  { id: 'market', label: '大盤' },
  { id: 'top10', label: 'Top 10' },
  { id: 'cheap', label: '便宜價值' },
  { id: 'watch', label: '觀察名單' },
  { id: 'momentum', label: '純動能候補' },
  { id: 'sources', label: '來源動態' },
  { id: 'debate', label: '辯論與用量' },
] as const;

export type DeskTabId = (typeof DESK_TABS)[number]['id'];

export function parseTab(value: string | string[] | undefined): DeskTabId {
  const raw = Array.isArray(value) ? value[0] : value;
  return DESK_TABS.find((tab) => tab.id === raw)?.id ?? 'market';
}

export const EXPOSURE_TEXT: Record<ExposureLevel, string> = { normal: '正常', reduced: '減碼', cash: '空手', unknown: '無法判斷' };
export const TRIGGER_TEXT: Record<LaunchTrigger, string> = { limit_up: '漲停', volume_breakout: '放量突破' };
export const SCENARIO_TEXT = { bear: '保守', base: '基準', bull: '樂觀' } as const;
export const VERDICT_TEXT = { keep: '維持', downgrade: '降級', veto: '否決' } as const;
export const WATCH_REASON_TEXT: Record<string, string> = {
  no_trigger: '近期沒有漲停或放量突破',
  turnover_below_floor: '20 日平均成交值未達門檻',
  insufficient_history: '價格歷史不足',
  no_price_data: '沒有價格資料',
};
export const VALUATION_NULL_TEXT: Record<string, string> = {
  no_latest_close: '沒有最新收盤價',
  insufficient_pe_history: '本益比歷史樣本不足',
  no_eps_estimate: '沒有 EPS 依據',
  non_positive_eps: 'EPS 非正數',
  trailing_eps_unstable: '近四季 EPS 不穩定',
  trailing_eps_unverified: '近四季 EPS 無法核對',
  scenario_not_ordered: '三情境目標價順序不合理',
  historical_eps_only: '只有歷史 EPS，缺可核實的前瞻 EPS',
  system_eps_insufficient: '財報事實不足，系統無法重算未來四季 EPS',
  system_eps_stale: '最近一季財報太舊，不足以推算未來四季 EPS',
};

export function percent(value: number | null | undefined, digits = 1): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(digits)}%`;
}

export function number(value: number | null | undefined, digits = 2): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Number(value.toFixed(digits)).toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** `2026-12-07T08:00:00+08:00` -> `2026-12-07`; null when absent. */
export function dateOf(value: string | null | undefined): string | null {
  return value && /^\d{4}-\d{2}-\d{2}/u.test(value) ? value.slice(0, 10) : null;
}

export function isHttpUrl(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^https?:\/\//iu.test(value);
}

export interface MentionRow extends SourceMention {
  symbol: Symbol4;
  name: string | null;
  list: 'Top 10' | '觀察名單' | '純動能候補';
}

/** Every source mention in the report, newest first, tagged with the list it sits on. */
export function mentionFeed(report: Pick<DeskReport, 'top10' | 'watchlist' | 'momentumOnly'>): MentionRow[] {
  const rows: MentionRow[] = [];
  for (const entry of report.top10 ?? []) for (const m of entry.mentions ?? []) rows.push({ ...m, symbol: entry.symbol, name: entry.name, list: 'Top 10' });
  // A launched stock waiting on a forward EPS is also on the momentum-only list: count its mentions once.
  for (const entry of (report.watchlist ?? []).filter((item) => item.kind !== 'forward_eps_missing')) for (const m of entry.mentions ?? []) rows.push({ ...m, symbol: entry.symbol, name: entry.name, list: '觀察名單' });
  for (const entry of report.momentumOnly ?? []) for (const m of entry.mentions ?? []) rows.push({ ...m, symbol: entry.symbol, name: entry.name, list: '純動能候補' });
  return rows.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.symbol.localeCompare(b.symbol));
}

/** Mentions per source: count, distinct symbols, latest date. */
export function mentionsBySource(rows: readonly MentionRow[]) {
  const by = new Map<string, { source: string; count: number; symbols: Set<string>; latest: string }>();
  for (const row of rows) {
    const item = by.get(row.source) ?? { source: row.source, count: 0, symbols: new Set<string>(), latest: '' };
    item.count += 1;
    item.symbols.add(row.symbol);
    if (row.publishedAt > item.latest) item.latest = row.publishedAt;
    by.set(row.source, item);
  }
  return [...by.values()]
    .map((item) => ({ source: item.source, count: item.count, symbols: item.symbols.size, latest: dateOf(item.latest) }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
}

/** Per-model totals; tokens stay null unless every row reported them. */
export function sumUsage(rows: readonly DebateUsage[]): DebateUsage[] {
  const by = new Map<string, DebateUsage>();
  for (const row of rows) {
    const key = `${row.cli}\u0000${row.model}`;
    const prev = by.get(key);
    if (!prev) {
      by.set(key, { ...row });
      continue;
    }
    prev.requests += row.requests;
    prev.inputTokens = prev.inputTokens === null || row.inputTokens === null ? null : prev.inputTokens + row.inputTokens;
    prev.outputTokens = prev.outputTokens === null || row.outputTokens === null ? null : prev.outputTokens + row.outputTokens;
  }
  return [...by.values()].sort((a, b) => a.cli.localeCompare(b.cli) || a.model.localeCompare(b.model));
}

/** Timing component names from the policy rubric; unknown names print as stored. */
export const TIMING_NAME_TEXT: Record<string, string> = {
  trend_close_above_ma: '收盤站上均線',
  trend_ma_rising: '均線上彎',
  relative_strength_short: '短期相對強弱',
  relative_strength_long: '長期相對強弱',
  macd: 'MACD',
  kd: 'KD',
  rsi: 'RSI',
  ma_stack: '均線排列',
  volume_ratio: '量比',
  atr_risk: 'ATR 風險',
  foreign_net_short: '外資短期買賣超',
  foreign_net_long: '外資中期買賣超',
  trust_net_short: '投信短期買賣超',
  trust_net_long: '投信中期買賣超',
  margin_change: '融資變化',
};

export const TIMING_GROUP_TEXT: Record<string, string> = { technical: '技術', chips: '籌碼', launch: '發動' };
