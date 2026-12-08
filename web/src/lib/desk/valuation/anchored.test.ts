/** Anchored valuation of one stock: band, parity with the legacy helper, null reasons and the gate. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildForwardEarningsScenario } from '../../candidate-valuation.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { valueStock } from './anchored.ts';
import { exchangeImpliedTtm, judgeSourceRows, type EpsEstimate, type SourceEstimateInput } from './eps.ts';
import { monthEndDates, peBandFrom, type PeObservation } from './pe-history.ts';

const AS_OF = '2026-12-07';

/** `count` month-end observations ending 2026-11, P/E cycling through `values`. */
function history(count: number, values = [14, 16, 18, 20, 22, 24, 26]): PeObservation[] {
  return Array.from({ length: count }, (_, index) => {
    const month = 2026 * 12 + 10 - (count - 1 - index);
    const date = `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}-28`;
    return { date, pe: values[index % values.length] };
  });
}

function mechanical(eps: number): EpsEstimate {
  return {
    kind: 'mechanical', origin: 'exchange_implied_ttm', basis: 'trailing_four_quarters', period: `TTM@${AS_OF}`,
    eps: { bear: eps, base: eps, bull: eps }, date: AS_OF, citation: 'TWSE official P/E', quote: null, shares: null,
  };
}

function source(overrides: Partial<SourceEstimateInput> = {}) {
  return judgeSourceRows([{
    symbol: '2330', origin: 'owner_worksheet', publishedDate: '2026-11-20', url: 'https://example.invalid/w', quote: 'test fixture',
    period: '2027', basis: 'estimate', eps: { low: 110, high: 120 }, pe: { low: 24, high: 24 }, ...overrides,
  }], AS_OF);
}

test('month-end sampling keeps one date per calendar month', () => {
  assert.deepEqual(monthEndDates(['2026-11-03', '2026-11-30', '2026-12-01', '2026-12-07', '2026-10-30']), ['2026-10-30', '2026-11-30', '2026-12-07']);
});

test('the band matches buildForwardEarningsScenario (candidate-valuation.ts) under the default policy', () => {
  const observations = history(60, [12.5, 30, 17.25, 21, 9.8, 26.4, 15, 19.9, 23.3]);
  const eps = { bear: 8, base: 9, bull: 10 };
  const ours = valueStock({ asOf: AS_OF, close: 150, peHistory: { observations, blankMonths: 0 }, sourceRows: [], mechanical: { ...mechanical(9), eps } });
  const legacy = buildForwardEarningsScenario({ price: 150, bearEps: 8, baseEps: 9, bullEps: 10, historicalPeRatios: observations.map((row) => row.pe) })!;
  assert.ok(ours.valuation && legacy);
  const targets = Object.fromEntries(ours.valuation.scenarios.map((row) => [row.scenario, row.target]));
  assert.equal(targets.bear, Math.round(legacy.bearTarget * 100) / 100);
  assert.equal(targets.base, Math.round(legacy.baseTarget * 100) / 100);
  assert.equal(targets.bull, Math.round(legacy.bullTarget * 100) / 100);
  assert.equal(ours.valuation.peBand.sampleSize, legacy.historicalSampleCount);
  assert.equal(ours.valuation.peBand.p50, legacy.baseMultiple);
  assert.equal(Math.round(ours.valuation.baseUpside * 1e4) / 1e2, Math.round(legacy.baseUpsidePct * 1e2) / 1e2);
});

test('fewer than 48 month-end P/E prints => valuation null with insufficient_pe_history and the sample size', () => {
  assert.equal(DESK_POLICY.valuation.minPeObservations, 48);
  const short = valueStock({ asOf: AS_OF, close: 100, peHistory: { observations: history(47), blankMonths: 2 }, sourceRows: source(), mechanical: mechanical(5) });
  assert.equal(short.valuation, null);
  assert.equal(short.nullReason, 'insufficient_pe_history');
  assert.equal(short.missingInput, 'own month-end P/E history');
  assert.equal(short.peSampleSize, 47);
  assert.equal(short.peBlankMonths, 2);

  const enough = valueStock({ asOf: AS_OF, close: 100, peHistory: { observations: history(48), blankMonths: 0 }, sourceRows: [], mechanical: mechanical(5) });
  assert.ok(enough.valuation);
  assert.equal(enough.valuation.peBand.sampleSize, 48);
  assert.equal(enough.valuation.peBandRange.sampling, 'month_end');
});

test('targets are scenario EPS x the own 25/50/75th percentile P/E, with upside vs the close', () => {
  const result = valueStock({ asOf: AS_OF, close: 100, peHistory: { observations: history(70), blankMonths: 0 }, sourceRows: [], mechanical: mechanical(5) });
  const v = result.valuation!;
  assert.deepEqual(v.peBand, { p25: 16, p50: 20, p75: 24, sampleSize: 70 });
  assert.deepEqual(v.scenarios.map((row) => [row.scenario, row.eps, row.pe, row.target, row.upside]), [
    ['bear', 5, 16, 80, -0.2],
    ['base', 5, 20, 100, 0],
    ['bull', 5, 24, 120, 0.2],
  ]);
  assert.equal(v.eps.basis, 'trailing_four_quarters');
  assert.equal(v.passesGate, false);
});

