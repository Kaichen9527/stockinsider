/**
 * Fixtures are synthetic pages that mimic the preview markup. No real post text.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureDeskDataDir, type DeskDataDir } from '../core/data-dir.ts';
import { runSourceSync } from './index.ts';
import { parseTelegramPage } from './telegram-page.ts';
import { readTelegramMentions, syncTelegram, type SourceContext, type TelegramPostRecord } from './telegram.ts';

const NOW = new Date('2026-12-08T06:00:00Z');
const CHANNELS = [
  { id: 'alpha', label: '甲' },
  { id: 'broken', label: '乙' },
  { id: 'beta', label: '丙' },
];

function message(channel: string, id: number, date: string, body: string, extra = ''): string {
  return `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="${channel}/${id}">
<div class="tgme_widget_message_bubble">${extra}
${body ? `<div class="tgme_widget_message_text js-message_text" dir="auto">${body}</div>` : ''}
<div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/${channel}/${id}"><time datetime="${date}T02:00:00+00:00" class="time">10:00</time></a></div>
</div></div></div>`;
}

const page = (...messages: string[]) => `<section class="tgme_channel_history js-message_history">${messages.join('\n')}</section>`;

const forwarded =
  '<div class="tgme_widget_message_forwarded_from accent_color">Forwarded from&nbsp;<a class="tgme_widget_message_forwarded_from_name" href="https://t.me/origin/7"><span dir="auto">示例來源</span></a></div>';
const reply = '<a class="tgme_widget_message_reply"><div class="tgme_widget_message_text js-message_reply_text">引用台積電</div></a>';
const COPY = '這是一段用於測試重複貼文辨識的合成內容，提到鴻海(2317)的示例敘述，長度超過三十個字。';

const PAGES: Record<string, string> = {
  'https://t.me/s/alpha': page(
    message('alpha', 30, '2026-12-05', '合成樣本<br/><b>金像電(2368)</b>&amp;示例', reply),
    message('alpha', 31, '2026-12-06', '合成轉貼：台積電示例', forwarded),
    message('alpha', 32, '2026-12-07', ''),
  ),
  'https://t.me/s/alpha?before=30': page(
    message('alpha', 10, '2026-09-01', '合成舊文：台積電(2330) 預計2027年2月量產示例'),
    message('alpha', 11, '2026-09-02', '合成舊文：鴻海示例，沒有日期'),
    message('alpha', 12, '2026-10-01', COPY),
  ),
  'https://t.me/s/broken': '<div class="tgme_page_title">contact page</div>',
  'https://t.me/s/beta': page(message('beta', 5, '2026-12-07', COPY)),
  'https://t.me/s/beta?before=5': page(),
  'https://t.me/origin/7?embed=1': message('origin', 7, '2026-08-15', '原文'),
};

const MASTER = [
  { 公司代號: '2330', 公司簡稱: '台積電', SecuritiesCompanyCode: '2317', CompanyAbbreviation: '鴻海' },
  { 公司代號: '2368', 公司簡稱: '金像電' },
];

function harness(pages: Record<string, string> = PAGES) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-telegram-')));
  const requested: string[] = [];
  const fakeFetch = (async (input: string) => {
    requested.push(input);
    if (input.includes('openapi')) return Response.json(MASTER);
    return input in pages ? new Response(pages[input]) : new Response('', { status: 503 });
  }) as unknown as typeof fetch;
  const context: SourceContext = {
    dataDir: ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } }),
    fetch: fakeFetch,
    now: () => NOW,
    sleep: async () => {},
    minMasterRowsPerBoard: 1,
  };
  return { context, requested };
}

const readJson = <T>(dataDir: DeskDataDir, relative: string) =>
  JSON.parse(fs.readFileSync(path.join(dataDir, relative), 'utf8')) as T;
const records = (dataDir: DeskDataDir, channel: string) =>
  readJson<TelegramPostRecord[]>(dataDir, `sources/telegram/posts/${channel}.json`);

test('the parser reads id, time, body text and forward origin, and skips quoted replies', () => {
  const { posts } = parseTelegramPage(PAGES['https://t.me/s/alpha'], 'alpha');
  assert.deepEqual(posts.map((post) => post.id), [30, 31, 32]);
  assert.equal(posts[0].publishedAt, '2026-12-05T02:00:00.000Z');
  assert.equal(posts[0].text, '合成樣本\n金像電(2368)&示例');
  assert.deepEqual(posts[1].forwardedFrom, { name: '示例來源', url: 'https://t.me/origin/7' });
  assert.equal(posts[2].text, '');
});

test('a sync pages back to the window, survives a broken channel and keeps raw text apart', async () => {
  const { context, requested } = harness();
  const health = await syncTelegram(context, CHANNELS);

  assert.deepEqual(health.map((line) => [line.source, line.ok]), [
    ['telegram:alpha', true],
    ['telegram:broken', false],
    ['telegram:beta', true],
  ]);
  assert.match(health[1].detail, /no_messages_parsed_page_unavailable_or_changed/u);
  assert.ok(requested.includes('https://t.me/s/alpha?before=30'));
  assert.ok(!requested.includes('https://t.me/s/alpha?before=10'), 'stops once older than the 45-day look-back');
  assert.deepEqual(readJson(context.dataDir, 'sources/telegram/health.json'), health);

  const alpha = records(context.dataDir, 'alpha');
  const first = alpha.find((record) => record.id === 30)!;
  assert.equal(first.publishedAt, '2026-12-05T02:00:00.000Z');
  assert.match(first.textHash, /^[0-9a-f]{64}$/u);
  assert.deepEqual(first.symbols, ['2368']);
  assert.doesNotMatch(JSON.stringify(alpha), /合成/u, 'post records hold no source text');
  const raw = readJson<Record<string, { text: string }>>(context.dataDir, 'sources/telegram/raw/alpha.json');
  assert.match(raw['30'].text, /合成樣本/u);
});

test('forwards and copies keep the original date and add no new attention', async () => {
  const { context } = harness();
  await syncTelegram(context, CHANNELS);

  const forward = records(context.dataDir, 'alpha').find((record) => record.id === 31)!;
  assert.equal(forward.originalPublishedAt, '2026-08-15T02:00:00.000Z');
  assert.deepEqual(forward.repost, { kind: 'forward', of: 'https://t.me/origin/7' });
  const copy = records(context.dataDir, 'beta')[0];
  assert.deepEqual(copy.repost, { kind: 'duplicate', of: 'https://t.me/alpha/12' });
  assert.equal(copy.originalPublishedAt, '2026-10-01T02:00:00.000Z');

  const mentions = readTelegramMentions(context.dataDir, '2026-12-08', CHANNELS);
  // 2368: recent. 2330: old post with a catalyst ahead (the recent forward adds nothing).
  assert.deepEqual([...mentions.keys()].sort(), ['2330', '2368']);
  assert.deepEqual(mentions.get('2330')!.map((item) => item.url), ['https://t.me/alpha/10']);
  // 2317: only an old post without a catalyst, an old original and its fresh copy.
  assert.equal(mentions.has('2317'), false);
});

test('a second run keeps history and a failed page keeps what was read', async () => {
  const { context } = harness();
  await syncTelegram(context, CHANNELS);
  const { context: next } = harness({ 'https://t.me/s/alpha': PAGES['https://t.me/s/alpha'] });
  const health = await syncTelegram({ ...next, dataDir: context.dataDir }, [CHANNELS[0]]);

  assert.equal(health[0].ok, false);
  assert.match(health[0].detail, /http_503 \(3 posts kept\)/u);
  assert.deepEqual(records(context.dataDir, 'alpha').map((record) => record.id), [10, 11, 12, 30, 31, 32]);
});

test('changed markup is a source-health failure', async () => {
  const noText = page(message('alpha', 1, '2026-12-01', '').replace('data-post="alpha/1"', 'data-post="alpha/1" x'));
  const { context } = harness({ 'https://t.me/s/alpha': noText });
  const health = await syncTelegram(context, [CHANNELS[0]]);
  assert.equal(health[0].ok, false);
  assert.match(health[0].detail, /no_message_text_page_changed/u);
});

test('a connector that throws becomes a health line and the next one still runs', async () => {
  const { context } = harness();
  const lines = await runSourceSync(context, [
    { id: 'boom', sync: async () => { throw new Error('exploded'); } },
    { id: 'fine', sync: async () => [{ source: 'fine', ok: true, checkedAt: 'x', detail: 'ok' }] },
  ]);
  assert.deepEqual(lines.map((line) => [line.source, line.ok]), [['boom', false], ['fine', true]]);
});
