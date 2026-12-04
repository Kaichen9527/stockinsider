import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewSpokenCues } from './podcast-spoken-cue-review.ts';

const symbols = new Set(['2330', '2317', '3711']);
const segments = [
  { startSeconds: 1410, endSeconds: 1430, text: '主持人討論新加坡營收是否全部視為中國使用，這只是假設。' },
  { startSeconds: 1430, endSeconds: 1454, text: '最終算力使用方未驗證，不能視為公司揭露。' },
  { startSeconds: 1512.32, endSeconds: 1551.7, text: '算力管制會先影響資料中心，以甲骨文與 NVIDIA 為例。' },
  { startSeconds: 1600, endSeconds: 1620, text: '台股 2330 在 2026 年第三季的毛利率與 3 倍估值無關。' },
];

test('US and industry commentary keeps timing but yields no Taiwan candidate', () => {
  const review = reviewSpokenCues(segments, [
    { startSeconds: 1410, endSeconds: 1454, kind: 'host_opinion', qualifiedTaiwanCandidate: false },
    { startSeconds: 1512.32, endSeconds: 1551.7, kind: 'host_opinion', qualifiedTaiwanCandidate: false },
  ], symbols);
  assert.equal(review.qualifiedCandidates, 0);
  assert.deepEqual(review.cues.map((c) => [c.startSeconds, c.endSeconds, c.segments, c.taiwanStockMentions]), [
    [1410, 1454, 2, 0], [1512.32, 1551.7, 1, 0],
  ]);
  assert.equal(JSON.stringify(review).includes('甲骨文'), false);
});

test('an explicit Taiwan stock code inside its own cue window qualifies, and mislabelling fails closed', () => {
  const cue = { startSeconds: 1600, endSeconds: 1620, kind: 'host_opinion' as const };
  assert.equal(reviewSpokenCues(segments, [{ ...cue, qualifiedTaiwanCandidate: true }], symbols).qualifiedCandidates, 1);
  assert.throws(() => reviewSpokenCues(segments, [{ ...cue, qualifiedTaiwanCandidate: false }], symbols), /candidate_mismatch/u);
  assert.throws(() => reviewSpokenCues(segments, [{ startSeconds: 1410, endSeconds: 1454, kind: 'host_opinion', qualifiedTaiwanCandidate: true }], symbols), /candidate_mismatch/u);
});

test('cues with invalid, reversed or segment-free windows are rejected', () => {
  const base = { kind: 'host_opinion' as const, qualifiedTaiwanCandidate: false };
  assert.throws(() => reviewSpokenCues(segments, [{ ...base, startSeconds: 20, endSeconds: 10 }], symbols), /invalid_time/u);
  assert.throws(() => reviewSpokenCues(segments, [{ ...base, startSeconds: -1, endSeconds: 10 }], symbols), /invalid_time/u);
  assert.throws(() => reviewSpokenCues(segments, [{ ...base, startSeconds: 100, endSeconds: 200 }], symbols), /without_segments/u);
  assert.throws(() => reviewSpokenCues(segments, [{ ...base, kind: 'chapter' as never, startSeconds: 1410, endSeconds: 1454 }], symbols), /invalid_time/u);
});
