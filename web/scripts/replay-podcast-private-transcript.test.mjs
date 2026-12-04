import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { replayTranscript, rosterCodes, toTimedSegments } from './replay-podcast-private-transcript.mjs';

const roster = '日期,證券代號,證券名稱\n"1","2330","a"\n"1","00400A","b"\n"1","6488","c"\n';
const bytes = Buffer.from('{}');
const doc = segments => ({ episode: 'EP717', audioSha256: 'a'.repeat(64), segments });

test('roster keeps only four-digit ordinary codes', () => {
  assert.deepEqual([...rosterCodes(roster)].sort(), ['2330', '6488']);
});

test('marked roster code keeps its first spoken range and no text', () => {
  const result = replayTranscript(doc([
    { start: 1, end: 3, text: '先聊市場' },
    { start: 5, end: 9, text: '台股 2330 很重要' },
    { start: 10, end: 12, text: '標的 2330 再提一次' },
  ]), bytes, [roster]);
  assert.deepEqual(result.locators, [{ symbol: '2330', startSeconds: 5, endSeconds: 9 }]);
  assert.equal(result.status, 'locators_found');
  assert.equal(result.episode, 'EP717');
  assert.equal(result.candidateWrites, 0);
  assert.equal(JSON.stringify(result).includes('很重要'), false);
});

test('company names, US tickers, unlisted codes and numeric context never locate', () => {
  const result = replayTranscript(doc([
    { start: 0, end: 4, text: '輝達 NVDA 與台積電都被討論' },
    { start: 4, end: 8, text: '台股 9999 不在名冊' },
    { start: 8, end: 12, text: '標的 2330 元 與 台股 6488 點' },
  ]), bytes, [roster]);
  assert.deepEqual(result.locators, []);
  assert.equal(result.status, 'no_marked_roster_codes');
});

test('malformed, unordered or empty transcripts fail closed', () => {
  assert.throws(() => toTimedSegments({ segments: [] }), /transcript_segments_missing/);
  assert.throws(() => toTimedSegments(doc([{ start: 5, end: 5, text: 'x' }])), /transcript_segment_invalid/);
  assert.throws(() => toTimedSegments(doc([{ start: 5, end: 6, text: 'x' }, { start: 1, end: 2, text: 'y' }])), /transcript_segment_invalid/);
  assert.throws(() => replayTranscript(doc([{ start: 0, end: 1, text: 'x' }]), bytes, ['日期,代號\n']), /roster_empty/);
});

test('offset-clip segments with startSeconds/endSeconds keep absolute times and identity', () => {
  const result = replayTranscript({
    source: 'https://example.com/ep', publishedAt: 'Sun, 22 Nov 2026 06:36:24 GMT', episodeSha256: 'b'.repeat(64),
    segments: [
      { startSeconds: 360, endSeconds: 361.5, text: '開場' },
      { startSeconds: 368.26, endSeconds: 398.82, text: '台股 2330 現況' },
    ],
  }, bytes, [roster]);
  assert.deepEqual(result.locators, [{ symbol: '2330', startSeconds: 368.26, endSeconds: 398.82 }]);
  assert.equal(result.audioSha256, 'b'.repeat(64));
  assert.equal(result.source, 'https://example.com/ep');
  assert.equal(result.publishedAt, '2026-11-22T06:36:24Z');
  assert.equal(result.lastEndSeconds, 398.82);
  assert.throws(() => toTimedSegments({ segments: [{ startSeconds: 5, endSeconds: 5, text: 'x' }] }), /transcript_segment_invalid/);
});

test('receipt omits unsafe source URLs and malformed identity fields', () => {
  const segments = [{ startSeconds: 360, endSeconds: 361, text: '市場觀察' }];
  for (const source of [
    'https://user:synthetic-secret@example.com/ep',
    'https://example.com/ep?key=synthetic-secret',
    'https://example.com/ep#synthetic-secret',
    'https://example.com/ep?',
    'https://',
  ]) {
    const receipt = replayTranscript({
      source, episode: 'synthetic-secret', episodeSha256: 'synthetic-secret',
      publishedAt: '2026-02-30T00:00:00Z', segments,
    }, bytes, [roster]);
    assert.equal(receipt.source, null);
    assert.equal(receipt.episode, null);
    assert.equal(receipt.audioSha256, null);
    assert.equal(receipt.publishedAt, null);
    assert.equal(JSON.stringify(receipt).includes('synthetic-secret'), false);
  }
});

test('invalid transcript JSON exits without printing the private input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'podcast-replay-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const transcriptPath = join(dir, 'transcript.json');
  const rosterPath = join(dir, 'roster.csv');
  writeFileSync(transcriptPath, 'SYNTHETIC_PRIVATE_PHRASE');
  writeFileSync(rosterPath, roster);
  const script = fileURLToPath(new URL('./replay-podcast-private-transcript.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-strip-types', script, transcriptPath, rosterPath], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /transcript_json_invalid/);
  assert.doesNotMatch(result.stderr, /SYNTHETIC_PRIVATE_PHRASE/);
});
