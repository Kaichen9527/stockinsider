/**
 * Full-market daily data and N-day backfill (STOCK-502).
 *
 * - Official TWSE / TPEx routes first (no token). FinMind only after an official
 *   failure, labelled as such.
 * - Resumable: a dataset day already `complete` or `no_session` is skipped, so a
 *   re-run makes no request for it and never duplicates rows (one file per day,
 *   atomically replaced).
 * - Rate limited per host (see `DeskHttp`); a request budget lets a long
 *   backfill be split over several runs.
 * - A dataset day that cannot be acquired is written as `status: 'gap'` with the
 *   reason and every attempt, and no rows. Gaps are retried on the next run.
 * - Newest trading day first, so the latest day is usable even when a backfill
 *   is cut short.
 */
import { createDocumentMeta, serializeDeskDocument } from '../format.ts';
import { createTradingCalendar, type TradingCalendar } from '../calendar.ts';
import { addCalendarDays, addCalendarMonths, calendarDaysBetween, taipeiDate, taipeiTimestamp, type IsoDate } from '../time.ts';
import { writeDeskFile, type DeskDataDir } from '../data-dir.ts';
import type { MarketBoard } from '../types.ts';
import { DeskHttp, type JsonOutcome } from './http.ts';
import { FINMIND_PARSER_VERSION, finMindEnvelope, finMindSupports, finMindUrl, parseFinMindRows } from './finmind-fallback.ts';
import {
  OFFICIAL_PARSER_VERSION,
  deriveTpexLimitsFromPriorQuotes,
  monthBounds,
  officialUrl,
  parseMopsRevenue,
  parseTpexDisposition,
  parseTpexIndexMonth,
  parseTpexInstitutional,
  parseTpexMargin,
  parseTpexPrices,
  parseTpexSuspensionHistory,
  parseTpexValuation,
  parseTwseDisposition,
  parseTwseHolidays,
  parseTwseIndexMonth,
  parseTwseInstitutional,
  parseTwseLimits,
  parseTwseMargin,
  parseTwsePrices,
  parseTwseSuspension,
  parseTwseValuation,
} from './official-sources.ts';
import { DESK_POLICY } from '../policy.ts';
import { calendarPath, dailyPath, listDailyDocs, monthlyPath, peekMarketDoc, readMarketDoc, runReportPath, writeMarketDoc, type MarketDocPeek } from './store.ts';
import {
  DAILY_DATASETS,
  MARKET_BOARDS,
  type AttemptSummary,
  type AttemptTerminal,
  type CalendarRow,
  type DailyDataset,
  type MarketDataset,
  type MarketDoc,
  type MonthlyDataset,
  type ParseResult,
  type PriceRow,
  type SuspensionEvent,
} from './types.ts';

export const DEFAULT_BACKFILL_TRADING_DAYS = 250;
/** Disposition periods can start before the announcement month: look one month further back. */
const DISPOSITION_LOOKBACK_MONTHS = 1;
/** Suspensions can outlast the window start: look this many months further back (TWSE). */
const SUSPENSION_LOOKBACK_MONTHS = 6;
/** An exchange "no data" for a scheduled trading day older than this is an unscheduled closure (e.g. typhoon). */
const NO_SESSION_SETTLE_DAYS = 2;
/** `monthEndOnly`: sessions tried, newest first, when a month's last session yields no document. */
const MONTH_END_FALLBACK_SESSIONS = 3;
/** Consecutive blocked responses that stop a lane for this run. */
const LANE_BLOCK_LIMIT = 3;
/** Re-fetch the current / next year's holiday schedule when older than this. */
const CALENDAR_REFRESH_DAYS = 7;

export interface IngestOptions {
  dataDir: DeskDataDir;
  http?: DeskHttp;
  now?: () => Date;
  /** Last trading day to cover; default = latest closed trading day. */
  endDate?: IsoDate;
  /** Trading days to cover, ending at `endDate`. */
  days?: number;
  datasets?: readonly MarketDataset[];
  boards?: readonly MarketBoard[];
  /** Retry dataset days stored as gaps (default true). */
  retryGaps?: boolean;
  /** Re-try the official route for days currently served by FinMind. */
  retryFallback?: boolean;
  /** Stop after this many acquisitions (retries excluded); the next run resumes. */
  maxRequests?: number;
  /**
   * Daily datasets only for the last trading day of each calendar month in the
   * window (monthly datasets are skipped). Builds the month-end P/E history the
   * anchored valuation samples, without fetching every day of five years.
   */
  monthEndOnly?: boolean;
  finMindToken?: string | null;
  log?: (line: string) => void;
}

export type TaskOutcome = 'skipped' | 'complete' | 'complete_fallback' | 'no_session' | 'gap' | 'deferred';

export interface IngestReport {
  kind: 'desk-market-ingest-run';
  startedAt: string;
  finishedAt: string;
  window: { start: IsoDate; end: IsoDate; tradingDays: number; closedDatesKnown: boolean };
  requests: number;
  stopped: string | null;
  counts: Record<string, Partial<Record<TaskOutcome, number>>>;
  gaps: Array<{ dataset: MarketDataset; board: MarketBoard; period: string; reason: string }>;
  notes: string[];
}

