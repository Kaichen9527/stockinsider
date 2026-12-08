/**
 * Assemble the regime inputs from the stored market data (STOCK-502) plus the
 * factor cache, classify, and persist `market/regime/exposure/<date>.{json,md}`.
 */
import { breadthForRoster } from '../../market-breadth.ts';
import { writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import type { FetchLike, DeskHttp } from '../core/market/http.ts';
import { loadDailyDoc, loadMarketCalendar } from '../core/market/read.ts';
import { listMonthlyDocs, monthlyPath, readMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type IndexBar, type PriceRow, type ValuationRow } from '../core/market/types.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { assertIsoDate, type IsoDate } from '../core/time.ts';
import type { DeskDocumentMeta, ExposureCall, MarketBoard } from '../core/types.ts';
import { classifyExposure, type Dated, type RegimeInputs } from './classify.ts';
import { fetchRegimeFactors, readFactorCache } from './factor-sources.ts';
import { renderExposureSection } from './render.ts';

/** `breadthForRoster` accepts at most this many sessions. */
const BREADTH_WINDOW = 30;

function indexBars(dataDir: DeskDataDir, board: MarketBoard, end: IsoDate) {
  return listMonthlyDocs(dataDir, 'index', board).flatMap((month) => {
    const doc = readMarketDoc<IndexBar>(dataDir, monthlyPath('index', board, month));
    return doc?.status === 'complete' ? doc.rows.filter((bar) => bar.date <= end).map((bar) => ({ date: bar.date, close: bar.close })) : [];
  });
}

function loadBreadth(dataDir: DeskDataDir, window: readonly IsoDate[]): Pick<RegimeInputs, 'breadth' | 'breadthGapReason'> {
  const end = window.at(-1)!;
  const history = new Map<string, Array<{ date: string; close: number }>>();
  const roster = new Set<string>();
  for (const board of MARKET_BOARDS) {
    for (const date of window) {
      const doc = loadDailyDoc<PriceRow>(dataDir, 'prices', board, date);
      if (doc?.status !== 'complete') {
        if (date === end) return { breadth: null, breadthGapReason: `prices/${board} ${end} is ${doc ? 'a gap' : 'not stored'}` };
        continue;
      }
      for (const row of doc.rows) {
        if (date === end) roster.add(row.symbol);
        if (row.close == null) continue;
        const closes = history.get(row.symbol) ?? [];
        closes.push({ date, close: row.close });
        history.set(row.symbol, closes);
      }
    }
  }
  const { numerator, observed, eligible } = breadthForRoster(history, roster, end, window);
  return { breadth: { numerator, observed, eligible } };
}

function median(values: number[]): number {
  const sorted = values.sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Median P/E over both boards per session; a day missing either board is skipped, not half-computed. */
function loadMarketPe(dataDir: DeskDataDir, sessions: readonly IsoDate[]): Dated[] {
  return sessions.flatMap((date) => {
    const docs = MARKET_BOARDS.map((board) => loadDailyDoc<ValuationRow>(dataDir, 'valuation', board, date));
    if (!docs.every((doc) => doc?.status === 'complete')) return [];
    const values = docs.flatMap((doc) => doc!.rows.flatMap((row) => (row.pe == null ? [] : [row.pe])));
    return values.length ? [{ date, value: median(values) }] : [];
  });
}

/** TWSE margin amount (NT$ thousands) from the market totals of MI_MARGN. */
function loadMargin(dataDir: DeskDataDir, sessions: readonly IsoDate[]): Dated[] {
  return sessions.flatMap((date) => {
    const doc = loadDailyDoc(dataDir, 'margin', 'TWSE', date);
    const totals = doc?.status === 'complete' ? (doc.summary?.totals as Record<string, { balance: number | null }> | undefined) : undefined;
    const value = totals?.['融資金額(仟元)']?.balance;
    return typeof value === 'number' ? [{ date, value }] : [];
  });
}

export function loadRegimeInputs(dataDir: DeskDataDir, tradingDate: IsoDate, sessions: readonly IsoDate[]): RegimeInputs {
  return {
    tradingDate,
    sessions,
    taiex: indexBars(dataDir, 'TWSE', tradingDate),
    tpex: indexBars(dataDir, 'TPEx', tradingDate),
    ...loadBreadth(dataDir, sessions.slice(-BREADTH_WINDOW)),
    ...readFactorCache(dataDir, sessions),
    margin: loadMargin(dataDir, sessions.slice(-(DESK_POLICY.market.marginLongDays + 1))),
    marketPe: loadMarketPe(dataDir, sessions.slice(-DESK_POLICY.market.peLookbackDays)),
  };
}

export interface ExposureDocument extends DeskDocumentMeta {
  kind: 'desk-exposure';
  exposure: ExposureCall;
}

export interface MarketRegimeOptions {
  dataDir: DeskDataDir;
  now?: () => Date;
  /** Trading day to classify; default = latest closed trading day of the official calendar. */
  date?: IsoDate;
  /** Use only stored data; make no request. */
  offline?: boolean;
  fetch?: FetchLike;
  http?: DeskHttp;
}

export async function runMarketRegime(options: MarketRegimeOptions) {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const policy = DESK_POLICY.market;
  const calendar = loadMarketCalendar(dataDir);
  const latest = calendar.latestClosedTradingDay(now());
  const tradingDate = options.date ? assertIsoDate(options.date) : latest;
  if (tradingDate > latest) throw new Error(`desk_regime_date_not_closed: ${tradingDate} has not closed (latest is ${latest})`);
  if (!calendar.isTradingDay(tradingDate)) throw new Error(`desk_regime_not_a_trading_day: ${tradingDate}`);
  const sessions = calendar.lastTradingDays(tradingDate, Math.max(policy.peLookbackDays, policy.trendLongMaDays + policy.slopeLookbackDays));

  const fetchFailures = options.offline
    ? {}
    : await fetchRegimeFactors({
        dataDir,
        flowDates: sessions.slice(-policy.foreignFlowDays),
        futuresDates: sessions.slice(-(policy.futuresChangeDays + 1)),
        now,
        fetch: options.fetch,
        http: options.http,
      });
  const inputs = { ...loadRegimeInputs(dataDir, tradingDate, sessions), fetchFailures };
  const exposure = classifyExposure(inputs);

  const inputDates: Record<string, IsoDate | null> = {};
  for (const factor of exposure.factors) inputDates[factor.factor] = factor.date;
  const document: ExposureDocument = {
    ...createDocumentMeta({ kind: 'desk-exposure', tradingDate, generatedAt: now(), inputDates }),
    kind: 'desk-exposure',
    exposure,
  };
  const markdown = renderExposureSection(exposure, tradingDate);
  const jsonPath = writeDeskFile(dataDir, `market/regime/exposure/${tradingDate}.json`, serializeDeskDocument(document));
  writeDeskFile(dataDir, `market/regime/exposure/${tradingDate}.md`, markdown);
  return { document, markdown, jsonPath };
}
