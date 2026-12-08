/**
 * Official TWSE / TPEx full-market sources: allowlisted URL builders and pure
 * parsers. No token is needed for any of these routes.
 *
 * Every parser validates the session date the exchange echoes back, so a
 * response for a different day (an exchange default) is never stored under the
 * requested date. Parsers locate columns by header name where headers are
 * unique, and by position only where the exchange repeats header names
 * (T86, MI_MARGN, TPEx institutional) — those positions are cross-checked with
 * an arithmetic identity so a silent column shift fails as `schema_invalid`.
 */
import { addCalendarDays, addCalendarMonths, type IsoDate } from '../time.ts';
import {
  cleanCell,
  compactDate,
  findFieldIndex,
  findTable,
  isCommonStockCode,
  normalizeFieldName,
  officialDate,
  officialDateRange,
  officialNumber,
  slashDate,
} from './official-format.ts';
import type {
  CalendarRow,
  DispositionEvent,
  IndexBar,
  InstitutionalRow,
  LimitRow,
  MarginRow,
  ParseResult,
  PriceRow,
  RevenueRow,
  SuspensionEvent,
  ValuationRow,
} from './types.ts';

export const OFFICIAL_PARSER_VERSION = 'desk-official-v1';
export const OFFICIAL_HOSTS = ['www.twse.com.tw', 'www.tpex.org.tw'] as const;

type Payload = Record<string, unknown>;
type Table = { fields: string[]; data: unknown[][]; date?: unknown; totalCount?: unknown };

const NO_DATA_STAT = /沒有符合條件|查無資料|no data/iu;

// ---------------------------------------------------------------- URLs

const enc = encodeURIComponent;

export const officialUrl = {
  twsePrices: (date: IsoDate) => `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${compactDate(date)}&type=ALLBUT0999&response=json`,
  twseLimits: (date: IsoDate) => `https://www.twse.com.tw/rwd/zh/variation/TWT84U?date=${compactDate(date)}&selectType=ALLBUT0999&response=json`,
  // Parameter order (date, selector, response) is what TWSE's own pages emit; see taiwan-data-provider.ts.
  twseInstitutional: (date: IsoDate) => `https://www.twse.com.tw/rwd/zh/fund/T86?date=${compactDate(date)}&selectType=ALLBUT0999&response=json`,
  twseMargin: (date: IsoDate) => `https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${compactDate(date)}&selectType=ALL&response=json`,
  twseValuation: (date: IsoDate) => `https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=${compactDate(date)}&selectType=ALL&response=json`,
  twseIndexMonth: (month: string) => `https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=${month.replace('-', '')}01&response=json`,
  twseDisposition: (from: IsoDate, to: IsoDate) => `https://www.twse.com.tw/rwd/zh/announcement/punish?startDate=${compactDate(from)}&endDate=${compactDate(to)}&response=json`,
  twseSuspension: (from: IsoDate, to: IsoDate) => `https://www.twse.com.tw/rwd/zh/afterTrading/TWTAWU?startDate=${compactDate(from)}&endDate=${compactDate(to)}&response=json`,
  // `queryYear=` is ignored by TWSE (it answers with the newest year); `date=YYYY0101` selects the year.
  twseHolidays: (year: number) => `https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?date=${year}0101&response=json`,
  tpexPrices: (date: IsoDate) => `https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${enc(slashDate(date))}&type=EW&response=json`,
  tpexInstitutional: (date: IsoDate) => `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${enc(slashDate(date))}&response=json`,
  tpexMargin: (date: IsoDate) => `https://www.tpex.org.tw/www/zh-tw/margin/balance?date=${enc(slashDate(date))}&response=json`,
  tpexValuation: (date: IsoDate) => `https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date=${enc(slashDate(date))}&response=json`,
  tpexIndexMonth: (month: string) => `https://www.tpex.org.tw/www/zh-tw/indexInfo/inx?date=${enc(`${month.replace('-', '/')}/01`)}&response=json`,
  tpexDisposition: (from: IsoDate, to: IsoDate) => `https://www.tpex.org.tw/www/zh-tw/bulletin/disposal?startDate=${enc(slashDate(from))}&endDate=${enc(slashDate(to))}&response=json`,
  /** Current ROC year only; older suspensions are an explicit coverage gap. */
  tpexSuspensionHistory: () => 'https://www.tpex.org.tw/openapi/v1/tpex_spendi_history',
  /** MOPS monthly revenue summary CSV (`sii` = listed, `otc` = OTC); the file name uses the ROC year. */
  mopsRevenue: (board: 'TWSE' | 'TPEx', month: string) =>
    `https://mopsov.twse.com.tw/nas/t21/${board === 'TWSE' ? 'sii' : 'otc'}/t21sc03_${Number(month.slice(0, 4)) - 1911}_${Number(month.slice(5, 7))}.csv`,
} as const;

