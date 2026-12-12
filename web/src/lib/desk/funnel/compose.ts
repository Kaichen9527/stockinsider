/**
 * Funnel synthesis (spec: desk-funnel-ranking). Pure: the day's step documents
 * (exposure, launched scan, valuation, timing, cheap value), the stored source
 * health lines and the previous snapshot in; `report.json` and `snapshot.json`
 * content out. No file or network access, so every rule is unit-tested.
 *
 * Top 10 = stocks that passed every gate, ordered by timing score, then base-case
 * upside, then symbol (`timing/order.ts`), cut at `policy.funnel.topN`. The gate
 * and the cut come from the `policy` argument and the report records that
 * policy's version and values, so a threshold edit shows up in the next report.
 *
 * Outputs are rule-derived research signals, not personalised investment advice.
 */
import { DESK_POLICY } from '../core/policy.ts';
import { calendarDaysBetween, isIsoDate, taipeiDate, type IsoDate } from '../core/time.ts';
import type {
  CheapValueReportEntry,
  DataGap,
  DeskDocumentMeta,
  DeskReport,
  DeskSnapshot,
  ExposureCall,
  FunnelGate,
  ReportEntry,
  SnapshotMembership,
  SourceHealthLine,
  SourceHealthReportLine,
  Symbol4,
  WatchlistReportEntry,
} from '../core/types.ts';
import { createDocumentMeta } from '../core/format.ts';
import type { CheapValueDocument } from '../cheap-value/run.ts';
import type { LaunchedDocument, LaunchedStock } from '../launched/run.ts';
import { isReferenceOnly } from '../regime/render.ts';
import type { ExposureDocument } from '../regime/run.ts';
import { orderByTiming, type NotOrderedReason } from '../timing/order.ts';
import type { TimedStock, TimingDocument } from '../timing/run.ts';
import type { StockValuation, ValuationDocument } from '../valuation/run.ts';

/** The policy values the funnel itself applies (defaults to the policy file). */
export interface FunnelPolicy {
  version: string;
  valuation: { minBaseUpside: number };
  funnel: { topN: number; sourceHealthMaxAgeDays: number };
  launched: { minAverageTurnoverTwd: number; windowTradingDays: number };
}

export const FUNNEL_GATES: readonly FunnelGate[] = ['launched', 'valuation', 'valuation_gate', 'timing', 'tradable', 'rank'];

export const FUNNEL_GATE_TEXT: Record<FunnelGate, string> = {
  launched: '未發動（近期無漲停或放量突破、成交值不足或歷史不足）',
  valuation: '估值無法計算（列純動能候補）',
  valuation_gate: '基準上檔未達門檻',
  timing: '技術面歷史不足，無法排序',
  tradable: '處置、暫停交易或當日無成交',
  rank: '排序在名額之外',
};

export interface FunnelInputs {
  tradingDate: IsoDate;
  generatedAt: Date;
  /** Null when the market step failed; `exposureError` says why. */
  exposure: ExposureDocument | null;
  exposureError?: string;
  launched: LaunchedDocument;
  valuation: ValuationDocument;
  timing: TimingDocument;
  /** Null when the cheap-value step failed; `cheapValueError` says why. */
  cheapValue: CheapValueDocument | null;
  cheapValueError?: string;
  /** Stored health lines per source id; null = the source was never synced. */
  sourceHealth: ReadonlyArray<{ id: string; lines: readonly SourceHealthLine[] | null }>;
  /** Sources without a connector yet. */
  plannedSources?: ReadonlyArray<{ id: string; card: string }>;
  /** Latest snapshot strictly before the trading date. */
  previousSnapshot: DeskSnapshot | null;
  policy?: FunnelPolicy;
}

