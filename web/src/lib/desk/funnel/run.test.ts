/** `desk run` orchestration: step order, files under DESK_DATA_DIR, snapshot chaining, re-runs, failures, CLI arguments. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseRunArgs, runDeskCli } from '../cli/index.ts';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import type { IngestReport } from '../core/market/ingest.ts';
import { DESK_POLICY_VERSION } from '../core/policy.ts';
import type { DeskReport, DeskSnapshot } from '../core/types.ts';
import { cheapDoc, documents, exposureDoc, PREV, type Spec } from './fixtures.test-fixture.ts';
import { runDailyReport, type DailySteps } from './run.ts';

const DAY1 = PREV; // Friday
const DAY2 = '2026-12-07'; // Monday
const atDay2 = () => new Date('2026-12-07T13:40:00Z'); // 21:40 Taipei

function tempDataDir(): { dataDir: DeskDataDir; env: Record<string, string> } {
  const env = { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-run-'))), 'desk') };
  return { dataDir: ensureDeskDataDir({ env }), env };
}

const emptyIngest = (): IngestReport => ({
  kind: 'desk-market-ingest-run', startedAt: '', finishedAt: '', window: { start: DAY2, end: DAY2, tradingDays: 1, closedDatesKnown: false },
  requests: 0, stopped: null, counts: {}, gaps: [], notes: [],
}) as unknown as IngestReport;

/** Steps that serve fixed documents per day and record the call order. */
function fakeSteps(byDay: Record<string, Spec[]>, calls: string[] = [], overrides: Partial<DailySteps> = {}): Partial<DailySteps> {
  const docs = (date: string) => documents(byDay[date] ?? [], { date });
  return {
    ingest: async () => (calls.push('ingest'), emptyIngest()),
    market: async ({ date, offline }) => (calls.push(`market${offline ? ':offline' : ''}`), { document: exposureDoc('normal', date) }),
    launched: ({ date }) => (calls.push('launched'), { document: docs(date).launched }),
    valuation: ({ date }) => (calls.push('valuation'), { document: docs(date).valuation }),
    timing: ({ date }) => (calls.push('timing'), { document: docs(date).timing }),
    cheapValue: ({ date }) => (calls.push('cheapValue'), { document: cheapDoc(date) }),
    ...overrides,
  };
}

