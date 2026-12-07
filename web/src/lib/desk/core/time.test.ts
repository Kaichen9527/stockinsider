import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCalendarDays,
  addCalendarMonths,
  assertIsoDate,
  calendarDaysBetween,
  isIsoDate,
  localTimeToMinutes,
  taipeiDate,
  taipeiInstant,
  taipeiTime,
  taipeiTimestamp,
  weekdayOf,
} from './time.ts';

test('taipeiDate crosses midnight at UTC+8, not UTC', () => {
  assert.equal(taipeiDate(new Date('2026-12-06T15:59:59Z')), '2026-12-06');
  assert.equal(taipeiDate(new Date('2026-12-06T16:00:00Z')), '2026-12-07');
  assert.equal(taipeiTime(new Date('2026-12-06T16:00:00Z')), '00:00');
  assert.equal(taipeiTime(new Date('2026-12-07T05:30:00Z')), '13:30');
});

test('taipeiTimestamp is an ISO string with +08:00', () => {
  assert.equal(taipeiTimestamp(new Date('2026-12-07T13:35:07.900Z')), '2026-12-07T21:35:07+08:00');
});

test('taipeiInstant is the inverse of the Taipei wall clock', () => {
  const instant = taipeiInstant('2026-12-07', '21:35');
  assert.equal(instant.toISOString(), '2026-12-07T13:35:00.000Z');
  assert.equal(taipeiDate(instant), '2026-12-07');
  assert.equal(taipeiTime(instant), '21:35');
  assert.throws(() => taipeiInstant('2026-12-07', '25:00'));
});

test('isIsoDate accepts only real calendar dates', () => {
  assert.ok(isIsoDate('2028-02-29'));
  assert.ok(!isIsoDate('2027-02-29'));
  assert.ok(!isIsoDate('2026-13-01'));
  assert.ok(!isIsoDate('2026-1-1'));
  assert.ok(!isIsoDate(20261207));
  assert.throws(() => assertIsoDate('nope'), /desk_date_invalid/u);
});

test('day arithmetic and weekday', () => {
  assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addCalendarDays('2026-03-01', -1), '2026-02-28');
  assert.equal(calendarDaysBetween('2026-12-01', '2026-12-07'), 6);
  assert.equal(calendarDaysBetween('2026-12-07', '2026-12-01'), -6);
  assert.equal(weekdayOf('2026-12-07'), 1); // Monday
  assert.equal(weekdayOf('2026-12-06'), 0); // Sunday
});

test('month shift clamps to the target month length', () => {
  assert.equal(addCalendarMonths('2026-08-31', 6), '2027-02-28');
  assert.equal(addCalendarMonths('2026-12-07', 6), '2027-06-07');
  assert.equal(addCalendarMonths('2026-01-31', -2), '2025-11-30');
  assert.throws(() => addCalendarMonths('2026-02-30', 1), /desk_date_invalid/u);
  assert.throws(() => addCalendarMonths('bad', 1), /desk_date_invalid/u);
  assert.throws(() => taipeiDate(Number.NaN), /desk_instant_invalid/u);
});

test('localTimeToMinutes', () => {
  assert.equal(localTimeToMinutes('13:30'), 810);
  assert.throws(() => localTimeToMinutes('1330'));
});
