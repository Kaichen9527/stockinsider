/**
 * System forward EPS (STOCK-527): the desk's own positive next-four-quarter EPS, built from reported
 * quarterly facts that were PUBLISHED ON OR BEFORE the cutoff date, with the reused
 * `forward-earnings-bridge` projection and its stated assumptions.
 *
 * "Recomputable" is a contract, not a hope:
 * - a fact without a publication date, or published after the cutoff, is dropped (and counted) — a
 *   restated or later quarter can never leak into an earlier day's ranking;
 * - the result carries the formula, the assumptions and a fingerprint of the used facts, so the same
 *   cutoff and the same facts always give the same number (tested);
 * - eight adjacent reported quarters are required (the bridge's own coverage rule); fewer is a named
 *   gap, never an extrapolation.
 *
 * Pure apart from `readFinancialFacts`, which only reads the private data directory.
 */
import fs from 'node:fs';
import { buildForwardEarningsBridge, type ReportedFinancialFact } from '../../forward-earnings-bridge.ts';
import { resolveDeskPath, type DeskDataDir } from '../core/data-dir.ts';
import { fingerprint } from '../core/format.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays, calendarDaysBetween, isIsoDate, taipeiDate, type IsoDate } from '../core/time.ts';
import type { Symbol4 } from '../core/types.ts';
import { bridgeEstimate, type EpsEstimate, type ForwardBridgeLike, type SystemEpsGap, type SystemEstimateNote } from './eps.ts';

export const FINANCIAL_FACTS_ROOT = 'financials/facts';
export const SYSTEM_EPS_MODEL = 'desk-system-forward-eps-v1';

const round = (value: number, digits = 4) => {
  const scale = 10 ** digits;
  return Math.round((value + Number.EPSILON) * scale) / scale;
};
const fmt = (value: number) => (Number.isInteger(value) ? String(value) : String(round(value, 2)));

/** Taipei day of an ISO timestamp or a date already expressed in Taipei time. */
function dayOf(value: string | null | undefined): IsoDate | null {
  if (typeof value !== 'string') return null;
  const day = value.slice(0, 10);
  if (!isIsoDate(day)) return null;
  if (value === day) return day;
  const time = value.slice(10);
  if (!/^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(time)) return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? taipeiDate(instant) : null;
}

/** Facts for one symbol from `financials/facts/<symbol>.json`; a malformed row is reported, never guessed. */
export function readFinancialFacts(dataDir: DeskDataDir, symbol: Symbol4): { facts: ReportedFinancialFact[] | null; errors: string[] } {
  const relative = `${FINANCIAL_FACTS_ROOT}/${symbol}.json`;
  const file = resolveDeskPath(dataDir, relative);
  if (!fs.existsSync(file)) return { facts: null, errors: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return { facts: null, errors: [`${relative}: not valid JSON (${(error as Error).message})`] };
  }
  if (!Array.isArray(parsed)) return { facts: null, errors: [`${relative}: expected a JSON array of reported facts`] };
  const facts: ReportedFinancialFact[] = [];
  const errors: string[] = [];
  parsed.forEach((raw, index) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const problems = [
      typeof item.factId === 'string' && item.factId ? null : 'factId',
      typeof item.factKey === 'string' && item.factKey ? null : 'factKey',
      isIsoDate(item.periodEnd) ? null : 'periodEnd',
      item.periodStart === null || item.periodStart === undefined || isIsoDate(item.periodStart) ? null : 'periodStart',
      typeof item.value === 'number' && Number.isFinite(item.value) ? null : 'value',
    ].filter(Boolean);
    if (problems.length) errors.push(`${relative}[${index}]: invalid ${problems.join(', ')}`);
    else facts.push(item as unknown as ReportedFinancialFact);
  });
  return { facts, errors };
}

/**
 * Facts the system may use on `cutoff`: published on or before it, and for a period that has ended by it.
 * No publication date => unknown when it became public => excluded.
 */