type Lane = 'www.twse.com.tw' | 'www.tpex.org.tw' | 'mopsov.twse.com.tw';
const REVENUE_LANE: Lane = 'mopsov.twse.com.tw';
interface Task {
  lane: Lane;
  key: string;
  dataset: MarketDataset;
  board: MarketBoard;
  period: string;
  run: () => Promise<TaskOutcome>;
}

class BudgetExhausted extends Error {}

function laneOf(board: MarketBoard): Lane {
  return board === 'TWSE' ? 'www.twse.com.tw' : 'www.tpex.org.tw';
}

/** Last date of each calendar month in `dates`, in the input order. */
export function lastDatePerMonth(dates: readonly IsoDate[]): IsoDate[] {
  const last = new Map<string, IsoDate>();
  for (const date of dates) if (!last.has(date.slice(0, 7)) || date > last.get(date.slice(0, 7))!) last.set(date.slice(0, 7), date);
  const keep = new Set(last.values());
  return dates.filter((date) => keep.has(date));
}

function monthsBetween(fromMonth: string, toMonth: string): string[] {
  const out: string[] = [];
  for (let cursor = `${fromMonth}-01`; cursor.slice(0, 7) <= toMonth; cursor = addCalendarMonths(cursor, 1)) out.push(cursor.slice(0, 7));
  return out;
}

const DAILY_PARSERS: Record<DailyDataset, Partial<Record<MarketBoard, (payload: Record<string, unknown>, date: IsoDate) => ParseResult<unknown>>>> = {
  prices: { TWSE: parseTwsePrices, TPEx: parseTpexPrices },
  limits: { TWSE: parseTwseLimits },
  institutional: { TWSE: parseTwseInstitutional, TPEx: parseTpexInstitutional },
  margin: { TWSE: parseTwseMargin, TPEx: parseTpexMargin },
  valuation: { TWSE: parseTwseValuation, TPEx: parseTpexValuation },
};

const DAILY_URLS: Record<DailyDataset, Partial<Record<MarketBoard, (date: IsoDate) => string>>> = {
  prices: { TWSE: officialUrl.twsePrices, TPEx: officialUrl.tpexPrices },
  limits: { TWSE: officialUrl.twseLimits },
  institutional: { TWSE: officialUrl.twseInstitutional, TPEx: officialUrl.tpexInstitutional },
  margin: { TWSE: officialUrl.twseMargin, TPEx: officialUrl.tpexMargin },
  valuation: { TWSE: officialUrl.twseValuation, TPEx: officialUrl.tpexValuation },
};

/** Build the official calendar from stored holiday documents. */
export function calendarFromDocs(docs: readonly (MarketDoc<CalendarRow> | null)[], extraClosed: Iterable<IsoDate> = []): TradingCalendar {
  const closed = new Set<IsoDate>(extraClosed);
  for (const doc of docs) if (doc?.status === 'complete') for (const row of doc.rows) if (row.closed) closed.add(row.date);
  return createTradingCalendar({ closedDates: closed });
}

export class MarketIngest {
  private readonly dataDir: DeskDataDir;
  private readonly http: DeskHttp;
  private readonly now: () => Date;
  private readonly options: IngestOptions;
  private readonly log: (line: string) => void;
  private readonly counts: IngestReport['counts'] = {};
  private readonly gaps: IngestReport['gaps'] = [];
  private readonly notes: string[] = [];
  private stopped: string | null = null;
  private reserved = 0;
  private readonly laneBlocks = new Map<Lane, number>();
  private readonly stoppedLanes = new Set<Lane>();
  private calendar: TradingCalendar = createTradingCalendar();
  /** Daily documents acquired in this run: a gap is retried at most once per run. */
  private readonly attempted = new Set<string>();
  private windowDates: IsoDate[] = [];

