/**
 * Outcome of one Top 10 entry (spec: desk-private-report, "Track Outcomes of
 * Listed Stocks"). Pure.
 *
 * The barrier order follows `vnext/launch-outcomes.ts` (see parity.test.ts): a
 * session's open is known to come first; otherwise a high and a low that reach
 * both barriers have an unknown order. A missing session stops the labelling,
 * because a barrier may have been touched on it.
 *
 * Returns are measured from the entry day's close, the last price the list knew.
 */
import { DESK_POLICY } from '../core/policy.ts';
import type { IsoDate } from '../core/time.ts';

/**
 * One trading day after entry, oldest first, up to the latest stored day.
 * Prices share the entry close's price basis. `no_trade` = the stock printed
 * nothing; `missing` = the data cannot say what happened.
 */
export type PathPoint =
  | { date: IsoDate; status: 'bar'; open: number; high: number; low: number; close: number }
  | { date: IsoDate; status: 'no_trade' | 'missing' };

export type BarrierState = 'success' | 'failure' | 'indeterminate' | 'not_hit' | 'pending' | 'data_gap';

export interface BarrierResult {
  state: BarrierState;
  /** Day the state was decided (touch or gap); null for `pending` / `not_hit`. */
  date: IsoDate | null;
  /** 1-based trading day after entry. */
  day: number | null;
  observed: 'open' | 'range' | null;
}

export type HorizonState = 'ready' | 'pending' | 'no_quote' | 'data_gap';

export interface HorizonResult {
  days: number;
  state: HorizonState;
  /** The N-th trading day after entry; null while pending. */
  date: IsoDate | null;
  /** Fractions: 0.12 = +12%. */
  return: number | null;
  marketReturn: number | null;
  excess: number | null;
}

export interface OutcomeInput {
  entryDate: IsoDate;
  /** Null when the entry day's price is not stored. */
  entryClose: number | null;
  path: readonly PathPoint[];
  /** Board index close on a date; null = not stored. */
  indexClose: (date: IsoDate) => number | null;
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;
/** Relative slack so a price exactly on a barrier counts despite float scaling. */
const EPSILON = 1e-9;

export function firstTouch(entryClose: number | null, path: readonly PathPoint[]): BarrierResult {
  const { targetGainPct, stopLossPct, barrierWindowTradingDays } = DESK_POLICY.outcomes;
  const window = path.slice(0, barrierWindowTradingDays);
  const decided = (state: BarrierState, i: number, observed: BarrierResult['observed']): BarrierResult => ({ state, date: window[i].date, day: i + 1, observed });
  const open = (state: BarrierState): BarrierResult => ({ state, date: null, day: null, observed: null });

  let prints = 0;
  for (const [i, point] of window.entries()) {
    if (point.status === 'missing' || entryClose === null) return decided('data_gap', i, null);
    if (point.status !== 'bar') continue;
    prints += 1;
    const reachesUp = (price: number) => price >= entryClose * (1 + targetGainPct - EPSILON);
    const reachesDown = (price: number) => price <= entryClose * (1 + stopLossPct + EPSILON);
    if (reachesUp(point.open)) return decided('success', i, 'open');
    if (reachesDown(point.open)) return decided('failure', i, 'open');
    const up = reachesUp(point.high);
    const down = reachesDown(point.low);
    if (up || down) return decided(up && down ? 'indeterminate' : up ? 'success' : 'failure', i, 'range');
  }
  if (window.length < barrierWindowTradingDays) return open('pending');
  return open(prints ? 'not_hit' : 'data_gap');
}

export function horizonResults(input: OutcomeInput): HorizonResult[] {
  const { entryDate, entryClose, path, indexClose } = input;
  return DESK_POLICY.outcomes.horizonsTradingDays.map((days) => {
    const none = { days, return: null, marketReturn: null, excess: null };
    const point = path[days - 1];
    if (!point) return { ...none, state: 'pending' as const, date: null };
    if (point.status === 'missing' || entryClose === null) return { ...none, state: 'data_gap' as const, date: point.date };
    if (point.status !== 'bar') return { ...none, state: 'no_quote' as const, date: point.date };
    const stock = point.close / entryClose - 1;
    const from = indexClose(entryDate);
    const to = indexClose(point.date);
    const market = from !== null && to !== null && from > 0 ? to / from - 1 : null;
    return {
      days,
      state: 'ready' as const,
      date: point.date,
      return: round(stock),
      marketReturn: market === null ? null : round(market),
      excess: market === null ? null : round(stock - market),
    };
  });
}
