import assert from 'node:assert/strict';
import test from 'node:test';
import { createTradingCalendar } from '../core/calendar.ts';
import { evaluateLaunch } from './detect.ts';
import { AS_OF, flatRows, setBar } from './fixtures.test-fixture.ts';
import { adjustedSeries, limitsFrom } from './series.ts';

const windowOf = () => createTradingCalendar().lastTradingDays(AS_OF, 10);
const run = (rows: ReturnType<typeof flatRows>) => evaluateLaunch(rows, windowOf());

/** A breakout `after` sessions before the last one: prior highs are 100. */
function breakoutRows(after: number, holdClose = 102) {
  const rows = flatRows(80);
  const at = rows.length - 1 - after;
  setBar(rows, at, { close: 105, volume: 1_400_000 });
  for (let i = at + 1; i < rows.length; i += 1) setBar(rows, i, { close: holdClose, low: 99 });
  return { rows, date: rows[at].date };
}

test('a quiet stock with full history is not launched', () => {
  const result = run(flatRows(80));
  assert.deepEqual([result.state, result.reason, result.trigger], ['not_launched', 'no_trigger', null]);
  assert.equal(result.hold.points, 0);
});

test('an official limit-up close inside the window launches with its date and type', () => {
  const rows = flatRows(80);
  const at = rows.length - 10;
  setBar(rows, at, { close: 104.5 });
  const result = run(rows);
  assert.equal(result.state, 'launched');
  assert.deepEqual(result.trigger, { type: 'limit_up', date: rows[at].date });

  const outside = flatRows(80);
  setBar(outside, outside.length - 11, { close: 104.5 });
  assert.equal(run(outside).state, 'not_launched', 'the 11th session back is outside the window');

  const short = flatRows(80);
  setBar(short, short.length - 1, { close: 104 });
  assert.equal(run(short).state, 'not_launched', 'one tick under the official limit is not a limit-up');
});

test('volume breakout needs a close above the prior 25-day high and 1.4x the prior 50-day volume', () => {
  const rows = flatRows(80);
  setBar(rows, rows.length - 1, { close: 101, volume: 1_400_000 });
  assert.deepEqual(run(rows).trigger, { type: 'volume_breakout', date: AS_OF });

  setBar(rows, rows.length - 1, { close: 101, volume: 1_399_999 });
  assert.equal(run(rows).state, 'not_launched');
  setBar(rows, rows.length - 1, { close: 100, volume: 2_000_000 });
  assert.equal(run(rows).state, 'not_launched', 'equal to the high is not above it');
});

test('the 20-day turnover floor of NT$50M gates every trigger', () => {
  const rows = flatRows(80, { turnover: 49_999_999 });
  setBar(rows, rows.length - 1, { close: 104.5 });
  const result = run(rows);
  assert.deepEqual([result.state, result.reason], ['not_launched', 'turnover_below_floor']);
  const enough = flatRows(80, { turnover: 50_000_000 });
  setBar(enough, enough.length - 1, { close: 104.5 });
  assert.equal(run(enough).state, 'launched');
});

test('short history is not flagged and records insufficient_history', () => {
  for (const count of [5, 19, 50]) {
    const result = run(flatRows(count));
    assert.deepEqual([result.state, result.reason], ['insufficient_history', 'insufficient_history'], `${count} bars`);
    assert.equal(result.hold.points, null);
    assert.equal(result.hold.gap?.reason, 'insufficient_history');
  }
  const noTurnover = flatRows(19);
  setBar(noTurnover, noTurnover.length - 1, { close: 104.5 });
  assert.equal(run(noTurnover).state, 'insufficient_history', 'the turnover gate cannot be judged');

  const young = flatRows(30);
  setBar(young, young.length - 1, { close: 104.5 });
  const launched = run(young);
  assert.equal(launched.state, 'launched', 'the limit-up rule has what it needs');
  assert.ok(launched.notes.includes('volume_breakout: insufficient_history'));
});

// Regression: review #412 P1-1 — the hold component never scored.
test('#412 P1-1: a breakout held for 1 to 5 sessions scores the hold component', () => {
  for (const after of [1, 2, 3, 4, 5]) {
    const { rows, date } = breakoutRows(after);
    const result = run(rows);
    assert.deepEqual(result.hold, { name: 'hold_above_breakout', rawValue: after, points: 20 }, `held ${after}`);
    assert.deepEqual(result.trigger, { type: 'volume_breakout', date });
    assert.ok(result.reasons.some((reason) => reason.includes('守穩突破價 100') && reason.includes(`${after} 日`)));
  }
  assert.equal(run(breakoutRows(0).rows).hold.points, 0, 'the breakout day itself is not yet a hold');
  assert.equal(run(breakoutRows(6).rows).hold.points, 0, 'past 5 sessions');
  assert.equal(run(breakoutRows(3, 99.9).rows).hold.points, 0, 'closed back under the breakout price');
  assert.equal(run(breakoutRows(3, 100).rows).hold.points, 20, 'closing at the price still holds');
});

