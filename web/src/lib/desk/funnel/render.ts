/**
 * `report.md`: the daily report in reading order — market call, Top 10, entries
 * and exits, funnel counts, watchlist, momentum-only, cheap value, source health,
 * inputs and gaps. Missing values print as `—` with the gap named; none is invented.
 */
import type { DeskReport, ReportEntry, SourceMention } from '../core/types.ts';
import { exposureBanner, renderExposureSection, top10Heading } from '../regime/render.ts';
import { FUNNEL_GATES, FUNNEL_GATE_TEXT } from './compose.ts';

const cell = (value: unknown) => String(value ?? '—').replace(/\|/gu, '｜').replace(/\n/gu, ' ');
const percent = (value: number | null | undefined) => (value == null ? '—' : `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`);
const TRIGGER_TEXT = { limit_up: '漲停', volume_breakout: '放量突破' } as const;
/** Gap lines printed in the Markdown; report.json keeps all of them. */
const MAX_GAP_LINES = 40;

function trigger(entry: Pick<ReportEntry, 'launchTrigger'>): string {
  return entry.launchTrigger ? `${TRIGGER_TEXT[entry.launchTrigger.type]} ${entry.launchTrigger.date}` : '—';
}

function mentionSummary(mentions: readonly SourceMention[]): string {
  if (!mentions.length) return '無來源提及';
  const latest = mentions.reduce((a, b) => (a.publishedAt >= b.publishedAt ? a : b));
  const sources = [...new Set(mentions.map((mention) => mention.source))].join('、');
  return `${mentions.length} 則（${sources}；最近 ${latest.publishedAt.slice(0, 10)}）`;
}

function top10Detail(entry: ReportEntry): string[] {
  const lines = [`### ${entry.rank}. ${entry.symbol} ${entry.name}（${entry.board}）`, ''];
  lines.push(...entry.reasons.map((reason) => `- ${reason}`));
  const v = entry.valuation;
  if (v) {
    if (v.eps.system) lines.push(`- ${v.eps.system.label}：${v.eps.system.formula}（截止 ${v.eps.system.cutoff}；財報事實 ${v.eps.system.factsUsed} 筆，截止後排除 ${v.eps.system.factsExcludedAfterCutoff} 筆；指紋 ${v.eps.system.fingerprint.slice(0, 12)}）`);
    else if (v.forwardPe) lines.push(`- Forward P/E ${v.forwardPe.base}：${v.forwardPe.formula}（EPS 期間 ${v.eps.period}，${v.epsDate}，${v.epsSource}）；保守 ${v.forwardPe.bear} / 樂觀 ${v.forwardPe.bull}`);
    lines.push(`- 估值（EPS ${v.eps.origin}，${v.epsSource}；本益比帶 ${v.peBandRange.from}~${v.peBandRange.to}，${v.peBand.sampleSize} 個月底）：${v.scenarios.map((s) => `${s.scenario} ${s.eps}×${s.pe}=${s.target}（${percent(s.upside)}）`).join('；')}；收盤 ${v.close}`);
  }
  lines.push(`- 參考進場區 ${entry.entryZone ? `${entry.entryZone.low}~${entry.entryZone.high}` : '—（無法計算）'}；參考停損 ${entry.stop ? `${entry.stop.price}（ATR ${entry.stop.atr}）` : '—（無法計算）'}（研究參考，非指令）`);
  const groupLine = (group: 'technical' | 'chips') => {
    const rows = entry.timing.filter((component) => component.group === group);
    return rows.length ? rows.map((component) => `${component.name} ${component.points ?? '—'}${component.maxPoints !== undefined ? `/${component.maxPoints}` : ''}`).join('、') : '—';
  };
  lines.push(`- 技術分項：${groupLine('technical')}`, `- 籌碼分項：${groupLine('chips')}`);
  const gaps = entry.timing.filter((component) => component.points === null);
  if (gaps.length) lines.push(`- 時機分缺口：${gaps.map((component) => component.name).join('、')}（權重不重分配）`);
  lines.push(`- 來源提及：${mentionSummary(entry.mentions)}`);
  if (entry.flags.length) lines.push(`- 標記：${entry.flags.join('、')}`);
  lines.push('');
  return lines;
}

