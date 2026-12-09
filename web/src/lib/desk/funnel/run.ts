/**
 * `desk run`: the daily funnel end to end, then `reports/<date>/report.{json,md}`
 * and `reports/<date>/snapshot.json` under DESK_DATA_DIR.
 *
 * Order: market data ingest (skipped offline) -> source sync (only the sources
 * asked for) -> market exposure -> launched scan (reads source mentions) ->
 * anchored valuation -> timing -> cheap value -> synthesis -> outcome tracking.
 *
 * The launched scan, valuation and timing are the funnel itself: if one fails
 * the run fails and writes no report (no half-built Top 10). A failed ingest,
 * market call or cheap-value screen is recorded as a gap and the report is still
 * written from the stored data. Outcome tracking runs after the report is on disk;
 * its failure is logged and never undoes the report. Re-running a day overwrites that day's files and
 * compares against the latest snapshot strictly BEFORE the day, so re-runs agree.
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import type { FetchLike } from '../core/market/http.ts';
import { runMarketIngest, type IngestReport } from '../core/market/ingest.ts';
import { loadMarketCalendar } from '../core/market/read.ts';
import { assertIsoDate, type IsoDate } from '../core/time.ts';
import type { DeskReport, DeskSnapshot, SourceHealthLine } from '../core/types.ts';
import { runCheapValue, type CheapValueDocument } from '../cheap-value/run.ts';
import { runLaunchedScan, type LaunchedDocument } from '../launched/run.ts';
import { runOutcomes } from '../outcomes/run.ts';
import { runMarketRegime, type ExposureDocument } from '../regime/run.ts';
import { PLANNED_SOURCES, SOURCE_HEALTH_FILES } from '../sources/index.ts';
import { runTiming, type TimingDocument } from '../timing/run.ts';
import { runValuation, type ValuationDocument } from '../valuation/run.ts';
import { composeDailyReport, type FunnelPolicy } from './compose.ts';
import { renderDailyReport } from './render.ts';

export const REPORT_ROOT = 'reports';

/** Each step, replaceable in tests. */
export interface DailySteps {
  ingest: (input: { dataDir: DeskDataDir; now: () => Date; endDate?: IsoDate; finMindToken?: string | null }) => Promise<IngestReport>;
  market: (input: { dataDir: DeskDataDir; now: () => Date; date: IsoDate; offline: boolean; fetch?: FetchLike }) => Promise<{ document: ExposureDocument }>;
  launched: (input: { dataDir: DeskDataDir; now: () => Date; date: IsoDate }) => { document: LaunchedDocument };
  valuation: (input: { dataDir: DeskDataDir; now: () => Date; date: IsoDate }) => { document: ValuationDocument };
  timing: (input: { dataDir: DeskDataDir; now: () => Date; date: IsoDate }) => { document: TimingDocument };
  cheapValue: (input: { dataDir: DeskDataDir; now: () => Date; date: IsoDate }) => { document: CheapValueDocument };
  outcomes: (input: { dataDir: DeskDataDir; now: () => Date }) => { document: { records: readonly unknown[] } };
}

const DEFAULT_STEPS: DailySteps = {
  ingest: (input) => runMarketIngest(input),
  market: (input) => runMarketRegime(input),
  launched: (input) => runLaunchedScan(input),
  valuation: (input) => runValuation(input),
  timing: (input) => runTiming(input),
  cheapValue: (input) => runCheapValue(input),
  outcomes: (input) => runOutcomes(input),
};

export interface DailyRunOptions {
  dataDir: DeskDataDir;
  now?: () => Date;
  /** Trading day; default = latest closed trading day of the official calendar (read after ingest). */
  date?: IsoDate;
  /** Stop with `DeskClosedDayError` if the calendar read after ingest says this day is closed (scheduled run). */
  requireTradingDay?: IsoDate;
  /** Stored data only: no ingest, no market-factor requests. */
  offline?: boolean;
  fetch?: FetchLike;
  /** FinMind fallback token for the ingest step (never logged). */
  finMindToken?: string | null;
  /** Syncs the requested sources before the scan; omitted = use the stored mentions as they are. */
  syncSources?: () => Promise<SourceHealthLine[]>;
  log?: (line: string) => void;
  steps?: Partial<DailySteps>;
  /** Test seam; defaults to the policy file. */
  policy?: FunnelPolicy;
}

export interface DailyRunResult {
  report: DeskReport;
  snapshot: DeskSnapshot;
  markdown: string;
  reportPath: string;
  markdownPath: string;
  snapshotPath: string;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class DeskClosedDayError extends Error {
  constructor(date: IsoDate) {
    super(`desk_run_closed_day: ${date} is not a trading day (no report written)`);
  }
}

/** Latest stored snapshot strictly before `asOf`. */
export function previousSnapshot(dataDir: DeskDataDir, asOf: IsoDate): DeskSnapshot | null {
  const root = resolveDeskPath(dataDir, REPORT_ROOT);
  if (!fs.existsSync(root)) return null;
  const dates = fs
    .readdirSync(root)
    .filter((name) => /^\d{4}-\d{2}-\d{2}$/u.test(name) && name < asOf && fs.existsSync(resolveDeskPath(dataDir, REPORT_ROOT, name, 'snapshot.json')))
    .sort();
  const date = dates.at(-1);
  return date ? (JSON.parse(fs.readFileSync(resolveDeskPath(dataDir, REPORT_ROOT, date, 'snapshot.json'), 'utf8')) as DeskSnapshot) : null;
}

/** Stored health lines per connector; a missing or unreadable file is `null` (never synced). */
export function readSourceHealth(dataDir: DeskDataDir): Array<{ id: string; lines: SourceHealthLine[] | null }> {
  return SOURCE_HEALTH_FILES.map(({ id, path: relative }) => {
    const file = resolveDeskPath(dataDir, relative);
    if (!fs.existsSync(file)) return { id, lines: null };
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return { id, lines: Array.isArray(parsed) ? (parsed as SourceHealthLine[]) : null };
    } catch {
      return { id, lines: [{ source: id, ok: false, checkedAt: '', detail: `${relative} is not valid JSON` }] };
    }
  });
}

