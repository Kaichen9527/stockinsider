import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCmoneyArticles, cmoneyArticleSupplyReadiness, identifyCmoneyArticleSymbols, parseLicensedCmoneyArticles,
  projectCmoneyArticleEvidence, summarizeCmoneyIndependence,
} from './cmoney-article-supply.ts';

// Article/author ids mirror the public preview structure noted in #400 (two posts, one author).
// Bodies, times and the second author are invented synthetic fixtures, not CMoney content.
const ROSTER = new Set(['2330', '2454']);
const row = (over: Record<string, unknown>) => ({
  article_id: '188721313', author_id: '961964', published_at: '2026-11-17T09:30:00+08:00',
  content: '2330 先進封裝產能追單，法人估下季優於預期。', symbols: ['2330'], ...over,
});
const parse = (rows: unknown[]) => parseLicensedCmoneyArticles('application/json; charset=utf-8', JSON.stringify(rows));

test('only a licensed JSON supply is accepted; HTML previews are refused', () => {
  assert.throws(() => parseLicensedCmoneyArticles('text/html', '<html>preview</html>'), /content_type_not_licensed/u);
  assert.throws(() => parseLicensedCmoneyArticles('application/json', 'x'.repeat(5_000_001)), /too_large/u);
});

test('rows without article id, author id, absolute original time or content are rejected with a reason', () => {
  const { articles, rejected } = parse([
    row({}),
    row({ article_id: '' }),
    row({ article_id: 'a2', author_id: '' }),
    row({ article_id: 'a3', published_at: '2 小時前' }),
    row({ article_id: 'a4', published_at: '2026-11-17' }),
    row({ article_id: 'a5', published_at: '2026-11-17T09:30:00' }),
    row({ article_id: 'a6', published_at: '2026-02-30T09:30:00+08:00' }),
    row({ article_id: 'a7', content: '  ' }),
    'not-an-object',
  ]);
  assert.deepEqual(articles.map((a) => a.articleId), ['188721313']);
  assert.deepEqual(rejected.map((r) => r.reason), [
    'article_id_missing', 'author_id_missing', 'original_time_missing_or_not_absolute', 'original_time_missing_or_not_absolute',
    'original_time_missing_or_not_absolute', 'original_time_missing_or_not_absolute', 'content_missing', 'row_not_object',
  ]);
});

test('two different articles by one author count as a single independent author', () => {
  const { articles } = parse([
    row({}),
    row({ article_id: '188627488', published_at: '2026-11-16T21:00:00+08:00', content: '2330 資本支出上修，關注毛利率走勢。' }),
  ]);
  const summary = summarizeCmoneyIndependence(articles, '2330', ROSTER);
  assert.equal(summary.originalArticleCount, 2);
  assert.equal(summary.independentAuthorCount, 1);
  assert.equal(summary.firstOriginalPublishedAt, '2026-11-16T21:00:00+08:00');
});

test('the same article id reappearing is a duplicate and is not counted again', () => {
  const { articles } = parse([row({}), row({ published_at: '2026-11-17T09:30:00+08:00' }), row({ author_id: '5', article_id: '188721313' })]);
  const classified = classifyCmoneyArticles(articles);
  assert.deepEqual(classified.map((c) => c.classification), ['original', 'duplicate_article', 'duplicate_article']);
  const summary = summarizeCmoneyIndependence(articles, '2330', ROSTER);
  assert.equal(summary.originalArticleCount, 1);
  assert.equal(summary.duplicateArticleCount, 2);
  assert.equal(summary.independentAuthorCount, 1);
});

test('a repost by another author keeps the upstream clock and adds no independent author', () => {
  const { articles } = parse([
    row({ article_id: 'late', author_id: '222', published_at: '2026-11-17T12:00:00+08:00', content: '【轉貼】 2330 先進封裝產能追單，法人估下季優於預期！' }),
    row({}),
    row({ article_id: 'shared', author_id: '333', published_at: '2026-11-17T13:00:00+08:00', content: '看法不同但我分享', repost_of: '188721313' }),
  ]);
  const classified = classifyCmoneyArticles(articles);
  const byId = Object.fromEntries(classified.map((c) => [c.article.articleId, c]));
  assert.equal(byId['188721313'].classification, 'original');
  assert.equal(byId.late.classification, 'repost');
  assert.equal(byId.late.originalPublishedAt, '2026-11-17T09:30:00+08:00');
  assert.equal(byId.shared.classification, 'repost');
  assert.equal(byId.shared.originalArticleId, '188721313');
  const summary = summarizeCmoneyIndependence(articles, '2330', ROSTER);
  assert.equal(summary.independentAuthorCount, 1);
  assert.equal(summary.repostCount, 2);
  assert.equal(summary.firstOriginalPublishedAt, '2026-11-17T09:30:00+08:00');
});

