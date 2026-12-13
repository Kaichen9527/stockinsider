/**
 * Fixtures are synthetic Graph API responses. No real post text or account.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureDeskDataDir, type DeskDataDir } from '../core/data-dir.ts';
import { runDeskCli } from '../cli/index.ts';
import { sourceMentions } from '../launched/run.ts';
import { SOURCE_CONNECTORS, SOURCE_HEALTH_FILES } from './index.ts';
import type { SourceContext } from './telegram.ts';
import {
  HEALTH_PATH,
  normalizeThreadsPermalink,
  parseThreadsPost,
  readThreadsMentions,
  syncThreads,
  threadsAccessToken,
  THREADS_TOKEN_ENV,
  type ThreadsPostRecord,
} from './threads-discovery.ts';

const NOW = new Date('2026-12-10T06:00:00Z');
const LATER = new Date('2026-12-11T06:00:00Z');
const TOKEN = 'synthetic-token-value-1234567890';
const OWNER = 'desk_owner';

const MASTER = [
  { 公司代號: '2330', 公司簡稱: '台積電', SecuritiesCompanyCode: '2317', CompanyAbbreviation: '鴻海' },
  { 公司代號: '2368', 公司簡稱: '金像電' },
];

const COPY = '合成測試：金像電(2368) 伺服器板出貨示例敘述，這段文字長度刻意超過三十個字用於同文去重。';

interface Row {
  id?: unknown;
  username?: unknown;
  permalink?: unknown;
  timestamp?: unknown;
  text?: unknown;
}

const row = (id: string, username: string, timestamp: string, text: string): Row => ({
  id,
  username,
  permalink: `https://www.threads.com/@${username}/post/C${id}x`,
  timestamp,
  text,
});

/** Keyword -> first page rows. */
const PUBLIC_RESULTS: Record<string, Row[]> = {
  台股: [
    row('101', 'alpha.inv', '2026-12-09T01:00:00+0000', '合成樣本：台積電(2330) 法說會示例'),
    row('102', 'beta_notes', '2026-12-09T02:00:00+0000', COPY),
    row('103', OWNER, '2026-12-09T03:00:00+0000', '自己的貼文：鴻海(2317)'),
    { ...row('104', 'gamma', '2026-12-09T04:00:00+0000', '金像電(2368)'), permalink: 'https://evil.example/@gamma/post/x' },
    { ...row('105', 'gamma', '', '台積電(2330)') },
    row('106', 'gamma', '2026-12-31T00:00:00+0000', '未來時間 台積電(2330)'),
    row('107', 'delta', '2026-12-09T05:00:00+0000', '沒有提到任何個股的合成文字'),
  ],
  股票: [
    row('101', 'alpha.inv', '2026-12-09T01:00:00+0000', '合成樣本：台積電(2330) 法說會示例'),
    row('108', 'epsilon', '2026-12-09T06:00:00+0000', COPY),
  ],
};

function harness(options: { results?: Record<string, Row[]>; status?: number; errorCode?: number; now?: () => Date } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-threads-')));
  const requested: URL[] = [];
  const results = options.results ?? PUBLIC_RESULTS;
  const fakeFetch = (async (input: string) => {
    if (input.includes('openapi')) return Response.json(MASTER);
    const url = new URL(input);
    requested.push(url);
    assert.equal(url.origin, 'https://graph.threads.com');
    assert.equal(url.searchParams.get('access_token'), TOKEN);
    if (options.status) return Response.json({ error: { code: options.errorCode ?? 0, message: 'synthetic' } }, { status: options.status });
    if (url.pathname === '/v1.0/me') return Response.json({ id: '9', username: OWNER });
    if (url.pathname === '/v1.0/keyword_search') {
      assert.equal(url.searchParams.get('search_type'), 'RECENT');
      return Response.json({ data: results[url.searchParams.get('q') ?? ''] ?? [] });
    }
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  const context: SourceContext = {
    dataDir: ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } }),
    fetch: fakeFetch,
    now: options.now ?? (() => NOW),
    sleep: async () => {},
    minMasterRowsPerBoard: 1,
  };
  return { context, requested, root };
}

