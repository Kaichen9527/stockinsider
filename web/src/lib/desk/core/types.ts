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

export interface Valuation {
  scenarios: ValuationScenario[];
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

export interface ReportEntry {
  symbol: Symbol4;
  name: string;
  launchTrigger: { type: LaunchTrigger; date: TradingDate } | null;
  /** `null` = not computable; the entry is then momentum-only. */
  valuation: Valuation | null;
  valuationNullReason?: string;
  timingScore: number | null;
  timing: TimingComponent[];
  entryZone: { low: number; high: number } | null;
  stop: { price: number; atr: number } | null;
  mentions: SourceMention[];
  /** Markers such as `wait: locked_limit_up`. */
  flags: string[];
  /** Reasons the stock is on this list; every entry and exit is explained. */
  reasons: string[];
}

export interface SourceHealthLine {
  source: string;
  ok: boolean;
  checkedAt: string;
  detail: string;
}

/** `report.json`. */
export interface DeskReport extends DeskDocumentMeta {
  kind: 'desk-report';
  exposure: ExposureCall;
  /** True when exposure is `cash`: the Top 10 is shown as reference only. */
  referenceOnly: boolean;
  top10: ReportEntry[];
  watchlist: ReportEntry[];
  momentumOnly: ReportEntry[];
  cheapValue: ReportEntry[];
  /** How many stocks each gate excluded, by gate name. */
  excludedByGate: Record<string, number>;
  sourceHealth: SourceHealthLine[];
}

export interface SnapshotMembership {
  symbol: Symbol4;
  rank: number | null;
  /** Why the symbol entered, stayed or left the list on this date. */
  reason: string;
  /** Failed gate name when the symbol left. */
  failedGate?: string;
}

/** Daily Top 10 snapshot (`snapshot.json`), kept to explain entries and exits. */
export interface DeskSnapshot extends DeskDocumentMeta {
  kind: 'desk-snapshot';
  members: SnapshotMembership[];
  entered: SnapshotMembership[];
  exited: SnapshotMembership[];
}
