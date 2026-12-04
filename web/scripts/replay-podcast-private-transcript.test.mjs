import assert from 'node:assert/strict';
import test from 'node:test';
import { replayTranscript, rosterCodes, toTimedSegments } from './replay-podcast-private-transcript.mjs';

const roster = '日期,證券代號,證券名稱\n"1","2330","a"\n"1","00400A","b"\n"1","6488","c"\n';
const bytes = Buffer.from('{}');
const doc = segments => ({ episode: 'EPX', audioSha256: 'a'.repeat(64), segments });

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
    source: 'https://example.com/ep', episodeSha256: 'b'.repeat(64),
    segments: [
      { startSeconds: 360, endSeconds: 361.5, text: '開場' },
      { startSeconds: 368.26, endSeconds: 398.82, text: '台股 2330 現況' },
    ],
  }, bytes, [roster]);
  assert.deepEqual(result.locators, [{ symbol: '2330', startSeconds: 368.26, endSeconds: 398.82 }]);
  assert.equal(result.audioSha256, 'b'.repeat(64));
  assert.equal(result.source, 'https://example.com/ep');
  assert.equal(result.lastEndSeconds, 398.82);
  assert.throws(() => toTimedSegments({ segments: [{ startSeconds: 5, endSeconds: 5, text: 'x' }] }), /transcript_segment_invalid/);
});