test('a declared repost with no upstream in the supply is reported as a gap, not promoted to original', () => {
  const { articles } = parse([row({ article_id: 'orphan', author_id: '444', repost_of: 'gone-999' })]);
  const summary = summarizeCmoneyIndependence(articles, '2330', ROSTER);
  assert.equal(summary.independentAuthorCount, 0);
  assert.equal(summary.originalArticleCount, 0);
  assert.deepEqual(summary.unresolvedUpstream, [{ articleId: 'orphan', upstreamArticleId: 'gone-999' }]);
});

test('identification never guesses: unsupplied, off-roster or contradicted codes stay unresolved', () => {
  const base = { content: '2330 擴產', suppliedSymbols: ['2330'] };
  assert.deepEqual(identifyCmoneyArticleSymbols(base, ROSTER), { status: 'identified', symbols: ['2330'] });
  assert.deepEqual(identifyCmoneyArticleSymbols({ content: '台積電擴產', suppliedSymbols: [] }, ROSTER), { status: 'unresolved', reason: 'no_supplied_symbol' });
  assert.deepEqual(identifyCmoneyArticleSymbols({ content: '9999 擴產', suppliedSymbols: ['9999'] }, ROSTER), { status: 'unresolved', reason: 'supplied_symbol_not_in_roster' });
  assert.deepEqual(identifyCmoneyArticleSymbols({ content: '聯發科 2454 新品', suppliedSymbols: ['2330'] }, ROSTER), { status: 'unresolved', reason: 'content_contradicts_supply' });
  // A longer number is not a stock code.
  assert.equal(identifyCmoneyArticleSymbols({ content: '成交 123301 張', suppliedSymbols: ['2330'] }, ROSTER).status, 'identified');
  const { articles } = parse([row({ symbols: [] })]);
  assert.equal(summarizeCmoneyIndependence(articles, '2330', ROSTER).originalArticleCount, 0);
});

test('evidence projection withholds body and raw author id and stays discovery-ineligible', () => {
  const { articles } = parse([row({ url: 'https://licensed.example/post/188721313' })]);
  const [classified] = classifyCmoneyArticles(articles);
  const evidence = projectCmoneyArticleEvidence(classified, ['2330']);
  assert.equal(evidence.contentText, '');
  assert.equal(evidence.contentSemantics, 'metadata_only');
  assert.equal(evidence.publishedAt, '2026-11-17T09:30:00+08:00');
  assert.equal(evidence.metadata.candidate_discovery_eligible, false);
  assert.match(evidence.metadata.author_sha256, /^[0-9a-f]{64}$/u);
  const serialized = JSON.stringify(evidence);
  assert.equal(serialized.includes('961964'), false);
  assert.equal(serialized.includes('先進封裝'), false);
});

test('article supply stays disabled until license, scope, real sample hash and https feed are all present', () => {
  const ready = {
    CMONEY_ARTICLE_SUPPLY_LICENSED: 'true', CMONEY_ARTICLE_LICENSE_SCOPE_REF: 'contract:x',
    CMONEY_ARTICLE_REAL_SAMPLE_SHA256: 'a'.repeat(64), CMONEY_ARTICLE_FEED_URL: 'https://licensed.example/articles',
  };
  assert.equal(cmoneyArticleSupplyReadiness({}).reason, 'cmoney_article_license_missing');
  assert.equal(cmoneyArticleSupplyReadiness({ ...ready, CMONEY_ARTICLE_LICENSE_SCOPE_REF: '' }).reason, 'cmoney_article_license_scope_ref_missing');
  assert.equal(cmoneyArticleSupplyReadiness({ ...ready, CMONEY_ARTICLE_REAL_SAMPLE_SHA256: 'xyz' }).reason, 'cmoney_article_real_sample_sha256_missing');
  assert.equal(cmoneyArticleSupplyReadiness({ ...ready, CMONEY_ARTICLE_FEED_URL: '' }).reason, 'cmoney_article_feed_missing');
  assert.equal(cmoneyArticleSupplyReadiness({ ...ready, CMONEY_ARTICLE_FEED_URL: 'http://licensed.example/a' }).reason, 'cmoney_article_feed_requires_https');
  assert.equal(cmoneyArticleSupplyReadiness(ready).ready, true);
});

test('malformed rows cannot manufacture a valid identity or article body', () => {
  const { articles, rejected } = parse([
    row({ article_id: {} }),
    row({ author_id: ['same-author'] }),
    row({ content: { title: 'Only a heading' } }),
    row({ content: `${'甲'.repeat(20_000)} 2454` }),
    row({ repost_of: { id: 'upstream' } }),
  ]);
  assert.deepEqual(articles, []);
  assert.deepEqual(rejected.map(({ reason }) => reason), [
    'article_id_missing', 'author_id_missing', 'content_missing', 'content_too_large', 'repost_id_invalid',
  ]);
  assert.throws(() => parseLicensedCmoneyArticles('application/json', 'malformed fixture'), /^Error: cmoney_article_feed_invalid_json$/u);
  assert.throws(() => parseLicensedCmoneyArticles('application/json', '{"items":[]}'), /feed_shape_invalid/u);
  assert.throws(() => parse(Array.from({ length: 501 }, () => row({}))), /too_many_rows/u);
});

