import assert from 'node:assert/strict';
import test from 'node:test';
import type { StockRef } from './stock-master.ts';
import { buildSymbolIndex, extractStockMentions } from './symbols.ts';

const stock = (symbol: string, name: string): StockRef => ({ symbol, name, board: 'TWSE' });

const INDEX = buildSymbolIndex([
  stock('2330', '台積電'),
  stock('2317', '鴻海'),
  stock('2368', '金像電'),
  stock('2408', '南亞科'),
  stock('1303', '南亞'),
  stock('2612', '中航'),
  stock('3167', '大量'),
  stock('2027', '大成鋼'),
  stock('1560', '中砂'),
  stock('4958', '臻鼎-KY'),
  stock('3037', '欣興'),
  stock('8046', '南電'),
  stock('9991', '雙胞'),
  stock('9992', '雙胞-KY'),
  stock('3105', '穩懋'),
  stock('3015', '全漢'),
  stock('4763', '材料*-KY'),
  stock('2345', '智邦'),
]);

const symbolsOf = (text: string) => extractStockMentions(text, INDEX).symbols;
const reasonsOf = (text: string) => extractStockMentions(text, INDEX).unresolved.map((item) => item.reason);

test('codes and exact names or aliases resolve to official symbols', () => {
  assert.deepEqual(symbolsOf('🔥金像電(2368) 與臻鼎-KY（4958）'), ['2368', '4958']);
  assert.deepEqual(symbolsOf('台積法說後，鴻海跟進；臻鼎也轉強'), ['2317', '2330', '4958']);
  assert.deepEqual(symbolsOf('TSMC 與 2317.TW'), ['2317', '2330']);
  assert.deepEqual(symbolsOf('欣興南電同步走強'), ['3037', '8046']);
});

test('the longest name wins over a shorter name it contains', () => {
  assert.deepEqual(symbolsOf('南亞科漲停'), ['2408']);
});

test('a code that is not in the official master is ignored', () => {
  assert.deepEqual(extractStockMentions('代號 9999 很熱', INDEX), { symbols: [], unresolved: [] });
});

test('years, prices, quantities and URLs are never turned into symbols', () => {
  assert.deepEqual(symbolsOf('預計2027年量產，2027 以後缺貨'), []);
  assert.deepEqual(reasonsOf('展望 2027 市況'), ['year_like_number']);
  for (const text of ['股價從1560回落', '目標價上看 1560', '出貨 1560 萬顆', 'NT$1560', '1560 元']) {
    assert.deepEqual(symbolsOf(text), [], text);
    assert.deepEqual(reasonsOf(text), ['numeric_context'], text);
  }
  assert.deepEqual(symbolsOf('https://example.test/1560/2330 成交 11,560 張'), []);
});

test('a year-like code resolves only next to its own name or an explicit marker', () => {
  assert.deepEqual(symbolsOf('大成鋼(2027)轉強'), ['2027']);
  assert.deepEqual(symbolsOf('股號：2027'), ['2027']);
  assert.deepEqual(symbolsOf('營收創高(2027)'), []);
});

test('ambiguous names are recorded as unresolved, never guessed', () => {
  assert.deepEqual(extractStockMentions('雙胞今天很熱', INDEX), {
    symbols: [],
    unresolved: [{ token: '雙胞', reason: 'name_matches_multiple_companies', candidates: ['9991', '9992'] }],
  });
  assert.deepEqual(reasonsOf('客戶大量拉貨'), ['common_word_name']);
  assert.deepEqual(symbolsOf('客戶大量拉貨'), []);
  assert.deepEqual(symbolsOf('大量(3167)投信買超'), ['3167']);
  assert.deepEqual(extractStockMentions('大量(3167)投信買超', INDEX).unresolved, []);
  assert.deepEqual(symbolsOf('其中航運股最弱'), []);
  assert.deepEqual(reasonsOf('其中航運股最弱'), ['crosses_word_boundary']);
});

test('cases found on live pages: ordinary words, glued names and a mistyped code', () => {
  assert.deepEqual(symbolsOf('關鍵材料明年有缺口'), []);
  assert.deepEqual(symbolsOf('材料*-KY(4763)'), ['4763']);
  assert.deepEqual(symbolsOf('👍智邦明年展望佳'), ['2345']);
  assert.deepEqual(extractStockMentions('穩懋(3015)投信買超', INDEX), {
    symbols: [],
    unresolved: [{ token: '穩懋(3015)', reason: 'name_code_conflict', candidates: ['3015', '3105'] }],
  });
});
