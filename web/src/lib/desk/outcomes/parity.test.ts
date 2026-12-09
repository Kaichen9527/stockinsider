/**
 * The desk's first-touch order must agree with `vnext/launch-outcomes.ts`, whose
 * concept it reuses. It skips where that module cannot load.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTradingCalendar } from '../core/calendar.ts';
import { firstTouch, type BarrierState, type PathPoint } from './evaluate.ts';

const original = await import('../../vnext/launch-outcomes.ts').catch(() => null);

const ENTRY = '2026-09-01';
const calendar = createTradingCalendar();
const HASH = 'a'.repeat(64);
const RUN = '00000000-0000-4000-8000-000000000001';
const STATE: Record<string, BarrierState> = { up_first: 'success', down_first: 'failure', order_unknown: 'indeterminate', not_hit: 'not_hit', pending: 'pending', price_data_gap: 'data_gap' };

type Quote = [open: number, high: number, low: number, close: number] | null;

function theirs(quotes: Quote[]) {
  const dates = Array.from({ length: quotes.length }, (_, i) => calendar.shiftTradingDays(ENTRY, i + 1));
  const result = original!.evaluateLaunchOutcome({
    scope: 'historical_price_replay',
    signal: { rankingRunId: RUN, firstRankingRunId: RUN, symbol: '2330', market: 'TWSE', session: ENTRY, cutoff: `${ENTRY}T21:30:00+08:00`, inputHash: HASH, priceRevision: HASH, rawClose: '100', normalizedClose: '100' },
    asOf: '2027-01-29T21:30:00+08:00', calendarRevision: HASH, basisRevision: HASH, opening: null,
    sessions: dates.map((session) => ({ session, openAt: `${session}T09:00:00+08:00`, closeAt: `${session}T13:30:00+08:00`, knownAt: `${session}T14:00:00+08:00`, status: 'completed' as const })),
    bars: quotes.flatMap((quote, i) => {
      if (!quote) return [];
      const [open, high, low, close] = quote.map(String);
      return [{ session: dates[i], availableAt: `${dates[i]}T14:00:00+08:00`, priceRevision: HASH, basisRevision: HASH, rawOpen: open, open, high, low, close }];
    }),
  });
  return result.research.barrier20;
}

function ours(quotes: Quote[]) {
  const path: PathPoint[] = quotes.map((quote, i) => {
    const date = calendar.shiftTradingDays(ENTRY, i + 1);
    return quote ? { date, status: 'bar', open: quote[0], high: quote[1], low: quote[2], close: quote[3] } : { date, status: 'missing' };
  });
  return firstTouch(100, path);
}

const FLAT: Quote = [100, 101, 99, 100];
const days = (count: number, at: Record<number, Quote> = {}) => Array.from({ length: count }, (_, i) => (i + 1 in at ? at[i + 1] : FLAT));

test('first-touch order matches vnext/launch-outcomes', { skip: !original }, () => {
  const scenarios: Array<[string, Quote[]]> = [
    ['up first', days(20, { 3: [100, 120, 99, 110], 5: [100, 101, 80, 90] })],
    ['down first', days(20, { 2: [100, 101, 85, 90] })],
    ['both, order unknown', days(20, { 4: [100, 121, 84, 100] })],
    ['open settles up', days(20, { 4: [120, 121, 84, 100] })],
    ['open settles down', days(20, { 4: [85, 121, 84, 100] })],
    ['just inside', days(20, { 4: [100, 119.99, 85.01, 100] })],
    ['expired untouched', days(20)],
    ['not expired', days(12)],
    ['gap before a touch', days(20, { 3: null, 6: [100, 130, 99, 120] })],
    ['touch before a gap', days(20, { 3: [100, 130, 99, 120], 6: null })],
  ];
  for (const [name, quotes] of scenarios) {
    const expected = theirs(quotes);
    const actual = ours(quotes);
    assert.equal(actual.state, STATE[expected.state], name);
    assert.deepEqual([actual.date, actual.day], [expected.session, expected.position], name);
  }
});
