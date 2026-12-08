/**
 * 定錨 (InvestAnchors) member pages: pure HTML -> data parsers.
 *
 * Article pages live at `/user/vip_contents/<digits>`. The 2026-09-06 method
 * audit found bodies made of plain blocks and bold markers (no semantic headings
 * or tables), so the body is taken from the first known content container and
 * flattened to lines. Selectors are deliberately generic; STOCK-508 confirms
 * them against one real logged-in article. Tests use synthetic pages only.
 */

export const INVESTANCHORS_ORIGIN = 'https://investanchors.com';
/** Member article catalog (newest first). */
export const INVESTANCHORS_CATALOG_URL = `${INVESTANCHORS_ORIGIN}/user/vip_contents`;
export const INVESTANCHORS_LOGIN_URL = `${INVESTANCHORS_ORIGIN}/`;

const ARTICLE_PATH = /^\/user\/vip_contents\/([1-9]\d{5,23})\/?$/u;
const INVESTANCHORS_HOST = /^(?:www\.)?investanchors\.com$/u;

/** One page load as seen by the browser (after redirects). */
export interface PageLoad {
  requestedUrl: string;
  finalUrl: string;
  /** Main-document HTTP status; `null` when the browser gave none. */
  status: number | null;
  html: string;
}

export interface CatalogEntry {
  id: string;
  url: string;
  title: string;
  /** Date shown next to the link, when present. */
  listedDate: string | null;
}

export interface CatalogPage {
  entries: CatalogEntry[];
  nextUrl: string | null;
}

export interface ParsedArticle {
  id: string;
  url: string;
  title: string;
  /** `YYYY-MM-DD`; `null` when the page shows no readable date. */
  publishedDate: string | null;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, entity: string) => {
    if (entity[0] !== '#') return ENTITIES[entity.toLowerCase()] ?? whole;
    const code = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const BLOCK_TAGS = 'p|div|li|ul|ol|h[1-6]|section|article|blockquote|tr|table|header|footer|pre|hr';

/** Block-aware HTML -> text: one line per block, inline markup dropped, blank runs collapsed. */
export function htmlToLines(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/gu, '')
      .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/giu, '')
      .replace(/<br\s*\/?>/giu, '\n')
      .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'giu'), '\n')
      .replace(/<[^>]*>/gu, ''),
  )
    .split('\n')
    .map((line) => line.replace(/[ \t 　]+/gu, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** Inner HTML of the element whose opening tag starts at `from`, honouring nesting of the same tag. */
function elementContent(html: string, from: number, tag: string): string {
  const open = html.indexOf('>', from) + 1;
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'giu');
  tags.lastIndex = open;
  let depth = 1;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    if (!match[1] && match[0].endsWith('/>')) continue;
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(open, match.index);
  }
  return html.slice(open);
}

function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'iu').exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '') : null;
}

/** Content containers tried in order (class or id contains the hint). */
const BODY_HINTS = ['vip_content', 'vip-content', 'article-content', 'article_content', 'post-content', 'content-body', 'ql-editor', 'markdown-body'];
const CHROME = /<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1\s*>/giu;

function findBody(html: string): string | null {
  for (const hint of BODY_HINTS) {
    const opening = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\b(?:class|id)\\s*=\\s*["'][^"']*${hint}[^"']*["'][^>]*>`, 'iu').exec(html);
    if (opening) return elementContent(html, opening.index, opening[1]);
  }
  for (const tag of ['article', 'main']) {
    const opening = new RegExp(`<${tag}\\b[^>]*>`, 'iu').exec(html);
    if (opening) return elementContent(html, opening.index, tag).replace(CHROME, '');
  }
  const body = /<body\b[^>]*>/iu.exec(html);
  return body ? elementContent(html, body.index, 'body').replace(CHROME, '') : null;
}

function pad(value: string | number): string {
  return String(value).padStart(2, '0');
}

/** First `YYYY-MM-DD` / `YYYY/MM/DD` / `YYYY.MM.DD` / `YYYY年M月D日` in `text`, validated. */
export function findDate(text: string): string | null {
  for (const match of text.matchAll(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/gu)) {
    const iso = `${match[1]}-${pad(match[2])}-${pad(match[3])}`;
    const parsed = new Date(`${iso}T00:00:00Z`);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso) return iso;
  }
  return null;
}

