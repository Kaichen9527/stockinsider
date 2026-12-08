import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { createTradingCalendar } from '../core/calendar.ts';
import { resolveDeskDataDir, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta } from '../core/format.ts';
import { dailyPath, monthlyPath, writeMarketDoc } from '../core/market/store.ts';
import { MARKET_BOARDS, type MarketDoc } from '../core/market/types.ts';
import type { MarketBoard } from '../core/types.ts';

const END = '2026-12-07';
const NOW = new Date('2026-12-07T14:00:00Z');
const SESSIONS = createTradingCalendar().lastTradingDays(END, 70);

/** A falling market stored the way `desk ingest` stores it. */
function storedMarket(skip: { prices?: MarketBoard } = {}): DeskDataDir {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-regime-run-')));
  const dataDir = resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } });
  const doc = (dataset: MarketDoc['dataset'], board: MarketBoard, period: string, rows: unknown[]): MarketDoc => ({
    ...createDocumentMeta({ kind: 'desk-market-data', tradingDate: END, generatedAt: NOW }),
    kind: 'desk-market-data', dataset, board, period, status: 'complete', provider: 'twse', authority: 'official_primary',
    upstream: null, sourceUrl: null, responseSha256: null, responseBytes: 0, parserVersion: 'test', rowCount: rows.length, rows, attempts: [],
  });
  for (const board of MARKET_BOARDS) {
    const months = new Map<string, unknown[]>();
    SESSIONS.forEach((date, i) => {
      const month = months.get(date.slice(0, 7)) ?? [];
      month.push({ date, open: null, high: null, low: null, close: 1000 - i });
      months.set(date.slice(0, 7), month);
      if (skip.prices === board && date === END) return;
      writeMarketDoc(dataDir, dailyPath('prices', board, date), doc('prices', board, date, [{ symbol: board === 'TWSE' ? '1101' : '6488', close: 100 - i }]));
    });
    for (const [month, rows] of months) writeMarketDoc(dataDir, monthlyPath('index', board, month), doc('index', board, month, rows));
  }
  return dataDir;
}

async function market(dataDir: DeskDataDir, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDeskCli(['market', ...args], {
    env: { DESK_DATA_DIR: dataDir },
    now: () => NOW,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    fetch: async () => assert.fail('--offline must make no request'),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('`desk market --offline` classifies stored data and writes the dated json and md', async () => {
  const dataDir = storedMarket();
  const result = await market(dataDir, ['--offline']);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /不建議新增部位/u);
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'market/regime/exposure', `${END}.json`), 'utf8'));
  assert.equal(saved.kind, 'desk-exposure');
  assert.equal(saved.tradingDate, END);
  assert.equal(saved.exposure.level, 'cash');
  assert.equal(saved.inputDates['加權指數趨勢'], END);
  // Nothing optional is stored here: every such factor is a named gap.
  assert.ok(saved.exposure.confidence < 0.5);
  assert.ok(fs.existsSync(path.join(dataDir, 'market/regime/exposure', `${END}.md`)));
});

test('missing prices for the day gives unknown and names the dataset', async () => {
  const result = await market(storedMarket({ prices: 'TPEx' }), ['--offline']);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /unknown/u);
  assert.match(result.out, new RegExp(`prices/TPEx ${END} is not stored`, 'u'));
});

test('bad arguments and non-trading days are refused', async () => {
  const dataDir = storedMarket();
  assert.equal((await market(dataDir, ['--nope'])).code, 2);
  assert.equal((await market(dataDir, ['--date'])).code, 2);
  assert.match((await market(dataDir, ['--offline', '--date', '2026-12-06'])).err, /not_a_trading_day/u);
  assert.match((await market(dataDir, ['--offline', '--date', '2026-12-08'])).err, /date_not_closed/u);
});
