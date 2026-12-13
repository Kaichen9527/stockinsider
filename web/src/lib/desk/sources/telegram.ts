/**
 * Telegram public channels: read back to the look-back window, keep the original
 * text in a private raw file, and keep a text-free record per post.
 *
 *   <DESK_DATA_DIR>/sources/telegram/posts/<channel>.json   id, dates, hash, symbols
 *   <DESK_DATA_DIR>/sources/telegram/raw/<channel>.json     original text
 *   <DESK_DATA_DIR>/sources/telegram/health.json            source-health lines
 *
 * Records accumulate across runs: an old post with a future dated catalyst must
 * stay available after it has left the look-back window.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import type { DeskLoginStateDir } from '../core/login-state.ts';
import type { InvestanchorsSession } from './investanchors.ts';
import type { PodcastLocalTools } from './podcast.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays, taipeiDate, taipeiInstant, taipeiTimestamp, type IsoDate } from '../core/time.ts';
import type { SourceHealthLine, SourceMention } from '../core/types.ts';
import { evaluateMention, extractCatalysts, type Catalyst } from './freshness.ts';
import { loadStockMaster } from './stock-master.ts';
import { buildSymbolIndex, extractStockMentions, stripUrls, type SymbolIndex, type UnresolvedMention } from './symbols.ts';
import { parseTelegramPage, type TelegramPost } from './telegram-page.ts';

export interface TelegramChannel {
  id: string;
  label: string;
}

export const TELEGRAM_CHANNELS: readonly TelegramChannel[] = [
  { id: 'Gooaye', label: '股癌' },
  { id: 'johnstock888', label: 'John' },
  { id: 'investanchors', label: '定錨' },
];

/** Fetch safety limits (not research thresholds). */
const MAX_PAGES = 60;
const TIMEOUT_MS = 20_000;
const PAGE_DELAY_MS = 600;
/** Shorter texts ("早安") repeat by chance and are not treated as reposts. */
const MIN_DUPLICATE_CHARS = 30;

export interface TelegramPostRecord {
  channel: string;
  id: number;
  url: string;
  publishedAt: string;
  /** Publication time of the original content; `null` when a forward's source is not readable. */
  originalPublishedAt: string | null;
  repost: { kind: 'forward' | 'duplicate'; of: string | null } | null;
  textHash: string;
  symbols: string[];
  unresolved: UnresolvedMention[];
  catalysts: Array<Catalyst & { symbols: string[] }>;
}

export interface SourceContext {
  dataDir: DeskDataDir;
  fetch: typeof fetch;
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the official company master size check. */
  minMasterRowsPerBoard?: number;
  /** Owner login state (定錨); absent when the directory failed its guard. */
  loginStateDir?: DeskLoginStateDir;
  /** Opens the logged-in 定錨 browser profile (Playwright by default). */
  openInvestanchorsSession?: (profileDir: string) => Promise<InvestanchorsSession>;
  /** Local mlx-whisper transcription and Simplified-to-Traditional conversion (podcasts). */
  podcastTools?: PodcastLocalTools;
  /** Folder holding episodes transcribed before the podcast connector existed. */
  podcastImportDir?: string | null;
  /** Optional environment map (e.g. from CLI context) for connector-specific settings. */
  env?: Readonly<Record<string, string | undefined>>;
}

const postsPath = (channel: string) => `sources/telegram/posts/${channel}.json`;
const rawPath = (channel: string) => `sources/telegram/raw/${channel}.json`;
export const HEALTH_PATH = 'sources/telegram/health.json';

