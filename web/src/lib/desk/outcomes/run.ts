/**
 * `desk outcomes`: record every Top 10 entry from the stored daily reports and
 * measure what happened afterwards. Reads stored data only; makes no request.
 *
 *   outcomes/ledger.json     what each list said when a stock entered (frozen)
 *   outcomes/outcomes.json   results and win rates, recomputed every run
 *   outcomes/outcomes.md
 *
 * No hindsight: the entry facts come from the report, not from a later re-scan.
 * A day's list can be replaced by a re-run only until the next session opens;
 * after that the recorded list is kept. A list first produced after that moment
 * (`run --date <past day>`) is `backfilled`: shown, never counted in win rates.
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import type { TradingCalendar } from '../core/calendar.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import { loadDailyDoc, loadMarketCalendar } from '../core/market/read.ts';
import { dailyPath, listDailyDocs, listMonthlyDocs, monthlyPath, peekMarketDoc, readMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type IndexBar, type LimitRow, type PriceRow } from '../core/market/types.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { isIsoDate, taipeiInstant, type IsoDate } from '../core/time.ts';
import type { DataGap, DeskDocumentMeta, DeskReport, LaunchTrigger, MarketBoard, Symbol4 } from '../core/types.ts';
import { adjustedSeries, type SessionRow } from '../launched/series.ts';
import { firstTouch, horizonResults, type BarrierResult, type HorizonResult, type PathPoint } from './evaluate.ts';
import { renderOutcomes } from './render.ts';

export const OUTCOME_LEDGER_PATH = 'outcomes/ledger.json';
export const OUTCOMES_PATH = 'outcomes/outcomes.json';
export const OUTCOMES_MARKDOWN_PATH = 'outcomes/outcomes.md';
const REPORTS = 'reports';

export interface LedgerEntry {
  symbol: Symbol4;
  name: string;
  board: MarketBoard;
  entryDate: IsoDate;
  rank: number | null;
  launchTrigger: { type: LaunchTrigger; date: IsoDate } | null;
  /** Market call was `cash`: listed for reference only. */
  referenceOnly: boolean;
  /** Close the list was built on (unadjusted). */
  listedClose: number | null;
  policyVersion: string;
  reportGeneratedAt: string;
  /** First produced after the next session had opened, so not a live call. */
  backfilled: boolean;
}

export interface OutcomeLedger extends DeskDocumentMeta {
  kind: 'desk-outcome-ledger';
  entries: LedgerEntry[];
}

export interface OutcomeRecord extends LedgerEntry {
  barrier: BarrierResult;
  horizons: HorizonResult[];
  /** Trading days stored after entry (capped at the longest horizon). */
  elapsed: number;
  notes: string[];
}

export type OutcomeGroup = LaunchTrigger | 'all';

export interface OutcomeStats {
  group: OutcomeGroup;
  entries: number;
  success: number;
  failure: number;
  indeterminate: number;
  notHit: number;
  pending: number;
  dataGap: number;
  /** success + failure. */
  sampleSize: number;
  /** success / sampleSize; null with no sample. */
  winRate: number | null;
}