test('non-positive EPS => valuation null, nothing fabricated', () => {
  const peHistory = { observations: history(60), blankMonths: 0 };
  const noTtm = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: 'non_positive_eps' });
  assert.equal(noTtm.valuation, null);
  assert.equal(noTtm.nullReason, 'non_positive_eps');
  const negativeSource = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: source({ eps: { low: -1, high: 2 } }), mechanical: mechanical(5) });
  assert.equal(negativeSource.valuation, null);
  assert.equal(negativeSource.nullReason, 'non_positive_eps');
  const zero = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: mechanical(0) });
  assert.equal(zero.nullReason, 'non_positive_eps');
  const nothing = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: 'no_exchange_pe' });
  assert.equal(nothing.nullReason, 'no_eps_estimate');
  const noClose = valueStock({ asOf: AS_OF, close: null, peHistory, sourceRows: [], mechanical: mechanical(5) });
  assert.equal(noClose.nullReason, 'no_latest_close');
});

test('a dated, cited source EPS is the base case; the mechanical row stays beside it', () => {
  const result = valueStock({ asOf: AS_OF, close: 2140, peHistory: { observations: history(60), blankMonths: 0 }, sourceRows: source(), mechanical: mechanical(98.2553) });
  const v = result.valuation!;
  assert.equal(v.eps.kind, 'source');
  assert.equal(v.eps.basis, 'fiscal_year');
  assert.equal(v.eps.period, '2027');
  assert.equal(v.epsDate, '2026-11-20');
  assert.equal(v.eps.citation, 'https://example.invalid/w');
  assert.deepEqual(v.scenarios.map((row) => row.eps), [110, 115, 120]);
  assert.ok(result.mechanical, 'mechanical row computed too');
  assert.equal(result.mechanical.estimate.basis, 'trailing_four_quarters');
  assert.deepEqual(result.sourceRows[0].impliedTarget, { low: 2640, high: 2880 });

  const uncited = valueStock({ asOf: AS_OF, close: 2140, peHistory: { observations: history(60), blankMonths: 0 }, sourceRows: source({ url: null }), mechanical: mechanical(98.2553) });
  assert.equal(uncited.valuation!.eps.kind, 'mechanical', 'an uncited source estimate is shown, not used');
  assert.equal(uncited.sourceRows[0].reason, 'missing_citation');
});

test('gate: base upside 8% is not promoted; exactly 15% is', () => {
  const peHistory = { observations: history(70), blankMonths: 0 }; // p50 = 20
  const below = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: mechanical(5.4) });
  assert.equal(below.valuation!.baseUpside, 0.08);
  assert.equal(below.valuation!.gate, 0.15);
  assert.equal(below.valuation!.passesGate, false);
  const at = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: mechanical(5.75) });
  assert.equal(at.valuation!.baseUpside, 0.15);
  assert.equal(at.valuation!.passesGate, true);
});

test('gate: an upside that only rounds to 15% (+14.996%) is not promoted', () => {
  const peHistory = { observations: history(70), blankMonths: 0 }; // p50 = 20
  const near = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: mechanical(5.7498) }); // 114.996
  assert.equal(near.valuation!.baseUpside, 0.15, 'displayed upside is rounded');
  assert.equal(near.valuation!.passesGate, false, 'the gate uses the unrounded upside');
});

test('台積電 2026-12-07 on its own trailing basis: the official P/E 21.78 against a band is the whole story', () => {
  const ttm = exchangeImpliedTtm({ date: AS_OF, close: 2140, pe: 21.78, citation: 'TWSE official P/E 2026-12-07' });
  assert.ok(typeof ttm !== 'string');
  const result = valueStock({ asOf: AS_OF, close: 2140, peHistory: { observations: history(60), blankMonths: 0 }, sourceRows: [], mechanical: ttm });
  const base = result.valuation!.scenarios[1];
  // base = TTM EPS x P50 = close x (P50 / current P/E): no growth is assumed for the mechanical row.
  assert.equal(base.upside, Math.round((20 / 21.78 - 1) * 1e4) / 1e4);
  assert.equal(peBandFrom(history(60))!.p50, 20);
});

test('an unstable trailing EPS without a source estimate is momentum-only; a cited source still values it', () => {
  const peHistory = { observations: history(60), blankMonths: 0 };
  const unstable = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: [], mechanical: 'trailing_eps_unstable' });
  assert.equal(unstable.valuation, null);
  assert.equal(unstable.nullReason, 'trailing_eps_unstable');
  assert.match(unstable.missingInput!, /forward EPS/u);
  const sourced = valueStock({ asOf: AS_OF, close: 100, peHistory, sourceRows: source({ eps: { low: 5, high: 6 } }), mechanical: 'trailing_eps_unstable' });
  assert.equal(sourced.valuation!.eps.kind, 'source');
});
