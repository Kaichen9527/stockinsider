/**
 * Deterministic stock-mention extraction (spec: desk-source-intake).
 *
 * A stock is recognised only from an official four-digit code or an exact name /
 * alias. Anything ambiguous is recorded as unresolved; nothing is guessed.
 * The alias idea comes from `research-v2.ts` (`getSymbolAliases`), copied here so
 * the desk imports no legacy or gate module.
 */
import type { StockRef } from './stock-master.ts';

export type UnresolvedReason =
  | 'name_matches_multiple_companies'
  | 'common_word_name'
  | 'crosses_word_boundary'
  | 'name_code_conflict'
  | 'year_like_number'
  | 'numeric_context'
  | 'bare_number';

export interface UnresolvedMention {
  token: string;
  reason: UnresolvedReason;
  candidates: string[];
}

export interface ExtractedMentions {
  symbols: string[];
  unresolved: UnresolvedMention[];
}

export const DEFAULT_ALIASES: Readonly<Record<string, string>> = {
  台積: '2330',
  台積電: '2330',
  TSMC: '2330',
  聯發科技: '2454',
  MediaTek: '2454',
  旺宏電子: '2337',
  Wiwynn: '6669',
  Quanta: '2382',
  世界先進: '5347',
};

/**
 * Official short names that are also ordinary words, places or foreign firms.
 * On their own they are ambiguous; they count only next to their code.
 */
const COMMON_WORD_NAMES: ReadonlySet<string> = new Set(
  ('幸福 統一 大成 地球 恆大 大洋 大東 大將 得力 正道 直得 台南 和大 生達 冠軍 厚生 中華 環科 全新 盟立 可成 卓越 太子 新建 新興 ' +
    '華園 欣欣 統領 高林 特力 遠見 大量 全科 創意 傳奇 三星 建國 工信 順天 鳳凰 百一 浪凡 居易 無敵 必應 全國 信義 台火 大華 台端 ' +
    '正達 全台 海華 上福 金橋 至上 寶一 日友 高力 櫻花 巨大 福興 秋雨 懷特 精華 合世 雄順 綠意 正德 六角 王座 滿心 全域 進階 好德 ' +
    '精確 公準 單井 長盛 位速 利機 熱映 中天 聯合 光明 金雨 大恭 雙美 合一 力士 辣椒 數字 天剛 士開 世界 青雲 能率 新門 雙喜 陸海 ' +
    '中連 全家 上奇 久正 橘子 互動 是方 宏觀 安心 大樹 上洋 民盛 德勝 網家 星雲 霹靂 花王 時報 大田 北基 明安 關中 有益 惠普 森田 ' +
    '大中 大立 長廣 上品 穩得 精金 立德 中工 中環 新產 台產 高技 先益 勝一 安可 邦特 優盛 實威 聚和 信實 勤美 利勤 如興 年興 宜進 ' +
    '大宇 中福 三商 農林 台灣大 材料 再生 世紀 動力 大地 大略 美食 紅木 強生 志強 光罩 力新 ' +
    // Heard in podcast transcripts as ordinary words (`國產的晶片`, `藍天變綠地`).
    '國產 藍天').split(' '),
);

/** Names the word segmenter often glues to a neighbour but that are not ordinary phrases. */
const DISTINCTIVE_NAMES: ReadonlySet<string> = new Set('智邦 鴻海 聯電 廣達 緯創 華碩 仁寶 國巨 旺宏 群創 奇鋐 雙鴻 欣興'.split(' '));

interface NameEntry {
  surface: string;
  symbols: string[];
}

export interface SymbolIndex {
  codes: ReadonlySet<string>;
  /** First character -> surfaces starting with it, longest first. */
  byFirstChar: ReadonlyMap<string, NameEntry[]>;
  surfacesBySymbol: ReadonlyMap<string, string[]>;
}

