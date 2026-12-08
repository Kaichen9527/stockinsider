/** Markdown view of the timing score. Entry zones and stops are research references only. */
import type { TimingComponent } from '../core/types.ts';
import type { NotOrderedReason } from './order.ts';
import type { TimedStock, TimingDocument } from './run.ts';

const pct = (value: number) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
const num = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2));

const NOT_ORDERED: Record<NotOrderedReason, string> = {
  valuation_null: '無估值（僅動能）',
  below_valuation_gate: '未過估值關卡',
  insufficient_history: '日線不足（insufficient_history）',
  not_top10_eligible: '處置／停牌／今日無成交，不入榜',
};

function componentRow(item: TimingComponent): string {
  const raw = item.rawValue === null ? '-' : typeof item.rawValue === 'number' ? num(item.rawValue) : item.rawValue;
  const points = item.points === null ? `缺口（${item.gap?.reason ?? '-'}）` : `${item.points} / ${item.maxPoints}`;
  return `| ${item.group === 'chips' ? '籌碼' : '技術'} | ${item.name} | ${raw} | ${points} | ${item.detail ?? ''} |`;
}

function stock(item: TimedStock): string[] {
  const t = item.timing;
  const head = item.rank !== null ? `### ${item.rank}. ` : '### ';
  if (t.state === 'insufficient_history') {
    return [`${head}${item.symbol} ${item.name}（${item.board}）日線 ${t.barCount} 根，未滿 ${t.minBars} 根：insufficient_history`, ''];
  }
  const lines = [
    `${head}${item.symbol} ${item.name}（${item.board}）時機分 ${t.score} / ${t.maxScore}（技術 ${t.technicalScore}、籌碼 ${t.chipsScore}${t.chipsComplete ? '' : '，籌碼有缺口，權重不重配'}）；基準上檔 ${pct(item.baseUpside)}`,
    '',
  ];
  if (t.plan) {
    lines.push(
      `- 參考進場區 ${num(t.plan.entryZone.low)} ~ ${num(t.plan.entryZone.high)}；ATR(${t.plan.stop.atrDays}) ${num(t.plan.stop.atr)}；停損參考 ${num(t.plan.stop.price)}（收盤 − ${t.plan.stop.multiple}×ATR）— **${t.plan.label}**`,
    );
  } else lines.push('- 參考進場區／停損：ATR 無法計算，不提供');
  if (item.notOrderedReason) lines.push(`- 未排序：${NOT_ORDERED[item.notOrderedReason]}`);
  if (item.flags.length) lines.push(`- 標記：${item.flags.join('；')}`);
  if (item.notes.length) lines.push(`- 價格基準：${item.notes.join('；')}`);
  lines.push('', '| 類別 | 分項 | 原始值 | 得分 | 依據 |', '| --- | --- | --- | --- | --- |', ...t.components.map(componentRow), '');
  return lines;
}

export function renderTiming(doc: TimingDocument): string {
  const lines = [
    `# 技術面與籌碼時機分 ${doc.tradingDate}`,
    '',
    `政策 ${doc.policyVersion}；模型 ${doc.modelVersion}；滿分 ${doc.maxScore}。時機分只用來排序已通過估值關卡（基準上檔 ≥ ${pct(doc.valuationGate)}）的股票，不會讓未過關者入榜。分數為規則訊號，不是機率；進場區與停損為研究參考，非交易指示。`,
    '',
    `通過估值 ${doc.counts.promoted} 檔：排序 ${doc.counts.ordered}、未排序 ${doc.counts.not_ordered}；籌碼缺口 ${doc.counts.chips_incomplete} 檔；未計分：未過估值 ${doc.counts.below_valuation_gate}、無估值 ${doc.counts.valuation_null}。`,
    '',
    '## 排序',
    '',
  ];
  if (!doc.ordered.length) lines.push('（無）', '');
  for (const item of doc.ordered) lines.push(...stock(item));
  if (doc.notOrdered.length) {
    lines.push('## 通過估值但未排序', '');
    for (const item of doc.notOrdered) lines.push(...stock(item));
  }
  if (doc.notScored.length) {
    lines.push('## 未計分（未過估值關卡）', '');
    for (const item of doc.notScored) lines.push(`- ${item.symbol} ${item.name}：${NOT_ORDERED[item.reason]}${item.baseUpside === null ? '' : `（基準上檔 ${pct(item.baseUpside)}）`}`);
    lines.push('');
  }
  if (doc.gaps.length) {
    lines.push('## 資料缺口', '');
    for (const gap of doc.gaps) lines.push(`- ${gap.dataset}：${gap.reason}`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
