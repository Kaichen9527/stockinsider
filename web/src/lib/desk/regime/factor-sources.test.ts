import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveDeskDataDir, type DeskDataDir } from '../core/data-dir.ts';
import { DeskHttp } from '../core/market/http.ts';
import { fetchRegimeFactors, parseForeignNetTwd, parseTaifexForeignOi, parseYahooChart, readFactorCache } from './factor-sources.ts';

// Trimmed shapes of the real responses (captured 2026-12-09).
const twse = (date: string) => ({
  stat: 'OK',
  date,
  fields: ['單位名稱', '買進金額', '賣出金額', '買賣差額'],
  data: [['投信', '1', '2', '-1'], ['外資及陸資(不含外資自營商)', '275,259,960,483', '285,967,094,844', '-10,707,134,361'], ['外資自營商', '0', '0', '0']],
});
const tpex = (date: string) => ({
  tables: [{ date, fields: ['單位名稱', '買進金額(元)', '賣出金額(元)', '買賣超(元)'], data: [['外資及陸資合計', '60,852,683,873', '57,281,669,298', '3,571,014,575'], ['投信', '1', '2', '-1']] }],
});
const CSV_HEADER = '日期,商品名稱,身份別,多方未平倉口數,空方未平倉口數,多空未平倉口數淨額';
const CSV = [CSV_HEADER, '2026/11/30,臺股期貨,投信,1,2,100', '2026/11/30,臺股期貨,外資及陸資,9,9,-110584', '2026/12/07,臺股期貨,外資及陸資,9,9,-97085', ''].join('\r\n');
/** The same file in MS950 (Big5), as TAIFEX serves it. */
const big5 = (text: string): Uint8Array => {
  const table = new Map<string, number[]>();
  const decoder = new TextDecoder('big5');
  for (let high = 0x81; high <= 0xfe; high += 1) {
    for (let low = 0x40; low <= 0xfe; low += 1) {
      const char = decoder.decode(new Uint8Array([high, low]));
      if (char.length === 1 && !table.has(char)) table.set(char, [high, low]);
    }
  }
  return new Uint8Array([...text].flatMap((char) => table.get(char) ?? [char.charCodeAt(0)]));
};

const epoch = (iso: string) => Date.parse(iso) / 1000;
const yahoo = (rows: Array<[string, number | null]>, offset: number, lastTrade: string, price: number) => ({
  chart: { result: [{ meta: { gmtoffset: offset, regularMarketTime: epoch(lastTrade), regularMarketPrice: price }, timestamp: rows.map(([at]) => epoch(at)), indicators: { quote: [{ close: rows.map(([, close]) => close) }] } }] },
});

test('foreign net NT$ is read from both exchanges', () => {
  assert.equal(parseForeignNetTwd(twse('20261207'), 'TWSE'), -10_707_134_361);
  assert.equal(parseForeignNetTwd(tpex('115/12/07'), 'TPEX'), 3_571_014_575);
  assert.equal(parseForeignNetTwd({ stat: '很抱歉，沒有符合條件的資料!' }, 'TWSE'), null);
  assert.equal(parseForeignNetTwd({ tables: [{ date: '115/12/06', fields: tpex('').tables[0].fields, data: [] }] }, 'TPEX'), null);
});

test('TAIFEX CSV yields the foreign net open interest per date', () => {
  assert.deepEqual(parseTaifexForeignOi(CSV), [{ date: '2026-11-30', value: -110_584 }, { date: '2026-12-07', value: -97_085 }]);
  assert.deepEqual(parseTaifexForeignOi('<html>alert</html>'), []);
});

