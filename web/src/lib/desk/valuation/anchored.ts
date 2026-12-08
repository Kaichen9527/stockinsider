/**
 * Anchored valuation for one stock (desk-anchored-valuation): bear / base / bull
 * target = scenario EPS x the stock's own month-end P/E at the 25th / 50th /
 * 75th percentile, and the base-case upside gate.
 *
 * Pure. Ordering and upside arithmetic reuse `scenarioValuationMetrics` from
 * `valuation-engine-v2.ts`; the band rule matches `buildForwardEarningsScenario`
 * from `candidate-valuation.ts` (a parity test pins both).
 *
 * Nothing is invented: a missing input yields `valuation: null` with the input named.
 */
import { scenarioValuationMetrics, VALUATION_MODEL_VERSION } from '../../valuation-engine-v2.ts';
import { DESK_POLICY } from '../core/policy.ts';
import type { IsoDate } from '../core/time.ts';
import type { Valuation, ValuationScenario } from '../core/types.ts';
import { preferredSourceRow, estimateFromSourceRow, type EpsEstimate, type MechanicalGap, type SourceEstimateRow, type TrailingCheck } from './eps.ts';
import { peBandFrom, type PeBand, type PeHistory } from './pe-history.ts';

export type ValuationNullReason =
  | 'no_latest_close'
  | 'insufficient_pe_history'
  | 'no_eps_estimate'
  | 'non_positive_eps'
  | 'trailing_eps_unstable'
  | 'trailing_eps_unverified'
  | 'scenario_not_ordered';

export const VALUATION_NULL_MISSING_INPUT: Record<ValuationNullReason, string> = {
  no_latest_close: 'latest close',
  insufficient_pe_history: 'own month-end P/E history',
  no_eps_estimate: 'EPS (no exchange P/E print and no usable source estimate)',
  non_positive_eps: 'positive EPS',
  trailing_eps_unstable: 'forward EPS (trailing EPS moved too much in 12 months to stand in; needs a dated, cited source estimate)',
  trailing_eps_unverified: 'forward EPS (no official print ~12 months ago to check the trailing EPS; needs a dated, cited source estimate)',
  scenario_not_ordered: 'ordered bear <= base <= bull targets',
};

export interface AnchoredValuationInput {
  asOf: IsoDate;
  close: number | null;
  peHistory: PeHistory;
  sourceRows: readonly SourceEstimateRow[];
  /** Mechanical estimate (bridge, else exchange-implied TTM) or why it is missing. */
  mechanical: EpsEstimate | MechanicalGap;
  /** Stability check of a trailing mechanical estimate (shown in the report). */
  trailingCheck?: TrailingCheck | null;
}

export interface ScenarioSet {
  estimate: EpsEstimate;
  scenarios: ValuationScenario[];
}

export interface AnchoredValuationResult {
  valuation: Valuation | null;
  nullReason: ValuationNullReason | null;
  /** Human-readable missing input, present iff `valuation` is null. */
  missingInput: string | null;
  /** P/E sample size even when below the minimum, so the report can show it. */
  peSampleSize: number;
  peBlankMonths: number;
  /** Mechanical row (always shown when computable, even when a source estimate is the base case). */
  mechanical: ScenarioSet | null;
  mechanicalGap: MechanicalGap | null;
  trailingCheck: TrailingCheck | null;
  sourceRows: SourceEstimateRow[];
}

const round = (value: number, digits = 4) => {
  const scale = 10 ** digits;
  return Math.round((value + Number.EPSILON) * scale) / scale;
};

/** Scenario targets for one EPS estimate on one band; throws when targets are not ordered. */
export function scenariosFor(estimate: EpsEstimate, band: PeBand, close: number): ValuationScenario[] {
  const pe = { bear: band.p25, base: band.p50, bull: band.p75 };
  const targets = {
    bear: estimate.eps.bear * pe.bear,
    base: estimate.eps.base * pe.base,
    bull: estimate.eps.bull * pe.bull,
  };
  // Validates positivity and bear <= base <= bull (throws otherwise).
  scenarioValuationMetrics({ currentPrice: close, ...targets });
  return (['bear', 'base', 'bull'] as const).map((scenario) => ({
    scenario,
    eps: estimate.eps[scenario],
    pe: pe[scenario],
    target: round(targets[scenario], 2),
    upside: round(targets[scenario] / close - 1),
  }));
}

