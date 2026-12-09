/**
 * Debate run record (spec: desk-debate, "Record Date, Input Fingerprint and
 * Per-Model Usage"). This file is the read contract the `/desk` page uses; the
 * manual debate runner (STOCK-516) writes one `debates/<file>.json` per run in
 * this shape under DESK_DATA_DIR.
 *
 * The input fingerprint covers only the stock's report inputs (not the prompt
 * version or model), so the page can tell "inputs changed since last debate"
 * by recomputing it from today's report entry. The page never re-runs a debate.
 */
import { fingerprint } from '../core/format.ts';
import type { DeskDocumentMeta, IsoDate, ReportEntry, Symbol4, VerdictLevel } from '../core/types.ts';

export const DEBATE_ROOT = 'debates';
export const DEBATE_RUN_KIND = 'desk-debate-run';

/** Usage one model consumed; tokens are null when the CLI did not report them. */
export interface DebateUsage {
  /** e.g. `claude-sonnet-5-5`, `gpt-6.1-terra`. */
  model: string;
  /** `claude` or `codex`. */
  cli: string;
  requests: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface DebateStockResult {
  symbol: Symbol4;
  name?: string;
  /** Trading date of the report the debate read. */
  reportDate: IsoDate;
  verdict: VerdictLevel;
  /** Risk-manager reasons, at most 3. */
  reasons: string[];
  /** `debateInputFingerprint` of the report entry the debate read. */
  inputFingerprint: string;
  usage: DebateUsage[];
  /** Evidence values that did not match the inputs (checked by the runner). */
  citationMismatches?: string[];
}

export interface DebateRunRecord extends DeskDocumentMeta {
  kind: typeof DEBATE_RUN_KIND;
  /** Taipei timestamp the run finished. */
  runAt: string;
  requestCap: number;
  requestsUsed: number;
  stocks: DebateStockResult[];
  /** Shortlisted but not debated (over 12, cap reached, CLI failure). */
  notDebated: Array<{ symbol: Symbol4; reason: string }>;
  /** Per-model totals for the run. */
  usage: DebateUsage[];
}

/** The report inputs a debate reads; rank, stay dates and wording are excluded. */
export function debateInputs(entry: ReportEntry) {
  return {
    symbol: entry.symbol,
    launchTrigger: entry.launchTrigger,
    valuation: entry.valuation,
    timing: entry.timing,
    timingScore: entry.timingScore,
    entryZone: entry.entryZone,
    stop: entry.stop,
    mentions: entry.mentions,
    flags: entry.flags,
  };
}

export function debateInputFingerprint(entry: ReportEntry): string {
  return fingerprint(debateInputs(entry));
}

export interface LatestDebate {
  runAt: string;
  result: DebateStockResult;
}

/** Latest debate per symbol across runs (by `runAt`). */
export function latestDebateBySymbol(runs: readonly DebateRunRecord[]): Map<Symbol4, LatestDebate> {
  const latest = new Map<Symbol4, LatestDebate>();
  for (const run of [...runs].sort((a, b) => a.runAt.localeCompare(b.runAt))) {
    for (const result of run.stocks ?? []) latest.set(result.symbol, { runAt: run.runAt, result });
  }
  return latest;
}

export type DebateStatus =
  | { state: 'none' }
  | { state: 'current' | 'inputs_changed'; runAt: string; result: DebateStockResult };

export function debateStatus(entry: ReportEntry, latest: ReadonlyMap<Symbol4, LatestDebate>): DebateStatus {
  const found = latest.get(entry.symbol);
  if (!found) return { state: 'none' };
  const state = found.result.inputFingerprint === debateInputFingerprint(entry) ? 'current' : 'inputs_changed';
  return { state, runAt: found.runAt, result: found.result };
}

export function isDebateRunRecord(value: unknown): value is DebateRunRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<DebateRunRecord>;
  return record.kind === DEBATE_RUN_KIND && typeof record.runAt === 'string' && Array.isArray(record.stocks) && Array.isArray(record.usage);
}
