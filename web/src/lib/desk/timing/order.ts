/**
 * Order, not override (spec: desk-technical-timing). Pure.
 *
 * The timing score only orders stocks that passed the valuation gate. A stock is
 * ordered only when its valuation is computable, its base-case upside meets the
 * CURRENT policy gate, its timing was scored and the launched scan left it
 * eligible; everything else is returned with the reason it was not ordered. No
 * timing score, however high, can bring a stock past a failed valuation.
 *
 * Order: timing score desc, then base-case upside desc, then symbol asc
 * (spec: desk-funnel-ranking, "Rank Deterministically").
 */
import { DESK_POLICY } from '../core/policy.ts';
import type { Symbol4 } from '../core/types.ts';
import type { TimingResult } from './score.ts';

export type NotOrderedReason = 'valuation_null' | 'below_valuation_gate' | 'insufficient_history' | 'not_top10_eligible';

export interface OrderCandidate {
  symbol: Symbol4;
  /** `promoted` = passed the valuation gate when valued. */
  stage: 'promoted' | 'below_gate' | 'momentum_only';
  /** Base-case upside (fraction); null when valuation is null. */
  baseUpside: number | null;
  passesGate: boolean | null;
  top10Eligible: boolean;
  timing: Pick<TimingResult, 'state' | 'score'> | null;
}

/** `gate` defaults to the current policy; the daily report passes the policy it records. */
export function notOrderedReason(candidate: OrderCandidate, gate: number = DESK_POLICY.valuation.minBaseUpside): NotOrderedReason | null {
  if (candidate.stage === 'momentum_only' || candidate.baseUpside === null) return 'valuation_null';
  if (candidate.stage !== 'promoted' || candidate.passesGate !== true || !(candidate.baseUpside >= gate)) return 'below_valuation_gate';
  if (!candidate.timing || candidate.timing.state !== 'scored' || candidate.timing.score === null) return 'insufficient_history';
  if (!candidate.top10Eligible) return 'not_top10_eligible';
  return null;
}

export function orderByTiming<T extends OrderCandidate>(
  candidates: readonly T[],
  gate: number = DESK_POLICY.valuation.minBaseUpside,
): { ordered: T[]; notOrdered: Array<{ item: T; reason: NotOrderedReason }> } {
  const ordered: T[] = [];
  const notOrdered: Array<{ item: T; reason: NotOrderedReason }> = [];
  for (const item of candidates) {
    const reason = notOrderedReason(item, gate);
    if (reason) notOrdered.push({ item, reason });
    else ordered.push(item);
  }
  ordered.sort((a, b) => b.timing!.score! - a.timing!.score! || b.baseUpside! - a.baseUpside! || a.symbol.localeCompare(b.symbol));
  notOrdered.sort((a, b) => a.item.symbol.localeCompare(b.item.symbol));
  return { ordered, notOrdered };
}
