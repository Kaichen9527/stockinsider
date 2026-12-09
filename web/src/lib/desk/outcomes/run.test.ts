/** `desk outcomes` over a temporary data dir with invented prices and reports. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { createTradingCalendar } from '../core/calendar.ts';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { createDocumentMeta, serializeDeskDocument } from '../core/format.ts';
import { dailyPath, monthlyPath, writeMarketDoc } from '../core/market/store.ts';
import type { MarketDoc } from '../core/market/types.ts';
import type { LaunchTrigger, MarketBoard } from '../core/types.ts';
import { isLiveList, runOutcomes } from './run.ts';

const ENTRY = '2026-09-01';
const calendar = createTradingCalendar();
const day = (n: number) => calendar.shiftTradingDays(ENTRY, n);
const evening = (date: string) => new Date(`${date}T21:40:00+08:00`);

function tempDataDir() {
  const env = { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-outcomes-'))), 'desk') };
  return { dataDir: ensureDeskDataDir({ env }), env };
}

function marketDoc(dataset: 'prices' | 'limits' | 'index', board: MarketBoard, period: string, rows: unknown[]): MarketDoc {
  return {
    ...createDocumentMeta({ kind: 'desk-market-data', tradingDate: ENTRY }), kind: 'desk-market-data', dataset, board, period, status: 'complete',
    provider: 'twse', authority: 'official_primary', upstream: null, sourceUrl: null, responseSha256: null, responseBytes: 0, parserVersion: 'test',
    rowCount: rows.length, rows, attempts: [],
  };
}

interface Quote { close: number; open?: number; high?: number; low?: number; reference?: number }

/** Prices and limits for `count` sessions from the entry day; `quote(symbol, n)` returns null for "not printed". */
function storePrices(dataDir: DeskDataDir, count: number, quote: (symbol: string, n: number) => Quote | null, symbols = ['2330', '2317']) {
  const previous = new Map<string, number>();
  for (let n = 0; n <= count; n += 1) {
    const date = day(n);
    for (const board of ['TWSE', 'TPEx'] as const) {
      const prices: unknown[] = [];
      const limits: unknown[] = [];
      for (const symbol of board === 'TWSE' ? symbols : []) {
        const q = quote(symbol, n);
        if (!q) continue;
        const reference = q.reference ?? previous.get(symbol) ?? q.close;
        previous.set(symbol, q.close);
        const open = q.open ?? q.close;
        const high = q.high ?? Math.max(open, q.close);
        const low = q.low ?? Math.min(open, q.close);
        prices.push({ symbol, name: `測試${symbol}`, open, high, low, close: q.close, volume: 1, turnover: 1, trades: 1, noTrade: false });
        // Wide band: these invented moves are not corporate actions.
        limits.push({ symbol, limitUp: reference * 1.5, limitDown: reference * 0.5, reference });
      }
      writeMarketDoc(dataDir, dailyPath('prices', board, date), marketDoc('prices', board, date, prices));
      writeMarketDoc(dataDir, dailyPath('limits', board, date), marketDoc('limits', board, date, limits));
    }
  }
  const months = new Map<string, Array<{ date: string; close: number }>>();
  for (let n = 0; n <= count; n += 1) {
    const date = day(n);
    months.set(date.slice(0, 7), [...(months.get(date.slice(0, 7)) ?? []), { date, close: 1000 + n }]);
  }
  for (const [month, rows] of months) writeMarketDoc(dataDir, monthlyPath('index', 'TWSE', month), marketDoc('index', 'TWSE', month, rows));
}

interface Listed { symbol: string; trigger?: LaunchTrigger | null; since?: string }

function storeReport(dataDir: DeskDataDir, date: string, listed: Listed[], generatedAt = evening(date)) {
  const top10 = listed.map((item, i) => ({
    symbol: item.symbol, name: `測試${item.symbol}`, board: 'TWSE', rank: i + 1, since: item.since ?? date, referenceOnly: false,
    launchTrigger: item.trigger === null ? null : { type: item.trigger ?? 'limit_up', date }, valuation: { close: 100 },
  }));
  writeDeskFile(dataDir, `reports/${date}/report.json`, serializeDeskDocument({ ...createDocumentMeta({ kind: 'desk-report', tradingDate: date, generatedAt }), top10 }));
}

