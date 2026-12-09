import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTradingCalendar } from '../core/calendar.ts';
import type { DeskDataDir } from '../core/data-dir.ts';
import type { DailyRunOptions, DailyRunResult } from '../funnel/run.ts';
import { isScheduledCloseDay, runScheduledClose, SCHEDULED_CLOSE_HEALTH_PATH, SCHEDULED_CLOSE_LOG_PATH } from './close-job.ts';
import { buildCloseJobPlist, LAUNCHD_LABEL, taipeiClockToLocal } from './launchd.ts';

// Fictional closure on Wed 2026-12-09 (exercises the official-calendar path).
const calendar = createTradingCalendar({ closedDates: ['2026-12-09'] });
const taipei = (iso: string) => new Date(iso); // ISO with explicit offset

function emptyDataDir(): DeskDataDir {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-schedule-test-'))) as DeskDataDir;
}

const fakeResult = {} as DailyRunResult;

test('a Taipei weekday that is not closed is a trading day for the 21:35 run', () => {
  // Mon 2026-12-07 21:35 Taipei = 13:35Z
  assert.deepEqual(isScheduledCloseDay(taipei('2026-12-07T13:35:00Z'), calendar), { run: true, date: '2026-12-07' });
});

test('weekends and supplied closed days are not trading days for the run', () => {
  // Sat 2026-12-12 21:35 Taipei
  assert.equal(isScheduledCloseDay(taipei('2026-12-12T13:35:00Z'), calendar).run, false);
  // Sun 2026-12-06 21:35 Taipei
  assert.equal(isScheduledCloseDay(taipei('2026-12-06T13:35:00Z'), calendar).run, false);
  // Wed 2026-12-09 is a supplied closure
  assert.deepEqual(isScheduledCloseDay(taipei('2026-12-09T13:35:00Z'), calendar), { run: false, date: '2026-12-09' });
});

test('non-trading day exits without calling the funnel or writing anything', async () => {
  const dataDir = emptyDataDir();
  let called = false;
  const outcome = await runScheduledClose({
    dataDir,
    now: () => taipei('2026-12-09T13:35:00Z'),
    calendar,
    runDaily: async () => {
      called = true;
      return fakeResult;
    },
  });
  assert.deepEqual(outcome, { status: 'skipped_non_trading_day', date: '2026-12-09' });
  assert.equal(called, false);
  assert.deepEqual(fs.readdirSync(dataDir), [], 'no report, health or log file on a non-trading day');
});

test('trading day runs the daily funnel without syncing sources or going offline', async () => {
  const dataDir = emptyDataDir();
  let seen: DailyRunOptions | undefined;
  const logs: string[] = [];
  const outcome = await runScheduledClose({
    dataDir,
    now: () => taipei('2026-12-07T13:35:00Z'),
    calendar,
    finMindToken: null,
    log: (line) => logs.push(line),
    runDaily: async (options) => {
      seen = options;
      return fakeResult;
    },
  });
  assert.equal(outcome.status, 'ok');
  assert.equal(seen?.offline, false);
  assert.equal(seen?.syncSources, undefined, 'scheduled run never syncs sources (no login/tokens owned by the job)');
  const health = JSON.parse(fs.readFileSync(path.join(dataDir, SCHEDULED_CLOSE_HEALTH_PATH), 'utf8'));
  assert.equal(health[0].ok, true);
});

test('a failing run records source-health and a log line in the private data dir, and reports failure', async () => {
  const dataDir = emptyDataDir();
  const outcome = await runScheduledClose({
    dataDir,
    now: () => taipei('2026-12-07T13:35:00Z'),
    calendar,
    runDaily: async () => {
      throw new Error('desk_run_date_not_closed: boom');
    },
  });
  assert.equal(outcome.status, 'failed');
  const health = JSON.parse(fs.readFileSync(path.join(dataDir, SCHEDULED_CLOSE_HEALTH_PATH), 'utf8'));
  assert.equal(health[0].ok, false);
  assert.match(health[0].detail, /desk_run_date_not_closed: boom/u);
  const log = fs.readFileSync(path.join(dataDir, SCHEDULED_CLOSE_LOG_PATH), 'utf8');
  assert.match(log, /FAILED 2026-12-07: desk_run_date_not_closed: boom/u);
});

test('taipeiClockToLocal converts 21:35 Taipei to the machine clock', () => {
  assert.deepEqual(taipeiClockToLocal('21:35', 480), { hour: 21, minute: 35 }); // machine already on Taipei
  assert.deepEqual(taipeiClockToLocal('21:35', 0), { hour: 13, minute: 35 }); // UTC
  assert.deepEqual(taipeiClockToLocal('21:35', -300), { hour: 8, minute: 35 }); // US Eastern (standard)
  assert.deepEqual(taipeiClockToLocal('01:10', -300), { hour: 12, minute: 10 }); // wraps across midnight
});

test('plist fires on the converted schedule, never at load, and carries no secrets', () => {
  const plist = buildCloseJobPlist({
    nodePath: '/opt/node/bin/node',
    repoRoot: '/Users/x/Repo & Co',
    dataDir: '/Volumes/1TB_MacBook/04 StockInsider/desk',
    local: { hour: 21, minute: 35 },
    runnerPath: '/Users/x/Repo & Co/scripts/run-node22.js',
    logDir: '/Volumes/1TB_MacBook/04 StockInsider/desk/logs',
  });
  assert.match(plist, new RegExp(`<string>${LAUNCHD_LABEL}</string>`, 'u'));
  assert.match(plist, /<key>Hour<\/key>\n\s*<integer>21<\/integer>/u);
  assert.match(plist, /<key>Minute<\/key>\n\s*<integer>35<\/integer>/u);
  assert.match(plist, /<key>RunAtLoad<\/key>\n\s*<false\/>/u);
  assert.match(plist, /Repo &amp; Co/u, 'paths are XML-escaped');
  assert.match(plist, /<string>schedule<\/string>\s*\n\s*<string>close<\/string>/u);
  assert.doesNotMatch(plist, /FINMIND|TOKEN|PASSWORD|claude|codex/iu);
});

test('the scheduled job module never imports child_process or an AI CLI', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of ['close-job.ts', 'launchd.ts']) {
    const source = fs.readFileSync(path.join(here, file), 'utf8');
    assert.doesNotMatch(source, /child_process|spawn|execFile|\bclaude\b|\bcodex\b|\bgemini\b/iu, file);
  }
});
