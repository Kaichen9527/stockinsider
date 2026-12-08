/**
 * Deterministic extraction from a 定錨 article: stock symbols, thesis lines,
 * EPS and P/E assumptions, and dated catalysts. Pure; nothing is guessed:
 * a number counts only when it sits next to an explicit `EPS` / `本益比` label.
 *
 * Output stays in the private data directory (spec: desk-source-intake). The
 * anchored valuation (STOCK-511) uses `eps` / `pe` as labelled source rows.
 */
import type { IsoDate } from '../core/time.ts';
import { extractCatalysts, type Catalyst } from './freshness.ts';
import { extractStockMentions, type SymbolIndex, type UnresolvedMention } from './symbols.ts';

export type AssumptionBasis = 'estimate' | 'reported' | 'unspecified';

export interface EpsAssumption {
  /** `2026`, `2026Q3`, `2026H1`; `null` when the sentence names no period. */
  period: string | null;
  low: number;
  high: number;
  basis: AssumptionBasis;
  symbols: string[];
  /** The sentence the numbers came from (private data dir only). */
  quote: string;
}

export interface PeAssumption {
  low: number;
  high: number;
  basis: AssumptionBasis;
  symbols: string[];
  quote: string;
}

export interface ArticleExtraction {
  symbols: string[];
  /** Codes in the title, e.g. `順德(2351)：營運簡評` -> `2351`. */
  primarySymbols: string[];
  unresolved: UnresolvedMention[];
  thesis: string[];
  eps: EpsAssumption[];
  pe: PeAssumption[];
  catalysts: Array<Catalyst & { symbols: string[] }>;
}

const MAX_THESIS_LINES = 10;
const MAX_LINE_CHARS = 240;
const VIEW_HEADING = /定錨觀點|投資觀點|結論|總結/u;
const THESIS_CUE = /看好|預期|預估|受惠|成長|動能|催化|轉機|展望|風險|目標價|上修|下修|估值|本益比|EPS/iu;
const ESTIMATE_CUE = /預估|預期|估計|估|上看|目標|有望|可望|將|展望|\d{2,4}\s*[FE]\b|明年|後年/iu;
const REPORTED_CUE = /實際|已公布|公布|自結|累計|去年|前年|全年度?為|財報|繳出/u;

const NUM = String.raw`(-?\d+(?:\.\d+)?)`;
const RANGE = String.raw`${NUM}(?:\s*(?:~|～|-|–|—|至|到)\s*${NUM})?`;

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line;
}

