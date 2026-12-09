/** Barrier order and horizon arithmetic on invented paths; no real quotes. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTradingCalendar } from '../core/calendar.ts';
import { firstTouch, horizonResults, type PathPoint } from './evaluate.ts';

const ENTRY = '2026-09-01';
const calendar = createTradingCalendar();
const day = (n: number) => calendar.shiftTradingDays(ENTRY, n);

/** `count` flat sessions at 100 after the entry day. */
const flat = (count: number): PathPoint[] => Array.from({ length: count }, (_, i) => ({ date: day(i + 1), status: 'bar', open: 100, high: 101, low: 99, close: 100 }));
const bar = (path: PathPoint[], n: number, values: { open?: number; high?: number; low?: number; close?: number }) => {
  path[n - 1] = { date: day(n), status: 'bar', open: 100, high: 101, low: 99, close: 100, ...values };
  return path;
};

test('+20% first is a success with its date; -15% first is a failure', () => {
  const up = bar(bar(flat(25), 3, { high: 120 }), 8, { low: 80 });
  assert.deepEqual(firstTouch(100, up), { state: 'success', date: day(3), day: 3, observed: 'range' });
  const down = bar(bar(flat(25), 4, { low: 85 }), 6, { high: 130 });
  assert.deepEqual(firstTouch(100, down), { state: 'failure', date: day(4), day: 4, observed: 'range' });
});

test('the barriers are inclusive, also for prices that float scaling puts a hair off', () => {
  assert.equal(firstTouch(100, bar(flat(20), 1, { high: 119.99 })).state, 'not_hit');
  assert.equal(firstTouch(100, bar(flat(20), 1, { low: 85.01 })).state, 'not_hit');
  const level = (entry: number, high: number, low: number): PathPoint[] => [{ date: day(1), status: 'bar', open: entry, high, low, close: entry }];
  assert.equal(firstTouch(33.5, level(33.5, 40.2, 33)).state, 'success');
  assert.equal(firstTouch(47, level(47, 47.5, 39.95)).state, 'failure');
});

test('both barriers on one day: the open decides when it can, otherwise indeterminate', () => {
  assert.equal(firstTouch(100, bar(flat(20), 2, { high: 121, low: 84 })).state, 'indeterminate');
  assert.deepEqual(firstTouch(100, bar(flat(20), 2, { open: 121, high: 122, low: 84 })), { state: 'success', date: day(2), day: 2, observed: 'open' });
  assert.deepEqual(firstTouch(100, bar(flat(20), 2, { open: 84, high: 121, low: 83 })), { state: 'failure', date: day(2), day: 2, observed: 'open' });
});

test('not yet expired is pending, never a failure; expiry without a touch is not_hit', () => {
  assert.equal(firstTouch(100, []).state, 'pending');
  assert.equal(firstTouch(100, flat(19)).state, 'pending');
  assert.equal(firstTouch(100, flat(20)).state, 'not_hit');
  // Day 21 is outside the window.
  assert.equal(firstTouch(100, bar(flat(21), 21, { high: 150 })).state, 'not_hit');
  assert.equal(firstTouch(100, bar(flat(20), 20, { high: 150 })).state, 'success');
});

test('a missing day stops the labelling; a day without trades does not', () => {
  const gap = bar(flat(20), 6, { high: 125 });
  gap[2] = { date: day(3), status: 'missing' };
  assert.deepEqual(firstTouch(100, gap), { state: 'data_gap', date: day(3), day: 3, observed: null });
  const halted = bar(flat(20), 6, { high: 125 });
  halted[2] = { date: day(3), status: 'no_trade' };
  assert.equal(firstTouch(100, halted).state, 'success');
  assert.equal(firstTouch(100, flat(20).map((point) => ({ date: point.date, status: 'no_trade' as const }))).state, 'data_gap');
  assert.equal(firstTouch(null, flat(20)).state, 'data_gap');
});

test('5/20/60-day returns and excess over the index, from the entry close', () => {
  const path = bar(bar(flat(60), 5, { close: 110 }), 20, { close: 90 });
  const index = new Map([[ENTRY, 1000], [day(5), 1020], [day(20), 950], [day(60), 1000]]);
  const results = horizonResults({ entryDate: ENTRY, entryClose: 100, path, indexClose: (date) => index.get(date) ?? null });
  assert.deepEqual(results.map((item) => [item.days, item.state, item.date, item.return, item.marketReturn, item.excess]), [
    [5, 'ready', day(5), 0.1, 0.02, 0.08],
    [20, 'ready', day(20), -0.1, -0.05, -0.05],
    [60, 'ready', day(60), 0, 0, 0],
  ]);
});

test('horizons not reached are pending; gaps and halts are named, never filled', () => {
  const path = flat(20);
  path[4] = { date: day(5), status: 'no_trade' };
  path[19] = { date: day(20), status: 'missing' };
  const results = horizonResults({ entryDate: ENTRY, entryClose: 100, path, indexClose: () => null });
  assert.deepEqual(results.map((item) => [item.days, item.state, item.return]), [[5, 'no_quote', null], [20, 'data_gap', null], [60, 'pending', null]]);
  const noIndex = horizonResults({ entryDate: ENTRY, entryClose: 100, path: flat(5), indexClose: () => null });
  assert.deepEqual([noIndex[0].return, noIndex[0].marketReturn, noIndex[0].excess], [0, null, null]);
});
