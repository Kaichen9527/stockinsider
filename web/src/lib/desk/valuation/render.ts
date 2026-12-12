/** Markdown view of the anchored valuation. */
import type { SourceEstimateRow } from './eps.ts';
import type { StockValuation, ValuationDocument } from './run.ts';

const pct = (value: number) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
const num = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2));
const range = (r: { low: number; high: number } | null) => (r ? (r.low === r.high ? num(r.low) : `${num(r.low)}~${num(r.high)}`) : '-');

const BASIS: Record<string, string> = { fiscal_year: '年度', next_four_quarters: '未來四季', trailing_four_quarters: '近四季（落後）' };
const ORIGIN: Record<string, string> = { investanchors: '定錨', broker: '投顧摘要', owner_worksheet: '估值工作表' };
const REASON: Record<string, string> = {
  missing_publication_date: '缺發布日期',
  future_dated: '發布日晚於估值日',
  missing_citation: '缺引用（網址或原句）',
  no_eps_basis: '無 EPS 依據（未驗證註記）',
  period_unspecified: '未標期間',
  period_not_annual: '非全年期間（不年化）',
  reported_not_estimate: '已公布實績，非預估',
  basis_unspecified: '未表明為預估',
  past_period: '期間已過',
  stale: '過舊',
  ambiguous_symbol: '同句多檔，無法歸屬',
};

function sourceRow(row: SourceEstimateRow, used: boolean): string {
  const status = used ? '**採用為基準**' : row.usable ? '可用（未採用）' : REASON[row.reason ?? ''] ?? row.reason;
  const cite = row.url ? `[連結](${row.url})` : '-';
  const target = row.targetPrice !== null ? ` 目標價 ${num(row.targetPrice)}` : '';
  return `  - 來源估 ${ORIGIN[row.origin]} ${row.publishedDate ?? '無日期'}：${row.period ?? '未標期間'} EPS ${range(row.eps)} × 本益比 ${range(row.pe)}${row.impliedTarget ? ` = ${range(row.impliedTarget)}` : ''}${target}；${status}；${cite}`;
}

function valued(item: StockValuation): string[] {
  const v = item.valuation!;
  const [bear, base, bull] = v.scenarios;
  const lines = [
    `### ${item.symbol} ${item.name}（${item.board}）基準上檔 ${pct(v.baseUpside)}；關卡 ${pct(v.gate)}`,
    '',
    `- 前瞻 EPS 類別：${v.epsClass === 'system' ? '系統估算（可由截止日前資料重算）' : '可溯源定錨／券商 EPS'}；Forward P/E ${v.forwardPe ? `${num(v.forwardPe.base)}（${v.forwardPe.formula}；保守 ${num(v.forwardPe.bear)} / 樂觀 ${num(v.forwardPe.bull)}）` : '—'}`,
    `- 收盤 ${num(v.close)}；EPS 來源：${v.epsSource}（${BASIS[v.eps.basis]}，${v.epsDate}${trailing(item)}）；引用：${v.eps.citation}${v.eps.quote ? `「${v.eps.quote}」` : ''}`,
    `- 本益比帶（自身月底 ${v.peBandRange.from}..${v.peBandRange.to}，樣本 ${v.peBand.sampleSize} 個月，空白 ${item.peBlankMonths} 個月）：P25 ${num(v.peBand.p25)} / P50 ${num(v.peBand.p50)} / P75 ${num(v.peBand.p75)}`,
    `- 熊 ${num(bear.eps)}×${num(bear.pe)}=${num(bear.target)}（${pct(bear.upside)}）｜基準 ${num(base.eps)}×${num(base.pe)}=${num(base.target)}（${pct(base.upside)}）｜牛 ${num(bull.eps)}×${num(bull.pe)}=${num(bull.target)}（${pct(bull.upside)}）`,
  ];
  if (v.eps.system) {
    const n = v.eps.system;
    lines.push(`- ${n.label}：${n.formula}`);
    lines.push(`  - 截止日 ${n.cutoff}；最近財報期末 ${n.latestReportedPeriodEnd}；使用 ${n.factsUsed} 筆財報事實，截止後發布而排除 ${n.factsExcludedAfterCutoff} 筆；重算指紋 ${n.fingerprint.slice(0, 12)}`);
    for (const a of n.assumptions) lines.push(`  - 假設 ${a.key}：保守 ${num(a.scenarios.bear)} / 基準 ${num(a.scenarios.base)} / 樂觀 ${num(a.scenarios.bull)}（${a.basis}）`);
  }
  if (item.mechanical && v.eps.kind === 'source') {
    const m = item.mechanical;
    lines.push(`  - ${m.estimate.kind === 'mechanical' && m.estimate.origin === 'forward_earnings_bridge' ? '系統估算' : '歷史參考（不計入資格）'} ${m.estimate.period}（${BASIS[m.estimate.basis]}）：基準 ${num(m.scenarios[1].target)}（${pct(m.scenarios[1].upside)}）`);
  }
  const usedRow = v.eps.kind === 'source' ? item.sourceRows.find((row) => row.usable && row.url === v.eps.citation && row.period === v.eps.period && row.publishedDate === v.eps.date) : undefined;
  for (const row of item.sourceRows) lines.push(sourceRow(row, row === usedRow));
  if (item.flags.length) lines.push(`- 標記：${item.flags.join('；')}`);
  lines.push('');
  return lines;
}

