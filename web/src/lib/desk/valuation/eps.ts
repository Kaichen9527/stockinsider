/**
 * EPS inputs for the anchored valuation (desk-anchored-valuation).
 *
 * Three EPS bases are kept apart and never mixed inside one valuation:
 * - `fiscal_year`: a full calendar fiscal year (e.g. FY2027), from a source;
 * - `next_four_quarters`: four adjacent quarters after the last reported one,
 *   from the reused `forward-earnings-bridge` projection or a source;
 * - `trailing_four_quarters`: the exchange's own trailing EPS implied by its
 *   P/E print (close / P/E, same day) — the mechanical fallback.
 *
 * A single quarter, a half year or a year-to-date figure is never annualised:
 * it is shown as a note row and is not used.
 *
 * When EPS is derived from net income, the share count must belong to the
 * same period as the income (`epsFromIncome`).
 */
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays, addCalendarMonths, calendarDaysBetween, isIsoDate, type IsoDate } from '../core/time.ts';
import type { Symbol4 } from '../core/types.ts';
import type { ArticleExtraction, AssumptionBasis } from '../sources/investanchors-extract.ts';

export type EpsBasis = 'fiscal_year' | 'next_four_quarters' | 'trailing_four_quarters';
export type SourceOrigin = 'investanchors' | 'broker' | 'owner_worksheet';
export type MechanicalOrigin = 'exchange_implied_ttm' | 'forward_earnings_bridge';

export interface ScenarioEps {
  bear: number;
  base: number;
  bull: number;
}

/** The EPS a valuation is built on. Every field is traceable to a dated input. */
export interface EpsEstimate {
  kind: 'source' | 'mechanical';
  origin: SourceOrigin | MechanicalOrigin;
  basis: EpsBasis;
  /** `2027`, `2026-10-01..2027-09-30`, or `TTM@2026-12-07`. */
  period: string;
  eps: ScenarioEps;
  /** Publication date (source) or print / last-reported date (mechanical). */
  date: IsoDate;
  /** URL, or the dataset the number came from. */
  citation: string;
  quote: string | null;
  /** Share count used for a derived EPS, with its period; null when the EPS was given per share. */
  shares: { count: number; period: string } | null;
  /** Present on a system estimate: how to recompute it from the cutoff-dated inputs. */
  system?: SystemEstimateNote;
}

/** A system-computed EPS is always labelled and carries its formula and recompute fingerprint. */
export interface SystemEstimateNote {
  label: '系統估算';
  /** Human-readable arithmetic for the base case. */
  formula: string;
  /** Last date whose data may be used; facts published later were ignored. */
  cutoff: IsoDate;
  latestReportedPeriodEnd: IsoDate;
  /** Facts the projection used / facts dropped because they were published after the cutoff. */
  factsUsed: number;
  factsExcludedAfterCutoff: number;
  /** SHA-256 over the used facts, the cutoff and the model version: same inputs => same hash. */
  fingerprint: string;
  assumptions: Array<{ key: string; scenarios: Record<'bear' | 'base' | 'bull', number>; basis: string }>;
}

/** Why no system forward EPS exists for a stock (it is then not eligible via the system route). */
export interface SystemEpsGap {
  reason: 'system_eps_insufficient' | 'system_eps_stale';
  /** Missing bridge inputs, or the staleness measurement. */
  detail: string[];
  factsExcludedAfterCutoff: number;
}

export type SourceRowReason =
  | 'missing_publication_date'
  | 'future_dated'
  | 'missing_citation'
  | 'no_eps_basis'
  | 'period_unspecified'
  | 'period_not_annual'
  | 'reported_not_estimate'
  | 'basis_unspecified'
  | 'past_period'
  | 'stale'
  | 'ambiguous_symbol';

/** One labelled source row, shown beside the mechanical scenario whether or not it is used. */
export interface SourceEstimateRow {
  origin: SourceOrigin;
  publishedDate: IsoDate | null;
  url: string | null;
  quote: string | null;
  period: string | null;
  basis: EpsBasis | null;
  eps: { low: number; high: number } | null;
  pe: { low: number; high: number } | null;
  /** A target the source states; shown as an unverified note when it has no EPS basis. */
  targetPrice: number | null;
  /** EPS x P/E as the source states them (low..high); null when either is missing. */
  impliedTarget: { low: number; high: number } | null;
  /** True when the row may serve as the base case. */
  usable: boolean;
  reason: SourceRowReason | null;
}

