/**
 * A stock's own historical P/E band (desk-anchored-valuation).
 *
 * One observation per calendar month: the official P/E printed on the last
 * stored trading day of that month. Daily prints inside a month share the same
 * reported-earnings denominator and differ only by price, so counting them as
 * separate observations would let two months of data pass a "48 points" rule.
 *
 * The exchange leaves P/E blank when trailing EPS is not positive; those months
 * are excluded from the band and counted, never treated as zero.
 */
import { DESK_POLICY } from '../core/policy.ts';
import { loadDailyDoc } from '../core/market/read.ts';
import { listDailyDocs } from '../core/market/store.ts';
import { MARKET_BOARDS, type ValuationRow } from '../core/market/types.ts';
import { addCalendarMonths, type IsoDate } from '../core/time.ts';
import type { DeskDataDir } from '../core/data-dir.ts';
import type { MarketBoard, Symbol4 } from '../core/types.ts';

export interface PeObservation {
  /** Trading day the P/E was printed (the month's last stored session). */
  date: IsoDate;
  pe: number;
}

export interface PeHistory {
  observations: PeObservation[];
  /** Month-ends where the stock was listed but the exchange printed no P/E (trailing EPS <= 0). */
  blankMonths: number;
}

export interface PeBand {
  p25: number;
  p50: number;
  p75: number;
  sampleSize: number;
  /** First and last month-end used. */
  from: IsoDate;
  to: IsoDate;
  sampling: 'month_end';
}

/** Last date per calendar month, oldest first. Pure. */
export function monthEndDates(dates: readonly IsoDate[]): IsoDate[] {
  const last = new Map<string, IsoDate>();
  for (const date of dates) {
    const month = date.slice(0, 7);
    const seen = last.get(month);
    if (!seen || date > seen) last.set(month, date);
  }
  return [...last.values()].sort();
}

/**
 * Nearest-rank percentile, the same rule `buildForwardEarningsScenario` uses
 * (`round((n - 1) * p)`), so the desk and the legacy helper agree on a band.
 */
export function percentileOf(sorted: readonly number[], percentile: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * (percentile / 100))));
  return sorted[index];
}

/** Band from month-end observations; `null` when fewer than the policy minimum. Pure. */
export function peBandFrom(observations: readonly PeObservation[], policy = DESK_POLICY.valuation): PeBand | null {
  const valid = observations.filter((row) => Number.isFinite(row.pe) && row.pe > 0);
  if (valid.length < policy.minPeObservations) return null;
  const sorted = valid.map((row) => row.pe).sort((a, b) => a - b);
  const dates = valid.map((row) => row.date).sort();
  return {
    // Nearest rank: each band value is an observed official print, not an interpolation.
    p25: percentileOf(sorted, policy.bearPercentile),
    p50: percentileOf(sorted, policy.basePercentile),
    p75: percentileOf(sorted, policy.bullPercentile),
    sampleSize: valid.length,
    from: dates[0],
    to: dates.at(-1)!,
    sampling: 'month_end',
  };
}

/**
 * Month-end P/E per symbol from the stored official valuation documents, for
 * the `peHistoryMonths` calendar months ending at `asOf`. Both boards are read,
 * so a stock that moved from TPEx to TWSE keeps its history.
 */
export function loadPeHistory(
  dataDir: DeskDataDir,
  asOf: IsoDate,
  symbols: ReadonlySet<Symbol4>,
  months: number = DESK_POLICY.valuation.peHistoryMonths,
): Map<Symbol4, PeHistory> {
  const firstMonth = addCalendarMonths(`${asOf.slice(0, 7)}-01`, -(months - 1)).slice(0, 7);
  const out = new Map<Symbol4, PeHistory>([...symbols].map((symbol) => [symbol, { observations: [], blankMonths: 0 }]));
  const byMonth = new Map<string, Map<Symbol4, { row: ValuationRow; date: IsoDate }>>();
  for (const board of MARKET_BOARDS as readonly MarketBoard[]) {
    const complete = listDailyDocs(dataDir, 'valuation', board).filter((date) => date <= asOf && date.slice(0, 7) >= firstMonth);
    // Walk newest first and keep the first complete document per month.
    const taken = new Set<string>();
    for (const date of complete) {
      const month = date.slice(0, 7);
      if (taken.has(month)) continue;
      const doc = loadDailyDoc<ValuationRow>(dataDir, 'valuation', board, date);
      if (doc?.status !== 'complete') continue;
      taken.add(month);
      const rows = byMonth.get(month) ?? new Map<Symbol4, { row: ValuationRow; date: IsoDate }>();
      for (const row of doc.rows) {
        const seen = rows.get(row.symbol);
        if (symbols.has(row.symbol) && (!seen || date > seen.date)) rows.set(row.symbol, { row, date });
      }
      byMonth.set(month, rows);
    }
  }
  for (const [, rows] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
    for (const [symbol, { row, date }] of rows) {
      const history = out.get(symbol)!;
      if (row.pe !== null && Number.isFinite(row.pe) && row.pe > 0) history.observations.push({ date, pe: row.pe });
      else history.blankMonths += 1;
    }
  }
  return out;
}