const percent = (value: number, digits = 1) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(digits)}%`;
const gatePercent = (value: number) => `${Math.round(value * 1000) / 10}%`;
const TRIGGER_TEXT = { limit_up: '漲停', volume_breakout: '放量突破' } as const;
const NOT_ORDERED_GATE: Record<NotOrderedReason, FunnelGate> = {
  valuation_null: 'valuation',
  below_valuation_gate: 'valuation_gate',
  insufficient_history: 'timing',
  not_top10_eligible: 'tradable',
};
const WATCH_REASON_TEXT: Record<string, string> = {
  no_trigger: '近期沒有漲停或放量突破',
  turnover_below_floor: '20 日平均成交值未達門檻',
  insufficient_history: '價格歷史不足',
  no_price_data: '沒有價格資料',
};

/** One line naming which kind of forward EPS the ranking stands on, with Forward P/E and the label. */
function forwardEpsReason(valuation: NonNullable<StockValuation['valuation']>): string {
  const klass = valuation.epsClass === 'system' ? '系統估算（可由截止日前資料重算）' : valuation.epsClass === 'sourced' ? '可溯源定錨／券商 EPS' : '前瞻 EPS';
  const pe = valuation.forwardPe ? `Forward P/E ${valuation.forwardPe.base}（${valuation.forwardPe.formula}）` : 'Forward P/E 未記錄';
  return `${klass}：${valuation.eps.period}（${valuation.epsDate}，${valuation.epsSource}）；${pe}`;
}

function meta(doc: DeskDocumentMeta | null) {
  return doc ? { tradingDate: doc.tradingDate, policyVersion: doc.policyVersion, generatedAt: doc.generatedAt } : null;
}

function unknownExposure(reason: string): ExposureCall {
  return { level: 'unknown', confidence: 0, factors: [], gaps: [{ dataset: 'market', reason }], score: null };
}

/** Source health with age on the run day; never-synced and planned sources are explicit failures. */
export function sourceHealthLines(input: Pick<FunnelInputs, 'sourceHealth' | 'plannedSources' | 'generatedAt'>, maxAgeDays: number): SourceHealthReportLine[] {
  const today = taipeiDate(input.generatedAt);
  const lines: SourceHealthReportLine[] = [];
  for (const { id, lines: stored } of input.sourceHealth) {
    if (!stored?.length) {
      lines.push({ source: id, ok: false, checkedAt: '', detail: `${id}: never synced — run \`npm run desk -- sources ${id}\``, ageDays: null, stale: true });
      continue;
    }
    for (const line of stored) {
      const day = line.checkedAt.slice(0, 10);
      const ageDays = isIsoDate(day) ? Math.max(0, calendarDaysBetween(day, today)) : null;
      lines.push({ ...line, ageDays, stale: ageDays === null || ageDays > maxAgeDays });
    }
  }
  for (const planned of input.plannedSources ?? []) {
    lines.push({ source: planned.id, ok: false, checkedAt: '', detail: `${planned.id}: not connected yet (${planned.card})`, ageDays: null, stale: true });
  }
  return lines;
}

interface Located {
  gate: FunnelGate;
  reason: string;
}