export function monthBounds(month: string): { first: IsoDate; last: IsoDate } {
  const first = `${month}-01`;
  return { first, last: addCalendarDays(addCalendarMonths(first, 1), -1) };
}

// ---------------------------------------------------------------- helpers

function asTables(payload: Payload): Table[] {
  if (Array.isArray(payload.tables)) {
    return (payload.tables as Payload[]).filter((t) => Array.isArray(t?.fields) && Array.isArray(t?.data)) as unknown as Table[];
  }
  if (Array.isArray(payload.fields) && Array.isArray(payload.data)) {
    return [{ fields: payload.fields as string[], data: payload.data as unknown[][], date: payload.date }];
  }
  return [];
}

/** TWSE: `stat` must be OK and `date` must echo the requested session. */
function twseEnvelope(payload: Payload, date: IsoDate | null): ParseResult<never> | null {
  const stat = cleanCell(payload.stat);
  if (NO_DATA_STAT.test(stat)) return { kind: 'no_data', detail: stat };
  if (stat.toUpperCase() !== 'OK') return { kind: 'schema_invalid', detail: `stat=${stat || 'missing'}` };
  if (date && payload.date != null && officialDate(payload.date) !== date) {
    return { kind: 'session_mismatch', detail: `requested ${date}, exchange answered ${cleanCell(payload.date)}` };
  }
  return null;
}

/** TPEx: the table's `date` (ROC) must echo the session; an empty table is the exchange's "no data". */
function tpexTableEnvelope(table: Table | undefined, date: IsoDate): ParseResult<never> | null {
  if (!table) return { kind: 'schema_invalid', detail: 'table missing' };
  const echoed = officialDate(table.date);
  if (table.data.length === 0) return { kind: 'no_data', detail: `empty table for ${cleanCell(table.date) || date}` };
  if (echoed && echoed !== date) return { kind: 'session_mismatch', detail: `requested ${date}, exchange answered ${cleanCell(table.date)}` };
  return null;
}

function fieldsOf(table: Table): string[] {
  return table.fields.map(normalizeFieldName);
}

function requireIndexes(fields: string[], spec: Record<string, readonly string[]>): Record<string, number> | string {
  const out: Record<string, number> = {};
  for (const [key, aliases] of Object.entries(spec)) {
    const index = findFieldIndex(fields, aliases);
    if (index < 0) return `missing column ${key} (${aliases[0]})`;
    out[key] = index;
  }
  return out;
}

function symbolName(row: unknown[], symbolIndex: number, nameIndex: number): { symbol: string; name: string } {
  return {
    symbol: cleanCell(row[symbolIndex]),
    // TPEx embeds a relative company link in the name cell.
    name: cleanCell(row[nameIndex]).replace(/\(\.\.\/[^)]*\)$/u, '').trim(),
  };
}

function int(value: unknown): number {
  return officialNumber(value) ?? 0;
}

// ---------------------------------------------------------------- prices

