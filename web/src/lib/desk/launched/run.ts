/**
 * Scan every stored TWSE / TPEx common stock and persist
 * `scan/launched/<date>.{json,md}`. Reads stored data only; makes no request.
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import { loadDailyDoc, loadDispositionEvents, loadMarketCalendar, loadSuspensionEvents, tradingStatusOn } from '../core/market/read.ts';
import { listMonthlyDocs, monthlyPath, readMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type DispositionEvent, type LimitRow, type PriceRow, type SuspensionEvent } from '../core/market/types.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { assertIsoDate, type IsoDate } from '../core/time.ts';
import type { DataGap, DeskDocumentMeta, MarketBoard, SourceMention, Symbol4 } from '../core/types.ts';
import { readInvestanchorsMentions } from '../sources/investanchors.ts';
import { readPodcastMentions } from '../sources/podcast.ts';
import { readTelegramMentions } from '../sources/telegram.ts';
import { readThreadsMentions } from '../sources/threads-discovery.ts';
import { evaluateLaunch, type LaunchEvaluation } from './detect.ts';
import { renderLaunchedScan } from './render.ts';
import type { SessionRow } from './series.ts';
import { advanceWatchlist, type Promotion, type WatchEntry } from './watchlist.ts';

/**
 * Sessions read per board. A read window, not a threshold: the rules need 60, the
 * rest covers suspended stretches and seeds the ATR.
 */
const HISTORY_SESSIONS = 120;
const SCAN_ROOT = 'scan/launched';

export interface LaunchedStock extends Omit<LaunchEvaluation, 'state' | 'reason'> {
  symbol: Symbol4;
  name: string;
  board: MarketBoard;
  /** `wait: ...` markers plus trading status, for the report. */
  flags: string[];
  status: { disposition: DispositionEvent | null; suspension: SuspensionEvent | null };
  /** False under disposition, suspension or without a quote today: listed, never in the Top 10. */
  top10Eligible: boolean;
  mentions: SourceMention[];
  /** Set when the stock came up from the watchlist. */
  promotion: Promotion | null;
}

export interface LaunchedDocument extends DeskDocumentMeta {
  kind: 'desk-launched-scan';
  scanned: number;
  launched: LaunchedStock[];
  watchlist: WatchEntry[];
  /** Left the watchlist since the previous scan because the mention expired. */
  watchlistDropped: Symbol4[];
  insufficientHistory: Array<{ symbol: Symbol4; name: string; board: MarketBoard; reason: 'insufficient_history'; bars: number }>;
  counts: Record<string, number>;
  gaps: DataGap[];
}

interface BoardHistory {
  rows: Map<Symbol4, SessionRow[]>;
  gaps: DataGap[];
}

/** The unbroken run of stored sessions ending on the trading date. */
function loadBoard(dataDir: DeskDataDir, board: MarketBoard, sessions: readonly IsoDate[]): BoardHistory {
  const asOf = sessions.at(-1)!;
  const rows = new Map<Symbol4, SessionRow[]>();
  const gaps: DataGap[] = [];
  const window = new Set(sessions.slice(-DESK_POLICY.launched.windowTradingDays));
  for (let i = sessions.length - 1; i >= 0; i -= 1) {
    const date = sessions[i];
    const prices = loadDailyDoc<PriceRow>(dataDir, 'prices', board, date);
    const limits = loadDailyDoc<LimitRow>(dataDir, 'limits', board, date);
    if (prices?.status !== 'complete' || (date === asOf && limits?.status !== 'complete')) {
      if (date === asOf) throw new Error(`desk_launched_missing_data: prices/limits ${board} ${asOf} not stored; run \`npm run desk -- ingest\` first`);
      gaps.push({ dataset: `prices/${board}`, reason: `history starts after ${date} (not stored)`, lastSeen: sessions[i + 1] });
      break;
    }
    if (limits?.status !== 'complete' && window.has(date)) gaps.push({ dataset: `limits/${board}`, reason: `limit-up not judged on ${date}` });
    const limitBySymbol = new Map((limits?.status === 'complete' ? limits.rows : []).map((row) => [row.symbol, row]));
    for (const price of prices.rows) {
      const list = rows.get(price.symbol) ?? [];
      list.push({ date, price, limit: limitBySymbol.get(price.symbol) ?? null });
      rows.set(price.symbol, list);
    }
  }
  for (const list of rows.values()) list.reverse();
  return { rows, gaps };
}

/** Disposition / suspension lists that do not reach the trading date are reported, not assumed empty. */
function statusGaps(dataDir: DeskDataDir, asOf: IsoDate): DataGap[] {
  return (['disposition', 'suspension'] as const).flatMap((dataset) =>
    MARKET_BOARDS.flatMap((board) => {
      const covered = listMonthlyDocs(dataDir, dataset, board).some((month) => {
        const doc = readMarketDoc(dataDir, monthlyPath(dataset, board, month));
        return doc?.status === 'complete' && (doc.coversThrough ?? '') >= asOf;
      });
      return covered ? [] : [{ dataset: `${dataset}/${board}`, reason: `not stored through ${asOf}` }];
    }),
  );
}

