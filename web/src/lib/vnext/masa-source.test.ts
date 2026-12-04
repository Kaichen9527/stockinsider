import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalMasaUrl, evaluateMasaBatch, evaluateMasaObservation, projectMasaPrivate, projectMasaPublic,
  type MasaContext, type MasaObservation,
} from './masa-source.ts';

// Invented NONPRODUCTION post ids, bodies and company names. No real Masa
// content is embedded; live acquisition and member/App access remain unverified (#398).
const context: MasaContext = {
  cutoff: '2026-11-17T04:00:00.000Z',
  validSymbols: new Set(['2330', '2612', '3443']),
  stockNamesBySymbol: new Map([['2330', '合成晶圓'], ['2612', '合成航運'], ['3443', '合成設計']]),
};
const threads = (over: Partial<MasaObservation> = {}): MasaObservation => ({
  channel: 'threads_post', url: 'https://www.threads.com/@masaathome/post/NONPROD001', authorId: '@masaathome',
  publishedAt: '2026-11-16T06:06:36Z', observedAt: '2026-11-16T07:00:00Z', visibility: 'public', completeness: 'full',
  bodyText: '合成晶圓 2330 看好，法說後轉強。', ...over,
});
const note = (over: Partial<MasaObservation> = {}): MasaObservation => ({
  channel: 'cmoney_note', url: 'https://www.cmoney.tw/notes/note-detail.aspx?nid=9990001', authorId: '3571',
  publishedAt: '2026-11-10T02:00:00Z', observedAt: '2026-11-16T07:00:00Z', visibility: 'public', completeness: 'excerpt',
  bodyText: '合成設計(3443) 買進，突破前高。', ...over,
});

test('public Threads original yields a symbol-bound candidate with a hash-bound locator and bounded excerpt', () => {
  const result = evaluateMasaObservation(threads(), context);
  assert.equal(result.status, 'accepted');
  const [clue] = result.clues;
  assert.equal(clue.symbol, '2330'); assert.equal(clue.basis, 'code_and_official_name'); assert.equal(clue.status, 'candidate');
  assert.equal(clue.stockLevelFactAllowed, true);
  assert.equal(Array.from(threads().bodyText).slice(clue.locator.startCodePoint, clue.locator.endCodePoint).join(''), '合成晶圓');
  assert.match(clue.locator.bodySha256, /^[a-f0-9]{64}$/u); assert.ok(Array.from(clue.excerpt).length <= 124);
  assert.ok(result.gaps.includes('automated_acquisition_not_enabled'));
});

test('public projection has link, clock and locator but no original text; member items never appear', () => {
  const evaluations = evaluateMasaBatch([threads(), note({ visibility: 'member', completeness: 'full', memberRightsAttested: true })], context);
  assert.deepEqual(evaluations.map(item => item.status), ['accepted', 'accepted']);
  const publicView = projectMasaPublic(evaluations), privateView = projectMasaPrivate(evaluations);
  assert.equal(publicView.length, 1); assert.equal(publicView[0].sourceUrl, threads().url);
  assert.doesNotMatch(JSON.stringify(publicView), /excerpt|法說後轉強|買進/u);
  assert.equal(privateView.length, 2);
  assert.deepEqual(privateView.map(item => item.visibility), ['public', 'member']);
  assert.match(privateView[1].clues[0].excerpt, /買進/u);
});

test('member body requires explicit rights attestation and cannot be a public full text', () => {
  assert.equal(evaluateMasaObservation(note({ visibility: 'member', completeness: 'full' }), context).reason, 'masa_member_rights_unattested');
  assert.equal(evaluateMasaObservation(note({ visibility: 'public', completeness: 'full' }), context).reason, 'masa_member_scope_mismatch');
  assert.equal(evaluateMasaObservation(threads({ visibility: 'member', memberRightsAttested: true }), context).reason, 'masa_member_scope_mismatch');
});

test('an original older than 30 days is rejected even if later edited', () => {
  const stale = evaluateMasaObservation(note({ publishedAt: '2025-10-18T02:00:00Z', updatedAt: '2026-11-16T02:00:00Z' }), context);
  assert.equal(stale.reason, 'masa_source_stale'); assert.deepEqual(stale.clues, []);
  assert.equal(evaluateMasaObservation(note({ publishedAt: '2026-10-18T04:00:00Z' }), context).status, 'accepted');
  assert.equal(evaluateMasaObservation(note({ publishedAt: '2026-10-18T03:59:59Z' }), context).reason, 'masa_source_stale');
});

test('a bare chart number is not a stock code; only an exact official name binds a symbol', () => {
  const chart = evaluateMasaObservation(threads({ bodyText: '那斯達克期貨圖，標籤 2612，區間整理。' }), context);
  assert.equal(chart.reason, 'masa_no_symbol_bound_to_official_name'); assert.deepEqual(chart.clues, []);
  const mismatch = evaluateMasaObservation(threads({ bodyText: '2612 合成晶圓 看好' }), context);
  assert.deepEqual(mismatch.clues.map(clue => clue.symbol), ['2330']);
});

