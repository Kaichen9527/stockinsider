/**
 * Value every launched stock of a scan and apply the base-case upside gate;
 * persist `valuation/<date>.{json,md}`. Reads stored data only; makes no request.
 *
 * Inputs (all under DESK_DATA_DIR):
 * - `scan/launched/<date>.json` from `desk launched`;
 * - official close and P/E of the day, and month-end P/E history (`market/daily/...`);
 * - 定錨 article extractions (`sources/investanchors/articles.json`);
 * - hand-entered broker / worksheet estimates (`sources/estimates.json`, optional);
 * - reported quarterly facts (`financials/facts/<symbol>.json`, optional) for the system forward EPS,
 *   used only when published on or before the trading date.
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import { loadDailyDoc, loadMarketCalendar } from '../core/market/read.ts';
import { dailyPath, listDailyDocs, peekMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type MarketDoc, type PriceRow, type ValuationRow } from '../core/market/types.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays, addCalendarMonths, assertIsoDate, isIsoDate, type IsoDate } from '../core/time.ts';
import type { DataGap, DeskDocumentMeta, LaunchTrigger, MarketBoard, Symbol4 } from '../core/types.ts';
import type { LaunchedDocument } from '../launched/run.ts';
import { readInvestanchorsArticles } from '../sources/investanchors.ts';
import { valueStock, type AnchoredValuationResult } from './anchored.ts';
import {
  bridgeEstimate,
  exchangeImpliedTtm,
  investanchorsEstimates,
  judgeSourceRows,
  trailingStability,
  type EpsEstimate,
  type ForwardBridgeLike,
  type MechanicalGap,
  type PriorPrint,
  type SourceEstimateInput,
  type SystemEpsGap,
} from './eps.ts';
import { buildSystemEps, readFinancialFacts } from './system-eps.ts';
import { loadPeHistory, monthEndDates } from './pe-history.ts';
import { renderValuation } from './render.ts';

const SCAN_ROOT = 'scan/launched';
const OUT_ROOT = 'valuation';
export const ESTIMATES_PATH = 'sources/estimates.json';

export type ValuationStage = 'promoted' | 'below_gate' | 'momentum_only';

export interface StockValuation extends AnchoredValuationResult {
  symbol: Symbol4;
  name: string;
  board: MarketBoard;
  stage: ValuationStage;
  launchTrigger: { type: LaunchTrigger; date: IsoDate } | null;
  /** From the launched scan (disposition / suspension / no quote) AND a computable valuation. */
  top10Eligible: boolean;
  flags: string[];
}

export interface ValuationDocument extends DeskDocumentMeta {
  kind: 'desk-valuation';
  gate: number;
  /** Base-case upside >= gate: go on to timing. */
  promoted: StockValuation[];
  /** Valued, upside below the gate: shown with upside and gate, not promoted. */
  belowGate: StockValuation[];
  /** `valuation: null`: momentum-only, never in the Top 10. */
  momentumOnly: StockValuation[];
  peHistory: { sampling: 'month_end'; windowMonths: number; monthEndsStored: number; from: IsoDate | null; to: IsoDate | null };
  counts: Record<string, number>;
  gaps: DataGap[];
  /** Hand-entered estimate rows that could not be read. */
  inputErrors: string[];
}

export interface ValuationRunOptions {
  dataDir: DeskDataDir;
  now?: () => Date;
  /** Trading day; default = latest stored launched scan. */
  date?: IsoDate;
  /** Complete forward-earnings-bridge results by symbol (next four quarters), when financial facts exist. */
  bridges?: ReadonlyMap<Symbol4, { bridge: ForwardBridgeLike; latestReportedDate: IsoDate }>;
}

function latestScanDate(dataDir: DeskDataDir): IsoDate | null {
  const root = resolveDeskPath(dataDir, SCAN_ROOT);
  if (!fs.existsSync(root)) return null;
  return fs.readdirSync(root).filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/u.test(file)).sort().at(-1)?.slice(0, 10) ?? null;
}

const ORIGINS = new Set(['investanchors', 'broker', 'owner_worksheet']);
const BASES = new Set(['estimate', 'reported', 'unspecified']);

