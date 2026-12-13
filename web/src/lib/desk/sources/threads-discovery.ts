/**
 * Threads public discussion through the official keyword search (STOCK-526).
 *
 * Reads with the permission scope the project already holds — `threads_basic`
 * (who the token belongs to) and `threads_keyword_search` (public posts by
 * keyword) — and nothing else: no profile scraping, no logged-in pages.
 *
 *   <DESK_DATA_DIR>/sources/threads/posts.json    id, author, permalink, dates, hash, symbols
 *   <DESK_DATA_DIR>/sources/threads/raw.json      original text (private, never in the repo)
 *   <DESK_DATA_DIR>/sources/threads/health.json   source-health line of the last sync
 *
 * Only posts by accounts other than the token owner count. A token whose
 * keyword search returns nothing but the owner's own posts (Meta's default
 * before advanced access) is a source gap, reported with the condition that
 * lifts it, and adds no mention. The token is read from the environment or
 * the owner's login-state directory and never written to a file or a message.
 */
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays, taipeiDate, taipeiInstant, taipeiTimestamp, type IsoDate } from '../core/time.ts';
import type { SourceHealthLine, SourceMention } from '../core/types.ts';
import { evaluateMention, extractCatalysts, type Catalyst } from './freshness.ts';
import { loadStockMaster } from './stock-master.ts';
import { buildSymbolIndex, extractStockMentions, type SymbolIndex, type UnresolvedMention } from './symbols.ts';
import { textHash, type SourceContext } from './telegram.ts';

export const THREADS_SOURCE = 'threads';
export const HEALTH_PATH = 'sources/threads/health.json';
const POSTS_PATH = 'sources/threads/posts.json';
const RAW_PATH = 'sources/threads/raw.json';

/** Owner-provided long-lived token; alternatively `<login-state>/threads/access-token.json` `{ "accessToken": "…" }`. */
export const THREADS_TOKEN_ENV = 'DESK_THREADS_ACCESS_TOKEN';
const TOKEN_FILE = 'threads/access-token.json';

const GRAPH = 'https://graph.threads.com/v1.0';
/** Market words that surface Taiwan-stock discussion; a small set keeps well inside the daily query quota. */
export const THREADS_QUERIES: readonly string[] = ['台股', '股票', '財報', '法說會', '目標價', '籌碼'];

/** Fetch safety limits (not research thresholds). */
const PAGES_PER_QUERY = 2;
const PAGE_LIMIT = 25;
const TIMEOUT_MS = 15_000;
const REQUEST_DELAY_MS = 600;
/** A timestamp this far ahead of the clock is a malformed row. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const MAX_TEXT_CHARS = 4_000;

export const THREADS_UNBLOCK_CONDITION =
  `解除條件：在環境變數 ${THREADS_TOKEN_ENV} 或登入狀態資料夾的 ${TOKEN_FILE} 放入具 threads_basic + threads_keyword_search` +
  '（已取得可搜尋公開貼文的進階存取）的有效長效 token，重跑來源同步並讀回至少一則非自有帳號、可確認四碼代號的公開台股貼文';

export interface ThreadsPostRecord {
  id: string;
  username: string;
  url: string;
  publishedAt: string;
  /** Publication time of the original text; a later copy keeps the earliest post's time. */
  originalPublishedAt: string;
  /** When the desk first read the post (kept across runs). */
  firstSeenAt: string;
  lastSeenAt: string;
  queries: string[];
  repost: { kind: 'duplicate'; of: string } | null;
  textHash: string;
  symbols: string[];
  unresolved: UnresolvedMention[];
  catalysts: Array<Catalyst & { symbols: string[] }>;
}

interface ApiPost {
  id: string;
  username: string;
  url: string;
  publishedAt: string;
  text: string;
}

export interface ThreadsSyncOptions {
  /** `undefined` = read from the environment / login-state file; `null` = no token. */
  accessToken?: string | null;
  queries?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
}

class ThreadsApiError extends Error {}

