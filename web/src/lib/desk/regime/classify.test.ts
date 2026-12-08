import assert from 'node:assert/strict';
import test from 'node:test';
import { createTradingCalendar } from '../core/calendar.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { classifyExposure, OVERSEAS_INDICES, type RegimeInputs } from './classify.ts';
import { exposureBanner, isReferenceOnly, NO_NEW_POSITIONS_BANNER, renderExposureSection, top10Heading } from './render.ts';

const END = '2026-12-07';
const SESSIONS = createTradingCalendar().lastTradingDays(END, 250);

/** A steady trend: `step` points per session, ending at 1000. */
const trend = (step: number) => SESSIONS.map((date, i) => ({ date, close: 1000 - step * (SESSIONS.length - 1 - i) }));
const series = (of: (index: number, fromEnd: number) => number) => SESSIONS.map((date, i) => ({ date, value: of(i, SESSIONS.length - 1 - i) }));

function inputs(direction: 1 | -1, overrides: Partial<RegimeInputs> = {}): RegimeInputs {
  const bars = trend(direction);
  return {
    tradingDate: END,
    sessions: SESSIONS,
    taiex: bars,
    tpex: bars,
    breadth: { numerator: direction > 0 ? 700 : 200, observed: 1000, eligible: 1000 },
    foreignFlows: series(() => direction * 1e9),
    margin: series(() => 300_000_000),
    futures: series((i) => -50_000 + direction * 2_000 * i),
    overseas: Object.fromEntries(OVERSEAS_INDICES.map((index) => [index.id, bars])),
    marketPe: series((i) => 20 - (direction * i) / 100),
    ...overrides,
  };
}

const factor = (call: ReturnType<typeof classifyExposure>, name: string) => {
  const found = call.factors.find((reading) => reading.factor.startsWith(name));
  assert.ok(found, `factor ${name}`);
  return found;
};

test('all factors supportive => normal, each with a reading, a date and its points', () => {
  const call = classifyExposure(inputs(1));
  assert.equal(call.level, 'normal');
  assert.equal(call.confidence, 1);
  assert.deepEqual(call.gaps, []);
  assert.equal(call.factors.length, 13);
  for (const reading of call.factors) {
    assert.notEqual(reading.value, null, reading.factor);
    assert.match(reading.date ?? '', /^\d{4}-\d{2}-\d{2}$/u, reading.factor);
    assert.ok(reading.contribution, reading.factor);
  }
  assert.equal(call.score, call.factors.reduce((sum, reading) => sum + (reading.points ?? 0), 0));
  assert.equal(factor(call, '加權指數趨勢').points, 3);
  assert.equal(factor(call, '櫃買指數趨勢').points, 3);
  assert.equal(factor(call, '市場寬度').points, 2);
  assert.equal(factor(call, '外資現貨').points, 1);
  assert.equal(factor(call, '外資台指期').points, 1);
});

test('both indices under MA60 and breadth under 35% => cash with the banner and a reference-only Top 10', () => {
  const call = classifyExposure(inputs(-1));
  assert.equal(call.level, 'cash');
  assert.equal(isReferenceOnly(call), true);
  assert.equal(exposureBanner(call), NO_NEW_POSITIONS_BANNER);
  assert.equal(top10Heading(call), 'Top 10（僅供參考）');
  const markdown = renderExposureSection(call, END);
  assert.match(markdown, /不建議新增部位/u);
  assert.match(markdown, /空手（cash）/u);
});

test('the cash rule needs all three conditions: breadth exactly 35% or one index above MA60 is reduced', () => {
  const breadth = (numerator: number) => ({ numerator, observed: 1000, eligible: 1000 });
  assert.equal(classifyExposure(inputs(-1, { breadth: breadth(349) })).level, 'cash');
  const atLine = classifyExposure(inputs(-1, { breadth: breadth(350) }));
  assert.equal(atLine.level, 'reduced');
  assert.equal(top10Heading(atLine), 'Top 10');
  assert.equal(exposureBanner(atLine), null);
  assert.equal(classifyExposure(inputs(-1, { tpex: trend(1) })).level, 'reduced');
  // Supportive optional factors never lift a breakdown out of cash.
  assert.equal(classifyExposure({ ...inputs(1), taiex: trend(-1), tpex: trend(-1), breadth: breadth(100) }).level, 'cash');
});

