import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/fake-exchange.ts';
import { officialDate, officialDateRange, officialNumber } from './official-format.ts';
import {
  deriveTpexLimitsFromPriorQuotes,
  officialUrl,
  parseTpexDisposition,
  parseTpexIndexMonth,
  parseTpexInstitutional,
  parseTpexMargin,
  parseTpexPrices,
  parseTpexSuspensionHistory,
  parseTpexValuation,
  parseTwseDisposition,
  parseTwseHolidays,
  parseTwseIndexMonth,
  parseTwseInstitutional,
  parseTwseLimits,
  parseTwseMargin,
  parseTwsePrices,
  parseTwseSuspension,
  parseTwseValuation,
} from './official-sources.ts';
import type { ParseResult, PriceRow } from './types.ts';

const D = '2026-12-04';

function rows<T>(result: ParseResult<T>): T[] {
  assert.equal(result.kind, 'rows', JSON.stringify(result));
  return (result as { rows: T[] }).rows;
}

function bySymbol<T extends { symbol: string }>(list: T[], symbol: string): T {
  const row = list.find((item) => item.symbol === symbol);
  assert.ok(row, `missing ${symbol}`);
  return row;
}

test('official cells: numbers, no-value markers and ROC / western dates', () => {
  assert.equal(officialNumber('2,545.00'), 2545);
  assert.equal(officialNumber('-6,848,017'), -6848017);
  for (const empty of ['--', '---', '----', '', '-', 'N/A', null]) assert.equal(officialNumber(empty), null);
  assert.equal(officialNumber('<p style= color:green>-</p>'), null);
  assert.equal(officialDate('115/12/04'), '2026-12-04');
  assert.equal(officialDate('115.12.03'), '2026-12-03');
  assert.equal(officialDate('1150618'), '2026-06-18');
  assert.equal(officialDate('2026/12/01'), '2026-12-01');
  assert.equal(officialDate('20261204'), '2026-12-04');
  assert.equal(officialDate('115/02/30'), null);
  assert.deepEqual(officialDateRange('115/11/25～115/12/01'), { start: '2026-11-25', end: '2026-12-01' });
  assert.deepEqual(officialDateRange('115/12/04~115/12/10'), { start: '2026-12-04', end: '2026-12-10' });
});

test('TWSE MI_INDEX: common stocks only, real values, no-trade rows keep null OHLC', () => {
  const list = rows(parseTwsePrices(fixture('twse-mi-index-20261204'), D));
  assert.deepEqual(list.map((row) => row.symbol).sort(), ['1101', '2317', '2330'], 'ETFs (00xx) are excluded');
  assert.deepEqual(bySymbol(list, '2330'), {
    symbol: '2330', name: '台積電', open: 2330, high: 2335, low: 2255, close: 2260,
    volume: 29037807, turnover: 66440832805, trades: 125779, noTrade: false,
  });
  // No-trade handling on a synthetic row (the exchange prints `--`).
  const payload = fixture<{ tables: Array<{ data: unknown[][] }> }>('twse-mi-index-20261204');
  payload.tables[8].data.push(['9999', '測試', '0', '0', '0', '--', '--', '--', '--', '<p> </p>', '0.00', '', '', '', '', '0.00']);
  const noTrade = bySymbol(rows(parseTwsePrices(payload as never, D)), '9999');
  assert.equal(noTrade.noTrade, true);
  assert.equal(noTrade.close, null);
  assert.equal(noTrade.open, null);
});

test('TWSE envelopes: no data, wrong session and column drift are never stored as rows', () => {
  assert.equal(parseTwsePrices(fixture('twse-no-data'), D).kind, 'no_data');
  assert.equal(parseTwsePrices(fixture('twse-mi-index-20261204'), '2026-12-03').kind, 'session_mismatch');
  const drifted = fixture<{ tables: Array<{ fields: string[] }> }>('twse-mi-index-20261204');
  drifted.tables[8].fields = drifted.tables[8].fields.map((field) => (field === '收盤價' ? '收市' : field));
  assert.equal(parseTwsePrices(drifted as never, D).kind, 'schema_invalid');
});

