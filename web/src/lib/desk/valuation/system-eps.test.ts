/** System forward EPS (STOCK-527): coverage threshold, cutoff, recomputation and the 15% line on a system EPS. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays } from '../core/time.ts';
import { valueStock } from './anchored.ts';
import { QUARTER_ENDS, quarterlyFacts } from './facts.test-fixture.ts';
import { peBandFrom, type PeObservation } from './pe-history.ts';
import { buildSystemEps, factsKnownBy, readFinancialFacts } from './system-eps.ts';

const CUTOFF = '2026-12-07';

function build(facts = quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625 }), cutoff = CUTOFF, close: number | null = 100) {
  return buildSystemEps({ symbol: '1111', facts, cutoff, close });
}

test('eight adjacent reported quarters give a positive next-four-quarter EPS with its formula, assumptions and fingerprint', () => {
  const result = build();
  assert.ok(result.estimate, JSON.stringify(result.gap));
  const e = result.estimate;
  assert.equal(e.origin, 'forward_earnings_bridge');
  assert.equal(e.basis, 'next_four_quarters');
  assert.equal(e.period, '2026-10-01..2027-09-30');
  assert.equal(e.eps.base, 6.25);
  assert.ok(e.eps.bear < e.eps.base && e.eps.base < e.eps.bull);
  assert.equal(e.date, '2026-11-09', 'date = last filing used');
  assert.equal(e.system!.label, '系統估算');
  assert.match(e.system!.formula, /預估歸屬普通股淨利 6250 ÷ 稀釋加權股數 1000 = EPS 6\.25/u);
  assert.match(e.system!.formula, /Forward P\/E = 收盤 100 ÷ 6\.25 = 16/u);
  assert.equal(e.system!.cutoff, CUTOFF);
  assert.equal(e.system!.factsUsed, 48);
  assert.ok(e.system!.assumptions.some((a) => a.key === 'revenue_growth'));
  assert.match(e.system!.fingerprint, /^[0-9a-f]{64}$/u);
});

test('coverage threshold, both sides: seven quarters is a named gap, eight is a value', () => {
  const seven = build(quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625, quarters: QUARTER_ENDS.slice(1) }));
  assert.equal(seven.estimate, undefined);
  assert.equal(seven.gap!.reason, 'system_eps_insufficient');
  assert.ok(seven.gap!.detail.includes('eight_consecutive_fiscal_quarters_required'));
  assert.ok(build(quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625, quarters: QUARTER_ENDS })).estimate);
});

test('coverage: a missing middle quarter is not "eight rows" — adjacency is required', () => {
  const gapped = QUARTER_ENDS.filter((end) => end !== '2025-12-31');
  const result = build(quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625, quarters: gapped }));
  assert.equal(result.gap!.reason, 'system_eps_insufficient');
});

test('cutoff: a fact filed after the cutoff day is dropped; filed on the cutoff day it is kept', () => {
  const lastQuarter = (published: string | null) => quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625, publishedOn: { '2026-09-30': published } });
  const onDay = build(lastQuarter(CUTOFF));
  assert.ok(onDay.estimate, 'published on the cutoff day itself is known that evening');
  assert.equal(onDay.estimate.system!.factsExcludedAfterCutoff, 0);
  const nextDay = build(lastQuarter(addCalendarDays(CUTOFF, 1)));
  assert.equal(nextDay.estimate, undefined);
  assert.equal(nextDay.gap!.factsExcludedAfterCutoff, 6);
  const unknown = build(lastQuarter(null));
  assert.equal(unknown.gap!.factsExcludedAfterCutoff, 6, 'no publication date => cannot show it was public => excluded');
  assert.deepEqual(factsKnownBy([], CUTOFF), { kept: [], excluded: 0 });
});

test('cutoff: no fact is known => insufficient with the reason, not a throw', () => {
  const none = build(quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625, lagDays: 1000 }));
  assert.equal(none.gap!.reason, 'system_eps_insufficient');
  assert.deepEqual(none.gap!.detail, ['no_facts_published_on_or_before_cutoff']);
});

test('cutoff: filing timestamps are validated and compared in Taipei time', () => {
  const lastQuarter = (published: string) => quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625, publishedOn: { '2026-09-30': published } });
  const onDay = build(lastQuarter('2026-12-07T15:59:59Z'));
  assert.equal(onDay.estimate?.date, CUTOFF);
  for (const published of ['2026-12-07T16:00:00Z', '2026-12-07 not a timestamp']) {
    const result = build(lastQuarter(published));
    assert.equal(result.estimate, undefined, published);
    assert.equal(result.gap?.factsExcludedAfterCutoff, 6, published);
  }
});

test('recompute: the same cutoff gives the same estimate; later facts and a later quarter do not change it', () => {
  const base = quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625 });
  const first = build(base).estimate!;
  const again = build([...base].reverse()).estimate!;
  assert.deepEqual(again.eps, first.eps);
  assert.equal(again.system!.fingerprint, first.system!.fingerprint, 'input order does not matter');
  // A ninth quarter (very different EPS) filed after the cutoff, plus a restatement filed later.
  const later = quarterlyFacts({ symbol: '1111', quarterlyEps: 9, quarters: ['2026-12-31'], publishedOn: { '2026-12-31': '2027-02-20' } });
  const restated = base.map((fact) => (fact.factId.endsWith('2026-06-30') && fact.factKey === 'quarterly_revenue' ? { ...fact, value: 1, filingPublishedAt: '2026-12-30' } : fact));
  const withLater = build([...base, ...later, ...restated.filter((fact) => fact.filingPublishedAt === '2026-12-30').map((fact) => ({ ...fact, factId: `${fact.factId}:r` }))]).estimate!;
  assert.deepEqual(withLater.eps, first.eps);
  assert.equal(withLater.system!.fingerprint, first.system!.fingerprint);
  assert.ok(withLater.system!.factsExcludedAfterCutoff > 0);
  // Moving the cutoff past those filings does change the inputs (and the fingerprint).
  const rolled = build([...base, ...later], '2027-03-01');
  assert.notEqual(rolled.estimate?.system?.fingerprint, first.system!.fingerprint);
});

test('staleness boundary: the latest reported quarter may be 200 days old, not 201', () => {
  assert.equal(DESK_POLICY.valuation.systemEpsMaxLatestQuarterAgeDays, 200);
  const facts = quarterlyFacts({ symbol: '1111', quarterlyEps: 1.5625 });
  assert.ok(build(facts, '2027-04-18').estimate, '2026-09-30 + 200 days');
  const stale = build(facts, '2027-04-19');
  assert.equal(stale.gap!.reason, 'system_eps_stale');
  assert.match(stale.gap!.detail[0], /201 days/u);
});

test('a loss-making company gives no fabricated positive EPS: the valuation is null non_positive_eps', () => {
  const loss = build(quarterlyFacts({ symbol: '1111', quarterlyEps: -1 }));
  // Either the bridge refuses (named gap) or its EPS is not positive; neither may reach a target.
  const history: PeObservation[] = Array.from({ length: 60 }, (_, i) => ({ date: `${2021 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-28`, pe: 20 }));
  const valued = valueStock({ asOf: CUTOFF, close: 100, peHistory: { observations: history, blankMonths: 0 }, sourceRows: [], mechanical: 'non_positive_eps', system: loss.estimate ?? loss.gap });
  assert.equal(valued.valuation, null);
  assert.ok(['non_positive_eps', 'system_eps_insufficient'].includes(valued.nullReason!), valued.nullReason ?? '');
});

test('the 15% line on a system EPS: 15.006% in, 14.995% out (unrounded)', () => {
  const history: PeObservation[] = Array.from({ length: 60 }, (_, i) => ({ date: `${2021 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-28`, pe: 20 }));
  assert.equal(peBandFrom(history)!.p50, 20);
  const system = build().estimate!; // base EPS 6.25 x P/E 20 = 125
  const at = (close: number) => valueStock({ asOf: CUTOFF, close, peHistory: { observations: history, blankMonths: 0 }, sourceRows: [], mechanical: 'no_exchange_pe', system }).valuation!;
  assert.equal(at(108.69).passesGate, true, '125 / 108.69 - 1 = +15.006%');
  assert.equal(at(108.7).passesGate, false, '125 / 108.7 - 1 = +14.995%');
  assert.equal(at(108.7).baseUpside, 0.15, 'the displayed upside rounds to 15.0% and still does not pass');
  assert.equal(at(108.69).epsClass, 'system');
  const justBelow = build(quarterlyFacts({ symbol: '1111', quarterlyEps: 1.43749 })).estimate!;
  const result = valueStock({ asOf: CUTOFF, close: 100, peHistory: { observations: history, blankMonths: 0 }, sourceRows: [], mechanical: 'no_exchange_pe', system: justBelow });
  assert.equal(result.valuation!.passesGate, false, 'EPS 5.74996 must not be rounded to 5.75 before applying the gate');
});

function tempDataDir(): DeskDataDir {
  return ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-facts-'))), 'desk') } });
}

test('reading the facts file: absent = null, malformed rows are reported and skipped, bad JSON is named', () => {
  const dataDir = tempDataDir();
  assert.deepEqual(readFinancialFacts(dataDir, '1111'), { facts: null, errors: [] });
  const good = quarterlyFacts({ symbol: '1111', quarterlyEps: 1 }).slice(0, 2);
  writeDeskFile(dataDir, 'financials/facts/1111.json', JSON.stringify([...good, { factId: 'x', factKey: 'k', periodEnd: 'nope', value: 'NaN' }]));
  const read = readFinancialFacts(dataDir, '1111');
  assert.equal(read.facts!.length, 2);
  assert.deepEqual(read.errors, ['financials/facts/1111.json[2]: invalid periodEnd, value']);
  writeDeskFile(dataDir, 'financials/facts/2222.json', '[{"x":');
  assert.match(readFinancialFacts(dataDir, '2222').errors[0], /financials\/facts\/2222\.json: not valid JSON/u);
  writeDeskFile(dataDir, 'financials/facts/3333.json', '{}');
  assert.match(readFinancialFacts(dataDir, '3333').errors[0], /expected a JSON array/u);
});