test('a bar still trading is dropped; an empty newest close is filled only from a closing quote', () => {
  const rows: Array<[string, number | null]> = [['2026-12-07T00:00:00Z', 59_623], ['2026-12-08T00:00:00Z', null]];
  const payload = yahoo(rows, 32_400, '2026-12-08T06:45:00Z', 60_012);
  assert.deepEqual(parseYahooChart(payload, 'asia', new Date('2026-12-08T18:00:00Z')), [{ date: '2026-12-07', close: 59_623 }, { date: '2026-12-08', close: 60_012 }]);
  // Before the close the day is not a bar at all.
  assert.deepEqual(parseYahooChart(payload, 'asia', new Date('2026-12-08T03:00:00Z')), [{ date: '2026-12-07', close: 59_623 }]);
  // A mid-session quote is never used as a close.
  const stale = yahoo(rows, 32_400, '2026-12-08T02:00:00Z', 58_000);
  assert.deepEqual(parseYahooChart(stale, 'asia', new Date('2026-12-08T18:00:00Z')), [{ date: '2026-12-07', close: 59_623 }]);
  assert.deepEqual(parseYahooChart({ chart: { result: null } }, 'us', new Date()), []);
});

function tempDataDir(): DeskDataDir {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-regime-')));
  return resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } });
}

function fakeSources(mode: { twseEcho?: string; down?: boolean } = {}) {
  const requests: string[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    requests.push(url);
    assert.doesNotMatch(JSON.stringify(init?.headers ?? {}), /stockinsider/iu, 'requests must not name the project');
    if (mode.down) return new Response('{}', { status: 404 });
    if (url.includes('BFI82U')) return Response.json(twse(mode.twseEcho ?? new URL(url).searchParams.get('dayDate')!));
    if (url.includes('insti/summary')) return Response.json(tpex(new URL(url).searchParams.get('date')!.replace(/^\d{4}/u, (year) => String(Number(year) - 1911))));
    if (url.includes('taifex')) return new Response(Buffer.from(big5(CSV)));
    return Response.json(yahoo([['2026-12-04T14:30:00Z', 100]], -18_000, '2026-12-04T21:00:00Z', 100));
  };
  const http = new DeskHttp({ fetchImpl, sleep: async () => {}, userAgent: 'test', curlFallbackHosts: [] });
  return { requests, fetchImpl, http };
}

const run = (dataDir: DeskDataDir, sources: ReturnType<typeof fakeSources>) =>
  fetchRegimeFactors({ dataDir, flowDates: ['2026-12-07'], futuresDates: ['2026-11-30', '2026-12-07'], now: () => new Date('2026-12-08T00:00:00Z'), fetch: sources.fetchImpl, http: sources.http });

test('fetched factors are cached, and cached days are not requested again', async () => {
  const dataDir = tempDataDir();
  const first = fakeSources();
  assert.deepEqual(await run(dataDir, first), {});
  const cache = readFactorCache(dataDir, ['2026-11-30', '2026-12-07']);
  assert.deepEqual(cache.foreignFlows, [{ date: '2026-12-07', value: -10_707_134_361 + 3_571_014_575 }]);
  assert.deepEqual(cache.futures.map((row) => row.value), [-110_584, -97_085]);
  assert.deepEqual(cache.overseas.sox, [{ date: '2026-12-04', close: 100 }]);
  const second = fakeSources();
  await run(dataDir, second);
  assert.equal(second.requests.length, 5, 'only the five overseas series are refreshed');
});

test('an answer for another session is rejected and nothing is cached for the day', async () => {
  const dataDir = tempDataDir();
  const failures = await run(dataDir, fakeSources({ twseEcho: '20261204' }));
  assert.match(failures.foreign_flow, /TWSE 2026-12-07/u);
  assert.deepEqual(readFactorCache(dataDir, ['2026-12-07']).foreignFlows, []);
});

test('sources that are down are reported by dataset and never throw', async () => {
  const dataDir = tempDataDir();
  const failures = await run(dataDir, fakeSources({ down: true }));
  assert.deepEqual(Object.keys(failures).sort(), ['foreign_flow', 'futures_oi', 'overseas_kospi', 'overseas_nasdaq', 'overseas_nikkei', 'overseas_sox', 'overseas_sp500']);
});

test('the default client sends a user agent that does not name the project', async () => {
  const sources = fakeSources();
  await fetchRegimeFactors({ dataDir: tempDataDir(), flowDates: [], futuresDates: [], now: () => new Date('2026-12-08T00:00:00Z'), fetch: sources.fetchImpl });
  assert.equal(sources.requests.length, 5);
});
