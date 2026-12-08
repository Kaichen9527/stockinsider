/** The scan over stored documents: status, watchlist promotion, re-runs and the CLI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { createTradingCalendar } from '../core/calendar.ts';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { dailyPath, monthlyPath, writeMarketDoc } from '../core/market/store.ts';
import type { MarketDoc, MarketDataset } from '../core/market/types.ts';
import type { MarketBoard } from '../core/types.ts';
import { flatRows, setBar } from './fixtures.test-fixture.ts';
import { runLaunchedScan } from './run.ts';
import type { SessionRow } from './series.ts';

const DAY1 = '2026-12-04';
const DAY2 = '2026-12-07';
const now = () => new Date('2026-12-07T14:00:00Z');

function tempDataDir(): DeskDataDir {
  return ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-launched-'))), 'desk') } });
}

function doc(dataset: MarketDataset, board: MarketBoard, period: string, rows: unknown[]): MarketDoc {
  return {
    kind: 'desk-market-data', schemaVersion: 1, policyVersion: 'test', tradingDate: DAY2, generatedAt: `${DAY2}T20:00:00+08:00`, inputDates: {},
    dataset, board, period, status: 'complete', provider: board === 'TWSE' ? 'twse' : 'tpex', authority: 'official_primary', upstream: null,
    sourceUrl: null, responseSha256: null, responseBytes: 0, parserVersion: 'test', rowCount: rows.length, rows, coversThrough: DAY2, attempts: [],
  };
}

/**
 * 2330 quiet until DAY2 (then limit-up); 2317 limit-up on both days but under
 * disposition; 2454 limit-up and suspended; 1101 never launches; 9999 is new.
 */
function seed(dataDir: DeskDataDir) {
  const stocks: Record<string, SessionRow[]> = {};
  for (const symbol of ['2330', '2317', '2454', '1101']) stocks[symbol] = flatRows(70, { symbol, asOf: DAY2 });
  stocks['9999'] = flatRows(5, { symbol: '9999', asOf: DAY2 });
  setBar(stocks['2330'], 69, { close: 104.5 });
  setBar(stocks['2317'], 68, { close: 104.5 });
  setBar(stocks['2454'], 66, { close: 104.5 });
  stocks['2454'] = stocks['2454'].slice(0, 68); // no quotes once suspended

  for (const date of createTradingCalendar().lastTradingDays(DAY2, 70)) {
    for (const board of ['TWSE', 'TPEx'] as const) {
      const symbols = board === 'TWSE' ? ['2330', '2317', '2454'] : ['1101', '9999'];
      const rows = symbols.flatMap((symbol) => stocks[symbol].filter((row) => row.date === date));
      writeMarketDoc(dataDir, dailyPath('prices', board, date), doc('prices', board, date, rows.map((row) => row.price)));
      writeMarketDoc(dataDir, dailyPath('limits', board, date), doc('limits', board, date, rows.map((row) => row.limit)));
    }
  }
  for (const board of ['TWSE', 'TPEx'] as const) {
    const twse = board === 'TWSE';
    writeMarketDoc(dataDir, monthlyPath('disposition', board, '2026-12'), doc('disposition', board, '2026-12',
      twse ? [{ symbol: '2317', name: '測試2317', announcedDate: '2026-12-01', start: '2026-12-02', end: '2026-12-15', measure: '第一次處置' }] : []));
    writeMarketDoc(dataDir, monthlyPath('suspension', board, '2026-12'), doc('suspension', board, '2026-12',
      twse ? [{ symbol: '2454', name: '測試2454', suspendedFrom: '2026-12-03', resumedOn: null }] : []));
  }
  writeDeskFile(dataDir, 'sources/telegram/posts/Gooaye.json', JSON.stringify(['2330', '1101', '9999', '8888'].map((symbol, id) => ({
    channel: 'Gooaye', id, url: `https://t.me/Gooaye/${id}`, publishedAt: `${DAY1}T08:00:00+08:00`, originalPublishedAt: `${DAY1}T08:00:00+08:00`,
    repost: null, textHash: String(id), symbols: [symbol], unresolved: [], catalysts: [],
  }))));
}

