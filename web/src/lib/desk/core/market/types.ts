/**
 * Full-market data rows and the persisted document shape (STOCK-502).
 *
 * Every persisted document names its provider and authority tier. A dataset day
 * that could not be acquired is persisted as `status: 'gap'` with no rows: gaps
 * are shown downstream, never filled with invented values.
 */
import type { DeskDocumentMeta, IsoDate, MarketBoard, Symbol4 } from '../types.ts';

/** One document per board per trading day. */
export const DAILY_DATASETS = ['prices', 'limits', 'institutional', 'margin', 'valuation'] as const;
export type DailyDataset = (typeof DAILY_DATASETS)[number];

/** One document per board per calendar month. */
export const MONTHLY_DATASETS = ['index', 'disposition', 'suspension', 'revenue'] as const;
export type MonthlyDataset = (typeof MONTHLY_DATASETS)[number];

export type MarketDataset = DailyDataset | MonthlyDataset | 'calendar';
export const MARKET_BOARDS: readonly MarketBoard[] = ['TWSE', 'TPEx'];

export type MarketProvider = 'twse' | 'tpex' | 'mops' | 'finmind';
/** `derived` = computed from another official document (TPEx limits from the prior day's quotes). */
export type MarketAuthority = 'official_primary' | 'official_derived' | 'finmind_fallback';
export type MarketDocStatus = 'complete' | 'no_session' | 'gap';

export type AttemptTerminal =
  | 'complete'
  | 'no_data'
  | 'timeout'
  | 'http_error'
  | 'blocked'
  | 'network_error'
  | 'schema_invalid'
  | 'session_mismatch'
  | 'not_configured'
  | 'not_entitled'
  | 'source_missing';

export interface AttemptSummary {
  provider: MarketProvider;
  /** Request URL without credentials (FinMind tokens travel in a header, never the URL). */
  url: string;
  terminal: AttemptTerminal;
  httpStatus: number | null;
  detail: string | null;
  at: string;
}

export interface MarketDocBase<Row> extends DeskDocumentMeta {
  kind: 'desk-market-data';
  dataset: MarketDataset;
  board: MarketBoard;
  /** Trading day (daily), `YYYY-MM` (monthly) or `YYYY` (calendar). */
  period: string;
  status: MarketDocStatus;
  provider: MarketProvider | null;
  authority: MarketAuthority | null;
  /** For FinMind rows: the exchange the data originally came from. */
  upstream: 'twse' | 'tpex' | null;
  sourceUrl: string | null;
  responseSha256: string | null;
  responseBytes: number;
  parserVersion: string;
  rowCount: number;
  rows: Row[];
  /** Board-level figures that are not per-symbol rows (e.g. market margin totals). */
  summary?: Record<string, unknown>;
  /** Monthly / range documents: last date the official data covered. */
  coversThrough?: IsoDate | null;
  /** Range documents: earliest date the source can answer for (older = gap). */
  coverageFrom?: IsoDate | null;
  /** Why the document holds no rows; present iff status is `gap` or `no_session`. */
  gap?: { reason: string; detail: string | null; tries: number; firstSeenAt: string };
  attempts: AttemptSummary[];
}

export interface PriceRow {
  symbol: Symbol4;
  name: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  /** Shares. */
  volume: number;
  /** NT$. */
  turnover: number;
  trades: number | null;
  /** No trade printed this session: OHLC are null, not zero. */
  noTrade: boolean;
  /** TPEx publishes the NEXT session's limits with today's quotes. */
  nextLimitUp?: number | null;
  nextLimitDown?: number | null;
}

/** Official limit prices that apply ON the document's trading day. */
export interface LimitRow {
  symbol: Symbol4;
  limitUp: number | null;
  limitDown: number | null;
  /** Opening reference price (TWSE only; TPEx publishes limits without it). */
  reference: number | null;
}

/** Net shares; foreign includes the foreign dealers' own account. */
export interface InstitutionalRow {
  symbol: Symbol4;
  foreignNet: number;
  trustNet: number;
  dealerNet: number;
  totalNet: number;
}

/** Lots (張 / 交易單位). */
export interface MarginRow {
  symbol: Symbol4;
  marginBuy: number | null;
  marginSell: number | null;
  marginRedeem: number | null;
  marginPrevBalance: number | null;
  marginBalance: number | null;
  shortSell: number | null;
  shortBuy: number | null;
  shortRedeem: number | null;
  shortPrevBalance: number | null;
  shortBalance: number | null;
}

export interface ValuationRow {
  symbol: Symbol4;
  /** Null when the exchange does not compute it (non-positive EPS). */
  pe: number | null;
  pb: number | null;
  dividendYieldPct: number | null;
}

/** One company's revenue for one calendar month (MOPS filing summary). */
export interface RevenueRow {
  symbol: Symbol4;
  /** NT$ thousands. */
  revenue: number | null;
  /** Percent change vs the same month a year earlier; null when MOPS prints none. */
  yoyPct: number | null;
}

export interface IndexBar {
  date: IsoDate;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
}

export interface DispositionEvent {
  symbol: Symbol4;
  name: string;
  announcedDate: IsoDate;
  start: IsoDate;
  end: IsoDate;
  /** e.g. 第一次處置 / 第二次處置. */
  measure: string;
}

export interface SuspensionEvent {
  symbol: Symbol4;
  name: string;
  /** Null when only a resumption inside the source's window is known. */
  suspendedFrom: IsoDate | null;
  /** First trading date back; null = not resumed as of the document. */
  resumedOn: IsoDate | null;
}

export interface CalendarRow {
  date: IsoDate;
  name: string;
  /** True = exchange closed; false = a listed trading day (first / last trading day notes). */
  closed: boolean;
}

export type MarketDoc<Row = unknown> = MarketDocBase<Row>;

export type ParseResult<Row> =
  | { kind: 'rows'; rows: Row[]; summary?: Record<string, unknown>; coversThrough?: IsoDate | null; coverageFrom?: IsoDate | null }
  | { kind: 'no_data'; detail: string }
  | { kind: 'schema_invalid'; detail: string }
  | { kind: 'session_mismatch'; detail: string };
