import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DeskDataDir } from '../core/data-dir.ts';
import { debateStatus, latestDebateBySymbol } from '../debate/record.ts';
import { REPORT_ROOT as FUNNEL_REPORT_ROOT } from '../funnel/run.ts';
import { FIXTURE_DATE, FIXTURE_PREVIOUS_DATE, writeDeskFixture } from './fixtures.test-fixture.ts';
import { loadDeskPage, REPORT_ROOT } from './load.ts';
import { mentionFeed, mentionsBySource, parseTab, percent, sumUsage } from './view.ts';

function tempDir(): DeskDataDir {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'desk-page-')) as DeskDataDir;
}

test('page reads the same report directory the daily run writes', () => {
  assert.equal(REPORT_ROOT, FUNNEL_REPORT_ROOT);
});

test('latest report by default, older report on request', () => {
  const dir = tempDir();
  writeDeskFixture(dir);
  const latest = loadDeskPage({ resolveDataDir: () => dir });
  assert.equal(latest.dataDirError, null);
  assert.deepEqual(latest.dates, [FIXTURE_DATE, FIXTURE_PREVIOUS_DATE]);
  assert.equal(latest.date, FIXTURE_DATE);
  assert.equal(latest.report?.top10.length, 3);
  assert.equal(latest.debates.length, 1);

  const older = loadDeskPage({ resolveDataDir: () => dir, date: FIXTURE_PREVIOUS_DATE });
  assert.equal(older.date, FIXTURE_PREVIOUS_DATE);
  assert.equal(older.report?.inputs.cheapValue, null);
});

test('unknown or malformed dates are a named gap, not another report', () => {
  const dir = tempDir();
  writeDeskFixture(dir);
  for (const date of ['2026-01-01', '../../etc', 'latest']) {
    const data = loadDeskPage({ resolveDataDir: () => dir, date });
    assert.equal(data.report, null, date);
    assert.match(data.reportError ?? '', /沒有 .* 的日報/u);
  }
});

test('empty data dir, missing data dir and refused data dir are gaps', () => {
  const dir = tempDir();
  assert.match(loadDeskPage({ resolveDataDir: () => dir }).reportError ?? '', /尚無日報/u);
  assert.match(loadDeskPage({ resolveDataDir: () => path.join(dir, 'missing') as DeskDataDir }).dataDirError ?? '', /不存在/u);
  const refused = loadDeskPage({ resolveDataDir: () => { throw new Error('desk_data_dir_inside_git_worktree: nope'); } });
  assert.match(refused.dataDirError ?? '', /inside_git_worktree/u);
  assert.equal(refused.report, null);
});

test('unreadable report and debate files are reported', () => {
  const dir = tempDir();
  writeDeskFixture(dir);
  fs.writeFileSync(path.join(dir, 'reports', FIXTURE_DATE, 'report.json'), '{broken');
  fs.writeFileSync(path.join(dir, 'debates', 'bad.json'), '{"kind":"other"}');
  const data = loadDeskPage({ resolveDataDir: () => dir });
  assert.equal(data.report, null);
  assert.match(data.reportError ?? '', /無法讀取/u);
  assert.deepEqual(data.debateErrors, ['debates/bad.json 不是辯論紀錄']);
});

test('the loader never writes into the data dir', () => {
  const dir = tempDir();
  writeDeskFixture(dir);
  const list = (root: string): string[] => fs.readdirSync(root, { recursive: true }).map(String).sort();
  const before = list(dir);
  loadDeskPage({ resolveDataDir: () => dir });
  loadDeskPage({ resolveDataDir: () => dir, date: FIXTURE_PREVIOUS_DATE });
  assert.deepEqual(list(dir), before);
});

test('debate status: current, inputs changed, never debated', () => {
  const dir = tempDir();
  writeDeskFixture(dir);
  const data = loadDeskPage({ resolveDataDir: () => dir });
  const latest = latestDebateBySymbol(data.debates);
  const [first, second, third] = data.report!.top10;
  assert.equal(debateStatus(first, latest).state, 'current');
  assert.equal(debateStatus(second, latest).state, 'inputs_changed');
  assert.equal(debateStatus(third, latest).state, 'none');
  // Any change to a debated input flips the flag.
  assert.equal(debateStatus({ ...first, stop: { price: 90, atr: 3.4 } }, latest).state, 'inputs_changed');
  // Rank and wording are not inputs.
  assert.equal(debateStatus({ ...first, rank: 5, reasons: [] }, latest).state, 'current');
});

test('view helpers: tabs, formats, mention feed, usage totals', () => {
  assert.equal(parseTab(undefined), 'market');
  assert.equal(parseTab('debate'), 'debate');
  assert.equal(parseTab('nope'), 'market');
  assert.equal(percent(0.26), '+26.0%');
  assert.equal(percent(null), null);
  assert.equal(percent(Number.NaN), null);

  const dir = tempDir();
  writeDeskFixture(dir);
  const report = loadDeskPage({ resolveDataDir: () => dir }).report!;
  const feed = mentionFeed(report);
  assert.equal(feed.length, 5, 'a launched stock waiting on a forward EPS is on the momentum list too: its mention counts once');
  assert.equal(feed[0].symbol, '9921');
  assert.deepEqual(mentionsBySource(feed)[0], { source: 'telegram:Gooaye', count: 2, symbols: 2, latest: '2026-12-07' });

  assert.deepEqual(
    sumUsage([
      { model: 'm', cli: 'claude', requests: 1, inputTokens: 10, outputTokens: 1 },
      { model: 'm', cli: 'claude', requests: 2, inputTokens: 5, outputTokens: 2 },
      { model: 'c', cli: 'codex', requests: 1, inputTokens: null, outputTokens: 1 },
      { model: 'c', cli: 'codex', requests: 1, inputTokens: 3, outputTokens: 1 },
    ]),
    [
      { model: 'm', cli: 'claude', requests: 3, inputTokens: 15, outputTokens: 3 },
      { model: 'c', cli: 'codex', requests: 2, inputTokens: null, outputTokens: 2 },
    ],
  );
});