test('TWSE TWT84U gives the limit prices in force on the requested session', () => {
  const list = rows(parseTwseLimits(fixture('twse-twt84u-20261204'), D));
  assert.deepEqual(bySymbol(list, '2330'), { symbol: '2330', limitUp: 2545, limitDown: 2085, reference: 2315 });
});

test('TWSE T86 nets: foreign includes the foreign dealers; total identity holds', () => {
  const row = bySymbol(rows(parseTwseInstitutional(fixture('twse-t86-20261204'), D)), '2330');
  assert.deepEqual(row, { symbol: '2330', foreignNet: -6848017, trustNet: -336637, dealerNet: -634277, totalNet: -7818931 });
});

test('T86 with shifted columns fails the identity check as schema_invalid', () => {
  const payload = fixture<{ fields: string[]; data: string[][] }>('twse-t86-20261204');
  // Swap trust and total values on every row: the headers still match but the numbers no longer add up.
  payload.data = payload.data.map((row) => {
    const copy = [...row];
    [copy[10], copy[18]] = [copy[18], copy[10]];
    return copy;
  });
  const result = parseTwseInstitutional(payload as never, D);
  assert.equal(result.kind, 'schema_invalid');
});

test('TWSE MI_MARGN per-stock lots and the market totals', () => {
  const result = parseTwseMargin(fixture('twse-mi-margn-20261204'), D);
  const row = bySymbol(rows(result), '2330');
  assert.equal(row.marginBalance, 26601);
  assert.equal(row.marginPrevBalance, 26415);
  assert.equal(row.shortBalance, 0);
  const totals = (result as unknown as { summary: { totals: Record<string, { balance: number }> } }).summary.totals;
  assert.equal(totals['融資(交易單位)'].balance, 8479722);
});

test('TWSE BWIBBU_d valuation', () => {
  assert.deepEqual(bySymbol(rows(parseTwseValuation(fixture('twse-bwibbu-20261204'), D)), '2330'), { symbol: '2330', pe: 23, pb: 8.38, dividendYieldPct: 0.97 });
});

test('TPEx quotes carry next-session limits, and limits for D derive from D-1 quotes', () => {
  const list = rows(parseTpexPrices(fixture('tpex-otc-20261204'), D));
  assert.ok(!list.some((row) => row.symbol.startsWith('0')), 'bond ETFs excluded');
  const row = bySymbol(list, '5347');
  assert.equal(row.close, 123.5);
  assert.equal(row.volume, 10836000);
  assert.equal(row.nextLimitUp, 135.5);
  assert.equal(row.nextLimitDown, 111.5);
  assert.deepEqual(deriveTpexLimitsFromPriorQuotes(list as PriceRow[]).find((l) => l.symbol === '5347'), { symbol: '5347', limitUp: 135.5, limitDown: 111.5, reference: null });
  assert.equal(parseTpexPrices(fixture('tpex-otc-no-data'), '2026-12-06').kind, 'no_data');
  assert.equal(parseTpexPrices(fixture('tpex-otc-20261204'), '2026-12-03').kind, 'session_mismatch');
});

test('TPEx institutional positional columns are cross-checked', () => {
  const row = bySymbol(rows(parseTpexInstitutional(fixture('tpex-insti-20261204'), D)), '5347');
  assert.deepEqual(row, { symbol: '5347', foreignNet: 1750406, trustNet: -87000, dealerNet: -153004, totalNet: 1510402 });
  const shifted = fixture<{ tables: Array<{ fields: string[] }> }>('tpex-insti-20261204');
  shifted.tables[0].fields = shifted.tables[0].fields.slice(1);
  assert.equal(parseTpexInstitutional(shifted as never, D).kind, 'schema_invalid');
});

test('TPEx margin and valuation', () => {
  const margin = bySymbol(rows(parseTpexMargin(fixture('tpex-margin-20261204'), D)), '5347');
  assert.equal(margin.marginBalance, 6716);
  assert.equal(margin.marginPrevBalance, 6755);
  assert.equal(margin.shortBalance, 27);
  assert.deepEqual(bySymbol(rows(parseTpexValuation(fixture('tpex-pe-20261204'), D)), '5347'), { symbol: '5347', pe: 23.04, pb: 3.49, dividendYieldPct: 3.62 });
});