test('a high score is not `normal` while TAIEX is under MA60', () => {
  const call = classifyExposure({ ...inputs(1), taiex: trend(-1) });
  assert.ok(call.score! >= DESK_POLICY.market.normalMinScore);
  assert.equal(call.level, 'reduced');
});

test('missing optional factors keep the call, mark each gap and lower confidence', () => {
  const call = classifyExposure(inputs(1, { margin: [], futures: [], overseas: {}, marketPe: [], fetchFailures: { futures_oi: 'TAIFEX fetch failed: timeout' } }));
  assert.equal(call.level, 'normal');
  assert.equal(call.confidence, 0.6);
  const datasets = call.gaps.map((gap) => gap.dataset);
  for (const dataset of ['margin', 'futures_oi', 'valuation', 'overseas', 'overseas_sox']) assert.ok(datasets.includes(dataset), dataset);
  assert.equal(call.gaps.find((gap) => gap.dataset === 'futures_oi')!.reason, 'TAIFEX fetch failed: timeout');
  assert.equal(factor(call, '融資餘額').value, null);
  assert.equal(factor(call, '融資餘額').points, null);
  assert.match(renderExposureSection(call, END), /缺資料/u);
});

test('missing foreign flow is not core price data: still a level, with a bigger confidence cut', () => {
  const call = classifyExposure(inputs(1, { foreignFlows: series(() => 1).slice(0, -1) }));
  assert.equal(call.level, 'normal');
  assert.equal(call.confidence, 0.75);
  assert.equal(call.gaps[0].dataset, 'foreign_flow');
  assert.equal(call.gaps[0].lastSeen, SESSIONS.at(-2));
});

test('one overseas index missing scores the rest and deducts only its share', () => {
  const complete = inputs(1);
  const { sox: _sox, ...rest } = complete.overseas;
  const call = classifyExposure({ ...complete, overseas: rest });
  assert.equal(factor(call, '海外指數合計').value, '4/4 站上 MA20');
  assert.equal(call.confidence, 0.98);
});

test('the US bar of the trading date is not used (that session has not closed yet); Asia is', () => {
  const call = classifyExposure(inputs(1));
  assert.equal(factor(call, 'S&P 500').date, SESSIONS.at(-2));
  assert.equal(factor(call, '日經').date, END);
});

for (const [name, override, dataset] of [
  ['TAIEX has no bar for the day', { taiex: trend(1).slice(0, -1) }, 'index/TWSE'],
  ['TPEx history is too short', { tpex: trend(1).slice(-59) }, 'index/TPEx'],
  ['TAIEX history has a hole inside MA60', { taiex: trend(1).filter((bar) => bar.date !== SESSIONS.at(-30)) }, 'index/TWSE'],
  ['breadth is not computable', { breadth: null }, 'prices'],
  ['breadth covers too few stocks', { breadth: { numerator: 400, observed: 500, eligible: 1000 } }, 'prices'],
] as const) {
  test(`core price data missing (${name}) => unknown, naming the dataset`, () => {
    const call = classifyExposure(inputs(1, override));
    assert.equal(call.level, 'unknown');
    assert.equal(call.confidence, 0);
    assert.equal(call.score, null);
    assert.ok(call.gaps.some((gap) => gap.dataset === dataset), JSON.stringify(call.gaps));
    assert.match(renderExposureSection(call, END), /大盤無法判斷/u);
  });
}

