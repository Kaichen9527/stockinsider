/**
 * FinMind fallback: used ONLY after the official TWSE / TPEx route failed for a
 * dataset day (network, block, http, schema). An official "no data" or a
 * no-session day is never overridden.
 *
 * The full-market single-date query needs a FinMind account level above free;
 * without `FINMIND_API_TOKEN` no request is made and the attempt is recorded as
 * `not_configured`. Rows keep `provider: finmind`, `authority: finmind_fallback`
 * and the exchange they originally came from (`upstream`). The token travels in
 * an Authorization header and is never written to a URL, document or log.
 */
import { isCommonStockCode } from './official-format.ts';
import type { DailyDataset, InstitutionalRow, MarginRow, ParseResult, PriceRow, ValuationRow } from './types.ts';
import type { IsoDate } from '../time.ts';

export const FINMIND_TOKEN_ENV = 'FINMIND_API_TOKEN';
const FINMIND_DATA_URL = 'https://api.finmindtrade.com/api/v4/data';
export const FINMIND_PARSER_VERSION = 'desk-finmind-v1';

const DATASETS: Partial<Record<DailyDataset, string>> = {
  prices: 'TaiwanStockPrice',
  institutional: 'TaiwanStockInstitutionalInvestorsBuySell',
  margin: 'TaiwanStockMarginPurchaseShortSale',
  valuation: 'TaiwanStockPER',
};

export function finMindSupports(dataset: DailyDataset): boolean {
  return dataset in DATASETS;
}

/** Fixed destination: the token must never be redirectable by configuration. */
export function finMindUrl(dataset: DailyDataset, date: IsoDate): string {
  const name = DATASETS[dataset];
  if (!name) throw new Error(`finmind_dataset_unsupported: ${dataset}`);
  const url = new URL(FINMIND_DATA_URL);
  url.searchParams.set('dataset', name);
  url.searchParams.set('start_date', date);
  url.searchParams.set('end_date', date);
  return url.toString();
}

type Row = Record<string, unknown>;

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `msg` of a FinMind error, e.g. "Your level is free..." -> not entitled. */
export function finMindEnvelope(payload: unknown): { ok: true; rows: Row[] } | { ok: false; terminal: 'not_entitled' | 'schema_invalid'; detail: string } {
  if (!payload || typeof payload !== 'object') return { ok: false, terminal: 'schema_invalid', detail: 'not an object' };
  const body = payload as Row;
  if (body.status !== 200 || !Array.isArray(body.data)) {
    const msg = String(body.msg ?? 'unknown').slice(0, 160);
    return { ok: false, terminal: /level|sponsor|token|register/iu.test(msg) ? 'not_entitled' : 'schema_invalid', detail: msg };
  }
  return { ok: true, rows: body.data as Row[] };
}

/**
 * Keep rows for `universe` (the board's symbols, taken from the latest official
 * document of that board), because FinMind does not label TWSE vs TPEx.
 */
export function parseFinMindRows(
  dataset: DailyDataset,
  rows: readonly Row[],
  date: IsoDate,
  universe: ReadonlySet<string>,
): ParseResult<PriceRow | InstitutionalRow | MarginRow | ValuationRow> {
  const sameDay = rows.filter((row) => row.date === date && isCommonStockCode(String(row.stock_id ?? '')) && universe.has(String(row.stock_id)));
  if (rows.length > 0 && rows.some((row) => typeof row.date !== 'string' || !('stock_id' in row))) {
    return { kind: 'schema_invalid', detail: 'finmind rows missing date/stock_id' };
  }
  if (sameDay.length === 0) return { kind: 'no_data', detail: `finmind returned no ${dataset} rows for ${date} in this board` };
  if (dataset === 'prices') {
    if (!('close' in sameDay[0]) || !('Trading_Volume' in sameDay[0])) return { kind: 'schema_invalid', detail: 'TaiwanStockPrice fields changed' };
    return {
      kind: 'rows',
      rows: sameDay.map((row): PriceRow => {
        const volume = num(row.Trading_Volume) ?? 0;
        const close = volume > 0 ? num(row.close) : null;
        return {
          symbol: String(row.stock_id),
          name: '',
          open: close === null ? null : num(row.open),
          high: close === null ? null : num(row.max),
          low: close === null ? null : num(row.min),
          close,
          volume,
          turnover: num(row.Trading_money) ?? 0,
          trades: num(row.Trading_turnover),
          noTrade: close === null,
        };
      }),
    };
  }
  if (dataset === 'institutional') {
    const bySymbol = new Map<string, InstitutionalRow>();
    for (const row of sameDay) {
      const symbol = String(row.stock_id);
      const net = (num(row.buy) ?? 0) - (num(row.sell) ?? 0);
      const entry = bySymbol.get(symbol) ?? { symbol, foreignNet: 0, trustNet: 0, dealerNet: 0, totalNet: 0 };
      const name = String(row.name ?? '');
      if (/^Foreign/u.test(name)) entry.foreignNet += net;
      else if (name === 'Investment_Trust') entry.trustNet += net;
      else if (/^Dealer/u.test(name)) entry.dealerNet += net;
      else return { kind: 'schema_invalid', detail: `unknown investor group ${name}` };
      entry.totalNet = entry.foreignNet + entry.trustNet + entry.dealerNet;
      bySymbol.set(symbol, entry);
    }
    return { kind: 'rows', rows: [...bySymbol.values()] };
  }
  if (dataset === 'margin') {
    if (!('MarginPurchaseTodayBalance' in sameDay[0])) return { kind: 'schema_invalid', detail: 'margin fields changed' };
    return {
      kind: 'rows',
      rows: sameDay.map((row): MarginRow => ({
        symbol: String(row.stock_id),
        marginBuy: num(row.MarginPurchaseBuy),
        marginSell: num(row.MarginPurchaseSell),
        marginRedeem: num(row.MarginPurchaseCashRepayment),
        marginPrevBalance: num(row.MarginPurchaseYesterdayBalance),
        marginBalance: num(row.MarginPurchaseTodayBalance),
        shortBuy: num(row.ShortSaleBuy),
        shortSell: num(row.ShortSaleSell),
        shortRedeem: num(row.ShortSaleCashRepayment),
        shortPrevBalance: num(row.ShortSaleYesterdayBalance),
        shortBalance: num(row.ShortSaleTodayBalance),
      })),
    };
  }
  if (!('PER' in sameDay[0])) return { kind: 'schema_invalid', detail: 'TaiwanStockPER fields changed' };
  return {
    kind: 'rows',
    rows: sameDay.map((row): ValuationRow => {
      const pe = num(row.PER);
      return { symbol: String(row.stock_id), pe: pe !== null && pe > 0 ? pe : null, pb: num(row.PBR), dividendYieldPct: num(row.dividend_yield) };
    }),
  };
}