export function renderDailyReport(report: DeskReport): string {
  const lines: string[] = [
    `# 研究台日報 ${report.tradingDate}`,
    '',
    `政策 ${report.policyVersion}｜產生 ${report.generatedAt}｜Top ${report.thresholds.topN}｜基準上檔門檻 ${Math.round(report.thresholds.minBaseUpside * 1000) / 10}%`,
    '',
    '依規則推導的研究訊號，不是個人化投資建議；本檔只存在本機，不上傳、不提交。',
    '',
    renderExposureSection(report.exposure, report.tradingDate).trimEnd(),
    '',
    `## ${top10Heading(report.exposure)}`,
    '',
  ];
  const banner = exposureBanner(report.exposure);
  if (banner && report.referenceOnly) lines.push(`> ${banner}`, '');
  if (report.shortfall) lines.push(`> ${report.shortfall}`, '');
  if (report.top10.length) {
    lines.push('| 名次 | 股票 | 時機分 | 基準上檔 | 發動 | 參考進場區 | 參考停損 | 在榜自 |', '|---|---|---|---|---|---|---|---|');
    for (const entry of report.top10) {
      lines.push(
        `| ${entry.rank} | ${cell(`${entry.symbol} ${entry.name}`)} | ${entry.timingScore ?? '—'} | ${percent(entry.baseUpside)} | ${trigger(entry)} | ${entry.entryZone ? `${entry.entryZone.low}~${entry.entryZone.high}` : '—'} | ${entry.stop?.price ?? '—'} | ${entry.since ?? '—'} |`,
      );
    }
    lines.push('', ...report.top10.flatMap(top10Detail));
  } else {
    lines.push('今日沒有股票通過全部關卡。', '');
  }

  lines.push('## 進退榜', '');
  if (report.previousDate === null) lines.push('首份快照：沒有更早的快照可比對，今日在榜者皆記為進榜。');
  else lines.push(`比對 ${report.previousDate} 快照。`);
  if (report.previousDate !== null && !report.entered.length && !report.exited.length) lines.push('與前一份快照相同，無進退榜。');
  for (const member of report.entered) lines.push(`- 進榜 ${member.symbol} ${member.name ?? ''}（第 ${member.rank} 名，${member.since}）`);
  for (const member of report.exited) lines.push(`- 退榜 ${member.symbol} ${member.name ?? ''}（${member.since} 進榜，${member.exitedOn} 退榜；關卡 ${member.failedGate}）：${member.reason.replace(/^退榜：/u, '')}`);
  lines.push('');

  const f = report.funnel;
  lines.push(
    '## 漏斗',
    '',
    `掃描 ${f.scanned} → 已發動 ${f.launched} → 可估值 ${f.valued} → 過估值門檻 ${f.passedValuationGate} → 可排序 ${f.timed} → 可交易 ${f.tradable} → 入榜 ${f.listed}`,
    '',
    '| 關卡 | 排除 |',
    '|---|---|',
    ...FUNNEL_GATES.map((gate) => `| ${FUNNEL_GATE_TEXT[gate]} | ${report.excludedByGate[gate]} |`),
    '',
    '## 觀察名單（來源提及、尚未發動；或已發動但缺可核實的前瞻 EPS）',
    '',
  );
  if (!report.watchlist.length) lines.push('無。');
  for (const entry of report.watchlist) {
    if (entry.kind === 'forward_eps_missing') lines.push(`- ${entry.symbol} ${entry.name ?? ''}：待補前瞻 EPS（${entry.reason}）；缺：${entry.missingInput ?? '—'}；已發動 ${entry.addedOn}，不進 Top 10`);
    else lines.push(`- ${entry.symbol} ${entry.name ?? '（無價格資料）'}：${entry.reason}；觀察自 ${entry.addedOn}；${mentionSummary(entry.mentions)}`);
  }
  lines.push('', '## 純動能候補（已發動、估值無法計算，不進 Top 10）', '');
  if (!report.momentumOnly.length) lines.push('無。');
  for (const entry of report.momentumOnly) lines.push(`- ${entry.symbol} ${entry.name}：${trigger(entry)}；${entry.reasons[1]}${entry.flags.length ? `；${entry.flags.join('、')}` : ''}`);
  lines.push('', '## 便宜價值（不要求已發動，不進 Top 10）', '');
  if (report.inputs.cheapValue === null) lines.push('本日未產出（見資料缺口）。');
  else if (!report.cheapValue.length) lines.push('無。');
  for (const entry of report.cheapValue) lines.push(`- ${entry.symbol} ${entry.name}（本益比 ${entry.pe}）：${entry.reasons.join('；')}`);

  lines.push('', '## 來源健康', '', '| 來源 | 狀態 | 檢查時間 | 說明 |', '|---|---|---|---|');
  for (const line of report.sourceHealth) {
    const state = !line.ok ? '失敗' : line.stale ? `過期（${line.ageDays} 天）` : '正常';
    lines.push(`| ${cell(line.source)} | ${state} | ${cell(line.checkedAt || '—')} | ${cell(line.detail)} |`);
  }

  lines.push('', '## 輸入', '', '| 步驟 | 交易日 | 政策 | 產生 |', '|---|---|---|---|');
  for (const [step, input] of Object.entries(report.inputs)) {
    lines.push(input ? `| ${step} | ${input.tradingDate} | ${input.policyVersion} | ${input.generatedAt} |` : `| ${step} | — | — | 未產出 |`);
  }
  if (report.gaps.length) {
    lines.push('', `## 資料缺口（${report.gaps.length}）`, '');
    for (const gap of report.gaps.slice(0, MAX_GAP_LINES)) lines.push(`- ${gap.dataset}：${gap.reason}${gap.lastSeen ? `（最後可用 ${gap.lastSeen}）` : ''}`);
    if (report.gaps.length > MAX_GAP_LINES) lines.push(`- …另 ${report.gaps.length - MAX_GAP_LINES} 筆，見 report.json`);
  }
  lines.push('');
  return lines.join('\n');
}