/** `臻鼎-KY` is also written `臻鼎`; `-創` and `*` markers are dropped the same way. */
function surfacesOf(name: string): string[] {
  const stem = name.replace(/\*|-(?:KY|創)/gu, '');
  return stem !== name && stem.length >= 2 && /\p{Script=Han}/u.test(stem) ? [name, stem] : [name];
}

export function buildSymbolIndex(
  stocks: readonly StockRef[],
  aliases: Readonly<Record<string, string>> = DEFAULT_ALIASES,
): SymbolIndex {
  const codes = new Set(stocks.map((stock) => stock.symbol));
  const names = new Map<string, Set<string>>();
  const surfacesBySymbol = new Map<string, string[]>();
  const add = (surface: string, symbol: string) => {
    if (surface.length < 2 || /^\d+$/u.test(surface)) return;
    names.set(surface, (names.get(surface) ?? new Set()).add(symbol));
    surfacesBySymbol.set(symbol, [...(surfacesBySymbol.get(symbol) ?? []), surface]);
  };
  for (const stock of stocks) for (const surface of surfacesOf(stock.name)) add(surface, stock.symbol);
  for (const [alias, symbol] of Object.entries(aliases)) if (codes.has(symbol)) add(alias, symbol);

  const byFirstChar = new Map<string, NameEntry[]>();
  for (const [surface, symbols] of names) {
    const list = byFirstChar.get(surface[0]) ?? [];
    list.push({ surface, symbols: [...symbols].sort() });
    byFirstChar.set(surface[0], list);
  }
  for (const list of byFirstChar.values()) list.sort((a, b) => b.surface.length - a.surface.length);
  return { codes, byFirstChar, surfacesBySymbol };
}