function rangeOrNull(value: unknown): { low: number; high: number } | null | 'invalid' {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return { low: value, high: value };
  const v = value as { low?: unknown; high?: unknown };
  if (typeof v === 'object' && typeof v.low === 'number' && typeof v.high === 'number' && Number.isFinite(v.low) && Number.isFinite(v.high) && v.low <= v.high) {
    return { low: v.low, high: v.high };
  }
  return 'invalid';
}

/** Hand-entered estimates; a malformed row is reported, never guessed. */
export function readEstimateInputs(dataDir: DeskDataDir): { rows: SourceEstimateInput[]; errors: string[] } {
  const file = resolveDeskPath(dataDir, ESTIMATES_PATH);
  if (!fs.existsSync(file)) return { rows: [], errors: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    // Hand-edited file: fail loudly, naming the file (a bare SyntaxError names nothing).
    throw new Error(`desk_valuation_estimates_invalid_json: ${ESTIMATES_PATH}: ${(error as Error).message}`);
  }
  if (!Array.isArray(parsed)) return { rows: [], errors: [`${ESTIMATES_PATH}: expected a JSON array`] };
  const rows: SourceEstimateInput[] = [];
  const errors: string[] = [];
  parsed.forEach((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const eps = rangeOrNull(item.eps);
    const pe = rangeOrNull(item.pe);
    const problems = [
      typeof item.symbol === 'string' && /^\d{4}$/u.test(item.symbol) ? null : 'symbol',
      ORIGINS.has(item.origin as string) ? null : 'origin',
      item.publishedDate === null || isIsoDate(item.publishedDate) ? null : 'publishedDate',
      BASES.has(item.basis as string) ? null : 'basis',
      eps === 'invalid' ? 'eps' : null,
      pe === 'invalid' ? 'pe' : null,
      item.period === null || typeof item.period === 'string' ? null : 'period',
    ].filter(Boolean);
    if (problems.length) {
      errors.push(`${ESTIMATES_PATH}[${index}]: invalid ${problems.join(', ')}`);
      return;
    }
    rows.push({
      symbol: item.symbol as string,
      origin: item.origin as SourceEstimateInput['origin'],
      publishedDate: (item.publishedDate as string | null) ?? null,
      url: typeof item.url === 'string' ? item.url : null,
      quote: typeof item.quote === 'string' ? item.quote : null,
      period: (item.period as string | null) ?? null,
      basis: item.basis as SourceEstimateInput['basis'],
      eps: eps as SourceEstimateInput['eps'],
      pe: pe as SourceEstimateInput['pe'],
      targetPrice: typeof item.targetPrice === 'number' && Number.isFinite(item.targetPrice) ? item.targetPrice : null,
    });
  });
  return { rows, errors };
}

