import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveDeskDataDir, type DeskDataDir } from '../data-dir.ts';
import { createFakeExchange, type FakeExchange } from './fixtures/fake-exchange.ts';
import { lastDatePerMonth, runMarketIngest, type IngestOptions } from './ingest.ts';
import { loadDispositionEvents, loadMarketCalendar, loadSuspensionEvents, summarizeMarketData, tradingStatusOn } from './read.ts';
import { dailyPath, peekMarketDoc, readMarketDoc, writeMarketDoc } from './store.ts';
import type { MarketDoc } from './types.ts';

const END = '2026-12-07';

function tempDataDir(): DeskDataDir {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-ingest-')));
  return resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } });
}

function setup(extra: { closed?: string[]; indexThrough?: string } = {}) {
  const exchange = createFakeExchange({ indexThrough: extra.indexThrough ?? END, closed: extra.closed });
  const dataDir = tempDataDir();
  const run = (options: Partial<IngestOptions> = {}, http = exchange.http()) =>
    runMarketIngest({ dataDir, http, now: () => new Date(exchange.clock.now), days: 3, ...options });
  return { exchange, dataDir, run };
}

function doc(dataDir: DeskDataDir, rel: string): MarketDoc {
  const found = readMarketDoc(dataDir, rel);
  assert.ok(found, `${rel} should exist`);
  return found;
}

function dailyRequests(exchange: FakeExchange): number {
  return exchange.requests.filter((r) => !/holidaySchedule|MI_5MINS_HIST|indexInfo|punish|TWTAWU|disposal|spendi|t21sc03/u.test(r.url)).length;
}

function allFiles(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

test('a backfill lands every dataset for every board and trading day, newest first', async () => {
  const { exchange, dataDir, run } = setup();
  const report = await run();
  assert.deepEqual(report.window, { start: '2026-12-03', end: END, tradingDays: 3, closedDatesKnown: true });
  assert.equal(report.stopped, null);
  assert.deepEqual(report.gaps, []);
  for (const dataset of ['prices', 'limits', 'institutional', 'margin', 'valuation'] as const) {
    for (const board of ['TWSE', 'TPEx'] as const) {
      for (const date of ['2026-12-03', '2026-12-04', END]) {
        const stored = doc(dataDir, dailyPath(dataset, board, date));
        assert.equal(stored.status, 'complete', `${dataset}/${board}/${date}`);
        assert.equal(stored.period, date);
        assert.ok(stored.rowCount > 0);
        assert.ok(stored.authority === 'official_primary' || (dataset === 'limits' && board === 'TPEx' && stored.authority === 'official_derived'));
        assert.notEqual(stored.provider, 'finmind');
      }
    }
  }
  // TPEx limits for D come from the official quotes of the previous trading day (12-02 for 12-03).
  assert.deepEqual(doc(dataDir, dailyPath('limits', 'TPEx', '2026-12-03')).summary, { derivedFrom: { dataset: 'prices', board: 'TPEx', date: '2026-12-02' } });
  // Newest first: the latest session is requested before older ones on each host.
  const twsePrices = exchange.requests.filter((r) => r.url.includes('MI_INDEX')).map((r) => new URL(r.url).searchParams.get('date'));
  assert.deepEqual(twsePrices, ['20261207', '20261204', '20261203']);
  // The run report is written next to the data, outside the repository.
  assert.ok(allFiles(path.join(dataDir, 'market', 'runs')).length === 1);
  assert.ok(!exchange.requests.some((r) => r.url.includes('finmind')), 'no FinMind call when the official routes answer');
});

test('a re-run makes no request for stored days and rewrites nothing (no duplicates)', async () => {
  const { exchange, dataDir, run } = setup();
  await run();
  const snapshot = new Map(allFiles(path.join(dataDir, 'market')).filter((f) => !f.includes('/runs/')).map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const before = exchange.requests.length;
  const report = await run();
  assert.equal(exchange.requests.length - before, 0, `unexpected requests: ${exchange.requests.slice(before).map((r) => r.url).join('\n')}`);
  assert.equal(report.requests, 0);
  for (const [file, content] of snapshot) assert.equal(fs.readFileSync(file, 'utf8'), content, `${file} was rewritten`);
  const prices = doc(dataDir, dailyPath('prices', 'TWSE', END));
  assert.equal(new Set(prices.rows.map((row) => (row as { symbol: string }).symbol)).size, prices.rowCount, 'one row per symbol');
});

test('a window spanning a past month: the finished month index is not re-fetched on re-run', async () => {
  const { exchange, dataDir, run } = setup();
  const first = await run({ days: 30 });
  assert.ok(first.window.start < '2026-10-31');
  const october = readMarketDoc(dataDir, 'market/monthly/index/TWSE/2026-10.json');
  assert.equal(october?.status, 'complete');
  assert.equal(october?.coversThrough, '2026-10-30', 'October 2026 ends on a Saturday: its last session is Friday 10-30');
  const before = exchange.requests.length;
  await run({ days: 30 });
  assert.deepEqual(exchange.requests.slice(before).map((r) => r.url), []);
});

test('peek reads status and authority of a large document without parsing rows, and agrees with a full read', () => {
  const { dataDir } = setup();
  const rows = Array.from({ length: 2_000 }, (_, i) => ({ symbol: String(1000 + (i % 9000)), close: i, status: 'not-a-doc-field' }));
  const base = {
    schemaVersion: 1, kind: 'desk-market-data' as const, policyVersion: 'p', tradingDate: END, generatedAt: '2026-12-08T08:00:00+08:00', inputDates: {},
    dataset: 'prices' as const, board: 'TWSE' as const, period: END, provider: 'finmind' as const, authority: 'finmind_fallback' as const, upstream: 'twse' as const,
    sourceUrl: 'https://api.finmindtrade.com/api/v4/data', responseSha256: null, responseBytes: 0, parserVersion: 'x', attempts: [],
  };
  writeMarketDoc(dataDir, dailyPath('prices', 'TWSE', END), { ...base, status: 'complete', rows, rowCount: rows.length });
  assert.deepEqual(peekMarketDoc(dataDir, dailyPath('prices', 'TWSE', END)), { status: 'complete', authority: 'finmind_fallback' });
  assert.equal(peekMarketDoc(dataDir, dailyPath('prices', 'TWSE', '2026-12-04')), null);
  // A torn file is treated as absent, so the next run re-acquires it.
  const file = path.join(dataDir, dailyPath('prices', 'TWSE', END));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 20_000));
  assert.equal(peekMarketDoc(dataDir, dailyPath('prices', 'TWSE', END)), null);
});