test('margin: rising while the index falls counts against, falling while it rises counts for', () => {
  const rising = series((_, fromEnd) => 300_000_000 - fromEnd * 100_000);
  assert.equal(factor(classifyExposure(inputs(-1, { margin: rising })), '融資餘額').points, -1);
  const falling = series((_, fromEnd) => 300_000_000 + fromEnd * 100_000);
  assert.equal(factor(classifyExposure(inputs(1, { margin: falling })), '融資餘額').points, 1);
});

test('breadth reuses a 20-day average, matching the policy value', () => {
  // `breadthForRoster` has the 20 built in; a policy change must also change that call.
  assert.equal(DESK_POLICY.market.breadthMaDays, 20);
});

// ---------------------------------------------------------------- QA boundaries (STOCK-503)

test('`normal` starts exactly at the policy score; one point less is `reduced`', () => {
  // TAIEX up (+3), TPEx down (-3), neutral breadth: the remaining points come from optional factors.
  const base = inputs(1, { tpex: trend(-1), breadth: { numerator: 500, observed: 1000, eligible: 1000 }, marketPe: [], futures: [] });
  const atLine = classifyExposure(base);
  assert.equal(atLine.score, DESK_POLICY.market.normalMinScore);
  assert.equal(atLine.level, 'normal');
  const below = classifyExposure({ ...base, margin: [] });
  assert.equal(below.score, DESK_POLICY.market.normalMinScore - 1);
  assert.equal(below.level, 'reduced');
});

test('futures open interest scores only from a change of the full threshold', () => {
  const { futuresChangeContracts: threshold, futuresChangeDays: days } = DESK_POLICY.market;
  const points = (change: number) =>
    factor(classifyExposure(inputs(1, { futures: series((i) => -50_000 + (change / days) * i) })), '外資台指期').points;
  assert.equal(points(threshold), 1);
  assert.equal(points(threshold - 5), 0);
  assert.equal(points(-threshold), -1);
  assert.equal(points(-(threshold - 5)), 0);
});

test('overseas bars older than the stale limit are gaps; too few indices drop the whole group', () => {
  const stale = trend(1).filter((bar) => bar.date <= SESSIONS.at(-12)!);
  const call = classifyExposure(inputs(1, { overseas: Object.fromEntries(OVERSEAS_INDICES.map((index) => [index.id, stale])) }));
  assert.equal(call.level, 'normal');
  assert.match(call.gaps.find((gap) => gap.dataset === 'overseas_nikkei')!.reason, /too old/u);
  assert.equal(factor(call, '海外指數合計').points, null);
  assert.equal(call.confidence, 1 - DESK_POLICY.market.confidencePenaltyOptional);

  const two = classifyExposure(inputs(1, { overseas: { nikkei: trend(1), kospi: trend(1) } }));
  assert.ok(two.gaps.some((gap) => gap.dataset === 'overseas' && /only 2\/5/u.test(gap.reason)));
  assert.equal(two.confidence, 1 - DESK_POLICY.market.confidencePenaltyOptional);
});

test('market P/E: too few observations is a gap; the top of the range counts against', () => {
  const short = classifyExposure(inputs(1, { marketPe: series((i) => 15 + i / 100).slice(-(DESK_POLICY.market.peMinObservations - 1)) }));
  assert.ok(short.gaps.some((gap) => gap.dataset === 'valuation' && /observations/u.test(gap.reason)));
  const expensive = classifyExposure(inputs(1, { marketPe: series((i) => 15 + i / 100) }));
  assert.equal(factor(expensive, '大盤本益比').points, -1);
});

test('breadth coverage exactly at the minimum is trusted', () => {
  const eligible = 1000;
  const observed = eligible * DESK_POLICY.market.breadthMinCoverage;
  const call = classifyExposure(inputs(1, { breadth: { numerator: Math.round(observed * 0.7), observed, eligible } }));
  assert.notEqual(call.level, 'unknown');
  assert.equal(factor(call, '市場寬度').points, 2);
});

test('sessions that do not end on the trading date are refused', () => {
  assert.throws(() => classifyExposure(inputs(1, { sessions: SESSIONS.slice(0, -1) })), /sessions_must_end_on_trading_date/u);
});
