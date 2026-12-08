/** The valuation run over stored documents: lists, null reasons, source rows, gaps and the CLI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { dailyPath, writeMarketDoc } from '../core/market/store.ts';
import type { DailyDataset, MarketDoc } from '../core/market/types.ts';
import { addCalendarMonths } from '../core/time.ts';
import type { MarketBoard } from '../core/types.ts';
import { ESTIMATES_PATH, runValuation } from './run.ts';

const AS_OF = '2026-12-07';
const now = () => new Date('2026-12-07T14:00:00Z');

function tempDataDir(): DeskDataDir {
  return ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-valuation-'))), 'desk') } });
}

function doc(dataset: DailyDataset, board: MarketBoard, date: string, rows: unknown[]): MarketDoc {
  return {
    kind: 'desk-market-data', schemaVersion: 1, policyVersion: 'test', tradingDate: date, generatedAt: `${date}T20:00:00+08:00`, inputDates: {},
    dataset, board, period: date, status: 'complete', provider: board === 'TWSE' ? 'twse' : 'tpex', authority: 'official_primary', upstream: null,
    sourceUrl: `https://example.invalid/${dataset}/${board}/${date}`, responseSha256: null, responseBytes: 0, parserVersion: 'test', rowCount: rows.length, rows, attempts: [],
  };
}

const launchedStock = (symbol: string, name: string, board: MarketBoard, top10Eligible = true) => ({
  symbol, name, board, trigger: { type: 'limit_up', date: '2026-12-04' }, triggers: [], breakout: null,
  hold: { name: 'hold', rawValue: null, points: null }, close: null, ma20: null, atr: null, averageTurnoverTwd: null, barCount: 120,
  waits: [], notes: [], reasons: [], flags: top10Eligible ? [] : ['status: disposition until 2026-12-15'],
  status: { disposition: null, suspension: null }, top10Eligible, mentions: [], promotion: null,
});

/**
 * 1111: 60 month-ends, TTM-only, base upside +25% => promoted.
 * 2222: 60 month-ends, base upside +8% => below gate.
 * 3333: 60 month-ends but blank P/E today (trailing EPS <= 0) => momentum-only, non_positive_eps.
 * 4444 (TPEx): only 30 month-ends => momentum-only, insufficient_pe_history.
 * 5555: TTM upside negative but a dated, cited FY2027 estimate => promoted on the source EPS.
 * 6666: TTM EPS doubled vs a year ago (peak / one-off) => momentum-only, trailing_eps_unstable.
 */
