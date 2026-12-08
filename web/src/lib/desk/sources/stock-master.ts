/**
 * Official TWSE + TPEx company master (code and short name), cached under the
 * private data directory. Source intake recognises a stock only through it.
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import { taipeiTimestamp } from '../core/time.ts';
import type { MarketBoard } from '../core/types.ts';

export interface StockRef {
  symbol: string;
  name: string;
  board: MarketBoard;
}

export interface StockMaster {
  stocks: StockRef[];
  fetchedAt: string;
  /** Set when the official fetch failed and the cached copy was used. */
  staleReason: string | null;
}

const FEEDS = [
  { board: 'TWSE', url: 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L', code: '公司代號', name: '公司簡稱' },
  { board: 'TPEx', url: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O', code: 'SecuritiesCompanyCode', name: 'CompanyAbbreviation' },
] as const;

const CACHE_PATH = 'reference/stock-master.json';
/** Each board lists several hundred companies; far fewer means a broken response. */
const MIN_ROWS_PER_BOARD = 500;
const TIMEOUT_MS = 30_000;

export function parseStockFeed(rows: unknown, board: MarketBoard, codeKey: string, nameKey: string): StockRef[] {
  if (!Array.isArray(rows)) throw new Error(`stock_master_${board}_not_a_list`);
  return rows.flatMap((row: Record<string, unknown>) => {
    const symbol = String(row?.[codeKey] ?? '').trim();
    const name = String(row?.[nameKey] ?? '').trim();
    return /^[1-9]\d{3}$/u.test(symbol) && name ? [{ symbol, name, board }] : [];
  });
}

export async function loadStockMaster(
  dataDir: DeskDataDir,
  options: { fetch: typeof fetch; now: () => Date; minRowsPerBoard?: number },
): Promise<StockMaster> {
  try {
    const stocks: StockRef[] = [];
    for (const feed of FEEDS) {
      const response = await options.fetch(feed.url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`stock_master_${feed.board}_http_${response.status}`);
      const parsed = parseStockFeed(await response.json(), feed.board, feed.code, feed.name);
      if (parsed.length < (options.minRowsPerBoard ?? MIN_ROWS_PER_BOARD)) {
        throw new Error(`stock_master_${feed.board}_too_few_rows_${parsed.length}`);
      }
      stocks.push(...parsed);
    }
    const fetchedAt = taipeiTimestamp(options.now());
    writeDeskFile(dataDir, CACHE_PATH, serializeDeskDocument({ fetchedAt, stocks }));
    return { stocks, fetchedAt, staleReason: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const cachePath = resolveDeskPath(dataDir, CACHE_PATH);
    if (!fs.existsSync(cachePath)) throw new Error(`stock_master_unavailable: ${reason}`);
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { fetchedAt: string; stocks: StockRef[] };
    return { stocks: cached.stocks, fetchedAt: cached.fetchedAt, staleReason: reason };
  }
}
