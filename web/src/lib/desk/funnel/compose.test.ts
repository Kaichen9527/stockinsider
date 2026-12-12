/** Funnel synthesis: Top N ordering and cut, gate counts, momentum-only, cash label, snapshot entries/exits, policy changes, source health. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DESK_POLICY, DESK_POLICY_VERSION } from '../core/policy.ts';
import type { DeskSnapshot } from '../core/types.ts';
import { composeDailyReport, type FunnelInputs } from './compose.ts';
import { cheapDoc, D, documents, exposureDoc, meta, PREV, symbols, type Spec } from './fixtures.test-fixture.ts';
import { renderDailyReport } from './render.ts';

const generatedAt = new Date('2026-12-07T13:40:00Z');

function inputs(specs: Spec[], overrides: Partial<FunnelInputs> = {}, docOptions: Parameters<typeof documents>[1] = {}): FunnelInputs {
  return {
    tradingDate: D, generatedAt, exposure: exposureDoc(), ...documents(specs, docOptions), cheapValue: cheapDoc(),
    sourceHealth: [{ id: 'telegram', lines: [{ source: 'telegram:Gooaye', ok: true, checkedAt: `${D}T21:00:00+08:00`, detail: 'ok' }] }],
    plannedSources: [{ id: 'ptt', card: 'STOCK-506' }], previousSnapshot: null, ...overrides,
  };
}


test('no stock passes: empty Top 10 and the shortfall names the exclusion count at every gate', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2001', upside: 0.05 }, { symbol: '2002', upside: null }, { symbol: '2003', upside: 0.3, score: null }, { symbol: '2004', upside: 0.4, eligible: false }]));
  assert.deepEqual(report.top10, []);
  assert.deepEqual(report.excludedByGate, { launched: 100, valuation: 1, valuation_gate: 1, timing: 1, tradable: 1, rank: 0 });
  assert.deepEqual(report.funnel, { scanned: 104, launched: 4, valued: 3, passedValuationGate: 2, timed: 1, tradable: 0, listed: 0 });
  assert.match(report.shortfall!, /只有 0 檔通過全部關卡（名額 10 檔）/u);
  assert.match(report.shortfall!, /未發動.* 100；估值無法計算.* 1；基準上檔未達門檻 1；技術面歷史不足，無法排序 1；處置、暫停交易或當日無成交 1/u);
  assert.match(renderDailyReport(report), /今日沒有股票通過全部關卡/u);
});

test('first run vs. an unchanged list: the entry/exit section never claims a comparison that did not happen', () => {
  const first = composeDailyReport(inputs([{ symbol: '2001', upside: 0.05 }])).report;
  assert.equal(first.previousDate, null);
  const firstMd = renderDailyReport(first);
  assert.match(firstMd, /首份快照/u);
  assert.doesNotMatch(firstMd, /與前一份快照相同/u);

  const previous = { ...meta('desk-snapshot'), tradingDate: PREV, kind: 'desk-snapshot', previousDate: null, members: [], entered: [], exited: [] } as unknown as DeskSnapshot;
  const same = composeDailyReport(inputs([{ symbol: '2001', upside: 0.05 }], { previousSnapshot: previous })).report;
  assert.equal(same.previousDate, PREV);
  assert.match(renderDailyReport(same), /比對 2026-12-04 快照。\n與前一份快照相同，無進退榜。/u);
});

test('one stock passes: listed alone with rank 1, shortfall still stated', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2, score: 60 }]));
  assert.deepEqual(report.top10.map((entry) => [entry.rank, entry.symbol]), [[1, '2330']]);
  assert.match(report.shortfall!, /只有 1 檔/u);
  const entry = report.top10[0];
  assert.equal(entry.since, D);
  assert.deepEqual(entry.entryZone, { low: 97, high: 100 });
  assert.deepEqual(entry.stop, { price: 94, atr: 3 });
  assert.ok(entry.reasons.includes('今日新進榜'));
});

test('exactly ten pass: all listed, no shortfall, no rank exclusion', () => {
  const { report } = composeDailyReport(inputs(symbols(10).map((symbol, i) => ({ symbol, upside: 0.2, score: 50 + i }))));
  assert.equal(report.top10.length, 10);
  assert.equal(report.shortfall, null);
  assert.equal(report.excludedByGate.rank, 0);
  assert.deepEqual(report.top10.map((entry) => entry.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(report.top10[0].symbol, '1109', 'highest timing score first');
});

test('more than ten pass: cut at ten by timing score, the rest counted at the rank gate', () => {
  const { report } = composeDailyReport(inputs(symbols(13).map((symbol, i) => ({ symbol, upside: 0.2, score: 40 + i }))));
  assert.equal(report.top10.length, 10);
  assert.deepEqual(report.top10.map((entry) => entry.symbol), symbols(13).slice(3).reverse());
  assert.equal(report.excludedByGate.rank, 3);
  assert.equal(report.funnel.listed, 10);
  assert.equal(report.shortfall, null);
});

test('ties: equal timing falls back to higher base upside, equal upside to symbol order', () => {
  const { report } = composeDailyReport(inputs([
    { symbol: '3003', upside: 0.2, score: 70 },
    { symbol: '3001', upside: 0.2, score: 70 },
    { symbol: '3002', upside: 0.35, score: 70 },
    { symbol: '3004', upside: 0.5, score: 69 },
  ]));
  assert.deepEqual(report.top10.map((entry) => entry.symbol), ['3002', '3001', '3003', '3004']);
});

test('valuation null goes to momentum-only, never into the Top 10, whatever its chart', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '4001', upside: null }, { symbol: '4002', upside: 0.16, score: 10 }]));
  assert.deepEqual(report.top10.map((entry) => entry.symbol), ['4002']);
  assert.deepEqual(report.momentumOnly.map((entry) => [entry.symbol, entry.valuation, entry.valuationNullReason]), [['4001', null, 'historical_eps_only']]);
  assert.match(report.momentumOnly[0].reasons.join(), /估值無法計算：verifiable forward EPS \(only historical EPS exists\)/u);
  assert.match(renderDailyReport(report), /## 純動能候補[^]*4001 測試4001/u);
});

test('cash: Top 10 still computed, every entry and the heading marked reference-only', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2 }], { exposure: exposureDoc('cash') }));
  assert.equal(report.referenceOnly, true);
  assert.equal(report.top10.length, 1);
  assert.equal(report.top10[0].referenceOnly, true);
  assert.ok(report.top10[0].reasons.includes('大盤空手：僅供參考，不建議新增部位'));
  const markdown = renderDailyReport(report);
  assert.match(markdown, /## Top 10（僅供參考）/u);
  assert.match(markdown, /不建議新增部位/u);
  const normal = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2 }])).report;
  assert.equal(normal.referenceOnly, false);
  assert.equal(normal.top10[0].referenceOnly, false);
});

test('market step failure: exposure unknown with the reason, report still built', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2 }], { exposure: null, exposureError: 'market step failed: boom' }));
  assert.equal(report.exposure.level, 'unknown');
  assert.equal(report.inputs.market, null);
  assert.ok(report.gaps.some((gap) => gap.dataset === 'step/market' && /boom/u.test(gap.reason)));
});

test('snapshot keeps entry dates, and every exit records the date and the failed gate', () => {
  const previous = {
    ...meta('desk-snapshot'), tradingDate: PREV, kind: 'desk-snapshot', previousDate: null,
    members: [
      { symbol: '5001', name: '測試5001', rank: 1, since: '2026-12-01', reason: '' }, // stays
      { symbol: '5002', name: '測試5002', rank: 2, since: '2026-12-02', reason: '' }, // upside fell below the gate
      { symbol: '5003', name: '測試5003', rank: 3, since: PREV, reason: '' }, // no longer launched, back on the watchlist
      { symbol: '5004', name: '測試5004', rank: 4, since: PREV, reason: '' }, // valuation now null
      { symbol: '5005', name: '測試5005', rank: 5, since: PREV, reason: '' }, // under disposition
      { symbol: '5006', name: '測試5006', rank: 6, since: PREV, reason: '' }, // pushed out by rank
      { symbol: '5007', name: '測試5007', rank: 7, since: PREV, reason: '' }, // insufficient history
    ],
    entered: [], exited: [],
  } as unknown as DeskSnapshot;
  const specs: Spec[] = [
    { symbol: '5001', upside: 0.2, score: 90 },
    { symbol: '5002', upside: 0.1 },
    { symbol: '5004', upside: null },
    { symbol: '5005', upside: 0.3, eligible: false },
    { symbol: '5006', upside: 0.2, score: 1 },
    { symbol: '5007', upside: 0.2, score: null },
    ...symbols(10).map((symbol) => ({ symbol, upside: 0.2, score: 50 })),
  ];
  const { report, snapshot } = composeDailyReport(inputs(specs, { previousSnapshot: previous }, { watchlist: ['5003'] }));
  assert.equal(snapshot.previousDate, PREV);
  assert.equal(snapshot.members.length, 10);
  const stay = snapshot.members.find((member) => member.symbol === '5001')!;
  assert.equal(stay.since, '2026-12-01', 'entry date survives across days');
  assert.match(stay.reason, /^續留/u);
  assert.deepEqual(snapshot.entered.map((member) => member.symbol), symbols(9), 'nine new; one of the ten ties falls to rank by symbol');
  assert.ok(snapshot.entered.every((member) => member.since === D && /^進榜/u.test(member.reason)));
  assert.deepEqual(snapshot.exited.map((member) => [member.symbol, member.failedGate, member.exitedOn, member.since]), [
    ['5002', 'valuation_gate', D, '2026-12-02'],
    ['5003', 'launched', D, PREV],
    ['5004', 'valuation', D, PREV],
    ['5005', 'tradable', D, PREV],
    ['5006', 'rank', D, PREV],
    ['5007', 'timing', D, PREV],
  ]);
  const reason = (symbol: string) => snapshot.exited.find((member) => member.symbol === symbol)!.reason;
  assert.match(reason('5002'), /基準上檔 \+10\.0% 未達門檻 15%/u);
  assert.match(reason('5003'), /近期沒有漲停或放量突破（觀察名單）/u);
  assert.match(reason('5004'), /only historical EPS exists/u);
  assert.match(reason('5005'), /disposition until 2026-12-20/u);
  assert.match(reason('5006'), /時機排序第 12 名，名額 10 檔/u);
  assert.match(reason('5007'), /200 根，需 240 根/u);
  assert.deepEqual(report.exited, snapshot.exited);
  assert.equal(report.previousDate, PREV);
  const markdown = renderDailyReport(report);
  assert.match(markdown, /比對 2026-12-04 快照/u);
  assert.doesNotMatch(markdown, /首份快照/u);
  assert.match(markdown, /退榜 5002 測試5002（2026-12-02 進榜，2026-12-07 退榜；關卡 valuation_gate）/u);
});

test('raising the upside gate in the policy applies on the next report and records the new version', () => {
  const specs: Spec[] = [{ symbol: '6001', upside: 0.18, score: 90 }, { symbol: '6002', upside: 0.25, score: 10 }];
  const before = composeDailyReport(inputs(specs)).report;
  assert.equal(before.policyVersion, DESK_POLICY_VERSION);
  assert.equal(before.thresholds.minBaseUpside, 0.15);
  assert.deepEqual(before.top10.map((entry) => entry.symbol), ['6001', '6002']);
  assert.ok(!before.gaps.some((gap) => gap.dataset.startsWith('policy/')));

  const raised = { ...DESK_POLICY, version: 'desk-policy-v9.0.0', valuation: { ...DESK_POLICY.valuation, minBaseUpside: 0.2 } };
  const after = composeDailyReport(inputs(specs, { policy: raised }, { policyVersion: 'desk-policy-v9.0.0' })).report;
  assert.equal(after.policyVersion, 'desk-policy-v9.0.0');
  assert.equal(after.thresholds.minBaseUpside, 0.2);
  assert.deepEqual(after.top10.map((entry) => entry.symbol), ['6002']);
  assert.equal(after.excludedByGate.valuation_gate, 1);
  assert.match(after.top10[0].reasons.join(), /門檻 20%/u);
  assert.match(renderDailyReport(after), /政策 desk-policy-v9\.0\.0｜.*基準上檔門檻 20%/u);

  const smaller = { ...DESK_POLICY, version: 'desk-policy-v9.1.0', funnel: { ...DESK_POLICY.funnel, topN: 1 } };
  const cut = composeDailyReport(inputs(specs, { policy: smaller })).report;
  assert.deepEqual(cut.top10.map((entry) => entry.symbol), ['6001']);
  assert.equal(cut.thresholds.topN, 1);
  assert.ok(cut.gaps.some((gap) => gap.dataset === 'policy/valuation' && /built with desk-policy-v1/u.test(gap.reason)), 'step documents from an older policy are flagged');
});

test('report records trading date, policy version and every step input date', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2 }]));
  assert.equal(report.kind, 'desk-report');
  assert.equal(report.tradingDate, D);
  assert.equal(report.policyVersion, DESK_POLICY_VERSION);
  for (const step of ['market', 'launched', 'valuation', 'timing', 'cheapValue']) {
    assert.equal(report.inputDates[step], D, step);
    assert.equal(report.inputDates[`${step}.prices`], D, `${step}.prices`);
    assert.equal(report.inputs[step]!.policyVersion, DESK_POLICY_VERSION);
  }
  assert.deepEqual(report.cheapValue.map((entry) => entry.symbol), ['1234']);
});

test('a step document for another day is refused', () => {
  const base = inputs([{ symbol: '2330', upside: 0.2 }]);
  const stale = { ...base, timing: { ...base.timing, tradingDate: PREV } };
  assert.throws(() => composeDailyReport(stale), /desk_report_input_date_mismatch: timing is 2026-12-04/u);
});

test('source health: age on the run day, stale, never-synced and not-yet-connected sources are explicit', () => {
  const { report } = composeDailyReport(inputs([], {
    sourceHealth: [
      { id: 'telegram', lines: [{ source: 'telegram:Gooaye', ok: true, checkedAt: `${D}T21:00:00+08:00`, detail: 'ok' }, { source: 'telegram:John', ok: true, checkedAt: '2026-12-01T21:00:00+08:00', detail: 'ok' }] },
      { id: 'investanchors', lines: null },
    ],
  }));
  assert.deepEqual(report.sourceHealth.map((line) => [line.source, line.ok, line.ageDays, line.stale]), [
    ['telegram:Gooaye', true, 0, false],
    ['telegram:John', true, 6, true],
    ['investanchors', false, null, true],
    ['ptt', false, null, true],
  ]);
  const markdown = renderDailyReport(report);
  assert.match(markdown, /\| telegram:John \| 過期（6 天）/u);
  assert.match(markdown, /ptt: not connected yet \(STOCK-506\)/u);
});

test('cheap-value failure leaves the report standing with a named gap', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2 }], { cheapValue: null, cheapValueError: 'cheap-value step failed: revenue missing' }));
  assert.deepEqual(report.cheapValue, []);
  assert.equal(report.inputs.cheapValue, null);
  assert.ok(report.gaps.some((gap) => gap.dataset === 'step/cheap-value'));
  assert.match(renderDailyReport(report), /## 便宜價值[^]*本日未產出（見資料缺口）/u);
});

test('STOCK-527: a launched stock with only historical EPS sits on the watch list with the missing input, never in the Top 10', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '4001', upside: null }, { symbol: '4002', upside: 0.2, score: 60 }], {}, { watchlist: ['5001'] }));
  assert.deepEqual(report.top10.map((entry) => entry.symbol), ['4002']);
  const missing = report.watchlist.find((entry) => entry.symbol === '4001')!;
  assert.equal(missing.kind, 'forward_eps_missing');
  assert.equal(missing.reason, 'historical_eps_only');
  assert.match(missing.missingInput!, /only historical EPS exists/u);
  assert.equal(report.watchlist.find((entry) => entry.symbol === '5001')!.kind, 'unlaunched', 'the source-mention watch list is unchanged');
  const markdown = renderDailyReport(report);
  assert.match(markdown, /4001 測試4001：待補前瞻 EPS（historical_eps_only）；缺：verifiable forward EPS/u);
});

test('STOCK-527: a Top 10 entry states the forward EPS class, period, date, source, Forward P/E and the sub-scores', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '2330', upside: 0.2, score: 60 }]));
  const entry = report.top10[0];
  const reason = entry.reasons.find((line) => line.includes('Forward P/E'))!;
  assert.match(reason, /系統估算（可由截止日前資料重算）：2026-10-01\.\.2027-09-30（2026-12-07，系統估算：財報橋接未來四季 EPS/u);
  assert.match(reason, /Forward P\/E 10（收盤 100 ÷ 預估 EPS 10 = 10）/u);
  const markdown = renderDailyReport(report);
  assert.match(markdown, /系統估算：系統估算（基準）：預估淨利 10000 ÷ 稀釋加權股數 1000 = EPS 10（截止 2026-12-07；財報事實 48 筆，截止後排除 0 筆/u);
  assert.match(markdown, /技術分項：macd 8\/10/u);
  assert.match(markdown, /籌碼分項：foreign_net_short 5\/10/u);
});

test('STOCK-527: the 15% gate is the same for both qualifying classes (14.9% out, 15.0% in) and re-checked by the funnel', () => {
  const { report } = composeDailyReport(inputs([{ symbol: '6001', upside: 0.149, score: 60 }, { symbol: '6002', upside: 0.15, score: 55 }]));
  assert.deepEqual(report.top10.map((entry) => entry.symbol), ['6002']);
  assert.equal(report.excludedByGate.valuation_gate, 1);
});