export function sourceMentions(dataDir: DeskDataDir, asOf: IsoDate): Map<Symbol4, SourceMention[]> {
  const merged = new Map<Symbol4, SourceMention[]>();
  for (const read of [readTelegramMentions, readInvestanchorsMentions, readPodcastMentions, readThreadsMentions]) {
    for (const [symbol, list] of read(dataDir, asOf)) merged.set(symbol, [...(merged.get(symbol) ?? []), ...list]);
  }
  for (const list of merged.values()) list.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  return merged;
}

/** Latest scan strictly before `asOf`. */
function previousScan(dataDir: DeskDataDir, asOf: IsoDate): LaunchedDocument | null {
  const root = resolveDeskPath(dataDir, SCAN_ROOT);
  if (!fs.existsSync(root)) return null;
  const date = fs
    .readdirSync(root)
    .filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/u.test(file) && file.slice(0, 10) < asOf)
    .sort()
    .at(-1);
  return date ? (JSON.parse(fs.readFileSync(resolveDeskPath(dataDir, SCAN_ROOT, date), 'utf8')) as LaunchedDocument) : null;
}

export interface LaunchedScanOptions {
  dataDir: DeskDataDir;
  now?: () => Date;
  /** Trading day to scan; default = latest closed trading day of the official calendar. */
  date?: IsoDate;
}

export function runLaunchedScan(options: LaunchedScanOptions) {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const calendar = loadMarketCalendar(dataDir);
  const latest = calendar.latestClosedTradingDay(now());
  const asOf = options.date ? assertIsoDate(options.date) : latest;
  if (asOf > latest) throw new Error(`desk_launched_date_not_closed: ${asOf} has not closed (latest is ${latest})`);
  if (!calendar.isTradingDay(asOf)) throw new Error(`desk_launched_not_a_trading_day: ${asOf}`);
  const sessions = calendar.lastTradingDays(asOf, HISTORY_SESSIONS);
  const windowSessions = sessions.slice(-DESK_POLICY.launched.windowTradingDays);

  const dispositions = loadDispositionEvents(dataDir);
  const suspensions = loadSuspensionEvents(dataDir);
  const mentions = sourceMentions(dataDir, asOf);
  const gaps = statusGaps(dataDir, asOf);
  const statusUnverified = gaps.length > 0;

  const launched: LaunchedStock[] = [];
  const insufficientHistory: LaunchedDocument['insufficientHistory'] = [];
  const described = new Map<Symbol4, { name: string; reason: string }>();
  const counts: Record<string, number> = {};
  for (const board of MARKET_BOARDS) {
    const history = loadBoard(dataDir, board, sessions);
    gaps.push(...history.gaps);
    for (const [symbol, rows] of history.rows) {
      // Delisted or moved boards: not quoted anywhere inside the window.
      if (rows.at(-1)!.date < windowSessions[0]) continue;
      const { state, reason, ...evaluation } = evaluateLaunch(rows, windowSessions);
      const name = rows.at(-1)!.price.name;
      described.set(symbol, { name, reason });
      counts[reason] = (counts[reason] ?? 0) + 1;
      if (state === 'insufficient_history') insufficientHistory.push({ symbol, name, board, reason: 'insufficient_history', bars: evaluation.barCount });
      if (state !== 'launched') continue;
      const status = tradingStatusOn(symbol, asOf, dispositions, suspensions);
      const quoted = rows.at(-1)!.date === asOf && !rows.at(-1)!.price.noTrade;
      const scheduled = dispositions.find((event) => event.symbol === symbol && event.start > asOf && event.announcedDate <= asOf);
      const flags = [...evaluation.waits];
      if (status.disposition) flags.push(`status: disposition until ${status.disposition.end}`);
      if (status.suspension) flags.push('status: suspended');
      if (!quoted) flags.push('status: not_quoted');
      if (scheduled) flags.push(`status: disposition_scheduled from ${scheduled.start}`);
      if (statusUnverified) flags.push('status: unverified');
      launched.push({
        symbol,
        name,
        board,
        ...evaluation,
        flags,
        status,
        top10Eligible: quoted && !status.disposition && !status.suspension,
        mentions: mentions.get(symbol) ?? [],
        promotion: null,
      });
    }
  }
  launched.sort((a, b) => a.symbol.localeCompare(b.symbol));
  insufficientHistory.sort((a, b) => a.symbol.localeCompare(b.symbol));

  const { watchlist, promotions, dropped } = advanceWatchlist({
    asOf,
    mentions,
    launched: new Set(launched.map((item) => item.symbol)),
    describe: (symbol) => described.get(symbol),
    previous: previousScan(dataDir, asOf),
  });
  for (const item of launched) item.promotion = promotions.get(item.symbol) ?? null;

  const document: LaunchedDocument = {
    ...createDocumentMeta({
      kind: 'desk-launched-scan',
      tradingDate: asOf,
      generatedAt: now(),
      inputDates: { prices: asOf, limits: asOf },
    }),
    kind: 'desk-launched-scan',
    scanned: described.size,
    launched,
    watchlist,
    watchlistDropped: dropped,
    insufficientHistory,
    counts,
    gaps,
  };
  const markdown = renderLaunchedScan(document);
  const jsonPath = writeDeskFile(dataDir, `${SCAN_ROOT}/${asOf}.json`, serializeDeskDocument(document));
  writeDeskFile(dataDir, `${SCAN_ROOT}/${asOf}.md`, markdown);
  return { document, markdown, jsonPath };
}