test('a request budget stops the run cleanly and the next run resumes to the same result', async () => {
  const full = setup();
  await full.run();
  const fullRequests = full.exchange.requests.length;

  const { exchange, dataDir, run } = setup();
  const first = await run({ maxRequests: 12 });
  assert.match(first.stopped ?? '', /request budget 12/u);
  assert.equal(exchange.requests.length, 12);
  let guard = 0;
  while ((await run({ maxRequests: 12 })).stopped && guard++ < 20);
  assert.equal(exchange.requests.length, fullRequests, 'resuming never re-fetches a stored day');
  const summary = summarizeMarketData(dataDir, ['2026-12-03', '2026-12-04', END]);
  for (const row of summary.filter((r) => ['prices', 'limits', 'institutional', 'margin', 'valuation'].includes(r.dataset))) {
    assert.equal(row.complete, 3, `${row.dataset}/${row.board}`);
    assert.equal(row.missing, 0);
  }
});

test('a blocked dataset day is stored as an explicit gap with no rows, then retried and filled', async () => {
  const { exchange, dataDir, run } = setup();
  exchange.overrides.set('T86?date=20261204', () => new Response('<html>The requested URL was rejected</html>', { status: 200 }));
  const report = await run();
  const gap = doc(dataDir, dailyPath('institutional', 'TWSE', '2026-12-04'));
  assert.equal(gap.status, 'gap');
  assert.deepEqual(gap.rows, []);
  assert.equal(gap.rowCount, 0);
  assert.equal(gap.gap?.reason, 'official_blocked');
  assert.equal(gap.gap?.tries, 1);
  assert.deepEqual(gap.attempts.map((a) => [a.provider, a.terminal]), [['twse', 'blocked'], ['finmind', 'not_configured']]);
  assert.deepEqual(report.gaps, [{ dataset: 'institutional', board: 'TWSE', period: '2026-12-04', reason: 'official_blocked' }]);
  assert.equal(exchange.requests.filter((r) => r.url.includes('T86?date=20261204')).length, 3, 'two retries with back-off');
  assert.ok(!exchange.requests.some((r) => r.url.includes('finmind')), 'no FinMind request without a token');
  // Other datasets of that day are unaffected.
  assert.equal(doc(dataDir, dailyPath('prices', 'TWSE', '2026-12-04')).status, 'complete');

  exchange.overrides.clear();
  const second = await run();
  assert.deepEqual(second.gaps, []);
  assert.equal(doc(dataDir, dailyPath('institutional', 'TWSE', '2026-12-04')).status, 'complete');

  // `--no-retry-gaps` leaves an existing gap alone.
  exchange.overrides.set('BWIBBU_d?date=20261207', () => ({ stat: 'OK', date: '20261207', fields: ['x'], data: [['1']] }));
  const fresh = setup();
  fresh.exchange.overrides.set('BWIBBU_d?date=20261207', () => ({ stat: 'OK', date: '20261207', fields: ['x'], data: [['1']] }));
  await fresh.run();
  assert.equal(doc(fresh.dataDir, dailyPath('valuation', 'TWSE', END)).gap?.reason, 'official_schema_invalid');
  fresh.exchange.overrides.clear();
  const before = fresh.exchange.requests.length;
  await fresh.run({ retryGaps: false });
  assert.equal(fresh.exchange.requests.length, before);
  await fresh.run();
  assert.equal(doc(fresh.dataDir, dailyPath('valuation', 'TWSE', END)).status, 'complete');
});