export interface OutcomesDocument extends DeskDocumentMeta {
  kind: 'desk-outcomes';
  thresholds: { targetGainPct: number; stopLossPct: number; barrierWindowTradingDays: number; horizonsTradingDays: number[] };
  /** Live entries only, by launch trigger. */
  stats: OutcomeStats[];
  /** Entries left out of `stats` because their list was produced in hindsight. */
  backfilledCount: number;
  records: OutcomeRecord[];
  gaps: DataGap[];
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function readLedger(dataDir: DeskDataDir): LedgerEntry[] {
  const file = resolveDeskPath(dataDir, OUTCOME_LEDGER_PATH);
  if (!fs.existsSync(file)) return [];
  // The ledger holds facts that cannot be rebuilt after a re-run: never overwrite one that cannot be read.
  let ledger: OutcomeLedger;
  try {
    ledger = JSON.parse(fs.readFileSync(file, 'utf8')) as OutcomeLedger;
  } catch (error) {
    throw new Error(`desk_outcomes_ledger_unreadable: ${file}: ${errorText(error)}`);
  }
  if (ledger.kind !== 'desk-outcome-ledger' || !Array.isArray(ledger.entries)) throw new Error(`desk_outcomes_ledger_unreadable: ${file}: not a ledger`);
  return ledger.entries;
}

/** Whether a list generated at `generatedAt` existed before the session after `date` opened. */
export function isLiveList(date: IsoDate, generatedAt: string, calendar: TradingCalendar): boolean {
  return Date.parse(generatedAt) < taipeiInstant(calendar.nextTradingDay(date), DESK_POLICY.schedule.marketOpenLocalTime).getTime();
}

/** Merge the stored daily reports into the ledger. */
function updateLedger(dataDir: DeskDataDir, calendar: TradingCalendar, gaps: DataGap[]): LedgerEntry[] {
  const byDate = new Map<IsoDate, LedgerEntry[]>();
  for (const entry of readLedger(dataDir)) byDate.set(entry.entryDate, [...(byDate.get(entry.entryDate) ?? []), entry]);

  const root = resolveDeskPath(dataDir, REPORTS);
  const dates = fs.existsSync(root) ? fs.readdirSync(root).filter(isIsoDate).sort() : [];
  for (const date of dates) {
    const file = resolveDeskPath(dataDir, REPORTS, date, 'report.json');
    if (!fs.existsSync(file)) continue;
    let listed: LedgerEntry[];
    let live: boolean;
    try {
      const report = JSON.parse(fs.readFileSync(file, 'utf8')) as DeskReport;
      if (report.kind !== 'desk-report' || report.tradingDate !== date || !Array.isArray(report.top10)) throw new Error('not the report of this day');
      live = isLiveList(date, report.generatedAt, calendar);
      listed = report.top10
        .filter((item) => item.since === date)
        .map((item) => ({
          symbol: item.symbol,
          name: item.name,
          board: item.board,
          entryDate: date,
          rank: item.rank,
          launchTrigger: item.launchTrigger,
          referenceOnly: item.referenceOnly,
          listedClose: item.valuation?.close ?? null,
          policyVersion: report.policyVersion,
          reportGeneratedAt: report.generatedAt,
          backfilled: !live,
        }));
    } catch (error) {
      gaps.push({ dataset: `reports/${date}`, reason: `report not read: ${errorText(error)}` });
      continue;
    }
    const recorded = byDate.get(date) ?? [];
    if (!live && recorded.some((entry) => !entry.backfilled)) {
      const symbols = (list: LedgerEntry[]) => list.map((entry) => entry.symbol).sort().join(',');
      if (symbols(recorded) !== symbols(listed)) gaps.push({ dataset: `reports/${date}`, reason: 'report was re-generated after the next open; the originally recorded entries are kept' });
      continue;
    }
    byDate.set(date, listed);
  }
  return [...byDate.values()].flat().sort((a, b) => a.entryDate.localeCompare(b.entryDate) || (a.rank ?? 0) - (b.rank ?? 0) || a.symbol.localeCompare(b.symbol));
}

/** Newest day with complete prices for the board, no later than the last closed session. */
function latestStored(dataDir: DeskDataDir, board: MarketBoard, closed: IsoDate): IsoDate | null {
  return listDailyDocs(dataDir, 'prices', board).find((date) => date <= closed && peekMarketDoc(dataDir, dailyPath('prices', board, date))?.status === 'complete') ?? null;
}

interface DayRows {
  prices: Map<Symbol4, PriceRow>;
  limits: Map<Symbol4, LimitRow> | null;
}

/** Cached per-day rows of the listed symbols; null = the price document is not stored. */
function dayReader(dataDir: DeskDataDir, wanted: ReadonlySet<Symbol4>) {
  const cache = new Map<string, DayRows | null>();
  const pick = <Row extends { symbol: Symbol4 }>(rows: Row[]) => new Map(rows.filter((row) => wanted.has(row.symbol)).map((row) => [row.symbol, row]));
  return (board: MarketBoard, date: IsoDate): DayRows | null => {
    const key = `${board}/${date}`;
    let day = cache.get(key);
    if (day === undefined) {
      const prices = loadDailyDoc<PriceRow>(dataDir, 'prices', board, date);
      const limits = prices?.status === 'complete' ? loadDailyDoc<LimitRow>(dataDir, 'limits', board, date) : null;
      day = prices?.status === 'complete' ? { prices: pick(prices.rows), limits: limits?.status === 'complete' ? pick(limits.rows) : null } : null;
      cache.set(key, day);
    }
    return day;
  };
}

/** The entry day and the days after it on one price basis. */
function pricePath(read: ReturnType<typeof dayReader>, entry: LedgerEntry, sessions: readonly IsoDate[]) {
  const boards = [entry.board, ...MARKET_BOARDS.filter((board) => board !== entry.board)];
  const notes: string[] = [];
  const unverified: IsoDate[] = [];
  let rows: SessionRow[] = [];
  /** First day from which nothing can be said. */
  let cut: IsoDate | null = null;
  for (const date of [entry.entryDate, ...sessions]) {
    // A skipped day would make the next official reference look like a re-base and erase that day's move.
    if (!read(entry.board, date)) {
      cut = date;
      notes.push(`prices_not_stored: ${date}`);
      break;
    }
    // A stock can move from TPEx to TWSE after it was listed.
    for (const board of boards) {
      const day = read(board, date);
      const price = day?.prices.get(entry.symbol);
      if (!price) continue;
      if (!day!.limits) unverified.push(date);
      rows.push({ date, price, limit: day!.limits?.get(entry.symbol) ?? null });
      break;
    }
  }
  let series = adjustedSeries(rows);
  while (series.truncatedAt) {
    const jump: IsoDate = series.truncatedAt;
    cut = jump;
    notes.push(`price_basis_unexplained_jump: ${jump}`);
    rows = rows.filter((row) => row.date < jump);
    series = adjustedSeries(rows);
  }
  if (series.rebasedOn.length) notes.push(`price_basis_rebased: ${series.rebasedOn.join(', ')}`);
  if (unverified.length) notes.push(`price_basis_unverified (limits not stored): ${unverified.join(', ')}`);

  const bars = new Map(series.bars.map((bar) => [bar.date, bar]));
  const path: PathPoint[] = sessions.map((date) => {
    if (cut !== null && date >= cut) return { date, status: 'missing' };
    const bar = bars.get(date);
    return bar ? { date, status: 'bar', open: bar.open, high: bar.high, low: bar.low, close: bar.close } : { date, status: 'no_trade' };
  });
  return { entryClose: bars.get(entry.entryDate)?.close ?? null, path, notes };
}

function indexCloses(dataDir: DeskDataDir, board: MarketBoard): Map<IsoDate, number> {
  const closes = new Map<IsoDate, number>();
  for (const month of listMonthlyDocs(dataDir, 'index', board)) {
    const doc = readMarketDoc<IndexBar>(dataDir, monthlyPath('index', board, month));
    if (doc?.status === 'complete') for (const bar of doc.rows) closes.set(bar.date, bar.close);
  }
  return closes;
}

export function summarize(records: readonly OutcomeRecord[]): OutcomeStats[] {
  const live = records.filter((record) => !record.backfilled);
  return (['limit_up', 'volume_breakout', 'all'] as const).map((group) => {
    const members = group === 'all' ? live : live.filter((record) => record.launchTrigger?.type === group);
    const count = (state: BarrierResult['state']) => members.filter((record) => record.barrier.state === state).length;
    const success = count('success');
    const failure = count('failure');
    return {
      group,
      entries: members.length,
      success,
      failure,
      indeterminate: count('indeterminate'),
      notHit: count('not_hit'),
      pending: count('pending'),
      dataGap: count('data_gap'),
      sampleSize: success + failure,
      winRate: success + failure ? Math.round((success / (success + failure)) * 1e4) / 1e4 : null,
    };
  });
}

export interface OutcomeRunOptions {
  dataDir: DeskDataDir;
  now?: () => Date;
}

export function runOutcomes(options: OutcomeRunOptions) {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const policy = DESK_POLICY.outcomes;
  const calendar = loadMarketCalendar(dataDir);
  const closed = calendar.latestClosedTradingDay(now());
  const gaps: DataGap[] = [];
  const entries = updateLedger(dataDir, calendar, gaps);

  const asOf = Object.fromEntries(MARKET_BOARDS.map((board) => [board, latestStored(dataDir, board, closed)])) as Record<MarketBoard, IsoDate | null>;
  const index = new Map(MARKET_BOARDS.map((board) => [board, indexCloses(dataDir, board)]));
  const read = dayReader(dataDir, new Set(entries.map((entry) => entry.symbol)));
  const longest = Math.max(...policy.horizonsTradingDays, policy.barrierWindowTradingDays);

  const records: OutcomeRecord[] = entries.map((entry) => {
    const end = asOf[entry.board];
    const sessions: IsoDate[] = [];
    for (let date = calendar.nextTradingDay(entry.entryDate); end !== null && date <= end && sessions.length < longest; date = calendar.nextTradingDay(date)) sessions.push(date);
    const { entryClose, path, notes } = pricePath(read, entry, sessions);
    const closes = index.get(entry.board)!;
    const horizons = horizonResults({ entryDate: entry.entryDate, entryClose, path, indexClose: (date) => closes.get(date) ?? null });
    for (const item of horizons) if (item.state === 'ready' && item.excess === null) notes.push(`index_not_stored: ${item.days}d`);
    return { ...entry, barrier: firstTouch(entryClose, path), horizons, elapsed: sessions.length, notes };
  });
  for (const record of records) {
    for (const note of record.notes) {
      if (/^(prices_not_stored|price_basis_unexplained_jump|index_not_stored)/u.test(note)) gaps.push({ dataset: `outcomes/${record.symbol}@${record.entryDate}`, reason: note });
    }
  }

  const generatedAt = now();
  const inputDates = { prices_TWSE: asOf.TWSE, prices_TPEx: asOf.TPEx };
  const ledger: OutcomeLedger = {
    ...createDocumentMeta({ kind: 'desk-outcome-ledger', tradingDate: closed, generatedAt, inputDates }),
    kind: 'desk-outcome-ledger',
    entries,
  };
  const document: OutcomesDocument = {
    ...createDocumentMeta({ kind: 'desk-outcomes', tradingDate: closed, generatedAt, inputDates }),
    kind: 'desk-outcomes',
    thresholds: {
      targetGainPct: policy.targetGainPct,
      stopLossPct: policy.stopLossPct,
      barrierWindowTradingDays: policy.barrierWindowTradingDays,
      horizonsTradingDays: [...policy.horizonsTradingDays],
    },
    stats: summarize(records),
    backfilledCount: records.filter((record) => record.backfilled).length,
    records,
    gaps,
  };
  const markdown = renderOutcomes(document);
  writeDeskFile(dataDir, OUTCOME_LEDGER_PATH, serializeDeskDocument(ledger));
  const jsonPath = writeDeskFile(dataDir, OUTCOMES_PATH, serializeDeskDocument(document));
  const markdownPath = writeDeskFile(dataDir, OUTCOMES_MARKDOWN_PATH, markdown);
  return { document, markdown, jsonPath, markdownPath };
}
