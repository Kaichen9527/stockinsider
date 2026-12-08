/**
 * Pure helpers for TWSE / TPEx after-trading JSON.
 *
 * Copied (not imported) from `tw-market.ts` (`normalizeOfficialFieldName`,
 * `findOfficialFieldIndex`, `twseNumber`) because that module transitively
 * imports `vnext/runtime.ts`, which the desk must not load.
 */
import { assertIsoDate, type IsoDate } from '../time.ts';

/** Four-digit TWSE / TPEx common-stock code (no ETF `00xx`, warrants or bonds). */
export const COMMON_STOCK_CODE = /^[1-9]\d{3}$/u;

export function isCommonStockCode(value: string): boolean {
  return COMMON_STOCK_CODE.test(value);
}

export function cleanCell(value: unknown): string {
  return String(value ?? '')
    .replace(/<[^>]*>/gu, '')
    .replace(/&nbsp;/gu, ' ')
    .normalize('NFKC')
    .trim();
}

/** Field header -> comparable key: NFKC, no whitespace, no HTML, no brackets or percent signs. */
export function normalizeFieldName(value: unknown): string {
  return cleanCell(value).replace(/[\s　]/gu, '').replace(/[()（）％%]/gu, '').toLowerCase();
}

export function findFieldIndex(fields: readonly string[], aliases: readonly string[], from = 0): number {
  const wanted = aliases.map(normalizeFieldName);
  for (let index = from; index < fields.length; index += 1) if (wanted.includes(fields[index])) return index;
  return -1;
}

/**
 * Official numeric cell -> number, or null for the exchange's "no value" markers
 * (`--`, `---`, `-`, empty, `N/A`). Never invents a zero.
 */
export function officialNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = cleanCell(value).replace(/,/gu, '').replace(/^X/u, '');
  if (!text || /^-+$/u.test(text) || /^n\/?a$/iu.test(text)) return null;
  if (!/^[+-]?\d+(?:\.\d+)?$/u.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `115/12/04`, `115.12.04`, `1151204`, `115年12月04日` (ROC) or `2026/12/04`, `2026-12-04`, `20261204` -> ISO. */
export function officialDate(value: unknown): IsoDate | null {
  const text = cleanCell(value);
  let match = /^(\d{2,3})[/.年-](\d{1,2})[/.月-](\d{1,2})日?$/u.exec(text);
  if (match) return isoOrNull(Number(match[1]) + 1911, Number(match[2]), Number(match[3]));
  match = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/u.exec(text);
  if (match) return isoOrNull(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{4})(\d{2})(\d{2})$/u.exec(text);
  if (match) return isoOrNull(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{3})(\d{2})(\d{2})$/u.exec(text);
  if (match) return isoOrNull(Number(match[1]) + 1911, Number(match[2]), Number(match[3]));
  return null;
}

function isoOrNull(year: number, month: number, day: number): IsoDate | null {
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  try {
    return assertIsoDate(iso);
  } catch {
    return null;
  }
}

/** `115/11/25～115/12/01` (any tilde / dash separator) -> ISO pair. */
export function officialDateRange(value: unknown): { start: IsoDate; end: IsoDate } | null {
  const parts = cleanCell(value).split(/\s*[～~〜至]\s*|\s+-\s+/u);
  if (parts.length !== 2) return null;
  const start = officialDate(parts[0]);
  const end = officialDate(parts[1]);
  return start && end ? { start, end } : null;
}

export function compactDate(date: IsoDate): string {
  return assertIsoDate(date).replace(/-/gu, '');
}

export function slashDate(date: IsoDate): string {
  return assertIsoDate(date).replace(/-/gu, '/');
}

/** Index of the table whose headers contain every alias group, or -1. */
export function findTable(
  tables: readonly Record<string, unknown>[],
  required: readonly (readonly string[])[],
): number {
  return tables.findIndex((table) => {
    if (!Array.isArray(table.fields)) return false;
    const fields = table.fields.map(normalizeFieldName);
    return required.every((aliases) => findFieldIndex(fields, aliases) >= 0);
  });
}
