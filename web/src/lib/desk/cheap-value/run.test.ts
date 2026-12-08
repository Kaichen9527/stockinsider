/** Cheap-value over stored documents: revenue ingest, the list, exclusions, gaps and the CLI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createFakeExchange, mopsRevenueCsv } from '../core/market/fixtures/fake-exchange.ts';
import { runMarketIngest } from '../core/market/ingest.ts';
import { parseMopsRevenue } from '../core/market/official-sources.ts';
import { dailyPath, monthlyPath, readMarketDoc, writeMarketDoc } from '../core/market/store.ts';
import type { DailyDataset, MarketDoc, MonthlyDataset } from '../core/market/types.ts';
import { addCalendarDays, addCalendarMonths } from '../core/time.ts';
import type { MarketBoard } from '../core/types.ts';
import { filedRevenueMonths, runCheapValue } from './run.ts';

const AS_OF = '2026-12-07';
const now = () => new Date('2026-12-07T14:00:00Z');

function tempDataDir(): DeskDataDir {
  return ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-cheap-'))), 'desk') } });
}

function doc(dataset: DailyDataset | MonthlyDataset, board: MarketBoard, period: string, rows: unknown[]): MarketDoc {
  return {
    kind: 'desk-market-data', schemaVersion: 1, policyVersion: 'test', tradingDate: AS_OF, generatedAt: `${AS_OF}T20:00:00+08:00`, inputDates: {},
    dataset, board, period, status: 'complete', provider: 'twse', authority: 'official_primary', upstream: null,
    sourceUrl: null, responseSha256: null, responseBytes: 0, parserVersion: 'test', rowCount: rows.length, rows, attempts: [],
  };
}

/**
 * TWSE: 1111 cheap, not launched; 2222 cheap, launched; 3333 blank P/E; 4444 negative revenue;
 * 5555 thin turnover. TPEx: three expensive fillers that set the market median at 30.
 */
const TWSE = ['1111', '2222', '3333', '4444', '5555'];
const TPEX = ['6101', '6102', '6103', '6104', '6105', '6106'];

function seed(dataDir: DeskDataDir) {
  const price = (symbol: string) => ({ symbol, name: `股${symbol}`, open: 100, high: 100, low: 100, close: 100, volume: 1, turnover: symbol === '5555' ? 1_000 : 90_000_000, trades: 1, noTrade: false });
  const pe = (symbol: string, value: number | null) => ({ symbol, pe: value, pb: 1, dividendYieldPct: 1 });
  // 25 calendar weekdays back covers the 20 sessions (no holiday documents => weekday calendar).
  for (let date = AS_OF, stored = 0; stored < 20; date = addCalendarDays(date, -1)) {
    if ([0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())) continue;
    writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', date), doc('prices', 'TWSE', date, TWSE.map(price)));
    writeMarketDoc(dataDir, dailyPath('prices', 'TPEx', date), doc('prices', 'TPEx', date, TPEX.map(price)));
    stored += 1;
  }
  for (let back = 59; back >= 1; back -= 1) {
    const date = `${addCalendarMonths('2026-12-01', -back).slice(0, 7)}-25`;
    writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', date), doc('valuation', 'TWSE', date, TWSE.map((symbol) => pe(symbol, 20 + (back % 10)))));
  }
  writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', AS_OF), doc('valuation', 'TWSE', AS_OF, [pe('1111', 10), pe('2222', 10), pe('3333', null), pe('4444', 10), pe('5555', 10)]));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TPEx', AS_OF), doc('valuation', 'TPEx', AS_OF, TPEX.map((symbol) => pe(symbol, 30))));
  // Before the 10th, the latest filed month is October.
  for (const month of ['2026-08', '2026-09', '2026-10']) {
    writeMarketDoc(dataDir, monthlyPath('revenue', 'TWSE', month), doc('revenue', 'TWSE', month, TWSE.map((symbol) => ({ symbol, revenue: 1, yoyPct: symbol === '4444' ? -5 : 8 }))));
    writeMarketDoc(dataDir, monthlyPath('revenue', 'TPEx', month), doc('revenue', 'TPEx', month, []));
  }
  writeDeskFile(dataDir, `scan/launched/${AS_OF}.json`, JSON.stringify({ kind: 'desk-launched-scan', tradingDate: AS_OF, launched: [{ symbol: '2222' }] }));
}

test('the list holds cheap stocks whether or not they launched, and explains every exclusion', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const { document, markdown, jsonPath } = runCheapValue({ dataDir, now });
  assert.equal(document.tradingDate, AS_OF);
  assert.equal(document.marketMedianPe, 30);
  assert.deepEqual(document.revenueMonths, ['2026-08', '2026-09', '2026-10']);
  assert.deepEqual(document.list.map((item) => [item.symbol, item.launched, item.pe]), [['1111', false, 10], ['2222', true, 10]]);
  assert.ok(document.list[0].reasons.some((reason) => reason.includes('不進 Top 10')));
  const excluded = new Map(document.excluded.map((item) => [item.symbol, item.exclusion]));
  assert.equal(excluded.get('3333'), 'eps_not_positive');
  assert.equal(excluded.get('4444'), 'revenue_yoy_negative');
  assert.equal(excluded.get('5555'), 'liquidity_below_gate');
  assert.match(markdown, /週期性或轉機股/u);
  assert.deepEqual(document.gaps, []);
  assert.ok(fs.existsSync(jsonPath));
});

