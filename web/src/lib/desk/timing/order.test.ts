/** Order, not override: the timing score orders valuation passers and never admits a failed one. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { orderByTiming, type OrderCandidate } from './order.ts';

const scored = (score: number) => ({ state: 'scored' as const, score });
const candidate = (symbol: string, overrides: Partial<OrderCandidate> = {}): OrderCandidate => ({
  symbol,
  stage: 'promoted',
  baseUpside: 0.2,
  passesGate: true,
  top10Eligible: true,
  timing: scored(50),
  ...overrides,
});

test('high timing score with base upside below 15% is never ordered', () => {
  const { ordered, notOrdered } = orderByTiming([
    candidate('1111', { timing: scored(40) }),
    candidate('2222', { stage: 'below_gate', baseUpside: 0.08, passesGate: false, timing: scored(100) }),
    // A stale "promoted" document whose upside no longer meets the current gate.
    candidate('3333', { baseUpside: 0.1, timing: scored(99) }),
    candidate('4444', { stage: 'momentum_only', baseUpside: null, passesGate: null, timing: scored(100) }),
  ]);
  assert.deepEqual(ordered.map((item) => item.symbol), ['1111']);
  assert.deepEqual(
    notOrdered.map(({ item, reason }) => [item.symbol, reason]),
    [['2222', 'below_valuation_gate'], ['3333', 'below_valuation_gate'], ['4444', 'valuation_null']],
  );
});

test('orders by timing score, then base-case upside, then symbol', () => {
  const { ordered } = orderByTiming([
    candidate('5555', { timing: scored(60), baseUpside: 0.2 }),
    candidate('3333', { timing: scored(70), baseUpside: 0.16 }),
    candidate('4444', { timing: scored(60), baseUpside: 0.3 }),
    candidate('2222', { timing: scored(60), baseUpside: 0.2 }),
  ]);
  assert.deepEqual(ordered.map((item) => item.symbol), ['3333', '4444', '2222', '5555']);
});

test('insufficient history and ineligible status are not ordered', () => {
  const { ordered, notOrdered } = orderByTiming([
    candidate('1111', { timing: { state: 'insufficient_history', score: null } }),
    candidate('2222', { top10Eligible: false }),
    candidate('3333'),
  ]);
  assert.deepEqual(ordered.map((item) => item.symbol), ['3333']);
  assert.deepEqual(notOrdered.map(({ reason }) => reason), ['insufficient_history', 'not_top10_eligible']);
});
