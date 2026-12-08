/**
 * One stock's daily series on a single price basis (that of its latest bar).
 *
 * Exchange quotes are unadjusted. On ex-dividend, ex-rights and capital-change
 * days the official limit data is struck from a re-based reference price; earlier
 * bars are scaled by that ratio so a re-base is never read as a breakout or a
 * crash. A jump that no official reference explains ends the usable history.
 */
import { DESK_POLICY } from '../core/policy.ts';
import type { LimitRow, PriceRow } from '../core/market/types.ts';
import type { IsoDate } from '../core/time.ts';

export interface SessionRow {
  date: IsoDate;
  price: PriceRow;
  /** Official limits in force on `date`; null = not stored. */
  limit: LimitRow | null;
}

/** A session with a print, on the latest price basis. */
export interface Bar {
  date: IsoDate;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Official limit-up close / one-price lock, judged on the unadjusted quote. */
  limitUpClose: boolean;
  lockedLimitUp: boolean;
}

export interface AdjustedSeries {
  bars: Bar[];
  /** Dates where earlier bars were re-based onto a new reference price. */
  rebasedOn: IsoDate[];
  /** Date of an unexplained price jump; bars before it were dropped. */
  truncatedAt: IsoDate | null;
}

/** Rounding slack, as a fraction, around the daily band. */
const BAND_SLACK = 0.005;
const EPSILON = 1e-6;

function tickSize(price: number): number {
  if (price < 10) return 0.01;
  if (price < 50) return 0.05;
  if (price < 100) return 0.1;
  if (price < 500) return 0.5;
  return price < 1000 ? 1 : 5;
}

/** Common-stock limit prices struck from `reference` (rounded inward to the tick). */
export function limitsFrom(reference: number): { up: number; down: number } {
  const band = DESK_POLICY.launched.limitUpFallbackPct;
  const round = (value: number, toward: (n: number) => number, slack: number) => {
    const tick = tickSize(value);
    return Math.round(toward(value / tick + slack) * tick * 100) / 100;
  };
  return { up: round(reference * (1 + band), Math.floor, EPSILON), down: round(reference * (1 - band), Math.ceil, -EPSILON) };
}

/** The exchange marks no-limit sessions (new listings) with a 0.01 floor. */
const noLimit = (limit: LimitRow | null) => limit?.limitDown != null && limit.limitDown <= 0.01;

/**
 * Today's official reference when it differs from the last close, else null.
 * TWSE publishes it; TPEx publishes only the limits, so it is the band midpoint.
 */
function rebasedReference(limit: LimitRow | null, lastClose: number): number | null {
  if (!limit || noLimit(limit)) return null;
  if (limit.reference != null) return Math.abs(limit.reference - lastClose) > EPSILON ? limit.reference : null;
  if (limit.limitUp == null || limit.limitDown == null) return null;
  const expected = limitsFrom(lastClose);
  const moved = Math.abs(limit.limitUp - expected.up) > EPSILON && Math.abs(limit.limitDown - expected.down) > EPSILON;
  return moved ? (limit.limitUp + limit.limitDown) / 2 : null;
}

/**
 * Whether the official data allows this close. The official band wins: on rights
 * issue days it is lopsided, so a legal fall can exceed the usual percentage.
 */
function explained(limit: LimitRow | null, close: number, basis: number): boolean {
  if (noLimit(limit)) return true;
  if (limit?.limitUp != null && limit.limitDown != null) return close <= limit.limitUp + EPSILON && close >= limit.limitDown - EPSILON;
  return Math.abs(close / basis - 1) <= DESK_POLICY.launched.limitUpFallbackPct + BAND_SLACK;
}

export function adjustedSeries(rows: readonly SessionRow[]): AdjustedSeries {
  const policy = DESK_POLICY.launched;
  let bars: Bar[] = [];
  const rebasedOn: IsoDate[] = [];
  let truncatedAt: IsoDate | null = null;
  let lastClose: number | null = null;

  for (const { date, price, limit } of rows) {
    const { open, high, low, close } = price;
    if (open == null || high == null || low == null || close == null || close <= 0) continue;
    if (lastClose != null) {
      const reference = rebasedReference(limit, lastClose);
      const basis = reference ?? lastClose;
      if (!explained(limit, close, basis)) {
        bars = [];
        truncatedAt = date;
      } else if (reference != null) {
        const factor = reference / lastClose;
        const shares = Math.abs(factor - 1) >= policy.shareRebaseMinChangePct ? 1 / factor : 1;
        for (const bar of bars) {
          bar.open *= factor;
          bar.high *= factor;
          bar.low *= factor;
          bar.close *= factor;
          bar.volume *= shares;
        }
        rebasedOn.push(date);
      }
    }
    const up = noLimit(limit) ? null : (limit?.limitUp ?? null);
    const limitUpClose = up != null && close >= up - EPSILON;
    bars.push({
      date,
      open,
      high,
      low,
      close,
      volume: price.volume,
      limitUpClose,
      lockedLimitUp: limitUpClose && [open, high, low].every((value) => Math.abs(value - close) <= EPSILON),
    });
    lastClose = close;
  }
  return { bars, rebasedOn, truncatedAt };
}
