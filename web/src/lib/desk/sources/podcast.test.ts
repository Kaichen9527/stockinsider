/**
 * Synthetic feed, transcripts and audio only. No real episode text.
 */
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDeskCli } from '../cli/index.ts';
import { ensureDeskDataDir, type DeskDataDir } from '../core/data-dir.ts';
import { SOURCE_CONNECTORS } from './index.ts';
import { parsePodcastFeed } from './podcast-feed.ts';
import {
  ACTIVE_PODCAST_SHOWS,
  PODCAST_SHOWS,
  analyzeTranscript,
  readPodcastMentions,
  syncPodcasts,
  validateSegments,
  type PodcastEpisodeRecord,
  type PodcastLocalTools,
  type PodcastShow,
  type TranscriptSegment,
} from './podcast.ts';
import { buildSymbolIndex } from './symbols.ts';
import type { SourceContext } from './telegram.ts';

const NOW = new Date('2026-12-08T06:00:00Z');
const SHOW: PodcastShow = { id: 'gooaye', label: '股癌', feedUrl: 'https://feeds.example.test/gooaye.xml', enabled: true };

const item = (episode: number, guid: string, date: string, extra = '') => `<item>
<title><![CDATA[EP${episode} | 合成]]></title>
<description><![CDATA[<p>節目說明 <guid>not-a-guid</guid> 台積電</p>]]></description>
<link>https://player.example.test/episodes/${guid}</link>
<guid isPermaLink="false">${guid}</guid>
<pubDate>${date}</pubDate>
<enclosure url="https://audio.example.test/${guid}.mp3?timestamp=1&amp;x=2" length="1" type="audio/mpeg"/>
<itunes:duration>3049</itunes:duration>${extra}
</item>`;

const FEED = `<?xml version="1.0"?><rss version="2.0"><channel><title>合成節目</title>
${item(719, 'g719', 'Wed, 02 Dec 2026 07:07:37 GMT', '<itunes:episode>719</itunes:episode>')}
${item(718, 'g718', 'Sat, 28 Nov 2026 08:31:25 GMT')}
${item(717, 'g717', 'Wed, 25 Nov 2026 07:57:33 GMT')}
${item(700, 'g700', 'Sun, 20 Sep 2026 07:00:00 GMT')}
<item><title>broken</title><guid>gx</guid><pubDate>Mon, 30 Nov 2026 00:00:00 GMT</pubDate></item>
</channel></rss>`;

const MASTER = [
  { 公司代號: '2330', 公司簡稱: '台積電', SecuritiesCompanyCode: '2317', CompanyAbbreviation: '鴻海' },
  { 公司代號: '2368', 公司簡稱: '金像電' },
  { 公司代號: '2454', 公司簡稱: '聯發科' },
];

/** Simplified -> Traditional for the handful of characters the fixtures use. */
const S2T: Record<string, string> = { 们: '們', 积: '積', 鸿: '鴻', 联: '聯', 发: '發', 电: '電', 说: '說', 觉: '覺', 个: '個', 产: '產' };
const toTraditional = (text: string) => [...text].map((char) => S2T[char] ?? char).join('');

const LEGACY_717: TranscriptSegment[] = [
  { start: 0, end: 4.2, text: '欢迎收听,我们今天聊聊' },
  { start: 990.1, end: 995, text: '台积电这一季' },
  { start: 1000, end: 1004, text: '台积电还是很强' },
  { start: 2070.3, end: 2081.1, text: '再说一次台积电' },
  { start: 2100, end: 2104, text: '那个 2368 我觉得' },
];

const LOCAL_TRANSCRIPTS: Record<string, TranscriptSegment[]> = {
  'AUDIO-g719': [
    { start: 0, end: 5, text: '合成開場' },
    { start: 60, end: 66, text: '金像電(2368)預計2027年3月量產' },
    { start: 120, end: 125, text: '联发科跟鸿海' },
  ],
  'AUDIO-g718': [{ start: 0, end: 5, text: '今天不聊個股' }],
};

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');

function writeImport(dir: string, episode: number, segments: TranscriptSegment[], receipt: Record<string, unknown>) {
  fs.writeFileSync(
    path.join(dir, `gooaye-ep${episode}-transcript.private.json`),
    JSON.stringify({ episode: `EP${episode}`, model: 'mlx-community/whisper-large-v3-turbo-4bit@test', audioSha256: 'a'.repeat(64), segments }),
  );
  fs.writeFileSync(path.join(dir, `gooaye-ep${episode}-receipt.json`), JSON.stringify(receipt));
}

