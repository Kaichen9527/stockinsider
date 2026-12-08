/**
 * Mention freshness (spec: desk-source-intake; review finding #412 P1-2).
 *
 * A mention counts for `freshnessDays` from its ORIGINAL publication day. An
 * older one counts only with an explicitly dated catalyst inside the next
 * `catalystWindowMonths`, both measured from the as-of day. Reposts never count
 * as new attention. All sources share these two functions.
 */
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarMonths, calendarDaysBetween, isIsoDate, type IsoDate } from '../core/time.ts';
import { stripUrls } from './symbols.ts';

export interface Catalyst {
  /** For `month` precision this is the first day of the month. */
  date: IsoDate;
  precision: 'day' | 'month';
  keyword: string;
}

const KEYWORD =
  /量產|出貨|交貨|放量|投產|開出|認證|驗證|法說|股東會|上市|上櫃|掛牌|發表|發布|發佈|公布|公佈|啟用|動工|完工|啟動|生效|漲價|調漲|併購|合併|收購|除權|除息|減資|增資|解禁|營運|貢獻|上線|推出|招標|標案|交屋|入帳|認列|大展|展覽|COMPUTEX|CES|GTC/iu;
const FORWARD_CUE = /預計|預期|預定|預估|將|最快|規劃|計畫|計劃|即將|可望|有望/u;
/** A yearless date this far behind the post is next year's; nearer ones are in the past. */
const NEXT_YEAR_IF_BEHIND_DAYS = 183;

function isoOf(year: number, month: number, day: number): IsoDate | null {
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isIsoDate(date) ? date : null;
}

function inferYear(month: number, day: number, published: IsoDate): IsoDate | null {
  const year = Number(published.slice(0, 4));
  const sameYear = isoOf(year, month, day);
  if (!sameYear) return null;
  return calendarDaysBetween(sameYear, published) > NEXT_YEAR_IF_BEHIND_DAYS ? isoOf(year + 1, month, day) : sameYear;
}

/**
 * Explicitly dated catalysts: a calendar day or month in the same sentence as a
 * catalyst keyword. Quarters, half-years and "明年" alone are not dates.
 */
export function extractCatalysts(text: string, publishedDate: IsoDate): Catalyst[] {
  const found = new Map<string, Catalyst>();
  for (const sentence of stripUrls(text.normalize('NFKC')).split(/[。!?;\n]/u)) {
    const keyword = KEYWORD.exec(sentence)?.[0];
    if (!keyword || sentence.includes('發文時間')) continue;
    let rest = sentence;
    const take = (pattern: RegExp, precision: Catalyst['precision'], resolve: (m: RegExpExecArray) => IsoDate | null) => {
      rest = rest.replace(pattern, (...args) => {
        const groups = args.slice(0, -2) as string[];
        const match = Object.assign(groups, { index: args.at(-2) as number, input: args.at(-1) as string }) as RegExpExecArray;
        const date = resolve(match);
        if (date) found.set(`${date}|${precision}`, { date, precision, keyword });
        // Consumed, so a shorter pattern cannot read the same characters again.
        return ' ';
      });
    };

    take(/(20\d\d)\s?[年/.-]\s?(\d{1,2})\s?[月/.-]\s?(\d{1,2})\s?[日號]?/gu, 'day', (m) => isoOf(+m[1], +m[2], +m[3]));
    take(/(20\d\d)\s?(?:年\s?|\/)(\d{1,2})(?:\s?月|(?![\d/]))/gu, 'month', (m) => isoOf(+m[1], +m[2], 1));
    const nextYear = Number(publishedDate.slice(0, 4)) + 1;
    take(/明年\s?(\d{1,2})\s?月\s?(\d{1,2})\s?[日號]/gu, 'day', (m) => isoOf(nextYear, +m[1], +m[2]));
    take(/明年\s?(\d{1,2})\s?月/gu, 'month', (m) => isoOf(nextYear, +m[1], 1));
    take(/(?<![\d年])(\d{1,2})\s?月\s?(\d{1,2})\s?[日號]/gu, 'day', (m) => inferYear(+m[1], +m[2], publishedDate));
    // `1/15` is a date only when it sits right next to a weekday or a catalyst keyword.
    take(/(?<![\w/.])(\d{1,2})\/(\d{1,2})(?![\d/%])/gu, 'day', (m) => {
      const after = m.input.slice(m.index + m[0].length, m.index + m[0].length + 6);
      const before = m.input.slice(Math.max(0, m.index - 4), m.index);
      const dated = /^\s?(?:\([一二三四五六日]\)|起)/u.test(after) || KEYWORD.test(after.slice(0, 4)) || KEYWORD.test(before);
      return dated ? inferYear(+m[1], +m[2], publishedDate) : null;
    });
    if (FORWARD_CUE.test(sentence)) {
      take(/(?<![\d年上本])(\d{1,2})\s?月(?!\s?\d)(?!營收)/gu, 'month', (m) => inferYear(+m[1], 1, publishedDate));
    }
  }
  return [...found.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function catalystInWindow(catalyst: Catalyst, asOf: IsoDate): boolean {
  const end = addCalendarMonths(asOf, DESK_POLICY.sources.catalystWindowMonths);
  // A month-precision catalyst is still ahead while its month has not finished.
  const reached = catalyst.precision === 'month' ? catalyst.date.slice(0, 7) >= asOf.slice(0, 7) : catalyst.date >= asOf;
  return reached && catalyst.date <= end;
}

export type FreshnessReason =
  | 'within_window'
  | 'dated_catalyst'
  | 'stale'
  | 'repost'
  | 'published_after_as_of';

export function evaluateMention(
  mention: { originalDate: IsoDate | null; repost: boolean; catalysts: readonly Catalyst[] },
  asOf: IsoDate,
): { counts: boolean; reason: FreshnessReason } {
  if (mention.repost || !mention.originalDate) return { counts: false, reason: 'repost' };
  const age = calendarDaysBetween(mention.originalDate, asOf);
  if (age < 0) return { counts: false, reason: 'published_after_as_of' };
  if (age <= DESK_POLICY.sources.freshnessDays) return { counts: true, reason: 'within_window' };
  return mention.catalysts.some((catalyst) => catalystInWindow(catalyst, asOf))
    ? { counts: true, reason: 'dated_catalyst' }
    : { counts: false, reason: 'stale' };
}