/** Hand-entered source estimate (broker summary, 定錨 worksheet) read from the private data dir. */
export interface SourceEstimateInput {
  symbol: Symbol4;
  origin: SourceOrigin;
  publishedDate: IsoDate | null;
  url: string | null;
  quote: string | null;
  /** `2027`, `2026Q3`, `2026H1`, `2026-01-01..2026-09-30`, or `2026-10-01..2027-09-30`. */
  period: string | null;
  basis: AssumptionBasis;
  eps: { low: number; high: number } | null;
  pe: { low: number; high: number } | null;
  targetPrice?: number | null;
}

const round = (value: number, digits = 4) => {
  const scale = 10 ** digits;
  return Math.round((value + Number.EPSILON) * scale) / scale;
};

// ------------------------------------------------------------------ periods

interface ParsedPeriod {
  basis: EpsBasis | null;
  start: IsoDate | null;
  end: IsoDate | null;
}

function quarterStart(date: IsoDate): boolean {
  return /^\d{4}-(01|04|07|10)-01$/u.test(date);
}

/**
 * Classify a period label. Only a full fiscal year or exactly four adjacent
 * quarters is an annual basis; anything shorter returns `basis: null`.
 */
export function parsePeriod(period: string | null): ParsedPeriod | null {
  if (period === null) return null;
  const year = /^(\d{4})$/u.exec(period);
  if (year) return { basis: 'fiscal_year', start: `${year[1]}-01-01`, end: `${year[1]}-12-31` };
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/u.exec(period);
  if (range && isIsoDate(range[1]) && isIsoDate(range[2])) {
    const [start, end] = [range[1], range[2]];
    const fourQuarters = quarterStart(start) && addCalendarDays(addCalendarMonths(start, 12), -1) === end;
    if (!fourQuarters) return { basis: null, start, end };
    return { basis: start.endsWith('-01-01') ? 'fiscal_year' : 'next_four_quarters', start, end };
  }
  // 2026Q3, 2026H1, 2026 9M ... : shorter than a year, never annualised.
  return { basis: null, start: null, end: null };
}

/** The fiscal year a forward estimate should target on `asOf` (policy switch month). */
export function forwardFiscalYear(asOf: IsoDate, policy = DESK_POLICY.valuation): number {
  const year = Number(asOf.slice(0, 4));
  return Number(asOf.slice(5, 7)) >= policy.forwardYearSwitchMonth ? year + 1 : year;
}

// ------------------------------------------------------------------ source rows

function impliedTarget(eps: SourceEstimateRow['eps'], pe: SourceEstimateRow['pe']): SourceEstimateRow['impliedTarget'] {
  if (!eps || !pe) return null;
  return { low: round(eps.low * pe.low, 2), high: round(eps.high * pe.high, 2) };
}

/** Judge one source estimate against the "dated, cited, forward, annual EPS" rule. Pure. */
export function judgeSourceEstimate(input: SourceEstimateInput, asOf: IsoDate, policy = DESK_POLICY.valuation): SourceEstimateRow {
  const parsed = parsePeriod(input.period);
  const row: SourceEstimateRow = {
    origin: input.origin,
    publishedDate: input.publishedDate,
    url: input.url,
    quote: input.quote,
    period: input.period,
    basis: parsed?.basis ?? null,
    eps: input.eps,
    pe: input.pe,
    targetPrice: input.targetPrice ?? null,
    impliedTarget: impliedTarget(input.eps, input.pe),
    usable: false,
    reason: null,
  };
  const reason = ((): SourceRowReason | null => {
    if (!input.publishedDate || !isIsoDate(input.publishedDate)) return 'missing_publication_date';
    if (input.publishedDate > asOf) return 'future_dated';
    if (!input.url?.trim() || !input.quote?.trim()) return 'missing_citation';
    if (!input.eps) return 'no_eps_basis';
    if (!parsed) return 'period_unspecified';
    if (!parsed.basis) return 'period_not_annual';
    if (input.basis === 'reported') return 'reported_not_estimate';
    if (input.basis !== 'estimate') return 'basis_unspecified';
    if (parsed.end! <= asOf) return 'past_period';
    if (calendarDaysBetween(input.publishedDate, asOf) > policy.sourceEstimateMaxAgeDays) return 'stale';
    return null;
  })();
  row.reason = reason;
  row.usable = reason === null;
  return row;
}

/**
 * Source estimate inputs for one symbol from stored 定錨 article extractions.
 * An EPS sentence that names several stocks cannot be attributed and is kept
 * as an `ambiguous_symbol` note.
 */
