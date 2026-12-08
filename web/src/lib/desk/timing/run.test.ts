/** The timing run over stored documents: only valuation passers are scored and ordered; gaps, history floor, plan and CLI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { createTradingCalendar } from '../core/calendar.ts';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { dailyPath, monthlyPath, writeMarketDoc } from '../core/market/store.ts';
import type { MarketDataset, MarketDoc } from '../core/market/types.ts';
import type { MarketBoard } from '../core/types.ts';
import { runTiming } from './run.ts';

const AS_OF = '2026-12-07';
const now = () => new Date('2026-12-07T14:00:00Z');
const SESSIONS = createTradingCalendar().lastTradingDays(AS_OF, 262);

function tempDataDir(): DeskDataDir {
  return ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-timing-'))), 'desk') } });
}

function doc(dataset: MarketDataset, board: MarketBoard, period: string, rows: unknown[]): MarketDoc {
  return {
    kind: 'desk-market-data', schemaVersion: 1, policyVersion: 'test', tradingDate: AS_OF, generatedAt: `${AS_OF}T20:00:00+08:00`, inputDates: {},
    dataset, board, period, status: 'complete', provider: board === 'TWSE' ? 'twse' : 'tpex', authority: 'official_primary', upstream: null,
    sourceUrl: null, responseSha256: null, responseBytes: 0, parserVersion: 'test', rowCount: rows.length, rows, coversThrough: AS_OF, attempts: [],
  };
}

/** Uptrend with a shallow dip every 10 sessions; `strength` scales the slope. */
const closeAt = (i: number, strength: number) => Math.round((100 + i * 0.5 * strength - (i % 10 >= 7 ? (i % 10 - 6) * 0.8 : 0)) * 100) / 100;

const valued = (symbol: string, board: MarketBoard, baseUpside: number | null, overrides: Record<string, unknown> = {}) => ({
  symbol, name: `測試${symbol}`, board, stage: baseUpside === null ? 'momentum_only' : baseUpside >= 0.15 ? 'promoted' : 'below_gate',
  launchTrigger: { type: 'limit_up', date: '2026-12-04' }, top10Eligible: baseUpside !== null, flags: [],
  valuation: baseUpside === null ? null : { baseUpside, passesGate: baseUpside >= 0.15 }, ...overrides,
});

/**
 * TWSE 1111: 262 bars, chips complete (net buyers, margin falling), base +20%.
 * TWSE 2222: 262 bars, steeper trend, no institutional rows => chips gaps, base +30%.
 * TWSE 3333: 200 bars only => insufficient_history.
 * TWSE 5555: the strongest chart but base +8% => below the gate, never scored.
 * TWSE 6666: valuation null => momentum-only, never scored.
 * TWSE 7777: passes valuation but is under disposition => scored, not ordered.
 * TPEx 4444: 262 bars, no TPEx institutional or margin documents => all chips gaps.
 */
function seed(dataDir: DeskDataDir) {
  writeDeskFile(dataDir, `valuation/${AS_OF}.json`, JSON.stringify({
    kind: 'desk-valuation', tradingDate: AS_OF,
    promoted: [valued('2222', 'TWSE', 0.3), valued('1111', 'TWSE', 0.2), valued('3333', 'TWSE', 0.2), valued('4444', 'TPEx', 0.18), valued('7777', 'TWSE', 0.4, { top10Eligible: false })],
    belowGate: [valued('5555', 'TWSE', 0.08)],
    momentumOnly: [valued('6666', 'TWSE', null)],
  }));
  const strength: Record<string, number> = { '1111': 1, '2222': 1.5, '3333': 1, '5555': 3, '6666': 3, '7777': 1, '4444': 1 };
  SESSIONS.forEach((date, i) => {
    for (const board of ['TWSE', 'TPEx'] as const) {
      const symbols = board === 'TWSE' ? ['1111', '2222', '5555', '6666', '7777', ...(i >= 62 ? ['3333'] : [])] : ['4444'];
      const prices = symbols.map((symbol) => {
        const close = closeAt(i, strength[symbol]);
        return { symbol, name: `測試${symbol}`, open: close, high: close + 1, low: close - 1, close, volume: i === SESSIONS.length - 1 ? 3_000_000 : 1_000_000, turnover: close * 1_000_000, trades: 100, noTrade: false };
      });
      writeMarketDoc(dataDir, dailyPath('prices', board, date), doc('prices', board, date, prices));
      writeMarketDoc(dataDir, dailyPath('limits', board, date), doc('limits', board, date, []));
      if (board === 'TWSE' && i >= SESSIONS.length - 21) {
        writeMarketDoc(dataDir, dailyPath('institutional', board, date), doc('institutional', board, date,
          ['1111', '5555', '7777'].map((symbol) => ({ symbol, foreignNet: 50_000, trustNet: 10_000, dealerNet: 0, totalNet: 60_000 }))));
        writeMarketDoc(dataDir, dailyPath('margin', board, date), doc('margin', board, date,
          ['1111', '2222', '5555', '7777'].map((symbol) => ({ symbol, marginBalance: 2_000 - (i - (SESSIONS.length - 21)) * 10 }))));
      }
    }
  });
  const months = [...new Set(SESSIONS.map((date) => date.slice(0, 7)))];
  for (const month of months) {
    for (const [board, level] of [['TWSE', 20_000], ['TPEx', 250]] as const) {
      const rows = SESSIONS.filter((date) => date.startsWith(month)).map((date) => ({ date, open: level, high: level, low: level, close: level }));
      writeMarketDoc(dataDir, monthlyPath('index', board, month), doc('index', board, month, rows));
    }
  }
}