function trailing(item: StockValuation): string {
  const check = item.trailingCheck;
  if (!check) return '';
  // A blank official P/E a year ago (trailing EPS <= 0) is a turnaround, not a missing print.
  if (check.change === null && check.verdict === 'trailing_eps_unstable' && check.priorDate) return `；${check.priorDate} 官方本益比空白（當時近四季 EPS ≤ 0），轉盈不視為穩定`;
  if (check.change === null) return `；近四季 EPS 無法與 ${check.priorDate ?? '一年前'} 比對`;
  return `；近四季 EPS 較 ${check.priorDate}（${num(check.priorEps!)}）變動 ${pct(check.change)}`;
}

function nulled(item: StockValuation): string {
  const notes = item.sourceRows.length ? `；來源列 ${item.sourceRows.length}（${item.sourceRows.map((row) => REASON[row.reason ?? ''] ?? '可用').join('、')}）` : '';
  const gap = item.systemGap ? `；系統估算缺口：${item.systemGap.detail.join('、')}${item.systemGap.factsExcludedAfterCutoff ? `（截止後發布而排除 ${item.systemGap.factsExcludedAfterCutoff} 筆）` : ''}` : '';
  const reference = item.mechanical && !item.systemGap ? `；歷史 EPS 參考 ${item.mechanical.estimate.period}（基準 ${num(item.mechanical.estimate.eps.base)}，不計入資格）` : '';
  return `- ${item.symbol} ${item.name}（${item.board}）：valuation: null — ${item.nullReason}（缺：${item.missingInput}）；本益比月底樣本 ${item.peSampleSize}${reference}${gap}${trailing(item)}${notes}`;
}

export function renderValuation(document: ValuationDocument): string {
  const h = document.peHistory;
  const lines = [
    `# 定錨式估值 ${document.tradingDate}`,
    '',
    `政策版本 ${document.policyVersion}；已發動 ${document.counts.launched} 檔：晉級 ${document.promoted.length}、未達關卡 ${document.belowGate.length}、純動能候補 ${document.momentumOnly.length}。`,
    `本益比歷史：月底取樣，近 ${h.windowMonths} 個月已存 ${h.monthEndsStored} 個月底（${h.from ?? '-'}..${h.to ?? '-'}）。`,
    '研究訊號，不是投資建議。',
    '',
    `## 晉級（基準上檔 ≥ ${pct(document.gate)}）（${document.promoted.length}）`,
    '',
    ...(document.promoted.length ? document.promoted.flatMap(valued) : ['無', '']),
    `## 未達關卡（${document.belowGate.length}）`,
    '',
    ...(document.belowGate.length ? document.belowGate.flatMap(valued) : ['無', '']),
    `## 純動能候補（無估值，不進 Top 10）（${document.momentumOnly.length}）`,
    '',
    ...(document.momentumOnly.length ? document.momentumOnly.map(nulled) : ['無']),
    '',
  ];
  if (document.gaps.length) lines.push('## 資料缺口', '', ...document.gaps.map((gap) => `- ${gap.dataset}: ${gap.reason}`), '');
  if (document.inputErrors.length) lines.push('## 手動估值列錯誤', '', ...document.inputErrors.map((error) => `- ${error}`), '');
  return `${lines.join('\n')}\n`;
}