const readJson = <T>(dataDir: DeskDataDir, relative: string) =>
  JSON.parse(fs.readFileSync(path.join(dataDir, relative), 'utf8')) as T;
const posts = (dataDir: DeskDataDir) => readJson<ThreadsPostRecord[]>(dataDir, 'sources/threads/posts.json');
const allFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? allFiles(full) : [full];
  });

test('public posts with a confirmed symbol become candidates with permalink, original time and first-seen time', async () => {
  const { context } = harness();
  const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股', '股票'] });
  assert.equal(line.ok, true, line.detail);
  assert.equal(line.source, 'threads:keyword_search');
  assert.match(line.detail, /4 public posts by 4 authors/u);
  assert.match(line.detail, /1 own posts excluded/u);
  assert.match(line.detail, /3 rows without id\/author\/permalink\/time dropped/u);

  const stored = posts(context.dataDir);
  assert.deepEqual(stored.map((record) => record.id), ['101', '102', '108']);
  const tsmc = stored[0];
  assert.equal(tsmc.username, 'alpha.inv');
  assert.equal(tsmc.url, 'https://www.threads.com/@alpha.inv/post/C101x');
  assert.equal(tsmc.publishedAt, '2026-12-09T01:00:00.000Z');
  assert.equal(tsmc.firstSeenAt, NOW.toISOString());
  assert.deepEqual(tsmc.symbols, ['2330']);
  // Found by two keywords, kept once.
  assert.deepEqual(tsmc.queries, ['台股', '股票']);
  // The owner's post and the post without a symbol are not stored.
  assert.ok(!stored.some((record) => record.username === OWNER || record.id === '107'));

  const raw = readJson<Record<string, { text: string }>>(context.dataDir, 'sources/threads/raw.json');
  assert.equal(raw['101'].text, '合成樣本：台積電(2330) 法說會示例');
});

test('the same text by another account counts once and keeps the earliest publication time', async () => {
  const { context } = harness();
  await syncThreads(context, { accessToken: TOKEN, queries: ['台股', '股票'] });
  const stored = posts(context.dataDir);
  const original = stored.find((record) => record.id === '102')!;
  const copy = stored.find((record) => record.id === '108')!;
  assert.equal(original.repost, null);
  assert.deepEqual(copy.repost, { kind: 'duplicate', of: original.url });
  assert.equal(copy.originalPublishedAt, original.publishedAt);

  const mentions = readThreadsMentions(context.dataDir, '2026-12-10');
  assert.deepEqual(mentions.get('2368'), [
    { source: 'threads:@beta_notes', publishedAt: '2026-12-09T02:00:00.000Z', url: 'https://www.threads.com/@beta_notes/post/C102x' },
  ]);
  assert.deepEqual(mentions.get('2330'), [
    { source: 'threads:@alpha.inv', publishedAt: '2026-12-09T01:00:00.000Z', url: 'https://www.threads.com/@alpha.inv/post/C101x' },
  ]);
  assert.equal(mentions.has('2317'), false, 'the owner’s own post is never a candidate');
  // Merged into the launched-scan candidate input like every other source.
  assert.deepEqual(sourceMentions(context.dataDir, '2026-12-10').get('2368'), mentions.get('2368'));
  assert.equal(readThreadsMentions(context.dataDir, '2026-12-09').size, 0, 'a historical scan cannot use posts before the desk first saw them');
  // The 30-day freshness rule applies from the original publication time.
  assert.equal(readThreadsMentions(context.dataDir, '2027-01-20').size, 0);
});