function readJson<T>(dataDir: DeskDataDir, relative: string, fallback: T): T {
  const file = resolveDeskPath(dataDir, relative);
  if (!fs.existsSync(file)) return fallback;
  // A corrupt store throws: overwriting it would silently drop history.
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/** The owner's token, or `null` when none is configured. Never logged. */
export function threadsAccessToken(context: SourceContext, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const fromEnv = env[THREADS_TOKEN_ENV]?.trim();
  if (fromEnv) return fromEnv;
  if (!context.loginStateDir) return null;
  const file = resolveDeskPath(context.loginStateDir, TOKEN_FILE);
  if (!fs.existsSync(file)) return null;
  try {
    const token = (JSON.parse(fs.readFileSync(file, 'utf8')) as { accessToken?: unknown }).accessToken;
    return typeof token === 'string' && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

export function normalizeThreadsUsername(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim().replace(/^@/u, '').toLowerCase() : '';
  return /^[a-z0-9_.]{1,64}$/u.test(name) ? name : null;
}

/** A Threads post permalink (https, threads.com / threads.net), or `null`. */
export function normalizeThreadsPermalink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'].includes(host)) return null;
    if (!/^\/@[A-Za-z0-9_.]+\/post\/[A-Za-z0-9_-]+\/?$/u.test(url.pathname)) return null;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

/** Threads sends `2026-12-10T03:21:00+0000`; returns an ISO instant or `null`. */
function parseTimestamp(value: unknown, now: Date): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/u, '$1:$2'));
  if (!Number.isFinite(ms) || ms > now.getTime() + MAX_CLOCK_SKEW_MS) return null;
  return new Date(ms).toISOString();
}

/** One validated post, or `null` when any field needed to look it up again is missing. */
export function parseThreadsPost(row: unknown, now: Date): ApiPost | null {
  if (!row || typeof row !== 'object') return null;
  const item = row as Record<string, unknown>;
  const id = typeof item.id === 'string' && /^\d{1,32}$/u.test(item.id) ? item.id : null;
  const username = normalizeThreadsUsername(item.username);
  const url = normalizeThreadsPermalink(item.permalink);
  const publishedAt = parseTimestamp(item.timestamp, now);
  const text = typeof item.text === 'string' ? item.text.trim().slice(0, MAX_TEXT_CHARS) : '';
  if (!id || !username || !url || !publishedAt || !text) return null;
  return { id, username, url, publishedAt, text };
}

function redact(message: string, token: string): string {
  if (!token) return message;
  const encoded = encodeURIComponent(token);
  const masked = message.split(token).join('[redacted]');
  return encoded !== token ? masked.split(encoded).join('[redacted]') : masked;
}

