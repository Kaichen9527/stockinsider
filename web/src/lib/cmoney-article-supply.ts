import { createHash } from 'node:crypto';
import { compareEvidenceClocks, evidenceInstant } from './vnext/evidence-clock.ts';

/**
 * T15 (#400) — article-level contract for an approved CMoney (股市爆料同學會) supply.
 *
 * Nothing here fetches, scrapes or enables a connector. It only defines what a licensed
 * supply must contain (article id, author id, original timezone-aware time, content, target
 * symbols) and how duplicates, reposts and identification are decided once such a supply
 * exists. Public preview pages (relative times, 403 originals) can never satisfy it.
 */

export type CmoneyLicensedArticle = {
  articleId: string;
  authorId: string;
  /** Original publication clock with an explicit offset; never a relative or date-only value. */
  publishedAt: string;
  content: string;
  sourceUrl: string | null;
  /** Targets supplied by the licensed feed itself. */
  suppliedSymbols: string[];
  /** Upstream article id when the supply itself marks this row as a share/repost. */
  repostOfArticleId: string | null;
};

export type CmoneyRejectionReason =
  | 'article_id_missing'
  | 'author_id_missing'
  | 'original_time_missing_or_not_absolute'
  | 'content_missing'
  | 'row_not_object';

export type CmoneyRejectedRow = { articleId: string | null; reason: CmoneyRejectionReason };

export type CmoneyParseResult = { articles: CmoneyLicensedArticle[]; rejected: CmoneyRejectedRow[] };

const MAX_BODY_BYTES = 5_000_000;
const MAX_ROWS = 500;
const MAX_CONTENT_CHARS = 20_000;

function compact(value: unknown): string {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

function pick(raw: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') return raw[key];
  return undefined;
}

export function parseLicensedCmoneyArticles(contentType: string, body: string): CmoneyParseResult {
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new Error('cmoney_article_feed_too_large');
  const normalizedType = contentType.split(';')[0].trim().toLowerCase();
  if (normalizedType !== 'application/json' && !normalizedType.endsWith('+json')) {
    throw new Error('cmoney_article_feed_content_type_not_licensed');
  }
  const payload = JSON.parse(body) as unknown;
  const rows: unknown[] = Array.isArray(payload) ? payload
    : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data : [];
  const articles: CmoneyLicensedArticle[] = [];
  const rejected: CmoneyRejectedRow[] = [];
  for (const row of rows.slice(0, MAX_ROWS)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      rejected.push({ articleId: null, reason: 'row_not_object' });
      continue;
    }
    const raw = row as Record<string, unknown>;
    const articleId = compact(pick(raw, 'article_id', 'articleId', 'post_id', 'id'));
    const authorId = compact(pick(raw, 'author_id', 'authorId', 'member_id', 'user_id'));
    const publishedAt = compact(pick(raw, 'published_at', 'publishedAt', 'created_at'));
    const content = String(pick(raw, 'content', 'body', 'text') ?? '').trim();
    if (!articleId) { rejected.push({ articleId: null, reason: 'article_id_missing' }); continue; }
    if (!authorId) { rejected.push({ articleId, reason: 'author_id_missing' }); continue; }
    // Relative ("2 小時前"), date-only or offset-less times never become an original clock.
    if (evidenceInstant(publishedAt) === null) { rejected.push({ articleId, reason: 'original_time_missing_or_not_absolute' }); continue; }
    if (!content) { rejected.push({ articleId, reason: 'content_missing' }); continue; }
    const rawSymbols = pick(raw, 'symbols', 'symbol', 'stock_ids', 'stock_id');
    const suppliedSymbols = [...new Set((Array.isArray(rawSymbols) ? rawSymbols.map(String) : compact(rawSymbols).split(/[|;,\s]+/u))
      .map((value) => value.trim().toUpperCase()).filter((value) => /^\d{4}$/u.test(value)))];
    const sourceUrl = compact(pick(raw, 'url', 'source_url', 'document_url'));
    articles.push({
      articleId,
      authorId,
      publishedAt,
      content: content.slice(0, MAX_CONTENT_CHARS),
      sourceUrl: /^https:\/\//u.test(sourceUrl) ? sourceUrl : null,
      suppliedSymbols,
      repostOfArticleId: compact(pick(raw, 'repost_of', 'repostOf', 'shared_article_id', 'original_article_id')) || null,
    });
  }
  return { articles, rejected };
}

