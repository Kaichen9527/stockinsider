/**
 * Screen every stored TWSE / TPEx common stock for the cheap-value list and
 * persist `cheap-value/<date>.{json,md}`. Reads stored data only; makes no request.
 *
 * Inputs: the day's official close and P/E, month-end P/E history, the last
 * `launched.turnoverAverageDays` price documents, the filed monthly revenue
 * (`market/monthly/revenue/...`) and, when present, the day's launched scan
 * (shown, never a condition).
 */
import fs from 'node:fs';
import { createTradingCalendar, revenueDeadline, type TradingCalendar } from '../core/calendar.ts';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import { loadDailyDoc, loadMarketCalendar } from '../core/market/read.ts';
import { monthlyPath, readMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type PriceRow, type RevenueRow, type ValuationRow } from '../core/market/types.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarMonths, assertIsoDate, type IsoDate } from '../core/time.ts';
import type { DataGap, DeskDocumentMeta, MarketBoard, Symbol4 } from '../core/types.ts';
import type { LaunchedDocument } from '../launched/run.ts';
import { loadPeHistory } from '../valuation/pe-history.ts';
import { CHEAP_VALUE_EXCLUSION_TEXT, cheapValueList, type CheapValueExclusion, type CheapValueInput, type CheapValueResult } from './screen.ts';

const OUT_ROOT = 'cheap-value';

export interface CheapValueStock extends CheapValueResult {
  board: MarketBoard;
  pe: number;
}

export interface CheapValueDocument extends DeskDocumentMeta {
  kind: 'desk-cheap-value';
  scanned: number;
  marketMedianPe: number | null;
  /** Calendar months whose revenue was used, oldest first. */
  revenueMonths: string[];
  list: CheapValueStock[];
  /** Every other stock with the first condition it failed. */
  excluded: Array<{ symbol: Symbol4; name: string; exclusion: CheapValueExclusion }>;
  /** Keyed by the explanation text. */
  excludedCounts: Record<string, number>;
  gaps: DataGap[];
}