test('a later run keeps the first-seen time and adds no row for a post already read', async () => {
  let now = NOW;
  const { context } = harness({ now: () => now });
  await syncThreads(context, { accessToken: TOKEN, queries: ['台股', '股票'] });
  now = LATER;
  const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股'] });
  assert.equal(line.ok, true);
  assert.match(line.detail, /0 new/u);
  const stored = posts(context.dataDir);
  assert.equal(stored.length, 3);
  const tsmc = stored.find((record) => record.id === '101')!;
  assert.equal(tsmc.firstSeenAt, NOW.toISOString());
  assert.equal(tsmc.lastSeenAt, LATER.toISOString());
  assert.deepEqual(tsmc.queries, ['台股', '股票']);
  // The copy stays a duplicate even though only the original was read again.
  assert.equal(stored.find((record) => record.id === '108')!.repost?.kind, 'duplicate');
});

test('short posts with the same text contribute only the earliest mention', async () => {
  const text = '台積電(2330) 明天法說會';
  const { context } = harness({
    results: {
      台股: [
        row('192', 'later_copy', '2026-12-09T02:00:00+0000', text),
        row('191', 'earlier_orig', '2026-12-09T01:00:00+0000', text),
      ],
    },
  });
  await syncThreads(context, { accessToken: TOKEN, queries: ['台股'] });
  assert.deepEqual(readThreadsMentions(context.dataDir, '2026-12-10').get('2330'), [
    { source: 'threads:@earlier_orig', publishedAt: '2026-12-09T01:00:00.000Z', url: 'https://www.threads.com/@earlier_orig/post/C191x' },
  ]);
});

test('a token that only reads the owner’s posts is a source gap with the lifting condition, and adds nothing', async () => {
  const { context } = harness({
    results: { 台股: [row('201', OWNER, '2026-12-09T01:00:00+0000', '自己的貼文：台積電(2330)')] },
  });
  const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股', '股票'] });
  assert.equal(line.ok, false);
  assert.match(line.detail, /self_only_scope: 1 own posts, 0 public posts/u);
  assert.match(line.detail, /source gap, not counted as coverage/u);
  assert.match(line.detail, /解除條件/u);
  assert.equal(fs.existsSync(path.join(context.dataDir, 'sources/threads/posts.json')), false);
  assert.equal(readThreadsMentions(context.dataDir, '2026-12-10').size, 0);
  assert.deepEqual(readJson<unknown[]>(context.dataDir, HEALTH_PATH), [line]);
});

test('public posts without any confirmed symbol do not count as coverage', async () => {
  const { context } = harness({ results: { 台股: [row('301', 'delta', '2026-12-09T01:00:00+0000', '沒有個股的合成文字')] } });
  const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股'] });
  assert.equal(line.ok, false);
  assert.match(line.detail, /^Threads: no_symbol_in_public_posts/u);
});

test('without a token nothing is requested and the gap names the lifting condition', async () => {
  const { context, requested } = harness();
  const [line] = await syncThreads(context, { accessToken: null });
  assert.equal(requested.length, 0);
  assert.equal(line.ok, false);
  assert.match(line.detail, /token_missing; source gap/u);
  assert.match(line.detail, new RegExp(THREADS_TOKEN_ENV, 'u'));
});

test('a rejected token or missing keyword-search permission stops after one request and never leaks the token', async () => {
  for (const [status, code, reason] of [
    // The live Graph API answers an invalid token with HTTP 400 + OAuth code 190.
    [400, 190, /token_rejected_http_400/u],
    [401, 190, /token_rejected_http_401/u],
    [403, 10, /keyword_search_permission_missing_http_403/u],
  ] as const) {
    const { context, requested, root } = harness({ status, errorCode: code });
    const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股', '股票'] });
    assert.equal(line.ok, false);
    assert.match(line.detail, reason);
    assert.match(line.detail, /解除條件/u);
    assert.equal(requested.length, 1, 'the owner check fails first; no keyword query is sent');
    for (const file of allFiles(root)) assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN), file);
  }
});

test('network failures on every query are a fetch failure, not a permission gap, and are redacted', async () => {
  const { context } = harness();
  const base = context.fetch;
  context.fetch = (async (input: string, init?: RequestInit) => {
    if (input.includes('keyword_search')) throw new Error(`connect failed for ${input}`);
    return base(input, init);
  }) as unknown as typeof fetch;
  const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股', '股票'] });
  assert.equal(line.ok, false);
  assert.match(line.detail, /all 2 queries failed/u);
  assert.ok(!line.detail.includes(TOKEN));
});