const PRICE_COLUMNS = {
  symbol: ['證券代號', '代號'],
  name: ['證券名稱', '名稱'],
  open: ['開盤價', '開盤'],
  high: ['最高價', '最高'],
  low: ['最低價', '最低'],
  close: ['收盤價', '收盤'],
  volume: ['成交股數'],
  turnover: ['成交金額', '成交金額(元)'],
  trades: ['成交筆數'],
} as const;

function parsePriceRows(table: Table, withNextLimits: boolean): PriceRow[] | string {
  const fields = fieldsOf(table);
  const idx = requireIndexes(fields, PRICE_COLUMNS);
  if (typeof idx === 'string') return idx;
  const nextUp = findFieldIndex(fields, ['次日漲停價']);
  const nextDown = findFieldIndex(fields, ['次日跌停價']);
  if (withNextLimits && (nextUp < 0 || nextDown < 0)) return 'missing column 次日漲停價/次日跌停價';
  const rows: PriceRow[] = [];
  for (const raw of table.data) {
    const { symbol, name } = symbolName(raw, idx.symbol, idx.name);
    if (!isCommonStockCode(symbol)) continue;
    const close = officialNumber(raw[idx.close]);
    const row: PriceRow = {
      symbol,
      name,
      open: close === null ? null : officialNumber(raw[idx.open]),
      high: close === null ? null : officialNumber(raw[idx.high]),
      low: close === null ? null : officialNumber(raw[idx.low]),
      close,
      volume: int(raw[idx.volume]),
      turnover: int(raw[idx.turnover]),
      trades: officialNumber(raw[idx.trades]),
      noTrade: close === null,
    };
    if (withNextLimits) {
      row.nextLimitUp = officialNumber(raw[nextUp]);
      row.nextLimitDown = officialNumber(raw[nextDown]);
    }
    rows.push(row);
  }
  return rows;
}

export function parseTwsePrices(payload: Payload, date: IsoDate): ParseResult<PriceRow> {
  const envelope = twseEnvelope(payload, date);
  if (envelope) return envelope;
  const tables = asTables(payload);
  const index = findTable(tables as unknown as Payload[], [PRICE_COLUMNS.symbol, PRICE_COLUMNS.close, PRICE_COLUMNS.volume]);
  if (index < 0) return { kind: 'schema_invalid', detail: 'MI_INDEX quote table missing' };
  const rows = parsePriceRows(tables[index], false);
  if (typeof rows === 'string') return { kind: 'schema_invalid', detail: rows };
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'MI_INDEX quote table has no common stocks' };
  const taiex = tables.flatMap((t) => t.data).find((row) => cleanCell(row[0]) === '發行量加權股價指數');
  return { kind: 'rows', rows, summary: taiex ? { taiexClose: officialNumber(taiex[1]) } : undefined };
}

export function parseTpexPrices(payload: Payload, date: IsoDate): ParseResult<PriceRow> {
  const tables = asTables(payload);
  const index = findTable(tables as unknown as Payload[], [PRICE_COLUMNS.symbol, PRICE_COLUMNS.close]);
  const envelope = tpexTableEnvelope(tables[index], date);
  if (envelope) return envelope;
  const rows = parsePriceRows(tables[index], true);
  if (typeof rows === 'string') return { kind: 'schema_invalid', detail: rows };
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'TPEx quote table has no common stocks' };
  return { kind: 'rows', rows };
}

// ---------------------------------------------------------------- limits

/** TWT84U(D) lists the limit prices in force during session D. */
export function parseTwseLimits(payload: Payload, date: IsoDate): ParseResult<LimitRow> {
  const envelope = twseEnvelope(payload, date);
  if (envelope) return envelope;
  const table = asTables(payload)[0];
  if (!table) return { kind: 'schema_invalid', detail: 'TWT84U table missing' };
  const idx = requireIndexes(fieldsOf(table), { symbol: ['證券代號'], up: ['漲停價'], down: ['跌停價'], reference: ['開盤競價基準'] });
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: LimitRow[] = [];
  for (const raw of table.data) {
    const symbol = cleanCell(raw[idx.symbol]);
    if (!isCommonStockCode(symbol)) continue;
    rows.push({ symbol, limitUp: officialNumber(raw[idx.up]), limitDown: officialNumber(raw[idx.down]), reference: officialNumber(raw[idx.reference]) });
  }
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'TWT84U has no common stocks' };
  return { kind: 'rows', rows };
}

