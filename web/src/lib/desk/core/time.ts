/**
 * Asia/Taipei date utilities. Taiwan has no daylight-saving time (UTC+8 all year),
 * so fixed-offset arithmetic is exact and needs no Intl or timezone database.
 * All dates are ISO `YYYY-MM-DD` strings naming a Taipei calendar day.
 */

export const TAIPEI_TIME_ZONE = 'Asia/Taipei';
export const TAIPEI_OFFSET_MINUTES = 8 * 60;
const MS_PER_DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const LOCAL_TIME = /^(\d{2}):(\d{2})$/u;

export type IsoDate = string;

export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function assertIsoDate(value: unknown, label = 'date'): IsoDate {
  if (!isIsoDate(value)) throw new Error(`desk_${label}_invalid: expected a real YYYY-MM-DD date, got ${JSON.stringify(value)}`);
  return value;
}

function dateToUtcMs(date: IsoDate): number {
  assertIsoDate(date);
  return Date.parse(`${date}T00:00:00Z`);
}

function toMs(instant: Date | number): number {
  const ms = instant instanceof Date ? instant.getTime() : instant;
  if (!Number.isFinite(ms)) throw new Error('desk_instant_invalid');
  return ms;
}

/** Taipei calendar date of an instant. */
export function taipeiDate(instant: Date | number): IsoDate {
  return new Date(toMs(instant) + TAIPEI_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** Taipei wall-clock `HH:MM` of an instant. */
export function taipeiTime(instant: Date | number): string {
  return new Date(toMs(instant) + TAIPEI_OFFSET_MINUTES * 60_000).toISOString().slice(11, 16);
}

/** ISO-8601 timestamp with explicit `+08:00` offset, second precision. */
export function taipeiTimestamp(instant: Date | number): string {
  const shifted = new Date(toMs(instant) + TAIPEI_OFFSET_MINUTES * 60_000).toISOString();
  return `${shifted.slice(0, 19)}+08:00`;
}

/** The instant at which a Taipei wall-clock date + `HH:MM` occurs. */
export function taipeiInstant(date: IsoDate, localTime = '00:00'): Date {
  const match = LOCAL_TIME.exec(localTime);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`desk_time_invalid: ${localTime}`);
  return new Date(dateToUtcMs(date) + (Number(match[1]) * 60 + Number(match[2]) - TAIPEI_OFFSET_MINUTES) * 60_000);
}

/** Minutes since local midnight for an `HH:MM` string. */
export function localTimeToMinutes(localTime: string): number {
  const match = LOCAL_TIME.exec(localTime);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`desk_time_invalid: ${localTime}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export function addCalendarDays(date: IsoDate, days: number): IsoDate {
  if (!Number.isInteger(days)) throw new Error('desk_days_invalid');
  return new Date(dateToUtcMs(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function calendarDaysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((dateToUtcMs(to) - dateToUtcMs(from)) / MS_PER_DAY);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(date: IsoDate): number {
  return new Date(dateToUtcMs(date)).getUTCDay();
}

/** Calendar-month shift, clamping the day to the target month's length. */
export function addCalendarMonths(date: IsoDate, months: number): IsoDate {
  assertIsoDate(date);
  if (!Number.isInteger(months)) throw new Error('desk_months_invalid');
  const [year, month, day] = date.split('-').map(Number);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = ((index % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}
