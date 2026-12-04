/**
 * T13 麻紗宅在家 source adapter.
 *
 * Pure and bounded: no network, login, subscription or credential access. It
 * evaluates one operator/creator-supplied observation of an actual Masa item
 * (public Threads post, CMoney note excerpt or an authorised member body) and
 * returns (a) a public projection that carries only link, original clock and a
 * hash-bound locator, and (b) a private projection that additionally carries a
 * bounded original-text excerpt. Member bodies never reach the public view.
 *
 * Nothing here establishes acquisition rights: App lists and automated member
 * collection stay rejected until an authorised supply exists (see #398).
 */
import { createHash } from 'node:crypto';
import { evidenceInstant } from './evidence-clock.ts';
import { classifySourceStance } from '../source-content-semantics.ts';

export const MASA_SOURCE_VERSION = 'masa-source-v1' as const;
export const MASA_THREADS_HANDLE = 'masaathome' as const;
export const MASA_CMONEY_AUTHOR_ID = '3571' as const;
export const MASA_FRESHNESS_DAYS = 30;
const MAX_BODY_BYTES = 16384;
const MAX_BATCH = 50;
const EXCERPT_BEFORE = 40;
const EXCERPT_AFTER = 80;
const FRESHNESS_MICROS = BigInt(MASA_FRESHNESS_DAYS) * BigInt(86400) * BigInt(1000000);

export type MasaChannel = 'threads_post' | 'cmoney_note' | 'cmoney_app_list';
export type MasaVisibility = 'public' | 'member';
export type MasaCompleteness = 'full' | 'excerpt';

export type MasaObservation = {
  channel: MasaChannel;
  url: string;
  /** Threads handle (without @) or CMoney author index id. */
  authorId: string;
  /** Original publication clock shown by the platform. */
  publishedAt: string;
  /** Later edit clock; never refreshes the original event time. */
  updatedAt?: string;
  observedAt: string;
  visibility: MasaVisibility;
  completeness: MasaCompleteness;
  bodyText: string;
  /** Same-author earlier post this item quotes, if any. */
  quotedRootUrl?: string;
  /** Required for member bodies: explicit owner rights attestation. */
  memberRightsAttested?: boolean;
};

export type MasaContext = {
  cutoff: string;
  validSymbols: ReadonlySet<string>;
  stockNamesBySymbol: ReadonlyMap<string, string>;
};

export type MasaSymbolBasis = 'code_and_official_name' | 'official_name';
export type MasaStance = 'endorsement' | 'negative' | 'neutral';
export type MasaClueStatus = 'candidate' | 'watch_only_negative' | 'mention_without_direction';

export type MasaClue = {
  symbol: string;
  basis: MasaSymbolBasis;
  stance: MasaStance;
  status: MasaClueStatus;
  /** True when the sentence is about index/futures/spot flows. */
  indexOrFuturesContext: boolean;
  /** Stock-level institutional or same-day research facts may not be derived. */
  stockLevelFactAllowed: boolean;
  locator: { startCodePoint: number; endCodePoint: number; bodySha256: string };
  excerpt: string;
};

export type MasaRejection =
  | 'masa_channel_unsupported'
  | 'masa_app_list_no_authorized_supply'
  | 'masa_url_invalid'
  | 'masa_author_mismatch'
  | 'masa_clock_invalid'
  | 'masa_body_invalid'
  | 'masa_member_rights_unattested'
  | 'masa_member_scope_mismatch'
  | 'masa_source_stale'
  | 'masa_quote_root_invalid'
  | 'masa_quoted_root_unobserved'
  | 'masa_duplicate_of_observed_root'
  | 'masa_duplicate_content'
  | 'masa_no_symbol_bound_to_official_name';

export type MasaEvaluation = {
  version: typeof MASA_SOURCE_VERSION;
  url: string;
  channel: MasaChannel;
  visibility: MasaVisibility;
  completeness: MasaCompleteness;
  publishedAt: string | null;
  status: 'accepted' | 'rejected';
  reason: MasaRejection | null;
  contentSha256: string | null;
  clues: MasaClue[];
  /** Candidate-time proofs the source cannot give, always listed. */
  gaps: string[];
};

export type MasaPublicView = {
  version: typeof MASA_SOURCE_VERSION;
  sourceUrl: string;
  publishedAt: string;
  completeness: MasaCompleteness;
  clues: Array<Pick<MasaClue, 'symbol' | 'basis' | 'stance' | 'status' | 'stockLevelFactAllowed' | 'locator'>>;
  gaps: string[];
};
export type MasaPrivateView = Omit<MasaPublicView, 'clues'> & {
  visibility: MasaVisibility;
  clues: MasaClue[];
};