async function getJson(context: SourceContext, url: URL, token: string): Promise<Record<string, unknown>> {
  url.searchParams.set('access_token', token);
  let response: Response;
  try {
    response = await context.fetch(url.toString(), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new ThreadsApiError(redact(`network_${error instanceof Error ? error.message : String(error)}`, token));
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = Number((body.error as { code?: unknown } | undefined)?.code);
    if (response.status === 401 || code === 190) throw new ThreadsApiError(`token_rejected_http_${response.status}`);
    if (response.status === 403 || code === 10 || code === 200) {
      throw new ThreadsApiError(`keyword_search_permission_missing_http_${response.status}`);
    }
    throw new ThreadsApiError(`http_${response.status}`);
  }
  return body;
}

async function readOwner(context: SourceContext, token: string): Promise<string> {
  const url = new URL(`${GRAPH}/me`);
  url.searchParams.set('fields', 'id,username');
  const username = normalizeThreadsUsername((await getJson(context, url, token)).username);
  if (!username) throw new ThreadsApiError('owner_username_unreadable');
  return username;
}

interface SearchResult {
  posts: Map<string, { post: ApiPost; queries: Set<string> }>;
  providerRows: number;
  invalidRows: number;
  failures: string[];
}

async function search(context: SourceContext, token: string, queries: readonly string[], since: Date): Promise<SearchResult> {
  const sleep = context.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const result: SearchResult = { posts: new Map(), providerRows: 0, invalidRows: 0, failures: [] };
  for (const query of queries) {
    try {
      let after: string | null = null;
      for (let page = 0; page < PAGES_PER_QUERY; page += 1) {
        await sleep(REQUEST_DELAY_MS);
        const url = new URL(`${GRAPH}/keyword_search`);
        url.searchParams.set('q', query);
        url.searchParams.set('search_type', 'RECENT');
        url.searchParams.set('fields', 'id,username,text,permalink,timestamp');
        url.searchParams.set('since', String(Math.floor(since.getTime() / 1000)));
        url.searchParams.set('limit', String(PAGE_LIMIT));
        if (after) url.searchParams.set('after', after);
        const body = await getJson(context, url, token);
        const rows = Array.isArray(body.data) ? body.data : [];
        result.providerRows += rows.length;
        for (const row of rows) {
          const post = parseThreadsPost(row, context.now());
          if (!post) {
            result.invalidRows += 1;
            continue;
          }
          const seen = result.posts.get(post.id) ?? { post, queries: new Set<string>() };
          seen.queries.add(query);
          result.posts.set(post.id, seen);
        }
        const next = (body.paging as { cursors?: { after?: unknown } } | undefined)?.cursors?.after;
        if (rows.length === 0 || typeof next !== 'string' || !/^[A-Za-z0-9_=-]{1,512}$/u.test(next) || next === after) break;
        after = next;
      }
    } catch (error) {
      // Token or permission problems hold for every query; stop instead of repeating them.
      const message = error instanceof Error ? error.message : String(error);
      if (/^(?:token_rejected|keyword_search_permission_missing)/u.test(message)) throw error;
      result.failures.push(`${query}: ${message}`);
    }
  }
  return result;
}

function toRecord(post: ApiPost, queries: Set<string>, index: SymbolIndex, seenAt: string): ThreadsPostRecord {
  const whole = extractStockMentions(post.text, index);
  const published = taipeiDate(new Date(post.publishedAt));
  const catalysts = post.text.split(/\n\s*\n/u).flatMap((paragraph) => {
    const local = extractStockMentions(paragraph, index).symbols;
    const symbols = whole.symbols.length === 1 ? whole.symbols : local;
    return symbols.length ? extractCatalysts(paragraph, published).map((item) => ({ ...item, symbols })) : [];
  });
  return {
    id: post.id,
    username: post.username,
    url: post.url,
    publishedAt: post.publishedAt,
    originalPublishedAt: post.publishedAt,
    firstSeenAt: seenAt,
    lastSeenAt: seenAt,
    queries: [...queries].sort(),
    repost: null,
    textHash: textHash(post.text),
    symbols: whole.symbols,
    unresolved: whole.unresolved,
    catalysts,
  };
}

/**
 * The same text posted again (by the same or another account) counts once: later
 * copies become duplicates that keep the earliest post's publication time.
 */
function markThreadsDuplicates(records: ThreadsPostRecord[]): number {
  const first = new Map<string, ThreadsPostRecord>();
  let duplicates = 0;
  for (const record of [...records].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id))) {
    record.repost = null;
    record.originalPublishedAt = record.publishedAt;
    const original = first.get(record.textHash);
    if (!original) {
      first.set(record.textHash, record);
      continue;
    }
    record.repost = { kind: 'duplicate', of: original.url };
    record.originalPublishedAt = original.originalPublishedAt;
    duplicates += 1;
  }
  return duplicates;
}