function positive(estimate: EpsEstimate): boolean {
  return [estimate.eps.bear, estimate.eps.base, estimate.eps.bull].every((value) => Number.isFinite(value) && value > 0);
}

function label(estimate: EpsEstimate): string {
  const origin = {
    investanchors: '定錨',
    broker: '投顧摘要',
    owner_worksheet: '估值工作表',
    exchange_implied_ttm: '交易所本益比反推近四季 EPS',
    forward_earnings_bridge: '財報橋接未來四季 EPS',
  }[estimate.origin];
  return `${origin} ${estimate.period}`;
}

export function valueStock(input: AnchoredValuationInput, policy = DESK_POLICY.valuation): AnchoredValuationResult {
  const band = peBandFrom(input.peHistory.observations, policy);
  const mechanicalEstimate = typeof input.mechanical === 'string' ? null : input.mechanical;
  const result: AnchoredValuationResult = {
    valuation: null,
    nullReason: null,
    missingInput: null,
    peSampleSize: input.peHistory.observations.length,
    peBlankMonths: input.peHistory.blankMonths,
    mechanical: null,
    mechanicalGap: typeof input.mechanical === 'string' ? input.mechanical : null,
    trailingCheck: input.trailingCheck ?? null,
    sourceRows: [...input.sourceRows],
  };
  const fail = (reason: ValuationNullReason) => {
    result.nullReason = reason;
    result.missingInput = VALUATION_NULL_MISSING_INPUT[reason];
    return result;
  };

  if (input.close === null || !(input.close > 0)) return fail('no_latest_close');
  if (band && mechanicalEstimate && positive(mechanicalEstimate)) {
    try {
      result.mechanical = { estimate: mechanicalEstimate, scenarios: scenariosFor(mechanicalEstimate, band, input.close) };
    } catch {
      result.mechanical = null;
    }
  }
  if (!band) return fail('insufficient_pe_history');

  // A dated, cited, forward annual source EPS wins; otherwise the mechanical estimate.
  const sourceRow = preferredSourceRow(input.sourceRows, input.asOf, policy);
  const chosen = sourceRow ? estimateFromSourceRow(sourceRow) : mechanicalEstimate;
  if (!chosen) {
    const gap = input.mechanical as MechanicalGap;
    return fail(gap === 'non_positive_eps' || gap === 'trailing_eps_unstable' || gap === 'trailing_eps_unverified' ? gap : 'no_eps_estimate');
  }
  if (!positive(chosen)) return fail('non_positive_eps');

  let scenarios: ValuationScenario[];
  try {
    scenarios = chosen === mechanicalEstimate && result.mechanical ? result.mechanical.scenarios : scenariosFor(chosen, band, input.close);
  } catch {
    return fail('scenario_not_ordered');
  }
  const baseUpside = scenarios.find((row) => row.scenario === 'base')!.upside;
  // Gate on the unrounded upside (float tolerance only): a displayed +15.0% that is
  // really +14.996% must not pass a >= 15% gate.
  const rawBaseUpside = (chosen.eps.base * band.p50) / input.close - 1;
  result.valuation = {
    scenarios,
    epsSource: label(chosen),
    epsDate: chosen.date,
    peBand: { p25: band.p25, p50: band.p50, p75: band.p75, sampleSize: band.sampleSize },
    eps: chosen,
    peBandRange: { from: band.from, to: band.to, sampling: band.sampling },
    close: input.close,
    baseUpside,
    gate: policy.minBaseUpside,
    passesGate: rawBaseUpside >= policy.minBaseUpside - 1e-9,
    modelVersion: VALUATION_MODEL_VERSION,
  };
  return result;
}