const flat: Quote = { close: 100 };
const read = <T>(dataDir: DeskDataDir, file: string) => JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')) as T;

test('records each entry once, with returns, excess, first touch and win rates by trigger', () => {
  const { dataDir } = tempDataDir();
  // 2330 gaps to +22% on day 7; 2317 slides to -16% on day 6.
  storePrices(dataDir, 20, (symbol, n) => {
    if (symbol === '2330') return n === 5 ? { close: 109 } : n >= 7 ? { close: 122 } : flat;
    return n === 4 ? { close: 92 } : n === 5 ? { close: 90 } : n >= 6 ? { close: 84 } : flat;
  });
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }, { symbol: '2317', trigger: 'volume_breakout' }]);
  // Day 1: 2330 stays on the list (same stay, not a new entry).
  storeReport(dataDir, day(1), [{ symbol: '2330', since: ENTRY }]);
  const { document, markdown } = runOutcomes({ dataDir, now: () => evening(day(20)) });
  assert.deepEqual(document.records.map((r) => [r.symbol, r.entryDate, r.barrier.state, r.barrier.date, r.backfilled]), [
    ['2330', ENTRY, 'success', day(7), false],
    ['2317', ENTRY, 'failure', day(6), false],
  ]);
  const [five, twenty, sixty] = document.records[0].horizons;
  assert.deepEqual([five.return, five.marketReturn, five.excess], [0.09, 0.005, 0.085]);
  assert.deepEqual([twenty.return, twenty.excess], [0.22, 0.2]);
  assert.equal(sixty.state, 'pending');
  assert.deepEqual(document.stats.map((s) => [s.group, s.winRate, s.sampleSize]), [['limit_up', 1, 1], ['volume_breakout', 0, 1], ['all', 0.5, 2]]);
  assert.match(markdown, /\| 漲停 \| 100\.0% \| 1 \|/u);
  assert.match(markdown, /\| 放量突破 \| 0\.0% \| 1 \|/u);
});

test('unexpired entries are pending, with no sample and no win rate', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 3, () => flat);
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }]);
  const { document } = runOutcomes({ dataDir, now: () => evening(day(3)) });
  assert.equal(document.records[0].barrier.state, 'pending');
  assert.deepEqual(document.records[0].horizons.map((h) => h.state), ['pending', 'pending', 'pending']);
  assert.deepEqual([document.stats[2].pending, document.stats[2].sampleSize, document.stats[2].winRate], [1, 0, null]);
});

test('prices after the last closed session are not read', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 10, (_, n) => (n >= 5 ? { close: 130 } : flat));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }]);
  const { document } = runOutcomes({ dataDir, now: () => evening(day(4)) });
  assert.deepEqual([document.records[0].elapsed, document.records[0].barrier.state], [4, 'pending']);
});

test('a list is replaceable until the next open, then frozen', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 5, () => flat);
  const now = () => evening(day(5));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }]);
  runOutcomes({ dataDir, now });
  // Re-run before the next session opens: the newer list is the list.
  storeReport(dataDir, ENTRY, [{ symbol: '2317' }], new Date(`${day(1)}T08:59:00+08:00`));
  assert.deepEqual(runOutcomes({ dataDir, now }).document.records.map((r) => r.symbol), ['2317']);
  // Re-generated in hindsight: the recorded entry stays and the difference is reported.
  storeReport(dataDir, ENTRY, [{ symbol: '2330', trigger: 'volume_breakout' }], new Date(`${day(1)}T09:00:00+08:00`));
  const { document } = runOutcomes({ dataDir, now });
  assert.deepEqual(document.records.map((r) => [r.symbol, r.launchTrigger?.type, r.backfilled]), [['2317', 'limit_up', false]]);
  assert.match(document.gaps.map((gap) => gap.reason).join(), /originally recorded entries are kept/u);
  // The record also survives the report disappearing.
  fs.rmSync(path.join(dataDir, 'reports'), { recursive: true });
  assert.deepEqual(runOutcomes({ dataDir, now }).document.records.map((r) => r.symbol), ['2317']);
});