export async function runDailyReport(options: DailyRunOptions): Promise<DailyRunResult> {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  const steps: DailySteps = { ...DEFAULT_STEPS, ...options.steps };
  const offline = options.offline ?? false;
  const requested = options.date ? assertIsoDate(options.date) : undefined;
  const runGaps: Array<{ dataset: string; reason: string }> = [];

  if (!offline) {
    log('step ingest: market data (resumable; only missing days are fetched)');
    try {
      const ingest = await steps.ingest({ dataDir, now, endDate: requested, finMindToken: options.finMindToken ?? null });
      log(`step ingest: ${ingest.requests} requests, ${ingest.gaps.length} gaps${ingest.stopped ? `, stopped: ${ingest.stopped}` : ''}`);
      for (const gap of ingest.gaps.slice(0, 20)) runGaps.push({ dataset: `ingest:${gap.dataset}/${gap.board}`, reason: `${gap.period}: ${gap.reason}` });
      if (ingest.gaps.length > 20) runGaps.push({ dataset: 'ingest', reason: `${ingest.gaps.length - 20} more ingest gaps (see market/runs/)` });
    } catch (error) {
      runGaps.push({ dataset: 'step/ingest', reason: `ingest failed, stored data used: ${errorText(error)}` });
      log(`step ingest: FAILED (${errorText(error)}); continuing with stored data`);
    }
  }

  if (options.syncSources) {
    log('step sources: sync');
    try {
      for (const line of await options.syncSources()) log(`step sources: ${line.ok ? 'ok  ' : 'FAIL'} ${line.source} ${line.detail}`);
    } catch (error) {
      runGaps.push({ dataset: 'step/sources', reason: `source sync failed: ${errorText(error)}` });
    }
  }

  const calendar = loadMarketCalendar(dataDir);
  // Without this a newly learned holiday would fall back to, and rewrite, the previous day's report.
  if (options.requireTradingDay && !calendar.isTradingDay(options.requireTradingDay)) throw new DeskClosedDayError(options.requireTradingDay);
  const latest = calendar.latestClosedTradingDay(now());
  const date = requested ?? latest;
  if (date > latest) throw new Error(`desk_run_date_not_closed: ${date} has not closed (latest is ${latest})`);
  if (!calendar.isTradingDay(date)) throw new Error(`desk_run_not_a_trading_day: ${date}`);
  log(`trading day ${date}`);

  let exposure: ExposureDocument | null = null;
  let exposureError: string | undefined;
  try {
    exposure = (await steps.market({ dataDir, now, date, offline, fetch: options.fetch })).document;
    log(`step market: ${exposure.exposure.level}`);
  } catch (error) {
    exposureError = `market step failed: ${errorText(error)}`;
    log(`step market: FAILED (${errorText(error)})`);
  }

  const core = <T>(name: string, run: () => T): T => {
    try {
      return run();
    } catch (error) {
      throw new Error(`desk_run_step_failed: ${name}: ${errorText(error)} (no report written)`);
    }
  };
  const launched = core('launched', () => steps.launched({ dataDir, now, date }).document);
  log(`step launched: scanned ${launched.scanned}, launched ${launched.launched.length}, watchlist ${launched.watchlist.length}`);
  const valuation = core('valuation', () => steps.valuation({ dataDir, now, date }).document);
  log(`step valuation: promoted ${valuation.promoted.length}, below gate ${valuation.belowGate.length}, momentum-only ${valuation.momentumOnly.length}`);
  const timing = core('timing', () => steps.timing({ dataDir, now, date }).document);
  log(`step timing: ordered ${timing.ordered.length}, not ordered ${timing.notOrdered.length}`);

  let cheapValue: CheapValueDocument | null = null;
  let cheapValueError: string | undefined;
  try {
    cheapValue = steps.cheapValue({ dataDir, now, date }).document;
    log(`step cheap-value: listed ${cheapValue.list.length}`);
  } catch (error) {
    cheapValueError = `cheap-value step failed: ${errorText(error)}`;
    log(`step cheap-value: FAILED (${errorText(error)})`);
  }

  const { report, snapshot } = composeDailyReport({
    tradingDate: date,
    generatedAt: now(),
    exposure,
    exposureError,
    launched,
    valuation,
    timing,
    cheapValue,
    cheapValueError,
    sourceHealth: readSourceHealth(dataDir),
    plannedSources: PLANNED_SOURCES,
    previousSnapshot: previousSnapshot(dataDir, date),
    policy: options.policy,
  });
  report.gaps.unshift(...runGaps);
  const markdown = renderDailyReport(report);
  const reportPath = writeDeskFile(dataDir, `${REPORT_ROOT}/${date}/report.json`, serializeDeskDocument(report));
  const markdownPath = writeDeskFile(dataDir, `${REPORT_ROOT}/${date}/report.md`, markdown);
  const snapshotPath = writeDeskFile(dataDir, `${REPORT_ROOT}/${date}/snapshot.json`, serializeDeskDocument(snapshot));
  try {
    log(`step outcomes: tracking ${steps.outcomes({ dataDir, now }).document.records.length} Top 10 entries`);
  } catch (error) {
    log(`step outcomes: FAILED (${errorText(error)}); the report is written, run \`npm run desk -- outcomes\``);
  }
  return { report, snapshot, markdown, reportPath, markdownPath, snapshotPath };
}