/** The months filed by `asOf`, oldest first. Pure. */
export function filedRevenueMonths(asOf: IsoDate, calendar: TradingCalendar = createTradingCalendar(), policy = DESK_POLICY.cheapValue): string[] {
  const month = `${asOf.slice(0, 7)}-01`;
  const previous = addCalendarMonths(month, -1).slice(0, 7);
  const back = asOf > revenueDeadline(previous, policy.revenueFilingDay, calendar) ? 1 : 2;
  return Array.from({ length: policy.revenueMonths }, (_, i) => addCalendarMonths(month, -(back + policy.revenueMonths - 1 - i)).slice(0, 7));
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function renderCheapValue(document: CheapValueDocument): string {
  return [
    `# 便宜價值 ${document.tradingDate}`,
    '',
    `掃描 ${document.scanned} 檔，入列 ${document.list.length} 檔；市場本益比中位數 ${document.marketMedianPe ?? '缺資料'}；營收月份 ${document.revenueMonths.join('、')}；政策 ${document.policyVersion}。`,
    '本表不要求已發動，也不進 Top 10。規則推導的研究訊號，非投資建議。',
    '',
    ...document.list.flatMap((item) => [`## ${item.symbol} ${item.name}（本益比 ${item.pe}）`, ...item.reasons.map((reason) => `- ${reason}`), '']),
    '## 排除原因',
    ...Object.entries(document.excludedCounts).map(([reason, count]) => `- ${reason}：${count} 檔`),
    ...(document.gaps.length ? ['', '## 資料缺口', ...document.gaps.map((gap) => `- ${gap.dataset}: ${gap.reason}`)] : []),
    '',
  ].join('\n');
}

export function runCheapValue(options: { dataDir: DeskDataDir; now?: () => Date; date?: IsoDate }) {
  const { dataDir } = options;
  const now = options.now ?? (() => new Date());
  const calendar = loadMarketCalendar(dataDir);
  const latest = calendar.latestClosedTradingDay(now());
  const asOf = options.date ? assertIsoDate(options.date) : latest;
  if (asOf > latest) throw new Error(`desk_cheap_value_date_not_closed: ${asOf} has not closed (latest is ${latest})`);
  if (!calendar.isTradingDay(asOf)) throw new Error(`desk_cheap_value_not_a_trading_day: ${asOf}`);

  const gaps: DataGap[] = [];
  const revenueMonths = filedRevenueMonths(asOf, calendar);
  const sessions = calendar.lastTradingDays(asOf, DESK_POLICY.launched.turnoverAverageDays);
  const stocks: Array<{ board: MarketBoard; price: PriceRow; valuation: ValuationRow | undefined; turnover: number | null; revenueYoy: Array<number | null> }> = [];
  const marketPes: number[] = [];
  for (const board of MARKET_BOARDS) {
    // Both boards or nothing: a half-market median would move the threshold silently.
    const prices = loadDailyDoc<PriceRow>(dataDir, 'prices', board, asOf);
    const valuations = loadDailyDoc<ValuationRow>(dataDir, 'valuation', board, asOf);
    if (prices?.status !== 'complete' || valuations?.status !== 'complete') {
      throw new Error(`desk_cheap_value_missing_data: prices/valuation ${board} ${asOf} not stored; run \`npm run desk -- ingest\` first`);
    }
    for (const row of valuations.rows) if (row.pe !== null && row.pe > 0) marketPes.push(row.pe);

    const turnovers = new Map<Symbol4, number[]>();
    for (const date of sessions) {
      const doc = date === asOf ? prices : loadDailyDoc<PriceRow>(dataDir, 'prices', board, date);
      if (doc?.status !== 'complete') {
        gaps.push({ dataset: `prices/${board}`, reason: `${date} not stored; 20-day turnover cannot be computed` });
        continue;
      }
      for (const row of doc.rows) turnovers.set(row.symbol, [...(turnovers.get(row.symbol) ?? []), row.turnover]);
    }

    const revenue = revenueMonths.map((month) => {
      const doc = readMarketDoc<RevenueRow>(dataDir, monthlyPath('revenue', board, month));
      if (doc?.status !== 'complete') {
        gaps.push({ dataset: `revenue/${board}`, reason: `${month} not stored; run \`npm run desk -- ingest --datasets revenue\`` });
        return new Map<Symbol4, number | null>();
      }
      return new Map(doc.rows.map((row) => [row.symbol, row.yoyPct === null ? null : row.yoyPct / 100]));
    });

    const bySymbol = new Map(valuations.rows.map((row) => [row.symbol, row]));
    for (const price of prices.rows) {
      const days = turnovers.get(price.symbol) ?? [];
      stocks.push({
        board,
        price,
        valuation: bySymbol.get(price.symbol),
        turnover: days.length === sessions.length ? days.reduce((sum, value) => sum + value, 0) / days.length : null,
        revenueYoy: revenue.map((month) => month.get(price.symbol) ?? null),
      });
    }
  }

  const scanFile = resolveDeskPath(dataDir, 'scan/launched', `${asOf}.json`);
  const launched = fs.existsSync(scanFile)
    ? new Set((JSON.parse(fs.readFileSync(scanFile, 'utf8')) as LaunchedDocument).launched.map((item) => item.symbol))
    : null;
  if (!launched) gaps.push({ dataset: 'scan/launched', reason: `no scan for ${asOf}; launch state unknown` });

  const marketMedianPe = median(marketPes);
  const history = loadPeHistory(dataDir, asOf, new Set(stocks.map((stock) => stock.price.symbol)), DESK_POLICY.cheapValue.ownHistoryYears * 12);
  const inputs: CheapValueInput[] = stocks.map(({ price, valuation, turnover, revenueYoy }) => {
    const pe = valuation?.pe ?? null;
    return {
      symbol: price.symbol,
      name: price.name,
      // Exchange-implied EPS; a listed row with a blank P/E means trailing EPS is not positive.
      trailingEps: !valuation ? null : pe === null ? 'not_positive' : price.close === null || !(pe > 0) ? null : Math.round((price.close / pe) * 100) / 100,
      pe,
      peHistory: history.get(price.symbol)?.observations ?? [],
      marketMedianPe,
      revenueYoy,
      averageTurnoverTwd: turnover,
      launched: launched ? launched.has(price.symbol) : null,
    };
  });
  const screened = cheapValueList(inputs);
  const bySymbol = new Map(stocks.map((stock) => [stock.price.symbol, stock]));
  const excludedCounts: Record<string, number> = {};
  for (const item of screened.excluded) {
    const text = CHEAP_VALUE_EXCLUSION_TEXT[item.exclusion!];
    excludedCounts[text] = (excludedCounts[text] ?? 0) + 1;
  }

  const document: CheapValueDocument = {
    ...createDocumentMeta({
      kind: 'desk-cheap-value',
      tradingDate: asOf,
      generatedAt: now(),
      inputDates: { prices: asOf, valuation: asOf, revenue: revenueMonths.at(-1)! },
    }),
    kind: 'desk-cheap-value',
    scanned: stocks.length,
    marketMedianPe,
    revenueMonths,
    list: screened.list.map((item) => {
      const stock = bySymbol.get(item.symbol)!;
      return { ...item, board: stock.board, pe: stock.valuation!.pe! };
    }),
    excluded: screened.excluded.map((item) => ({ symbol: item.symbol, name: item.name, exclusion: item.exclusion! })).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    excludedCounts,
    gaps,
  };
  const markdown = renderCheapValue(document);
  const jsonPath = writeDeskFile(dataDir, `${OUT_ROOT}/${asOf}.json`, serializeDeskDocument(document));
  writeDeskFile(dataDir, `${OUT_ROOT}/${asOf}.md`, markdown);
  return { document, markdown, jsonPath };
}
