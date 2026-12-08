/**
 * 定錨 (InvestAnchors) member-article reader (spec: desk-source-intake,
 * "Read 定錨 Through the Owner's Own Login").
 *
 * Reads only through the browser profile the owner logged into with
 * `npm run desk -- login investanchors`; never asks for or stores a password.
 * Every page load waits `investanchorsMinIntervalMs` after the previous one
 * (persisted across runs), article loads are capped per Taipei day, and the
 * first sign of an expired session stops the run with `login_required` (an
 * article merely sent out of the member area is confirmed against the catalog
 * first: a deleted or out-of-plan article fails alone and is retried another
 * day, while a logged-out catalog stops the run). Later
 * runs do not touch the site again until the owner logs in anew.
 *
 *   <DESK_DATA_DIR>/sources/investanchors/articles.json   per article: dates, symbols, thesis, EPS / P/E
 *   <DESK_DATA_DIR>/sources/investanchors/raw/<id>.json   original text (private)
 *   <DESK_DATA_DIR>/sources/investanchors/state.json      daily counter, last request, login_required
 *   <DESK_DATA_DIR>/sources/investanchors/health.json     source-health line
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import { readLoginMarker, type DeskLoginStateDir } from '../core/login-state.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { taipeiDate, taipeiTimestamp, type IsoDate } from '../core/time.ts';
import type { SourceHealthLine, SourceMention } from '../core/types.ts';
import { evaluateMention } from './freshness.ts';
import { extractArticle, type ArticleExtraction } from './investanchors-extract.ts';
import {
  INVESTANCHORS_CATALOG_URL,
  articleRef,
  articleSentOutOfMemberArea,
  detectLoginRequired,
  isInvestanchorsUrl,
  parseArticlePage,
  parseCatalogPage,
  type CatalogEntry,
  type CatalogPage,
  type PageLoad,
} from './investanchors-page.ts';
import { loadStockMaster } from './stock-master.ts';
import { buildSymbolIndex } from './symbols.ts';

export const INVESTANCHORS_SITE = 'investanchors';
export const LOGIN_COMMAND = 'npm run desk -- login investanchors';

/** A logged-in browser that loads one page at a time. */
export interface InvestanchorsSession {
  load(url: string): Promise<PageLoad>;
  close(): Promise<void>;
}
export type OpenInvestanchorsSession = (profileDir: string) => Promise<InvestanchorsSession>;

export interface InvestanchorsContext {
  dataDir: DeskDataDir;
  loginStateDir: DeskLoginStateDir;
  /** Profile directory inside `loginStateDir`. */
  profileDir: string;
  openSession: OpenInvestanchorsSession;
  fetch: typeof fetch;
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
  minMasterRowsPerBoard?: number;
  catalogUrl?: string;
}

export interface InvestanchorsArticleRecord extends ArticleExtraction {
  id: string;
  url: string;
  title: string;
  publishedDate: IsoDate | null;
  readAt: string;
  textHash: string;
}

export interface InvestanchorsState {
  /** Taipei day the counter belongs to. */
  day: IsoDate | null;
  articleReads: number;
  lastRequestAt: string | null;
  /** Set when a page showed the session is no longer logged in. */
  loginRequiredAt: string | null;
  /** Articles that loaded but could not be parsed; retried on a later day, never in a loop. */
  failed: Record<string, { at: string; reason: string }>;
  /** Discovered but not yet read (daily cap or failure); read before they scroll off the catalog. */
  pending: CatalogEntry[];
}

/** Catalog pages followed per run while every listed article is still new. */
const MAX_CATALOG_PAGES = 3;
/** Upper bound on remembered unread articles (a few days of the cap). */
const MAX_PENDING = 200;

const DIR = 'sources/investanchors';
const ARTICLES_PATH = `${DIR}/articles.json`;
const STATE_PATH = `${DIR}/state.json`;
export const HEALTH_PATH = `${DIR}/health.json`;
const rawPath = (id: string) => `${DIR}/raw/${id}.json`;