function readJson<T>(dataDir: DeskDataDir, relative: string, fallback: T): T {
  const file = resolveDeskPath(dataDir, relative);
  if (!fs.existsSync(file)) return fallback;
  // A corrupt store throws: overwriting it would silently drop history.
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function textHash(text: string): string {
  return createHash('sha256').update(stripUrls(text.normalize('NFKC')).replace(/\s+/gu, '')).digest('hex');
}

async function getHtml(context: SourceContext, url: string): Promise<string> {
  const response = await context.fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (research-desk)' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return response.text();
}

/** Walk `?before=<id>` until a post older than the look-back window is seen. */
async function fetchChannel(
  context: SourceContext,
  channel: string,
  cutoff: Date,
): Promise<{ posts: TelegramPost[]; failure: string | null }> {
  const sleep = context.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const posts = new Map<number, TelegramPost>();
  let failure: string | null = null;
  let unreadable = 0;
  let before: number | null = null;
  try {
    for (let page = 0; ; page += 1) {
      if (page >= MAX_PAGES) throw new Error('lookback_not_reached_page_limit');
      if (page > 0) await sleep(PAGE_DELAY_MS);
      const html = await getHtml(context, `https://t.me/s/${channel}${before ? `?before=${before}` : ''}`);
      const parsed = parseTelegramPage(html, channel);
      unreadable += parsed.unreadable;
      if (parsed.posts.length === 0) {
        // A private or missing channel redirects to a contact page with no messages.
        if (page === 0 || parsed.unreadable > 0) throw new Error('no_messages_parsed_page_unavailable_or_changed');
        if (!html.includes('tgme_channel_history')) throw new Error('older_page_unavailable_or_changed');
        break;
      }
      for (const post of parsed.posts) posts.set(post.id, post);
      const oldest = parsed.posts.reduce((a, b) => (a.id < b.id ? a : b));
      if (Date.parse(oldest.publishedAt) < cutoff.getTime() || oldest.id <= 1) break;
      if (before !== null && oldest.id >= before) throw new Error('pagination_not_advancing');
      before = oldest.id;
    }
    if (unreadable > 0) throw new Error(`unreadable_messages_${unreadable}`);
    if ([...posts.values()].every((post) => !post.text)) throw new Error('no_message_text_page_changed');
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  return { posts: [...posts.values()], failure };
}

/** Original publication time of a forwarded post, from its public embed page. */
async function forwardedTime(context: SourceContext, url: string | null): Promise<string | null> {
  const link = /^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)$/u.exec(url ?? '');
  if (!link) return null;
  try {
    const html = await getHtml(context, `https://t.me/${link[1]}/${link[2]}?embed=1`);
    const time = /class="tgme_widget_message_date"[^>]*>\s*<time[^>]*datetime="([^"]+)"/u.exec(html)?.[1];
    return time ? new Date(time).toISOString() : null;
  } catch {
    return null;
  }
}

function toRecord(channel: string, post: TelegramPost, index: SymbolIndex): TelegramPostRecord {
  const whole = extractStockMentions(post.text, index);
  const published = taipeiDate(new Date(post.publishedAt));
  // A catalyst belongs to the stocks of its own paragraph; with a single stock, to that stock.
  const catalysts = post.text.split(/\n\s*\n/u).flatMap((paragraph) => {
    const local = extractStockMentions(paragraph, index).symbols;
    const symbols = whole.symbols.length === 1 ? whole.symbols : local;
    return symbols.length ? extractCatalysts(paragraph, published).map((item) => ({ ...item, symbols })) : [];
  });
  return {
    channel,
    id: post.id,
    url: `https://t.me/${channel}/${post.id}`,
    publishedAt: post.publishedAt,
    originalPublishedAt: post.publishedAt,
    repost: post.forwardedFrom ? { kind: 'forward', of: post.forwardedFrom.url ?? post.forwardedFrom.name } : null,
    textHash: textHash(post.text),
    symbols: whole.symbols,
    unresolved: whole.unresolved,
    catalysts,
  };
}

/**
 * Mark later copies of the same text (within or across channels) as reposts that
 * keep the earliest publication time.
 */
function markDuplicates(records: TelegramPostRecord[], texts: ReadonlyMap<TelegramPostRecord, string>): void {
  const first = new Map<string, TelegramPostRecord>();
  for (const record of [...records].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt) || a.id - b.id)) {
    const text = stripUrls(texts.get(record) ?? '').replace(/\s+/gu, '');
    if (text.length < MIN_DUPLICATE_CHARS) continue;
    const original = first.get(record.textHash);
    if (!original) {
      first.set(record.textHash, record);
      continue;
    }
    if (record.repost?.kind === 'forward') continue;
    record.repost = { kind: 'duplicate', of: original.url };
    record.originalPublishedAt = original.originalPublishedAt;
  }
}