/** TPEx limits for session D come from the quotes of the previous trading day (`次日漲停價`). */
export function deriveTpexLimitsFromPriorQuotes(priorRows: readonly PriceRow[]): LimitRow[] {
  return priorRows
    .filter((row) => row.nextLimitUp != null || row.nextLimitDown != null)
    .map((row) => ({ symbol: row.symbol, limitUp: row.nextLimitUp ?? null, limitDown: row.nextLimitDown ?? null, reference: null }));
}

// ---------------------------------------------------------------- institutional

export function parseTwseInstitutional(payload: Payload, date: IsoDate): ParseResult<InstitutionalRow> {
  const envelope = twseEnvelope(payload, date);
  if (envelope) return envelope;
  const table = asTables(payload)[0];
  if (!table) return { kind: 'schema_invalid', detail: 'T86 table missing' };
  const fields = fieldsOf(table);
  const idx = requireIndexes(fields, {
    symbol: ['證券代號'],
    foreign: ['外陸資買賣超股數(不含外資自營商)'],
    foreignDealer: ['外資自營商買賣超股數'],
    trust: ['投信買賣超股數'],
    dealer: ['自營商買賣超股數'],
    total: ['三大法人買賣超股數'],
  });
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  return institutionalRows(table, (raw) => ({
    symbol: cleanCell(raw[idx.symbol]),
    foreignNet: int(raw[idx.foreign]) + int(raw[idx.foreignDealer]),
    trustNet: int(raw[idx.trust]),
    dealerNet: int(raw[idx.dealer]),
    totalNet: int(raw[idx.total]),
  }));
}

/**
 * TPEx repeats `買進股數/賣出股數/買賣超股數` per investor group, so columns are
 * positional: 外資合計 net = 10, 投信 net = 13, 自營商合計 net = 22, 三大法人 = 23.
 */
export function parseTpexInstitutional(payload: Payload, date: IsoDate): ParseResult<InstitutionalRow> {
  const tables = asTables(payload);
  const envelope = tpexTableEnvelope(tables[0], date);
  if (envelope) return envelope;
  const table = tables[0];
  const fields = fieldsOf(table);
  if (fields.length < 24 || fields[0] !== normalizeFieldName('代號') || !fields[23].startsWith(normalizeFieldName('三大法人買賣超股數'))) {
    return { kind: 'schema_invalid', detail: `unexpected TPEx institutional layout (${fields.length} columns)` };
  }
  return institutionalRows(table, (raw) => ({
    symbol: cleanCell(raw[0]),
    foreignNet: int(raw[10]),
    trustNet: int(raw[13]),
    dealerNet: int(raw[22]),
    totalNet: int(raw[23]),
  }));
}

function institutionalRows(table: Table, map: (raw: unknown[]) => InstitutionalRow): ParseResult<InstitutionalRow> {
  const rows: InstitutionalRow[] = [];
  let mismatched = 0;
  for (const raw of table.data) {
    const row = map(raw);
    if (!isCommonStockCode(row.symbol)) continue;
    if (row.foreignNet + row.trustNet + row.dealerNet !== row.totalNet) mismatched += 1;
    rows.push(row);
  }
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'no common stocks in institutional table' };
  // A column shift breaks the identity on most rows; tolerate rare exchange rounding quirks only.
  if (mismatched > Math.max(2, rows.length * 0.01)) {
    return { kind: 'schema_invalid', detail: `foreign+trust+dealer != total on ${mismatched}/${rows.length} rows` };
  }
  return { kind: 'rows', rows };
}

// ---------------------------------------------------------------- margin