function readJson<T>(dataDir: DeskDataDir, relative: string, fallback: T): T {
  const file = resolveDeskPath(dataDir, relative);
  if (!fs.existsSync(file)) return fallback;
  // A corrupt store throws: overwriting it would silently drop history.
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function readInvestanchorsState(dataDir: DeskDataDir): InvestanchorsState {
  return {
    day: null,
    articleReads: 0,
    lastRequestAt: null,
    loginRequiredAt: null,
    failed: {},
    pending: [],
    ...readJson<Partial<InvestanchorsState>>(dataDir, STATE_PATH, {}),
  };
}

export function readInvestanchorsArticles(dataDir: DeskDataDir): InvestanchorsArticleRecord[] {
  return readJson<InvestanchorsArticleRecord[]>(dataDir, ARTICLES_PATH, []);
}

class LoginRequired extends Error {
  readonly where: string;
  constructor(where: string) {
    super('login_required');
    this.where = where;
  }
}

export async function syncInvestanchors(context: InvestanchorsContext): Promise<SourceHealthLine[]> {
  const policy = DESK_POLICY.sources;
  const sleep = context.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const checkedAt = taipeiTimestamp(context.now());
  const finish = (ok: boolean, detail: string): SourceHealthLine[] => {
    const lines = [{ source: `${INVESTANCHORS_SITE}`, ok, checkedAt, detail: `定錨: ${detail}` }];
    writeDeskFile(context.dataDir, HEALTH_PATH, serializeDeskDocument(lines));
    return lines;
  };

  const state = readInvestanchorsState(context.dataDir);
  const today = taipeiDate(context.now());
  if (state.day !== today) Object.assign(state, { day: today, articleReads: 0 });
  const saveState = () => writeDeskFile(context.dataDir, STATE_PATH, serializeDeskDocument(state));

  // Never open the site without a completed owner login, nor again after it expired.
  const marker = readLoginMarker(context.loginStateDir, INVESTANCHORS_SITE);
  if (!marker) return finish(false, `login_required: no owner login yet; run \`${LOGIN_COMMAND}\` (nothing opened)`);
  if (state.loginRequiredAt && Date.parse(marker.loggedInAt) <= Date.parse(state.loginRequiredAt)) {
    return finish(
      false,
      `login_required: session expired at ${state.loginRequiredAt}; run \`${LOGIN_COMMAND}\` (not retried, nothing opened)`,
    );
  }
  state.loginRequiredAt = null;

  const cap = policy.investanchorsDailyArticleCap;
  if (state.articleReads >= cap) {
    saveState();
    return finish(true, `daily cap reached (${state.articleReads}/${cap} articles on ${today}); nothing opened`);
  }

  let index;
  try {
    const master = await loadStockMaster(context.dataDir, {
      fetch: context.fetch,
      now: context.now,
      minRowsPerBoard: context.minMasterRowsPerBoard,
    });
    index = buildSymbolIndex(master.stocks);
  } catch (error) {
    return finish(false, error instanceof Error ? error.message : String(error));
  }

  const records = new Map(readInvestanchorsArticles(context.dataDir).map((record) => [record.id, record]));
  let session: InvestanchorsSession;
  try {
    session = await context.openSession(context.profileDir);
  } catch (error) {
    saveState();
    return finish(false, `browser_unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }

  /** Rate-limited load: waits out the minimum interval since the previous request, even across runs. */
  const load = async (url: string): Promise<PageLoad> => {
    if (!isInvestanchorsUrl(url)) throw new Error(`refused_off_site_url`);
    if (state.lastRequestAt) {
      const wait = Date.parse(state.lastRequestAt) + policy.investanchorsMinIntervalMs - context.now().getTime();
      if (wait > 0) await sleep(Math.min(wait, policy.investanchorsMinIntervalMs));
    }
    state.lastRequestAt = context.now().toISOString();
    saveState();
    return session.load(url);
  };

  /** One rate-limited catalog page; login_required when it shows the session logged out. */
  const loadCatalog = async (url: string, where: string): Promise<CatalogPage> => {
    const loaded = await load(url);
    if (detectLoginRequired(loaded, 'catalog')) throw new LoginRequired(where);
    if (loaded.status !== null && loaded.status >= 400) throw new Error(`catalog_http_${loaded.status}`);
    return parseCatalogPage(loaded.html, loaded.finalUrl);
  };
  const catalogUrl = context.catalogUrl ?? INVESTANCHORS_CATALOG_URL;

  let read = 0;
  const failures: string[] = [];
  let pending = 0;
  try {
    // 1. Catalog: newest first; follow "next" only while every listed article is new.
    const fresh: CatalogEntry[] = [];
    let pageUrl: string | null = catalogUrl;
    for (let page = 0; pageUrl && page < MAX_CATALOG_PAGES; page += 1) {
      const catalog = await loadCatalog(pageUrl, 'catalog');
      if (page === 0 && catalog.entries.length === 0) throw new Error('catalog_no_articles_page_changed');
      const unseen = catalog.entries.filter((entry) => !records.has(entry.id) && !fresh.some((item) => item.id === entry.id));
      fresh.push(...unseen);
      if (unseen.length < catalog.entries.length) break;
      pageUrl = catalog.nextUrl;
    }

    // 2. Articles, newest first, up to the daily cap. Each is opened once per run.
    const failedToday = (id: string) => {
      const failed = state.failed[id];
      return failed !== undefined && taipeiDate(new Date(failed.at)) === today;
    };
    const candidates = [...fresh, ...state.pending.filter((entry) => !fresh.some((item) => item.id === entry.id))].filter(
      (entry) => !records.has(entry.id),
    );
    const queue = candidates.filter((entry) => !failedToday(entry.id));
    const unread = new Map(candidates.map((entry) => [entry.id, entry]));
    const keepPending = () => {
      state.pending = [...unread.values()].slice(0, MAX_PENDING);
    };
    keepPending();
    for (const [position, entry] of queue.entries()) {
      if (state.articleReads >= cap) {
        pending = queue.length - position;
        break;
      }
      state.articleReads += 1;
      keepPending();
      const loaded = await load(entry.url);
      const markFailed = (reason: string) => {
        state.failed[entry.id] = { at: context.now().toISOString(), reason };
        failures.push(`${entry.id}:${reason}`);
        saveState();
      };
      if (articleSentOutOfMemberArea(loaded)) {
        // Expired session, or a deleted / out-of-plan article while still logged in?
        // One more (rate-limited) catalog load tells them apart.
        const check = await loadCatalog(catalogUrl, `article ${entry.id}`);
        if (check.entries.length === 0) throw new Error('catalog_no_articles_page_changed');
        markFailed('article_redirected_out');
        continue;
      }
      if (detectLoginRequired(loaded, 'article')) throw new LoginRequired(`article ${entry.id}`);
      const httpFailed = loaded.status !== null && loaded.status >= 400;
      // Landing on another member page (still logged in) is not this article.
      const redirected = !httpFailed && articleRef(loaded.finalUrl)?.id !== entry.id;
      const article = httpFailed || redirected ? null : parseArticlePage(loaded.html, entry.url);
      if (!article || !article.text) {
        markFailed(httpFailed ? `http_${loaded.status}` : redirected ? 'article_redirected' : 'article_unparsed');
        continue;
      }
      const publishedDate = article.publishedDate ?? entry.listedDate;
      const readAt = context.now().toISOString();
      writeDeskFile(
        context.dataDir,
        rawPath(article.id),
        serializeDeskDocument({ id: article.id, url: article.url, title: article.title, publishedDate, readAt, text: article.text }),
      );
      const extraction = extractArticle({ title: article.title, text: article.text, publishedDate }, index);
      records.set(article.id, {
        id: article.id,
        url: article.url,
        title: article.title,
        publishedDate,
        readAt,
        textHash: createHash('sha256').update(article.text).digest('hex'),
        ...extraction,
      });
      delete state.failed[article.id];
      unread.delete(article.id);
      keepPending();
      if (!publishedDate) failures.push(`${article.id}:publication_date_missing`);
      read += 1;
      writeDeskFile(context.dataDir, ARTICLES_PATH, serializeDeskDocument([...records.values()].sort((a, b) => a.id.localeCompare(b.id))));
      saveState();
    }
  } catch (error) {
    if (error instanceof LoginRequired) {
      state.loginRequiredAt = context.now().toISOString();
      saveState();
      return finish(
        false,
        `login_required: session not logged in at ${error.where}; stopped after ${read} new article(s); run \`${LOGIN_COMMAND}\` (not retried)`,
      );
    }
    saveState();
    return finish(false, `${error instanceof Error ? error.message : String(error)} (${read} new article(s) kept)`);
  } finally {
    await session.close().catch(() => {});
  }

  saveState();
  const tail = [
    pending ? `${pending} left for a later day (cap ${cap})` : '',
    failures.length ? `problems: ${failures.join(', ')}` : '',
  ].filter(Boolean);
  return finish(
    failures.length === 0,
    `${read} new article(s) read (${state.articleReads}/${cap} today)${tail.length ? `; ${tail.join('; ')}` : ''}`,
  );
}

/** Mentions that count toward candidacy on `asOf`, by symbol, oldest first (same freshness rule as Telegram). */
export function readInvestanchorsMentions(dataDir: DeskDataDir, asOf: IsoDate): Map<string, SourceMention[]> {
  const mentions = new Map<string, SourceMention[]>();
  for (const record of readInvestanchorsArticles(dataDir)) {
    for (const symbol of record.symbols) {
      const { counts } = evaluateMention(
        {
          originalDate: record.publishedDate,
          repost: false,
          catalysts: record.catalysts.filter((catalyst) => catalyst.symbols.includes(symbol)),
        },
        asOf,
      );
      if (!counts) continue;
      const list = mentions.get(symbol) ?? [];
      list.push({ source: INVESTANCHORS_SITE, publishedAt: record.publishedDate ?? record.readAt, url: record.url });
      mentions.set(symbol, list);
    }
  }
  for (const list of mentions.values()) list.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  return mentions;
}
