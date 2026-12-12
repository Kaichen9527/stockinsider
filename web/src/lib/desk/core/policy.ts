/**
 * Research-desk policy: the ONLY place funnel thresholds live.
 *
 * Every later desk module reads its numbers from `DESK_POLICY`; none may hard-code
 * a threshold. Changing a value here changes the next report, and
 * `DESK_POLICY_VERSION` must be bumped in the same edit so each report records
 * which policy produced it (spec: desk-funnel-ranking, "Keep Thresholds in One
 * Policy File"). The policy test pins the version to a fingerprint of the values,
 * so editing a number without bumping the version fails `npm run test:desk`.
 *
 * Outputs are rule-derived research signals, not personalised investment advice.
 */

export const DESK_POLICY_VERSION = 'desk-policy-v1.9.0';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

const policy = {
  version: DESK_POLICY_VERSION,

  /** Market exposure call (desk-market-regime). */
  market: {
    /** Index trend moving-average windows (trading days). */
    trendShortMaDays: 20,
    trendLongMaDays: 60,
    /** Breadth = share of stocks above their 20-day average; below this with both indices under MA60 => `cash`. */
    breadthCashBelow: 0.35,
    breadthMaDays: 20,
    /** Minimum index bars before the trend factor is trusted; fewer => `unknown`. */
    minIndexBars: 60,
    /** MA60 slope = MA60 today vs MA60 this many sessions ago. */
    slopeLookbackDays: 5,
    /** Breadth at or above => supportive; below the weak line => adverse. */
    breadthStrongAtLeast: 0.55,
    breadthWeakBelow: 0.45,
    /** Share of listed stocks with enough closes; lower => breadth is not trusted (`unknown`). */
    breadthMinCoverage: 0.9,
    /** Foreign net buy/sell (TWSE + TPEx, NT$) summed over N sessions. */
    foreignFlowDays: 5,
    /** TWSE margin amount: short window vs index direction, long window for leverage build-up. */
    marginShortDays: 5,
    marginLongDays: 20,
    marginOverheatPct: 0.08,
    /** Foreign TAIEX-futures net open interest change (contracts) over N sessions. */
    futuresChangeDays: 5,
    futuresChangeContracts: 5_000,
    /** Overseas indices: share above their own MA; too few or too old => gap. */
    overseasMaDays: 20,
    overseasMinAvailable: 3,
    overseasMaxStaleDays: 10,
    overseasStrongShare: 0.8,
    overseasWeakShare: 0.2,
    /** Percentile of today's market median P/E within the stored window. */
    peLookbackDays: 250,
    peMinObservations: 120,
    peExpensivePercentile: 80,
    peCheapPercentile: 20,
    /** `normal` needs at least this score AND TAIEX at or above its long MA; otherwise `reduced`. */
    normalMinScore: 3,
    /** Confidence deducted per missing non-price factor. */
    confidencePenaltyForeignFlow: 0.25,
    confidencePenaltyOptional: 0.1,
  },

  /** "Already launched" gate (desk-launched-scan). */
  launched: {
    /** A trigger must fall within the last N trading days. */
    windowTradingDays: 10,
    /** Close above the prior N-day high ... */
    breakoutHighDays: 25,
    /** ... on volume >= ratio x prior N-day average volume. */
    volumeRatioMin: 1.4,
    volumeAverageDays: 50,
    /** 20-day average turnover (NT$) floor. */
    turnoverAverageDays: 20,
    minAverageTurnoverTwd: 50_000_000,
    /** Official limit-up band (fraction of previous close); the official daily limit price wins when present. */
    limitUpFallbackPct: 0.1,
    /** Hold-above-breakout: closes stay >= breakout price for sessions in [min, max] after the breakout. */
    holdMinSessions: 1,
    holdMaxSessions: 5,
    /** Points of the hold-above-breakout component (same weight as the launch-radar rubric). */
    holdScorePoints: 20,
    /** A price re-base this large is a split / capital change, so earlier share volumes are re-based too. */
    shareRebaseMinChangePct: 0.25,
    /** Overheated / wait markers. */
    overheatedAboveMa20Pct: 0.15,
    overheatedAboveBreakoutPct: 0.1,
  },

  /** Source intake (desk-source-intake). */
  sources: {
    /** A mention counts for N days from its ORIGINAL publication time. */
    freshnessDays: 30,
    /** Older mentions count only with a dated catalyst within the next N months. */
    catalystWindowMonths: 6,
    /** Telegram / PTT look-back for pagination. */
    lookbackDays: 45,
    /** 定錨 member-site reading: low rate and a daily cap. */
    investanchorsMinIntervalMs: 8_000,
    investanchorsDailyArticleCap: 40,
  },

  /** Anchored valuation (desk-anchored-valuation). */
  valuation: {
    /** Own-history P/E percentiles for bear / base / bull. */
    bearPercentile: 25,
    basePercentile: 50,
    bullPercentile: 75,
    /**
     * Minimum historical P/E observations; fewer => `insufficient_pe_history`.
     * One observation = the official P/E on the last stored trading day of a
     * calendar month (see `peSampling`), so 48 = four years of month-ends.
     */
    minPeObservations: 48,
    /** `month_end`: one P/E per calendar month (daily prints are not independent observations). */
    peSampling: 'month_end',
    /** Own-history window read for the P/E band (calendar months ending at the trading date). */
    peHistoryMonths: 60,
    /** Base-case upside vs latest close required to leave valuation stage (fraction). */
    minBaseUpside: 0.15,
    /** A source estimate (定錨 / broker / owner worksheet) older than this is shown but not used. */
    sourceEstimateMaxAgeDays: 180,
    /** From this calendar month on, the forward fiscal year is next year (Jan..Jun => this year). */
    forwardYearSwitchMonth: 7,
    /**
     * The trailing (exchange-implied) EPS stands in for forward EPS only when it is
     * stable: |TTM EPS / TTM EPS ~12 months earlier - 1| <= this. Peak-cycle or
     * one-off earnings otherwise make "TTM x median P/E" a fake upside.
     */
    trailingEpsMaxYoyChange: 0.5,
    /** Compare against the stored print closest before asOf - N months, at most `trailingEpsCompareToleranceDays` older. */
    trailingEpsCompareMonths: 12,
    trailingEpsCompareToleranceDays: 10,
    /**
     * System forward EPS (STOCK-527): the latest reported quarter the projection starts from must
     * end no more than this many calendar days before the cutoff date; older => `system_eps_stale`.
     * A quarter's filing is due within 45 days (Q4: 90), so ~200 days still holds one quarter that
     * may legitimately be un-filed plus the filing lag; beyond that the "next four quarters" label
     * would be a guess. Eight adjacent reported quarters are required by the bridge itself.
     */
    systemEpsMaxLatestQuarterAgeDays: 200,
  },

  /**
   * Technical and chips timing (desk-technical-timing). The score orders stocks
   * that already passed the valuation gate; it never admits one. Max 100 points:
   * technical 70 + chips 30. A component whose input is missing scores `null`
   * (a gap) and its points are NOT redistributed to the others.
   */
  technical: {
    /** Minimum daily bars (on one price basis) to compute anything; fewer => `insufficient_history`. */
    minBars: 240,
    macd: { fast: 12, slow: 26, signal: 9 },
    atrDays: 14,
    /** Reference stop = entry reference (latest close) - multiple x ATR. */
    atrStopMultiple: 2,
    /** Reference entry zone = [max(close - multiple x ATR, MA20 when below close), close]. */
    entryZoneAtrMultiple: 1,
    /** Chips windows (trading days) for foreign / investment-trust net flows and the margin change. */
    chipsShortDays: 5,
    chipsLongDays: 20,
    /** Trend: close vs the long MA, and the long MA's change over N sessions. */
    trendMaDays: 200,
    trendSlopeLookbackDays: 5,
    /** Relative strength: stock return minus its board index return over N bars. */
    relativeStrengthShortDays: 20,
    relativeStrengthLongDays: 63,
    /** KD (indicatorts kdj: RSV period, K and D smoothing). K > D below `kdOverboughtAt` = full points. */
    kd: { rsvDays: 9, kDays: 3, dDays: 3 },
    kdOverboughtAt: 80,
    /** RSI: full points inside [low, high]; partial up to `rsiOverheatedAbove`. */
    rsiDays: 14,
    rsiFullLow: 50,
    rsiFullHigh: 70,
    rsiOverheatedAbove: 80,
    /** MA stack: close > MA5 > MA20 > MA60, counted as ordered adjacent pairs (0..3). */
    maStackDays: [5, 20, 60],
    /** Volume ratio = latest volume / median of the last N volumes (technical-features-v2 definition). */
    volumeMedianDays: 20,
    volumeRatioMin: 1.2,
    /** ATR(14) / close: at or below `low` full points, at or below `high` partial. */
    atrRiskLowPct: 0.035,
    atrRiskHighPct: 0.06,
    /** Margin balance change over `chipsLongDays`: <= 0 full, <= this partial, above = chasing. */
    marginChaseMaxPct: 0.1,
    /** Points per component: [full, partial]; partial 0 = binary rule. */
    points: {
      trend_close_above_ma: [5, 0],
      trend_ma_rising: [5, 0],
      relative_strength_short: [5, 0],
      relative_strength_long: [5, 0],
      macd: [10, 5],
      kd: [10, 5],
      rsi: [10, 5],
      ma_stack: [10, 5],
      volume_ratio: [5, 0],
      atr_risk: [5, 2],
      foreign_net_short: [5, 0],
      foreign_net_long: [5, 0],
      trust_net_short: [5, 0],
      trust_net_long: [5, 0],
      margin_change: [10, 5],
    },
  },

  /** Cheap-value tab (desk-funnel-ranking). */
  cheapValue: {
    /** P/E at or below own N-year percentile ... */
    ownHistoryYears: 5,
    ownHistoryPercentile: 25,
    /** ... and at or below this multiple of the market median P/E. */
    maxMarketMedianMultiple: 0.7,
    /** Revenue YoY averaged over the last N months must be >= min. */
    revenueMonths: 3,
    minRevenueYoy: 0,
    /** A month's revenue is due by this day of the following month (next trading day if closed); until it has passed the month is not used. */
    revenueFilingDay: 10,
  },

  /** Funnel and ranking (desk-funnel-ranking). */
  funnel: {
    topN: 10,
    /** A source whose last sync check is older than N calendar days on the trading day is marked stale in the report. */
    sourceHealthMaxAgeDays: 2,
  },

  /** Manual multi-role debate (desk-debate). */
  debate: {
    maxStocksPerRun: 12,
    /** bull, bear, risk-manager verdict. */
    callsPerStock: 3,
    /** Per-run request cap = maxStocksPerRun x callsPerStock. */
    maxRequestsPerRun: 36,
    /** The scheduled daily run must never call an AI CLI. */
    allowInScheduledRun: false,
  },

  /** Outcome tracking (desk-private-report). */
  outcomes: {
    horizonsTradingDays: [5, 20, 60],
    targetGainPct: 0.2,
    stopLossPct: -0.15,
    barrierWindowTradingDays: 20,
  },

  /** Local run schedule (generated, never installed by an agent). */
  schedule: {
    timeZone: 'Asia/Taipei',
    dailyRunLocalTime: '21:35',
    /** Regular session open: a day's Top 10 produced after the next open is hindsight (outcome tracking). */
    marketOpenLocalTime: '09:00',
    /** TWSE / TPEx regular session close, Asia/Taipei. */
    marketCloseLocalTime: '13:30',
  },
} as const;

export const DESK_POLICY = deepFreeze(policy);
export type DeskPolicy = typeof DESK_POLICY;