export async function syncTelegram(
  context: SourceContext,
  channels: readonly TelegramChannel[] = TELEGRAM_CHANNELS,
): Promise<SourceHealthLine[]> {
  const checkedAt = taipeiTimestamp(context.now());
  const line = (channel: TelegramChannel, ok: boolean, detail: string): SourceHealthLine => ({
    source: `telegram:${channel.id}`,
    ok,
    checkedAt,
    detail: `${channel.label}: ${detail}`,
  });
  const saveHealth = (lines: SourceHealthLine[]) => {
    writeDeskFile(context.dataDir, HEALTH_PATH, serializeDeskDocument(lines));
    return lines;
  };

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
    const reason = error instanceof Error ? error.message : String(error);
    return saveHealth(channels.map((channel) => line(channel, false, reason)));
  }

  const cutoffDate = addCalendarDays(taipeiDate(context.now()), -DESK_POLICY.sources.lookbackDays);
  const cutoff = taipeiInstant(cutoffDate);
  const health: SourceHealthLine[] = [];
  const stores: Array<{
    channel: TelegramChannel;
    records: Map<number, TelegramPostRecord>;
    raw: Record<string, { publishedAt: string; text: string }>;
  }> = [];

  for (const channel of channels) {
    try {
      const records = new Map(
        readJson<TelegramPostRecord[]>(context.dataDir, postsPath(channel.id), []).map((record) => [record.id, record]),
      );
      const raw = readJson<Record<string, { publishedAt: string; text: string }>>(context.dataDir, rawPath(channel.id), {});
      const { posts, failure } = await fetchChannel(context, channel.id, cutoff);
      for (const post of posts) {
        const record = toRecord(channel.id, post, index);
        if (post.forwardedFrom) {
          record.originalPublishedAt =
            records.get(post.id)?.originalPublishedAt ?? (await forwardedTime(context, post.forwardedFrom.url));
        }
        records.set(post.id, record);
        raw[post.id] = { publishedAt: post.publishedAt, text: post.text };
      }
      stores.push({ channel, records, raw });
      const detail = `${posts.length} posts read back to ${cutoffDate}${masterNote}`;
      health.push(line(channel, !failure, failure ? `${failure} (${posts.length} posts kept)${masterNote}` : detail));
    } catch (error) {
      health.push(line(channel, false, error instanceof Error ? error.message : String(error)));
    }
  }

  const texts = new Map<TelegramPostRecord, string>();
  for (const { records, raw } of stores) for (const record of records.values()) texts.set(record, raw[record.id]?.text ?? '');
  markDuplicates([...texts.keys()], texts);

  for (const { channel, records, raw } of stores) {
    if (records.size === 0) continue;
    writeDeskFile(context.dataDir, rawPath(channel.id), serializeDeskDocument(raw));
    writeDeskFile(
      context.dataDir,
      postsPath(channel.id),
      serializeDeskDocument([...records.values()].sort((a, b) => a.id - b.id)),
    );
  }
  return saveHealth(health);
}

/** Mentions that count toward candidacy on `asOf`, by symbol, oldest first. */
export function readTelegramMentions(
  dataDir: DeskDataDir,
  asOf: IsoDate,
  channels: readonly TelegramChannel[] = TELEGRAM_CHANNELS,
): Map<string, SourceMention[]> {
  const mentions = new Map<string, SourceMention[]>();
  for (const channel of channels) {
    for (const record of readJson<TelegramPostRecord[]>(dataDir, postsPath(channel.id), [])) {
      for (const symbol of record.symbols) {
        const { counts } = evaluateMention(
          {
            originalDate: record.originalPublishedAt ? taipeiDate(new Date(record.originalPublishedAt)) : null,
            repost: record.repost !== null,
            catalysts: record.catalysts.filter((catalyst) => catalyst.symbols.includes(symbol)),
          },
          asOf,
        );
        if (!counts) continue;
        const list = mentions.get(symbol) ?? [];
        list.push({ source: `telegram:${channel.id}`, publishedAt: record.publishedAt, url: record.url });
        mentions.set(symbol, list);
      }
    }
  }
  for (const list of mentions.values()) list.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  return mentions;
}
