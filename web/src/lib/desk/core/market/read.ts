/**
 * Read side of the stored market data: official calendar, per-symbol
 * disposition / suspension status, and a coverage summary per dataset.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveDeskPath, type DeskDataDir } from '../data-dir.ts';
import type { TradingCalendar } from '../calendar.ts';
import type { IsoDate, MarketBoard } from '../types.ts';
import { calendarFromDocs } from './ingest.ts';
import { MARKET_ROOT, calendarPath, dailyPath, listDailyDocs, listMonthlyDocs, monthlyPath, peekMarketDoc, readMarketDoc } from './store.ts';
import {
  DAILY_DATASETS,
  MARKET_BOARDS,
  MONTHLY_DATASETS,
  type CalendarRow,
  type DailyDataset,
  type DispositionEvent,
  type MarketDoc,
  type MonthlyDataset,
  type SuspensionEvent,
} from './types.ts';

/** Official calendar from stored holiday schedules plus exchange-reported unscheduled closures. */
export function loadMarketCalendar(dataDir: DeskDataDir): TradingCalendar {
  const root = resolveDeskPath(dataDir, path.join(MARKET_ROOT, 'calendar', 'TWSE'));
  const docs: MarketDoc<CalendarRow>[] = [];
  if (fs.existsSync(root)) {
    for (const file of fs.readdirSync(root)) {
      if (!/^\d{4}\.json$/u.test(file)) continue;
      const doc = readMarketDoc<CalendarRow>(dataDir, calendarPath('TWSE', Number(file.slice(0, 4))));
      if (doc) docs.push(doc);
    }
  }
  const unscheduled = listDailyDocs(dataDir, 'prices', 'TWSE').filter(
    (date) => peekMarketDoc(dataDir, dailyPath('prices', 'TWSE', date))?.status === 'no_session',
  );
  return calendarFromDocs(docs, unscheduled);
}

export function loadDailyDoc<Row>(dataDir: DeskDataDir, dataset: DailyDataset, board: MarketBoard, date: IsoDate): MarketDoc<Row> | null {
  return readMarketDoc<Row>(dataDir, dailyPath(dataset, board, date));
}

function loadMonthlyRows<Row>(dataDir: DeskDataDir, dataset: MonthlyDataset, board: MarketBoard): Row[] {
  const rows: Row[] = [];
  for (const month of listMonthlyDocs(dataDir, dataset, board)) {
    const doc = readMarketDoc<Row>(dataDir, monthlyPath(dataset, board, month));
    if (doc?.status === 'complete') rows.push(...doc.rows);
  }
  return rows;
}

export function loadDispositionEvents(dataDir: DeskDataDir): DispositionEvent[] {
  const seen = new Set<string>();
  const out: DispositionEvent[] = [];
  for (const board of MARKET_BOARDS) {
    for (const event of loadMonthlyRows<DispositionEvent>(dataDir, 'disposition', board)) {
      const key = `${event.symbol}|${event.start}|${event.end}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(event);
      }
    }
  }
  return out;
}

export function loadSuspensionEvents(dataDir: DeskDataDir): SuspensionEvent[] {
  const seen = new Set<string>();
  const out: SuspensionEvent[] = [];
  for (const board of MARKET_BOARDS) {
    // TPEx: only the newest *complete* snapshot (it supersedes older ones of the same year); a newer gap
    // file from a failed fetch must not hide it.
    const months = listMonthlyDocs(dataDir, 'suspension', board);
    const docs = months.map((month) => readMarketDoc<SuspensionEvent>(dataDir, monthlyPath('suspension', board, month)));
    const complete = docs.filter((doc): doc is MarketDoc<SuspensionEvent> => doc?.status === 'complete');
    for (const doc of board === 'TPEx' ? complete.slice(0, 1) : complete) {
      for (const event of doc.rows) {
        const key = `${event.symbol}|${event.suspendedFrom}|${event.resumedOn}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(event);
        }
      }
    }
  }
  return out;
}

export interface TradingStatus {
  disposition: DispositionEvent | null;
  suspension: SuspensionEvent | null;
}

/** Disposition / suspension in force for `symbol` on `date`. Pure. */
export function tradingStatusOn(
  symbol: string,
  date: IsoDate,
  dispositions: readonly DispositionEvent[],
  suspensions: readonly SuspensionEvent[],
): TradingStatus {
  const disposition = dispositions.find((event) => event.symbol === symbol && event.start <= date && date <= event.end) ?? null;
  const suspension =
    suspensions.find(
      (event) =>
        event.symbol === symbol &&
        (event.suspendedFrom === null ? event.resumedOn !== null && date < event.resumedOn : event.suspendedFrom <= date && (event.resumedOn === null || date < event.resumedOn)),
    ) ?? null;
  return { disposition, suspension };
}

export interface DatasetCoverage {
  dataset: string;
  board: MarketBoard;
  files: number;
  complete: number;
  completeFallback: number;
  noSession: number;
  gap: number;
  missing: number;
  earliest: string | null;
  latest: string | null;
  totalRows: number;
  latestRows: number | null;
  gapPeriods: string[];
}

/** Coverage of every dataset over `windowDates` (daily) and over the stored months (monthly). */
export function summarizeMarketData(dataDir: DeskDataDir, windowDates: readonly IsoDate[]): DatasetCoverage[] {
  const out: DatasetCoverage[] = [];
  for (const dataset of DAILY_DATASETS) {
    for (const board of MARKET_BOARDS) {
      const row: DatasetCoverage = { dataset, board, files: 0, complete: 0, completeFallback: 0, noSession: 0, gap: 0, missing: 0, earliest: null, latest: null, totalRows: 0, latestRows: null, gapPeriods: [] };
      for (const date of windowDates) {
        const doc = readMarketDoc(dataDir, dailyPath(dataset, board, date));
        if (!doc) {
          row.missing += 1;
          continue;
        }
        row.files += 1;
        if (doc.status === 'complete') {
          if (doc.authority === 'finmind_fallback') row.completeFallback += 1;
          else row.complete += 1;
          row.totalRows += doc.rowCount;
          row.earliest = row.earliest && row.earliest < date ? row.earliest : date;
          if (!row.latest || date > row.latest) {
            row.latest = date;
            row.latestRows = doc.rowCount;
          }
        } else if (doc.status === 'no_session') row.noSession += 1;
        else {
          row.gap += 1;
          row.gapPeriods.push(`${date}:${doc.gap?.reason ?? 'gap'}`);
        }
      }
      out.push(row);
    }
  }
  for (const dataset of MONTHLY_DATASETS) {
    for (const board of MARKET_BOARDS) {
      const row: DatasetCoverage = { dataset, board, files: 0, complete: 0, completeFallback: 0, noSession: 0, gap: 0, missing: 0, earliest: null, latest: null, totalRows: 0, latestRows: null, gapPeriods: [] };
      for (const month of listMonthlyDocs(dataDir, dataset, board)) {
        const doc = readMarketDoc(dataDir, monthlyPath(dataset, board, month));
        if (!doc) continue;
        row.files += 1;
        if (doc.status === 'complete') {
          row.complete += 1;
          row.totalRows += doc.rowCount;
          row.earliest = row.earliest && row.earliest < month ? row.earliest : (doc.coverageFrom ?? month);
          const through = doc.coversThrough ?? month;
          if (!row.latest || through > row.latest) {
            row.latest = through;
            row.latestRows = doc.rowCount;
          }
        } else {
          row.gap += 1;
          row.gapPeriods.push(`${month}:${doc.gap?.reason ?? 'gap'}`);
        }
      }
      out.push(row);
    }
  }
  return out;
}