test('index months (TAIEX and TPEx) with coversThrough', () => {
  const twse = parseTwseIndexMonth(fixture('twse-mi-5mins-hist-202612'), '2026-12');
  assert.equal(twse.kind, 'rows');
  assert.equal((twse as { coversThrough: string }).coversThrough, '2026-12-07');
  assert.deepEqual(rows(twse)[0], { date: '2026-12-01', open: 41118.57, high: 42291.2, low: 41118.57, close: 41540.04 });
  const tpex = parseTpexIndexMonth(fixture('tpex-inx-202612'), '2026-12');
  assert.deepEqual(rows(tpex)[0], { date: '2026-12-01', open: 305.59, high: 321.41, low: 305.59, close: 317.46 });
  assert.equal(parseTpexIndexMonth(fixture('tpex-inx-202612'), '2026-11').kind, 'session_mismatch');
});

test('disposition events: common stocks only, ROC periods parsed, TPEx link text stripped', () => {
  const twse = rows(parseTwseDisposition(fixture('twse-punish-202611')));
  assert.ok(twse.length >= 1);
  assert.ok(twse.every((event) => /^[1-9]\d{3}$/u.test(event.symbol)), 'warrants excluded');
  assert.ok(twse.every((event) => event.start <= event.end));
  const tpex = rows(parseTpexDisposition(fixture('tpex-disposal-202611')));
  const first = tpex[0];
  assert.equal(first.symbol, '7717');
  assert.equal(first.name, '萊德光電-KY');
  assert.equal(first.start, '2026-12-04');
  assert.equal(first.end, '2026-12-10');
  assert.equal(first.announcedDate, '2026-12-03');
  assert.deepEqual(rows(parseTwseDisposition({ stat: '很抱歉，沒有符合條件的資料!' })), [], 'a month without dispositions is a real empty answer');
});

test('suspensions: TWSE ranges and TPEx paired history with coverage start', () => {
  assert.deepEqual(rows(parseTwseSuspension(fixture('twse-twtawu-202611'))), [{ symbol: '2314', name: '台揚', suspendedFrom: '2026-11-10', resumedOn: '2026-11-11' }]);
  const tpex = parseTpexSuspensionHistory(fixture('tpex-spendi-history'));
  assert.equal((tpex as { coverageFrom: string }).coverageFrom, '2026-01-01');
  assert.deepEqual(rows(tpex), [
    { symbol: '1788', name: '杏昌', suspendedFrom: '2026-06-18', resumedOn: '2026-06-22' },
    { symbol: '1799', name: '易威', suspendedFrom: '2026-03-12', resumedOn: null },
    { symbol: '9960', name: '邁達康', suspendedFrom: null, resumedOn: '2026-04-29' },
  ]);
});

test('holiday schedule: closures vs listed trading days, and the year must match', () => {
  const list = rows(parseTwseHolidays(fixture('twse-holiday-2026'), 2026));
  assert.equal(list.find((row) => row.date === '2026-01-02')?.closed, false, '開始交易日 is a trading day');
  assert.equal(list.find((row) => row.date === '2026-02-11')?.closed, false, '最後交易日 is a trading day');
  assert.equal(list.find((row) => row.date === '2026-02-12')?.closed, true, 'settlement-only day has no trading');
  assert.equal(list.find((row) => row.date === '2026-12-25')?.closed, true);
  assert.equal(parseTwseHolidays(fixture('twse-holiday-2026'), 2027).kind, 'session_mismatch');
});

test('URLs are on the official hosts and carry the requested date', () => {
  assert.equal(new URL(officialUrl.twsePrices(D)).searchParams.get('date'), '20261204');
  assert.equal(new URL(officialUrl.tpexPrices(D)).searchParams.get('date'), '2026/12/04');
  assert.equal(new URL(officialUrl.twseHolidays(2026)).searchParams.get('date'), '20260101');
  for (const url of [officialUrl.twseLimits(D), officialUrl.tpexIndexMonth('2026-12'), officialUrl.tpexSuspensionHistory()]) {
    assert.ok(['www.twse.com.tw', 'www.tpex.org.tw'].includes(new URL(url).hostname));
  }
});
