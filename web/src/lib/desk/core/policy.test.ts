import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprint } from './format.ts';
import { DESK_POLICY, DESK_POLICY_VERSION } from './policy.ts';

test('policy carries the owner-approved thresholds', () => {
  assert.equal(DESK_POLICY.launched.windowTradingDays, 10);
  assert.equal(DESK_POLICY.launched.breakoutHighDays, 25);
  assert.equal(DESK_POLICY.launched.volumeRatioMin, 1.4);
  assert.equal(DESK_POLICY.launched.volumeAverageDays, 50);
  assert.equal(DESK_POLICY.launched.minAverageTurnoverTwd, 50_000_000);
  assert.equal(DESK_POLICY.launched.turnoverAverageDays, 20);
  assert.equal(DESK_POLICY.valuation.minBaseUpside, 0.15);
  assert.equal(DESK_POLICY.valuation.minPeObservations, 48);
  assert.equal(DESK_POLICY.valuation.peSampling, 'month_end');
  assert.deepEqual([DESK_POLICY.valuation.bearPercentile, DESK_POLICY.valuation.basePercentile, DESK_POLICY.valuation.bullPercentile], [25, 50, 75]);
  assert.equal(DESK_POLICY.sources.freshnessDays, 30);
  assert.equal(DESK_POLICY.sources.catalystWindowMonths, 6);
  assert.equal(DESK_POLICY.debate.maxStocksPerRun, 12);
  assert.equal(DESK_POLICY.debate.allowInScheduledRun, false);
  assert.equal(DESK_POLICY.funnel.topN, 10);
  assert.equal(DESK_POLICY.funnel.sourceHealthMaxAgeDays, 2);
  assert.equal(DESK_POLICY.market.breadthCashBelow, 0.35);
  assert.deepEqual(DESK_POLICY.technical.macd, { fast: 12, slow: 26, signal: 9 });
  assert.equal(DESK_POLICY.technical.atrDays, 14);
  assert.equal(DESK_POLICY.technical.minBars, 240);
  assert.equal(DESK_POLICY.technical.chipsShortDays, 5);
  assert.equal(DESK_POLICY.technical.chipsLongDays, 20);
  assert.deepEqual(DESK_POLICY.outcomes.horizonsTradingDays, [5, 20, 60]);
  assert.equal(DESK_POLICY.outcomes.targetGainPct, 0.2);
  assert.equal(DESK_POLICY.outcomes.stopLossPct, -0.15);
  assert.equal(DESK_POLICY.schedule.dailyRunLocalTime, '21:35');
  assert.equal(DESK_POLICY.schedule.timeZone, 'Asia/Taipei');
  assert.equal(DESK_POLICY.cheapValue.maxMarketMedianMultiple, 0.7);
  assert.deepEqual([DESK_POLICY.cheapValue.ownHistoryYears, DESK_POLICY.cheapValue.ownHistoryPercentile, DESK_POLICY.cheapValue.revenueFilingDay], [5, 25, 10]);
  assert.equal(DESK_POLICY.launched.holdMinSessions, 1);
  assert.equal(DESK_POLICY.launched.holdMaxSessions, 5);
});

test('policy has a version string embedded in the policy object', () => {
  assert.match(DESK_POLICY_VERSION, /^desk-policy-v\d+\.\d+\.\d+$/u);
  assert.equal(DESK_POLICY.version, DESK_POLICY_VERSION);
});

test('policy is deeply frozen so no module can mutate a threshold at runtime', () => {
  assert.ok(Object.isFrozen(DESK_POLICY));
  assert.ok(Object.isFrozen(DESK_POLICY.launched));
  assert.ok(Object.isFrozen(DESK_POLICY.outcomes.horizonsTradingDays));
  assert.throws(() => {
    (DESK_POLICY.launched as { volumeRatioMin: number }).volumeRatioMin = 9;
  }, TypeError);
});

test('policy edits must bump the version (values are pinned to a fingerprint)', () => {
  // When this fails you changed a threshold. Bump DESK_POLICY_VERSION in policy.ts and
  // update the pair below in the same commit so every report records the right version.
  const PINNED = { version: 'desk-policy-v1.9.0', fingerprint: '8076750d0b37991daf4367918278e8ea9e329b436a331d44c92bc588095f9cf1' };
  const { version: _version, ...values } = DESK_POLICY;
  assert.equal(
    `${DESK_POLICY_VERSION}:${fingerprint(values)}`,
    `${PINNED.version}:${PINNED.fingerprint}`,
    'policy values changed without a version bump / pin update',
  );
});

test('every policy leaf is a finite number, boolean or string (no NaN thresholds)', () => {
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value)) value.forEach((child, index) => walk(child, `${path}[${index}]`));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, child]) => walk(child, `${path}.${key}`));
    else if (typeof value === 'number') assert.ok(Number.isFinite(value), `${path} must be finite`);
    else assert.ok(['string', 'boolean'].includes(typeof value), `${path} has unexpected type`);
  };
  walk(DESK_POLICY, 'policy');
});