test('watchlist stocks are promoted on the day they launch, and the date is kept', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const first = runLaunchedScan({ dataDir, now, date: DAY1 }).document;
  assert.deepEqual(first.watchlist.map((item) => [item.symbol, item.addedOn, item.reason]), [
    ['1101', DAY1, 'no_trigger'],
    ['2330', DAY1, 'no_trigger'],
    ['8888', DAY1, 'no_price_data'],
    ['9999', DAY1, 'insufficient_history'],
  ]);

  const second = runLaunchedScan({ dataDir, now }).document;
  assert.equal(second.tradingDate, DAY2);
  const promoted = second.launched.find((item) => item.symbol === '2330')!;
  assert.deepEqual(promoted.promotion, { watchedSince: DAY1, promotedOn: DAY2 });
  assert.deepEqual(promoted.trigger, { type: 'limit_up', date: DAY2 });
  assert.equal(promoted.top10Eligible, true);
  assert.equal(promoted.mentions.length, 1);
  assert.deepEqual(second.watchlist.map((item) => [item.symbol, item.addedOn]), [['1101', DAY1], ['8888', DAY1], ['9999', DAY1]]);

  const again = runLaunchedScan({ dataDir, now }).document;
  assert.deepEqual(again, second, 're-running a day gives the same result');
});

test('disposition and suspension are listed with their status and kept out of the Top 10', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const { document, markdown } = runLaunchedScan({ dataDir, now });
  const disposed = document.launched.find((item) => item.symbol === '2317')!;
  assert.equal(disposed.top10Eligible, false);
  assert.equal(disposed.status.disposition?.end, '2026-12-15');
  assert.ok(disposed.flags.includes('status: disposition until 2026-12-15'));
  const suspended = document.launched.find((item) => item.symbol === '2454')!;
  assert.equal(suspended.top10Eligible, false);
  assert.ok(suspended.flags.includes('status: suspended'));
  assert.match(markdown, /不進 Top 10[\s\S]*2317/u);
  assert.deepEqual(document.insufficientHistory, [{ symbol: '9999', name: '測試9999', board: 'TPEx', reason: 'insufficient_history', bars: 5 }]);
  assert.deepEqual(document.gaps.filter((gap) => !gap.dataset.startsWith('prices/')), []);
});

test('a launched stock with no trade on the day is listed but kept out of the Top 10', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const idle = { symbol: '2330', name: '測試2330', open: null, high: null, low: null, close: null, volume: 0, turnover: 100_000_000, trades: 0, noTrade: true };
  const earlier = flatRows(2, { asOf: DAY2 })[0];
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', DAY1), doc('prices', 'TWSE', DAY1, [{ ...earlier.price, high: 104.5, close: 104.5 }]));
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', DAY2), doc('prices', 'TWSE', DAY2, [idle]));
  const item = runLaunchedScan({ dataDir, now }).document.launched.find((entry) => entry.symbol === '2330')!;
  assert.equal(item.top10Eligible, false);
  assert.ok(item.flags.includes('status: not_quoted'));
});

test('missing status lists are reported as gaps, and a missing trading day refuses to scan', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  fs.rmSync(path.join(dataDir, monthlyPath('disposition', 'TPEx', '2026-12')));
  const { document } = runLaunchedScan({ dataDir, now });
  assert.ok(document.gaps.some((gap) => gap.dataset === 'disposition/TPEx'));
  assert.ok(document.launched.every((item) => item.flags.includes('status: unverified')));

  fs.rmSync(path.join(dataDir, dailyPath('prices', 'TPEx', DAY2)));
  assert.throws(() => runLaunchedScan({ dataDir, now }), /desk_launched_missing_data/u);
  assert.throws(() => runLaunchedScan({ dataDir, now, date: '2026-12-06' }), /not_a_trading_day/u);
  assert.throws(() => runLaunchedScan({ dataDir, now, date: '2026-12-08' }), /not_closed/u);
});

test('`desk launched` writes both files and rejects bad arguments', async () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const out: string[] = [];
  const io = { env: { DESK_DATA_DIR: dataDir }, now, stdout: (line: string) => out.push(line), stderr: (line: string) => out.push(line) };
  assert.equal(await runDeskCli(['launched', '--date', DAY2], io), 0, out.join('\n'));
  assert.match(out.join('\n'), /launched 3 \(Top 10 eligible 1\)/u);
  assert.ok(fs.existsSync(path.join(dataDir, 'scan/launched', `${DAY2}.json`)));
  assert.ok(fs.existsSync(path.join(dataDir, 'scan/launched', `${DAY2}.md`)));
  assert.equal(await runDeskCli(['launched', '--date', 'today'], io), 2);
});