function harness(options: { failTranscribe?: string; feed?: string } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-podcast-')));
  const importDir = path.join(root, 'import');
  fs.mkdirSync(importDir);
  writeImport(importDir, 717, LEGACY_717, { feed: SHOW.feedUrl, audioSha256: 'a'.repeat(64), publication: 'Wed, 25 Nov 2026 07:57:33 GMT' });
  const requested: string[] = [];
  const calls = { transcribe: [] as string[], convert: 0 };
  const fakeFetch = (async (input: string) => {
    requested.push(input);
    if (input.includes('openapi')) return Response.json(MASTER);
    if (input === SHOW.feedUrl) return new Response(options.feed ?? FEED);
    const audio = /audio\.example\.test\/(g\d+)\.mp3/u.exec(input)?.[1];
    if (audio) return new Response(`AUDIO-${audio}`);
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  const tools: PodcastLocalTools = {
    async transcribe(audioFile) {
      const content = fs.readFileSync(audioFile, 'utf8');
      calls.transcribe.push(content);
      if (options.failTranscribe === content) throw new Error('local_helper_transcribe_failed_1');
      return { model: 'mlx-whisper:test', segments: LOCAL_TRANSCRIPTS[content] ?? [{ start: 0, end: 1, text: '空' }] };
    },
    async toTraditional(texts) {
      calls.convert += 1;
      return texts.map(toTraditional);
    },
  };
  const context: SourceContext = {
    dataDir: ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } }),
    fetch: fakeFetch,
    now: () => NOW,
    minMasterRowsPerBoard: 1,
    podcastTools: tools,
    podcastImportDir: importDir,
  };
  return { context, requested, calls, importDir };
}

const readJson = <T>(dataDir: DeskDataDir, relative: string) =>
  JSON.parse(fs.readFileSync(path.join(dataDir, relative), 'utf8')) as T;
const episodes = (dataDir: DeskDataDir) => readJson<PodcastEpisodeRecord[]>(dataDir, 'sources/podcast/episodes/gooaye.json');

test('the feed parser reads episode metadata and skips items without audio', () => {
  const feed = parsePodcastFeed(FEED);
  assert.equal(feed.unreadable, 1);
  assert.deepEqual(
    feed.items.map((entry) => [entry.guid, entry.episode]),
    [['g719', 719], ['g718', 718], ['g717', 717], ['g700', 700]],
  );
  assert.equal(feed.items[0].audioUrl, 'https://audio.example.test/g719.mp3?timestamp=1&x=2');
  assert.equal(feed.items[0].publishedAt, '2026-12-02T07:07:37.000Z');
  assert.equal(feed.items[0].durationSeconds, 3049);
  assert.equal(feed.items[0].title, 'EP719 | 合成');
  assert.throws(() => parsePodcastFeed('<html></html>'), /feed_not_rss/u);
});

test('only 股癌 is active; 投資癮 and 財報狗 are registered but off', () => {
  assert.deepEqual(ACTIVE_PODCAST_SHOWS.map((show) => show.id), ['gooaye']);
  assert.deepEqual(PODCAST_SHOWS.map((show) => show.id), ['gooaye', 'wealtholic', 'statementdog']);
  assert.ok(SOURCE_CONNECTORS.some((connector) => connector.id === 'podcast'));
});

test('a transcript with bad or unordered timecodes is rejected as a unit', () => {
  assert.throws(() => validateSegments([]), /transcript_empty/u);
  assert.throws(() => validateSegments([{ start: 2, end: 1, text: 'x' }]), /transcript_bad_timecode/u);
  assert.throws(() => validateSegments([{ start: 5, end: 6, text: 'x' }, { start: 1, end: 2, text: 'y' }]), /transcript_unordered/u);
  assert.throws(() => validateSegments([{ start: 0, end: 1 }]), /transcript_bad_text/u);
  assert.equal(validateSegments([{ start: 0, end: 0, text: '' }, { start: 0, end: 3, text: 'a' }]).length, 2);
});