test('missing revenue and a missing scan are reported as gaps, never filled', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  fs.rmSync(path.join(dataDir, monthlyPath('revenue', 'TWSE', '2026-10')));
  fs.rmSync(path.join(dataDir, `scan/launched/${AS_OF}.json`));
  const { document } = runCheapValue({ dataDir, now });
  assert.deepEqual(document.list, []);
  assert.equal(document.excluded.find((item) => item.symbol === '1111')?.exclusion, 'revenue_missing');
  assert.deepEqual(document.gaps.map((gap) => gap.dataset), ['revenue/TWSE', 'scan/launched']);
});

test('CLI: runs, rejects bad arguments, and fails by name without market data', async () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const run = async (args: string[], dir: string = dataDir) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDeskCli(['cheap-value', ...args], { env: { DESK_DATA_DIR: dir }, now, stdout: (line) => out.push(line), stderr: (line) => err.push(line) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const ok = await run([]);
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /listed 2, market median P\/E 30/u);
  assert.equal((await run(['--date', 'nope'])).code, 2);
  const empty = await run([], tempDataDir());
  assert.equal(empty.code, 1);
  assert.match(empty.err, /desk_cheap_value_missing_data/u);
});

test('the revenue window starts only after the filing day', () => {
  assert.deepEqual(filedRevenueMonths('2026-12-10'), ['2026-08', '2026-09', '2026-10']);
  assert.deepEqual(filedRevenueMonths('2026-12-11'), ['2026-09', '2026-10', '2026-11']);
  assert.deepEqual(filedRevenueMonths('2027-01-05'), ['2026-09', '2026-10', '2026-11']);
});

test('a filing day on a weekend or holiday moves to the next trading day', () => {
  // 2027-01-10 is a Sunday: December revenue is due Monday the 11th, so it is used from the 12th.
  assert.deepEqual(filedRevenueMonths('2027-01-11'), ['2026-09', '2026-10', '2026-11']);
  assert.deepEqual(filedRevenueMonths('2027-01-12'), ['2026-10', '2026-11', '2026-12']);
});

test('ingest keeps refreshing a month until after its postponed deadline', async () => {
  const exchange = createFakeExchange({ indexThrough: '2026-10-08' });
  const dataDir = tempDataDir();
  const september = () => exchange.requests.filter((request) => request.url.endsWith('/sii/t21sc03_115_9.csv')).length;
  const runOn = async (day: string) => {
    exchange.clock.now = Date.parse(`${day}T02:00:00Z`);
    await runMarketIngest({ dataDir, http: exchange.http(), now: () => new Date(exchange.clock.now), datasets: ['revenue'], boards: ['TWSE'], endDate: '2026-10-08', days: 1 });
    return september();
  };
  // 2026-10-10 is a Saturday: filings are still arriving on Monday the 12th.
  assert.equal(await runOn('2026-10-12'), 1);
  assert.equal(await runOn('2026-10-13'), 2, 'the deadline-day copy is not final');
  assert.equal(await runOn('2026-10-14'), 2, 'read after the deadline: final');
});

test('MOPS CSV: quoted notes, blank growth, wrong month and wrong header', () => {
  const parsed = parseMopsRevenue(mopsRevenueCsv('115', '8', [['1101', '-6.9'], ['2330', ''], ['00411A', '1']]), '2026-08');
  assert.equal(parsed.kind, 'rows');
  assert.deepEqual(parsed.kind === 'rows' && parsed.rows, [{ symbol: '1101', revenue: 16357176, yoyPct: -6.9 }, { symbol: '2330', revenue: 16357176, yoyPct: null }]);
  assert.equal(parseMopsRevenue(mopsRevenueCsv('115', '8', [['1101', '1']]), '2026-09').kind, 'session_mismatch');
  assert.equal(parseMopsRevenue('a,b\n1,2\n', '2026-08').kind, 'schema_invalid');
});

test('ingest stores the revenue months for both boards and refreshes only the unfinished one, once a day', async () => {
  const exchange = createFakeExchange({ indexThrough: AS_OF });
  const dataDir = tempDataDir();
  const run = () => runMarketIngest({ dataDir, http: exchange.http(), now: () => new Date(exchange.clock.now), datasets: ['revenue'], endDate: AS_OF, days: 1 });
  const revenueRequests = () => exchange.requests.filter((request) => request.url.includes('t21sc03'));
  const report = await run();
  assert.deepEqual(report.gaps, []);
  assert.equal(revenueRequests().length, 8, 'four months, two boards');
  assert.ok(revenueRequests().some((request) => request.url.endsWith('/otc/t21sc03_115_11.csv')));
  assert.equal(readMarketDoc(dataDir, monthlyPath('revenue', 'TWSE', '2026-10'))?.provider, 'mops');
  await run();
  assert.equal(revenueRequests().length, 8, 'same day: nothing is re-read');
  exchange.clock.now += 86_400_000;
  await run();
  // November is still being filed (due 12-10); earlier months are final.
  assert.deepEqual(revenueRequests().slice(8).map((request) => new URL(request.url).pathname), ['/nas/t21/sii/t21sc03_115_11.csv', '/nas/t21/otc/t21sc03_115_11.csv']);
});

test('an HTML security page from MOPS is a stored gap, not rows', async () => {
  const exchange = createFakeExchange({ indexThrough: AS_OF });
  exchange.overrides.set('t21sc03', () => new Response('<html>FOR SECURITY REASONS</html>'));
  const dataDir = tempDataDir();
  const report = await runMarketIngest({ dataDir, http: exchange.http(), now: () => new Date(exchange.clock.now), datasets: ['revenue'], boards: ['TWSE'], endDate: AS_OF, days: 1 });
  assert.ok(report.gaps.length > 0);
  const stored = readMarketDoc(dataDir, monthlyPath('revenue', 'TWSE', '2026-11'));
  assert.equal(stored?.status, 'gap');
  assert.equal(stored?.rowCount, 0);
});