test('a second breakout today does not erase the hold of an earlier one', () => {
  const { rows } = breakoutRows(3);
  setBar(rows, rows.length - 1, { close: 108, volume: 3_000_000 });
  const result = run(rows);
  assert.equal(result.hold.rawValue, 3);
  assert.equal(result.breakout?.price, 100, 'the move is measured from the first held breakout');
});

test('wait markers: above MA20 by 15%, above the breakout by 10%, locked limit-up', () => {
  const extended = breakoutRows(3, 110.5).rows;
  assert.deepEqual(run(extended).waits, ['wait: above_breakout']);
  assert.deepEqual(run(breakoutRows(3, 110).rows).waits, [], 'exactly 10% is not over');

  const hot = flatRows(80);
  setBar(hot, hot.length - 1, { close: 120, limitUp: 130 });
  assert.ok(run(hot).waits.includes('wait: above_ma20'));

  const locked = flatRows(80);
  setBar(locked, locked.length - 1, { open: 104.5, high: 104.5, low: 104.5, close: 104.5 });
  const result = run(locked);
  assert.equal(result.state, 'launched', 'a locked stock stays eligible');
  assert.deepEqual(result.waits, ['wait: locked_limit_up']);
  assert.ok(result.atr! > 0);

  const traded = flatRows(80);
  setBar(traded, traded.length - 1, { open: 100, high: 104.5, low: 100, close: 104.5 });
  assert.deepEqual(run(traded).waits, []);
});

test('an ex-rights re-base is neither a crash nor a breakout; earlier bars follow the new reference', () => {
  const rows = flatRows(80);
  for (let i = 70; i < rows.length; i += 1) setBar(rows, i, { close: 50, high: 50.5, low: 49.5, volume: 2_000_000, reference: 50 });
  for (let i = 71; i < rows.length; i += 1) rows[i].limit = { symbol: '2330', ...band(50), reference: 50 };
  const series = adjustedSeries(rows);
  assert.deepEqual(series.rebasedOn, [rows[70].date]);
  assert.equal(series.truncatedAt, null);
  assert.equal(series.bars[0].close, 50);
  assert.equal(series.bars[0].volume, 2_000_000, 'a 2-for-1 re-base also re-bases shares');
  assert.equal(run(rows).state, 'not_launched');

  // TPEx publishes no reference: the re-base is read from the limits.
  const tpex = flatRows(80);
  for (const row of tpex) row.limit = { symbol: '2330', ...band(100), reference: null };
  for (let i = 70; i < tpex.length; i += 1) {
    setBar(tpex, i, { close: 95, high: 95.5, low: 94.5 });
    tpex[i].limit = { symbol: '2330', ...band(95), reference: null };
  }
  assert.deepEqual(adjustedSeries(tpex).rebasedOn, [tpex[70].date]);
  assert.ok(Math.abs(adjustedSeries(tpex).bars[0].close - 95) < 0.2);
});

test('rights-issue days use the lopsided official band; a jump outside it drops earlier bars', () => {
  const rows = flatRows(80);
  setBar(rows, 70, { close: 86, high: 100, low: 86 });
  rows[70].limit = { symbol: '2330', limitUp: 110, limitDown: 84, reference: 100 };
  assert.equal(adjustedSeries(rows).truncatedAt, null);

  const jump = flatRows(80);
  for (let i = 70; i < jump.length; i += 1) {
    setBar(jump, i, { close: 200, high: 201, low: 199 });
    jump[i].limit = null;
  }
  const series = adjustedSeries(jump);
  assert.equal(series.truncatedAt, jump[70].date);
  assert.equal(series.bars.length, 10);
  assert.equal(run(jump).state, 'insufficient_history');
});

test('no-limit sessions (0.01 floor) are never a limit-up', () => {
  const rows = flatRows(80);
  setBar(rows, rows.length - 1, { close: 150 });
  rows.at(-1)!.limit = { symbol: '2330', limitUp: 150, limitDown: 0.01, reference: 100 };
  assert.ok(!run(rows).triggers.some((trigger) => trigger.type === 'limit_up'));
});

test('limit prices round inward to the tick', () => {
  assert.deepEqual(limitsFrom(100), { up: 110, down: 90 });
  assert.deepEqual(limitsFrom(23), { up: 25.3, down: 20.7 });
  assert.deepEqual(limitsFrom(43.9), { up: 48.25, down: 39.55 });
});

function band(reference: number) {
  const { up, down } = limitsFrom(reference);
  return { limitUp: up, limitDown: down };
}
