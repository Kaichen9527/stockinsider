/** Timing score: components with raw values and points, chips gaps without re-weighting, the 240-bar floor and the reference plan. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { kdj, macd } from 'indicatorts';
import { addCalendarDays } from '../core/time.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { latestKd, referencePlan, scoreTiming, TIMING_MAX_SCORE, type FlowSession, type MarginSession, type TimingBar } from './score.ts';

const START = '2025-01-01';

/** `count` bars, oldest first, closes from `closeAt(i)`, high/low +-1. */
function bars(count: number, closeAt: (i: number) => number, volumeAt: (i: number) => number = () => 1_000): TimingBar[] {
  return Array.from({ length: count }, (_, i) => {
    const close = closeAt(i);
    return { date: addCalendarDays(START, i), high: close + 1, low: close - 1, close, volume: volumeAt(i) };
  });
}

/** Steady uptrend with a shallow 3-day dip every 10 days (keeps RSI out of the extremes). */
const rising = (i: number) => 100 + i * 0.5 - (i % 10 >= 7 ? (i % 10 - 6) * 0.8 : 0);

function flows(list: readonly TimingBar[], foreign: number | null, trust: number | null): FlowSession[] {
  return list.slice(-DESK_POLICY.technical.chipsLongDays).map((bar) => ({ date: bar.date, foreignNet: foreign, trustNet: trust }));
}

function margin(list: readonly TimingBar[], start: number | null, end: number | null): MarginSession[] {
  const window = list.slice(-(DESK_POLICY.technical.chipsLongDays + 1));
  return window.map((bar, i) => ({ date: bar.date, marginBalance: i === 0 ? start : i === window.length - 1 ? end : 1_000 }));
}

const index = (list: readonly TimingBar[], closeAt: (i: number) => number) => list.map((bar, i) => ({ date: bar.date, close: closeAt(i) }));
const byName = (result: ReturnType<typeof scoreTiming>, prefix: string) => result.components.find((item) => item.name.startsWith(prefix))!;

test('max score is 100 (technical 70 + chips 30) from the policy points', () => {
  assert.equal(TIMING_MAX_SCORE, 100);
  const points = DESK_POLICY.technical.points;
  const chips = points.foreign_net_short[0] + points.foreign_net_long[0] + points.trust_net_short[0] + points.trust_net_long[0] + points.margin_change[0];
  assert.equal(chips, 30);
});

test('fewer than 240 bars => insufficient_history, no score, no components, no plan', () => {
  const list = bars(239, rising);
  const result = scoreTiming({ bars: list, index: index(list, () => 100), flows: flows(list, 1, 1), margin: margin(list, 100, 90) });
  assert.equal(result.state, 'insufficient_history');
  assert.equal(result.score, null);
  assert.equal(result.barCount, 239);
  assert.deepEqual(result.components, []);
  assert.equal(result.plan, null);
  assert.match(result.gaps[0].reason, /insufficient_history: 239 of 240/u);
});

test('all inputs present: every component has a raw value and points, total = sum of points', () => {
  // 262 bars: the last bar (i = 261) is not a dip day.
  const list = bars(262, rising, (i) => (i === 261 ? 3_000 : 1_000));
  const result = scoreTiming({ bars: list, index: index(list, () => 100), flows: flows(list, 500, 200), margin: margin(list, 1_000, 900) });
  assert.equal(result.state, 'scored');
  assert.equal(result.components.length, 15);
  for (const item of result.components) {
    assert.notEqual(item.points, null, `${item.name} should be scored`);
    assert.notEqual(item.rawValue, null, `${item.name} should carry its raw value`);
    assert.ok(item.maxPoints! >= item.points!);
    assert.ok(item.group === 'technical' || item.group === 'chips');
  }
  assert.equal(result.score, result.components.reduce((total, item) => total + item.points!, 0));
  assert.equal(result.score, result.technicalScore! + result.chipsScore!);
  assert.equal(result.maxAvailable, 100);
  assert.equal(result.chipsComplete, true);
  // Uptrend vs a flat index: trend and relative strength rules all pass.
  for (const name of ['trend_close_above_ma200', 'trend_ma200_rising_5d', 'relative_strength_20d', 'relative_strength_63d']) assert.equal(byName(result, name).points, 5, name);
  assert.equal(byName(result, 'ma_stack_5_20_60').rawValue, 3);
  assert.equal(byName(result, 'volume_ratio').points, 5);
  assert.equal(byName(result, 'volume_ratio').rawValue, 3);
  // Chips: net buyers both windows, margin fell 10% => full.
  assert.equal(byName(result, 'foreign_net_5d').rawValue, 2_500);
  assert.equal(byName(result, 'foreign_net_20d').rawValue, 10_000);
  assert.equal(byName(result, 'trust_net_20d').rawValue, 4_000);
  assert.equal(byName(result, 'margin_change_20d').rawValue, -0.1);
  assert.equal(byName(result, 'margin_change_20d').points, 10);
  assert.equal(result.chipsScore, 30);
});