const read = <T>(file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

test('runs the steps in funnel order and writes report.json, report.md and snapshot.json for the trading day', async () => {
  const { dataDir } = tempDataDir();
  const calls: string[] = [];
  const result = await runDailyReport({
    dataDir, now: atDay2,
    syncSources: async () => (calls.push('sources'), []),
    steps: fakeSteps({ [DAY2]: [{ symbol: '2330', upside: 0.2, score: 80 }, { symbol: '2317', upside: null }] }, calls),
  });
  assert.deepEqual(calls, ['ingest', 'sources', 'market', 'launched', 'valuation', 'timing', 'cheapValue']);
  assert.equal(result.reportPath, path.join(dataDir, 'reports', DAY2, 'report.json'));
  for (const file of [result.reportPath, result.markdownPath, result.snapshotPath]) assert.ok(fs.existsSync(file), file);
  const report = read<DeskReport>(result.reportPath);
  assert.equal(report.tradingDate, DAY2);
  assert.equal(report.policyVersion, DESK_POLICY_VERSION);
  assert.equal(report.inputDates.timing, DAY2);
  assert.deepEqual(report.top10.map((entry) => entry.symbol), ['2330']);
  assert.deepEqual(report.momentumOnly.map((entry) => entry.symbol), ['2317']);
  assert.deepEqual(report.sourceHealth.map((line) => [line.source, line.ok]), [['telegram', false], ['investanchors', false], ['podcast', false], ['threads', false], ['ptt', false]]);
  const markdown = fs.readFileSync(result.markdownPath, 'utf8');
  for (const heading of ['## 大盤判斷', '## Top 10', '## 觀察名單', '## 純動能候補', '## 便宜價值', '## 來源健康', '## 漏斗']) assert.ok(markdown.includes(heading), heading);
});

test('offline skips ingest and tells the market step not to fetch', async () => {
  const { dataDir } = tempDataDir();
  const calls: string[] = [];
  await runDailyReport({ dataDir, now: atDay2, offline: true, steps: fakeSteps({}, calls) });
  assert.deepEqual(calls, ['market:offline', 'launched', 'valuation', 'timing', 'cheapValue']);
});

test('snapshots chain across trading days; a re-run of the same day gives the same answer', async () => {
  const { dataDir } = tempDataDir();
  const byDay = {
    [DAY1]: [{ symbol: '2330', upside: 0.2, score: 80 }, { symbol: '2454', upside: 0.3, score: 70 }],
    [DAY2]: [{ symbol: '2330', upside: 0.2, score: 80 }, { symbol: '2454', upside: 0.1 }, { symbol: '3008', upside: 0.4, score: 60 }],
  };
  await runDailyReport({ dataDir, now: atDay2, date: DAY1, offline: true, steps: fakeSteps(byDay) });
  const first = await runDailyReport({ dataDir, now: atDay2, offline: true, steps: fakeSteps(byDay) });
  assert.equal(first.snapshot.previousDate, DAY1);
  assert.deepEqual(first.snapshot.members.map((member) => [member.symbol, member.since]), [['2330', DAY1], ['3008', DAY2]]);
  assert.deepEqual(first.snapshot.entered.map((member) => member.symbol), ['3008']);
  assert.deepEqual(first.snapshot.exited.map((member) => [member.symbol, member.failedGate, member.exitedOn]), [['2454', 'valuation_gate', DAY2]]);

  const again = await runDailyReport({ dataDir, now: atDay2, offline: true, steps: fakeSteps(byDay) });
  assert.deepEqual(again.snapshot.members, first.snapshot.members);
  assert.deepEqual(again.snapshot.exited, first.snapshot.exited);
  assert.equal(read<DeskSnapshot>(again.snapshotPath).previousDate, DAY1, 'compares with the day before, not with itself');
});

test('a failed funnel step writes no report; a failed market or cheap-value step is a gap', async () => {
  const { dataDir } = tempDataDir();
  await assert.rejects(
    runDailyReport({ dataDir, now: atDay2, offline: true, steps: fakeSteps({}, [], { valuation: () => { throw new Error('prices missing'); } }) }),
    /desk_run_step_failed: valuation: prices missing \(no report written\)/u,
  );
  assert.ok(!fs.existsSync(path.join(dataDir, 'reports')));

  const result = await runDailyReport({
    dataDir, now: atDay2,
    steps: fakeSteps({ [DAY2]: [{ symbol: '2330', upside: 0.2 }] }, [], {
      ingest: async () => { throw new Error('network down'); },
      market: async () => { throw new Error('index missing'); },
      cheapValue: () => { throw new Error('revenue missing'); },
    }),
  });
  assert.equal(result.report.exposure.level, 'unknown');
  assert.deepEqual(result.report.top10.map((entry) => entry.symbol), ['2330']);
  const gaps = result.report.gaps.map((gap) => gap.dataset);
  for (const name of ['step/ingest', 'step/market', 'step/cheap-value']) assert.ok(gaps.includes(name), name);
});

test('non-trading days and days not yet closed are refused before any step runs', async () => {
  const { dataDir } = tempDataDir();
  const calls: string[] = [];
  await assert.rejects(runDailyReport({ dataDir, now: atDay2, date: '2026-12-06', offline: true, steps: fakeSteps({}, calls) }), /desk_run_not_a_trading_day: 2026-12-06/u);
  await assert.rejects(runDailyReport({ dataDir, now: atDay2, date: '2026-12-08', offline: true, steps: fakeSteps({}, calls) }), /desk_run_date_not_closed/u);
  assert.deepEqual(calls, []);
});

test('stored source health is read per connector', async () => {
  const { dataDir } = tempDataDir();
  writeDeskFile(dataDir, 'sources/telegram/health.json', JSON.stringify([{ source: 'telegram:Gooaye', ok: true, checkedAt: `${DAY2}T21:00:00+08:00`, detail: '12 posts' }]));
  writeDeskFile(dataDir, 'sources/podcast/health.json', '{not json');
  const { report } = await runDailyReport({ dataDir, now: atDay2, offline: true, steps: fakeSteps({}) });
  assert.deepEqual(report.sourceHealth.map((line) => [line.source, line.ok, line.stale]), [
    ['telegram:Gooaye', true, false],
    ['investanchors', false, true],
    ['podcast', false, true],
    ['threads', false, true],
    ['ptt', false, true],
  ]);
  assert.match(report.sourceHealth[2].detail, /not valid JSON/u);
});

test('run arguments: date, offline, sources; bad combinations are usage errors', () => {
  assert.deepEqual(parseRunArgs([]), { offline: false, sources: [] });
  assert.deepEqual(parseRunArgs(['--date', DAY2, '--offline']), { date: DAY2, offline: true, sources: [] });
  assert.deepEqual(parseRunArgs(['--sources', 'all']), { offline: false, sources: ['telegram', 'investanchors', 'podcast', 'threads'] });
  assert.deepEqual(parseRunArgs(['--sources', 'telegram']), { offline: false, sources: ['telegram'] });
  assert.match(parseRunArgs(['--sources', 'ptt']) as string, /unknown source "ptt"/u);
  assert.match(parseRunArgs(['--offline', '--sources', 'telegram']) as string, /cannot be combined/u);
  assert.match(parseRunArgs(['--date', '2026-13-01']) as string, /^Usage/u);
  assert.match(parseRunArgs(['--bogus']) as string, /^Usage/u);
});

test('CLI: usage errors exit 2; an empty data dir fails cleanly with exit 1 and writes no report', async () => {
  const { env, dataDir } = tempDataDir();
  const out: string[] = [];
  const err: string[] = [];
  const io = { env, now: atDay2, stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
  assert.equal(await runDeskCli(['run', '--nope'], io), 2);
  assert.match(err.join('\n'), /Usage: npm run desk -- run/u);
  err.length = 0;
  assert.equal(await runDeskCli(['run', '--offline'], io), 1);
  assert.match(err.join('\n'), /desk run: desk_run_step_failed: launched: desk_launched_missing_data/u);
  assert.ok(!fs.existsSync(path.join(dataDir, 'reports')));
});

test('outcome tracking runs after the report is on disk; its failure is logged and keeps the report', async () => {
  const { dataDir } = tempDataDir();
  const lines: string[] = [];
  let reportSeen = false;
  const ok = await runDailyReport({
    dataDir, now: atDay2, offline: true, log: (line) => lines.push(line),
    steps: fakeSteps({ [DAY2]: [{ symbol: '2330', upside: 0.2, score: 80 }] }, [], {
      outcomes: () => ((reportSeen = fs.existsSync(path.join(dataDir, 'reports', DAY2, 'report.json'))), { document: { records: [1] } }),
    }),
  });
  assert.ok(reportSeen, 'report written before outcomes');
  assert.ok(lines.some((line) => /step outcomes: tracking 1 Top 10 entries/u.test(line)));
  const failed = await runDailyReport({
    dataDir, now: atDay2, offline: true, log: (line) => lines.push(line),
    steps: fakeSteps({ [DAY2]: [{ symbol: '2330', upside: 0.2, score: 80 }] }, [], { outcomes: () => { throw new Error('boom'); } }),
  });
  assert.ok(fs.existsSync(failed.reportPath));
  assert.equal(failed.reportPath, ok.reportPath);
  assert.ok(lines.some((line) => /step outcomes: FAILED \(boom\)/u.test(line)));
});
