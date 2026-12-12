/**
 * Shared desk types: market data rows, the document envelope every persisted
 * desk file carries, and the report / snapshot shapes. Later cards fill these
 * in; they must extend, not fork, these definitions.
 *
 * Nothing here is a probability: scores are rule-derived research signals.
 */
import type { IsoDate } from './time.ts';
import type { EpsEstimate } from '../valuation/eps.ts';

export type { IsoDate } from './time.ts';

/** `YYYY-MM-DD` Asia/Taipei trading date. */
export type TradingDate = IsoDate;

/** Four-digit TWSE / TPEx common-stock code, e.g. `2330`. */
export type Symbol4 = string;

export type MarketBoard = 'TWSE' | 'TPEx';

/** Daily OHLCV bar in NT$ / shares, unadjusted unless `adjusted` says otherwise. */
export interface DailyBar {
  date: TradingDate;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Shares traded. */
  volume: number;
  /** NT$ traded value. */
  turnover: number;
  /** Official limit-up price for the day, when published. */
  limitUp?: number | null;
  /** Official limit-down price for the day, when published. */
  limitDown?: number | null;
}

/** Why a value is absent. Gaps are shown in reports, never filled with invented numbers. */
export interface DataGap {
  dataset: string;
  reason: string;
  /** Latest date the dataset was seen, when known. */
  lastSeen?: TradingDate | null;
}

export type ExposureLevel = 'normal' | 'reduced' | 'cash' | 'unknown';
export type LaunchTrigger = 'limit_up' | 'volume_breakout';
export type VerdictLevel = 'keep' | 'downgrade' | 'veto';

/** Envelope for every JSON document the desk persists. */
export interface DeskDocumentMeta {
  schemaVersion: number;
  kind: string;
  policyVersion: string;
  /** Trading day the document describes. */
  tradingDate: TradingDate;
  /** Taipei timestamp with `+08:00`. */
  generatedAt: string;
  /** Latest input date per dataset, so every number traces to a dated input. */
  inputDates: Record<string, TradingDate | null>;
}

export interface FactorReading {
  factor: string;
  value: number | string | null;
  date: TradingDate | null;
  contribution: string | null;
  /** Signed score this factor added to the call; null = gap or informational row. */
  points?: number | null;
  gap?: DataGap;
}

export interface ExposureCall {
  level: ExposureLevel;
  /** 0..1 confidence in the call; lowered by missing optional factors. */
  confidence: number;
  factors: FactorReading[];
  gaps: DataGap[];
  /** Sum of factor points; null when the level is `unknown`. */
  score?: number | null;
}

export interface ValuationScenario {
  scenario: 'bear' | 'base' | 'bull';
  eps: number;
  pe: number;
  target: number;
  /** Fraction vs latest close, e.g. 0.18 = +18%. */
  upside: number;
}

/**
 * Which kind of verifiable forward EPS a valuation stands on (STOCK-527):
 * `sourced` = a dated, cited, forward annual EPS from 定錨 / a broker / the owner worksheet;
 * `system` = the system's own positive next-four-quarter EPS, recomputable from data published
 * on or before the cutoff plus stated assumptions. Historical-only EPS never reaches a valuation.
 */
export type ForwardEpsClass = 'sourced' | 'system';

/** Forward P/E = close / forecast EPS, per scenario, with the arithmetic spelled out. */
export interface ForwardPe {
  bear: number;
  base: number;
  bull: number;
  /** e.g. `收盤 100 ÷ 預估 EPS 5.75 = 17.39`. */
  formula: string;
}

export interface Valuation {
  scenarios: ValuationScenario[];
  /** Optional only so reports written before STOCK-527 still load; new reports always carry it. */
  epsClass?: ForwardEpsClass;
  forwardPe?: ForwardPe;
  epsSource: string;
  epsDate: TradingDate;
  peBand: { p25: number; p50: number; p75: number; sampleSize: number };
  /** The EPS input in full: basis (fiscal year / next four quarters / trailing), period, citation. */
  eps: EpsEstimate;
  peBandRange: { from: TradingDate; to: TradingDate; sampling: 'month_end' };
  /** Latest close the upside is measured against. */
  close: number;
  /** Base-case upside vs close (fraction). */
  baseUpside: number;
  /** Policy gate the upside was compared with (fraction). */
  gate: number;
  passesGate: boolean;
  modelVersion: string;
}

export interface TimingComponent {
  name: string;
  rawValue: number | string | null;
  /** Points awarded; null = gap (the points are not redistributed). */
  points: number | null;
  gap?: DataGap;
  /** Points the component can award at most (from the policy). */
  maxPoints?: number;
  group?: 'technical' | 'chips' | 'launch';
  /** Human-readable inputs behind `rawValue`, e.g. `K 72.1 / D 65.4`. */
  detail?: string;
}

export interface SourceMention {
  source: string;
  publishedAt: string;
  url?: string;
}

