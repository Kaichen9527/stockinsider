/**
 * EPS inputs: period rules, source-row judgement, and the 台積電 2330 case of
 * issue #392 (2026 Q3 financial summary, published 2026-10-15):
 *   Q3 revenue NT$1,494,243M, income attributable to owners NT$763,064M,
 *   diluted weighted-average shares 25,932M, Q3 diluted EPS 29.43,
 *   nine-month diluted EPS 78.75 (its own period fact, not a sum of quarters).
 * Official close 2026-12-07: 2,140 at exchange P/E 21.78 (stored desk data).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  epsFromIncome,
  exchangeImpliedTtm,
  forwardFiscalYear,
  investanchorsEstimates,
  judgeSourceEstimate,
  judgeSourceRows,
  parsePeriod,
  preferredSourceRow,
  trailingStability,
  type SourceEstimateInput,
} from './eps.ts';

const AS_OF = '2026-12-07';
const TSMC_FS = 'https://investor.tsmc.com/english/encrypt/files/encrypt_file/reports/2026-10/3a94d1034b9e6b22446b674f7aaf3d088a12a193/FS.pdf#page=2';

function input(overrides: Partial<SourceEstimateInput>): SourceEstimateInput {
  return {
    symbol: '2330',
    origin: 'owner_worksheet',
    publishedDate: '2026-11-20',
    url: 'https://example.invalid/worksheet/2330',
    quote: 'test fixture: FY2027 EPS 110~120',
    period: '2027',
    basis: 'estimate',
    eps: { low: 110, high: 120 },
    pe: null,
    ...overrides,
  };
}

test('台積電 Q3: EPS from income uses shares of the same period; a different-period share count is refused', () => {
  const q3 = '2026-07-01..2026-09-30';
  const derived = epsFromIncome({ value: 763_064, period: q3 }, { value: 25_932, period: q3 });
  assert.ok('eps' in derived);
  assert.equal(derived.eps.toFixed(2), '29.43', 'matches the published Q3 diluted EPS');
  assert.deepEqual(epsFromIncome({ value: 763_064, period: q3 }, { value: 25_932, period: '2026-01-01..2026-09-30' }), { error: 'share_period_mismatch' });
  assert.deepEqual(epsFromIncome({ value: 763_064, period: q3 }, { value: 0, period: q3 }), { error: 'non_positive_shares' });
});

test('台積電 Q3 and nine-month EPS are never annualised into a valuation EPS', () => {
  const rows = judgeSourceRows(
    [
      input({ origin: 'broker', period: '2026Q3', basis: 'reported', eps: { low: 29.43, high: 29.43 }, url: TSMC_FS, quote: 'Q3 diluted EPS 29.43', publishedDate: '2026-10-15' }),
      input({ origin: 'broker', period: '2026-01-01..2026-09-30', basis: 'reported', eps: { low: 78.75, high: 78.75 }, url: TSMC_FS, quote: '9M diluted EPS 78.75', publishedDate: '2026-10-15' }),
    ],
    AS_OF,
  );
  assert.deepEqual(rows.map((row) => [row.period, row.basis, row.usable, row.reason]), [
    ['2026-01-01..2026-09-30', null, false, 'period_not_annual'],
    ['2026Q3', null, false, 'period_not_annual'],
  ]);
  assert.equal(preferredSourceRow(rows, AS_OF), null);
});

test('台積電 mechanical EPS: trailing four quarters implied by the official P/E print of the same day', () => {
  const ttm = exchangeImpliedTtm({ date: AS_OF, close: 2140, pe: 21.78, citation: 'TWSE official P/E 2026-12-07' });
  assert.ok(typeof ttm !== 'string');
  assert.equal(ttm.basis, 'trailing_four_quarters');
  assert.equal(ttm.period, 'TTM@2026-12-07');
  // 2,140 / 21.78 = 98.2553 ≈ nine-month 78.75 + 2025 Q4 — a trailing figure, kept apart from forward years.
  assert.equal(ttm.eps.base, 98.2553);
  assert.equal(exchangeImpliedTtm({ date: AS_OF, close: 2140, pe: null, citation: 'x' }), 'non_positive_eps');
  assert.equal(exchangeImpliedTtm({ date: AS_OF, close: 2140, pe: undefined, citation: 'x' }), 'no_exchange_pe');
  assert.equal(exchangeImpliedTtm({ date: AS_OF, close: null, pe: 21.78, citation: 'x' }), 'no_latest_close');
});

test('periods: a full year or four adjacent quarters only', () => {
  assert.equal(parsePeriod('2027')?.basis, 'fiscal_year');
  assert.equal(parsePeriod('2027-01-01..2027-12-31')?.basis, 'fiscal_year');
  assert.equal(parsePeriod('2026-10-01..2027-09-30')?.basis, 'next_four_quarters');
  assert.equal(parsePeriod('2026-10-01..2027-06-30')?.basis, null);
  assert.equal(parsePeriod('2026-10-15..2027-10-14')?.basis, null, 'must start on a quarter');
  assert.equal(parsePeriod('2026H2')?.basis, null);
  assert.equal(parsePeriod(null), null);
  assert.equal(forwardFiscalYear('2026-12-07'), 2027);
  assert.equal(forwardFiscalYear('2026-06-30'), 2026);
  assert.equal(forwardFiscalYear('2026-07-01'), 2027);
});

test('a source estimate is used only with a date, a citation, an annual forward period and an estimate basis', () => {
  const judge = (overrides: Partial<SourceEstimateInput>) => judgeSourceEstimate(input(overrides), AS_OF);
  assert.equal(judge({}).usable, true);
  assert.equal(judge({ publishedDate: null }).reason, 'missing_publication_date');
  assert.equal(judge({ publishedDate: '2026-12-08' }).reason, 'future_dated');
  assert.equal(judge({ url: null }).reason, 'missing_citation');
  assert.equal(judge({ quote: '  ' }).reason, 'missing_citation');
  assert.equal(judge({ period: null }).reason, 'period_unspecified');
  assert.equal(judge({ basis: 'unspecified' }).reason, 'basis_unspecified');
  assert.equal(judge({ basis: 'reported' }).reason, 'reported_not_estimate');
  assert.equal(judge({ period: '2025' }).reason, 'past_period');
  assert.equal(judge({ publishedDate: '2026-05-01' }).reason, 'stale');
  // A stated target price without an EPS basis is an unverified note.
  const note = judge({ eps: null, targetPrice: 2500, pe: { low: 25, high: 25 } });
  assert.equal(note.reason, 'no_eps_basis');
  assert.equal(note.targetPrice, 2500);
  assert.equal(note.usable, false);
  // EPS x P/E as the source states them.
  assert.deepEqual(judge({ pe: { low: 22, high: 25 } }).impliedTarget, { low: 2420, high: 3000 });
});

test('preference: forward fiscal year first, then next four quarters, newest publication inside a group', () => {
  const rows = judgeSourceRows(
    [
      input({ period: '2026-10-01..2027-09-30', publishedDate: '2026-12-01', quote: 'n4q' }),
      input({ period: '2027', publishedDate: '2026-11-01', quote: 'fy old' }),
      input({ period: '2027', publishedDate: '2026-11-25', quote: 'fy new' }),
      input({ period: '2028', publishedDate: '2026-12-05', quote: 'fy+2' }),
    ],
    AS_OF,
  );
  assert.equal(preferredSourceRow(rows, AS_OF)?.quote, 'fy new');
  assert.equal(preferredSourceRow(rows.filter((row) => row.period !== '2027'), AS_OF)?.quote, 'n4q');
});

test('preference: the forward fiscal year written as a date range ranks as the forward fiscal year', () => {
  const rows = judgeSourceRows(
    [
      input({ period: '2027-04-01..2028-03-31', publishedDate: '2026-12-01', quote: 'n4q newer' }),
      input({ period: '2027-01-01..2027-12-31', publishedDate: '2026-11-01', quote: 'fy as range' }),
    ],
    AS_OF,
  );
  assert.equal(preferredSourceRow(rows, AS_OF)?.quote, 'fy as range');
});

test('定錨 extractions: one-stock sentences are attributed, multi-stock sentences are kept as ambiguous notes', () => {
  const article = {
    url: 'https://investanchors.com/user/vip_contents/test',
    publishedDate: '2026-11-30',
    symbols: ['2330', '2303'],
    primarySymbols: ['2330'],
    unresolved: [],
    thesis: [],
    catalysts: [],
    eps: [
      { period: '2027', low: 110, high: 120, basis: 'estimate' as const, symbols: ['2330'], quote: '台積電明年EPS預估110~120元' },
      { period: '2027', low: 5, high: 5, basis: 'estimate' as const, symbols: ['2330', '2303'], quote: '台積電、聯電明年EPS預估5元' },
    ],
    pe: [{ low: 25, high: 25, basis: 'estimate' as const, symbols: ['2330'], quote: '給予25倍本益比' }],
  };
  const rows = judgeSourceRows(investanchorsEstimates([article], '2330'), AS_OF);
  assert.deepEqual(rows.map((row) => [row.eps?.low, row.usable, row.reason, row.pe?.low ?? null]), [
    [110, true, null, 25],
    [5, false, 'ambiguous_symbol', 25],
  ]);
  assert.deepEqual(investanchorsEstimates([article], '2303').map((row) => row.ambiguous), [true]);
});

test('trailing EPS stands in for forward EPS only when it moved at most ±50% in about a year', () => {
  const ttm = exchangeImpliedTtm({ date: AS_OF, close: 2140, pe: 21.78, citation: 'x' });
  assert.ok(typeof ttm !== 'string');
  // Illustrative prior print (not stored data): 1,500 / 25 = 60 -> 98.26 is +63.8%: unstable.
  assert.equal(trailingStability(ttm, { date: '2025-12-05', close: 1500, pe: 25 }).verdict, 'trailing_eps_unstable');
  const stable = trailingStability(ttm, { date: '2025-12-05', close: 1600, pe: 21 });
  assert.equal(stable.verdict, 'stable');
  assert.equal(stable.priorEps, 76.1905);
  assert.equal(trailingStability(ttm, { date: '2025-12-05', close: 1600, pe: null }).verdict, 'trailing_eps_unstable', 'loss then, profit now');
  assert.equal(trailingStability(ttm, { date: '2025-12-05', close: 1600, pe: undefined }).verdict, 'trailing_eps_unverified');
  assert.equal(trailingStability(ttm, null).verdict, 'trailing_eps_unverified');
  // Exactly at the limit passes.
  assert.equal(trailingStability({ ...ttm, eps: { bear: 15, base: 15, bull: 15 } }, { date: '2025-12-05', close: 100, pe: 10 }).verdict, 'stable');
  assert.equal(trailingStability({ ...ttm, eps: { bear: 5, base: 5, bull: 5 } }, { date: '2025-12-05', close: 100, pe: 10 }).verdict, 'stable');
});
