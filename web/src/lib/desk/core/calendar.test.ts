import assert from 'node:assert/strict';
import test from 'node:test';
import { createTradingCalendar } from './calendar.ts';

// 2026-12-07 is a Monday. Fictional closure on Wed 2026-12-09 exercises the closed-date path.
const calendar = createTradingCalendar({ closedDates: ['2026-12-09'] });

test('weekends and supplied closed dates are not trading days', () => {
  assert.ok(calendar.isTradingDay('2026-12-07'));
  assert.ok(!calendar.isTradingDay('2026-12-05'));
  assert.ok(!calendar.isTradingDay('2026-12-06'));
  assert.ok(!calendar.isTradingDay('2026-12-09'));
  assert.ok(calendar.closedDatesKnown);
  assert.ok(!createTradingCalendar().closedDatesKnown);
});

test('previous / next skip weekends and closures', () => {
  assert.equal(calendar.previousTradingDay('2026-12-07'), '2026-12-04');
  assert.equal(calendar.nextTradingDay('2026-12-08'), '2026-12-10');
  assert.equal(calendar.previousTradingDay('2026-12-10'), '2026-12-08');
});

test('shiftTradingDays counts trading days and snaps a non-trading start backwards', () => {
  assert.equal(calendar.shiftTradingDays('2026-12-07', 3), '2026-12-11');
  assert.equal(calendar.shiftTradingDays('2026-12-07', -1), '2026-12-04');
  assert.equal(calendar.shiftTradingDays('2026-12-06', 0), '2026-12-04');
  assert.equal(calendar.shiftTradingDays('2026-12-07', 0), '2026-12-07');
});

test('tradingDaysBetween is (from, to] and signed', () => {
  assert.equal(calendar.tradingDaysBetween('2026-12-04', '2026-12-11'), 4); // 7, 8, 10, 11
  assert.equal(calendar.tradingDaysBetween('2026-12-11', '2026-12-04'), -4);
  assert.equal(calendar.tradingDaysBetween('2026-12-07', '2026-12-07'), 0);
});

test('lastTradingDays returns N sessions oldest first', () => {
  assert.deepEqual(calendar.lastTradingDays('2026-12-10', 4), ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-10']);
  assert.deepEqual(calendar.lastTradingDays('2026-12-06', 2), ['2026-12-03', '2026-12-04']);
  assert.deepEqual(calendar.lastTradingDays('2026-12-06', 0), []);
});

test('latestClosedTradingDay waits for the 13:30 close', () => {
  const at = (iso: string) => new Date(iso);
  // Mon 2026-12-07 13:29 Taipei = 05:29Z -> session still open -> Friday
  assert.equal(calendar.latestClosedTradingDay(at('2026-12-07T05:29:00Z')), '2026-12-04');
  // Mon 13:30 Taipei -> today
  assert.equal(calendar.latestClosedTradingDay(at('2026-12-07T05:30:00Z')), '2026-12-07');
  // Sunday evening -> Friday
  assert.equal(calendar.latestClosedTradingDay(at('2026-12-06T14:00:00Z')), '2026-12-04');
  // Closed Wednesday afternoon -> Tuesday
  assert.equal(calendar.latestClosedTradingDay(at('2026-12-09T08:00:00Z')), '2026-12-08');
  // UTC date is still Monday but Taipei is already Tuesday 01:00 -> Monday close
  assert.equal(calendar.latestClosedTradingDay(at('2026-12-07T17:00:00Z')), '2026-12-07');
});

test('invalid inputs are rejected', () => {
  assert.throws(() => createTradingCalendar({ closedDates: ['2026-02-30'] }));
  assert.throws(() => calendar.isTradingDay('bad'));
  assert.throws(() => calendar.shiftTradingDays('2026-12-07', 1.5));
});
