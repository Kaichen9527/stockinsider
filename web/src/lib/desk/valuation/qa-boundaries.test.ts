/**
 * QA boundary cases for the anchored valuation (STOCK-511) that the main suites
 * do not pin: adjustable gate, source-age edge, bridge EPS basis and ordering,
 * invalid P/E prints, a broken hand-entered estimates file, and the report text.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { valueStock } from './anchored.ts';
import { bridgeEstimate, judgeSourceEstimate, type EpsEstimate, type ForwardBridgeLike, type SourceEstimateInput, type TrailingCheck } from './eps.ts';
import { peBandFrom, type PeObservation } from './pe-history.ts';
import { renderValuation } from './render.ts';
import { ESTIMATES_PATH, readEstimateInputs, type ValuationDocument } from './run.ts';

const AS_OF = '2026-12-07';

function history(count: number, values = [14, 16, 18, 20, 22, 24, 26]): PeObservation[] {
  return Array.from({ length: count }, (_, index) => {
    const month = 2026 * 12 + 10 - (count - 1 - index);
    return { date: `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}-28`, pe: values[index % values.length] };
  });
}

function ttm(eps: number): EpsEstimate {
  return {
    kind: 'mechanical', origin: 'exchange_implied_ttm', basis: 'trailing_four_quarters', period: `TTM@${AS_OF}`,
    eps: { bear: eps, base: eps, bull: eps }, date: AS_OF, citation: 'TWSE official P/E', quote: null, shares: null,
  };
}

function bridge(start: string, end: string, eps: { bear: number; base: number; bull: number }): ForwardBridgeLike {
  const row = (value: number) => ({ dilutedEps: value, dilutedShares: 25_930_380_458, netIncome: value * 25_930_380_458 });
  return {
    status: 'complete', forecastPeriod: { start, end },
    scenarios: { bear: row(eps.bear), base: row(eps.base), bull: row(eps.bull) },
    actual: { latestDilutedShares: 25_930_380_458 }, factIds: ['f1', 'f2'],
  };
}

test('the 15% gate is a policy value: 8% upside passes a 5% gate and fails the default', () => {
  const peHistory = { observations: history(70), blankMonths: 0 }; // p50 = 20
  const system = { ...ttm(5.4), origin: 'forward_earnings_bridge' as const, basis: 'next_four_quarters' as const, period: '2026-10-01..2027-09-30' };
  const input = { asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: 'no_exchange_pe' as const, system }; // base 108
  assert.equal(valueStock(input).valuation!.passesGate, false);
  // DESK_POLICY is `as const`; an edited policy file is the same shape with another number.
  const loose = valueStock(input, { ...DESK_POLICY.valuation, minBaseUpside: 0.05 } as unknown as typeof DESK_POLICY.valuation);
  assert.equal(loose.valuation!.gate, 0.05);
  assert.equal(loose.valuation!.passesGate, true);
});

test('source age edge: exactly the policy limit is usable, one day more is stale', () => {
  const base: SourceEstimateInput = {
    symbol: '2330', origin: 'broker', publishedDate: '2026-06-10', url: 'https://example.invalid/b', quote: 'q',
    period: '2027', basis: 'estimate', eps: { low: 100, high: 110 }, pe: null,
  };
  assert.equal(DESK_POLICY.valuation.sourceEstimateMaxAgeDays, 180);
  assert.equal(judgeSourceEstimate(base, AS_OF).usable, true, '2026-06-10 -> 2026-12-07 = 180 days');
  assert.equal(judgeSourceEstimate({ ...base, publishedDate: '2026-06-09' }, AS_OF).reason, 'stale');
});

test('bridge EPS: next four quarters with same-period shares; a half-year bridge is refused, not annualised', () => {
  const four = bridgeEstimate(bridge('2026-10-01', '2027-09-30', { bear: 60, base: 70, bull: 80 }), '2026-11-14');
  assert.ok(four);
  assert.equal(four.basis, 'next_four_quarters');
  assert.equal(four.shares!.period, four.period, 'share count belongs to the forecast period');
  assert.equal(bridgeEstimate(bridge('2026-10-01', '2027-03-31', { bear: 30, base: 35, bull: 40 }), '2026-11-14'), null);
});

test('bridge scenarios that are not ordered give scenario_not_ordered, never a reordered target', () => {
  // p25/p50/p75 = 16/20/24: bear 100 x 16 = 1600 > base 70 x 20 = 1400.
  const mixed = bridgeEstimate(bridge('2026-10-01', '2027-09-30', { bear: 100, base: 70, bull: 80 }), '2026-11-14')!;
  const result = valueStock({ asOf: AS_OF, close: 1000, peHistory: { observations: history(60), blankMonths: 0 }, sourceRows: [], mechanical: 'no_exchange_pe', system: mixed });
  assert.equal(result.valuation, null);
  assert.equal(result.nullReason, 'scenario_not_ordered');
  assert.equal(result.mechanical, null);
});

test('P/E band: zero, negative and NaN prints do not count toward the 48 minimum', () => {
  const observations = [...history(47), { date: '2022-01-28', pe: 0 }, { date: '2021-12-28', pe: -3 }, { date: '2021-11-28', pe: Number.NaN }];
  assert.equal(peBandFrom(observations), null);
  assert.equal(peBandFrom([...observations, { date: '2021-10-28', pe: 18 }])!.sampleSize, 48);
});

function tempDataDir(): DeskDataDir {
  return ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-valuation-qa-'))), 'desk') } });
}

test('a hand-entered estimates file that is not JSON fails loudly and names the file', () => {
  const dataDir = tempDataDir();
  writeDeskFile(dataDir, ESTIMATES_PATH, '[{"symbol": "2330",]');
  assert.throws(() => readEstimateInputs(dataDir), /desk_valuation_estimates_invalid_json: sources\/estimates\.json/u);
  writeDeskFile(dataDir, ESTIMATES_PATH, JSON.stringify([{ symbol: '2330', origin: 'broker', publishedDate: '2026-12-01', basis: 'estimate', period: '2027', eps: { low: 9, high: 8 }, pe: null }]));
  assert.deepEqual(readEstimateInputs(dataDir).errors, [`${ESTIMATES_PATH}[0]: invalid eps`], 'low > high is reported, not swapped');
});

test('report: a turnaround (blank P/E a year ago) is named, not shown as a missing comparison', () => {
  const entry = (symbol: string, trailingCheck: TrailingCheck) => ({
    symbol, name: symbol, board: 'TWSE', stage: 'momentum_only', launchTrigger: null, top10Eligible: false, flags: [],
    valuation: null, nullReason: trailingCheck.verdict, missingInput: 'forward EPS', peSampleSize: 60, peBlankMonths: 0,
    mechanical: null, mechanicalGap: trailingCheck.verdict, trailingCheck, sourceRows: [],
  });
  const markdown = renderValuation({
    tradingDate: AS_OF, policyVersion: 'test', gate: 0.15, promoted: [], belowGate: [], gaps: [], inputErrors: [], counts: { launched: 2 },
    peHistory: { sampling: 'month_end', windowMonths: 60, monthEndsStored: 60, from: '2022-01-26', to: AS_OF },
    momentumOnly: [
      entry('1303', { priorDate: '2025-12-05', priorEps: null, change: null, verdict: 'trailing_eps_unstable' }),
      entry('1101', { priorDate: null, priorEps: null, change: null, verdict: 'trailing_eps_unverified' }),
    ],
  } as unknown as ValuationDocument);
  assert.match(markdown, /1303 .*2025-12-05 官方本益比空白（當時近四季 EPS ≤ 0），轉盈不視為穩定/u);
  assert.match(markdown, /1101 .*近四季 EPS 無法與 一年前 比對/u);
});
