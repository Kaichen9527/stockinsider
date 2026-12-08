/**
 * Taiwan trading calendar.
 *
 * A trading day is a Monday-Friday that is not in the supplied closed-date set.
 * This module deliberately ships NO hard-coded holiday list: exchange closures
 * are published yearly and an invented list would silently rot. The data-ingest
 * card (STOCK-502) supplies the official closed dates; until then callers get a
 * weekday-only calendar and `closedDatesKnown` makes that visible.
 */
import { DESK_POLICY } from './policy.ts';
import {
  addCalendarDays,
  addCalendarMonths,
  assertIsoDate,
  localTimeToMinutes,
  taipeiDate,
  taipeiTime,
  weekdayOf,
  type IsoDate,
} from './time.ts';

const MAX_SCAN_DAYS = 3_700;

export interface TradingCalendar {
  /** True when official closed dates were supplied; false = weekday-only fallback. */
  readonly closedDatesKnown: boolean;
  isTradingDay(date: IsoDate): boolean;
  /** Latest trading day strictly before `date`. */
  previousTradingDay(date: IsoDate): IsoDate;
  /** Earliest trading day strictly after `date`. */
  nextTradingDay(date: IsoDate): IsoDate;
  /** Move `count` trading days from `date` (negative = backwards). `date` need not be a trading day: 0 snaps backwards to the latest trading day on or before it. */
  shiftTradingDays(date: IsoDate, count: number): IsoDate;
  /** Number of trading days in (from, to]: positive when `to` is later. */
  tradingDaysBetween(from: IsoDate, to: IsoDate): number;
  /** The last `count` trading days ending on or before `endDate`, oldest first. */
  lastTradingDays(endDate: IsoDate, count: number): IsoDate[];
  /** Latest trading day whose regular session has closed at `now` (Taipei clock). */
  latestClosedTradingDay(now: Date | number): IsoDate;
}

export interface TradingCalendarOptions {
  /** Official exchange closure dates (holidays, typhoon days, ...). */
  closedDates?: Iterable<string>;
  /** Overrides the policy session close, `HH:MM` Asia/Taipei. */
  marketCloseLocalTime?: string;
}

export function createTradingCalendar(options: TradingCalendarOptions = {}): TradingCalendar {
  const closed = new Set<string>();
  for (const date of options.closedDates ?? []) closed.add(assertIsoDate(date, 'closed_date'));
  const closeMinutes = localTimeToMinutes(options.marketCloseLocalTime ?? DESK_POLICY.schedule.marketCloseLocalTime);

  const isTradingDay = (date: IsoDate): boolean => {
    assertIsoDate(date);
    const weekday = weekdayOf(date);
    return weekday !== 0 && weekday !== 6 && !closed.has(date);
  };

  const step = (date: IsoDate, direction: 1 | -1): IsoDate => {
    let cursor = assertIsoDate(date);
    for (let guard = 0; guard < MAX_SCAN_DAYS; guard += 1) {
      cursor = addCalendarDays(cursor, direction);
      if (isTradingDay(cursor)) return cursor;
    }
    throw new Error('desk_calendar_no_trading_day_in_range');
  };

  const onOrBefore = (date: IsoDate): IsoDate => (isTradingDay(date) ? date : step(date, -1));

  const shiftTradingDays = (date: IsoDate, count: number): IsoDate => {
    if (!Number.isInteger(count)) throw new Error('desk_trading_days_invalid');
    let cursor = onOrBefore(assertIsoDate(date));
    for (let i = 0; i < Math.abs(count); i += 1) cursor = step(cursor, count > 0 ? 1 : -1);
    return cursor;
  };

  return {
    closedDatesKnown: closed.size > 0,
    isTradingDay,
    previousTradingDay: (date) => step(date, -1),
    nextTradingDay: (date) => step(date, 1),
    shiftTradingDays,
    tradingDaysBetween(from, to) {
      assertIsoDate(from, 'from');
      assertIsoDate(to, 'to');
      if (from === to) return 0;
      const forward = from < to;
      const [start, end] = forward ? [from, to] : [to, from];
      let count = 0;
      for (let cursor = addCalendarDays(start, 1), guard = 0; cursor <= end; cursor = addCalendarDays(cursor, 1)) {
        if (isTradingDay(cursor)) count += 1;
        if ((guard += 1) > MAX_SCAN_DAYS * 4) throw new Error('desk_calendar_range_too_large');
      }
      return forward ? count : -count;
    },
    lastTradingDays(endDate, count) {
      if (!Number.isInteger(count) || count < 0) throw new Error('desk_trading_days_invalid');
      const days: IsoDate[] = [];
      let cursor = onOrBefore(assertIsoDate(endDate));
      for (let i = 0; i < count; i += 1) {
        days.push(cursor);
        if (i < count - 1) cursor = step(cursor, -1);
      }
      return days.reverse();
    },
    latestClosedTradingDay(now) {
      const today = taipeiDate(now);
      const [hour, minute] = taipeiTime(now).split(':').map(Number);
      const sessionClosed = hour * 60 + minute >= closeMinutes;
      if (isTradingDay(today) && sessionClosed) return today;
      return step(today, -1);
    },
  };
}

/** Due date of `month`'s (`YYYY-MM`) revenue: `filingDay` of the next month, moved past closed days. */
export function revenueDeadline(month: string, filingDay: number, calendar: TradingCalendar): IsoDate {
  const nominal = `${addCalendarMonths(`${month}-01`, 1).slice(0, 7)}-${String(filingDay).padStart(2, '0')}`;
  return calendar.isTradingDay(nominal) ? nominal : calendar.nextTradingDay(nominal);
}
