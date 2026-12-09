/**
 * Read-only loader for the `/desk` page: the stored daily reports and debate
 * run records under DESK_DATA_DIR. Never writes, never fetches. Every problem
 * (no data dir, no report, unreadable file) comes back as a named gap so the
 * page shows it instead of inventing content.
 */
import fs from 'node:fs';
import { resolveDeskDataDir, resolveDeskPath, type DeskDataDir } from '../core/data-dir.ts';
import { isIsoDate, type IsoDate } from '../core/time.ts';
import type { DeskReport } from '../core/types.ts';
import { DEBATE_ROOT, isDebateRunRecord, type DebateRunRecord } from '../debate/record.ts';

export interface DeskPageData {
  /** Set when DESK_DATA_DIR is refused or unavailable; nothing else was read. */
  dataDirError: string | null;
  /** Report dates available, newest first. */
  dates: IsoDate[];
  /** Date shown; null when no report exists. */
  date: IsoDate | null;
  report: DeskReport | null;
  /** Why `report` is null although a date was asked for or exists. */
  reportError: string | null;
  debates: DebateRunRecord[];
  /** Debate files that could not be read. */
  debateErrors: string[];
}

/** Same as `funnel/run.ts` REPORT_ROOT (parity-tested); not imported so the page bundle stays free of the pipeline. */
export const REPORT_ROOT = 'reports';

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function listReportDates(dataDir: DeskDataDir): IsoDate[] {
  const root = resolveDeskPath(dataDir, REPORT_ROOT);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((name) => isIsoDate(name) && fs.existsSync(resolveDeskPath(dataDir, REPORT_ROOT, name, 'report.json')))
    .sort()
    .reverse() as IsoDate[];
}

export function readReport(dataDir: DeskDataDir, date: IsoDate): { report: DeskReport | null; error: string | null } {
  const file = resolveDeskPath(dataDir, REPORT_ROOT, date, 'report.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DeskReport>;
    if (parsed?.kind !== 'desk-report') return { report: null, error: `${REPORT_ROOT}/${date}/report.json 不是研究台日報（kind=${String(parsed?.kind)}）` };
    return { report: parsed as DeskReport, error: null };
  } catch (error) {
    return { report: null, error: `${REPORT_ROOT}/${date}/report.json 無法讀取：${errorText(error)}` };
  }
}

export function readDebates(dataDir: DeskDataDir): { debates: DebateRunRecord[]; errors: string[] } {
  const root = resolveDeskPath(dataDir, DEBATE_ROOT);
  if (!fs.existsSync(root)) return { debates: [], errors: [] };
  const debates: DebateRunRecord[] = [];
  const errors: string[] = [];
  for (const name of fs.readdirSync(root).filter((file) => file.endsWith('.json')).sort()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(resolveDeskPath(dataDir, DEBATE_ROOT, name), 'utf8')) as unknown;
      if (isDebateRunRecord(parsed)) debates.push(parsed);
      else errors.push(`${DEBATE_ROOT}/${name} 不是辯論紀錄`);
    } catch (error) {
      errors.push(`${DEBATE_ROOT}/${name} 無法讀取：${errorText(error)}`);
    }
  }
  debates.sort((a, b) => b.runAt.localeCompare(a.runAt));
  return { debates, errors };
}

export interface LoadDeskPageOptions {
  env?: Record<string, string | undefined>;
  /** Requested report date (`?date=`); default = latest. */
  date?: string | null;
  /** Test seam for the data-dir guard. */
  resolveDataDir?: () => DeskDataDir;
}

export function loadDeskPage(options: LoadDeskPageOptions = {}): DeskPageData {
  const empty: DeskPageData = { dataDirError: null, dates: [], date: null, report: null, reportError: null, debates: [], debateErrors: [] };
  let dataDir: DeskDataDir;
  try {
    dataDir = options.resolveDataDir ? options.resolveDataDir() : resolveDeskDataDir({ env: options.env ?? process.env });
    if (!fs.existsSync(dataDir)) return { ...empty, dataDirError: `資料目錄 ${dataDir} 不存在：先執行 \`npm run desk -- run\`` };
  } catch (error) {
    return { ...empty, dataDirError: errorText(error) };
  }

  const dates = listReportDates(dataDir);
  const { debates, errors: debateErrors } = readDebates(dataDir);
  const requested = options.date?.trim() || null;
  if (requested && !(isIsoDate(requested) && dates.includes(requested as IsoDate))) {
    return { ...empty, dates, debates, debateErrors, reportError: `沒有 ${requested} 的日報` };
  }
  const date = (requested as IsoDate | null) ?? dates[0] ?? null;
  if (!date) return { ...empty, dates, debates, debateErrors, reportError: '尚無日報：執行 `npm run desk -- run` 產生第一份' };
  const { report, error } = readReport(dataDir, date);
  return { dataDirError: null, dates, date, report, reportError: error, debates, debateErrors };
}