/** Same-symbol official short name only: no aliases, suffix removal or fuzzy match. */
function officialName(value: string): string | null {
  if (typeof value !== 'string' || value.length > 128) return null;
  const name = value.normalize('NFKC').replace(/\s+/gu, '');
  return name && /\p{L}/u.test(name) ? name : null;
}
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const INDEX_OR_FUTURES = /期貨|現貨|台指|那斯達克|納斯達克|NQ|選擇權|大盤|指數|加權|費半|S&P|道瓊/iu;
const NEGATED_ENDORSEMENT = /(?:不|未|沒(?:有)?)\s*(?:建議\s*)?(?:看好|看多|買進|加碼|推薦)/u;
const SENTENCE_BREAK = /[。！？!?\n]/u;

function canonicalBody(value: string): string {
  return value.normalize('NFC').replace(/\r\n?|[\u2028\u2029]/gu, '\n').trim();
}

/** Strict, query-free identity. Returns the canonical URL and a root key. */
export function canonicalMasaUrl(channel: MasaChannel, value: unknown): { url: string; id: string } | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./u, '');
  if (channel === 'threads_post') {
    const match = /^\/@masaathome\/post\/([A-Za-z0-9_-]{6,24})\/?$/u.exec(url.pathname);
    if (!['threads.com', 'threads.net'].includes(host) || url.search || !match) return null;
    return { url: `https://www.threads.com/@${MASA_THREADS_HANDLE}/post/${match[1]}`, id: `threads:${match[1]}` };
  }
  if (channel === 'cmoney_note') {
    const nid = url.searchParams.get('nid');
    if (host !== 'cmoney.tw' || url.pathname.toLowerCase() !== '/notes/note-detail.aspx'
      || [...url.searchParams.keys()].join() !== 'nid' || !nid || !/^[1-9]\d{3,9}$/u.test(nid)) return null;
    return { url: `https://www.cmoney.tw/notes/note-detail.aspx?nid=${nid}`, id: `cmoney:${nid}` };
  }
  return null;
}

type Mention = { symbol: string; basis: MasaSymbolBasis; start: number; end: number };

function findMentions(chars: string[], body: string, context: MasaContext): Mention[] {
  // Index by UTF-16 offset first, then convert to code-point offsets.
  const cpIndex = new Map<number, number>();
  let utf16 = 0;
  chars.forEach((char, index) => { cpIndex.set(utf16, index); utf16 += char.length; });
  cpIndex.set(utf16, chars.length);
  const mentions: Mention[] = [];
  const seen = new Set<string>();
  for (const [symbol, official] of context.stockNamesBySymbol) {
    if (!context.validSymbols.has(symbol) || !/^[1-9]\d{3}$/u.test(symbol)) continue;
    const name = officialName(official);
    if (!name || Array.from(name).length < 2) continue;
    // Only an exact same-symbol official name is an identity. A bare four-digit
    // number (for example a chart label) is never a stock code on its own.
    let from = 0;
    for (;;) {
      const at = body.indexOf(name, from);
      if (at < 0) break;
      from = at + name.length;
      const start = cpIndex.get(at), end = cpIndex.get(at + name.length);
      if (start === undefined || end === undefined || seen.has(symbol)) continue;
      const near = body.slice(Math.max(0, at - 12), at + name.length + 12);
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const adjacent = new RegExp(`(?:${symbol}\\s*[()（）:：]?\\s*${escaped}|${escaped}\\s*[()（）:：]?\\s*${symbol})`, 'u').test(near);
      seen.add(symbol);
      mentions.push({ symbol, basis: adjacent ? 'code_and_official_name' : 'official_name', start, end });
    }
  }
  return mentions.sort((a, b) => a.start - b.start);
}

function sentenceAround(chars: string[], start: number, end: number): string {
  let from = start, to = end;
  while (from > 0 && !SENTENCE_BREAK.test(chars[from - 1])) from--;
  while (to < chars.length && !SENTENCE_BREAK.test(chars[to])) to++;
  return chars.slice(from, to).join('');
}

