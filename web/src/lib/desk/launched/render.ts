/** Markdown view of the launched scan. */
import type { LaunchedDocument, LaunchedStock } from './run.ts';

function row(item: LaunchedStock): string {
  const trigger = `${item.trigger!.type} ${item.trigger!.date}`;
  const hold = item.hold.points ? `+${item.hold.points}（${item.hold.rawValue} 日）` : item.hold.points === 0 ? '0' : '缺';
  const promoted = item.promotion ? `${item.promotion.promotedOn} 由觀察名單晉級` : '';
  return `| ${item.symbol} ${item.name} | ${item.board} | ${trigger} | ${item.close ?? '-'} | ${hold} | ${item.flags.join('<br>')} | ${promoted} |`;
}

function table(title: string, items: LaunchedStock[]): string[] {
  if (!items.length) return [`## ${title}（0）`, '', '無', ''];
  return [
    `## ${title}（${items.length}）`,
    '',
    '| 股票 | 市場 | 觸發 | 收盤 | 守穩分 | 標記 | 備註 |',
    '|---|---|---|---|---|---|---|',
    ...items.map(row),
    '',
  ];
}

export function renderLaunchedScan(document: LaunchedDocument): string {
  const lines = [
    `# 已發動掃描 ${document.tradingDate}`,
    '',
    `政策版本 ${document.policyVersion}；掃描 ${document.scanned} 檔；已發動 ${document.launched.length} 檔；歷史不足 ${document.insufficientHistory.length} 檔。`,
    '研究訊號，不是投資建議。',
    '',
    ...table('已發動', document.launched.filter((item) => item.top10Eligible)),
    ...table('已發動但不進 Top 10（處置／停牌／無報價）', document.launched.filter((item) => !item.top10Eligible)),
    `## 觀察名單（${document.watchlist.length}）`,
    '',
    ...(document.watchlist.length
      ? document.watchlist.map((item) => `- ${item.symbol} ${item.name ?? ''}：${item.addedOn} 起觀察，${item.reason}，提及 ${item.mentions.length} 次`)
      : ['無']),
    '',
  ];
  if (document.gaps.length) lines.push('## 資料缺口', '', ...document.gaps.map((gap) => `- ${gap.dataset}: ${gap.reason}`), '');
  return `${lines.join('\n')}\n`;
}