test('MACD component uses indicatorts macd(12,26,9) and states the histogram sign', () => {
  const list = bars(260, rising);
  const result = scoreTiming({ bars: list, index: [], flows: [], margin: [] });
  const expected = macd(list.map((bar) => bar.close), { fast: 12, slow: 26, signal: 9 });
  const histogram = expected.macdLine.at(-1)! - expected.signalLine.at(-1)!;
  const component = byName(result, 'macd_12_26_9');
  assert.equal(component.rawValue, Math.round(histogram * 1e4) / 1e4);
  assert.match(component.detail!, /^(above_signal_above_zero|above_signal_below_zero|below_signal)：/u);
});

test('falling stock scores low on trend, relative strength and stack', () => {
  const list = bars(260, (i) => 300 - i * 0.6);
  const result = scoreTiming({ bars: list, index: index(list, () => 100), flows: flows(list, -10, -10), margin: margin(list, 1_000, 1_300) });
  for (const name of ['trend_close_above_ma200', 'trend_ma200_rising_5d', 'relative_strength_20d', 'relative_strength_63d', 'ma_stack', 'macd', 'kd', 'foreign_net', 'trust_net']) {
    assert.equal(byName(result, name).points, 0, name);
  }
  assert.equal(byName(result, 'margin_change_20d').rawValue, 0.3);
  assert.equal(byName(result, 'margin_change_20d').points, 0, 'margin up 30% while price falls = chasing');
});

test('missing chips: technical components still scored, chips marked as gaps, weight NOT redistributed', () => {
  const list = bars(260, rising);
  const full = scoreTiming({ bars: list, index: index(list, () => 100), flows: flows(list, 1, 1), margin: margin(list, 100, 90) });
  const missing = scoreTiming({
    bars: list,
    index: index(list, () => 100),
    flows: [],
    margin: [],
    chipsUnavailable: { institutional: 'institutional/TWSE not stored', margin: 'margin/TWSE not stored' },
  });
  const chips = missing.components.filter((item) => item.group === 'chips');
  assert.equal(chips.length, 5);
  for (const item of chips) {
    assert.equal(item.points, null);
    assert.ok(item.gap, `${item.name} must carry a gap`);
  }
  assert.equal(missing.chipsComplete, false);
  assert.equal(missing.chipsScore, 0);
  assert.equal(missing.technicalScore, full.technicalScore);
  assert.equal(missing.score, full.technicalScore, 'total = technical only; nothing scaled up');
  assert.equal(missing.maxScore, 100);
  assert.equal(missing.maxAvailable, 70);
  assert.ok(missing.gaps.some((item) => item.dataset === 'institutional:foreign_net_5d'));
});

test('one missing session in the window is a gap for that window only', () => {
  const list = bars(260, rising);
  const rows = flows(list, 10, 10);
  rows[0] = { ...rows[0], foreignNet: null };
  const result = scoreTiming({ bars: list, index: [], flows: rows, margin: margin(list, null, 900) });
  assert.equal(byName(result, 'foreign_net_5d').points, 5, 'the 5-day window does not reach the missing day');
  assert.equal(byName(result, 'foreign_net_20d').points, null);
  assert.match(byName(result, 'foreign_net_20d').gap!.reason, /foreignNet missing on 2025-08-29/u);
  assert.equal(byName(result, 'trust_net_20d').points, 5);
  assert.equal(byName(result, 'margin_change_20d').points, null);
  // Index not stored: relative strength is a gap, not zero.
  assert.equal(byName(result, 'relative_strength_20d').points, null);
  assert.equal(byName(result, 'relative_strength_20d').gap!.dataset, 'index');
});

test('RSI and KD grades follow the policy bands', () => {
  // Straight line up => RSI 100 (overheated) and K > D near the top.
  const list = bars(260, (i) => 100 + i);
  const result = scoreTiming({ bars: list, index: [], flows: [], margin: [] });
  assert.equal(byName(result, 'rsi_14').rawValue, 100);
  assert.equal(byName(result, 'rsi_14').points, 0);
  // Flat high-low range => KD is not computable: a gap, not a zero.
  const flat = Array.from({ length: 260 }, (_, i) => ({ date: addCalendarDays(START, i), high: 50, low: 50, close: 50, volume: 1 }));
  const flatResult = scoreTiming({ bars: flat, index: [], flows: [], margin: [] });
  assert.equal(byName(flatResult, 'kd').points, null);
});

