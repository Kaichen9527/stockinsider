/** Invented flat price series for the launched-scan tests; no real quotes. */
import { createTradingCalendar } from '../core/calendar.ts';
import type { SessionRow } from './series.ts';

export const AS_OF = '2026-12-07';

/** `count` sessions ending on AS_OF: close 100, high 100, 1M shares, limits 104.5 / 85.5. */
export function flatRows(count: number, options: { symbol?: string; turnover?: number; asOf?: string } = {}): SessionRow[] {
  const symbol = options.symbol ?? '2330';
  return createTradingCalendar()
    .lastTradingDays(options.asOf ?? AS_OF, count)
    .map((date) => ({
      date,
      price: { symbol, name: `測試${symbol}`, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000, turnover: options.turnover ?? 100_000_000, trades: 100, noTrade: false },
      // A deliberately narrow upper limit, so 104.5 is a limit-up and 101..104 are not.
      limit: { symbol, limitUp: 104.5, limitDown: 85.5, reference: 100 },
    }));
}

export function setBar(
  rows: SessionRow[],
  index: number,
  values: { open?: number; high?: number; low?: number; close: number; volume?: number; limitUp?: number; reference?: number },
): void {
  const row = rows[index];
  const { close } = values;
  row.price = { ...row.price, open: values.open ?? close, high: values.high ?? close, low: values.low ?? Math.min(close, 100), close, volume: values.volume ?? 1_000_000 };
  // Keep the official band around the quote unless the test is about the band itself.
  const limitUp = values.limitUp ?? (close > 104.5 ? close + 5 : 104.5);
  row.limit = { symbol: row.price.symbol, limitUp, limitDown: Math.min(85.5, close - 5), reference: values.reference ?? rows[index - 1]?.price.close ?? null };
  // The next session's official reference is this close (no corporate action).
  const next = rows[index + 1]?.limit;
  if (next) next.reference = close;
}