test('a list first produced in hindsight is shown but not counted', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 20, (_, n) => (n >= 2 ? { close: 125 } : flat));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }], evening(day(20)));
  const { document } = runOutcomes({ dataDir, now: () => evening(day(20)) });
  assert.deepEqual([document.records[0].backfilled, document.records[0].barrier.state, document.backfilledCount], [true, 'success', 1]);
  assert.deepEqual(document.stats.map((s) => s.entries), [0, 0, 0]);
});

test('an ex-dividend reference is not read as a loss', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 5, (_, n) => (n < 2 ? flat : n === 2 ? { close: 80, reference: 80 } : { close: 80 }));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }]);
  const [record] = runOutcomes({ dataDir, now: () => evening(day(5)) }).document.records;
  assert.deepEqual([record.horizons[0].return, record.barrier.state], [0, 'pending']);
  assert.match(record.notes.join(), /price_basis_rebased/u);
});

test('a day without stored prices is a gap from there on, not a re-base', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 20, (_, n) => (n >= 3 ? { close: 130 } : flat));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }]);
  fs.rmSync(path.join(dataDir, dailyPath('prices', 'TWSE', day(3))));
  const { document } = runOutcomes({ dataDir, now: () => evening(day(20)) });
  assert.deepEqual([document.records[0].barrier.state, document.records[0].barrier.date], ['data_gap', day(3)]);
  assert.deepEqual(document.records[0].horizons.map((h) => h.state), ['data_gap', 'data_gap', 'pending']);
  assert.match(document.gaps[0].reason, /prices_not_stored/u);
});

test('CLI: runs on an empty data dir, rejects arguments, never overwrites an unreadable ledger', async () => {
  const { dataDir, env } = tempDataDir();
  const out: string[] = [];
  const err: string[] = [];
  const io = { env, now: () => evening(ENTRY), stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
  assert.equal(await runDeskCli(['outcomes', '--date', ENTRY], io), 2);
  assert.equal(await runDeskCli(['outcomes'], io), 0);
  assert.match(out.join('\n'), /outcomes: 0 entries/u);
  assert.equal(read<{ records: unknown[] }>(dataDir, 'outcomes/outcomes.json').records.length, 0);
  writeDeskFile(dataDir, 'outcomes/ledger.json', '{broken');
  assert.equal(await runDeskCli(['outcomes'], io), 1);
  assert.match(err.join('\n'), /desk_outcomes_ledger_unreadable/u);
  assert.equal(fs.readFileSync(path.join(dataDir, 'outcomes/ledger.json'), 'utf8'), '{broken');
});

test('a same-day double touch is indeterminate end to end and gives no sample', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 20, (_, n) => (n === 3 ? { open: 100, high: 125, low: 80, close: 100 } : flat));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }]);
  const { document, markdown } = runOutcomes({ dataDir, now: () => evening(day(20)) });
  assert.deepEqual(document.records[0].barrier, { state: 'indeterminate', date: day(3), day: 3, observed: 'range' });
  const all = document.stats.find((s) => s.group === 'all')!;
  assert.deepEqual([all.indeterminate, all.success, all.failure, all.sampleSize, all.winRate], [1, 0, 0, 0, null]);
  assert.match(markdown, /不確定（同日雙觸）/u);
});