export function investanchorsEstimates(
  articles: ReadonlyArray<ArticleExtraction & { url: string; publishedDate: IsoDate | null }>,
  symbol: Symbol4,
): Array<SourceEstimateInput & { ambiguous: boolean }> {
  const out: Array<SourceEstimateInput & { ambiguous: boolean }> = [];
  for (const article of articles) {
    const pes = article.pe.filter((pe) => pe.symbols.length === 1 && pe.symbols[0] === symbol);
    const distinctPe = [...new Map(pes.map((pe) => [`${pe.low}-${pe.high}`, pe])).values()];
    const pe = distinctPe.length === 1 ? { low: distinctPe[0].low, high: distinctPe[0].high } : null;
    const eps = article.eps.filter((item) => item.symbols.includes(symbol));
    for (const item of eps) {
      out.push({
        symbol,
        origin: 'investanchors',
        publishedDate: article.publishedDate,
        url: article.url,
        quote: item.quote,
        period: item.period,
        basis: item.basis,
        eps: { low: item.low, high: item.high },
        pe,
        ambiguous: item.symbols.length !== 1,
      });
    }
    if (!eps.length && pes.length) {
      out.push({
        symbol,
        origin: 'investanchors',
        publishedDate: article.publishedDate,
        url: article.url,
        quote: pes[0].quote,
        period: null,
        basis: pes[0].basis,
        eps: null,
        pe,
        ambiguous: false,
      });
    }
  }
  return out;
}

export function judgeSourceRows(
  inputs: ReadonlyArray<SourceEstimateInput & { ambiguous?: boolean }>,
  asOf: IsoDate,
  policy = DESK_POLICY.valuation,
): SourceEstimateRow[] {
  return inputs
    .map((input) => {
      const row = judgeSourceEstimate(input, asOf, policy);
      if (input.ambiguous) return { ...row, usable: false, reason: 'ambiguous_symbol' as const };
      return row;
    })
    .sort((a, b) => (b.publishedDate ?? '').localeCompare(a.publishedDate ?? '') || (a.period ?? '').localeCompare(b.period ?? ''));
}

/**
 * The source row that becomes the base case, or null. Preference: the forward
 * fiscal year, then the next four quarters, then any other forward fiscal year;
 * newest publication first inside each group.
 */
export function preferredSourceRow(rows: readonly SourceEstimateRow[], asOf: IsoDate, policy = DESK_POLICY.valuation): SourceEstimateRow | null {
  const target = String(forwardFiscalYear(asOf, policy));
  // `2027` and `2027-01-01..2027-12-31` are the same fiscal year.
  const isTargetYear = (row: SourceEstimateRow) => row.basis === 'fiscal_year' && (row.period === target || row.period === `${target}-01-01..${target}-12-31`);
  const rank = (row: SourceEstimateRow) => (isTargetYear(row) ? 0 : row.basis === 'next_four_quarters' ? 1 : 2);
  const usable = rows.filter((row) => row.usable);
  usable.sort((a, b) => rank(a) - rank(b) || (b.publishedDate ?? '').localeCompare(a.publishedDate ?? '') || (a.period ?? '').localeCompare(b.period ?? ''));
  return usable[0] ?? null;
}

export function estimateFromSourceRow(row: SourceEstimateRow): EpsEstimate {
  const { low, high } = row.eps!;
  return {
    kind: 'source',
    origin: row.origin,
    basis: row.basis!,
    period: row.period!,
    eps: { bear: low, base: round((low + high) / 2), bull: high },
    date: row.publishedDate!,
    citation: row.url!,
    quote: row.quote,
    shares: null,
  };
}

// ------------------------------------------------------------------ mechanical

export type MechanicalGap =
  | 'no_latest_close'
  | 'no_exchange_pe'
  | 'non_positive_eps'
  /** Trailing EPS moved more than the policy allows in ~12 months: not a forward proxy. */
  | 'trailing_eps_unstable'
  /** No official print ~12 months earlier to check stability against. */
  | 'trailing_eps_unverified';

export interface PriorPrint {
  date: IsoDate;
  close: number | null;
  /** `undefined` = absent from that day's document. */
  pe: number | null | undefined;
}

export interface TrailingCheck {
  priorDate: IsoDate | null;
  priorEps: number | null;
  /** TTM EPS now / prior - 1; null when not computable. */
  change: number | null;
  verdict: 'stable' | 'trailing_eps_unstable' | 'trailing_eps_unverified';
}

/**
 * Is the trailing EPS a fair stand-in for forward EPS? Compares it with the
 * exchange-implied trailing EPS about a year earlier. A blank P/E then (trailing
 * EPS <= 0) with a positive EPS now is a turnaround: unstable. Pure.
 */