export function composeDailyReport(input: FunnelInputs): { report: DeskReport; snapshot: DeskSnapshot } {
  const policy = input.policy ?? DESK_POLICY;
  const { tradingDate, launched, valuation, timing, cheapValue, exposure } = input;
  const gate = policy.valuation.minBaseUpside;
  const topN = policy.funnel.topN;

  const steps: Record<string, DeskDocumentMeta | null> = { market: exposure, launched, valuation, timing, cheapValue };
  for (const [step, doc] of Object.entries(steps)) {
    if (doc && doc.tradingDate !== tradingDate) throw new Error(`desk_report_input_date_mismatch: ${step} is ${doc.tradingDate}, report is ${tradingDate}`);
  }

  const gaps: DataGap[] = [];
  for (const [step, doc] of Object.entries(steps)) {
    if (doc && doc.policyVersion !== policy.version) {
      gaps.push({ dataset: `policy/${step}`, reason: `${step} was built with ${doc.policyVersion}; this report applies ${policy.version} — re-run \`npm run desk -- run\`` });
    }
  }
  if (!exposure) gaps.push({ dataset: 'step/market', reason: input.exposureError ?? 'market step did not run' });
  if (!cheapValue) gaps.push({ dataset: 'step/cheap-value', reason: input.cheapValueError ?? 'cheap-value step did not run' });
  const stepGaps: Array<[string, readonly DataGap[] | undefined]> = [['launched', launched.gaps], ['valuation', valuation.gaps], ['timing', timing.gaps], ['cheap-value', cheapValue?.gaps]];
  for (const [step, list] of stepGaps) for (const gap of list ?? []) gaps.push({ ...gap, dataset: `${step}:${gap.dataset}` });
  for (const error of valuation.inputErrors ?? []) gaps.push({ dataset: 'valuation:input', reason: error });

  const exposureCall = exposure?.exposure ?? unknownExposure(input.exposureError ?? 'market step did not run');
  const referenceOnly = isReferenceOnly(exposureCall);

  // Rank: every stock that passed valuation when valued, re-checked against this policy's gate.
  const launchedBySymbol = new Map<Symbol4, LaunchedStock>(launched.launched.map((item) => [item.symbol, item]));
  const valuedBySymbol = new Map<Symbol4, StockValuation>([...valuation.promoted, ...valuation.belowGate, ...valuation.momentumOnly].map((item) => [item.symbol, item]));
  const timedBySymbol = new Map<Symbol4, TimedStock>([...timing.ordered, ...timing.notOrdered].map((item) => [item.symbol, item]));
  const candidates = valuation.promoted.map((stock) => {
    const timed = timedBySymbol.get(stock.symbol) ?? null;
    if (!timed) gaps.push({ dataset: 'timing', reason: `${stock.symbol} passed valuation but has no timing row` });
    return {
      symbol: stock.symbol,
      stage: stock.stage,
      baseUpside: stock.valuation?.baseUpside ?? null,
      passesGate: stock.valuation?.passesGate ?? null,
      top10Eligible: stock.top10Eligible,
      timing: timed ? timed.timing : null,
      stock,
      timed,
    };
  });
  const { ordered, notOrdered } = orderByTiming(candidates, gate);
  const top = ordered.slice(0, topN);
  const rankOf = new Map(ordered.map((item, i) => [item.symbol, i + 1]));
  const notOrderedReasons = new Map(notOrdered.map(({ item, reason }) => [item.symbol, reason]));

  const excludedByGate: Record<FunnelGate, number> = { launched: 0, valuation: 0, valuation_gate: 0, timing: 0, tradable: 0, rank: 0 };
  excludedByGate.launched = Math.max(0, launched.scanned - launched.launched.length);
  excludedByGate.valuation = valuation.momentumOnly.length;
  excludedByGate.valuation_gate = valuation.belowGate.length;
  for (const { reason } of notOrdered) excludedByGate[NOT_ORDERED_GATE[reason]] += 1;
  excludedByGate.rank = ordered.length - top.length;

  const valued = valuation.promoted.length + valuation.belowGate.length;
  const passedValuationGate = valuation.promoted.length - notOrdered.filter(({ reason }) => reason === 'below_valuation_gate' || reason === 'valuation_null').length;
  const timed = passedValuationGate - excludedByGate.timing;
  const funnel: DeskReport['funnel'] = {
    scanned: launched.scanned,
    launched: launched.launched.length,
    valued,
    passedValuationGate,
    timed,
    tradable: ordered.length,
    listed: top.length,
  };

  /** Why a symbol is not in today's Top 10: the first gate it failed. */
  function locate(symbol: Symbol4): Located {
    const rank = rankOf.get(symbol);
    if (rank !== undefined) return { gate: 'rank', reason: `時機排序第 ${rank} 名，名額 ${topN} 檔` };
    const notOrderedReason = notOrderedReasons.get(symbol);
    const stock = valuedBySymbol.get(symbol);
    if (notOrderedReason) {
      const failed = NOT_ORDERED_GATE[notOrderedReason];
      if (failed === 'valuation_gate') return { gate: failed, reason: `基準上檔 ${percent(stock?.valuation?.baseUpside ?? 0)} 未達門檻 ${gatePercent(gate)}` };
      if (failed === 'timing') return { gate: failed, reason: `技術面歷史不足（${timedBySymbol.get(symbol)?.timing.barCount ?? 0} 根，需 ${timedBySymbol.get(symbol)?.timing.minBars ?? '—'} 根）` };
      if (failed === 'tradable') return { gate: failed, reason: `不可交易：${(stock?.flags ?? []).filter((flag) => flag.startsWith('status:')).join('、') || '當日無成交'}` };
      return { gate: failed, reason: FUNNEL_GATE_TEXT[failed] };
    }
    if (stock?.stage === 'below_gate') return { gate: 'valuation_gate', reason: `基準上檔 ${percent(stock.valuation!.baseUpside)} 未達門檻 ${gatePercent(gate)}` };
    if (stock?.stage === 'momentum_only') return { gate: 'valuation', reason: `估值無法計算：${stock.missingInput ?? stock.nullReason ?? '未知'}` };
    const watch = launched.watchlist.find((entry) => entry.symbol === symbol);
    if (watch) return { gate: 'launched', reason: `未發動：${WATCH_REASON_TEXT[watch.reason] ?? watch.reason}（觀察名單）` };
    const short = launched.insufficientHistory.find((entry) => entry.symbol === symbol);
    if (short) return { gate: 'launched', reason: `價格歷史不足（${short.bars} 根）` };
    return { gate: 'launched', reason: `近 ${policy.launched.windowTradingDays} 個交易日未發動、成交值未達門檻或無報價` };
  }

  const previousMembers = new Map((input.previousSnapshot?.members ?? []).map((member) => [member.symbol, member]));
  const mentionsOf = (symbol: Symbol4) => launchedBySymbol.get(symbol)?.mentions ?? [];
  const triggerReason = (trigger: StockValuation['launchTrigger']) => (trigger ? `已發動：${TRIGGER_TEXT[trigger.type]}（${trigger.date}）` : '已發動');

  const top10: ReportEntry[] = top.map((item, i) => {
    const { stock, timed: timedStock } = item;
    const result = timedStock!.timing;
    const previous = previousMembers.get(item.symbol);
    const since = previous?.since ?? tradingDate;
    const promotion = launchedBySymbol.get(item.symbol)?.promotion ?? null;
    return {
      symbol: item.symbol,
      name: stock.name,
      board: stock.board,
      launchTrigger: stock.launchTrigger,
      valuation: stock.valuation,
      baseUpside: stock.valuation!.baseUpside,
      timingScore: result.score,
      timingMaxAvailable: result.maxAvailable,
      timing: result.components,
      entryZone: result.plan?.entryZone ?? null,
      stop: result.plan ? { price: result.plan.stop.price, atr: result.plan.stop.atr } : null,
      mentions: mentionsOf(item.symbol),
      flags: [...stock.flags, ...timedStock!.notes],
      reasons: [
        triggerReason(stock.launchTrigger),
        `基準上檔 ${percent(stock.valuation!.baseUpside)}（門檻 ${gatePercent(gate)}）`,
        forwardEpsReason(stock.valuation!),
        `時機分 ${result.score}/${result.maxScore}${result.maxAvailable < result.maxScore ? `（可得上限 ${result.maxAvailable}，有缺口）` : ''}`,
        ...(promotion ? [`由觀察名單晉級（觀察自 ${promotion.watchedSince}，${promotion.promotedOn} 發動）`] : []),
        previous ? `自 ${since} 在榜` : '今日新進榜',
        ...(referenceOnly ? ['大盤空手：僅供參考，不建議新增部位'] : []),
      ],
      rank: i + 1,
      since,
      referenceOnly,
    };
  });

  const momentumOnly: ReportEntry[] = valuation.momentumOnly.map((stock) => ({
    symbol: stock.symbol,
    name: stock.name,
    board: stock.board,
    launchTrigger: stock.launchTrigger,
    valuation: null,
    valuationNullReason: stock.nullReason ?? undefined,
    baseUpside: null,
    timingScore: null,
    timingMaxAvailable: null,
    timing: [],
    entryZone: null,
    stop: null,
    mentions: mentionsOf(stock.symbol),
    flags: stock.flags,
    reasons: [triggerReason(stock.launchTrigger), `估值無法計算：${stock.missingInput ?? stock.nullReason ?? '未知'}`, '不進 Top 10'],
    rank: null,
    since: null,
    referenceOnly: false,
  }));

  const watchlist: WatchlistReportEntry[] = [
    ...launched.watchlist.map((entry): WatchlistReportEntry => ({
      symbol: entry.symbol,
      name: entry.name,
      kind: 'unlaunched',
      addedOn: entry.addedOn,
      reason: entry.reason,
      mentions: entry.mentions,
    })),
    // Launched but no verifiable forward EPS (class 3): watched until one can be supplied or recomputed.
    ...valuation.momentumOnly.map((stock): WatchlistReportEntry => ({
      symbol: stock.symbol,
      name: stock.name,
      kind: 'forward_eps_missing',
      addedOn: stock.launchTrigger?.date ?? tradingDate,
      reason: stock.nullReason ?? 'unknown',
      missingInput: stock.missingInput ?? undefined,
      mentions: mentionsOf(stock.symbol),
    })),
  ];

  const cheap: CheapValueReportEntry[] = (cheapValue?.list ?? []).map((item) => ({
    symbol: item.symbol,
    name: item.name,
    board: item.board,
    pe: item.pe,
    peBand: item.peBand,
    launched: item.launched,
    reasons: item.reasons,
  }));

  // Snapshot: who entered, who stayed, who left and at which gate.
  const members: SnapshotMembership[] = top10.map((entry) => ({
    symbol: entry.symbol,
    name: entry.name,
    rank: entry.rank,
    since: entry.since!,
    reason: previousMembers.has(entry.symbol) ? `續留：${entry.reasons.slice(0, 3).join('；')}` : `進榜：${entry.reasons.slice(0, 3).join('；')}`,
  }));
  const entered = members.filter((member) => !previousMembers.has(member.symbol));
  const todayMembers = new Set(members.map((member) => member.symbol));
  const exited: SnapshotMembership[] = [...previousMembers.values()]
    .filter((member) => !todayMembers.has(member.symbol))
    .map((member) => {
      const located = locate(member.symbol);
      return {
        symbol: member.symbol,
        name: member.name,
        rank: null,
        since: member.since,
        exitedOn: tradingDate,
        failedGate: located.gate,
        reason: `退榜：${FUNNEL_GATE_TEXT[located.gate]} — ${located.reason}`,
      };
    })
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  const shortfall = top.length < topN
    ? `只有 ${top.length} 檔通過全部關卡（名額 ${topN} 檔），未補足。各關卡排除：${FUNNEL_GATES.filter((name) => name !== 'rank').map((name) => `${FUNNEL_GATE_TEXT[name]} ${excludedByGate[name]}`).join('；')}。`
    : null;

  const inputDates: Record<string, IsoDate | null> = {};
  for (const [step, doc] of Object.entries(steps)) {
    inputDates[step] = doc?.tradingDate ?? null;
    for (const [key, value] of Object.entries(doc?.inputDates ?? {})) inputDates[`${step}.${key}`] = value;
  }

  const report: DeskReport = {
    ...createDocumentMeta({ kind: 'desk-report', tradingDate, generatedAt: input.generatedAt, inputDates }),
    policyVersion: policy.version,
    kind: 'desk-report',
    exposure: exposureCall,
    referenceOnly,
    thresholds: {
      topN,
      minBaseUpside: gate,
      minAverageTurnoverTwd: policy.launched.minAverageTurnoverTwd,
      launchedWindowTradingDays: policy.launched.windowTradingDays,
      sourceHealthMaxAgeDays: policy.funnel.sourceHealthMaxAgeDays,
    },
    top10,
    watchlist,
    momentumOnly,
    cheapValue: cheap,
    funnel,
    excludedByGate,
    shortfall,
    sourceHealth: sourceHealthLines(input, policy.funnel.sourceHealthMaxAgeDays),
    inputs: Object.fromEntries(Object.entries(steps).map(([step, doc]) => [step, meta(doc)])),
    previousDate: input.previousSnapshot?.tradingDate ?? null,
    entered,
    exited,
    gaps,
  };
  const snapshot: DeskSnapshot = {
    ...createDocumentMeta({ kind: 'desk-snapshot', tradingDate, generatedAt: input.generatedAt, inputDates: { report: tradingDate } }),
    policyVersion: policy.version,
    kind: 'desk-snapshot',
    previousDate: input.previousSnapshot?.tradingDate ?? null,
    members,
    entered,
    exited,
  };
  return { report, snapshot };
}