test('reference plan: zone [max(close - ATR, MA20), close], stop = close - 2 x ATR, labelled research reference', () => {
  assert.deepEqual(referencePlan(100, 4, 97), {
    basis: 'research_reference',
    label: '研究參考，非交易指示',
    entryReference: 100,
    entryZone: { low: 97, high: 100 },
    stop: { price: 92, atr: 4, atrDays: 14, multiple: 2 },
  });
  assert.equal(referencePlan(100, 4, 90)!.entryZone.low, 96, 'MA20 farther than 1 ATR => ATR floor');
  assert.equal(referencePlan(100, 4, 105)!.entryZone.low, 96, 'MA20 above the close is ignored');
  assert.equal(referencePlan(100, null, 95), null);

  const list = bars(260, rising);
  const result = scoreTiming({ bars: list, index: [], flows: [], margin: [] });
  assert.equal(result.plan!.basis, 'research_reference');
  assert.equal(result.plan!.entryZone.high, list.at(-1)!.close);
  assert.ok(result.plan!.stop.price < result.plan!.entryZone.low);
  assert.equal(result.plan!.stop.atrDays, 14);
});

test('exactly 240 bars is scored with every technical component computable', () => {
  const list = bars(240, rising);
  const result = scoreTiming({ bars: list, index: index(list, () => 100), flows: flows(list, 1, 1), margin: margin(list, 100, 90) });
  assert.equal(result.state, 'scored');
  assert.deepEqual(result.components.filter((item) => item.points === null).map((item) => item.name), []);
  assert.ok(result.plan);
});

test('latestKd equals indicatorts kdj(9,3,3) on clean data', () => {
  const list = bars(262, (i) => 100 + 10 * Math.sin(i / 7) + i * 0.1);
  const highs = list.map((bar) => bar.high + (bar.date.endsWith('5') ? 0.7 : 0));
  const lows = list.map((bar) => bar.low);
  const closes = list.map((bar) => bar.close);
  const reference = kdj(highs, lows, closes, { rPeriod: 9, kPeriod: 3, dPeriod: 3 });
  const latest = latestKd(highs, lows, closes, DESK_POLICY.technical.kd)!;
  assert.ok(Math.abs(latest.k - reference.k.at(-1)!) < 1e-9);
  assert.ok(Math.abs(latest.d - reference.d.at(-1)!) < 1e-9);
});

test('a one-price session early in the history does not turn KD into a gap', () => {
  // indicatorts kdj keeps running sums: a flat first bar (high = low) makes RSV 0/0 and
  // would poison every later K and D, silently costing the stock the KD points.
  const list = bars(262, rising).map((bar, i) => (i === 0 ? { ...bar, high: bar.close, low: bar.close } : bar));
  assert.ok(Number.isNaN(kdj(list.map((bar) => bar.high), list.map((bar) => bar.low), list.map((bar) => bar.close)).k.at(-1)));
  const result = scoreTiming({ bars: list, index: index(list, () => 100), flows: flows(list, 1, 1), margin: margin(list, 100, 90) });
  const kd = byName(result, 'kd_');
  assert.notEqual(kd.points, null);
  assert.equal(kd.gap, undefined);
});

test('a flat high-low range in the latest KD windows is a gap', () => {
  const list = bars(262, rising).map((bar, i) => (i >= 262 - 9 ? { ...bar, high: 200, low: 200, close: 200 } : bar));
  const kd = byName(scoreTiming({ bars: list, index: index(list, () => 100), flows: [], margin: [] }), 'kd_');
  assert.equal(kd.points, null);
  assert.match(kd.gap!.reason, /flat high-low range/u);
});

test('rubric boundaries: margin +10% is partial, zero net flow scores 0, volume ratio exactly 1.2 is full', () => {
  const list = bars(260, rising, (i) => (i === 259 ? 1_200 : 1_000));
  const zeroFlows = flows(list, 0, 0);
  const marginPoints = (start: number, end: number) => byName(scoreTiming({ bars: list, index: [], flows: zeroFlows, margin: margin(list, start, end) }), 'margin_change_20d');
  // Exactly +10% sits inside the partial band (<= +10%), with any lot base.
  for (const [start, end] of [[1_000, 1_100], [3_000, 3_300], [700, 770]]) {
    const item = marginPoints(start, end);
    assert.equal(item.rawValue, 0.1);
    assert.equal(item.points, DESK_POLICY.technical.points.margin_change[1], `${start} -> ${end} is +10%`);
  }
  assert.equal(marginPoints(1_000, 1_101).points, 0, 'just above +10% is chasing');
  assert.equal(marginPoints(1_000, 1_000).points, 10, 'unchanged margin is full');
  assert.equal(marginPoints(0, 5).rawValue, 'from_zero');
  assert.equal(marginPoints(0, 5).points, 0);

  const result = scoreTiming({ bars: list, index: [], flows: zeroFlows, margin: margin(list, 1_000, 900) });
  for (const name of ['foreign_net_5d', 'foreign_net_20d', 'trust_net_5d', 'trust_net_20d']) {
    assert.equal(byName(result, name).rawValue, 0);
    assert.equal(byName(result, name).points, 0, `${name}: net must be > 0`);
  }
  assert.equal(byName(result, 'volume_ratio').rawValue, 1.2);
  assert.equal(byName(result, 'volume_ratio').points, 5);
});