test('orders only stocks that passed valuation; failed ones are never scored or ordered', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const { document, markdown } = runTiming({ dataDir, now });
  assert.equal(document.tradingDate, AS_OF);
  assert.equal(document.kind, 'desk-timing');
  const ordered = document.ordered.map((item) => item.symbol);
  assert.ok(!ordered.includes('5555') && !ordered.includes('6666'));
  assert.deepEqual(document.notScored.map((item) => [item.symbol, item.reason]), [['5555', 'below_valuation_gate'], ['6666', 'valuation_null']]);
  assert.deepEqual(document.notOrdered.map((item) => [item.symbol, item.notOrderedReason]), [['3333', 'insufficient_history'], ['7777', 'not_top10_eligible']]);
  assert.deepEqual(new Set(ordered), new Set(['1111', '2222', '4444']));
  document.ordered.forEach((item, i) => assert.equal(item.rank, i + 1));
  for (let i = 1; i < document.ordered.length; i += 1) assert.ok(document.ordered[i - 1].timing.score! >= document.ordered[i].timing.score!);
  assert.match(markdown, /只用來排序已通過估值關卡/u);
  assert.match(markdown, /5555 測試5555：未過估值關卡（基準上檔 \+8\.0%）/u);
});

test('complete chips score in full; missing chips are gaps and their weight is not redistributed', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const { document } = runTiming({ dataDir, now });
  const find = (symbol: string) => [...document.ordered, ...document.notOrdered].find((item) => item.symbol === symbol)!;

  const full = find('1111').timing;
  assert.equal(full.chipsComplete, true);
  assert.equal(full.chipsScore, 30);
  assert.equal(full.components.find((item) => item.name === 'foreign_net_5d')!.rawValue, 250_000);
  assert.equal(full.components.find((item) => item.name === 'trust_net_20d')!.rawValue, 200_000);
  assert.equal(full.components.find((item) => item.name === 'margin_change_20d')!.rawValue, -0.1);
  assert.equal(full.components.filter((item) => item.group === 'technical').length, 10);

  const noFlows = find('2222').timing;
  assert.equal(noFlows.chipsComplete, false);
  assert.equal(noFlows.components.filter((item) => item.group === 'chips' && item.points === null).length, 4, 'flows are gaps, margin present');
  assert.equal(noFlows.components.find((item) => item.name === 'margin_change_20d')!.points, 10);
  assert.equal(noFlows.maxAvailable, 80);
  assert.match(noFlows.components.find((item) => item.name === 'foreign_net_20d')!.gap!.reason, /no foreignNet for the stock in any of the last 20 sessions/u);
  assert.equal(noFlows.score, noFlows.technicalScore! + 10);

  const tpex = find('4444').timing;
  assert.equal(tpex.chipsScore, 0);
  assert.equal(tpex.maxAvailable, 70);
  assert.equal(tpex.score, tpex.technicalScore);
  assert.match(tpex.components.find((item) => item.name === 'foreign_net_5d')!.gap!.reason, /institutional\/TPEx not stored/u);
  assert.ok(document.gaps.some((gap) => gap.dataset === 'institutional/TPEx'));
  assert.equal(document.counts.chips_incomplete, 2);
});

test('every ordered stock carries a research-reference entry zone and an ATR(14) stop', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const { document, markdown } = runTiming({ dataDir, now });
  for (const item of document.ordered) {
    const plan = item.timing.plan!;
    assert.equal(plan.basis, 'research_reference');
    assert.equal(plan.stop.atrDays, 14);
    assert.ok(plan.stop.atr > 0);
    assert.ok(plan.stop.price < plan.entryZone.low && plan.entryZone.low <= plan.entryZone.high);
    assert.equal(plan.entryZone.high, item.timing.close);
  }
  assert.match(markdown, /參考進場區 .+；ATR\(14\) .+；停損參考 .+研究參考，非交易指示/u);
  const short = document.notOrdered.find((item) => item.symbol === '3333')!.timing;
  assert.equal(short.state, 'insufficient_history');
  assert.equal(short.barCount, 200);
  assert.equal(short.score, null);
  assert.equal(short.plan, null);
});

test('writes timing/<date>.{json,md}; CLI prints the order and rejects bad args', async () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDeskCli(['timing', '--date', AS_OF], { env: { DESK_DATA_DIR: dataDir }, now, stdout: (l) => out.push(l), stderr: (l) => err.push(l) });
  assert.equal(code, 0, err.join('\n'));
  assert.match(out.join('\n'), /timing 2026-12-07: passed valuation 5, ordered 3, not ordered 2, chips gaps 2; not scored 2/u);
  assert.match(out.join('\n'), /\(research reference\)/u);
  assert.ok(fs.existsSync(path.join(dataDir, 'timing', `${AS_OF}.json`)));
  assert.ok(fs.existsSync(path.join(dataDir, 'timing', `${AS_OF}.md`)));
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'timing', `${AS_OF}.json`), 'utf8'));
  assert.match(stored.policyVersion, /^desk-policy-v/u);
  assert.equal(stored.inputDates.valuation, AS_OF);

  assert.equal(await runDeskCli(['timing', '--bogus'], { env: { DESK_DATA_DIR: dataDir }, now, stdout: () => undefined, stderr: () => undefined }), 2);
  const empty = tempDataDir();
  const missing: string[] = [];
  assert.equal(await runDeskCli(['timing'], { env: { DESK_DATA_DIR: empty }, now, stdout: () => undefined, stderr: (l) => missing.push(l) }), 1);
  assert.match(missing.join('\n'), /run `npm run desk -- valuation` first/u);
});
