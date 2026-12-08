import assert from 'node:assert/strict';
import test from 'node:test';
import { catalystInWindow, evaluateMention, extractCatalysts, type Catalyst } from './freshness.ts';

const AS_OF = '2026-12-08';
const day = (date: string): Catalyst => ({ date, precision: 'day', keyword: '量產' });
const judge = (originalDate: string, catalysts: Catalyst[] = [], repost = false) =>
  evaluateMention({ originalDate, repost, catalysts }, AS_OF);

test('#412 P1-2: a mention counts for 30 days from original publication', () => {
  assert.deepEqual(judge('2026-12-08'), { counts: true, reason: 'within_window' });
  assert.deepEqual(judge('2026-11-08'), { counts: true, reason: 'within_window' });
  assert.deepEqual(judge('2026-11-07'), { counts: false, reason: 'stale' });
  assert.equal(judge('2026-12-09').counts, false, 'nothing from after the as-of day');
});

test('#412 P1-2: a 14-month-old post is not admitted, a catalyst 3 months ahead is not dropped', () => {
  assert.equal(judge('2025-10-08').counts, false);
  assert.equal(judge('2025-10-08', [day('2025-12-01')]).counts, false, 'a catalyst already past does not revive it');
  assert.deepEqual(judge('2025-10-08', [day('2027-03-08')]), { counts: true, reason: 'dated_catalyst' });
});

test('#412 P1-2: the catalyst window is the next six months from the as-of day', () => {
  assert.equal(catalystInWindow(day(AS_OF), AS_OF), true);
  assert.equal(catalystInWindow(day('2027-06-08'), AS_OF), true);
  assert.equal(catalystInWindow(day('2027-06-09'), AS_OF), false);
  assert.equal(catalystInWindow(day('2026-12-07'), AS_OF), false);
  assert.equal(catalystInWindow({ date: '2026-12-01', precision: 'month', keyword: '量產' }, AS_OF), true);
  assert.equal(catalystInWindow({ date: '2026-11-01', precision: 'month', keyword: '量產' }, AS_OF), false);
});

test('#412 P1-2: a repost is never new attention, however recent or catalysed', () => {
  assert.deepEqual(judge('2026-12-07', [day('2027-01-10')], true), { counts: false, reason: 'repost' });
});

test('only explicit dates beside a catalyst are extracted', () => {
  const dates = (text: string) => extractCatalysts(text, '2026-11-20').map((item) => `${item.date}:${item.precision}`);
  assert.deepEqual(dates('新廠 2027/3/15 投產'), ['2027-03-15:day']);
  assert.deepEqual(dates('預計2027年3月量產'), ['2027-03-01:month']);
  assert.deepEqual(dates('12月29日動工'), ['2026-12-29:day']);
  assert.deepEqual(dates('1/15(五)法說'), ['2027-01-15:day']);
  assert.deepEqual(dates('明年4月左右量產'), ['2027-04-01:month']);
  assert.deepEqual(dates('預計12月出貨'), ['2026-12-01:month']);
  assert.deepEqual(dates('11月12日公布財報'), ['2026-11-12:day'], 'a recent past date stays in the past');
  for (const vague of ['明年下半年量產', '2027年第一季放量', '2027~2030年擴產', '占比約 2/3，持續出貨', '2027年3月天氣很好', '發文時間：2026.11.20 公布']) {
    assert.deepEqual(dates(vague), [], vague);
  }
});