/** An ISO instant -> Taipei calendar date; a bare date is returned unchanged. */
function dateOfInstant(value: string): string | null {
  const bare = findDate(value);
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value.trim())) return bare;
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return bare;
  return new Date(instant + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** Canonical article URL and id, or `null` when `href` is not a 定錨 member article. */
export function articleRef(href: string, base: string = INVESTANCHORS_ORIGIN): { id: string; url: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(href, base);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !INVESTANCHORS_HOST.test(parsed.hostname)) return null;
  const id = ARTICLE_PATH.exec(parsed.pathname)?.[1];
  return id ? { id, url: `${INVESTANCHORS_ORIGIN}/user/vip_contents/${id}` } : null;
}

/** Only https pages on the 定錨 host are ever opened. */
export function isInvestanchorsUrl(href: string): boolean {
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'https:' && INVESTANCHORS_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function parseCatalogPage(html: string, pageUrl: string): CatalogPage {
  const entries = new Map<string, CatalogEntry>();
  let nextUrl: string | null = null;
  for (const match of html.matchAll(/<a\b[^>]*>/giu)) {
    const tag = match[0];
    const href = attr(tag, 'href');
    if (!href) continue;
    const inner = elementContent(html, match.index, 'a');
    const label = htmlToLines(inner).replace(/\n/gu, ' ');
    const rel = attr(tag, 'rel') ?? '';
    if (!nextUrl && (/\bnext\b/iu.test(rel) || /^(?:下一頁|下頁|Next|›|»|>)$/iu.test(label))) {
      try {
        const candidate = new URL(href, pageUrl).toString();
        if (isInvestanchorsUrl(candidate) && candidate !== pageUrl) nextUrl = candidate;
      } catch {
        /* not a link */
      }
      continue;
    }
    const ref = articleRef(href, pageUrl);
    if (!ref) continue;
    // The listing row: the link plus whatever follows it up to the next link.
    const end = html.indexOf('<a', match.index + tag.length + inner.length);
    const row = htmlToLines(html.slice(match.index, end === -1 ? undefined : Math.min(end, match.index + 1_500)));
    const existing = entries.get(ref.id);
    const title = existing?.title || label;
    entries.set(ref.id, { ...ref, title, listedDate: existing?.listedDate ?? findDate(row) });
  }
  return { entries: [...entries.values()], nextUrl };
}

function metaContent(html: string, key: string): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/giu)) {
    const name = attr(match[0], 'property') ?? attr(match[0], 'name') ?? attr(match[0], 'itemprop');
    if (name?.toLowerCase() === key) return attr(match[0], 'content');
  }
  return null;
}

/** Parse an article page; `null` when no body text can be found. */
export function parseArticlePage(html: string, url: string): ParsedArticle | null {
  const ref = articleRef(url);
  if (!ref) return null;
  const bodyHtml = findBody(html);
  if (bodyHtml === null) return null;
  const h1 = /<h1\b[^>]*>/iu.exec(html);
  const title =
    (h1 ? htmlToLines(elementContent(html, h1.index, 'h1')).replace(/\n/gu, ' ') : '') ||
    metaContent(html, 'og:title') ||
    htmlToLines(/<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? '');
  let text = htmlToLines(bodyHtml);
  // Drop the title line if the container repeats it.
  if (title && text.startsWith(`${title}\n`)) text = text.slice(title.length + 1);

  const meta = metaContent(html, 'article:published_time') ?? metaContent(html, 'datepublished');
  const time = /<time\b[^>]*>/iu.exec(html);
  const timeValue = time ? attr(time[0], 'datetime') ?? htmlToLines(elementContent(html, time.index, 'time')) : null;
  // Fallback: a date printed in the page header (before the body).
  const headerText = htmlToLines(html.slice(0, Math.max(0, html.indexOf(bodyHtml))));
  const publishedDate =
    (meta && dateOfInstant(meta)) || (timeValue && dateOfInstant(timeValue)) || findDate(headerText) || findDate(text.slice(0, 200));

  return { ...ref, title: title.trim(), publishedDate, text };
}

