/** `outcomes.md`: win rates by launch trigger, then every recorded entry. Missing values print as `—`. */
import type { BarrierResult, HorizonResult } from './evaluate.ts';
import type { OutcomeRecord, OutcomesDocument, OutcomeStats } from './run.ts';

const GROUP_TEXT = { limit_up: '漲停', volume_breakout: '放量突破', all: '全部' } as const;
const BARRIER_TEXT: Record<BarrierResult['state'], string> = {
  success: '成功',
  failure: '失敗',
  indeterminate: '不確定（同日雙觸）',
  not_hit: '未觸及',
  pending: '未到期',
  data_gap: '資料缺口',
};
const HORIZON_TEXT = { pending: '未到期', no_quote: '當日無成交', data_gap: '資料缺口' } as const;
const MAX_GAP_LINES = 40;

const cell = (value: unknown) => String(value ?? '—').replace(/\|/gu, '｜').replace(/\n/gu, ' ');
const percent = (value: number | null) => (value === null ? '—' : `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`);

export function winRateText(stats: OutcomeStats): string {
  return stats.winRate === null ? '—' : `${(stats.winRate * 100).toFixed(1)}%`;
}

function horizonCell(item: HorizonResult): string {
  return item.state === 'ready' ? `${percent(item.return)}（超額 ${percent(item.excess)}）` : HORIZON_TEXT[item.state];
}

function recordRow(record: OutcomeRecord): string {
  const { barrier } = record;
  const marks = [record.backfilled ? '回填（不計勝率）' : null, record.referenceOnly ? '大盤空手' : null, ...record.notes].filter(Boolean).join('；');
  return `| ${[
    record.entryDate,
    `${record.symbol} ${record.name}`,
    record.launchTrigger ? GROUP_TEXT[record.launchTrigger.type] : '—',
    record.rank,
    ...record.horizons.map(horizonCell),
    `${BARRIER_TEXT[barrier.state]}${barrier.date ? `（${barrier.date}，第 ${barrier.day} 日）` : ''}`,
    marks || '—',
  ]
    .map(cell)
    .join(' | ')} |`;
}

export function renderOutcomes(document: OutcomesDocument): string {
  const { thresholds, stats, records } = document;
  const target = `+${Math.round(thresholds.targetGainPct * 100)}%`;
  const stop = `${Math.round(thresholds.stopLossPct * 100)}%`;
  const lines = [
    '# 研究台成效追蹤',
    '',
    `政策 ${document.policyVersion}｜產生 ${document.generatedAt}｜價格資料至 上市 ${document.inputDates.prices_TWSE ?? '—'}、上櫃 ${document.inputDates.prices_TPEx ?? '—'}`,
    '',
    '依規則推導的研究訊號紀錄，不是個人化投資建議，也不是機率預測；本檔只存在本機，不上傳、不提交。',
    '',
    `## ${thresholds.barrierWindowTradingDays} 個交易日內先觸 ${target} 或 ${stop}`,
    '',
    '| 發動類型 | 勝率 | 樣本數（成功＋失敗） | 成功 | 失敗 | 不確定 | 未觸及 | 未到期 | 資料缺口 | 進榜次數 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...stats.map((s) => `| ${[GROUP_TEXT[s.group], winRateText(s), s.sampleSize, s.success, s.failure, s.indeterminate, s.notHit, s.pending, s.dataGap, s.entries].join(' | ')} |`),
    '',
    `勝率＝成功／（成功＋失敗）。已觸界者即計入；未到期、未觸及、不確定與資料缺口不算成功也不算失敗。回填榜單 ${document.backfilledCount} 筆不計入。`,
    '',
    '## 進榜紀錄',
    '',
  ];
  if (!records.length) lines.push('尚無 Top 10 進榜紀錄。', '');
  else {
    const horizons = thresholds.horizonsTradingDays.map((days) => `${days} 日`);
    lines.push(
      `| 進榜日 | 股票 | 發動 | 名次 | ${horizons.join(' | ')} | 先觸結果 | 標記 |`,
      `| --- | --- | --- | --- | ${horizons.map(() => '---').join(' | ')} | --- | --- |`,
      ...[...records].reverse().map(recordRow),
      '',
      '報酬自進榜日收盤起算（含除權息還原）；超額＝個股報酬－所屬市場價格指數報酬（指數不含息）。未計手續費、稅與滑價。',
      '',
    );
  }
  if (document.gaps.length) {
    lines.push('## 資料缺口', '', ...document.gaps.slice(0, MAX_GAP_LINES).map((gap) => `- ${gap.dataset}: ${gap.reason}`));
    if (document.gaps.length > MAX_GAP_LINES) lines.push(`- 另有 ${document.gaps.length - MAX_GAP_LINES} 筆（見 outcomes.json）`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}