test('index or futures statements identify the issuer but forbid stock-level institutional facts', () => {
  const result = evaluateMasaObservation(threads({ bodyText: '外資期貨空單減少，合成晶圓 現貨買超，看好。' }), context);
  const [clue] = result.clues;
  assert.equal(clue.symbol, '2330'); assert.equal(clue.indexOrFuturesContext, true); assert.equal(clue.stockLevelFactAllowed, false);
  assert.ok(result.gaps.includes('index_or_futures_statement_not_stock_level_fact'));
});

test('negative and neutral mentions are not candidates', () => {
  assert.equal(evaluateMasaObservation(threads({ bodyText: '合成晶圓 看空，停損。' }), context).clues[0].status, 'watch_only_negative');
  assert.equal(evaluateMasaObservation(threads({ bodyText: '合成晶圓 今天開會。' }), context).clues[0].status, 'mention_without_direction');
});

test('an explicitly negated endorsement does not create a candidate', () => {
  for (const bodyText of ['我不看好合成晶圓。', '合成晶圓 暫不建議買進。']) {
    const result = evaluateMasaObservation(threads({ bodyText }), context);
    assert.equal(result.clues[0].status, 'mention_without_direction');
  }
});

test('quote caption folds into an observed root and an unobserved root is rejected', () => {
  const root = threads();
  const caption = threads({ url: 'https://www.threads.com/@masaathome/post/NONPROD002', quotedRootUrl: root.url, bodyText: '再看一次 合成晶圓 看好' });
  const folded = evaluateMasaBatch([root, caption], context);
  assert.deepEqual(folded.map(item => item.reason), [null, 'masa_duplicate_of_observed_root']);
  assert.equal(evaluateMasaBatch([caption], context)[0].reason, 'masa_quoted_root_unobserved');
  assert.equal(evaluateMasaObservation(threads({ quotedRootUrl: root.url }), context, new Set(['threads:NONPROD001'])).reason, 'masa_quote_root_invalid');
});

test('identical bodies are counted once across items', () => {
  const results = evaluateMasaBatch([threads(), threads({ url: 'https://www.threads.com/@masaathome/post/NONPROD003' })], context);
  assert.deepEqual(results.map(item => item.reason), [null, 'masa_duplicate_content']);
});

test('a member copy cannot suppress an independently accepted public observation', () => {
  const publicItem = threads();
  const memberItem = note({
    visibility: 'member', completeness: 'full', memberRightsAttested: true,
    bodyText: publicItem.bodyText,
  });
  for (const items of [[memberItem, publicItem], [publicItem, memberItem]]) {
    const results = evaluateMasaBatch(items, context);
    assert.equal(results.find(item => item.visibility === 'member')?.reason, 'masa_duplicate_content');
    assert.deepEqual(projectMasaPublic(results).map(item => item.sourceUrl), [publicItem.url]);
    assert.deepEqual(projectMasaPrivate(results).map(item => item.sourceUrl), [publicItem.url]);
  }
});

test('an empty observation in a batch does not prevent valid items from being evaluated', () => {
  const results = evaluateMasaBatch([null, threads()], context);
  assert.deepEqual(results.map(item => item.reason), ['masa_channel_unsupported', null]);
});

test('identity, App list and clocks fail closed', () => {
  assert.equal(evaluateMasaObservation(threads({ authorId: 'someone' }), context).reason, 'masa_author_mismatch');
  assert.equal(evaluateMasaObservation(threads({ url: 'https://www.threads.com/@other/post/NONPROD001' }), context).reason, 'masa_url_invalid');
  assert.equal(evaluateMasaObservation(threads({ url: 'https://www.threads.com/@masaathome/post/NONPROD001?utm=1' }), context).reason, 'masa_url_invalid');
  assert.equal(evaluateMasaObservation(note({ url: 'https://www.cmoney.tw/notes/note-detail.aspx?nid=9990001&x=1' }), context).reason, 'masa_url_invalid');
  assert.equal(evaluateMasaObservation({ ...note(), channel: 'cmoney_app_list' }, context).reason, 'masa_app_list_no_authorized_supply');
  assert.equal(evaluateMasaObservation(threads({ publishedAt: '2026-11-18T00:00:00Z', observedAt: '2026-11-18T01:00:00Z' }), context).reason, 'masa_clock_invalid');
  assert.equal(evaluateMasaObservation(threads({ observedAt: '2026-11-16T05:00:00Z' }), context).reason, 'masa_clock_invalid');
  assert.equal(evaluateMasaObservation(threads({ bodyText: '  ' }), context).reason, 'masa_body_invalid');
  assert.equal(evaluateMasaObservation(threads({ bodyText: '合'.repeat(6000) }), context).reason, 'masa_body_invalid');
  assert.throws(() => evaluateMasaBatch(Array(51).fill(threads()), context), /masa_batch_bound/u);
  assert.equal(canonicalMasaUrl('threads_post', 'https://threads.net/@masaathome/post/NONPROD001/')?.id, 'threads:NONPROD001');
});

test('excerpt-only content is flagged and never claimed as a full article', () => {
  const result = evaluateMasaObservation(note(), context);
  assert.equal(result.completeness, 'excerpt'); assert.ok(result.gaps.includes('visible_excerpt_not_full_article'));
});