test('a response for another session is never stored under the requested date', async () => {
  const { exchange, dataDir, run } = setup();
  exchange.overrides.set('MI_MARGN?date=20261207', () => ({ ...JSON.parse(fs.readFileSync(new URL('./fixtures/twse-mi-margn-20261204.json', import.meta.url), 'utf8')), date: '20261204' }));
  await run();
  const stored = doc(dataDir, dailyPath('margin', 'TWSE', END));
  assert.equal(stored.status, 'gap');
  assert.equal(stored.gap?.reason, 'official_session_mismatch');
  assert.deepEqual(stored.rows, []);
});

test('the latest session not yet published is a retryable gap, not a closure', async () => {
  const { exchange, dataDir, run } = setup();
  exchange.overrides.set('MI_MARGN?date=20261207', () => ({ stat: '很抱歉，沒有符合條件的資料!' }));
  await run();
  const stored = doc(dataDir, dailyPath('margin', 'TWSE', END));
  assert.equal(stored.status, 'gap');
  assert.equal(stored.gap?.reason, 'official_not_yet_published');
});

test('an exchange-reported closure on a scheduled weekday becomes no_session for every dataset, without extra requests', async () => {
  const { exchange, dataDir, run } = setup({ closed: ['2026-12-04'] });
  const report = await run();
  assert.deepEqual(report.window, { start: '2026-12-03', end: END, tradingDays: 3, closedDatesKnown: true });
  for (const dataset of ['prices', 'limits', 'institutional', 'margin', 'valuation'] as const) {
    const stored = doc(dataDir, dailyPath(dataset, 'TWSE', '2026-12-04'));
    assert.equal(stored.status, 'no_session', dataset);
    assert.deepEqual(stored.rows, []);
  }
  assert.equal(exchange.requests.filter((r) => r.url.includes('www.twse.com.tw') && r.url.includes('20261204')).length, 1, 'only the price request for that day');
  assert.ok(report.notes.some((note) => note.includes('2026-12-04') && note.includes('unscheduled closure')));
  // The stored calendar now skips that day.
  const calendar = loadMarketCalendar(dataDir);
  assert.equal(calendar.isTradingDay('2026-12-04'), false);
  assert.equal(calendar.previousTradingDay(END), '2026-12-03');
});

test('a TWSE-reported closure also closes TPEx: no permanent TPEx gap, and TPEx limits re-derive on the next run', async () => {
  const { exchange, dataDir, run } = setup({ closed: ['2026-12-04'] });
  // TPEx lane runs ahead of TWSE: its no-data answer for 12-04 arrives before TWSE declares the closure.
  const first = await run();
  for (const dataset of ['prices', 'institutional', 'margin', 'valuation'] as const) {
    const stored = doc(dataDir, dailyPath(dataset, 'TPEx', '2026-12-04'));
    assert.equal(stored.status, 'no_session', `TPEx ${dataset}`);
    assert.deepEqual(stored.rows, []);
    assert.equal(stored.gap?.reason, 'exchange_reported_no_session');
  }
  assert.ok(!first.gaps.some((gap) => gap.period === '2026-12-04'), `12-04 must not be reported as a gap: ${JSON.stringify(first.gaps)}`);
  // Re-run: 12-04 is out of the window; TPEx limits of 12-07 derive from 12-03 quotes.
  const before = exchange.requests.length;
  const second = await run();
  assert.deepEqual(second.gaps, []);
  assert.ok(!exchange.requests.slice(before).some((r) => r.url.includes('2026%2F12%2F04') || r.url.includes('20261204')), 'no request for the closed day');
  const limits = doc(dataDir, dailyPath('limits', 'TPEx', END));
  assert.equal(limits.status, 'complete');
  assert.deepEqual(limits.summary, { derivedFrom: { dataset: 'prices', board: 'TPEx', date: '2026-12-03' } });
});

