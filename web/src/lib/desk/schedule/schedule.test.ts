import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTradingCalendar } from '../core/calendar.ts';
import type { DeskDataDir } from '../core/data-dir.ts';
import { calendarPath, writeMarketDoc } from '../core/market/store.ts';
import type { CalendarRow, MarketDoc } from '../core/market/types.ts';
import { runDailyReport, type DailyRunOptions, type DailyRunResult } from '../funnel/run.ts';
import { isScheduledCloseDay, runScheduledClose, SCHEDULED_CLOSE_HEALTH_PATH, SCHEDULED_CLOSE_LOG_PATH } from './close-job.ts';
import { buildCloseJobPlist, LAUNCHD_LABEL, taipeiClockToLocal } from './launchd.ts';

// Fictional closure on Wed 2026-12-09 (exercises the official-calendar path).
const calendar = createTradingCalendar({ closedDates: ['2026-12-09'] });
const taipei = (iso: string) => new Date(iso); // ISO with explicit offset

function emptyDataDir(): DeskDataDir {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-schedule-test-'))) as DeskDataDir;
}

const fakeResult = { report: { tradingDate: '2026-12-07' } } as DailyRunResult;

const holidayDoc = (date: string) =>
  ({ kind: 'desk-market-data', status: 'complete', rowCount: 1, rows: [{ date, name: '中華民國開國紀念日', closed: true }] }) as unknown as MarketDoc<CalendarRow>;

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

test('a holiday in the stored official calendar is skipped without writing', async () => {
  const dataDir = emptyDataDir();
  writeMarketDoc(dataDir, calendarPath('TWSE', 2027), holidayDoc('2027-01-01'));
  const before = fs.readdirSync(dataDir, { recursive: true }).sort();
  const outcome = await runScheduledClose({ dataDir, now: () => taipei('2027-01-01T21:35:00+08:00'), runDaily: async () => assert.fail('funnel must not run') });
  assert.equal(outcome.status, 'skipped_non_trading_day');
  assert.deepEqual(fs.readdirSync(dataDir, { recursive: true }).sort(), before);
});

test('a holiday first learned during ingest writes no report and no success line', async () => {
  // New Year's Day before next year's schedule is stored: the pre-ingest calendar says "weekday, run".
  const dataDir = emptyDataDir();
  const unreachable = () => assert.fail('no funnel step may run on a holiday');
  const outcome = await runScheduledClose({
    dataDir,
    now: () => taipei('2027-01-01T21:35:00+08:00'),
    runDaily: (options) =>
      runDailyReport({
        ...options,
        steps: {
          ingest: async () => {
            writeMarketDoc(dataDir, calendarPath('TWSE', 2027), holidayDoc('2027-01-01'));
            return { requests: 1, gaps: [], stopped: null } as never;
          },
          market: unreachable,
          launched: unreachable,
          valuation: unreachable,
          timing: unreachable,
          cheapValue: unreachable,
        },
      }),
  });
  assert.deepEqual(outcome, { status: 'skipped_non_trading_day', date: '2027-01-01' });
  for (const relative of ['reports', SCHEDULED_CLOSE_HEALTH_PATH, SCHEDULED_CLOSE_LOG_PATH]) {
    assert.equal(fs.existsSync(path.join(dataDir, relative)), false, relative);
  }
});

test('a late run (Mac asleep) names the trading date of the report it actually wrote', async () => {
  const dataDir = emptyDataDir();
  // Woke Tue 08:00; the latest closed session is Monday.
  await runScheduledClose({ dataDir, now: () => taipei('2026-12-08T08:00:00+08:00'), calendar, runDaily: async () => fakeResult });
  const health = JSON.parse(fs.readFileSync(path.join(dataDir, SCHEDULED_CLOSE_HEALTH_PATH), 'utf8'));
  assert.equal(health[0].detail, 'report 2026-12-07 written');
});

test('a calendar that cannot be read is recorded as a failure too', async () => {
  const dataDir = emptyDataDir();
  fs.mkdirSync(path.join(dataDir, calendarPath('TWSE', 2026)), { recursive: true }); // EISDIR on read
  const outcome = await runScheduledClose({ dataDir, now: () => taipei('2026-12-07T21:35:00+08:00'), runDaily: async () => fakeResult });
  assert.equal(outcome.status, 'failed');
  assert.match(fs.readFileSync(path.join(dataDir, SCHEDULED_CLOSE_LOG_PATH), 'utf8'), /FAILED 2026-12-07: .*EISDIR/u);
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
  for (const [, body] of plist.matchAll(/<!--([\s\S]*?)-->/gu)) assert.doesNotMatch(body, /--/u, 'well-formed XML comment');
  assert.match(plist, /<string>schedule<\/string>\s*\n\s*<string>close<\/string>/u);
  assert.doesNotMatch(plist, /FINMIND|TOKEN|PASSWORD|claude|codex/iu);
});

test('the scheduled job import graph spawns no process beyond the known non-AI helpers', () => {
  const desk = fileURLToPath(new URL('..', import.meta.url));
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    // Runtime imports only: `import type` is erased and loads nothing.
    const source = fs.readFileSync(file, 'utf8').replace(/^(?:import|export) type [^;]*;/gmu, '');
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*|^import\s+)'(\.[^']+\.ts)'/gmu)) visit(path.resolve(path.dirname(file), match[1]));
  };
  visit(path.join(desk, 'schedule', 'close-job.ts'));
  const spawning = [...seen].filter((file) => fs.readFileSync(file, 'utf8').includes('child_process')).map((file) => path.relative(desk, file));
  assert.ok(seen.has(path.join(desk, 'funnel', 'run.ts')), 'walked into the funnel');
  // git (data-dir guard), curl (TPEx fallback), python transcription (podcast sync, which the scheduled run never requests).
  assert.deepEqual(spawning.sort(), ['core/data-dir.ts', 'core/market/http.ts', 'sources/podcast.ts']);
});
