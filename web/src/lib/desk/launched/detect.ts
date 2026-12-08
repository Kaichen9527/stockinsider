/**
 * The "already launched" rules for one stock (spec: desk-launched-scan). Pure.
 *
 * The breakout, MA20 and closing-hold arithmetic matches
 * `vnext/launch-patterns.ts` (see parity.test.ts). That module only reports
 * observations behind release-evidence inputs and never resolves the hold
 * (review #412 P1-1), so the desk evaluates the rules itself from the policy.
 */
import { wilderAtr } from '../../technical-indicator-adapter.ts';
import { DESK_POLICY } from '../core/policy.ts';
import type { IsoDate } from '../core/time.ts';
import type { LaunchTrigger, TimingComponent } from '../core/types.ts';
import { adjustedSeries, type Bar, type SessionRow } from './series.ts';

export interface Trigger {
  type: LaunchTrigger;
  date: IsoDate;
}

export interface Breakout {
  date: IsoDate;
  /** Prior 25-day high that was closed above, on the latest price basis. */
  price: number;
  volumeRatio: number;
}

export type LaunchState = 'launched' | 'not_launched' | 'insufficient_history';
export type LaunchStateReason = 'triggered' | 'no_trigger' | 'turnover_below_floor' | 'insufficient_history';

export interface LaunchEvaluation {
  state: LaunchState;
  reason: LaunchStateReason;
  /** Earliest trigger inside the window; null unless launched. */
  trigger: Trigger | null;
  triggers: Trigger[];
  /** The breakout the move is measured from: the earliest still held, else the latest. */
  breakout: Breakout | null;
  hold: TimingComponent;
  close: number | null;
  ma20: number | null;
  atr: number | null;
  averageTurnoverTwd: number | null;
  barCount: number;
  /** `wait: ...` markers; the stock stays eligible for ranking. */
  waits: string[];
  /** Data caveats, e.g. a rule that could not be evaluated. */
  notes: string[];
  reasons: string[];
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
/** Strictly more than `pct` above `base`; exactly `pct` is not over. */
const above = (value: number, base: number, pct: number) => value > base * (1 + pct) + 1e-9;
const percent = (value: number) => `${round(value * 100, 0)}%`;

/** Breakout printed by `bars[index]`; undefined = not enough prior bars to judge. */
export function breakoutAt(bars: readonly Bar[], index: number): Breakout | null | undefined {
  const policy = DESK_POLICY.launched;
  if (index < Math.max(policy.breakoutHighDays, policy.volumeAverageDays)) return undefined;
  const bar = bars[index];
  const price = Math.max(...bars.slice(index - policy.breakoutHighDays, index).map((item) => item.high));
  const average = mean(bars.slice(index - policy.volumeAverageDays, index).map((item) => item.volume));
  if (!(average > 0) || bar.close <= price + 1e-9 || bar.volume / average < policy.volumeRatioMin) return null;
  return { date: bar.date, price, volumeRatio: bar.volume / average };
}

/**
 * Evaluate one stock as of the last entry of `windowSessions`.
 * `rows` are the stock's stored sessions, oldest first, including no-trade days.
 */
export function evaluateLaunch(rows: readonly SessionRow[], windowSessions: readonly IsoDate[]): LaunchEvaluation {
  const policy = DESK_POLICY.launched;
  const asOf = windowSessions.at(-1)!;
  const inWindow = new Set(windowSessions);
  const { bars, rebasedOn, truncatedAt } = adjustedSeries(rows);
  const notes: string[] = [];
  if (rebasedOn.length) notes.push(`price_basis_rebased: ${rebasedOn.join(', ')}`);
  if (truncatedAt) notes.push(`price_basis_unexplained_jump: ${truncatedAt}`);

  const turnoverRows = rows.slice(-policy.turnoverAverageDays);
  const averageTurnoverTwd = turnoverRows.length === policy.turnoverAverageDays ? mean(turnoverRows.map((row) => row.price.turnover)) : null;

  const triggers: Trigger[] = [];
  const breakouts: Array<Breakout & { index: number }> = [];
  let breakoutUnjudged = false;
  bars.forEach((bar, index) => {
    if (!inWindow.has(bar.date)) return;
    if (bar.limitUpClose) triggers.push({ type: 'limit_up', date: bar.date });
    const breakout = breakoutAt(bars, index);
    if (breakout === undefined) breakoutUnjudged = true;
    else if (breakout) {
      breakouts.push({ ...breakout, index });
      triggers.push({ type: 'volume_breakout', date: bar.date });
    }
  });
  // A stock with no bar at all in the window has nothing to judge the rule on.
  if (bars.length <= Math.max(policy.breakoutHighDays, policy.volumeAverageDays)) breakoutUnjudged = true;
  if (breakoutUnjudged) notes.push('volume_breakout: insufficient_history');

  const heldSince = (item: { index: number; price: number }) => bars.slice(item.index + 1).every((bar) => bar.close >= item.price - 1e-9);
  const held = breakouts.find((item) => {
    const sessions = bars.length - 1 - item.index;
    return sessions >= policy.holdMinSessions && sessions <= policy.holdMaxSessions && heldSince(item);
  });
  const anchor = breakouts.find(heldSince) ?? breakouts.at(-1) ?? null;

  const hold: TimingComponent = held
    ? { name: 'hold_above_breakout', rawValue: bars.length - 1 - held.index, points: policy.holdScorePoints }
    : breakoutUnjudged && !breakouts.length
      ? { name: 'hold_above_breakout', rawValue: null, points: null, gap: { dataset: 'prices', reason: 'insufficient_history' } }
      : { name: 'hold_above_breakout', rawValue: null, points: 0 };

  const last = bars.at(-1) ?? null;
  const tradedToday = last?.date === asOf;
  const ma20 = bars.length >= 20 ? mean(bars.slice(-20).map((bar) => bar.close)) : null;
  const waits: string[] = [];
  if (last && ma20 != null && above(last.close, ma20, policy.overheatedAboveMa20Pct)) waits.push('wait: above_ma20');
  if (last && anchor && above(last.close, anchor.price, policy.overheatedAboveBreakoutPct)) waits.push('wait: above_breakout');
  if (tradedToday && last.lockedLimitUp) waits.push('wait: locked_limit_up');

  let state: LaunchState;
  let reason: LaunchStateReason;
  if (averageTurnoverTwd == null) [state, reason] = ['insufficient_history', 'insufficient_history'];
  else if (averageTurnoverTwd < policy.minAverageTurnoverTwd) [state, reason] = ['not_launched', 'turnover_below_floor'];
  else if (triggers.length) [state, reason] = ['launched', 'triggered'];
  else if (breakoutUnjudged) [state, reason] = ['insufficient_history', 'insufficient_history'];
  else [state, reason] = ['not_launched', 'no_trigger'];

  const launched = state === 'launched';
  const reasons: string[] = [];
  if (launched) {
    for (const item of triggers) {
      if (item.type === 'limit_up') reasons.push(`${item.date} 漲停收盤`);
      else {
        const breakout = breakouts.find((candidate) => candidate.date === item.date)!;
        reasons.push(`${item.date} 放量突破前 ${policy.breakoutHighDays} 日高 ${round(breakout.price)}（量 ${round(breakout.volumeRatio)} 倍）`);
      }
    }
    if (held) reasons.push(`守穩突破價 ${round(held.price)}：${held.date} 突破後 ${hold.rawValue} 日（+${policy.holdScorePoints} 分）`);
    if (waits.includes('wait: above_ma20')) reasons.push(`收盤高於 MA20 逾 ${percent(policy.overheatedAboveMa20Pct)}，等待`);
    if (waits.includes('wait: above_breakout')) reasons.push(`收盤高於突破價逾 ${percent(policy.overheatedAboveBreakoutPct)}，等待`);
    if (waits.includes('wait: locked_limit_up')) reasons.push('一字鎖漲停，無法成交，等待');
  }

  return {
    state,
    reason,
    trigger: launched ? triggers[0] : null,
    triggers,
    breakout: anchor ? { date: anchor.date, price: round(anchor.price, 4), volumeRatio: round(anchor.volumeRatio, 4) } : null,
    hold,
    close: last?.close ?? null,
    ma20: ma20 == null ? null : round(ma20, 4),
    atr: wilderAtr(bars, DESK_POLICY.technical.atrDays),
    averageTurnoverTwd: averageTurnoverTwd == null ? null : Math.round(averageTurnoverTwd),
    barCount: bars.length,
    waits,
    notes,
    reasons,
  };
}