test('QA STOCK-502: TPEx limits derived for a day TWSE later reports closed are not kept as complete rows', async () => {
  const { dataDir, run } = setup({ closed: ['2026-12-04'] });
  // TPEx lane reaches 12-04 first: limits of 12-04 derive from 12-03 quotes before TWSE declares the closure.
  await run();
  const sameRun = doc(dataDir, dailyPath('limits', 'TPEx', '2026-12-04'));
  assert.equal(sameRun.status, 'no_session', 'closure must cover TPEx limits too (spec: every dataset of both boards)');
  assert.deepEqual(sameRun.rows, []);
  // A store left by an earlier version (complete derived limits on a closure day) is repaired on the next run.
  writeMarketDoc(dataDir, dailyPath('limits', 'TPEx', '2026-12-04'), { ...sameRun, status: 'complete', authority: 'official_derived', provider: 'tpex', rows: [{ symbol: '6488' }], rowCount: 1, gap: undefined } as MarketDoc);
  const second = await run();
  const repaired = doc(dataDir, dailyPath('limits', 'TPEx', '2026-12-04'));
  assert.equal(repaired.status, 'no_session');
  assert.deepEqual(repaired.rows, []);
  assert.deepEqual(second.gaps, []);
});

test('FinMind is used only after an official failure, with a token in a header, and is labelled', async () => {
  const { exchange, dataDir, run } = setup();
  const token = 'test-token-should-never-be-stored';
  await run(); // official documents establish which symbols are TWSE
  fs.rmSync(path.join(dataDir, dailyPath('prices', 'TWSE', END)));
  exchange.overrides.set('MI_INDEX?date=20261207', () => new Response('upstream error', { status: 503 }));
  exchange.overrides.set('api.finmindtrade.com', (url) => {
    assert.equal(url.searchParams.get('dataset'), 'TaiwanStockPrice');
    assert.equal(url.searchParams.get('start_date'), END);
    return {
      status: 200,
      msg: 'success',
      data: [
        { date: END, stock_id: '2330', Trading_Volume: 1000, Trading_money: 2_000_000, open: 2000, max: 2010, min: 1990, close: 2005, spread: 5, Trading_turnover: 10 },
        { date: END, stock_id: '5347', Trading_Volume: 1000, Trading_money: 100_000, open: 100, max: 101, min: 99, close: 100, spread: 0, Trading_turnover: 3 },
      ],
    };
  });
  const report = await run({ finMindToken: token });
  const stored = doc(dataDir, dailyPath('prices', 'TWSE', END));
  assert.equal(stored.status, 'complete');
  assert.equal(stored.provider, 'finmind');
  assert.equal(stored.authority, 'finmind_fallback');
  assert.equal(stored.upstream, 'twse');
  assert.deepEqual(stored.rows.map((row) => (row as { symbol: string }).symbol), ['2330'], 'TPEx symbols are not filed under TWSE');
  assert.deepEqual(stored.attempts.map((a) => [a.provider, a.terminal]), [['twse', 'http_error'], ['finmind', 'complete']]);
  assert.equal(report.counts['prices/TWSE'].complete_fallback, 1);
  const finmindRequest = exchange.requests.find((r) => r.url.includes('finmind'));
  assert.equal(finmindRequest?.headers.authorization, `Bearer ${token}`);
  assert.ok(!finmindRequest?.url.includes(token));
  for (const file of allFiles(path.join(dataDir, 'market'))) assert.ok(!fs.readFileSync(file, 'utf8').includes(token), `${file} leaks the token`);

  // A stored fallback day is kept until the owner asks to retry the official route.
  exchange.overrides.clear();
  const before = exchange.requests.length;
  await run({ finMindToken: token });
  assert.equal(exchange.requests.length, before);
  await run({ finMindToken: token, retryFallback: true });
  assert.equal(doc(dataDir, dailyPath('prices', 'TWSE', END)).provider, 'twse');
});