export function stripUrls(text: string): string {
  return text.replace(/(?:https?:\/\/|www\.|t\.me\/)[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*/giu, ' ');
}

const segmenter = new Intl.Segmenter('zh-TW', { granularity: 'word' });

interface NameMatch extends NameEntry {
  start: number;
  end: number;
}

function findNames(text: string, index: SymbolIndex): NameMatch[] {
  const matches: NameMatch[] = [];
  for (let i = 0; i < text.length; ) {
    const entry = index.byFirstChar.get(text[i])?.find(({ surface }) => {
      if (!text.startsWith(surface, i)) return false;
      // Latin names must be whole words.
      const latinBefore = /^[A-Za-z0-9]/u.test(surface) && /[A-Za-z0-9]/u.test(text[i - 1] ?? '');
      const latinAfter = /[A-Za-z0-9]$/u.test(surface) && /[A-Za-z0-9]/u.test(text[i + surface.length] ?? '');
      return !latinBefore && !latinAfter;
    });
    if (entry) {
      matches.push({ ...entry, start: i, end: i + entry.surface.length });
      i += entry.surface.length;
    } else i += 1;
  }
  return matches;
}

const EXPLICIT_BEFORE = /(?:#|代號|股號|股票代碼|代碼)\s*[:：]?\s*$/u;
const EXPLICIT_AFTER = /^(?:\.TWO?\b|-TWO?\b|\s?TT\b)/iu;
const NUMBER_BEFORE =
  /(?:[$€¥~～]|NT|US|USD|到|至|從|價|上看|下看|站上|跌破|漲破|衝上|約|逾|超過|近|達|\d\s*[-–—]|[A-Za-z]{2,}[\s-]?)\s*$/u;
const NUMBER_AFTER =
  /^\s*(?:年|元|塊|點|張|億|萬|兆|%|％|顆|片|台|座|人|家|倍|檔|美元|美金|公斤|公噸|噸|吋|款|次|天|日|月|奈米|[KMGTkx](?![A-Za-z])|[-–—~～+/]\s*\d|到|至|[A-Za-z]{2,})/u;

function adjacentToOwnName(text: string, start: number, symbol: string, index: SymbolIndex): boolean {
  const before = text.slice(Math.max(0, start - 16), start).replace(/(?:\*|-KY)?[\s(（[【]*$/u, '');
  const after = text.slice(start + 4, start + 20).replace(/^[\s)）\]】]*/u, '');
  return (index.surfacesBySymbol.get(symbol) ?? []).some((name) => before.endsWith(name) || after.startsWith(name));
}

export interface ExtractOptions {
  /**
   * Accept a four-digit code only with a marker, parentheses or its own name next
   * to it. Speech transcripts are full of bare numbers (prices, counts, index
   * levels), so a lone number there is not read as a stock code.
   */
  explicitCodesOnly?: boolean;
}

export function extractStockMentions(input: string, index: SymbolIndex, options: ExtractOptions = {}): ExtractedMentions {
  const text = stripUrls(input.normalize('NFKC'));
  const symbols = new Set<string>();
  const unresolved = new Map<string, UnresolvedMention>();
  const reject = (token: string, reason: UnresolvedReason, candidates: string[]) =>
    unresolved.set(`${token}|${reason}`, { token, reason, candidates });

  const names = findNames(text, index);
  const conflicted = new Set<NameMatch>();

  // Four-digit tokens that are not part of a longer or decimal / thousands number.
  for (const match of text.matchAll(/(?<![\d.,])[1-9]\d{3}(?![\d]|[.,]\d)/gu)) {
    const code = match[0];
    if (!index.codes.has(code)) continue;
    const start = match.index;
    const before = text.slice(Math.max(0, start - 12), start);
    const after = text.slice(start + 4, start + 16);
    const parenthesised = /\(\s*$/u.test(before) && /^\s*(?:\)|\.TWO?\b|-TWO?\b|\s?TT\b)/iu.test(after);
    const yearLike = /^(?:19|20)[0-4]\d$/u.test(code);
    const labelEnd = before.endsWith('(') ? start - 1 : -1;
    const label = parenthesised ? names.find((name) => name.end === labelEnd) : undefined;
    if (label && !label.symbols.includes(code)) {
      // `甲公司(乙的代號)`: one of the two is a typo, so neither is taken from here.
      conflicted.add(label);
      reject(`${label.surface}(${code})`, 'name_code_conflict', [...label.symbols, code].sort());
    } else if (
      EXPLICIT_BEFORE.test(before) ||
      EXPLICIT_AFTER.test(after) ||
      adjacentToOwnName(text, start, code, index) ||
      (parenthesised && !yearLike)
    ) {
      symbols.add(code);
    } else if (yearLike) {
      reject(code, 'year_like_number', [code]);
    } else if (/00$/u.test(code) || NUMBER_BEFORE.test(before) || NUMBER_AFTER.test(after)) {
      reject(code, 'numeric_context', [code]);
    } else if (options.explicitCodesOnly) {
      reject(code, 'bare_number', [code]);
    } else {
      symbols.add(code);
    }
  }

  const boundaries = new Set<number>([text.length]);
  for (const segment of segmenter.segment(text)) boundaries.add(segment.index);
  const starts = new Set(names.map((name) => name.start));
  const ends = new Set(names.map((name) => name.end));
  for (const name of names) {
    if (conflicted.has(name)) continue;
    // Already settled by a code, e.g. `大量(3167)`.
    if (name.symbols.length === 1 && symbols.has(name.symbols[0])) continue;
    if (name.symbols.length > 1) reject(name.surface, 'name_matches_multiple_companies', name.symbols);
    else if (COMMON_WORD_NAMES.has(name.surface)) reject(name.surface, 'common_word_name', name.symbols);
    else if (
      // A two-character name must not straddle words (`其中|航運` is not 中航).
      name.surface.length === 2 &&
      !DISTINCTIVE_NAMES.has(name.surface) &&
      !((boundaries.has(name.start) || ends.has(name.start)) && (boundaries.has(name.end) || starts.has(name.end)))
    ) {
      reject(name.surface, 'crosses_word_boundary', name.symbols);
    } else symbols.add(name.symbols[0]);
  }

  return {
    symbols: [...symbols].sort(),
    unresolved: [...unresolved.values()].filter(
      (item) => !(item.candidates.length === 1 && symbols.has(item.candidates[0])),
    ),
  };
}