/** MI_MARGN repeats 買進/賣出/前日餘額/今日餘額 for margin and short, so columns are positional. */
export function parseTwseMargin(payload: Payload, date: IsoDate): ParseResult<MarginRow> {
  const envelope = twseEnvelope(payload, date);
  if (envelope) return envelope;
  const tables = asTables(payload);
  const index = findTable(tables as unknown as Payload[], [['代號'], ['現金償還'], ['現券償還']]);
  if (index < 0) return { kind: 'schema_invalid', detail: 'MI_MARGN per-stock table missing' };
  const fields = fieldsOf(tables[index]);
  if (fields[4] !== '現金償還' || fields[10] !== '現券償還' || fields[6] !== '今日餘額' || fields[12] !== '今日餘額') {
    return { kind: 'schema_invalid', detail: 'unexpected MI_MARGN column order' };
  }
  const rows: MarginRow[] = [];
  for (const raw of tables[index].data) {
    const symbol = cleanCell(raw[0]);
    if (!isCommonStockCode(symbol)) continue;
    rows.push({
      symbol,
      marginBuy: officialNumber(raw[2]),
      marginSell: officialNumber(raw[3]),
      marginRedeem: officialNumber(raw[4]),
      marginPrevBalance: officialNumber(raw[5]),
      marginBalance: officialNumber(raw[6]),
      shortBuy: officialNumber(raw[8]),
      shortSell: officialNumber(raw[9]),
      shortRedeem: officialNumber(raw[10]),
      shortPrevBalance: officialNumber(raw[11]),
      shortBalance: officialNumber(raw[12]),
    });
  }
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'MI_MARGN has no common stocks' };
  const summaryIndex = findTable(tables as unknown as Payload[], [['項目'], ['今日餘額']]);
  const summary: Record<string, unknown> = {};
  if (summaryIndex >= 0) {
    for (const raw of tables[summaryIndex].data) {
      summary[cleanCell(raw[0])] = { prevBalance: officialNumber(raw[4]), balance: officialNumber(raw[5]) };
    }
  }
  return { kind: 'rows', rows, summary: { unit: 'lots; 融資金額 in NT$ thousands', totals: summary } };
}

export function parseTpexMargin(payload: Payload, date: IsoDate): ParseResult<MarginRow> {
  const tables = asTables(payload);
  const envelope = tpexTableEnvelope(tables[0], date);
  if (envelope) return envelope;
  const idx = requireIndexes(fieldsOf(tables[0]), {
    symbol: ['代號'],
    marginPrev: ['前資餘額(張)'],
    marginBuy: ['資買'],
    marginSell: ['資賣'],
    marginRedeem: ['現償'],
    marginBalance: ['資餘額'],
    shortPrev: ['前券餘額(張)'],
    shortSell: ['券賣'],
    shortBuy: ['券買'],
    shortRedeem: ['券償'],
    shortBalance: ['券餘額'],
  });
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: MarginRow[] = [];
  for (const raw of tables[0].data) {
    const symbol = cleanCell(raw[idx.symbol]);
    if (!isCommonStockCode(symbol)) continue;
    rows.push({
      symbol,
      marginBuy: officialNumber(raw[idx.marginBuy]),
      marginSell: officialNumber(raw[idx.marginSell]),
      marginRedeem: officialNumber(raw[idx.marginRedeem]),
      marginPrevBalance: officialNumber(raw[idx.marginPrev]),
      marginBalance: officialNumber(raw[idx.marginBalance]),
      shortBuy: officialNumber(raw[idx.shortBuy]),
      shortSell: officialNumber(raw[idx.shortSell]),
      shortRedeem: officialNumber(raw[idx.shortRedeem]),
      shortPrevBalance: officialNumber(raw[idx.shortPrev]),
      shortBalance: officialNumber(raw[idx.shortBalance]),
    });
  }
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'TPEx margin has no common stocks' };
  return { kind: 'rows', rows, summary: { unit: 'lots' } };
}