test('declared reposts keep a null clock when their upstream is unavailable or inconsistent', () => {
  const { articles } = parse([
    row({}),
    row({ article_id: 'missing', author_id: 'b', repost_of: 'absent', published_at: '2026-11-17T10:00:00+08:00' }),
    row({ article_id: 'middle', author_id: 'c', repost_of: 'missing', published_at: '2026-11-17T11:00:00+08:00' }),
    row({ article_id: 'future', author_id: 'd', repost_of: 'middle', published_at: '2026-11-17T09:00:00+08:00' }),
    row({ article_id: 'marked', author_id: 'e', content: '【轉貼】上游缺席' }),
  ]);
  const classified = classifyCmoneyArticles(articles);
  for (const entry of classified.filter(({ classification }) => classification === 'repost')) {
    assert.equal(projectCmoneyArticleEvidence(entry, ['2330']).publishedAt, null, entry.article.articleId);
  }
  assert.equal(summarizeCmoneyIndependence(articles, '2330', ROSTER).unresolvedUpstream.length, 4);
});

test('an explicit same-instant repost resolves regardless of delivery order', () => {
  const { articles } = parse([
    row({ article_id: 'copy', author_id: 'b', repost_of: '188721313', published_at: '2026-11-17T01:30:00Z' }),
    row({}),
  ]);
  const [copy] = classifyCmoneyArticles(articles);
  assert.equal(copy.originalPublishedAt, '2026-11-17T09:30:00+08:00');
  assert.deepEqual(summarizeCmoneyIndependence(articles, '2330', ROSTER).unresolvedUpstream, []);
});

test('equal clocks and empty normalized content do not establish a fingerprint repost', () => {
  const { articles } = parse([
    row({}),
    row({ article_id: 'same-time', author_id: 'b', published_at: '2026-11-17T01:30:00Z' }),
    row({ article_id: 'link-one', author_id: 'c', content: 'https://licensed.example/a' }),
    row({ article_id: 'link-two', author_id: 'd', content: 'https://licensed.example/b', published_at: '2026-11-17T10:30:00+08:00' }),
  ]);
  assert.deepEqual(classifyCmoneyArticles(articles).map(({ classification }) => classification), Array(4).fill('original'));
});

test('article links and readiness refuse URLs with embedded credentials', () => {
  const link = 'https://synthetic-user:synthetic-password@licensed.example/article';
  const { articles } = parse([row({ url: link })]);
  const [classified] = classifyCmoneyArticles(articles);
  assert.equal(projectCmoneyArticleEvidence(classified, ['2330']).documentUrl, null);
  assert.equal(cmoneyArticleSupplyReadiness({
    CMONEY_ARTICLE_SUPPLY_LICENSED: 'true', CMONEY_ARTICLE_LICENSE_SCOPE_REF: 'contract:x',
    CMONEY_ARTICLE_REAL_SAMPLE_SHA256: 'a'.repeat(64), CMONEY_ARTICLE_FEED_URL: link,
  }).ready, false);
});

test('cyclic repost links stay unresolved and a repeat of a resolved repost preserves its original clock', () => {
  const { articles } = parse([
    row({ article_id: 'cycle-a', repost_of: 'cycle-b' }),
    row({ article_id: 'cycle-b', repost_of: 'cycle-a' }),
    row({}),
    row({ article_id: 'share-a', repost_of: '188721313', published_at: '2026-11-17T10:00:00+08:00' }),
    row({ article_id: 'share-b', repost_of: 'share-a', published_at: '2026-11-17T11:00:00+08:00' }),
    row({ article_id: 'share-b', repost_of: 'share-a', published_at: '2026-11-17T12:00:00+08:00' }),
  ]);
  const [cycleA, cycleB, , firstShare, secondShare, repeat] = classifyCmoneyArticles(articles);
  assert.equal(cycleA.originalPublishedAt, null);
  assert.equal(cycleB.originalPublishedAt, null);
  for (const share of [firstShare, secondShare, repeat]) {
    assert.equal(share.originalArticleId, '188721313');
    assert.equal(share.originalPublishedAt, '2026-11-17T09:30:00+08:00');
  }
  assert.equal(repeat.classification, 'duplicate_article');
});

test('the projected metadata link omits query parameters and fragments', () => {
  const { articles } = parse([row({ url: 'https://licensed.example/post/188721313?preview=synthetic#fragment' })]);
  const [classified] = classifyCmoneyArticles(articles);
  assert.equal(projectCmoneyArticleEvidence(classified, ['2330']).documentUrl, 'https://licensed.example/post/188721313');
});
