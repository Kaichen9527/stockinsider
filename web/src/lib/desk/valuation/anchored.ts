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
import type { ForwardEpsClass, ForwardPe, Valuation, ValuationScenario } from '../core/types.ts';
import { preferredSourceRow, estimateFromSourceRow, type EpsEstimate, type MechanicalGap, type SourceEstimateRow, type SystemEpsGap, type TrailingCheck } from './eps.ts';
import { peBandFrom, type PeBand, type PeHistory } from './pe-history.ts';

export type ValuationNullReason =
  | 'no_latest_close'
  | 'insufficient_pe_history'
  | 'no_eps_estimate'
  | 'non_positive_eps'
  | 'trailing_eps_unstable'
  | 'trailing_eps_unverified'
  | 'scenario_not_ordered'
  /** Class 3 (STOCK-527): only a trailing / reported EPS exists; no verifiable forward EPS. */
  | 'historical_eps_only'
  /** Class 3: facts exist but cannot build eight adjacent quarters (or fail a consistency check). */
  | 'system_eps_insufficient'
  /** Class 3: the latest reported quarter is too old to start a "next four quarters" projection from. */
  | 'system_eps_stale';

export const VALUATION_NULL_MISSING_INPUT: Record<ValuationNullReason, string> = {
  no_latest_close: 'latest close',
  insufficient_pe_history: 'own month-end P/E history',
  no_eps_estimate: 'EPS (no exchange P/E print and no usable source estimate)',
  non_positive_eps: 'positive EPS',
  trailing_eps_unstable: 'forward EPS (trailing EPS moved too much in 12 months to stand in; needs a dated, cited source estimate)',
  trailing_eps_unverified: 'forward EPS (no official print ~12 months ago to check the trailing EPS; needs a dated, cited source estimate)',
  scenario_not_ordered: 'ordered bear <= base <= bull targets',
  historical_eps_only: 'verifiable forward EPS (only historical EPS exists: needs a dated, cited anchor / broker EPS, or reported quarters for the system estimate)',
  system_eps_insufficient: 'verifiable forward EPS (reported quarterly facts published by the cutoff are not enough to recompute the system estimate)',
  system_eps_stale: 'verifiable forward EPS (the latest reported quarter is too old to project the next four quarters from)',
};

export interface AnchoredValuationInput {
  asOf: IsoDate;
  close: number | null;
  peHistory: PeHistory;
  sourceRows: readonly SourceEstimateRow[];
  /**
   * Historical reference: the exchange-implied trailing EPS (or why it is missing). Shown, never a
   * basis for promotion — a trailing EPS is not a forward EPS (STOCK-527).
   */
  mechanical: EpsEstimate | MechanicalGap;
  /**
   * System forward EPS (class 2): the recomputed next-four-quarter estimate, or the named reason it
   * cannot be built. `undefined`/`null` = no reported facts are stored for the stock.
   */
  system?: EpsEstimate | SystemEpsGap | null;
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
  /** Reference row beside the base case: the system estimate, else the historical trailing EPS (never a qualifier). */
  mechanical: ScenarioSet | null;
  mechanicalGap: MechanicalGap | null;
  /** Why the system forward EPS could not be built (class 3), when facts were stored for the stock. */
  systemGap: SystemEpsGap | null;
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
    forward_earnings_bridge: '系統估算：財報橋接未來四季 EPS',
  }[estimate.origin];
  return `${origin} ${estimate.period}`;
}

/** Close / EPS per scenario, with the arithmetic spelled out (STOCK-527). Pure. */
export function forwardPeOf(close: number, eps: EpsEstimate['eps']): ForwardPe {
  const pe = (value: number) => round(close / value, 2);
  return { bear: pe(eps.bear), base: pe(eps.base), bull: pe(eps.bull), formula: `收盤 ${close} ÷ 預估 EPS ${eps.base} = ${pe(eps.base)}` };
}

export function valueStock(input: AnchoredValuationInput, policy = DESK_POLICY.valuation): AnchoredValuationResult {
  const band = peBandFrom(input.peHistory.observations, policy);
  const historical = typeof input.mechanical === 'string' ? null : input.mechanical;
  const systemEstimate = input.system && 'basis' in input.system ? input.system : null;
  const systemGap = input.system && 'reason' in input.system ? input.system : null;
  // The row shown beside a source base case: the system estimate when there is one, else the historical reference.
  const reference = systemEstimate ?? historical;
  const result: AnchoredValuationResult = {
    valuation: null,
    nullReason: null,
    missingInput: null,
    peSampleSize: input.peHistory.observations.length,
    peBlankMonths: input.peHistory.blankMonths,
    mechanical: null,
    mechanicalGap: typeof input.mechanical === 'string' ? input.mechanical : null,
    systemGap,
    trailingCheck: input.trailingCheck ?? null,
    sourceRows: [...input.sourceRows],
  };
  const fail = (reason: ValuationNullReason) => {
    result.nullReason = reason;
    result.missingInput = VALUATION_NULL_MISSING_INPUT[reason];
    return result;
  };

  if (input.close === null || !(input.close > 0)) return fail('no_latest_close');
  if (band && reference && positive(reference)) {
    try {
      result.mechanical = { estimate: reference, scenarios: scenariosFor(reference, band, input.close) };
    } catch {
      result.mechanical = null;
    }
  }
  if (!band) return fail('insufficient_pe_history');

  // Only a verifiable forward EPS qualifies: a dated, cited forward annual source EPS (class 1),
  // else the system's recomputable next-four-quarter EPS (class 2). Anything else is class 3.
  const sourceRow = preferredSourceRow(input.sourceRows, input.asOf, policy);
  const chosen = sourceRow ? estimateFromSourceRow(sourceRow) : systemEstimate;
  const epsClass: ForwardEpsClass = sourceRow ? 'sourced' : 'system';
  if (!chosen) {
    if (systemGap) return fail(systemGap.reason);
    if (historical && positive(historical)) return fail('historical_eps_only');
    const gap = input.mechanical as MechanicalGap;
    return fail(gap === 'non_positive_eps' || (historical && !positive(historical)) ? 'non_positive_eps' : 'no_eps_estimate');
  }
  if (!positive(chosen)) return fail('non_positive_eps');

  let scenarios: ValuationScenario[];
  try {
    scenarios = chosen === reference && result.mechanical ? result.mechanical.scenarios : scenariosFor(chosen, band, input.close);
  } catch {
    return fail('scenario_not_ordered');
  }
  const baseUpside = scenarios.find((row) => row.scenario === 'base')!.upside;
  // Gate on the unrounded upside (float tolerance only): a displayed +15.0% that is
  // really +14.996% must not pass a >= 15% gate.
  const baseTarget = chosen.eps.base * band.p50;
  const minimumTarget = input.close + input.close * policy.minBaseUpside;
  const floatTolerance = minimumTarget * Number.EPSILON * 2;
  result.valuation = {
    scenarios,
    epsClass,
    forwardPe: forwardPeOf(input.close, chosen.eps),
    epsSource: label(chosen),
    epsDate: chosen.date,
    peBand: { p25: band.p25, p50: band.p50, p75: band.p75, sampleSize: band.sampleSize },
    eps: chosen,
    peBandRange: { from: band.from, to: band.to, sampling: band.sampling },
    close: input.close,
    baseUpside,
    gate: policy.minBaseUpside,
    passesGate: baseTarget >= minimumTarget - floatTolerance,
    modelVersion: VALUATION_MODEL_VERSION,
  };
  return result;
}
