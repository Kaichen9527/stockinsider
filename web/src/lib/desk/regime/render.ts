/**
 * Report wording for the exposure call. The daily report (STOCK-513) places
 * `renderExposureSection` first and uses `top10Heading` / `isReferenceOnly`, so a
 * `cash` call shows the banner while the Top 10 is still computed.
 */
import type { ExposureCall, ExposureLevel } from '../core/types.ts';
import type { IsoDate } from '../core/time.ts';

export const NO_NEW_POSITIONS_BANNER = '⚠️ **不建議新增部位**：大盤判斷為空手，以下名單僅供參考。';
export const UNKNOWN_EXPOSURE_BANNER = '⚠️ **大盤無法判斷**：核心價量資料缺漏，缺口見下方。';
export const REFERENCE_ONLY_LABEL = '僅供參考';

const LEVEL_TEXT: Record<ExposureLevel, string> = { normal: '正常', reduced: '減碼', cash: '空手', unknown: '無法判斷' };

export function isReferenceOnly(call: ExposureCall): boolean {
  return call.level === 'cash';
}

export function exposureBanner(call: ExposureCall): string | null {
  return call.level === 'cash' ? NO_NEW_POSITIONS_BANNER : call.level === 'unknown' ? UNKNOWN_EXPOSURE_BANNER : null;
}

export function top10Heading(call: ExposureCall): string {
  return isReferenceOnly(call) ? `Top 10（${REFERENCE_ONLY_LABEL}）` : 'Top 10';
}

const cell = (value: unknown) => String(value ?? '—').replace(/\|/gu, '｜').replace(/\n/gu, ' ');
const points = (value: number | null | undefined) => (value == null ? '' : `${value > 0 ? '+' : ''}${value}　`);

export function renderExposureSection(call: ExposureCall, tradingDate: IsoDate): string {
  const banner = exposureBanner(call);
  const lines = [`## 大盤判斷（${tradingDate}）：${LEVEL_TEXT[call.level]}（${call.level}）`, ''];
  if (banner) lines.push(`> ${banner}`, '');
  lines.push(
    call.level === 'unknown' ? '信心 0%' : `信心 ${Math.round(call.confidence * 100)}%｜總分 ${points(call.score).trim() || '0'}（規則分數，不是機率）`,
    '',
    '| 因子 | 讀數 | 日期 | 貢獻 |',
    '|---|---|---|---|',
    ...call.factors.map((factor) =>
      `| ${cell(factor.factor)} | ${cell(factor.value)} | ${cell(factor.date)} | ${factor.gap ? '缺資料' : cell(`${points(factor.points)}${factor.contribution ?? ''}`)} |`),
  );
  if (call.gaps.length) {
    lines.push('', '資料缺口：', ...call.gaps.map((gap) => `- ${gap.dataset}：${gap.reason}${gap.lastSeen ? `（最後可用 ${gap.lastSeen}）` : ''}`));
  }
  return `${lines.join('\n')}\n`;
}