function rejected(observation: Partial<MasaObservation>, reason: MasaRejection, extra: Partial<MasaEvaluation> = {}): MasaEvaluation {
  return {
    version: MASA_SOURCE_VERSION,
    url: typeof observation.url === 'string' ? observation.url.slice(0, 512) : '',
    channel: observation.channel as MasaChannel,
    visibility: observation.visibility === 'member' ? 'member' : 'public',
    completeness: observation.completeness === 'full' ? 'full' : 'excerpt',
    publishedAt: null, status: 'rejected', reason, contentSha256: null, clues: [],
    gaps: ['automated_acquisition_not_enabled'], ...extra,
  };
}

/** Evaluate one supplied observation. Throws nothing for source-shaped input. */
export function evaluateMasaObservation(
  input: MasaObservation | null | undefined,
  context: MasaContext,
  observedRoots: ReadonlySet<string> = new Set(),
): MasaEvaluation {
  const observation: Partial<MasaObservation> = input ?? {};
  if (observation.channel === 'cmoney_app_list') return rejected(observation, 'masa_app_list_no_authorized_supply');
  if (observation.channel !== 'threads_post' && observation.channel !== 'cmoney_note') {
    return rejected(observation, 'masa_channel_unsupported');
  }
  const identity = canonicalMasaUrl(observation.channel, observation.url);
  if (!identity) return rejected(observation, 'masa_url_invalid');
  const author = String(observation.authorId ?? '').replace(/^@/u, '').toLowerCase();
  const authorOk = observation.channel === 'threads_post' ? author === MASA_THREADS_HANDLE : author === MASA_CMONEY_AUTHOR_ID;
  if (!authorOk) return rejected({ ...observation, url: identity.url }, 'masa_author_mismatch');
  const base = { ...observation, url: identity.url };
  if (observation.visibility !== 'public' && observation.visibility !== 'member') return rejected(base, 'masa_member_scope_mismatch');
  if (observation.completeness !== 'full' && observation.completeness !== 'excerpt') return rejected(base, 'masa_body_invalid');
  // A Threads post is a public item; CMoney notes may be a public excerpt or a
  // member body. A member body must never be claimed as a complete public text.
  if (observation.channel === 'threads_post' && observation.visibility !== 'public') {
    return rejected(base, 'masa_member_scope_mismatch');
  }
  if (observation.visibility === 'member' && observation.memberRightsAttested !== true) {
    return rejected(base, 'masa_member_rights_unattested');
  }
  if (observation.visibility === 'public' && observation.completeness === 'full' && observation.channel === 'cmoney_note') {
    return rejected(base, 'masa_member_scope_mismatch');
  }

  const published = evidenceInstant(observation.publishedAt), observed = evidenceInstant(observation.observedAt), cutoff = evidenceInstant(context.cutoff);
  const updated = observation.updatedAt === undefined ? null : evidenceInstant(observation.updatedAt);
  if (published === null || observed === null || cutoff === null || published > observed || observed > cutoff
    || (observation.updatedAt !== undefined && (updated === null || updated < published || updated > observed))) {
    return rejected(base, 'masa_clock_invalid');
  }
  const publishedAt = observation.publishedAt as string;
  if (typeof observation.bodyText !== 'string' || !observation.bodyText.trim() || Buffer.byteLength(observation.bodyText) > MAX_BODY_BYTES) {
    return rejected(base, 'masa_body_invalid', { publishedAt });
  }

  let quotedRoot: string | null = null;
  if (observation.quotedRootUrl !== undefined) {
    const quoted = canonicalMasaUrl(observation.channel, observation.quotedRootUrl);
    // Only the same author's earlier post of the same channel is a root.
    if (!quoted || quoted.id === identity.id) return rejected(base, 'masa_quote_root_invalid', { publishedAt });
    quotedRoot = quoted.id;
    // The caption's own clock is not the quoted event clock; without the root
    // observed in the same batch its event time is unknown, so it is not used.
    if (!observedRoots.has(quotedRoot)) return rejected(base, 'masa_quoted_root_unobserved', { publishedAt });
    return rejected(base, 'masa_duplicate_of_observed_root', { publishedAt });
  }

  // Freshness is judged on the original publication clock, never an edit.
  if (cutoff - published > FRESHNESS_MICROS) {
    return rejected(base, 'masa_source_stale', { publishedAt, gaps: ['older_than_30_day_candidate_window', 'automated_acquisition_not_enabled'] });
  }

  const body = canonicalBody(observation.bodyText);
  const contentSha256 = sha256(body);
  const chars = Array.from(body);
  const mentions = findMentions(chars, body, context);
  if (!mentions.length) {
    return rejected(base, 'masa_no_symbol_bound_to_official_name', { publishedAt, contentSha256 });
  }
  const clues: MasaClue[] = mentions.map(mention => {
    const sentence = sentenceAround(chars, mention.start, mention.end);
    const classified = classifySourceStance(sentence);
    const stance = classified === 'endorsement' && NEGATED_ENDORSEMENT.test(sentence) ? 'neutral' : classified;
    const indexOrFuturesContext = INDEX_OR_FUTURES.test(sentence);
    const from = Math.max(0, mention.start - EXCERPT_BEFORE), to = Math.min(chars.length, mention.end + EXCERPT_AFTER);
    return {
      symbol: mention.symbol, basis: mention.basis, stance,
      status: stance === 'endorsement' ? 'candidate' : stance === 'negative' ? 'watch_only_negative' : 'mention_without_direction',
      indexOrFuturesContext, stockLevelFactAllowed: !indexOrFuturesContext,
      locator: { startCodePoint: mention.start, endCodePoint: mention.end, bodySha256: contentSha256 },
      excerpt: chars.slice(from, to).join(''),
    };
  });
  const gaps = [
    'automated_acquisition_not_enabled',
    'direction_from_keyword_classifier_not_author_attested',
    ...(observation.completeness === 'excerpt' ? ['visible_excerpt_not_full_article'] : []),
    ...(observation.visibility === 'member' ? ['member_body_private_scope_only'] : []),
    ...(clues.some(clue => clue.indexOrFuturesContext) ? ['index_or_futures_statement_not_stock_level_fact'] : []),
    ...(updated !== null && updated > published ? ['edited_after_publication_original_clock_retained'] : []),
  ];
  return {
    version: MASA_SOURCE_VERSION, url: identity.url, channel: observation.channel, visibility: observation.visibility,
    completeness: observation.completeness, publishedAt, status: 'accepted', reason: null, contentSha256, clues, gaps,
  };
}