test('a FinMind free-level refusal leaves an explicit gap with both attempts', async () => {
  const { exchange, dataDir, run } = setup();
  await run();
  fs.rmSync(path.join(dataDir, dailyPath('valuation', 'TPEx', END)));
  exchange.overrides.set('peQryDate?date=2026%2F12%2F07', () => new Response('bad gateway', { status: 502 }));
  await run({ finMindToken: 'free-level' });
  const stored = doc(dataDir, dailyPath('valuation', 'TPEx', END));
  assert.equal(stored.status, 'gap');
  assert.deepEqual(stored.attempts.map((a) => [a.provider, a.terminal]), [['tpex', 'http_error'], ['finmind', 'not_entitled']]);
});

test('requests to one host are spaced by the minimum interval', async () => {
  const { exchange, run } = setup();
  await run({}, exchange.http({ minIntervalMs: { 'www.twse.com.tw': 3_000, 'www.tpex.org.tw': 2_000 } }));
  for (const [host, gap] of [['www.twse.com.tw', 3_000], ['www.tpex.org.tw', 2_000]] as const) {
    const times = exchange.requests.filter((r) => r.url.includes(host)).map((r) => r.at);
    assert.ok(times.length > 5);
    for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= gap, `${host} request ${i} came ${times[i] - times[i - 1]} ms after the previous one`);
  }
});

test('disposition and suspension status are read back per symbol and date', async () => {
  const { dataDir, run } = setup();
  await run();
  const dispositions = loadDispositionEvents(dataDir);
  const suspensions = loadSuspensionEvents(dataDir);
  assert.ok(dispositions.some((event) => event.symbol === '7717'));
  assert.equal(tradingStatusOn('7717', '2026-12-04', dispositions, suspensions).disposition?.end, '2026-12-10');
  assert.equal(tradingStatusOn('7717', '2026-12-11', dispositions, suspensions).disposition, null);
  assert.equal(tradingStatusOn('2314', '2026-11-10', dispositions, suspensions).suspension?.resumedOn, '2026-11-11');
  assert.equal(tradingStatusOn('2314', '2026-11-11', dispositions, suspensions).suspension, null, 'resumed on that day');
  assert.ok(tradingStatusOn('1799', '2026-12-07', dispositions, suspensions).suspension, 'open-ended TPEx suspension');
  assert.equal(tradingStatusOn('9960', '2026-04-28', dispositions, suspensions).suspension?.suspendedFrom, null, 'start unknown, still shown');
});

test('review STOCK-502: a finished TWSE suspension month with a still-open suspension is re-queried once a day until it resumes', async () => {
  const { exchange, dataDir, run } = setup();
  const open = {
    stat: 'OK',
    fields: ['編號', '證券代號', '證券名稱', '暫停交易日期', '暫停交易時間', '恢復交易日期', '恢復交易時間'],
    data: [[1, '2314', '台揚', '115/11/10', '8:00', '', '']],
  };
  exchange.overrides.set('TWTAWU', () => open);
  await run();
  const novemberPath = 'market/monthly/suspension/TWSE/2026-11.json';
  const stored = doc(dataDir, novemberPath);
  assert.equal(stored.coversThrough, '2026-11-30', 'a finished month');
  assert.equal((stored.rows[0] as { resumedOn: string | null }).resumedOn, null);
  const november = () => exchange.requests.filter((r) => r.url.includes('TWTAWU') && r.url.includes('startDate=20261101')).length;
  assert.equal(november(), 1);

  // Same Taipei day: no re-query (re-runs stay request-free).
  await run();
  assert.equal(november(), 1);

  // Next day: the open row makes the finished month stale; the resumption is picked up.
  exchange.overrides.clear();
  exchange.clock.now += 24 * 3600_000;
  await run({ endDate: END });
  assert.equal(november(), 2);
  assert.equal((doc(dataDir, novemberPath).rows[0] as { resumedOn: string | null }).resumedOn, '2026-11-11');
  const suspensions = loadSuspensionEvents(dataDir);
  assert.equal(tradingStatusOn('2314', '2026-12-04', [], suspensions).suspension, null, 'no longer frozen as suspended');

  // Once resumed, the finished month is final again.
  exchange.clock.now += 24 * 3600_000;
  await run({ endDate: END });
  assert.equal(november(), 2);
});