function seed(dataDir: DeskDataDir) {
  writeDeskFile(dataDir, `scan/launched/${AS_OF}.json`, JSON.stringify({
    kind: 'desk-launched-scan', tradingDate: AS_OF,
    launched: [launchedStock('1111', '甲', 'TWSE'), launchedStock('2222', '乙', 'TWSE'), launchedStock('3333', '丙', 'TWSE'), launchedStock('4444', '丁', 'TPEx'), launchedStock('5555', '戊', 'TWSE', false), launchedStock('6666', '己', 'TWSE')],
  }));
  // Month-end history: P/E 10..30 cycling, so p50 = 20.
  for (let back = 59; back >= 1; back -= 1) {
    const month = addCalendarMonths('2026-12-01', -back).slice(0, 7);
    const date = `${month}-25`;
    const pe = [10, 15, 20, 25, 30][back % 5];
    writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', date), doc('valuation', 'TWSE', date,
      ['1111', '2222', '3333', '5555', '6666'].map((symbol) => ({ symbol, pe, pb: 1, dividendYieldPct: 1 }))));
    // A mid-month print in the same month must not count as a second observation.
    writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', `${month}-10`), doc('valuation', 'TWSE', `${month}-10`,
      ['1111', '2222', '3333', '5555'].map((symbol) => ({ symbol, pe: 99, pb: 1, dividendYieldPct: 1 }))));
    // A later gap file in the same month (closed day) is not a month-end observation.
    if (back === 59) writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', `${month}-28`), { ...doc('valuation', 'TWSE', `${month}-28`, []), status: 'gap', gap: { reason: 'official_no_data', detail: null, tries: 1, firstSeenAt: 'x' } });
    if (back <= 29) writeMarketDoc(dataDir, dailyPath('valuation', 'TPEx', date), doc('valuation', 'TPEx', date, [{ symbol: '4444', pe, pb: 1, dividendYieldPct: 1 }]));
  }
  // Today: close 100; P/E 16 => TTM EPS 6.25 => base 125 (+25%); P/E 18.5185 => EPS 5.4 => base 108 (+8%).
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', AS_OF), doc('prices', 'TWSE', AS_OF,
    ['1111', '2222', '3333', '5555', '6666'].map((symbol) => ({ symbol, name: symbol, open: 100, high: 100, low: 100, close: 100, volume: 1, turnover: 1, trades: 1, noTrade: false }))));
  writeMarketDoc(dataDir, dailyPath('prices', 'TPEx', AS_OF), doc('prices', 'TPEx', AS_OF,
    [{ symbol: '4444', name: '4444', open: 50, high: 50, low: 50, close: 50, volume: 1, turnover: 1, trades: 1, noTrade: false }]));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', AS_OF), doc('valuation', 'TWSE', AS_OF, [
    { symbol: '1111', pe: 16, pb: 1, dividendYieldPct: 1 },
    { symbol: '2222', pe: 18.5185, pb: 1, dividendYieldPct: 1 },
    { symbol: '3333', pe: null, pb: 1, dividendYieldPct: 1 },
    { symbol: '5555', pe: 40, pb: 1, dividendYieldPct: 1 },
    { symbol: '6666', pe: 5, pb: 1, dividendYieldPct: 1 },
  ]));
  // About a year earlier (2026-12-07 - 12 months = Sunday 2025-12-07 -> Friday 2025-12-05): trailing EPS then.
  // 1111 6.67 -> 6.25 (-6%), 2222 5 -> 5.4 (+8%), 5555 2.5 -> 2.5, 6666 10 -> 20 (+100%), 3333 blank both times.
  const PRIOR = '2025-12-05';
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', PRIOR), doc('prices', 'TWSE', PRIOR,
    ['1111', '2222', '3333', '5555', '6666'].map((symbol) => ({ symbol, name: symbol, open: 100, high: 100, low: 100, close: 100, volume: 1, turnover: 1, trades: 1, noTrade: false }))));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', PRIOR), doc('valuation', 'TWSE', PRIOR, [
    { symbol: '1111', pe: 15, pb: 1, dividendYieldPct: 1 },
    { symbol: '2222', pe: 20, pb: 1, dividendYieldPct: 1 },
    { symbol: '3333', pe: null, pb: 1, dividendYieldPct: 1 },
    { symbol: '5555', pe: 40, pb: 1, dividendYieldPct: 1 },
    { symbol: '6666', pe: 10, pb: 1, dividendYieldPct: 1 },
  ]));
  writeMarketDoc(dataDir, dailyPath('prices', 'TPEx', PRIOR), doc('prices', 'TPEx', PRIOR,
    [{ symbol: '4444', name: '4444', open: 50, high: 50, low: 50, close: 50, volume: 1, turnover: 1, trades: 1, noTrade: false }]));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TPEx', PRIOR), doc('valuation', 'TPEx', PRIOR, [{ symbol: '4444', pe: 12, pb: 1, dividendYieldPct: 1 }]));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TPEx', AS_OF), doc('valuation', 'TPEx', AS_OF, [{ symbol: '4444', pe: 12, pb: 1, dividendYieldPct: 1 }]));
  writeDeskFile(dataDir, ESTIMATES_PATH, JSON.stringify([
    { symbol: '5555', origin: 'broker', publishedDate: '2026-12-01', url: 'https://example.invalid/broker/5555', quote: 'test fixture: 2027 EPS 6~7', period: '2027', basis: 'estimate', eps: { low: 6, high: 7 }, pe: { low: 18, high: 20 } },
    { symbol: '5555', origin: 'broker', publishedDate: '2026-12-02', url: 'https://example.invalid/broker/5555b', quote: 'target 200', period: null, basis: 'estimate', eps: null, pe: null, targetPrice: 200 },
    { symbol: '2222', origin: 'broker', publishedDate: '2026-12-02', url: null, quote: 'no link', period: '2027', basis: 'estimate', eps: 9, pe: null },
    { symbol: 'XX', origin: 'nope' },
  ]));
}