test('spoken stocks keep their first time range; bare spoken numbers are not codes', () => {
  const index = buildSymbolIndex([
    { symbol: '2330', name: '台積電', board: 'TWSE' },
    { symbol: '2368', name: '金像電', board: 'TWSE' },
  ]);
  const result = analyzeTranscript(LEGACY_717.map((segment) => ({ ...segment, text: toTraditional(segment.text) })), index, '2026-11-25');
  assert.deepEqual(result.symbols, [
    {
      symbol: '2330',
      firstStart: 990.1,
      firstEnd: 1004,
      cueCount: 3,
      ranges: [
        { start: 990.1, end: 1004 },
        { start: 2070.3, end: 2081.1 },
      ],
    },
  ]);
  assert.deepEqual(result.unresolved, [{ token: '2368', reason: 'bare_number', candidates: ['2368'], count: 1 }]);
  // Ordinary words that are also company names do not count without their code.
  const words = buildSymbolIndex([
    { symbol: '2504', name: '國產', board: 'TWSE' },
    { symbol: '2362', name: '藍天', board: 'TWSE' },
  ]);
  const spoken = [{ start: 0, end: 2, text: '他們自己國產的晶片' }, { start: 3, end: 5, text: '如果這週大選藍天變綠地' }];
  assert.deepEqual(analyzeTranscript(spoken, words, '2026-11-28').symbols, []);
  // Before conversion the Simplified text matches nothing.
  assert.deepEqual(analyzeTranscript(LEGACY_717, index, '2026-11-25').symbols, []);
});

test('股癌 sync imports the earlier transcript, transcribes the newest episode locally and keeps text private', async () => {
  const h = harness();
  const [line] = await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 1 });
  assert.equal(line.source, 'podcast:gooaye');
  assert.equal(line.ok, false, 'one unreadable feed item is reported');
  assert.match(line.detail, /^股癌: 2\/3 episodes since 2026-10-24 transcribed \(1 imported, 1 transcribed locally this run, 1 pending at 1 per run\)/u);
  assert.match(line.detail, /problems: unreadable_feed_items_1$/u);
  assert.deepEqual(h.calls.transcribe, ['AUDIO-g719'], 'EP717 is imported, not transcribed again; EP700 is outside the window');

  const records = episodes(h.context.dataDir);
  assert.deepEqual(records.map((record) => record.episode), [717, 719]);
  const [ep717, ep719] = records;
  assert.equal(ep717.transcription.origin, 'imported');
  assert.equal(ep717.transcription.segmentCount, LEGACY_717.length);
  assert.equal(ep717.audioSha256, 'a'.repeat(64));
  assert.equal(
    ep717.transcription.sourceSha256,
    sha256(fs.readFileSync(path.join(h.importDir, 'gooaye-ep717-transcript.private.json'), 'utf8')),
  );
  assert.equal(ep717.url, 'https://player.example.test/episodes/g717');
  assert.deepEqual(ep717.symbols.map((entry) => [entry.symbol, entry.firstStart, entry.firstEnd]), [['2330', 990.1, 1004]]);

  assert.equal(ep719.transcription.origin, 'local');
  assert.equal(ep719.transcription.model, 'mlx-whisper:test');
  assert.equal(ep719.audioSha256, sha256('AUDIO-g719'));
  assert.deepEqual(ep719.symbols.map((entry) => [entry.symbol, entry.firstStart]), [['2368', 60], ['2317', 120], ['2454', 120]]);
  assert.deepEqual(ep719.catalysts, [{ date: '2027-03-01', precision: 'month', keyword: '量產', symbols: ['2368'] }]);

  // Records carry no transcript text; the Traditional text lives only in the transcript store.
  const recordFile = fs.readFileSync(path.join(h.context.dataDir, 'sources/podcast/episodes/gooaye.json'), 'utf8');
  for (const phrase of ['這一季', '还是很强', '合成開場', '我覺得']) assert.ok(!recordFile.includes(phrase), phrase);
  const stored = readJson<{ segments: TranscriptSegment[]; script: string }>(h.context.dataDir, 'sources/podcast/transcripts/gooaye/g717.json');
  assert.equal(stored.segments[1].text, '台積電这一季');
  assert.equal(stored.script, 'zh-Hant (OpenCC s2twp)');
  assert.equal(ep717.transcriptSha256, sha256(stored.segments.map((segment) => segment.text).join('\n')));

  // The audio is not kept.
  assert.deepEqual(fs.readdirSync(path.join(h.context.dataDir, 'sources/podcast/audio/gooaye')), []);

  // Second run: next pending episode only; nothing re-imported or re-transcribed.
  const [again] = await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 1 });
  assert.match(again.detail, /3\/3 episodes since 2026-10-24 transcribed \(0 imported, 1 transcribed locally this run\)/u);
  assert.deepEqual(h.calls.transcribe, ['AUDIO-g719', 'AUDIO-g718']);
  assert.deepEqual(episodes(h.context.dataDir).map((record) => record.episode), [717, 718, 719]);
});