/** A Top 10 or momentum-only row. */
export interface ReportEntry {
  symbol: Symbol4;
  name: string;
  board: MarketBoard;
  launchTrigger: { type: LaunchTrigger; date: TradingDate } | null;
  /** `null` = not computable; the entry is then momentum-only. */
  valuation: Valuation | null;
  valuationNullReason?: string;
  /** Base-case upside (fraction); null when valuation is null. */
  baseUpside: number | null;
  timingScore: number | null;
  /** Highest score the computable components could reach (gaps lower it). */
  timingMaxAvailable: number | null;
  timing: TimingComponent[];
  entryZone: { low: number; high: number } | null;
  stop: { price: number; atr: number } | null;
  mentions: SourceMention[];
  /** Markers such as `wait: locked_limit_up`. */
  flags: string[];
  /** Reasons the stock is on this list; every entry and exit is explained. */
  reasons: string[];
  /** 1-based Top 10 rank; null outside the Top 10. */
  rank: number | null;
  /** First trading day of the current Top 10 stay; null outside the Top 10. */
  since: TradingDate | null;
  /** True when exposure is `cash`: listed for reference only. */
  referenceOnly: boolean;
}

/** Source-mentioned but not launched. */
export interface WatchlistReportEntry {
  symbol: Symbol4;
  name: string | null;
  /**
   * `unlaunched` (default when absent): mentioned by a source, no launch yet.
   * `forward_eps_missing`: launched, but no verifiable forward EPS (historical EPS only or inputs
   * insufficient); `reason` is the valuation null reason and `missingInput` says what to supply.
   */
  kind?: 'unlaunched' | 'forward_eps_missing';
  missingInput?: string;
  addedOn: TradingDate;
  /** Why it has not launched (`no_trigger`, `turnover_below_floor`, `insufficient_history`, `no_price_data`). */
  reason: string;
  mentions: SourceMention[];
}

export interface CheapValueReportEntry {
  symbol: Symbol4;
  name: string;
  board: MarketBoard;
  pe: number;
  peBand: { p25: number; sampleSize: number } | null;
  launched: boolean | null;
  reasons: string[];
}

export interface SourceHealthLine {
  source: string;
  ok: boolean;
  checkedAt: string;
  detail: string;
}

/** Report-level source health: the stored sync line plus how old it is on the trading day. */
export interface SourceHealthReportLine extends SourceHealthLine {
  /** Calendar days between the check and the trading day; null when never checked. */
  ageDays: number | null;
  stale: boolean;
}

/**
 * Funnel gates in order. A stock is excluded at the first gate it fails:
 * `launched` (no trigger / turnover / history), `valuation` (null: momentum-only),
 * `valuation_gate` (base upside below the gate), `timing` (insufficient bars),
 * `tradable` (disposition / suspension / no quote), `rank` (outside the top N).
 */
export type FunnelGate = 'launched' | 'valuation' | 'valuation_gate' | 'timing' | 'tradable' | 'rank';

/** `report.json`. */
export interface DeskReport extends DeskDocumentMeta {
  kind: 'desk-report';
  exposure: ExposureCall;
  /** True when exposure is `cash`: the Top 10 is shown as reference only. */
  referenceOnly: boolean;
  /** Policy values this report applied (the version alone does not show them). */
  thresholds: { topN: number; minBaseUpside: number; minAverageTurnoverTwd: number; launchedWindowTradingDays: number; sourceHealthMaxAgeDays: number };
  top10: ReportEntry[];
  watchlist: WatchlistReportEntry[];
  momentumOnly: ReportEntry[];
  cheapValue: CheapValueReportEntry[];
  /** Stocks left at each stage, scanned -> top N. */
  funnel: { scanned: number; launched: number; valued: number; passedValuationGate: number; timed: number; tradable: number; listed: number };
  /** How many stocks each gate excluded, by gate name. */
  excludedByGate: Record<FunnelGate, number>;
  /** Set when fewer than `topN` stocks pass every gate. */
  shortfall: string | null;
  sourceHealth: SourceHealthReportLine[];
  /** Policy version and trading date of every step document the report was built from. */
  inputs: Record<string, { tradingDate: TradingDate; policyVersion: string; generatedAt: string } | null>;
  /** Trading day of the snapshot entries/exits are compared against; null on the first run. */
  previousDate: TradingDate | null;
  entered: SnapshotMembership[];
  exited: SnapshotMembership[];
  gaps: DataGap[];
}

export interface SnapshotMembership {
  symbol: Symbol4;
  name?: string;
  rank: number | null;
  /** Why the symbol entered, stayed or left the list on this date. */
  reason: string;
  /** First trading day of the stay. */
  since?: TradingDate;
  /** Trading day the symbol left (exits only). */
  exitedOn?: TradingDate;
  /** Failed gate name when the symbol left. */
  failedGate?: FunnelGate;
}

/** Daily Top 10 snapshot (`snapshot.json`), kept to explain entries and exits. */
export interface DeskSnapshot extends DeskDocumentMeta {
  kind: 'desk-snapshot';
  /** Trading day of the snapshot this one continues; null on the first run. */
  previousDate: TradingDate | null;
  members: SnapshotMembership[];
  entered: SnapshotMembership[];
  exited: SnapshotMembership[];
}
