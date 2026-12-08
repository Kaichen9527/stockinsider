/**
 * Score technical and chips timing for the stocks that PASSED the valuation gate
 * and persist `timing/<date>.{json,md}`. Reads stored data only; makes no request.
 *
 * Inputs (all under DESK_DATA_DIR):
 * - `valuation/<date>.json` from `desk valuation` (only `promoted` stocks are scored);
 * - daily prices / limits (price basis), institutional and margin documents;
 * - monthly board index documents (relative strength).
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import { loadDailyDoc, loadMarketCalendar } from '../core/market/read.ts';
import { listMonthlyDocs, monthlyPath, readMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type IndexBar, type InstitutionalRow, type LimitRow, type MarginRow, type PriceRow } from '../core/market/types.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { assertIsoDate, type IsoDate } from '../core/time.ts';
import type { DataGap, DeskDocumentMeta, LaunchTrigger, MarketBoard, Symbol4 } from '../core/types.ts';
import { adjustedSeries, type SessionRow } from '../launched/series.ts';
import type { ValuationDocument } from '../valuation/run.ts';
import { orderByTiming, type NotOrderedReason } from './order.ts';
import { renderTiming } from './render.ts';
import { scoreTiming, TIMING_MAX_SCORE, TIMING_MODEL_VERSION, type DatedClose, type FlowSession, type MarginSession, type TimingResult } from './score.ts';

const VALUATION_ROOT = 'valuation';
const OUT_ROOT = 'timing';
/**
 * Sessions read per board: a read window, not a threshold. `minBars` (240) must
 * fit after no-trade days and an unexplained price jump drop bars.
 */
const HISTORY_SESSIONS = 300;

export interface TimedStock {
  symbol: Symbol4;
  name: string;
  board: MarketBoard;
  /** Always `promoted`: only stocks that passed the valuation gate are scored. */
  stage: 'promoted';
  baseUpside: number;
  passesGate: boolean;
  launchTrigger: { type: LaunchTrigger; date: IsoDate } | null;
  top10Eligible: boolean;
  flags: string[];
  timing: TimingResult;
  /** 1-based order among `ordered`; null when not ordered. */
  rank: number | null;
  notOrderedReason: NotOrderedReason | null;
  /** Price-basis caveats (re-based or truncated history). */
  notes: string[];
}

export interface TimingDocument extends DeskDocumentMeta {
  kind: 'desk-timing';
  modelVersion: string;
  maxScore: number;
  /** Valuation gate (fraction) the ordered stocks passed. */
  valuationGate: number;
  /** Passed valuation, scored and eligible: in timing order. */
  ordered: TimedStock[];
  /** Passed valuation but not ordered (insufficient history, disposition / suspension / no quote). */
  notOrdered: TimedStock[];
  /** Never scored: below the valuation gate or momentum-only (valuation null). */
  notScored: Array<{ symbol: Symbol4; name: string; reason: 'below_valuation_gate' | 'valuation_null'; baseUpside: number | null }>;
  counts: Record<string, number>;
  gaps: DataGap[];
}

export interface TimingRunOptions {
  dataDir: DeskDataDir;
  now?: () => Date;
  /** Trading day; default = latest stored valuation. */
  date?: IsoDate;
}

function latestValuationDate(dataDir: DeskDataDir): IsoDate | null {
  const root = resolveDeskPath(dataDir, VALUATION_ROOT);
  if (!fs.existsSync(root)) return null;
  return fs.readdirSync(root).filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/u.test(file)).sort().at(-1)?.slice(0, 10) ?? null;
}

/** The unbroken run of stored price sessions ending on the trading date, for the wanted symbols only. */
function loadPriceHistory(dataDir: DeskDataDir, board: MarketBoard, sessions: readonly IsoDate[], wanted: ReadonlySet<Symbol4>, gaps: DataGap[]) {
  const asOf = sessions.at(-1)!;
  const rows = new Map<Symbol4, SessionRow[]>();
  for (let i = sessions.length - 1; i >= 0; i -= 1) {
    const date = sessions[i];
    const prices = loadDailyDoc<PriceRow>(dataDir, 'prices', board, date);
    if (prices?.status !== 'complete') {
      if (date === asOf) throw new Error(`desk_timing_missing_data: prices ${board} ${asOf} not stored; run \`npm run desk -- ingest\` first`);
      gaps.push({ dataset: `prices/${board}`, reason: `history starts after ${date} (not stored)`, lastSeen: sessions[i + 1] });
      break;
    }
    const limits = loadDailyDoc<LimitRow>(dataDir, 'limits', board, date);
    const limitBySymbol = new Map((limits?.status === 'complete' ? limits.rows : []).map((row) => [row.symbol, row]));
    for (const price of prices.rows) {
      if (!wanted.has(price.symbol)) continue;
      const list = rows.get(price.symbol) ?? [];
      list.push({ date, price, limit: limitBySymbol.get(price.symbol) ?? null });
      rows.set(price.symbol, list);
    }
  }
  for (const list of rows.values()) list.reverse();
  return rows;
}

