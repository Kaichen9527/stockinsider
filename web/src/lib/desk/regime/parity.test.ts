/**
 * The desk copies the pure parts of `market-evidence.ts` instead of importing it
 * (that module loads release-gate code). This compares the copies with the
 * originals; it skips where the web dependencies needed to load them are absent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTradingCalendar } from '../core/calendar.ts';
import { parseTwseIndexMonth } from '../core/market/official-sources.ts';
import { indexState } from './classify.ts';
import { parseForeignNetTwd } from './factor-sources.ts';

const original = await import('../../market-evidence.ts').catch(() => null);

test('copied helpers agree with market-evidence.ts', { skip: original ? false : 'market-evidence.ts cannot load here' }, () => {
  const END = '2026-12-07';
  const bars = createTradingCalendar().lastTradingDays(END, 120).map((date, i) => ({ date, close: 1000 + Math.sin(i / 7) * 80 + i }));
  const { taiexState } = original!.deriveMarketEvidence({ sessionDate: END, taiex: bars, tpex: bars, breadth: [], foreignFlows: [] });
  const { drawdownPct: _drawdown, ...expected } = taiexState;
  assert.deepEqual(indexState(bars), expected);

  const twse = { fields: ['單位名稱', '買賣差額'], data: [['外資及陸資(不含外資自營商)', '-10,707,134,361']] };
  const tpex = { tables: [{ fields: ['單位名稱', '買賣超(元)'], data: [['外資及陸資合計', '3,571,014,575']] }] };
  assert.equal(parseForeignNetTwd(twse, 'TWSE'), original!.parseForeignNetTwd(twse, 'TWSE'));
  assert.equal(parseForeignNetTwd(tpex, 'TPEX'), original!.parseForeignNetTwd(tpex, 'TPEX'));

  // The desk stores TAIEX through its own parser; it must read the same closes.
  const month = { stat: 'OK', fields: ['日期', '開盤指數', '最高指數', '最低指數', '收盤指數'], data: [['115/12/04', '1', '2', '1', '39,100.50'], ['115/12/07', '1', '2', '1', '38,976.81']] };
  const stored = parseTwseIndexMonth(month, '2026-12');
  assert.equal(stored.kind, 'rows');
  assert.deepEqual(stored.kind === 'rows' && stored.rows.map(({ date, close }) => ({ date, close })), original!.parseTaiexHistory(month));
});