// ---------------------------------------------------------------- valuation

const VALUATION_COLUMNS = { symbol: ['證券代號', '股票代號'], pe: ['本益比'], pb: ['股價淨值比'], yield: ['殖利率(%)'] } as const;

function valuationRows(table: Table): ParseResult<ValuationRow> {
  const idx = requireIndexes(fieldsOf(table), VALUATION_COLUMNS);
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: ValuationRow[] = [];
  for (const raw of table.data) {
    const symbol = cleanCell(raw[idx.symbol]);
    if (!isCommonStockCode(symbol)) continue;
    const pe = officialNumber(raw[idx.pe]);
    rows.push({ symbol, pe: pe !== null && pe > 0 ? pe : null, pb: officialNumber(raw[idx.pb]), dividendYieldPct: officialNumber(raw[idx.yield]) });
  }
  if (rows.length === 0) return { kind: 'schema_invalid', detail: 'valuation table has no common stocks' };
  return { kind: 'rows', rows };
}

export function parseTwseValuation(payload: Payload, date: IsoDate): ParseResult<ValuationRow> {
  const envelope = twseEnvelope(payload, date);
  if (envelope) return envelope;
  const table = asTables(payload)[0];
  return table ? valuationRows(table) : { kind: 'schema_invalid', detail: 'BWIBBU_d table missing' };
}

export function parseTpexValuation(payload: Payload, date: IsoDate): ParseResult<ValuationRow> {
  const tables = asTables(payload);
  const envelope = tpexTableEnvelope(tables[0], date);
  return envelope ?? valuationRows(tables[0]);
}

// ---------------------------------------------------------------- index (monthly)

function indexBars(table: Table, month: string, columns: Record<string, readonly string[]>): ParseResult<IndexBar> {
  const idx = requireIndexes(fieldsOf(table), columns);
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: IndexBar[] = [];
  for (const raw of table.data) {
    const date = officialDate(raw[idx.date]);
    const close = officialNumber(raw[idx.close]);
    if (!date || close === null) return { kind: 'schema_invalid', detail: `unparseable index row ${JSON.stringify(raw).slice(0, 80)}` };
    if (!date.startsWith(month)) return { kind: 'session_mismatch', detail: `row ${date} outside ${month}` };
    rows.push({ date, open: officialNumber(raw[idx.open]), high: officialNumber(raw[idx.high]), low: officialNumber(raw[idx.low]), close });
  }
  if (rows.length === 0) return { kind: 'no_data', detail: `no index rows for ${month}` };
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return { kind: 'rows', rows, coversThrough: rows.at(-1)!.date };
}

export function parseTwseIndexMonth(payload: Payload, month: string): ParseResult<IndexBar> {
  const envelope = twseEnvelope(payload, null);
  if (envelope) return envelope;
  const table = asTables(payload)[0];
  if (!table) return { kind: 'schema_invalid', detail: 'MI_5MINS_HIST table missing' };
  return indexBars(table, month, { date: ['日期'], open: ['開盤指數'], high: ['最高指數'], low: ['最低指數'], close: ['收盤指數'] });
}

export function parseTpexIndexMonth(payload: Payload, month: string): ParseResult<IndexBar> {
  const table = asTables(payload)[0];
  if (!table) return { kind: 'schema_invalid', detail: 'TPEx index table missing' };
  return indexBars(table, month, { date: ['日期'], open: ['開市'], high: ['最高'], low: ['最低'], close: ['收市'] });
}

// ---------------------------------------------------------------- disposition (range)