test('row validation: id, author, Threads permalink and a past timestamp are all required', () => {
  assert.equal(normalizeThreadsPermalink('https://threads.net/@a.b/post/Cx_1?igshid=1'), 'https://threads.net/@a.b/post/Cx_1');
  assert.equal(normalizeThreadsPermalink('http://www.threads.com/@a/post/C1'), null);
  assert.equal(normalizeThreadsPermalink('https://www.threads.com/@a'), null);
  assert.equal(normalizeThreadsPermalink('https://user:pw@www.threads.com/@a/post/C1'), null);
  const ok = row('1', 'A.b', '2026-12-09T01:00:00+0000', ' 文字 ');
  assert.deepEqual(parseThreadsPost(ok, NOW), {
    id: '1',
    username: 'a.b',
    url: 'https://www.threads.com/@A.b/post/C1x',
    publishedAt: '2026-12-09T01:00:00.000Z',
    text: '文字',
  });
  assert.equal(parseThreadsPost({ ...ok, id: 'abc' }, NOW), null);
  assert.equal(parseThreadsPost({ ...ok, username: 'bad name' }, NOW), null);
  assert.equal(parseThreadsPost({ ...ok, text: '' }, NOW), null);
  assert.equal(parseThreadsPost({ ...ok, timestamp: 'yesterday' }, NOW), null);
});

test('the token comes from the environment or the owner login-state file', () => {
  const { context, root } = harness();
  assert.equal(threadsAccessToken(context, { [THREADS_TOKEN_ENV]: ` ${TOKEN} ` }), TOKEN);
  assert.equal(threadsAccessToken(context, {}), null);
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(stateDir, 'threads'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'threads', 'access-token.json'), JSON.stringify({ accessToken: TOKEN }));
  const withState = { ...context, loginStateDir: ensureDeskDataDir({ env: { DESK_DATA_DIR: stateDir } }) };
  assert.equal(threadsAccessToken(withState, {}), TOKEN);
});

test('Threads is registered as a source connector with its own health file', () => {
  assert.ok(SOURCE_CONNECTORS.some((connector) => connector.id === 'threads'));
  assert.deepEqual(SOURCE_HEALTH_FILES.find((file) => file.id === 'threads'), { id: 'threads', path: HEALTH_PATH });
});

test('URL-encoded tokens in network error messages are also redacted', async () => {
  const encodedToken = 'tok+en/123=';
  const { context } = harness();
  const base = context.fetch;
  context.fetch = (async (input: string, init?: RequestInit) => {
    if (input.includes('openapi')) return base(input, init);
    throw new Error(`connect failed for ${input}`);
  }) as unknown as typeof fetch;
  const [line] = await syncThreads(context, { accessToken: encodedToken, queries: ['台股'] });
  assert.equal(line.ok, false);
  assert.ok(!line.detail.includes(encodedToken));
  assert.ok(!line.detail.includes(encodeURIComponent(encodedToken)));
  assert.match(line.detail, /\[redacted\]/u);
});

test('pagination advances through cursors, stops on repeated cursor, and rejects ports on permalinks', async () => {
  assert.equal(normalizeThreadsPermalink('https://www.threads.com:8443/@a/post/C1'), null);
  const { context } = harness();
  const base = context.fetch;
  let calls = 0;
  context.fetch = (async (input: string, init?: RequestInit) => {
    if (!input.includes('keyword_search')) return base(input, init);
    calls += 1;
    const after = new URL(input).searchParams.get('after');
    if (!after) {
      return Response.json({
        data: [row('401', 'page_one', '2026-12-09T01:00:00+0000', '合成樣本：台積電(2330)')],
        paging: { cursors: { after: 'CUR_1' } },
      });
    }
    return Response.json({
      data: [row('402', 'page_two', '2026-12-09T02:00:00+0000', '合成樣本：鴻海(2317)')],
      paging: { cursors: { after: 'CUR_1' } },
    });
  }) as unknown as typeof fetch;
  const [line] = await syncThreads(context, { accessToken: TOKEN, queries: ['台股'] });
  assert.equal(line.ok, true);
  assert.equal(calls, 2);
  assert.deepEqual(posts(context.dataDir).map((item) => item.id), ['401', '402']);
});