function sentences(paragraph: string): string[] {
  return paragraph
    .split(/(?<=[。！？!?；;])/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function basisOf(sentence: string): AssumptionBasis {
  if (ESTIMATE_CUE.test(sentence)) return 'estimate';
  if (REPORTED_CUE.test(sentence)) return 'reported';
  return 'unspecified';
}

function range(lowRaw: string, highRaw: string | undefined): { low: number; high: number } | null {
  const a = Number(lowRaw);
  const b = highRaw === undefined ? a : Number(highRaw);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { low: Math.min(a, b), high: Math.max(a, b) };
}

const QUARTER: Record<string, string> = { 一: '1', 二: '2', 三: '3', 四: '4', '1': '1', '2': '2', '3': '3', '4': '4' };

const RELATIVE_YEAR: Record<string, number> = { 今年: 0, 明年: 1, 後年: 2, 去年: -1 };

/** Period named right before `EPS` in the sentence; `今年` / `明年` resolve against the publication year. */
function periodBefore(prefix: string, publishedYear: number | null): string | null {
  const tail = prefix.slice(-24);
  const relative = /(今年|明年|後年|去年)\s*(?:度|全年)?\s*(?:預估|預期|估計|稅後)?\s*$/u.exec(tail);
  if (relative) return publishedYear === null ? null : String(publishedYear + RELATIVE_YEAR[relative[1]]);
  const match =
    /(20\d{2}|(?<!\d)\d{2})\s*(?:年度?|[FE](?![A-Za-z]))?\s*(?:(Q[1-4]|第[一二三四1-4]季)|(上半年|下半年|H[12]))?\s*(?:全年|單季)?\s*(?:預估|預期|估計|稅後)?\s*$/iu.exec(
      tail,
    );
  if (!match) return null;
  const year = match[1].length === 2 ? `20${match[1]}` : match[1];
  if (match[2]) return `${year}Q${QUARTER[match[2].replace(/^Q|^第|季$/giu, '')]}`;
  if (match[3]) return `${year}${/上|H1/iu.test(match[3]) ? 'H1' : 'H2'}`;
  return year;
}

function epsIn(sentence: string, symbols: string[], publishedYear: number | null): EpsAssumption[] {
  const found: EpsAssumption[] = [];
  const pattern = new RegExp(String.raw`(?:EPS|每股(?:稅後)?盈餘)[^\d\n%-]{0,10}?${RANGE}\s*(元|塊)?(?![\d.]|\s*[%％億萬倍])`, 'giu');
  for (const match of sentence.matchAll(pattern)) {
    const between = match[0].slice(0, match[0].search(/-?\d/u));
    // `EPS年增30%` / `EPS成長` describe a change, not a level.
    if (/年增|成長|衰退|減少|增加|年減|季增|季減/u.test(between)) continue;
    const values = range(match[1], match[2]);
    if (!values || values.low < -100 || values.high > 1_000) continue;
    found.push({
      period: periodBefore(sentence.slice(0, match.index), publishedYear),
      ...values,
      basis: basisOf(sentence),
      symbols,
      quote: clip(sentence),
    });
  }
  return found;
}

function peIn(sentence: string, symbols: string[]): PeAssumption[] {
  const found: PeAssumption[] = [];
  const patterns = [
    new RegExp(String.raw`(?:本益比|P\/?E(?:\s*ratio)?)[^\d\n%]{0,8}?${RANGE}\s*(?:倍|x|X)`, 'gu'),
    new RegExp(String.raw`${RANGE}\s*(?:倍|x|X)\s*(?:的|之)?\s*(?:本益比|P\/?E)`, 'gu'),
  ];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const match of sentence.matchAll(pattern)) {
      const values = range(match[1], match[2]);
      if (!values || values.low <= 0 || values.high > 200) continue;
      const key = `${values.low}-${values.high}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ ...values, basis: basisOf(sentence), symbols, quote: clip(sentence) });
    }
  }
  return found;
}

function thesisLines(text: string): string[] {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const view: string[] = [];
  const headingAt = lines.findIndex((line) => VIEW_HEADING.test(line) && line.length <= 20);
  if (headingAt !== -1) {
    for (const line of lines.slice(headingAt + 1)) {
      // The next short, punctuation-free line is the next section heading.
      if (line.length <= 12 && !/[，。,.!?！？]/u.test(line) && view.length) break;
      view.push(clip(line));
      if (view.length >= 6) break;
    }
  }
  const cued = lines.filter((line) => line.length > 12 && THESIS_CUE.test(line)).map(clip);
  return [...new Set([...view, ...cued])].slice(0, MAX_THESIS_LINES);
}

export function extractArticle(
  article: { title: string; text: string; publishedDate: IsoDate | null },
  index: SymbolIndex,
): ArticleExtraction {
  const whole = extractStockMentions(`${article.title}\n${article.text}`, index);
  const primarySymbols = extractStockMentions(article.title, index).symbols;
  const fallback = primarySymbols.length ? primarySymbols : whole.symbols.length === 1 ? whole.symbols : [];
  const eps: EpsAssumption[] = [];
  const pe: PeAssumption[] = [];
  const catalysts: ArticleExtraction['catalysts'] = [];
  const publishedYear = article.publishedDate ? Number(article.publishedDate.slice(0, 4)) : null;

  for (const paragraph of article.text.split('\n')) {
    const local = extractStockMentions(paragraph, index).symbols;
    const symbols = local.length ? local : fallback;
    for (const sentence of sentences(paragraph)) {
      eps.push(...epsIn(sentence, symbols, publishedYear));
      pe.push(...peIn(sentence, symbols));
    }
    if (article.publishedDate && symbols.length) {
      catalysts.push(...extractCatalysts(paragraph, article.publishedDate).map((item) => ({ ...item, symbols })));
    }
  }

  return {
    symbols: whole.symbols,
    primarySymbols,
    unresolved: whole.unresolved,
    thesis: thesisLines(article.text),
    eps,
    pe,
    catalysts,
  };
}