test('an exit and a re-entry are two entries; an entry without a trigger counts only in all', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 25, (symbol, n) => (symbol === '2330' && n >= 10 ? { close: 125 } : flat));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }, { symbol: '2317', trigger: null }]);
  storeReport(dataDir, day(1), [{ symbol: '2317', trigger: null, since: ENTRY }]); // 2330 exits
  storeReport(dataDir, day(2), [{ symbol: '2330', trigger: 'volume_breakout' }, { symbol: '2317', trigger: null, since: ENTRY }]);
  const { document } = runOutcomes({ dataDir, now: () => evening(day(25)) });
  assert.deepEqual(document.records.map((r) => [r.symbol, r.entryDate, r.launchTrigger?.type ?? null, r.barrier.state]), [
    ['2330', ENTRY, 'limit_up', 'success'],
    ['2317', ENTRY, null, 'not_hit'],
    ['2330', day(2), 'volume_breakout', 'success'],
  ]);
  assert.deepEqual(document.stats.map((s) => [s.group, s.entries, s.sampleSize]), [['limit_up', 1, 1], ['volume_breakout', 1, 1], ['all', 3, 2]]);
});

test('re-running on the same data changes neither the ledger nor the results', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 8, (_, n) => (n >= 4 ? { close: 87 } : flat));
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }, { symbol: '2317', trigger: 'volume_breakout' }]);
  const now = () => evening(day(8));
  const first = runOutcomes({ dataDir, now });
  const ledger = fs.readFileSync(path.join(dataDir, 'outcomes/ledger.json'), 'utf8');
  const second = runOutcomes({ dataDir, now });
  assert.equal(fs.readFileSync(path.join(dataDir, 'outcomes/ledger.json'), 'utf8'), ledger);
  assert.deepEqual(second.document.records, first.document.records);
  assert.deepEqual(second.document.stats, first.document.stats);
});

test('QA: the live cutoff is the next trading session open, across a weekend', () => {
  // 2026-09-04 is a Friday; the next session opens Monday 2026-09-07 09:00 Taipei.
  assert.equal(isLiveList('2026-09-04', '2026-09-06T23:59:00+08:00', calendar), true);
  assert.equal(isLiveList('2026-09-04', '2026-09-07T08:59:59+08:00', calendar), true);
  assert.equal(isLiveList('2026-09-04', '2026-09-07T09:00:00+08:00', calendar), false);
  assert.equal(isLiveList('2026-09-04', '2026-09-07T01:00:00Z', calendar), false); // 09:00 Taipei in UTC
});

test('QA: later lists never rewrite what an entry was listed with', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 5, () => flat);
  storeReport(dataDir, ENTRY, [{ symbol: '2317' }, { symbol: '2330', trigger: 'limit_up' }]);
  // The stay continues on day 1 with another trigger and rank: the entry keeps its own.
  storeReport(dataDir, day(1), [{ symbol: '2330', trigger: 'volume_breakout', since: ENTRY }]);
  const { document } = runOutcomes({ dataDir, now: () => evening(day(5)) });
  const record = document.records.find((r) => r.symbol === '2330')!;
  assert.deepEqual([record.entryDate, record.rank, record.launchTrigger], [ENTRY, 2, { type: 'limit_up', date: ENTRY }]);
  assert.equal(document.records.length, 2);
});

test('QA: a hindsight re-run of a day with no new entries adds nothing to the win rates', () => {
  const { dataDir } = tempDataDir();
  storePrices(dataDir, 20, (_, n) => (n >= 2 ? { close: 125 } : flat));
  const now = () => evening(day(20));
  // The live list held only a stay from before, so it recorded no entry.
  storeReport(dataDir, ENTRY, [{ symbol: '2317', since: calendar.previousTradingDay(ENTRY) }]);
  assert.equal(runOutcomes({ dataDir, now }).document.records.length, 0);
  storeReport(dataDir, ENTRY, [{ symbol: '2330' }], new Date(`${day(3)}T21:40:00+08:00`));
  const { document } = runOutcomes({ dataDir, now });
  assert.deepEqual(document.records.map((r) => [r.symbol, r.backfilled, r.barrier.state]), [['2330', true, 'success']]);
  assert.deepEqual(document.stats.map((s) => [s.entries, s.sampleSize, s.winRate]), [[0, 0, null], [0, 0, null], [0, 0, null]]);
});