export type CmoneySymbolIdentification =
  | { status: 'identified'; symbols: string[] }
  | { status: 'unresolved'; reason: 'no_supplied_symbol' | 'supplied_symbol_not_in_roster' | 'content_contradicts_supply' };

/**
 * Identification never guesses a code. The licensed supply must name the target, the code must
 * be on the approved roster, and (when the content carries explicit codes) the content must not
 * name a different code only.
 */
export function identifyCmoneyArticleSymbols(
  article: Pick<CmoneyLicensedArticle, 'content' | 'suppliedSymbols'>,
  roster: ReadonlySet<string>,
): CmoneySymbolIdentification {
  if (article.suppliedSymbols.length === 0) return { status: 'unresolved', reason: 'no_supplied_symbol' };
  const inRoster = article.suppliedSymbols.filter((symbol) => roster.has(symbol));
  if (inRoster.length === 0) return { status: 'unresolved', reason: 'supplied_symbol_not_in_roster' };
  const contentCodes = new Set([...article.content.matchAll(/(?<!\d)(\d{4})(?!\d)/gu)].map((match) => match[1]).filter((code) => roster.has(code)));
  if (contentCodes.size > 0 && !inRoster.some((symbol) => contentCodes.has(symbol))) {
    return { status: 'unresolved', reason: 'content_contradicts_supply' };
  }
  return { status: 'identified', symbols: inRoster };
}

const REPOST_MARKER = /^\s*[【\[(（]\s*(?:轉貼|轉錄|轉載|轉發|分享)\s*[】\])）]\s*[:：]?/u;

export function hasCmoneyRepostMarker(content: string): boolean {
  return REPOST_MARKER.test(content.normalize('NFKC'));
}

export function cmoneyContentFingerprint(content: string): string {
  const normalized = content.normalize('NFKC').replace(REPOST_MARKER, '').toLowerCase().replace(/https?:\/\/\S+/gu, '').replace(/[\s\p{P}\p{S}]+/gu, '');
  return createHash('sha256').update(normalized).digest('hex');
}

const UNRESOLVED_UPSTREAM = 'unresolved-upstream';

export type CmoneyArticleClassification = 'original' | 'duplicate_article' | 'repost';

export type CmoneyClassifiedArticle = {
  article: CmoneyLicensedArticle;
  classification: CmoneyArticleClassification;
  /** Article whose id/time governs this row (itself for originals). */
  originalArticleId: string;
  /** Original clock; reposts and duplicates inherit it and never refresh it. */
  originalPublishedAt: string;
  contentSha256: string;
};

/**
 * - same article id seen again (URL re-appearance, re-fetch) => duplicate_article, counted once;
 * - supply-marked repost, or identical normalized content from a different author that was
 *   published earlier by someone else => repost, which keeps the upstream original's clock;
 * - everything else => original.
 */
export function classifyCmoneyArticles(articles: readonly CmoneyLicensedArticle[]): CmoneyClassifiedArticle[] {
  const ordered = articles
    .map((article, index) => ({ article, index }))
    .sort((a, b) => compareEvidenceClocks(a.article.publishedAt, b.article.publishedAt) || a.index - b.index)
    .map(({ article }) => article);
  const byId = new Map<string, CmoneyClassifiedArticle>();
  const byContent = new Map<string, CmoneyClassifiedArticle>();
  const result: CmoneyClassifiedArticle[] = [];
  for (const article of ordered) {
    const contentSha256 = cmoneyContentFingerprint(article.content);
    const seen = byId.get(article.articleId);
    if (seen) {
      result.push({ article, classification: 'duplicate_article', originalArticleId: seen.originalArticleId, originalPublishedAt: seen.originalPublishedAt, contentSha256 });
      continue;
    }
    const declared = article.repostOfArticleId ? byId.get(article.repostOfArticleId) : undefined;
    const sameContent = byContent.get(contentSha256);
    const upstream = declared ?? (sameContent && sameContent.article.authorId !== article.authorId ? sameContent : undefined);
    let classified: CmoneyClassifiedArticle;
    if (upstream) {
      classified = { article, classification: 'repost', originalArticleId: upstream.originalArticleId, originalPublishedAt: upstream.originalPublishedAt, contentSha256 };
    } else if (article.repostOfArticleId || hasCmoneyRepostMarker(article.content)) {
      // Declared/marked repost whose upstream is not in the supply: not an original, and no clock to inherit.
      classified = { article, classification: 'repost', originalArticleId: article.repostOfArticleId ?? UNRESOLVED_UPSTREAM, originalPublishedAt: article.publishedAt, contentSha256 };
    } else {
      classified = { article, classification: 'original', originalArticleId: article.articleId, originalPublishedAt: article.publishedAt, contentSha256 };
    }
    byId.set(article.articleId, classified);
    if (!byContent.has(contentSha256)) byContent.set(contentSha256, classified);
    result.push(classified);
  }
  return result;
}