test('launched stocks split into promoted / below gate / momentum-only, every number traced', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const { document, markdown } = runValuation({ dataDir, now });
  assert.equal(document.tradingDate, AS_OF);
  assert.equal(document.gate, 0.15);
  assert.deepEqual(document.promoted.map((item) => [item.symbol, item.valuation!.baseUpside, item.valuation!.eps.origin]), [
    ['5555', 0.3, 'broker'],
    ['1111', 0.25, 'exchange_implied_ttm'],
  ]);
  assert.deepEqual(document.belowGate.map((item) => [item.symbol, item.valuation!.baseUpside]), [['2222', 0.08]]);
  assert.deepEqual(document.momentumOnly.map((item) => [item.symbol, item.nullReason, item.peSampleSize, item.top10Eligible]), [
    ['3333', 'non_positive_eps', 59, false],
    ['4444', 'insufficient_pe_history', 30, false],
    ['6666', 'trailing_eps_unstable', 60, false],
  ]);
  const six = document.momentumOnly.find((item) => item.symbol === '6666')!;
  assert.deepEqual(six.trailingCheck, { priorDate: '2025-12-05', priorEps: 10, change: 1, verdict: 'trailing_eps_unstable' });
  assert.equal(six.valuation, null);
  assert.equal(six.mechanical, null, 'no target is printed from an unstable trailing EPS');
  assert.deepEqual(document.promoted.find((item) => item.symbol === '1111')!.trailingCheck, { priorDate: '2025-12-05', priorEps: 6.6667, change: -0.0625, verdict: 'stable' });
  // Month-end sampling: 59 past month-ends + today's print; the mid-month 99x prints never enter the band.
  const one = document.promoted.find((item) => item.symbol === '1111')!;
  assert.deepEqual(one.valuation!.peBand, { p25: 15, p50: 20, p75: 25, sampleSize: 60 });
  assert.deepEqual(one.valuation!.peBandRange, { from: '2022-01-25', to: AS_OF, sampling: 'month_end' });
  assert.equal(document.momentumOnly[0].peBlankMonths, 1, 'blank P/E months are counted, not zero-filled');
  assert.equal(one.valuation!.eps.basis, 'trailing_four_quarters');
  assert.match(one.valuation!.eps.citation, /TWSE official P\/E 2026-12-07/u);
  // Source estimate used as base case, mechanical row kept, unverified target note kept.
  const five = document.promoted.find((item) => item.symbol === '5555')!;
  assert.equal(five.valuation!.eps.period, '2027');
  assert.equal(five.valuation!.epsDate, '2026-12-01');
  assert.equal(five.top10Eligible, false, 'disposition from the scan still blocks the Top 10');
  assert.ok(five.mechanical);
  assert.deepEqual(five.sourceRows.map((row) => [row.publishedDate, row.usable, row.reason]), [
    ['2026-12-02', false, 'no_eps_basis'],
    ['2026-12-01', true, null],
  ]);
  // Uncited EPS is shown and not used.
  const two = document.belowGate[0];
  assert.equal(two.valuation!.eps.kind, 'mechanical');
  assert.equal(two.sourceRows[0].reason, 'missing_citation');
  assert.deepEqual(document.inputErrors, [`${ESTIMATES_PATH}[3]: invalid symbol, origin, publishedDate, basis, period`]);
  assert.deepEqual(document.peHistory, { sampling: 'month_end', windowMonths: 60, monthEndsStored: 60, from: '2022-01-25', to: AS_OF });
  assert.ok(!document.gaps.some((gap) => gap.dataset === 'valuation/month_end_history'));
  // Markdown names sample sizes, the gate and the missing input.
  assert.match(markdown, /樣本 60 個月/u);
  assert.match(markdown, /基準上檔 \+8\.0%；關卡 \+15\.0%/u);
  assert.match(markdown, /4444 丁（TPEx）：valuation: null — insufficient_pe_history（缺：own month-end P\/E history）；本益比月底樣本 30/u);
  assert.match(markdown, /來源估 投顧摘要 2026-12-01：2027 EPS 6~7 × 本益比 18~20 = 108~140；\*\*採用為基準\*\*/u);
  assert.match(markdown, /機械估 TTM@2026-12-07/u);
  assert.match(markdown, /6666 己（TWSE）：valuation: null — trailing_eps_unstable.*近四季 EPS 較 2025-12-05（10）變動 \+100\.0%/u);
  const json = JSON.parse(fs.readFileSync(path.join(dataDir, 'valuation', `${AS_OF}.json`), 'utf8'));
  assert.equal(json.kind, 'desk-valuation');
  assert.ok(fs.existsSync(path.join(dataDir, 'valuation', `${AS_OF}.md`)));
});

