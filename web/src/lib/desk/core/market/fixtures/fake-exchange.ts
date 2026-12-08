/**
 * Test double for the TWSE / TPEx / MOPS / FinMind endpoints, built from trimmed real
 * responses in this directory (captured 2026-12-08; daily tables are session 2026-12-04, index months run through 2026-12-07).
 * Each request is answered for the date in its URL, so multi-day runs can be
 * exercised offline.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeskHttp } from '../http.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function fixture<T = Record<string, unknown>>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(HERE, `${name}.json`), 'utf8')) as T;
}

function roc(date: string): string {
  return `${Number(date.slice(0, 4)) - 1911}/${date.slice(5, 7)}/${date.slice(8, 10)}`;
}

function isoFromCompact(compact: string): string {
  return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
}

function twseFor(name: string, date: string) {
  const payload = fixture(name);
  payload.date = date.replace(/-/gu, '');
  return payload;
}

function tpexFor(name: string, date: string) {
  const payload = fixture<{ tables: Array<Record<string, unknown>> }>(name);
  for (const table of payload.tables) if ('date' in table) table.date = roc(date);
  return payload;
}

/** MOPS monthly revenue CSV (header and quoting as published). */
export function mopsRevenueCsv(rocYear: string, month: string, rows: Array<[symbol: string, yoyPct: string]>): string {
  const header = '出表日期,資料年月,公司代號,公司名稱,產業別,營業收入-當月營收,營業收入-上月營收,營業收入-去年當月營收,營業收入-上月比較增減(%),營業收入-去年同月增減(%),累計營業收入-當月累計營收,累計營業收入-去年累計營收,累計營業收入-前期比較增減(%),備註';
  const line = ([symbol, yoy]: [string, string]) =>
    ['115/12/09', `${rocYear}/${month}`, symbol, '公司', '其他', '16357176', '1', '1', '1', yoy, '1', '1', '1', '說明, 含逗號與""引號""\n與換行'].map((cell) => `"${cell}"`).join(',');
  return `\uFEFF${header}\n${rows.map(line).join('\n')}\n`;
}

/** Weekday rows of a month up to `through`, skipping `closed`. */
function indexMonth(month: string, through: string, closed: ReadonlySet<string>, twse: boolean) {
  const rows: string[][] = [];
  for (let day = 1; day <= 31; day += 1) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    if (date > through || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).getUTCMonth() + 1 !== Number(month.slice(5))) continue;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6 || closed.has(date)) continue;
    const level = twse ? 40_000 + day : 300 + day / 10;
    rows.push([twse ? roc(date) : date.replace(/-/gu, '/'), String(level), String(level + 5), String(level - 5), String(level + 1)]);
  }
  return twse
    ? { stat: 'OK', date: `${month.replace('-', '')}01`, fields: ['日期', '開盤指數', '最高指數', '最低指數', '收盤指數'], data: rows }
    : { date: `${month.replace('-', '')}01`, stat: 'ok', tables: [{ title: '櫃買指數(月查詢)', fields: ['日期', '開市', '最高', '最低', '收市', '漲/跌'], data: rows.map((row) => [...row, '0']) }] };
}

export type Handler = (url: URL) => unknown | Response | Promise<unknown | Response>;

export interface FakeExchange {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  requests: Array<{ url: string; at: number; headers: Record<string, string> }>;
  /** First matching substring wins over the default answer. */
  overrides: Map<string, Handler>;
  clock: { now: number };
  http: (options?: ConstructorParameters<typeof DeskHttp>[0]) => DeskHttp;
}