export type CmoneyUnresolvedUpstream = { articleId: string; upstreamArticleId: string };

export type CmoneySymbolIndependence = {
  symbol: string;
  /** Distinct original authors; multiple posts by one author count once. */
  independentAuthorCount: number;
  originalArticleCount: number;
  repostCount: number;
  duplicateArticleCount: number;
  firstOriginalPublishedAt: string | null;
  /** Reposts whose upstream is outside the supply: coverage gap, never promoted to originals. */
  unresolvedUpstream: CmoneyUnresolvedUpstream[];
};

export function summarizeCmoneyIndependence(
  articles: readonly CmoneyLicensedArticle[],
  symbol: string,
  roster: ReadonlySet<string>,
): CmoneySymbolIndependence {
  const classified = classifyCmoneyArticles(articles).filter((row) => {
    const identification = identifyCmoneyArticleSymbols(row.article, roster);
    return identification.status === 'identified' && identification.symbols.includes(symbol);
  });
  const knownIds = new Set(articles.map((article) => article.articleId));
  const originals = classified.filter((row) => row.classification === 'original');
  const authors = new Set(originals.map((row) => row.article.authorId));
  const firstOriginal = originals
    .map((row) => row.originalPublishedAt)
    .sort((a, b) => compareEvidenceClocks(a, b))[0] ?? null;
  return {
    symbol,
    independentAuthorCount: authors.size,
    originalArticleCount: originals.length,
    repostCount: classified.filter((row) => row.classification === 'repost').length,
    duplicateArticleCount: classified.filter((row) => row.classification === 'duplicate_article').length,
    firstOriginalPublishedAt: firstOriginal,
    unresolvedUpstream: classified
      .filter((row) => row.classification === 'repost' && !knownIds.has(row.originalArticleId))
      .map((row) => ({ articleId: row.article.articleId, upstreamArticleId: row.originalArticleId })),
  };
}

/**
 * Evidence projection: no article body or author id leaves this function; only hashes, the
 * original clock and classification. Stays discovery-ineligible until an independently reviewed
 * original-content rights scope exists (same boundary as PTT).
 */
export function projectCmoneyArticleEvidence(row: CmoneyClassifiedArticle, symbols: readonly string[]) {
  return {
    platform: 'bulltalk' as const,
    documentUrl: row.article.sourceUrl,
    contentText: '',
    contentSemantics: 'metadata_only' as const,
    publishedAt: row.originalPublishedAt,
    symbols: [...symbols],
    metadata: {
      connector: 'cmoney_article_supply',
      retention_mode: 'metadata_link_only',
      candidate_discovery_eligible: false,
      article_id: row.article.articleId,
      author_sha256: createHash('sha256').update(`cmoney-author:${row.article.authorId}`).digest('hex'),
      content_sha256: row.contentSha256,
      classification: row.classification,
      original_article_id: row.originalArticleId,
    },
  };
}

export function cmoneyArticleSupplyReadiness(environment: Record<string, string | undefined> = process.env): {
  ready: boolean;
  reason: string | null;
} {
  if (environment.CMONEY_ARTICLE_SUPPLY_LICENSED !== 'true') return { ready: false, reason: 'cmoney_article_license_missing' };
  if (!compact(environment.CMONEY_ARTICLE_LICENSE_SCOPE_REF)) return { ready: false, reason: 'cmoney_article_license_scope_ref_missing' };
  if (!/^[0-9a-f]{64}$/u.test(compact(environment.CMONEY_ARTICLE_REAL_SAMPLE_SHA256).toLowerCase())) return { ready: false, reason: 'cmoney_article_real_sample_sha256_missing' };
  const feedUrl = compact(environment.CMONEY_ARTICLE_FEED_URL);
  if (!feedUrl) return { ready: false, reason: 'cmoney_article_feed_missing' };
  try {
    if (new URL(feedUrl).protocol !== 'https:') throw new Error('not_https');
  } catch {
    return { ready: false, reason: 'cmoney_article_feed_requires_https' };
  }
  return { ready: true, reason: null };
}
