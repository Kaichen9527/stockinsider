/**
 * On-disk layout of the market data under DESK_DATA_DIR. One file per
 * (dataset, board, period) written atomically, so a re-run replaces a file
 * instead of appending rows: re-running never duplicates data.
 *
 *   market/daily/<dataset>/<board>/<YYYY>/<YYYY-MM-DD>.json
 *   market/monthly/<dataset>/<board>/<YYYY-MM>.json
 *   market/calendar/<board>/<YYYY>.json
 *   market/runs/<timestamp>-ingest.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../data-dir.ts';
import { stableStringify } from '../format.ts';
import type { MarketBoard } from '../types.ts';
import type { DailyDataset, MarketAuthority, MarketDoc, MarketDocStatus, MonthlyDataset } from './types.ts';

export const MARKET_ROOT = 'market';

export function dailyPath(dataset: DailyDataset, board: MarketBoard, date: string): string {
  return path.join(MARKET_ROOT, 'daily', dataset, board, date.slice(0, 4), `${date}.json`);
}

export function monthlyPath(dataset: MonthlyDataset, board: MarketBoard, month: string): string {
  return path.join(MARKET_ROOT, 'monthly', dataset, board, `${month}.json`);
}

export function calendarPath(board: MarketBoard, year: number): string {
  return path.join(MARKET_ROOT, 'calendar', board, `${year}.json`);
}

export function runReportPath(stamp: string): string {
  return path.join(MARKET_ROOT, 'runs', `${stamp.replace(/[:+]/gu, '').replace(/\.\d+/u, '')}-ingest.json`);
}

export function readMarketDoc<Row = unknown>(dataDir: DeskDataDir, relativePath: string): MarketDoc<Row> | null {
  const target = resolveDeskPath(dataDir, relativePath);
  let text: string;
  try {
    text = fs.readFileSync(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const doc = JSON.parse(text) as MarketDoc<Row>;
    return doc && doc.kind === 'desk-market-data' ? doc : null;
  } catch {
    // A torn / hand-edited file is treated as absent and re-acquired.
    return null;
  }
}

export interface MarketDocPeek {
  status: MarketDocStatus;
  authority: MarketAuthority | null;
}

const PEEK_BYTES = 4_096;

/**
 * Status and authority of a stored document without parsing its rows. Documents
 * are written with sorted keys, so `authority` sits near the start and `status`
 * near the end; anything unexpected falls back to a full parse.
 */
export function peekMarketDoc(dataDir: DeskDataDir, relativePath: string): MarketDocPeek | null {
  const target = resolveDeskPath(dataDir, relativePath);
  let fd: number;
  try {
    fd = fs.openSync(target, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const full = (): MarketDocPeek | null => {
    const doc = readMarketDoc(dataDir, relativePath);
    return doc ? { status: doc.status, authority: doc.authority } : null;
  };
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= PEEK_BYTES * 2) return full();
    const head = Buffer.alloc(PEEK_BYTES);
    const tail = Buffer.alloc(PEEK_BYTES);
    fs.readSync(fd, head, 0, PEEK_BYTES, 0);
    fs.readSync(fd, tail, 0, PEEK_BYTES, size - PEEK_BYTES);
    const headText = head.toString('utf8');
    const tailText = tail.toString('utf8');
    const authority = /"authority":(?:null|"(official_primary|official_derived|finmind_fallback)")/u.exec(headText);
    const statuses = [...tailText.matchAll(/"status":"(complete|gap|no_session)"/gu)];
    if (!authority || statuses.length !== 1 || !headText.includes('"kind":"desk-market-data"') || !tailText.endsWith('}\n')) return full();
    return { status: statuses[0][1] as MarketDocStatus, authority: (authority[1] as MarketAuthority | undefined) ?? null };
  } finally {
    fs.closeSync(fd);
  }
}

/** Compact, key-sorted JSON (market files are large; diffs are not the point here). */
export function writeMarketDoc(dataDir: DeskDataDir, relativePath: string, doc: MarketDoc): string {
  if (doc.status !== 'complete' && doc.rows.length > 0) throw new Error('desk_market_gap_with_rows');
  if (doc.rowCount !== doc.rows.length) throw new Error('desk_market_row_count_mismatch');
  return writeDeskFile(dataDir, relativePath, `${stableStringify(doc)}\n`);
}

/** All documents of one daily dataset/board, newest first. */
export function listDailyDocs(dataDir: DeskDataDir, dataset: DailyDataset, board: MarketBoard): string[] {
  const root = resolveDeskPath(dataDir, path.join(MARKET_ROOT, 'daily', dataset, board));
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  for (const year of fs.readdirSync(root)) {
    const dir = path.join(root, year);
    if (!/^\d{4}$/u.test(year) || !fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir)) if (/^\d{4}-\d{2}-\d{2}\.json$/u.test(file)) out.push(file.slice(0, 10));
  }
  return out.sort().reverse();
}

export function listMonthlyDocs(dataDir: DeskDataDir, dataset: MonthlyDataset, board: MarketBoard): string[] {
  const root = resolveDeskPath(dataDir, path.join(MARKET_ROOT, 'monthly', dataset, board));
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((file) => /^\d{4}-\d{2}\.json$/u.test(file))
    .map((file) => file.slice(0, 7))
    .sort()
    .reverse();
}