function dispositionRows(table: Table): ParseResult<DispositionEvent> {
  const idx = requireIndexes(fieldsOf(table), {
    announced: ['公布日期'],
    symbol: ['證券代號'],
    name: ['證券名稱'],
    period: ['處置起迄時間', '處置起訖時間'],
    measure: ['處置措施'],
  });
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: DispositionEvent[] = [];
  for (const raw of table.data) {
    const { symbol, name } = symbolName(raw, idx.symbol, idx.name);
    if (!isCommonStockCode(symbol)) continue;
    const announcedDate = officialDate(raw[idx.announced]);
    const period = officialDateRange(raw[idx.period]);
    if (!announcedDate || !period) return { kind: 'schema_invalid', detail: `unparseable disposition row for ${symbol}` };
    rows.push({ symbol, name, announcedDate, start: period.start, end: period.end, measure: cleanCell(raw[idx.measure]) });
  }
  return { kind: 'rows', rows };
}

export function parseTwseDisposition(payload: Payload): ParseResult<DispositionEvent> {
  const stat = cleanCell(payload.stat);
  if (NO_DATA_STAT.test(stat)) return { kind: 'rows', rows: [] };
  const envelope = twseEnvelope(payload, null);
  if (envelope) return envelope;
  const table = asTables(payload)[0];
  // A month with no dispositions is a real, complete answer: zero events.
  return table ? dispositionRows(table) : { kind: 'rows', rows: [] };
}

export function parseTpexDisposition(payload: Payload): ParseResult<DispositionEvent> {
  if (!Array.isArray(payload.tables)) return { kind: 'schema_invalid', detail: 'TPEx disposal tables missing' };
  const table = asTables(payload)[0];
  return table ? dispositionRows(table) : { kind: 'rows', rows: [] };
}

// ---------------------------------------------------------------- suspension (range)

export function parseTwseSuspension(payload: Payload): ParseResult<SuspensionEvent> {
  const stat = cleanCell(payload.stat);
  if (NO_DATA_STAT.test(stat)) return { kind: 'rows', rows: [] };
  const envelope = twseEnvelope(payload, null);
  if (envelope) return envelope;
  const table = asTables(payload)[0];
  if (!table) return { kind: 'rows', rows: [] };
  const idx = requireIndexes(fieldsOf(table), { symbol: ['證券代號'], name: ['證券名稱'], from: ['暫停交易日期'], to: ['恢復交易日期'] });
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: SuspensionEvent[] = [];
  for (const raw of table.data) {
    const symbol = cleanCell(raw[idx.symbol]);
    if (!isCommonStockCode(symbol)) continue;
    rows.push({ symbol, name: cleanCell(raw[idx.name]), suspendedFrom: officialDate(raw[idx.from]), resumedOn: officialDate(raw[idx.to]) });
  }
  return { kind: 'rows', rows };
}

/**
 * TPEx publishes suspensions and resumptions as separate rows for the current
 * ROC year. Pair them per symbol in date order.
 */
export function parseTpexSuspensionHistory(payload: unknown): ParseResult<SuspensionEvent> {
  if (!Array.isArray(payload)) return { kind: 'schema_invalid', detail: 'tpex_spendi_history is not an array' };
  const events: Array<{ symbol: string; name: string; date: IsoDate; kind: 'suspend' | 'resume' }> = [];
  let rocYear: number | null = null;
  for (const raw of payload as Payload[]) {
    if (!('SecuritiesCompanyCode' in raw)) return { kind: 'schema_invalid', detail: 'tpex_spendi_history row without SecuritiesCompanyCode' };
    if (rocYear === null && /^\d{3}$/u.test(cleanCell(raw.Date))) rocYear = Number(cleanCell(raw.Date));
    const symbol = cleanCell(raw.SecuritiesCompanyCode);
    if (!isCommonStockCode(symbol)) continue;
    const suspended = officialDate(raw.DateOfSuspendedTrading);
    const resumed = officialDate(raw.DateOfResumedTrading);
    const name = cleanCell(raw.CompanyName);
    if (suspended) events.push({ symbol, name, date: suspended, kind: 'suspend' });
    if (resumed) events.push({ symbol, name, date: resumed, kind: 'resume' });
  }
  events.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.date.localeCompare(b.date) || (a.kind === 'suspend' ? -1 : 1));
  const rows: SuspensionEvent[] = [];
  const open = new Map<string, SuspensionEvent>();
  for (const event of events) {
    if (event.kind === 'suspend') {
      const row: SuspensionEvent = { symbol: event.symbol, name: event.name, suspendedFrom: event.date, resumedOn: null };
      rows.push(row);
      open.set(event.symbol, row);
    } else {
      const pending = open.get(event.symbol);
      if (pending) {
        pending.resumedOn = event.date;
        open.delete(event.symbol);
      } else {
        // Suspended before the source's window: start unknown, shown as such.
        rows.push({ symbol: event.symbol, name: event.name, suspendedFrom: null, resumedOn: event.date });
      }
    }
  }
  const coverageFrom = rocYear !== null ? `${rocYear + 1911}-01-01` : null;
  return { kind: 'rows', rows, coverageFrom };
}