export function trailingStability(ttm: EpsEstimate, prior: PriorPrint | null, policy = DESK_POLICY.valuation): TrailingCheck {
  if (!prior || prior.close === null || !(prior.close > 0) || prior.pe === undefined) {
    return { priorDate: prior?.date ?? null, priorEps: null, change: null, verdict: 'trailing_eps_unverified' };
  }
  if (prior.pe === null || !(prior.pe > 0)) return { priorDate: prior.date, priorEps: null, change: null, verdict: 'trailing_eps_unstable' };
  const priorEps = round(prior.close / prior.pe);
  const change = round(ttm.eps.base / priorEps - 1);
  return { priorDate: prior.date, priorEps, change, verdict: Math.abs(change) <= policy.trailingEpsMaxYoyChange + 1e-9 ? 'stable' : 'trailing_eps_unstable' };
}

/**
 * Trailing-four-quarter EPS implied by the exchange's own P/E print: close / P/E
 * on the same day. The exchange leaves P/E blank when trailing EPS <= 0.
 */
export function exchangeImpliedTtm(input: {
  date: IsoDate;
  close: number | null;
  /** `undefined` = the symbol is absent from the day's valuation document. */
  pe: number | null | undefined;
  citation: string;
}): EpsEstimate | MechanicalGap {
  if (input.close === null || !(input.close > 0)) return 'no_latest_close';
  if (input.pe === undefined) return 'no_exchange_pe';
  if (input.pe === null || !(input.pe > 0)) return 'non_positive_eps';
  const eps = round(input.close / input.pe);
  return {
    kind: 'mechanical',
    origin: 'exchange_implied_ttm',
    basis: 'trailing_four_quarters',
    period: `TTM@${input.date}`,
    eps: { bear: eps, base: eps, bull: eps },
    date: input.date,
    citation: input.citation,
    quote: `close ${input.close} / P/E ${input.pe}`,
    shares: null,
  };
}

/** Minimal view of a complete `buildForwardEarningsBridge` result. */
export interface ForwardBridgeLike {
  status: 'complete';
  forecastPeriod: { start: string; end: string };
  scenarios: Record<'bear' | 'base' | 'bull', { dilutedEps: number; dilutedShares: number; netIncome: number }>;
  actual: { latestDilutedShares: number };
  factIds: string[];
  assumptions?: ReadonlyArray<{ key: string; scenarios: Record<'bear' | 'base' | 'bull', number>; basis: string }>;
}

/**
 * Next-four-quarter EPS from the reused forward-earnings-bridge projection. The
 * bridge's own EPS uses that scenario's projected income over that scenario's
 * share count for the same forecast period; the shares are reported back.
 */
export function bridgeEstimate(bridge: ForwardBridgeLike, latestReportedDate: IsoDate, system?: SystemEstimateNote): EpsEstimate | null {
  const period = `${bridge.forecastPeriod.start}..${bridge.forecastPeriod.end}`;
  if (parsePeriod(period)?.basis !== 'next_four_quarters' && parsePeriod(period)?.basis !== 'fiscal_year') return null;
  const s = bridge.scenarios;
  return {
    kind: 'mechanical',
    origin: 'forward_earnings_bridge',
    basis: 'next_four_quarters',
    period,
    eps: { bear: round(s.bear.dilutedEps), base: round(s.base.dilutedEps), bull: round(s.bull.dilutedEps) },
    date: latestReportedDate,
    citation: `forward-earnings-bridge facts: ${bridge.factIds.slice(0, 8).join(', ')}${bridge.factIds.length > 8 ? ', …' : ''}`,
    quote: null,
    shares: { count: s.base.dilutedShares, period },
    ...(system ? { system } : {}),
  };
}

// ------------------------------------------------------------------ derived EPS

export interface PeriodAmount {
  value: number;
  /** `YYYY-MM-DD..YYYY-MM-DD` the amount covers. */
  period: string;
}

/**
 * EPS = income attributable to common holders / weighted-average shares of the
 * SAME period. A share count from another period (e.g. year-to-date shares with
 * a single-quarter income) is refused.
 */
export function epsFromIncome(income: PeriodAmount, shares: PeriodAmount): { eps: number } | { error: 'share_period_mismatch' | 'non_positive_shares' } {
  if (income.period !== shares.period) return { error: 'share_period_mismatch' };
  if (!(shares.value > 0)) return { error: 'non_positive_shares' };
  return { eps: round(income.value / shares.value) };
}