const LOGIN_PATH = /(?:^|\/)(?:login|log_in|signin|sign_in|users\/sign_in|session\/new)(?:\/|$)/iu;
/** Phrases that only a logged-out page puts in the article body. */
const PAYWALL_STRONG = /請先登入|登入後(?:即可)?(?:觀看|閱讀|查看)|觀看完整內容|權限不足|請登入/u;
/** Phrases that also appear in site chrome; they mean "logged out" only next to a teaser-sized body. */
const PAYWALL_WEAK = /會員(?:專屬|限定|才能)|成為會員|訂閱方案|立即訂閱/u;
/** A real article is far longer than a paywall teaser. */
const MIN_ARTICLE_CHARS = 200;

/** Member area: only a logged-in session is kept on these paths. */
const MEMBER_PATH = /^\/user(?:\/|$)/u;

const trimSlash = (pathname: string) => pathname.replace(/\/+$/u, '') || '/';

/**
 * Whether a member page was redirected out of the member area (to the home
 * page, another public page or another host). A logged-out session is sent
 * there instead of a login route, so this counts as "logged out".
 */
export function redirectedOutOfMemberArea(load: PageLoad): boolean {
  let requested: URL;
  let final: URL;
  try {
    requested = new URL(load.requestedUrl);
    final = new URL(load.finalUrl);
  } catch {
    return false;
  }
  if (!isInvestanchorsUrl(requested.toString()) || !MEMBER_PATH.test(requested.pathname)) return false;
  if (!isInvestanchorsUrl(final.toString())) return true;
  return trimSlash(final.pathname) !== trimSlash(requested.pathname) && !MEMBER_PATH.test(final.pathname);
}

/** 401/403 or a login route: logged out without any further check. */
function sentToLogin(load: PageLoad): boolean {
  if (load.status === 401 || load.status === 403) return true;
  try {
    return LOGIN_PATH.test(new URL(load.finalUrl).pathname);
  } catch {
    return false;
  }
}

/**
 * A member article sent out of the member area with no 401/403 or login
 * route. An expired session does this, but so does a deleted article or one
 * the owner's plan does not cover while still logged in, so the caller must
 * confirm with the catalog before calling it logged out.
 */
export function articleSentOutOfMemberArea(load: PageLoad): boolean {
  return !sentToLogin(load) && redirectedOutOfMemberArea(load);
}

/**
 * Whether a page load means the session is not (or no longer) logged in:
 * 401/403, a redirect to a login route or out of the member area, a password
 * field, or a paywall teaser without an article body.
 */
export function detectLoginRequired(load: PageLoad, kind: 'catalog' | 'article'): boolean {
  if (sentToLogin(load)) return true;
  if (redirectedOutOfMemberArea(load)) return true;
  if (/<input\b[^>]*\btype\s*=\s*["']?password\b/iu.test(load.html)) return true;
  if (kind === 'catalog') {
    const text = htmlToLines(load.html);
    return (PAYWALL_STRONG.test(text) || PAYWALL_WEAK.test(text)) && parseCatalogPage(load.html, load.finalUrl).entries.length === 0;
  }
  const article = parseArticlePage(load.html, load.requestedUrl);
  if (!article) return PAYWALL_STRONG.test(htmlToLines(load.html));
  if (PAYWALL_STRONG.test(article.text)) return true;
  return PAYWALL_WEAK.test(article.text) && article.text.length < MIN_ARTICLE_CHARS;
}