test('mentions point at the first spoken second and follow the 30-day rule', async () => {
  const h = harness();
  await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 1 });
  const fresh = readPodcastMentions(h.context.dataDir, '2026-12-08', [SHOW]);
  assert.deepEqual([...fresh.keys()].sort(), ['2317', '2330', '2368', '2454']);
  assert.deepEqual(fresh.get('2330'), [
    { source: 'podcast:gooaye', publishedAt: '2026-11-25T07:57:33.000Z', url: 'https://player.example.test/episodes/g717#t=990' },
  ]);
  // 2027-01-20: both episodes are older than 30 days; only 2368 has a dated catalyst ahead.
  assert.deepEqual([...readPodcastMentions(h.context.dataDir, '2027-01-20', [SHOW]).keys()], ['2368']);
});

test('a failed local transcription is a health failure and leaves no audio behind', async () => {
  const h = harness({ failTranscribe: 'AUDIO-g719' });
  const [line] = await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 2 });
  assert.equal(line.ok, false);
  assert.match(line.detail, /EP719:local_helper_transcribe_failed_1/u);
  assert.match(line.detail, /1 transcribed locally this run/u, 'the next episode is still transcribed');
  assert.deepEqual(episodes(h.context.dataDir).map((record) => record.episode), [717, 718]);
  assert.deepEqual(fs.readdirSync(path.join(h.context.dataDir, 'sources/podcast/audio/gooaye')), []);
});

test('an earlier transcript whose receipt does not match is not imported', async () => {
  const h = harness();
  writeImport(h.importDir, 718, LOCAL_TRANSCRIPTS['AUDIO-g718'], { feed: SHOW.feedUrl, audioSha256: 'b'.repeat(64) });
  writeImport(h.importDir, 716, LEGACY_717, { feed: 'https://other.example.test/feed.xml', audioSha256: 'a'.repeat(64) });
  const [line] = await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 0 });
  assert.match(line.detail, /import EP716:receipt_feed_mismatch/u);
  assert.match(line.detail, /import EP718:receipt_audio_hash_mismatch/u);
  assert.deepEqual(episodes(h.context.dataDir).map((record) => record.episode), [717]);
});

test('without local tools or with a broken feed the show is reported, not thrown', async () => {
  const h = harness({ feed: '<html>gone</html>' });
  const [broken] = await syncPodcasts(h.context, { shows: [SHOW] });
  assert.deepEqual([broken.ok, broken.detail], [false, '股癌: feed_not_rss']);
  const [missing] = await syncPodcasts({ ...h.context, podcastTools: undefined }, { shows: [SHOW] });
  assert.deepEqual([missing.ok, missing.detail], [false, '股癌: transcription_tools_unavailable']);
});

test('`desk sources podcast` passes the local tools through the CLI', async () => {
  const h = harness();
  const out: string[] = [];
  const code = await runDeskCli(['sources', 'podcast'], {
    env: { DESK_DATA_DIR: h.context.dataDir, DESK_PODCAST_IMPORT_DIR: h.importDir },
    now: () => NOW,
    fetch: h.context.fetch,
    stdout: (text) => out.push(text),
    stderr: (text) => out.push(text),
    podcastTools: h.context.podcastTools,
  });
  // The fake stock master is too small for the CLI's guard: a clean health failure, nothing transcribed.
  assert.equal(code, 1);
  assert.match(out.join('\n'), /^FAIL podcast:gooaye {2}股癌: stock_master_unavailable/mu);
  assert.deepEqual(h.calls.transcribe, []);
});

test('a missing local transcriber is found before any audio is downloaded', async () => {
  const h = harness();
  const tools = h.context.podcastTools!;
  const [line] = await syncPodcasts(
    {
      ...h.context,
      podcastTools: {
        ...tools,
        checkTranscriber() {
          throw new Error('whisper_model_missing: /nowhere');
        },
      },
    },
    { shows: [SHOW], maxNewTranscriptions: 3 },
  );
  assert.equal(line.ok, false);
  assert.match(line.detail, /transcription_skipped:whisper_model_missing: \/nowhere/u);
  assert.deepEqual(h.requested.filter((url) => url.includes('audio.example.test')), [], 'no audio fetched');
  assert.deepEqual(h.calls.transcribe, []);
  // The earlier transcript is still imported: conversion does not need the model.
  assert.deepEqual(episodes(h.context.dataDir).map((record) => record.episode), [717]);
});

test('one unreadable stored transcript is reported and the other episodes are kept', async () => {
  const h = harness();
  await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 1 });
  fs.writeFileSync(path.join(h.context.dataDir, 'sources/podcast/transcripts/gooaye/g719.json'), '{"broken');
  const [line] = await syncPodcasts(h.context, { shows: [SHOW], maxNewTranscriptions: 0 });
  assert.equal(line.ok, false);
  assert.match(line.detail, /stored g719\.json:/u);
  assert.deepEqual(episodes(h.context.dataDir).map((record) => record.episode), [717]);
});