test('a later sync discovering an earlier copy re-anchors duplicates and keeps 6-month dated catalysts', async () => {
  let now = NOW;
  let rows = [row('502', 'later_copy', '2026-11-01T06:00:00+0000', `${COPY} 預計 2027年3月量產`)];
  const { context } = harness({ now: () => now });
  const base = context.fetch;
  context.fetch = (async (input: string, init?: RequestInit) => {
    if (input.includes('keyword_search')) return Response.json({ data: rows });
    return base(input, init);
  }) as unknown as typeof fetch;

  await syncThreads(context, { accessToken: TOKEN, queries: ['台股'] });
  // Earlier copy arrives on a subsequent run.
  now = LATER;
  rows = [row('501', 'earlier_orig', '2026-11-01T01:00:00+0000', `${COPY} 預計 2027年3月量產`)];
  await syncThreads(context, { accessToken: TOKEN, queries: ['台股'] });

  const stored = posts(context.dataDir);
  assert.equal(stored.find((r) => r.id === '501')?.repost, null);
  assert.deepEqual(stored.find((r) => r.id === '502')?.repost, {
    kind: 'duplicate',
    of: 'https://www.threads.com/@earlier_orig/post/C501x',
  });
  // The earlier publication cannot rewrite results from before the desk saw it.
  assert.deepEqual(readThreadsMentions(context.dataDir, '2026-12-10').get('2368')?.map((m) => m.source), ['threads:@later_copy']);
  // Older than 30 days, but the dated catalyst keeps the known original.
  const mentions = readThreadsMentions(context.dataDir, '2026-12-11');
  assert.deepEqual(mentions.get('2368')?.map((m) => m.source), ['threads:@earlier_orig']);
});

test('CLI `sources threads` honors context.env token and reports missing-token gap', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-threads-cli-')));
  const dataDir = path.join(root, 'desk');
  const stateDir = path.join(root, 'state');
  const out: string[] = [];
  const err: string[] = [];
  const missingCode = await runDeskCli(['sources', 'threads'], {
    env: { DESK_DATA_DIR: dataDir, DESK_LOGIN_STATE_DIR: stateDir },
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    now: () => NOW,
  });
  assert.equal(missingCode, 1);
  assert.match(out.join('\n'), /FAIL threads:keyword_search\s+Threads: token_missing/u);

  const okOut: string[] = [];
  const okCode = await runDeskCli(['sources', 'threads'], {
    env: { DESK_DATA_DIR: dataDir, DESK_LOGIN_STATE_DIR: stateDir, [THREADS_TOKEN_ENV]: TOKEN },
    stdout: (line) => okOut.push(line),
    stderr: (line) => err.push(line),
    now: () => NOW,
    fetch: (async (input: string) => {
      if (input.includes('openapi')) {
        const pad = Array.from({ length: 500 }, (_, i) => {
          const code = String(1100 + i);
          return { 公司代號: code, 公司簡稱: `測${code}`, SecuritiesCompanyCode: code, CompanyAbbreviation: `測${code}` };
        });
        return Response.json([...MASTER, ...pad]);
      }
      const url = new URL(input);
      if (url.pathname === '/v1.0/me') return Response.json({ id: '9', username: OWNER });
      if (url.pathname === '/v1.0/keyword_search') {
        return Response.json({
          data: url.searchParams.get('q') === '台股'
            ? [row('601', 'public_user', '2026-12-09T01:00:00+0000', '台積電(2330) 法說會')]
            : [],
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch,
  });
  assert.equal(okCode, 0, okOut.join('\n'));
  assert.match(okOut.join('\n'), /ok\s+threads:keyword_search/u);
});