test('review STOCK-502: a newer TPEx suspension gap file does not hide the last complete snapshot', async () => {
  const { dataDir, run } = setup();
  await run();
  const root = path.join(dataDir, 'market', 'monthly', 'suspension', 'TPEx');
  const snapshot = readMarketDoc(dataDir, 'market/monthly/suspension/TPEx/2026-12.json');
  assert.equal(snapshot?.status, 'complete');
  fs.renameSync(path.join(root, '2026-12.json'), path.join(root, '2026-11.json'));
  writeMarketDoc(dataDir, 'market/monthly/suspension/TPEx/2026-12.json', {
    ...snapshot!,
    period: '2026-12',
    status: 'gap',
    rows: [],
    rowCount: 0,
    gap: { reason: 'official_blocked', detail: 'blocked', tries: 1, firstSeenAt: snapshot!.generatedAt },
  } as MarketDoc);
  const suspensions = loadSuspensionEvents(dataDir);
  assert.ok(tradingStatusOn('1799', '2026-12-07', [], suspensions).suspension, 'older complete TPEx snapshot still answers');
});

test('a calendar that cannot be loaded stops the run before any market request', async () => {
  const { exchange, run } = setup();
  exchange.overrides.set('holidaySchedule', () => new Response('<html>blocked</html>'));
  await assert.rejects(run(), /desk_ingest_calendar_unavailable/u);
  assert.equal(dailyRequests(exchange), 0);
});

test('invalid ranges are refused', async () => {
  const { run } = setup();
  await assert.rejects(run({ days: 0 }), /desk_ingest_days_invalid/u);
  await assert.rejects(run({ endDate: '2026-12-31' }), /desk_ingest_end_in_future/u);
});

test('--month-end fetches daily datasets only for the last trading day of each month and skips monthly datasets', async () => {
  const { exchange, dataDir, run } = setup();
  const report = await run({ days: 45, datasets: ['valuation'], monthEndOnly: true });
  const calendar = loadMarketCalendar(dataDir);
  const window = calendar.lastTradingDays(END, 45);
  const expected = lastDatePerMonth(window);
  assert.ok(expected.length >= 3 && expected.length < 45);
  const requested = exchange.requests
    .filter((r) => /BWIBBU_d|peQryDate/u.test(r.url))
    .map((r) => (r.url.includes('BWIBBU_d') ? 'TWSE' : 'TPEx'));
  assert.equal(requested.filter((board) => board === 'TWSE').length, expected.length);
  assert.equal(requested.filter((board) => board === 'TPEx').length, expected.length);
  assert.ok(!exchange.requests.some((r) => /MI_5MINS_HIST|indexInfo|punish|TWTAWU|disposal|spendi|MI_INDEX/u.test(r.url)), 'no monthly or other daily dataset');
  for (const date of window) {
    const stored = readMarketDoc(dataDir, dailyPath('valuation', 'TWSE', date));
    assert.equal(stored !== null, expected.includes(date), `${date}: stored only when it is a month-end`);
  }
  assert.equal(report.stopped, null);
});

test('lastDatePerMonth keeps the latest date of each month in the given order', () => {
  assert.deepEqual(lastDatePerMonth(['2026-12-07', '2026-12-04', '2026-11-30', '2026-11-27', '2026-10-30']), ['2026-12-07', '2026-11-30', '2026-10-30']);
  assert.deepEqual(lastDatePerMonth(['2026-10-29', '2026-10-30', '2026-11-02']), ['2026-10-30', '2026-11-02']);
});

test('--month-end steps back inside the month when the last scheduled session was closed (typhoon)', async () => {
  const { dataDir, run } = setup({ closed: ['2026-11-30'] });
  await run({ days: 10, datasets: ['valuation'], monthEndOnly: true });
  for (const board of ['TWSE', 'TPEx'] as const) {
    assert.notEqual(readMarketDoc(dataDir, dailyPath('valuation', board, '2026-11-30'))?.status, 'complete');
    assert.equal(readMarketDoc(dataDir, dailyPath('valuation', board, '2026-11-27'))?.status, 'complete', `${board}: November still has a month-end print`);
    assert.equal(readMarketDoc(dataDir, dailyPath('valuation', board, '2026-11-26')), null, 'no further step back once a print is stored');
  }
});