  constructor(options: IngestOptions) {
    this.options = options;
    this.dataDir = options.dataDir;
    this.http = options.http ?? new DeskHttp();
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => undefined);
  }

  private wants(dataset: MarketDataset, board: MarketBoard): boolean {
    return (!this.options.datasets || this.options.datasets.includes(dataset)) && (!this.options.boards || this.options.boards.includes(board));
  }

  private count(dataset: MarketDataset, board: MarketBoard, outcome: TaskOutcome) {
    const key = `${dataset}/${board}`;
    const entry = (this.counts[key] ??= {});
    entry[outcome] = (entry[outcome] ?? 0) + 1;
  }

  private stamp(): string {
    return taipeiTimestamp(this.now());
  }

  /**
   * Reserve one acquisition synchronously, so the two host lanes cannot both pass
   * the check on the last slot. Retries of an acquisition do not consume budget.
   */
  private reserveBudget() {
    const max = this.options.maxRequests;
    if (max !== undefined && this.reserved >= max) throw new BudgetExhausted(`request budget ${max} reached`);
    this.reserved += 1;
  }

  private async get(url: string, headers?: Record<string, string>): Promise<JsonOutcome> {
    this.reserveBudget();
    return this.http.getJson(url, headers);
  }

  private attempt(provider: AttemptSummary['provider'], outcome: Pick<JsonOutcome, 'url' | 'httpStatus' | 'detail'>, terminal: AttemptTerminal, detail?: string | null): AttemptSummary {
    return { provider, url: outcome.url, terminal, httpStatus: outcome.httpStatus, detail: detail ?? outcome.detail, at: this.stamp() };
  }

  private baseDoc(dataset: MarketDataset, board: MarketBoard, period: string, tradingDate: IsoDate): Omit<MarketDoc, 'status' | 'rows' | 'rowCount'> {
    return {
      ...createDocumentMeta({ kind: 'desk-market-data', tradingDate, generatedAt: this.now() }),
      kind: 'desk-market-data',
      dataset,
      board,
      period,
      provider: null,
      authority: null,
      upstream: null,
      sourceUrl: null,
      responseSha256: null,
      responseBytes: 0,
      parserVersion: OFFICIAL_PARSER_VERSION,
      attempts: [],
    };
  }

  private gapDoc(
    base: Omit<MarketDoc, 'status' | 'rows' | 'rowCount'>,
    previous: MarketDoc | null,
    status: 'gap' | 'no_session',
    reason: string,
    detail: string | null,
    attempts: AttemptSummary[],
  ): MarketDoc {
    const tries = (previous?.status === 'gap' ? previous.gap?.tries ?? 0 : 0) + 1;
    const firstSeenAt = previous?.status === 'gap' ? previous.gap?.firstSeenAt ?? this.stamp() : this.stamp();
    return { ...base, status, rows: [], rowCount: 0, gap: { reason, detail, tries, firstSeenAt }, attempts };
  }

  private recordGap(dataset: MarketDataset, board: MarketBoard, period: string, reason: string) {
    this.gaps.push({ dataset, board, period, reason });
  }

  private noteLane(lane: Lane, outcome: JsonOutcome) {
    if (outcome.terminal === 'blocked') {
      const blocks = (this.laneBlocks.get(lane) ?? 0) + 1;
      this.laneBlocks.set(lane, blocks);
      if (blocks >= LANE_BLOCK_LIMIT) {
        this.stoppedLanes.add(lane);
        this.notes.push(`${lane}: stopped after ${blocks} consecutive blocked responses; re-run later to resume.`);
      }
    } else {
      this.laneBlocks.set(lane, 0);
    }
  }

  // ------------------------------------------------------------ calendar

  private async ensureCalendarYear(year: number, today: IsoDate): Promise<MarketDoc<CalendarRow> | null> {
    const rel = calendarPath('TWSE', year);
    const existing = readMarketDoc<CalendarRow>(this.dataDir, rel);
    const currentOrFuture = year >= Number(today.slice(0, 4));
    const fresh = existing?.status === 'complete' && (!currentOrFuture || calendarDaysBetween(existing.generatedAt.slice(0, 10), today) < CALENDAR_REFRESH_DAYS);
    if (fresh) {
      this.count('calendar', 'TWSE', 'skipped');
      return existing;
    }
    const base = this.baseDoc('calendar', 'TWSE', String(year), `${year}-01-01`);
    const outcome = await this.get(officialUrl.twseHolidays(year));
    const parsed = outcome.terminal === 'complete' ? parseTwseHolidays(outcome.payload as Record<string, unknown>, year) : null;
    if (parsed?.kind === 'rows') {
      const doc: MarketDoc<CalendarRow> = {
        ...base,
        provider: 'twse',
        authority: 'official_primary',
        sourceUrl: outcome.url,
        responseSha256: outcome.sha256,
        responseBytes: outcome.bytes,
        status: 'complete',
        rows: parsed.rows,
        rowCount: parsed.rows.length,
        attempts: [this.attempt('twse', outcome, 'complete')],
      };
      writeMarketDoc(this.dataDir, rel, doc);
      this.count('calendar', 'TWSE', 'complete');
      return doc;
    }
    const reason = parsed ? parsed.kind : outcome.terminal;
    const detail = parsed && 'detail' in parsed ? parsed.detail : outcome.detail;
    if (existing?.status === 'complete') {
      this.notes.push(`calendar ${year}: refresh failed (${reason}); kept the stored schedule.`);
      return existing;
    }
    writeMarketDoc(this.dataDir, rel, this.gapDoc(base, existing, 'gap', reason, detail, [this.attempt('twse', outcome, reason as AttemptTerminal, detail)]));
    this.count('calendar', 'TWSE', 'gap');
    this.recordGap('calendar', 'TWSE', String(year), reason);
    return null;
  }

  /** Dates the exchange itself reported as no-session (unscheduled closures). */
  private unscheduledClosures(): IsoDate[] {
    const out: IsoDate[] = [];
    for (const date of listDailyDocs(this.dataDir, 'prices', 'TWSE').slice(0, 400)) {
      if (peekMarketDoc(this.dataDir, dailyPath('prices', 'TWSE', date))?.status === 'no_session') out.push(date);
    }
    return out;
  }

  /**
   * TWSE-reported closures close both boards. The TPEx lane can reach such a day
   * before TWSE declares it, leaving `gap` documents that would be retried
   * forever, and TPEx limits derived from the prior day's quotes for a day that
   * had no session; turn both into `no_session` (rows dropped, attempts kept).
   */
  private reconcileClosures(dates: Iterable<IsoDate>) {
    for (const date of dates) {
      for (const board of MARKET_BOARDS) {
        for (const dataset of DAILY_DATASETS) {
          if (board === 'TWSE' && dataset === 'prices') continue;
          const rel = dailyPath(dataset, board, date);
          const peek = peekMarketDoc(this.dataDir, rel);
          const derivedForClosedDay = peek?.status === 'complete' && peek.authority === 'official_derived';
          if (peek?.status !== 'gap' && !derivedForClosedDay) continue;
          const existing = readMarketDoc(this.dataDir, rel);
          const base = { ...this.baseDoc(dataset, board, date, date), attempts: existing?.attempts ?? [] };
          const doc = this.gapDoc(base, null, 'no_session', 'exchange_reported_no_session', 'TWSE reported no session on this scheduled trading day (unscheduled closure; applies to both boards)', base.attempts);
          writeMarketDoc(this.dataDir, rel, doc);
          const at = this.gaps.findIndex((gap) => gap.dataset === dataset && gap.board === board && gap.period === date);
          const entry = this.counts[`${dataset}/${board}`];
          if (at >= 0) {
            // Counted as a gap earlier in this run: move it to no_session.
            this.gaps.splice(at, 1);
            if (entry?.gap) entry.gap -= 1;
            this.count(dataset, board, 'no_session');
          } else if (derivedForClosedDay && this.attempted.has(rel) && entry?.complete) {
            entry.complete -= 1;
            this.count(dataset, board, 'no_session');
          }
          this.notes.push(`${dataset}/${board} ${date}: ${derivedForClosedDay ? 'derived limits' : 'gap'} reclassified as no_session (TWSE-reported closure).`);
        }
      }
    }
  }

  // ------------------------------------------------------------ daily

  private async officialDaily(dataset: DailyDataset, board: MarketBoard, date: IsoDate) {
    const url = DAILY_URLS[dataset][board]!(date);
    const outcome = await this.get(url);
    this.noteLane(laneOf(board), outcome);
    const provider = board === 'TWSE' ? 'twse' : 'tpex';
    if (outcome.terminal !== 'complete') {
      return { outcome, parsed: null, attempt: this.attempt(provider, outcome, outcome.terminal) };
    }
    const parsed = DAILY_PARSERS[dataset][board]!(outcome.payload as Record<string, unknown>, date);
    const terminal: AttemptTerminal = parsed.kind === 'rows' ? 'complete' : parsed.kind;
    return { outcome, parsed, attempt: this.attempt(provider, outcome, terminal, parsed.kind === 'rows' ? null : parsed.detail) };
  }

  /** Symbols of the newest official complete document of a board, used to split FinMind rows by board. */
  private boardUniverse(dataset: DailyDataset, board: MarketBoard): Set<string> | null {
    for (const source of [dataset, 'prices'] as DailyDataset[]) {
      for (const date of listDailyDocs(this.dataDir, source, board).slice(0, 15)) {
        const doc = readMarketDoc<{ symbol: string }>(this.dataDir, dailyPath(source, board, date));
        if (doc?.status === 'complete' && doc.authority === 'official_primary' && doc.rows.length > 0) return new Set(doc.rows.map((row) => row.symbol));
      }
    }
    return null;
  }

  private async finMindFallback(dataset: DailyDataset, board: MarketBoard, date: IsoDate): Promise<{ rows: unknown[] | null; attempt: AttemptSummary; outcome?: JsonOutcome }> {
    const placeholder = { url: finMindSupports(dataset) ? finMindUrl(dataset, date) : 'finmind:unsupported', httpStatus: null, detail: null };
    if (!finMindSupports(dataset)) return { rows: null, attempt: this.attempt('finmind', placeholder, 'not_configured', `no FinMind dataset for ${dataset}`) };
    const token = this.options.finMindToken;
    if (!token) return { rows: null, attempt: this.attempt('finmind', placeholder, 'not_configured', 'FINMIND_API_TOKEN not set (full-market date query needs a paid level)') };
    const universe = this.boardUniverse(dataset, board);
    if (!universe) return { rows: null, attempt: this.attempt('finmind', placeholder, 'source_missing', 'no official document to tell TWSE from TPEx symbols') };
    const outcome = await this.get(placeholder.url, { Authorization: `Bearer ${token}` });
    if (outcome.terminal !== 'complete') return { rows: null, attempt: this.attempt('finmind', outcome, outcome.terminal), outcome };
    const envelope = finMindEnvelope(outcome.payload);
    if (!envelope.ok) return { rows: null, attempt: this.attempt('finmind', outcome, envelope.terminal, envelope.detail), outcome };
    const parsed = parseFinMindRows(dataset, envelope.rows, date, universe);
    if (parsed.kind !== 'rows') return { rows: null, attempt: this.attempt('finmind', outcome, parsed.kind, parsed.detail), outcome };
    return { rows: parsed.rows, attempt: this.attempt('finmind', outcome, 'complete'), outcome };
  }

  private shouldSkip(doc: MarketDocPeek | null): boolean {
    if (!doc) return false;
    if (doc.status === 'no_session') return true;
    if (doc.status === 'complete') return !(this.options.retryFallback && doc.authority === 'finmind_fallback');
    return this.options.retryGaps === false;
  }

  /** Acquire (or confirm) one daily dataset document. Returns the outcome and the stored document. */
  private async daily(
    dataset: DailyDataset,
    board: MarketBoard,
    date: IsoDate,
    opts: { counted?: boolean; needDoc?: boolean } = {},
  ): Promise<{ outcome: TaskOutcome; doc: MarketDoc | null }> {
    const counted = opts.counted ?? true;
    const rel = dailyPath(dataset, board, date);
    const done = (outcome: TaskOutcome, doc: MarketDoc | null) => {
      if (counted) this.count(dataset, board, outcome);
      if (outcome === 'gap' && doc?.gap) this.recordGap(dataset, board, date, doc.gap.reason);
      return { outcome, doc };
    };
    // Re-runs only peek at stored files; rows are parsed when a caller needs them.
    // Already acquired earlier in this run (e.g. TPEx quotes fetched as the prior day of derived limits):
    // already counted and recorded; never fetched twice.
    if (this.attempted.has(rel)) return { outcome: 'skipped', doc: opts.needDoc ? readMarketDoc(this.dataDir, rel) : null };
    const peek = peekMarketDoc(this.dataDir, rel);
    if (this.shouldSkip(peek)) return done('skipped', opts.needDoc ? readMarketDoc(this.dataDir, rel) : null);
    const existing = peek ? readMarketDoc(this.dataDir, rel) : null;
    if (this.stoppedLanes.has(laneOf(board))) return done('deferred', existing);
    this.attempted.add(rel);
    const base = this.baseDoc(dataset, board, date, date);

    // A closure reported by this board's quotes, or by TWSE's (both boards share sessions), needs no request.
    for (const pricesBoard of new Set<MarketBoard>([board, 'TWSE'])) {
      if (dataset === 'prices' && pricesBoard === board) continue;
      const pricesRel = dailyPath('prices', pricesBoard, date);
      if (peekMarketDoc(this.dataDir, pricesRel)?.status === 'no_session') {
        const prices = readMarketDoc(this.dataDir, pricesRel);
        const doc = this.gapDoc(base, null, 'no_session', prices?.gap?.reason ?? 'no_session', `${pricesBoard} reported no session for this day`, []);
        writeMarketDoc(this.dataDir, rel, doc);
        return done('no_session', doc);
      }
    }
    if (dataset === 'limits' && board === 'TPEx') return done(...(await this.tpexLimits(date, base, existing)));

    const official = await this.officialDaily(dataset, board, date);
    const attempts = [official.attempt];
    const provider = board === 'TWSE' ? 'twse' : 'tpex';
    if (official.parsed?.kind === 'rows') {
      const doc: MarketDoc = {
        ...base,
        provider,
        authority: 'official_primary',
        sourceUrl: official.outcome.url,
        responseSha256: official.outcome.sha256,
        responseBytes: official.outcome.bytes,
        status: 'complete',
        rows: official.parsed.rows,
        rowCount: official.parsed.rows.length,
        summary: official.parsed.summary,
        attempts,
      };
      writeMarketDoc(this.dataDir, rel, doc);
      return done('complete', doc);
    }
    if (official.parsed?.kind === 'no_data') {
      // The exchange answered: no rows. Never overridden by a mirror.
      const today = taipeiDate(this.now());
      const settled = calendarDaysBetween(date, today) >= NO_SESSION_SETTLE_DAYS;
      if (dataset === 'prices' && board === 'TWSE' && settled) {
        const doc = this.gapDoc(base, existing, 'no_session', 'exchange_reported_no_session', `${official.parsed.detail}; treated as an unscheduled closure`, attempts);
        writeMarketDoc(this.dataDir, rel, doc);
        this.notes.push(`${date}: TWSE reported no session on a scheduled trading day (unscheduled closure, e.g. typhoon).`);
        return done('no_session', doc);
      }
      const doc = this.gapDoc(base, existing, 'gap', settled ? 'official_no_data' : 'official_not_yet_published', official.parsed.detail, attempts);
      writeMarketDoc(this.dataDir, rel, doc);
      return done('gap', doc);
    }
    // Official route failed (network / block / http / schema / session mismatch): FinMind is the only fallback.
    const fallback = await this.finMindFallback(dataset, board, date);
    attempts.push(fallback.attempt);
    if (fallback.rows) {
      const doc: MarketDoc = {
        ...base,
        provider: 'finmind',
        authority: 'finmind_fallback',
        upstream: provider,
        parserVersion: FINMIND_PARSER_VERSION,
        sourceUrl: fallback.outcome!.url,
        responseSha256: fallback.outcome!.sha256,
        responseBytes: fallback.outcome!.bytes,
        status: 'complete',
        rows: fallback.rows,
        rowCount: fallback.rows.length,
        attempts,
      };
      writeMarketDoc(this.dataDir, rel, doc);
      return done('complete_fallback', doc);
    }
    const reason = official.parsed ? official.parsed.kind : official.outcome.terminal;
    const detail = official.parsed && 'detail' in official.parsed ? official.parsed.detail : official.outcome.detail;
    const doc = this.gapDoc(base, existing, 'gap', `official_${reason}`, detail, attempts);
    writeMarketDoc(this.dataDir, rel, doc);
    return done('gap', doc);
  }

  /** TPEx limits for D = `次日漲停/跌停價` in the official quotes of the previous trading day. */
  private async tpexLimits(date: IsoDate, base: Omit<MarketDoc, 'status' | 'rows' | 'rowCount'>, existing: MarketDoc | null): Promise<[TaskOutcome, MarketDoc]> {
    const prior = this.calendar.previousTradingDay(date);
    // Fetches the prior day's quotes now if needed; the later prices task for that day then skips.
    const { outcome: priorOutcome, doc: priorDoc } = await this.daily('prices', 'TPEx', prior, { counted: false, needDoc: true });
    if (priorOutcome !== 'skipped') this.count('prices', 'TPEx', priorOutcome);
    const rel = dailyPath('limits', 'TPEx', date);
    const derivedAttempt: AttemptSummary = {
      provider: 'tpex',
      url: officialUrl.tpexPrices(prior),
      terminal: 'complete',
      httpStatus: null,
      detail: `derived from ${prior} quotes`,
      at: this.stamp(),
    };
    if (priorDoc?.status === 'complete' && priorDoc.authority === 'official_primary') {
      const rows = deriveTpexLimitsFromPriorQuotes(priorDoc.rows as PriceRow[]);
      if (rows.length > 0) {
        const doc: MarketDoc = {
          ...base,
          provider: 'tpex',
          authority: 'official_derived',
          sourceUrl: priorDoc.sourceUrl,
          responseSha256: priorDoc.responseSha256,
          responseBytes: priorDoc.responseBytes,
          status: 'complete',
          rows,
          rowCount: rows.length,
          summary: { derivedFrom: { dataset: 'prices', board: 'TPEx', date: prior } },
          attempts: [derivedAttempt],
        };
        writeMarketDoc(this.dataDir, rel, doc);
        return ['complete', doc];
      }
    }
    const reason = priorDoc?.status === 'complete' ? 'prior_quotes_without_official_limits' : 'prior_quotes_unavailable';
    const doc = this.gapDoc(base, existing, 'gap', reason, `needs official TPEx quotes of ${prior}`, [{ ...derivedAttempt, terminal: 'source_missing', detail: reason }]);
    writeMarketDoc(this.dataDir, rel, doc);
    return ['gap', doc];
  }

  // ------------------------------------------------------------ monthly / range

  private async monthly(dataset: MonthlyDataset, board: MarketBoard, month: string, end: IsoDate): Promise<TaskOutcome> {
    const rel = monthlyPath(dataset, board, month);
    const existing = readMarketDoc(this.dataDir, rel);
    const { first, last } = monthBounds(month);
    const today = taipeiDate(this.now());
    // Range datasets are queried through today (announcements run ahead of sessions); the index through `end`.
    // The index only has rows for trading days: need the last trading day on or before min(month end, end).
    const needThrough =
      dataset === 'index' ? this.calendar.shiftTradingDays(last < end ? last : end, 0) : last < today ? last : today;
    // A stored TWSE suspension month with a still-open suspension (resumedOn null) is stale even when it
    // covers the whole month: the resumption is published later. Re-query at most once per Taipei day
    // until every row has resumed, so same-day re-runs still make no request.
    const openSuspension =
      dataset === 'suspension' &&
      board === 'TWSE' &&
      existing?.status === 'complete' &&
      (existing.generatedAt ?? '').slice(0, 10) < today &&
      (existing.rows as SuspensionEvent[]).some((row) => row.resumedOn === null);
    if (existing?.status === 'complete' && (existing.coversThrough ?? '') >= needThrough && !openSuspension) {
      this.count(dataset, board, 'skipped');
      return 'skipped';
    }
    if (existing?.status === 'gap' && this.options.retryGaps === false) {
      this.count(dataset, board, 'skipped');
      return 'skipped';
    }
    if (this.stoppedLanes.has(laneOf(board))) {
      this.count(dataset, board, 'deferred');
      return 'deferred';
    }
    const provider = board === 'TWSE' ? 'twse' : 'tpex';
    const queryThrough = dataset === 'index' ? last : needThrough;
    const url =
      dataset === 'index'
        ? board === 'TWSE' ? officialUrl.twseIndexMonth(month) : officialUrl.tpexIndexMonth(month)
        : dataset === 'disposition'
          ? board === 'TWSE' ? officialUrl.twseDisposition(first, queryThrough) : officialUrl.tpexDisposition(first, queryThrough)
          : board === 'TWSE' ? officialUrl.twseSuspension(first, queryThrough) : officialUrl.tpexSuspensionHistory();
    const outcome = await this.get(url);
    this.noteLane(laneOf(board), outcome);
    const base = this.baseDoc(dataset, board, month, needThrough);
    let parsed: ParseResult<unknown> | null = null;
    if (outcome.terminal === 'complete') {
      const payload = outcome.payload as Record<string, unknown>;
      parsed =
        dataset === 'index'
          ? board === 'TWSE' ? parseTwseIndexMonth(payload, month) : parseTpexIndexMonth(payload, month)
          : dataset === 'disposition'
            ? board === 'TWSE' ? parseTwseDisposition(payload) : parseTpexDisposition(payload)
            : board === 'TWSE' ? parseTwseSuspension(payload) : parseTpexSuspensionHistory(outcome.payload);
    }
    if (parsed?.kind === 'rows') {
      // TPEx suspension history is a current-year snapshot; keep only one per month.
      const coversThrough = dataset === 'index' ? parsed.coversThrough ?? null : queryThrough;
      if (dataset === 'index' && coversThrough !== null && coversThrough < needThrough && this.calendar.isTradingDay(needThrough)) {
        this.notes.push(`index ${board} ${month}: official month covers through ${coversThrough}, wanted ${needThrough}.`);
      }
      const doc: MarketDoc = {
        ...base,
        provider,
        authority: 'official_primary',
        sourceUrl: outcome.url,
        responseSha256: outcome.sha256,
        responseBytes: outcome.bytes,
        status: 'complete',
        rows: parsed.rows,
        rowCount: parsed.rows.length,
        coversThrough,
        coverageFrom: parsed.coverageFrom ?? first,
        attempts: [this.attempt(provider, outcome, 'complete')],
      };
      writeMarketDoc(this.dataDir, rel, doc);
      this.count(dataset, board, 'complete');
      return 'complete';
    }
    const reason = parsed ? parsed.kind : outcome.terminal;
    const detail = parsed && 'detail' in parsed ? parsed.detail : outcome.detail;
    if (existing?.status === 'complete') {
      this.notes.push(`${dataset} ${board} ${month}: refresh failed (${reason}); kept the stored document through ${existing.coversThrough}.`);
      this.count(dataset, board, 'gap');
      this.recordGap(dataset, board, month, `refresh_${reason}`);
      return 'gap';
    }
    writeMarketDoc(this.dataDir, rel, this.gapDoc(base, existing, 'gap', `official_${reason}`, detail, [this.attempt(provider, outcome, reason as AttemptTerminal, detail)]));
    this.count(dataset, board, 'gap');
    this.recordGap(dataset, board, month, `official_${reason}`);
    return 'gap';
  }

  // ------------------------------------------------------------ monthly revenue

  /**
   * One MOPS summary per board and revenue month. The file grows until the filing
   * day of the following month, so a copy fetched on or before that day is
   * refreshed (at most once per Taipei day). `coversThrough` = day it was read.
   */
  private async revenue(board: MarketBoard, month: string): Promise<TaskOutcome> {
    const rel = monthlyPath('revenue', board, month);
    const existing = readMarketDoc(this.dataDir, rel);
    const today = taipeiDate(this.now());
    const filingDay = `${addCalendarMonths(`${month}-01`, 1).slice(0, 7)}-${String(DESK_POLICY.cheapValue.revenueFilingDay).padStart(2, '0')}`;
    const through = existing?.status === 'complete' ? existing.coversThrough ?? '' : '';
    if (through > filingDay || through >= today || (existing?.status === 'gap' && this.options.retryGaps === false)) {
      this.count('revenue', board, 'skipped');
      return 'skipped';
    }
    if (this.stoppedLanes.has(REVENUE_LANE)) {
      this.count('revenue', board, 'deferred');
      return 'deferred';
    }
    this.reserveBudget();
    const outcome = await this.http.getText(officialUrl.mopsRevenue(board, month));
    this.noteLane(REVENUE_LANE, outcome);
    const parsed = outcome.terminal === 'complete' ? parseMopsRevenue(outcome.payload as string, month) : null;
    const base = this.baseDoc('revenue', board, month, today);
    if (parsed?.kind === 'rows') {
      writeMarketDoc(this.dataDir, rel, {
        ...base,
        provider: 'mops',
        authority: 'official_primary',
        sourceUrl: outcome.url,
        responseSha256: outcome.sha256,
        responseBytes: outcome.bytes,
        status: 'complete',
        rows: parsed.rows,
        rowCount: parsed.rows.length,
        coversThrough: today,
        attempts: [this.attempt('mops', outcome, 'complete')],
      });
      this.count('revenue', board, 'complete');
      return 'complete';
    }
    const reason = parsed ? parsed.kind : outcome.terminal;
    const detail = parsed && 'detail' in parsed ? parsed.detail : outcome.detail;
    if (existing?.status === 'complete') {
      this.notes.push(`revenue ${board} ${month}: refresh failed (${reason}); kept the copy read on ${existing.coversThrough}.`);
    } else {
      writeMarketDoc(this.dataDir, rel, this.gapDoc(base, existing, 'gap', `official_${reason}`, detail, [this.attempt('mops', outcome, reason as AttemptTerminal, detail)]));
    }
    this.count('revenue', board, 'gap');
    this.recordGap('revenue', board, month, `official_${reason}`);
    return 'gap';
  }

  // ------------------------------------------------------------ plan + run

  private plan(end: IsoDate): Task[] {
    const tasks: Task[] = [];
    const start = this.windowDates[0];
    const endMonth = end.slice(0, 7);
    const months = monthsBetween(start.slice(0, 7), endMonth).reverse();
    for (const board of MARKET_BOARDS) {
      const lane = laneOf(board);
      const push = (dataset: MarketDataset, period: string, run: () => Promise<TaskOutcome>) => {
        if (this.wants(dataset, board)) tasks.push({ lane, key: `${dataset}/${board}/${period}`, dataset, board, period, run });
      };
      if (this.options.monthEndOnly) {
        for (const date of lastDatePerMonth(this.windowDates).reverse()) {
          // The scheduled last session can turn out closed (e.g. typhoon 2024-10-31): step back inside the month.
          const candidates = this.windowDates.filter((day) => day.slice(0, 7) === date.slice(0, 7)).reverse().slice(0, MONTH_END_FALLBACK_SESSIONS);
          for (const dataset of DAILY_DATASETS) {
            push(dataset, date, async () => {
              let outcome: TaskOutcome = 'gap';
              for (const day of candidates) {
                const result = await this.daily(dataset, board, day, { needDoc: true });
                outcome = result.outcome;
                if (outcome === 'deferred' || result.doc?.status === 'complete') break;
              }
              return outcome;
            });
          }
        }
        continue;
      }
      for (const month of months) push('index', month, () => this.monthly('index', board, month, end));
      const dispositionMonths = monthsBetween(addCalendarMonths(`${start.slice(0, 7)}-01`, -DISPOSITION_LOOKBACK_MONTHS).slice(0, 7), endMonth).reverse();
      for (const month of dispositionMonths) push('disposition', month, () => this.monthly('disposition', board, month, end));
      if (board === 'TWSE') {
        const suspensionMonths = monthsBetween(addCalendarMonths(`${start.slice(0, 7)}-01`, -SUSPENSION_LOOKBACK_MONTHS).slice(0, 7), endMonth).reverse();
        for (const month of suspensionMonths) push('suspension', month, () => this.monthly('suspension', board, month, end));
      } else {
        // One current-year snapshot from TPEx; earlier years are a stated coverage gap.
        const snapshotMonth = taipeiDate(this.now()).slice(0, 7);
        push('suspension', snapshotMonth, () => this.monthly('suspension', board, snapshotMonth, end));
      }
      // The months a screen on `end` can need: the filed window, plus one for dates before the filing day.
      if (this.wants('revenue', board)) {
        for (let back = 1; back <= DESK_POLICY.cheapValue.revenueMonths + 1; back += 1) {
          const month = addCalendarMonths(`${endMonth}-01`, -back).slice(0, 7);
          tasks.push({ lane: REVENUE_LANE, key: `revenue/${board}/${month}`, dataset: 'revenue', board, period: month, run: () => this.revenue(board, month) });
        }
      }
      for (const date of [...this.windowDates].reverse()) {
        for (const dataset of DAILY_DATASETS) push(dataset, date, async () => (await this.daily(dataset, board, date)).outcome);
      }
    }
    return tasks;
  }

  async run(): Promise<IngestReport> {
    const startedAt = this.stamp();
    const today = taipeiDate(this.now());
    const days = this.options.days ?? DEFAULT_BACKFILL_TRADING_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > 2_000) throw new Error('desk_ingest_days_invalid');
    if (this.options.endDate && this.options.endDate > today) throw new Error('desk_ingest_end_in_future');

    // 1. Official calendar for every year the window can touch.
    const roughEnd = this.options.endDate ?? today;
    const roughStart = addCalendarDays(roughEnd, -Math.ceil(days * 1.6) - 10);
    const calendarDocs: (MarketDoc<CalendarRow> | null)[] = [];
    try {
      for (let year = Number(roughStart.slice(0, 4)); year <= Number(roughEnd.slice(0, 4)); year += 1) {
        calendarDocs.push(await this.ensureCalendarYear(year, today));
      }
    } catch (error) {
      if (!(error instanceof BudgetExhausted)) throw error;
      this.stopped = error.message;
    }
    if (calendarDocs.some((doc) => doc === null) || this.stopped) {
      throw new Error(`desk_ingest_calendar_unavailable: the official holiday schedule could not be loaded (${this.stopped ?? 'see gaps'}); nothing else was fetched.`);
    }
    const knownClosures = this.unscheduledClosures();
    this.calendar = calendarFromDocs(calendarDocs, knownClosures);
    this.reconcileClosures(knownClosures);
    const end = this.options.endDate ? this.calendar.shiftTradingDays(this.options.endDate, 0) : this.calendar.latestClosedTradingDay(this.now());
    this.windowDates = this.calendar.lastTradingDays(end, days);

    // 2. Two host lanes in parallel; each lane is sequential and paced.
    const tasks = this.plan(end);
    const lanes = new Map<Lane, Task[]>();
    for (const task of tasks) lanes.set(task.lane, [...(lanes.get(task.lane) ?? []), task]);
    let done = 0;
    const total = tasks.length;
    await Promise.all(
      [...lanes.values()].map(async (laneTasks) => {
        for (const task of laneTasks) {
          if (this.stopped) {
            this.count(task.dataset, task.board, 'deferred');
            continue;
          }
          try {
            const outcome = await task.run();
            done += 1;
            if (outcome !== 'skipped') this.log(`[${done}/${total}] ${task.key}: ${outcome} (requests ${this.http.requestCount})`);
          } catch (error) {
            if (error instanceof BudgetExhausted) {
              this.stopped = error.message;
              this.count(task.dataset, task.board, 'deferred');
              continue;
            }
            throw error;
          }
        }
      }),
    );

    // Closures TWSE reported during this run (the TPEx lane may have stored them as gaps first).
    this.reconcileClosures(this.unscheduledClosures().filter((date) => !knownClosures.includes(date)));
    for (const entry of Object.values(this.counts)) if (entry.gap === 0) delete entry.gap;

    const report: IngestReport = {
      kind: 'desk-market-ingest-run',
      startedAt,
      finishedAt: this.stamp(),
      window: { start: this.windowDates[0], end, tradingDays: this.windowDates.length, closedDatesKnown: this.calendar.closedDatesKnown },
      requests: this.http.requestCount,
      stopped: this.stopped,
      counts: this.counts,
      gaps: this.gaps,
      notes: this.notes,
    };
    if (this.wants('suspension', 'TPEx')) {
      report.notes.push('TPEx suspensions come from the current-year official history only; earlier TPEx suspensions are a coverage gap (see coverageFrom).');
    }
    writeDeskReport(this.dataDir, report);
    return report;
  }
}

function writeDeskReport(dataDir: DeskDataDir, report: IngestReport) {
  writeDeskFile(dataDir, runReportPath(report.startedAt), serializeDeskDocument(report));
}

export async function runMarketIngest(options: IngestOptions): Promise<IngestReport> {
  return new MarketIngest(options).run();
}