export function factsKnownBy(facts: readonly ReportedFinancialFact[], cutoff: IsoDate): { kept: ReportedFinancialFact[]; excluded: number } {
  const kept: ReportedFinancialFact[] = [];
  for (const fact of facts) {
    const published = dayOf(fact.filingPublishedAt);
    if (published !== null && published <= cutoff && fact.periodEnd <= cutoff) kept.push(fact);
  }
  return { kept, excluded: facts.length - kept.length };
}

export type SystemEpsResult = { estimate: EpsEstimate; gap?: undefined } | { estimate?: undefined; gap: SystemEpsGap };

/**
 * The system's next-four-quarter EPS for `symbol` as known on `cutoff`, or the named gap.
 * Never throws on bad data; a bridge that cannot be built is `system_eps_insufficient` with what is missing.
 */
export function buildSystemEps(
  input: { symbol: Symbol4; facts: readonly ReportedFinancialFact[]; cutoff: IsoDate; close: number | null },
  policy = DESK_POLICY.valuation,
): SystemEpsResult {
  const { kept, excluded } = factsKnownBy(input.facts, input.cutoff);
  const insufficient = (detail: string[]): SystemEpsResult => ({ gap: { reason: 'system_eps_insufficient', detail, factsExcludedAfterCutoff: excluded } });
  if (!kept.length) return insufficient(['no_facts_published_on_or_before_cutoff']);

  let bridge: ReturnType<typeof buildForwardEarningsBridge>;
  try {
    bridge = buildForwardEarningsBridge([...kept], { symbol: input.symbol, evaluationAt: `${input.cutoff}T23:59:59+08:00` });
  } catch (error) {
    return insufficient([`bridge_error: ${(error as Error).message}`]);
  }
  if (bridge.status !== 'complete') return insufficient(bridge.missing);

  const forecast = (bridge as unknown as ForwardBridgeLike).forecastPeriod;
  const latestPeriodEnd = addCalendarDays(forecast.start, -1);
  const age = calendarDaysBetween(latestPeriodEnd, input.cutoff);
  if (age > policy.systemEpsMaxLatestQuarterAgeDays) {
    return {
      gap: {
        reason: 'system_eps_stale',
        detail: [`latest reported quarter ended ${latestPeriodEnd}, ${age} days before ${input.cutoff}; limit ${policy.systemEpsMaxLatestQuarterAgeDays}`],
        factsExcludedAfterCutoff: excluded,
      },
    };
  }

  const like = bridge as unknown as ForwardBridgeLike;
  const used = kept.filter((fact) => like.factIds.includes(fact.factId));
  const latestReported = used.map((fact) => dayOf(fact.filingPublishedAt)!).sort().at(-1) ?? input.cutoff;
  const base = like.scenarios.base;
  const eps = base.dilutedEps;
  const period = `${forecast.start}..${forecast.end}`;
  const forwardPe = input.close !== null && input.close > 0 && eps > 0 ? ` → Forward P/E = 收盤 ${input.close} ÷ ${eps} = ${fmt(input.close / eps)}` : '';
  const note: SystemEstimateNote = {
    label: '系統估算',
    formula: `系統估算（基準）：預估歸屬普通股淨利 ${base.netIncome} ÷ 稀釋加權股數 ${base.dilutedShares} = EPS ${eps}（${period}，${SYSTEM_EPS_MODEL}）${forwardPe}`,
    cutoff: input.cutoff,
    latestReportedPeriodEnd: latestPeriodEnd,
    factsUsed: used.length,
    factsExcludedAfterCutoff: excluded,
    fingerprint: fingerprint({
      model: SYSTEM_EPS_MODEL,
      cutoff: input.cutoff,
      facts: used.map((fact) => [fact.factId, fact.factKey, fact.periodStart ?? null, fact.periodEnd, fact.value, dayOf(fact.filingPublishedAt)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    }),
    assumptions: (like.assumptions ?? []).map((row) => ({ key: row.key, scenarios: { ...row.scenarios }, basis: row.basis })),
  };
  const estimate = bridgeEstimate(like, latestReported, note);
  if (!estimate) return insufficient(['forecast_period_not_four_quarters']);
  return { estimate };
}