export async function syncThreads(context: SourceContext, options: ThreadsSyncOptions = {}): Promise<SourceHealthLine[]> {
  const checkedAt = taipeiTimestamp(context.now());
  const save = (ok: boolean, detail: string): SourceHealthLine[] => {
    const lines = [{ source: `${THREADS_SOURCE}:keyword_search`, ok, checkedAt, detail: `Threads: ${detail}` }];
    writeDeskFile(context.dataDir, HEALTH_PATH, serializeDeskDocument(lines));
    return lines;
  };
  const gap = (reason: string) => save(false, `${reason}; source gap, not counted as coverage — ${THREADS_UNBLOCK_CONDITION}`);

  const token = options.accessToken === undefined ? threadsAccessToken(context, options.env ?? context.env) : options.accessToken;
  if (!token) return gap('token_missing');

  let index: SymbolIndex;
  let masterNote = '';
  try {
    const master = await loadStockMaster(context.dataDir, {
      fetch: context.fetch,
      now: context.now,
      minRowsPerBoard: context.minMasterRowsPerBoard,
    });
    index = buildSymbolIndex(master.stocks);
    if (master.staleReason) masterNote = `; cached stock master of ${master.fetchedAt}`;
  } catch (error) {
    return save(false, error instanceof Error ? error.message : String(error));
  }

  const cutoffDate = addCalendarDays(taipeiDate(context.now()), -DESK_POLICY.sources.lookbackDays);
  let owner: string;
  let found: SearchResult;
  try {
    owner = await readOwner(context, token);
    found = await search(context, token, options.queries ?? THREADS_QUERIES, taipeiInstant(cutoffDate));
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error), token);
    return /^(?:token_rejected|keyword_search_permission_missing)/u.test(reason) ? gap(reason) : save(false, reason);
  }

  const queryCount = (options.queries ?? THREADS_QUERIES).length;
  if (found.posts.size === 0 && found.failures.length === queryCount) {
    return save(false, `all ${queryCount} queries failed (${found.failures[0]})`);
  }
  const publicPosts = [...found.posts.values()].filter(({ post }) => post.username !== owner);
  const selfPosts = found.posts.size - publicPosts.length;
  const failures = found.failures.length ? `; ${found.failures.length} queries failed (${found.failures[0]})` : '';
  if (publicPosts.length === 0) {
    const reason = selfPosts > 0 ? `self_only_scope: ${selfPosts} own posts, 0 public posts` : 'no_public_posts';
    return gap(`${reason}${failures}`);
  }

  const seenAt = context.now().toISOString();
  const records = new Map(readJson<ThreadsPostRecord[]>(context.dataDir, POSTS_PATH, []).map((record) => [record.id, record]));
  const raw = readJson<Record<string, { publishedAt: string; text: string }>>(context.dataDir, RAW_PATH, {});
  let withSymbols = 0;
  let newPosts = 0;
  for (const { post, queries } of publicPosts) {
    const record = toRecord(post, queries, index, seenAt);
    if (record.symbols.length === 0 && record.unresolved.length === 0) continue;
    if (record.symbols.length > 0) withSymbols += 1;
    const previous = records.get(post.id);
    if (previous) {
      record.firstSeenAt = previous.firstSeenAt;
      record.queries = [...new Set([...previous.queries, ...record.queries])].sort();
    } else {
      newPosts += 1;
    }
    records.set(post.id, record);
    raw[post.id] = { publishedAt: post.publishedAt, text: post.text };
  }

  const duplicates = markThreadsDuplicates([...records.values()]);
  if (records.size > 0) {
    writeDeskFile(context.dataDir, RAW_PATH, serializeDeskDocument(raw));
    writeDeskFile(
      context.dataDir,
      POSTS_PATH,
      serializeDeskDocument([...records.values()].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id.localeCompare(b.id))),
    );
  }
  const authors = new Set(publicPosts.map(({ post }) => post.username)).size;
  const detail =
    `${publicPosts.length} public posts by ${authors} authors read back to ${cutoffDate}, ${withSymbols} with a stock symbol, ` +
    `${newPosts} new; ${selfPosts} own posts excluded, ${found.invalidRows} rows without id/author/permalink/time dropped, ` +
    `${duplicates} duplicate texts${failures}${masterNote}`;
  // Coverage needs at least one public post with a confirmed symbol.
  return withSymbols > 0 ? save(true, detail) : gap(`no_symbol_in_public_posts: ${detail}`);
}

/** Mentions that count toward candidacy on `asOf`, by symbol, oldest first (existing candidate format). */
export function readThreadsMentions(dataDir: DeskDataDir, asOf: IsoDate): Map<string, SourceMention[]> {
  const mentions = new Map<string, SourceMention[]>();
  const nextDay = taipeiInstant(addCalendarDays(asOf, 1)).getTime();
  const knownPosts = readJson<ThreadsPostRecord[]>(dataDir, POSTS_PATH, []).filter(
    (record) => Date.parse(record.firstSeenAt) < nextDay,
  );
  // A copy found later can be older than the original we knew on this date.
  markThreadsDuplicates(knownPosts);
  for (const record of knownPosts) {
    for (const symbol of record.symbols) {
      const { counts } = evaluateMention(
        {
          originalDate: taipeiDate(new Date(record.originalPublishedAt)),
          repost: record.repost !== null,
          catalysts: record.catalysts.filter((catalyst) => catalyst.symbols.includes(symbol)),
        },
        asOf,
      );
      if (!counts) continue;
      const list = mentions.get(symbol) ?? [];
      list.push({ source: `${THREADS_SOURCE}:@${record.username}`, publishedAt: record.publishedAt, url: record.url });
      mentions.set(symbol, list);
    }
  }
  for (const list of mentions.values()) list.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  return mentions;
}
