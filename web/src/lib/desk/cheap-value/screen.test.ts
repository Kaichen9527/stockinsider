import assert from 'node:assert/strict';
import test from 'node:test';
import { DESK_POLICY } from '../core/policy.ts';
import { cheapValueList, screenCheapValue, type CheapValueInput } from './screen.ts';

// 48 month-end observations with P/E 10..57. Nearest-rank p25 = index round(47 * 0.25) = 12 -> 22.
const history = Array.from({ length: 48 }, (_, i) => ({ date: `2021-01-${String(i + 1).padStart(2, '0')}`, pe: 10 + i }));

const base: CheapValueInput = {
  symbol: '2330',
  name: '測試股',
  trailingEps: 12,
  pe: 15,
  peHistory: history,
  marketMedianPe: 30,
  revenueYoy: [0.1, 0.2, 0.05],
  averageTurnoverTwd: 200_000_000,
  launched: false,
};

test('policy defaults match the owner-approved cheap-value criteria', () => {
  assert.equal(DESK_POLICY.cheapValue.ownHistoryPercentile, 25);
  assert.equal(DESK_POLICY.cheapValue.maxMarketMedianMultiple, 0.7);
  assert.equal(DESK_POLICY.cheapValue.revenueMonths, 3);
});

test('a cheap, non-launched stock passes and says it stays out of the Top 10', () => {
  const result = screenCheapValue(base);
  assert.equal(result.passes, true);
  assert.equal(result.launched, false);
  assert.equal(result.peBand?.p25, 22);
  assert.ok(result.reasons.some((reason) => reason.includes('不進 Top 10')));
});

test('negative EPS is excluded automatically with an explanation', () => {
  const result = screenCheapValue({ ...base, trailingEps: 'not_positive', pe: null });
  assert.equal(result.passes, false);
  assert.equal(result.exclusion, 'eps_not_positive');
  assert.equal(screenCheapValue({ ...base, trailingEps: -3 }).exclusion, 'eps_not_positive');
  assert.match(result.reasons[0], /週期性或轉機股/);
});

test('P/E above own 25th percentile or above 0.7x market median is excluded', () => {
  assert.equal(screenCheapValue({ ...base, pe: 23 }).exclusion, 'pe_above_own_history_percentile');
  assert.equal(screenCheapValue({ ...base, marketMedianPe: 20, pe: 15 }).exclusion, 'pe_above_market_multiple');
});

test('negative three-month revenue growth and thin liquidity are excluded', () => {
  assert.equal(screenCheapValue({ ...base, revenueYoy: [-0.2, -0.1, 0.05] }).exclusion, 'revenue_yoy_negative');
  assert.equal(screenCheapValue({ ...base, revenueYoy: [0.2, -0.1, -0.05] }).passes, true);
  assert.equal(screenCheapValue({ ...base, averageTurnoverTwd: 10_000_000 }).exclusion, 'liquidity_below_gate');
});

test('values exactly at a threshold pass despite binary rounding', () => {
  // 17 x 0.7 is 11.899999999999999 in floating point; the printed P/E 11.9 is "at" the limit.
  assert.equal(screenCheapValue({ ...base, marketMedianPe: 17, pe: 11.9 }).passes, true);
  assert.equal(screenCheapValue({ ...base, marketMedianPe: 17, pe: 11.91 }).exclusion, 'pe_above_market_multiple');
  // -30%, -28%, +58% average exactly 0% (not negative), but sum to a tiny negative float.
  assert.equal(screenCheapValue({ ...base, revenueYoy: [-0.3, -0.28, 0.58] }).passes, true);
  assert.equal(screenCheapValue({ ...base, revenueYoy: [-0.3, -0.28, 0.57999] }).exclusion, 'revenue_yoy_negative');
  assert.equal(screenCheapValue({ ...base, pe: 22, marketMedianPe: 40 }).passes, true, 'own p25 is inclusive');
  assert.equal(screenCheapValue({ ...base, averageTurnoverTwd: DESK_POLICY.launched.minAverageTurnoverTwd }).passes, true);
});

test('missing inputs are named gaps, never filled', () => {
  assert.equal(screenCheapValue({ ...base, revenueYoy: [0.1, null, 0.2] }).exclusion, 'revenue_missing');
  assert.equal(screenCheapValue({ ...base, peHistory: history.slice(0, 20) }).exclusion, 'pe_history_insufficient');
  assert.equal(screenCheapValue({ ...base, averageTurnoverTwd: null }).exclusion, 'liquidity_missing');
});

test('cheapValueList keeps passing stocks, launched or not, and reports exclusions separately', () => {
  const { list, excluded } = cheapValueList([base, { ...base, symbol: '1101', trailingEps: -1 }, { ...base, symbol: '2317', launched: true }]);
  assert.deepEqual(list.map((row) => row.symbol), ['2317', '2330']);
  assert.deepEqual(excluded.map((row) => row.symbol), ['1101']);
});
