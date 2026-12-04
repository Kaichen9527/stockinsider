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
  | 'content_too_large'
  | 'repost_id_invalid'
  | 'row_not_object';

export type CmoneyRejectedRow = { articleId: string | null; reason: CmoneyRejectionReason };

export type CmoneyParseResult = { articles: CmoneyLicensedArticle[]; rejected: CmoneyRejectedRow[] };

const MAX_BODY_BYTES = 5_000_000;
const MAX_ROWS = 500;
const MAX_CONTENT_CHARS = 20_000;

function compact(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function identifier(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : typeof value === 'string' ? value.trim() : '';
}

function credentialFreeHttpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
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
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch {
    throw new Error('cmoney_article_feed_invalid_json');
  }
  const rows = Array.isArray(payload) ? payload : (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error('cmoney_article_feed_shape_invalid');
  if (rows.length > MAX_ROWS) throw new Error('cmoney_article_feed_too_many_rows');
  const articles: CmoneyLicensedArticle[] = [];
  const rejected: CmoneyRejectedRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      rejected.push({ articleId: null, reason: 'row_not_object' });
      continue;
    }
    const raw = row as Record<string, unknown>;
    const articleId = identifier(pick(raw, 'article_id', 'articleId', 'post_id', 'id'));
    const authorId = identifier(pick(raw, 'author_id', 'authorId', 'member_id', 'user_id'));
    const publishedAt = compact(pick(raw, 'published_at', 'publishedAt', 'created_at'));
    const bodyText = pick(raw, 'content', 'body', 'text');
    const content = typeof bodyText === 'string' ? bodyText.trim() : '';
    if (!articleId) { rejected.push({ articleId: null, reason: 'article_id_missing' }); continue; }
    if (!authorId) { rejected.push({ articleId, reason: 'author_id_missing' }); continue; }
    // Relative ("2 小時前"), date-only or offset-less times never become an original clock.
    if (evidenceInstant(publishedAt) === null) { rejected.push({ articleId, reason: 'original_time_missing_or_not_absolute' }); continue; }
    if (!content) { rejected.push({ articleId, reason: 'content_missing' }); continue; }
    if (content.length > MAX_CONTENT_CHARS) { rejected.push({ articleId, reason: 'content_too_large' }); continue; }
    const rawRepostId = pick(raw, 'repost_of', 'repostOf', 'shared_article_id', 'original_article_id');
    const repostOfArticleId = identifier(rawRepostId);
    if (rawRepostId !== undefined && !repostOfArticleId) { rejected.push({ articleId, reason: 'repost_id_invalid' }); continue; }
    const rawSymbols = pick(raw, 'symbols', 'symbol', 'stock_ids', 'stock_id');
    const suppliedSymbols = [...new Set((Array.isArray(rawSymbols) ? rawSymbols.map(identifier) : identifier(rawSymbols).split(/[|;,\s]+/u))
      .map((value) => value.trim().toUpperCase()).filter((value) => /^\d{4}$/u.test(value)))];
    const sourceUrl = compact(pick(raw, 'url', 'source_url', 'document_url'));
    articles.push({
      articleId,
      authorId,
      publishedAt,
      content,
      sourceUrl: credentialFreeHttpsUrl(sourceUrl)?.href ?? null,
      suppliedSymbols,
      repostOfArticleId: repostOfArticleId || null,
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

const EMPTY_FINGERPRINT = cmoneyContentFingerprint('');
const UNRESOLVED_UPSTREAM = 'unresolved-upstream';

export type CmoneyArticleClassification = 'original' | 'duplicate_article' | 'repost';

export type CmoneyClassifiedArticle = {
  article: CmoneyLicensedArticle;
  classification: CmoneyArticleClassification;
  /** Article whose id/time governs this row (itself for originals). */
  originalArticleId: string;
  /** Null when no consistent upstream original can be established. */
  originalPublishedAt: string | null;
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
  const originalsByContent = new Map<string, CmoneyClassifiedArticle[]>();
  const result: CmoneyClassifiedArticle[] = [];
  for (const article of ordered) {
    const contentSha256 = cmoneyContentFingerprint(article.content);
    const seen = byId.get(article.articleId);
    if (seen) {
      result.push({ article, classification: 'duplicate_article', originalArticleId: seen.originalArticleId, originalPublishedAt: seen.originalPublishedAt, contentSha256 });
      continue;
    }
    const marked = hasCmoneyRepostMarker(article.content);
    const originals = originalsByContent.get(contentSha256) ?? [];
    const earlierOriginal = originals.find((original) =>
      compareEvidenceClocks(original.article.publishedAt, article.publishedAt) < 0
      && (marked || original.article.authorId !== article.authorId),
    );
    let classified: CmoneyClassifiedArticle;
    if (article.repostOfArticleId) {
      classified = { article, classification: 'repost', originalArticleId: article.repostOfArticleId, originalPublishedAt: null, contentSha256 };
    } else if (earlierOriginal || marked) {
      classified = {
        article, classification: 'repost', contentSha256,
        originalArticleId: earlierOriginal?.originalArticleId ?? UNRESOLVED_UPSTREAM,
        originalPublishedAt: earlierOriginal?.originalPublishedAt ?? null,
      };
    } else {
      classified = { article, classification: 'original', originalArticleId: article.articleId, originalPublishedAt: article.publishedAt, contentSha256 };
      // Two distinct authors suffice to find the earliest original by a different author.
      if (contentSha256 !== EMPTY_FINGERPRINT && originals.length < 2
        && !originals.some((original) => original.article.authorId === article.authorId)) {
        originals.push(classified);
        originalsByContent.set(contentSha256, originals);
      }
    }
    byId.set(article.articleId, classified);
    result.push(classified);
  }

  // Resolve explicit links after indexing so equal publication times work in either delivery order.
  // Each link must point backwards or to the same instant, and the chain must end in a known original.
  for (const row of byId.values()) {
    if (!row.article.repostOfArticleId) continue;
    const visited = new Set([row.article.articleId]);
    let current = row;
    while (current.article.repostOfArticleId) {
      const next = byId.get(current.article.repostOfArticleId);
      if (!next || visited.has(next.article.articleId)
        || compareEvidenceClocks(next.article.publishedAt, current.article.publishedAt) > 0) break;
      visited.add(next.article.articleId);
      current = next;
    }
    if (current.originalPublishedAt !== null) {
      row.originalArticleId = current.originalArticleId;
      row.originalPublishedAt = current.originalPublishedAt;
    }
  }

  return result.map((row) => {
    if (row.classification !== 'duplicate_article') return row;
    const canonical = byId.get(row.article.articleId)!;
    return { ...row, originalArticleId: canonical.originalArticleId, originalPublishedAt: canonical.originalPublishedAt };
  });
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
  const originals = classified.filter((row) => row.classification === 'original');
  const authors = new Set(originals.map((row) => row.article.authorId));
  const firstOriginal = originals
    .map((row) => row.article.publishedAt)
    .sort((a, b) => compareEvidenceClocks(a, b))[0] ?? null;
  return {
    symbol,
    independentAuthorCount: authors.size,
    originalArticleCount: originals.length,
    repostCount: classified.filter((row) => row.classification === 'repost').length,
    duplicateArticleCount: classified.filter((row) => row.classification === 'duplicate_article').length,
    firstOriginalPublishedAt: firstOriginal,
    unresolvedUpstream: classified
      .filter((row) => row.classification === 'repost' && row.originalPublishedAt === null)
      .map((row) => ({ articleId: row.article.articleId, upstreamArticleId: row.originalArticleId })),
  };
}

/**
 * Evidence projection: no article body or author id leaves this function; only hashes, the
 * original clock and classification. Stays discovery-ineligible until an independently reviewed
 * original-content rights scope exists (same boundary as PTT).
 */
export function projectCmoneyArticleEvidence(row: CmoneyClassifiedArticle, symbols: readonly string[]) {
  const url = credentialFreeHttpsUrl(row.article.sourceUrl ?? '');
  if (url) {
    url.search = '';
    url.hash = '';
  }
  return {
    platform: 'bulltalk' as const,
    documentUrl: url?.href ?? null,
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
  if (!credentialFreeHttpsUrl(feedUrl)) return { ready: false, reason: 'cmoney_article_feed_requires_https' };
  return { ready: true, reason: null };
}