test('missing scan is a clear error; the CLI prints the split', async () => {
  const empty = tempDataDir();
  assert.throws(() => runValuation({ dataDir: empty, now }), /desk_valuation_no_scan/u);

  const dataDir = tempDataDir();
  seed(dataDir);
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDeskCli(['valuation', '--date', AS_OF], { env: { DESK_DATA_DIR: dataDir }, now, stdout: (l) => out.push(l), stderr: (l) => err.push(l) });
  assert.equal(code, 0, err.join('\n'));
  assert.match(out.join('\n'), /promoted 2 \(base upside >= 15%\), below gate 1, momentum-only 3/u);
  assert.equal(await runDeskCli(['valuation', '--bogus'], { env: { DESK_DATA_DIR: dataDir }, now, stdout: () => undefined, stderr: () => undefined }), 2);
  const missing: string[] = [];
  assert.equal(await runDeskCli(['valuation'], { env: { DESK_DATA_DIR: empty }, now, stdout: () => undefined, stderr: (l) => missing.push(l) }), 1);
  assert.match(missing.join('\n'), /run `npm run desk -- launched` first/u);
});

test('a short stored history is reported as a gap with the command that fills it', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  for (const entry of fs.readdirSync(path.join(dataDir, 'market', 'daily', 'valuation', 'TWSE'))) {
    if (entry < '2025') fs.rmSync(path.join(dataDir, 'market', 'daily', 'valuation', 'TWSE', entry), { recursive: true });
  }
  const { document } = runValuation({ dataDir, now });
  const gap = document.gaps.find((item) => item.dataset === 'valuation/month_end_history');
  assert.ok(gap);
  assert.match(gap.reason, /only 30 month-ends stored .* --month-end --datasets valuation/u);
  assert.equal(document.promoted.length, 0);
  assert.ok(document.momentumOnly.every((item) => ['insufficient_pe_history', 'non_positive_eps', 'trailing_eps_unstable'].includes(item.nullReason!)));
});

test('the prior print skips a newer closed day, gap file or incomplete valuation in the window', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  const closed = (dataset: DailyDataset, board: MarketBoard, date: string, status: 'no_session' | 'gap'): MarketDoc =>
    ({ ...doc(dataset, board, date, []), status, gap: { reason: status === 'no_session' ? 'typhoon_closure' : 'official_no_data', detail: null, tries: 1, firstSeenAt: 'x' } });
  // Newer than the complete 2025-12-05 print, all inside the 10-day window before 2025-12-07.
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', '2025-12-07'), closed('prices', 'TWSE', '2025-12-07', 'no_session'));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', '2025-12-07'), closed('valuation', 'TWSE', '2025-12-07', 'no_session'));
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', '2025-12-06'), doc('prices', 'TWSE', '2025-12-06',
    ['1111', '6666'].map((symbol) => ({ symbol, name: symbol, open: 1, high: 1, low: 1, close: 1, volume: 1, turnover: 1, trades: 1, noTrade: false }))));
  writeMarketDoc(dataDir, dailyPath('valuation', 'TWSE', '2025-12-06'), closed('valuation', 'TWSE', '2025-12-06', 'gap'));
  writeMarketDoc(dataDir, dailyPath('prices', 'TPEx', '2025-12-07'), closed('prices', 'TPEx', '2025-12-07', 'gap'));
  const { document } = runValuation({ dataDir, now });
  assert.equal(document.gaps.some((item) => item.dataset.startsWith('prior_print/')), false);
  assert.deepEqual(document.promoted.find((item) => item.symbol === '1111')!.trailingCheck, { priorDate: '2025-12-05', priorEps: 6.6667, change: -0.0625, verdict: 'stable' });
  assert.equal(document.momentumOnly.find((item) => item.symbol === '6666')!.nullReason, 'trailing_eps_unstable');
  assert.equal(document.momentumOnly.find((item) => item.symbol === '4444')!.trailingCheck?.priorDate, '2025-12-05');
});

test('no complete prior print inside the window is a board gap, not a guess', () => {
  const dataDir = tempDataDir();
  seed(dataDir);
  fs.rmSync(path.join(dataDir, 'market', 'daily', 'valuation', 'TWSE', '2025', '2025-12-05.json'));
  const { document } = runValuation({ dataDir, now });
  assert.ok(document.gaps.some((item) => item.dataset === 'prior_print/TWSE'));
  assert.equal(document.gaps.some((item) => item.dataset === 'prior_print/TPEx'), false);
});