export function runValuation(options: ValuationRunOptions) {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const asOf = options.date ? assertIsoDate(options.date) : latestScanDate(dataDir);
  if (!asOf) throw new Error('desk_valuation_no_scan: no launched scan stored; run `npm run desk -- launched` first');
  const scanFile = resolveDeskPath(dataDir, SCAN_ROOT, `${asOf}.json`);
  if (!fs.existsSync(scanFile)) throw new Error(`desk_valuation_no_scan: scan/launched/${asOf}.json not stored; run \`npm run desk -- launched --date ${asOf}\` first`);
  const scan = JSON.parse(fs.readFileSync(scanFile, 'utf8')) as LaunchedDocument;
  const gaps: DataGap[] = [];

  // Close and P/E of the day, per board.
  const closes = new Map<Symbol4, number | null>();
  const pes = new Map<Symbol4, number | null>();
  const peCitation = new Map<MarketBoard, string>();
  for (const board of MARKET_BOARDS) {
    const prices = loadDailyDoc<PriceRow>(dataDir, 'prices', board, asOf);
    if (prices?.status === 'complete') for (const row of prices.rows) closes.set(row.symbol, row.noTrade ? null : row.close);
    else gaps.push({ dataset: `prices/${board}`, reason: `not stored for ${asOf}` });
    const valuation = loadDailyDoc<ValuationRow>(dataDir, 'valuation', board, asOf);
    if (valuation?.status === 'complete') {
      for (const row of valuation.rows) pes.set(row.symbol, row.pe);
      peCitation.set(board, `${board} official P/E ${asOf} (${valuation.sourceUrl ?? dailyPath('valuation', board, asOf)})`);
    } else gaps.push({ dataset: `valuation/${board}`, reason: `not stored for ${asOf}` });
  }

  // Official close and P/E about a year earlier, for the trailing-EPS stability check.
  const priorTarget = addCalendarMonths(asOf, -DESK_POLICY.valuation.trailingEpsCompareMonths);
  const prior = new Map<Symbol4, PriorPrint>();
  const priorFloor = addCalendarDays(priorTarget, -DESK_POLICY.valuation.trailingEpsCompareToleranceDays);
  for (const board of MARKET_BOARDS) {
    // Closest stored day (newest first) whose prices AND valuation are both complete: a closed
    // day (no_session), a gap file or a missing valuation document is skipped, not fatal.
    let date: IsoDate | null = null;
    let prices: MarketDoc<PriceRow> | null = null;
    let valuations: MarketDoc<ValuationRow> | null = null;
    for (const day of listDailyDocs(dataDir, 'prices', board)) {
      if (day > priorTarget) continue;
      if (day < priorFloor) break;
      const dayPrices = loadDailyDoc<PriceRow>(dataDir, 'prices', board, day);
      if (dayPrices?.status !== 'complete') continue;
      const dayValuations = loadDailyDoc<ValuationRow>(dataDir, 'valuation', board, day);
      if (dayValuations?.status !== 'complete') continue;
      date = day;
      prices = dayPrices;
      valuations = dayValuations;
      break;
    }
    if (!date || prices?.status !== 'complete' || valuations?.status !== 'complete') {
      gaps.push({ dataset: `prior_print/${board}`, reason: `no complete prices+valuation within ${DESK_POLICY.valuation.trailingEpsCompareToleranceDays} days before ${priorTarget}; trailing EPS cannot be checked` });
      continue;
    }
    const peBySymbol = new Map(valuations.rows.map((row) => [row.symbol, row.pe]));
    for (const row of prices.rows) prior.set(row.symbol, { date, close: row.noTrade ? null : row.close, pe: peBySymbol.has(row.symbol) ? peBySymbol.get(row.symbol) : undefined });
  }

  const symbols = new Set(scan.launched.map((item) => item.symbol));
  const history = loadPeHistory(dataDir, asOf, symbols);
  const firstMonth = addCalendarMonths(`${asOf.slice(0, 7)}-01`, -(DESK_POLICY.valuation.peHistoryMonths - 1)).slice(0, 7);
  // Months with at least one complete official P/E document (gap / no-session files do not count).
  const storedMonthEnds = monthEndDates(
    MARKET_BOARDS.flatMap((board) =>
      listDailyDocs(dataDir, 'valuation', board).filter(
        (date) => date <= asOf && date.slice(0, 7) >= firstMonth && peekMarketDoc(dataDir, dailyPath('valuation', board, date))?.status === 'complete',
      ),
    ),
  );
  if (storedMonthEnds.length < DESK_POLICY.valuation.minPeObservations) {
    gaps.push({
      dataset: 'valuation/month_end_history',
      reason: `only ${storedMonthEnds.length} month-ends stored in the last ${DESK_POLICY.valuation.peHistoryMonths} months; ${DESK_POLICY.valuation.minPeObservations} needed — run \`npm run desk -- ingest --month-end --datasets valuation --days 1300\``,
      lastSeen: storedMonthEnds[0] ?? null,
    });
  }

  const articles = readInvestanchorsArticles(dataDir);
  const manual = readEstimateInputs(dataDir);

  const promoted: StockValuation[] = [];
  const belowGate: StockValuation[] = [];
  const momentumOnly: StockValuation[] = [];
  const factErrors: string[] = [];
  for (const stock of scan.launched) {
    const close = closes.get(stock.symbol) ?? null;
    // Class 2: the system's own next-four-quarter EPS, from facts published on or before `asOf`.
    // A caller-supplied bridge (test seam) is trusted as already cutoff-clean.
    const supplied = options.bridges?.get(stock.symbol);
    let system: EpsEstimate | SystemEpsGap | null = supplied ? bridgeEstimate(supplied.bridge, supplied.latestReportedDate) : null;
    if (!system) {
      const stored = readFinancialFacts(dataDir, stock.symbol);
      factErrors.push(...stored.errors);
      if (stored.facts) {
        const built = buildSystemEps({ symbol: stock.symbol, facts: stored.facts, cutoff: asOf, close });
        system = built.estimate ?? built.gap;
      }
    }
    // Class 3 reference: the exchange's trailing EPS. Shown with its stability check, never a qualifier.
    const mechanical: EpsEstimate | MechanicalGap = exchangeImpliedTtm({
      date: asOf,
      close,
      pe: pes.has(stock.symbol) ? pes.get(stock.symbol) : undefined,
      citation: peCitation.get(stock.board) ?? `${stock.board} official P/E ${asOf}`,
    });
    const trailingCheck = typeof mechanical === 'string' ? null : trailingStability(mechanical, prior.get(stock.symbol) ?? null);
    const sourceRows = judgeSourceRows(
      [...investanchorsEstimates(articles, stock.symbol), ...manual.rows.filter((row) => row.symbol === stock.symbol)],
      asOf,
    );
    const result = valueStock({
      asOf,
      close,
      peHistory: history.get(stock.symbol) ?? { observations: [], blankMonths: 0 },
      sourceRows,
      mechanical,
      system,
      trailingCheck,
    });
    const stage: ValuationStage = !result.valuation ? 'momentum_only' : result.valuation.passesGate ? 'promoted' : 'below_gate';
    const entry: StockValuation = {
      symbol: stock.symbol,
      name: stock.name,
      board: stock.board,
      stage,
      launchTrigger: stock.trigger ? { type: stock.trigger.type, date: stock.trigger.date } : null,
      top10Eligible: stock.top10Eligible && stage !== 'momentum_only',
      flags: stock.flags,
      ...result,
    };
    (stage === 'promoted' ? promoted : stage === 'below_gate' ? belowGate : momentumOnly).push(entry);
  }
  const byUpside = (a: StockValuation, b: StockValuation) => b.valuation!.baseUpside - a.valuation!.baseUpside || a.symbol.localeCompare(b.symbol);
  promoted.sort(byUpside);
  belowGate.sort(byUpside);
  momentumOnly.sort((a, b) => a.symbol.localeCompare(b.symbol));

  const counts: Record<string, number> = { launched: scan.launched.length, promoted: promoted.length, below_gate: belowGate.length, momentum_only: momentumOnly.length };
  for (const item of momentumOnly) counts[`null:${item.nullReason}`] = (counts[`null:${item.nullReason}`] ?? 0) + 1;
  for (const item of [...promoted, ...belowGate]) {
    counts[`eps:${item.valuation!.eps.origin}`] = (counts[`eps:${item.valuation!.eps.origin}`] ?? 0) + 1;
    counts[`class:${item.valuation!.epsClass}`] = (counts[`class:${item.valuation!.epsClass}`] ?? 0) + 1;
  }

  const document: ValuationDocument = {
    ...createDocumentMeta({
      kind: 'desk-valuation',
      tradingDate: asOf,
      generatedAt: now(),
      inputDates: { launched: scan.tradingDate, prices: asOf, valuation: asOf, financialFactsCutoff: asOf, peHistoryFrom: storedMonthEnds[0] ?? null },
    }),
    kind: 'desk-valuation',
    gate: DESK_POLICY.valuation.minBaseUpside,
    promoted,
    belowGate,
    momentumOnly,
    peHistory: {
      sampling: 'month_end',
      windowMonths: DESK_POLICY.valuation.peHistoryMonths,
      monthEndsStored: storedMonthEnds.length,
      from: storedMonthEnds[0] ?? null,
      to: storedMonthEnds.at(-1) ?? null,
    },
    counts,
    gaps,
    inputErrors: [...manual.errors, ...factErrors],
  };
  // Calendar sanity: the scan date must be a stored trading day (same rule as the scan).
  const calendar = loadMarketCalendar(dataDir);
  if (calendar.closedDatesKnown && !calendar.isTradingDay(asOf)) throw new Error(`desk_valuation_not_a_trading_day: ${asOf}`);
  const markdown = renderValuation(document);
  const jsonPath = writeDeskFile(dataDir, `${OUT_ROOT}/${asOf}.json`, serializeDeskDocument(document));
  writeDeskFile(dataDir, `${OUT_ROOT}/${asOf}.md`, markdown);
  return { document, markdown, jsonPath };
}
