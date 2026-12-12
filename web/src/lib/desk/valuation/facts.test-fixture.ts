/**
 * Reported quarterly facts for the system forward EPS tests (STOCK-527): a flat company, so the
 * bridge's no-growth base case has a closed form — base next-four-quarter EPS = 4 x quarterly EPS.
 */
import type { ReportedFinancialFact } from '../../forward-earnings-bridge.ts';
import { addCalendarDays, type IsoDate } from '../core/time.ts';

/** Eight adjacent quarter ends ending 2026-09-30 (oldest first). */
export const QUARTER_ENDS = ['2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'] as const;

const quarterStart = (end: string) => `${end.slice(0, 4)}-${String(Math.floor((Number(end.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;

export interface QuarterlyFactOptions {
  symbol: string;
  /** Quarterly diluted EPS; the base next-four-quarter EPS is 4 x this. */
  quarterlyEps: number;
  /** Quarter ends to emit; default all eight. */
  quarters?: readonly string[];
  /** Days between a quarter end and its filing; default 40. */
  lagDays?: number;
  /** Per-quarter publication date override. */
  publishedOn?: Record<string, IsoDate | null>;
}

export function quarterlyFacts(options: QuarterlyFactOptions): ReportedFinancialFact[] {
  const shares = 1000;
  const income = options.quarterlyEps * shares;
  const revenue = 10_000;
  const values: Record<string, number> = {
    quarterly_revenue: revenue,
    quarterly_gross_profit: 3_000,
    // Operating income equals common income: no below-operating residual.
    quarterly_operating_income: income,
    quarterly_net_income_attributable_to_common: income,
    diluted_weighted_average_shares: shares,
    quarterly_diluted_eps: options.quarterlyEps,
  };
  const facts: ReportedFinancialFact[] = [];
  for (const end of options.quarters ?? QUARTER_ENDS) {
    const published = options.publishedOn && end in options.publishedOn ? options.publishedOn[end] : addCalendarDays(end, options.lagDays ?? 40);
    for (const [factKey, value] of Object.entries(values)) {
      facts.push({
        factId: `${options.symbol}:${factKey}:${end}`,
        factKey,
        periodStart: quarterStart(end),
        periodEnd: end,
        durationKind: 'quarterly',
        value,
        unit: factKey === 'quarterly_diluted_eps' ? 'TWD/share' : 'TWD',
        sourceRef: `https://example.invalid/mops/${options.symbol}/${end}`,
        filingPublishedAt: published,
        provider: 'test-fixture',
        authorityTier: 'official_filing',
      } as ReportedFinancialFact);
    }
  }
  return facts;
}
