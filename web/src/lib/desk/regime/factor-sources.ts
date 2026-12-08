/**
 * The three factors STOCK-502 does not store: market-wide foreign net NT$ (TWSE
 * BFI82U, TPEx insti/summary), foreign TAIEX-futures open interest (TAIFEX CSV)
 * and overseas index closes (Yahoo chart, unofficial, no key). Parsers validate
 * the echoed date; only parsed values are cached under `market/regime/`, so a
 * failed fetch is retried on the next run and reported as a gap meanwhile.
 *
 * `parseForeignNetTwd` is copied from `market-evidence.ts` (see classify.ts).
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import { DeskHttp, type FetchLike } from '../core/market/http.ts';
import { cleanCell, officialDate, officialNumber, compactDate, slashDate } from '../core/market/official-format.ts';
import { taipeiTimestamp, type IsoDate } from '../core/time.ts';
import { OVERSEAS_INDICES, type Dated, type DatedClose, type OverseasId } from './classify.ts';

type Row = Record<string, unknown>;

/** Generic on purpose: these requests do not name the project. */
const USER_AGENT = 'Mozilla/5.0 (compatible; research-client)';

export const factorUrl = {
  twseForeign: (date: IsoDate) => `https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=${compactDate(date)}&response=json`,
  tpexForeign: (date: IsoDate) => `https://www.tpex.org.tw/www/zh-tw/insti/summary?type=Daily&date=${encodeURIComponent(slashDate(date))}&response=json`,
  taifexFutures: (from: IsoDate, to: IsoDate) =>
    `https://www.taifex.com.tw/cht/3/futContractsDateDown?queryStartDate=${encodeURIComponent(slashDate(from))}&queryEndDate=${encodeURIComponent(slashDate(to))}&commodityId=TXF`,
  overseas: (symbol: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2y&interval=1d`,
} as const;

export function parseForeignNetTwd(payload: Row, market: 'TWSE' | 'TPEX'): number | null {
  const table = market === 'TWSE'
    ? payload
    : (Array.isArray(payload.tables) ? (payload.tables as Row[]) : []).find((candidate) =>
        Array.isArray(candidate?.fields) && ['單位名稱', '買賣超(元)'].every((field) => (candidate.fields as unknown[]).map(String).includes(field)));
  const fields = Array.isArray(table?.fields) ? (table.fields as unknown[]).map(String) : [];
  const rows = Array.isArray(table?.data) ? (table.data as unknown[]) : [];
  const nameIndex = fields.indexOf('單位名稱');
  const valueIndex = fields.indexOf(market === 'TWSE' ? '買賣差額' : '買賣超(元)');
  const row = rows.find((candidate) => Array.isArray(candidate) && (
    market === 'TWSE'
      ? String(candidate[nameIndex] || '').includes('外資及陸資(不含外資自營商)')
      : String(candidate[nameIndex] || '').trim() === '外資及陸資合計'
  ));
  return Array.isArray(row) ? officialNumber(row[valueIndex]) : null;
}

/** The date the exchange says its answer is for. */
function echoedDate(payload: Row, market: 'TWSE' | 'TPEX'): IsoDate | null {
  return officialDate(market === 'TWSE' ? payload.date : (payload.tables as Row[] | undefined)?.[0]?.date);
}

/** TAIFEX CSV -> foreign net open interest per date for 臺股期貨. */
export function parseTaifexForeignOi(csv: string): Dated[] {
  const [header, ...lines] = csv.split(/\r?\n/u).filter(Boolean).map((line) => line.split(',').map(cleanCell));
  const at = (name: string) => header?.indexOf(name) ?? -1;
  const [dateAt, productAt, whoAt, netAt] = [at('日期'), at('商品名稱'), at('身份別'), at('多空未平倉口數淨額')];
  if (Math.min(dateAt, productAt, whoAt, netAt) < 0) return [];
  return lines.flatMap((cells) => {
    if (cells[productAt] !== '臺股期貨' || !cells[whoAt]?.startsWith('外資')) return [];
    const date = officialDate(cells[dateAt]);
    const value = officialNumber(cells[netAt]);
    return date && value != null ? [{ date, value }] : [];
  });
}

/** Cash-session close in UTC, used to drop a bar that is still trading. */
const CLOSE_UTC: Record<'us' | 'asia', string> = { us: '21:00:00Z', asia: '07:00:00Z' };
/** Exchange-local hour of the cash close (NYSE 16:00; Tokyo and Seoul 15:30). */
const LAST_QUOTE_HOUR: Record<'us' | 'asia', string> = { us: '16', asia: '15' };

export function parseYahooChart(payload: unknown, region: 'us' | 'asia', now: Date): DatedClose[] {
  const result = (payload as { chart?: { result?: Row[] } })?.chart?.result?.[0];
  const meta = result?.meta as Row | undefined;
  const stamps = result?.timestamp as number[] | undefined;
  const closes = (result?.indicators as { quote?: Array<{ close?: Array<number | null> }> } | undefined)?.quote?.[0]?.close;
  const offset = Number(meta?.gmtoffset);
  if (!stamps || !closes || !Number.isFinite(offset)) return [];
  const local = (epoch: number) => new Date((epoch + offset) * 1000).toISOString();
  const lastTrade = Number(meta?.regularMarketTime);
  const lastPrice = Number(meta?.regularMarketPrice);
  return stamps.flatMap((stamp, i) => {
    const date = local(stamp).slice(0, 10);
    if (now.getTime() < Date.parse(`${date}T${CLOSE_UTC[region]}`)) return [];
    let close = closes[i];
    // Yahoo can leave the newest daily close empty for hours; a quote taken at or after the local close is that close.
    if (close == null && Number.isFinite(lastTrade) && local(lastTrade).slice(0, 10) === date && local(lastTrade).slice(11, 13) >= LAST_QUOTE_HOUR[region]) close = lastPrice;
    return typeof close === 'number' && Number.isFinite(close) && close > 0 ? [{ date, close }] : [];
  });
}

// ---------------------------------------------------------------- cache

const ROOT = 'market/regime';
const flowPath = (date: IsoDate) => `${ROOT}/foreign-flow/${date}.json`;
const futuresPath = (date: IsoDate) => `${ROOT}/futures-oi/${date}.json`;
const overseasPath = (id: OverseasId) => `${ROOT}/overseas/${id}.json`;

function readJson<T>(dataDir: DeskDataDir, rel: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(resolveDeskPath(dataDir, rel), 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function readFactorCache(dataDir: DeskDataDir, sessions: readonly IsoDate[]) {
  const dated = (pathOf: (date: IsoDate) => string) =>
    sessions.flatMap((date) => {
      const value = readJson<{ value: number }>(dataDir, pathOf(date))?.value;
      return typeof value === 'number' ? [{ date, value }] : [];
    });
  const overseas: Partial<Record<OverseasId, DatedClose[]>> = {};
  for (const index of OVERSEAS_INDICES) overseas[index.id] = readJson<{ bars: DatedClose[] }>(dataDir, overseasPath(index.id))?.bars ?? [];
  return { foreignFlows: dated(flowPath), futures: dated(futuresPath), overseas };
}

// ---------------------------------------------------------------- fetch

export interface FactorFetchOptions {
  dataDir: DeskDataDir;
  /** Sessions whose foreign flow is needed. */
  flowDates: readonly IsoDate[];
  /** Sessions whose futures open interest is needed (first and last bound the query). */
  futuresDates: readonly IsoDate[];
  now: () => Date;
  fetch?: FetchLike;
  http?: DeskHttp;
}

async function fetchTaifexCsv(url: string, fetchImpl: FetchLike): Promise<string> {
  const response = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(25_000) });
  if (!response.ok) throw new Error(`http ${response.status}`);
  // Served as MS950; an error answers with an HTML alert page instead.
  const text = new TextDecoder('big5').decode(await response.arrayBuffer());
  if (text.trimStart().startsWith('<')) throw new Error('taifex answered with an HTML page (no data for the range)');
  return text;
}

/** Fetch what is not cached. Returns failure reasons by dataset; never throws for a source failure. */
export async function fetchRegimeFactors(options: FactorFetchOptions): Promise<Record<string, string>> {
  const { dataDir, now } = options;
  const fetchImpl: FetchLike = options.fetch ?? fetch;
  const http = options.http ?? new DeskHttp({ fetchImpl, userAgent: USER_AGENT });
  const failures: Record<string, string> = {};
  const save = (rel: string, body: Row) => writeDeskFile(dataDir, rel, serializeDeskDocument({ ...body, fetchedAt: taipeiTimestamp(now()) }));

  for (const date of options.flowDates) {
    if (readJson(dataDir, flowPath(date))) continue;
    const values: Record<string, number> = {};
    for (const [market, url] of [['TWSE', factorUrl.twseForeign(date)], ['TPEX', factorUrl.tpexForeign(date)]] as const) {
      const outcome = await http.getJson(url);
      const payload = outcome.payload as Row | null;
      const value = outcome.terminal === 'complete' && payload && echoedDate(payload, market) === date ? parseForeignNetTwd(payload, market) : null;
      if (value == null) {
        failures.foreign_flow = `${market} ${date}: ${outcome.terminal === 'complete' ? 'no figure for that session (not yet published?)' : outcome.terminal}`;
        break;
      }
      values[market] = value;
    }
    if ('TWSE' in values && 'TPEX' in values) {
      save(flowPath(date), { date, value: values.TWSE + values.TPEX, twse: values.TWSE, tpex: values.TPEX, sources: [factorUrl.twseForeign(date), factorUrl.tpexForeign(date)] });
    }
  }

  if (options.futuresDates.some((date) => !readJson(dataDir, futuresPath(date)))) {
    const sorted = [...options.futuresDates].sort();
    const url = factorUrl.taifexFutures(sorted[0], sorted.at(-1)!);
    try {
      const rows = parseTaifexForeignOi(await fetchTaifexCsv(url, fetchImpl));
      for (const row of rows) save(futuresPath(row.date), { date: row.date, value: row.value, sources: [url] });
      const absent = sorted.filter((date) => !rows.some((row) => row.date === date));
      if (absent.length) failures.futures_oi = `TAIFEX has no figure for ${absent.join(', ')}`;
    } catch (error) {
      failures.futures_oi = `TAIFEX fetch failed: ${(error as Error).message.slice(0, 120)}`;
    }
  }

  for (const index of OVERSEAS_INDICES) {
    const url = factorUrl.overseas(index.symbol);
    const outcome = await http.getJson(url);
    const bars = outcome.terminal === 'complete' ? parseYahooChart(outcome.payload, index.region, now()) : [];
    if (!bars.length) {
      failures[`overseas_${index.id}`] = `fetch failed: ${outcome.terminal === 'complete' ? 'no usable bars' : outcome.terminal}`;
      continue;
    }
    const cached = readJson<{ bars: DatedClose[] }>(dataDir, overseasPath(index.id))?.bars ?? [];
    const merged = [...new Map([...cached, ...bars].map((bar) => [bar.date, bar])).values()].sort((a, b) => a.date.localeCompare(b.date));
    save(overseasPath(index.id), { bars: merged, sources: [url], provider: 'yahoo_chart_unofficial' });
  }
  return failures;
}