export function createFakeExchange(options: { indexThrough: string; closed?: Iterable<string>; startMs?: number }): FakeExchange {
  const closed = new Set(options.closed ?? []);
  const clock = { now: options.startMs ?? Date.parse('2026-12-07T23:00:00Z') };
  const requests: FakeExchange['requests'] = [];
  const overrides = new Map<string, Handler>();

  const answer = (url: URL): unknown => {
    const p = url.pathname;
    const q = url.searchParams;
    const twseDate = q.get('date') ? isoFromCompact(q.get('date')!) : '';
    const tpexDate = q.get('date') ? q.get('date')!.replace(/\//gu, '-') : '';
    const revenue = /\/t21sc03_(\d+)_(\d+)\.csv$/u.exec(p);
    if (revenue) return new Response(mopsRevenueCsv(revenue[1], revenue[2], [['1101', '17.828'], ['2330', '']]), { headers: { 'content-type': 'text/plain' } });
    if (p.endsWith('/holidaySchedule')) return fixture('twse-holiday-2026');
    if (url.hostname === 'www.twse.com.tw' && closed.has(twseDate) && !p.includes('MI_5MINS_HIST')) return fixture('twse-no-data');
    if (url.hostname === 'www.tpex.org.tw' && closed.has(tpexDate)) {
      // TPEx answers a closed day with its usual envelope and empty tables.
      if (p.endsWith('/otc')) return fixture('tpex-otc-no-data');
      const daily: Record<string, string> = { '/insti/dailyTrade': 'tpex-insti-20261204', '/margin/balance': 'tpex-margin-20261204', '/peQryDate': 'tpex-pe-20261204' };
      const name = Object.entries(daily).find(([suffix]) => p.endsWith(suffix))?.[1];
      if (name) {
        const payload = tpexFor(name, tpexDate);
        for (const table of payload.tables) table.data = [];
        return payload;
      }
    }
    if (p.endsWith('/MI_INDEX')) return twseFor('twse-mi-index-20261204', twseDate);
    if (p.endsWith('/TWT84U')) return twseFor('twse-twt84u-20261204', twseDate);
    if (p.endsWith('/T86')) return twseFor('twse-t86-20261204', twseDate);
    if (p.endsWith('/MI_MARGN')) return twseFor('twse-mi-margn-20261204', twseDate);
    if (p.endsWith('/BWIBBU_d')) return twseFor('twse-bwibbu-20261204', twseDate);
    if (p.endsWith('/MI_5MINS_HIST')) return indexMonth(twseDate.slice(0, 7), options.indexThrough, closed, true);
    if (p.endsWith('/punish')) return fixture('twse-punish-202611');
    if (p.endsWith('/TWTAWU')) return fixture('twse-twtawu-202611');
    if (p.endsWith('/afterTrading/otc')) return tpexFor('tpex-otc-20261204', tpexDate);
    if (p.endsWith('/insti/dailyTrade')) return tpexFor('tpex-insti-20261204', tpexDate);
    if (p.endsWith('/margin/balance')) return tpexFor('tpex-margin-20261204', tpexDate);
    if (p.endsWith('/peQryDate')) return tpexFor('tpex-pe-20261204', tpexDate);
    if (p.endsWith('/indexInfo/inx')) return indexMonth(tpexDate.slice(0, 7), options.indexThrough, closed, false);
    if (p.endsWith('/bulletin/disposal')) return fixture('tpex-disposal-202611');
    if (p.endsWith('/tpex_spendi_history')) return fixture('tpex-spendi-history');
    if (url.hostname === 'api.finmindtrade.com') return { status: 400, msg: 'Your level is free. Please update your user level.' };
    return new Response('not found', { status: 404 });
  };

  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    requests.push({ url: input, at: clock.now, headers });
    for (const [needle, handler] of overrides) {
      if (input.includes(needle)) {
        const result = await handler(url);
        return result instanceof Response ? result : Response.json(result);
      }
    }
    const result = answer(url);
    return result instanceof Response ? result : Response.json(result);
  };

  return {
    fetch: fetchImpl,
    requests,
    overrides,
    clock,
    http: (extra = {}) =>
      new DeskHttp({
        fetchImpl,
        now: () => clock.now,
        sleep: async (ms) => {
          clock.now += ms;
        },
        retryDelaysMs: [1_000, 2_000],
        curlFallbackHosts: [],
        ...extra,
      }),
  };
}