function loadIndex(dataDir: DeskDataDir, board: MarketBoard, end: IsoDate): DatedClose[] {
  return listMonthlyDocs(dataDir, 'index', board)
    .flatMap((month) => {
      const doc = readMarketDoc<IndexBar>(dataDir, monthlyPath('index', board, month));
      return doc?.status === 'complete' ? doc.rows.filter((bar) => bar.date <= end).map((bar) => ({ date: bar.date, close: bar.close })) : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

interface ChipsHistory {
  flows: Map<Symbol4, FlowSession[]>;
  margin: Map<Symbol4, MarginSession[]>;
  institutionalStored: number;
  marginStored: number;
}

/** Per-session flows and margin balances; a missing document or row is `null`, never zero. */
function loadChips(dataDir: DeskDataDir, board: MarketBoard, sessions: readonly IsoDate[], wanted: ReadonlySet<Symbol4>, gaps: DataGap[]): ChipsHistory {
  const p = DESK_POLICY.technical;
  const flowSessions = sessions.slice(-p.chipsLongDays);
  const marginSessions = sessions.slice(-(p.chipsLongDays + 1));
  const flows = new Map<Symbol4, FlowSession[]>([...wanted].map((symbol) => [symbol, []]));
  const margin = new Map<Symbol4, MarginSession[]>([...wanted].map((symbol) => [symbol, []]));
  let institutionalStored = 0;
  let marginStored = 0;
  for (const date of flowSessions) {
    const doc = loadDailyDoc<InstitutionalRow>(dataDir, 'institutional', board, date);
    const bySymbol = new Map(doc?.status === 'complete' ? doc.rows.map((row) => [row.symbol, row]) : []);
    if (doc?.status === 'complete') institutionalStored += 1;
    else gaps.push({ dataset: `institutional/${board}`, reason: `${date} ${doc ? `is ${doc.status}` : 'not stored'}` });
    for (const symbol of wanted) {
      const row = bySymbol.get(symbol);
      flows.get(symbol)!.push({ date, foreignNet: row?.foreignNet ?? null, trustNet: row?.trustNet ?? null });
    }
  }
  for (const date of marginSessions) {
    const doc = loadDailyDoc<MarginRow>(dataDir, 'margin', board, date);
    const bySymbol = new Map(doc?.status === 'complete' ? doc.rows.map((row) => [row.symbol, row]) : []);
    if (doc?.status === 'complete') marginStored += 1;
    else gaps.push({ dataset: `margin/${board}`, reason: `${date} ${doc ? `is ${doc.status}` : 'not stored'}` });
    for (const symbol of wanted) margin.get(symbol)!.push({ date, marginBalance: bySymbol.get(symbol)?.marginBalance ?? null });
  }
  return { flows, margin, institutionalStored, marginStored };
}

export function runTiming(options: TimingRunOptions) {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const asOf = options.date ? assertIsoDate(options.date) : latestValuationDate(dataDir);
  if (!asOf) throw new Error('desk_timing_no_valuation: no valuation stored; run `npm run desk -- valuation` first');
  const valuationFile = resolveDeskPath(dataDir, VALUATION_ROOT, `${asOf}.json`);
  if (!fs.existsSync(valuationFile)) throw new Error(`desk_timing_no_valuation: valuation/${asOf}.json not stored; run \`npm run desk -- valuation --date ${asOf}\` first`);
  const valuation = JSON.parse(fs.readFileSync(valuationFile, 'utf8')) as ValuationDocument;
  const calendar = loadMarketCalendar(dataDir);
  if (calendar.closedDatesKnown && !calendar.isTradingDay(asOf)) throw new Error(`desk_timing_not_a_trading_day: ${asOf}`);
  const sessions = calendar.lastTradingDays(asOf, HISTORY_SESSIONS);
  const gaps: DataGap[] = [];

  const promoted = valuation.promoted;
  const timed: TimedStock[] = [];
  const indexEnd: Record<string, IsoDate | null> = {};
  for (const board of MARKET_BOARDS) {
    const stocks = promoted.filter((item) => item.board === board);
    if (!stocks.length) continue;
    const wanted = new Set(stocks.map((item) => item.symbol));
    const history = loadPriceHistory(dataDir, board, sessions, wanted, gaps);
    const index = loadIndex(dataDir, board, asOf);
    indexEnd[`index_${board}`] = index.at(-1)?.date ?? null;
    if (index.at(-1)?.date !== asOf) gaps.push({ dataset: `index/${board}`, reason: `not stored through ${asOf}`, lastSeen: index.at(-1)?.date ?? null });
    const chips = loadChips(dataDir, board, sessions, wanted, gaps);
    for (const stock of stocks) {
      const series = adjustedSeries(history.get(stock.symbol) ?? []);
      const notes: string[] = [];
      if (series.rebasedOn.length) notes.push(`price_basis_rebased: ${series.rebasedOn.join(', ')}`);
      if (series.truncatedAt) notes.push(`price_basis_unexplained_jump: ${series.truncatedAt}`);
      const timing = scoreTiming({
        bars: series.bars,
        index,
        flows: chips.flows.get(stock.symbol) ?? [],
        margin: chips.margin.get(stock.symbol) ?? [],
        chipsUnavailable: {
          institutional: chips.institutionalStored === 0 ? `institutional/${board} not stored for the last ${DESK_POLICY.technical.chipsLongDays} sessions` : undefined,
          margin: chips.marginStored === 0 ? `margin/${board} not stored for the last ${DESK_POLICY.technical.chipsLongDays + 1} sessions` : undefined,
        },
      });
      timed.push({
        symbol: stock.symbol,
        name: stock.name,
        board,
        stage: 'promoted',
        baseUpside: stock.valuation!.baseUpside,
        passesGate: stock.valuation!.passesGate,
        launchTrigger: stock.launchTrigger,
        top10Eligible: stock.top10Eligible,
        flags: stock.flags,
        timing,
        rank: null,
        notOrderedReason: null,
        notes,
      });
    }
  }

  const { ordered, notOrdered } = orderByTiming(timed);
  ordered.forEach((item, i) => (item.rank = i + 1));
  for (const { item, reason } of notOrdered) item.notOrderedReason = reason;

  const notScored: TimingDocument['notScored'] = [
    ...valuation.belowGate.map((item) => ({ symbol: item.symbol, name: item.name, reason: 'below_valuation_gate' as const, baseUpside: item.valuation?.baseUpside ?? null })),
    ...valuation.momentumOnly.map((item) => ({ symbol: item.symbol, name: item.name, reason: 'valuation_null' as const, baseUpside: null })),
  ].sort((a, b) => a.symbol.localeCompare(b.symbol));

  const counts: Record<string, number> = {
    promoted: promoted.length,
    ordered: ordered.length,
    not_ordered: notOrdered.length,
    chips_incomplete: timed.filter((item) => item.timing.state === 'scored' && !item.timing.chipsComplete).length,
    below_valuation_gate: valuation.belowGate.length,
    valuation_null: valuation.momentumOnly.length,
  };
  for (const { reason } of notOrdered) counts[`not_ordered:${reason}`] = (counts[`not_ordered:${reason}`] ?? 0) + 1;

  const document: TimingDocument = {
    ...createDocumentMeta({
      kind: 'desk-timing',
      tradingDate: asOf,
      generatedAt: now(),
      inputDates: { valuation: valuation.tradingDate, prices: asOf, institutional: asOf, margin: asOf, ...indexEnd },
    }),
    kind: 'desk-timing',
    modelVersion: TIMING_MODEL_VERSION,
    maxScore: TIMING_MAX_SCORE,
    valuationGate: DESK_POLICY.valuation.minBaseUpside,
    ordered,
    notOrdered: notOrdered.map(({ item }) => item),
    notScored,
    counts,
    gaps,
  };
  const markdown = renderTiming(document);
  const jsonPath = writeDeskFile(dataDir, `${OUT_ROOT}/${asOf}.json`, serializeDeskDocument(document));
  writeDeskFile(dataDir, `${OUT_ROOT}/${asOf}.md`, markdown);
  return { document, markdown, jsonPath };
}