// ---------------------------------------------------------------- calendar

/** Holiday schedule: closures, plus listed trading days (開始交易日 / 最後交易日) marked `closed: false`. */
export function parseTwseHolidays(payload: Payload, year: number): ParseResult<CalendarRow> {
  const stat = cleanCell(payload.stat);
  if (stat.toUpperCase() !== 'OK') return { kind: 'schema_invalid', detail: `stat=${stat || 'missing'}` };
  const table = asTables(payload)[0];
  if (!table) return { kind: 'schema_invalid', detail: 'holiday table missing' };
  const idx = requireIndexes(fieldsOf(table), { date: ['日期'], name: ['名稱'] });
  if (typeof idx === 'string') return { kind: 'schema_invalid', detail: idx };
  const rows: CalendarRow[] = [];
  for (const raw of table.data) {
    const date = officialDate(raw[idx.date]);
    if (!date) return { kind: 'schema_invalid', detail: `unparseable holiday date ${cleanCell(raw[idx.date])}` };
    if (!date.startsWith(`${year}-`)) return { kind: 'session_mismatch', detail: `asked for ${year}, got ${date}` };
    const name = cleanCell(raw[idx.name]);
    rows.push({ date, name, closed: !/開始交易|最後交易/u.test(name) });
  }
  if (rows.length === 0) return { kind: 'no_data', detail: `no schedule for ${year}` };
  return { kind: 'rows', rows };
}

// ---------------------------------------------------------------- monthly revenue

/** RFC 4180 records: quoted cells may hold commas, quotes and line breaks. */
function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^\uFEFF/u, '');
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (body[i + 1] === '"') cell += body[(i += 1)];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      record.push(cell);
      cell = '';
    } else if (char === '\n') {
      records.push([...record, cell.replace(/\r$/u, '')]);
      record = [];
      cell = '';
    } else cell += char;
  }
  if (cell || record.length) records.push([...record, cell]);
  return records;
}

export function parseMopsRevenue(text: string, month: string): ParseResult<RevenueRow> {
  const [header = [], ...records] = csvRecords(text);
  const index = requireIndexes(header.map(normalizeFieldName), {
    month: ['資料年月'],
    symbol: ['公司代號'],
    revenue: ['營業收入-當月營收'],
    yoy: ['營業收入-去年同月增減(%)'],
  });
  if (typeof index === 'string') return { kind: 'schema_invalid', detail: index };
  const wanted = `${Number(month.slice(0, 4)) - 1911}/${Number(month.slice(5, 7))}`;
  const rows: RevenueRow[] = [];
  for (const record of records) {
    const symbol = cleanCell(record[index.symbol]);
    if (!isCommonStockCode(symbol)) continue;
    const printed = cleanCell(record[index.month]).replace(/\/0/u, '/');
    if (printed !== wanted) return { kind: 'session_mismatch', detail: `file is for ${printed}, wanted ${wanted}` };
    rows.push({ symbol, revenue: officialNumber(record[index.revenue]), yoyPct: officialNumber(record[index.yoy]) });
  }
  return rows.length ? { kind: 'rows', rows } : { kind: 'no_data', detail: 'no company rows' };
}