/** Evaluate a bounded batch: same-author quote captions are folded into their
 * observed root and identical bodies are counted once. */
export function evaluateMasaBatch(
  inputs: readonly (MasaObservation | null | undefined)[],
  context: MasaContext,
): MasaEvaluation[] {
  if (!Array.isArray(inputs) || inputs.length > MAX_BATCH) throw Error('masa_batch_bound');
  const roots = new Set<string>();
  for (const item of inputs) {
    if (!item || item.quotedRootUrl) continue;
    const identity = canonicalMasaUrl(item.channel, item.url);
    if (identity) roots.add(identity.id);
  }
  const evaluations = Array.from(inputs, item => evaluateMasaObservation(item, context, roots));
  const preferredByContent = new Map<string, MasaEvaluation>();
  for (const result of evaluations) {
    if (result.status !== 'accepted' || !result.contentSha256) continue;
    const preferred = preferredByContent.get(result.contentSha256);
    // A member copy must not remove independently usable public evidence.
    if (!preferred || (preferred.visibility === 'member' && result.visibility === 'public')) {
      preferredByContent.set(result.contentSha256, result);
    }
  }
  return evaluations.map(result =>
    result.status === 'accepted' && result.contentSha256 && preferredByContent.get(result.contentSha256) !== result
      ? { ...result, status: 'rejected', reason: 'masa_duplicate_content', clues: [] }
      : result);
}

/** Public surface: public-visibility items only; link, clock and locator, no text. */
export function projectMasaPublic(evaluations: readonly MasaEvaluation[]): MasaPublicView[] {
  return evaluations.filter(item => item.status === 'accepted' && item.visibility === 'public' && item.publishedAt)
    .map(item => ({
      version: MASA_SOURCE_VERSION, sourceUrl: item.url, publishedAt: item.publishedAt!, completeness: item.completeness,
      clues: item.clues.map(({ symbol, basis, stance, status, stockLevelFactAllowed, locator }) => (
        { symbol, basis, stance, status, stockLevelFactAllowed, locator })),
      gaps: item.gaps,
    }));
}

/** Private owner surface: candidates with bounded original-text excerpts. */
export function projectMasaPrivate(evaluations: readonly MasaEvaluation[]): MasaPrivateView[] {
  return evaluations.filter(item => item.status === 'accepted' && item.publishedAt)
    .map(item => ({
      version: MASA_SOURCE_VERSION, sourceUrl: item.url, publishedAt: item.publishedAt!, completeness: item.completeness,
      visibility: item.visibility, clues: item.clues, gaps: item.gaps,
    }));
}
