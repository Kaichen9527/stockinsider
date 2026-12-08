/**
 * Extraction from synthetic 定錨-like articles: symbols, thesis lines, EPS / P/E.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { A2, A3, ARTICLE2, ARTICLE3 } from './investanchors-fixtures.test-fixture.ts';
import { extractArticle } from './investanchors-extract.ts';
import { parseArticlePage } from './investanchors-page.ts';
import { buildSymbolIndex } from './symbols.ts';

const INDEX = buildSymbolIndex([
  { symbol: '2330', name: '台積電', board: 'TWSE' },
  { symbol: '2317', name: '鴻海', board: 'TWSE' },
  { symbol: '2368', name: '金像電', board: 'TWSE' },
]);

function extract(text: string, title = '合成標題', publishedDate: string | null = '2026-12-01') {
  return extractArticle({ title, text, publishedDate }, INDEX);
}

test('a full synthetic article yields symbols, thesis, EPS and P/E rows tied to the right stock', () => {
  const article = parseArticlePage(ARTICLE3, A3);
  assert.ok(article);
  const result = extractArticle(article, INDEX);
  assert.deepEqual(result.primarySymbols, ['2368']);
  assert.deepEqual(result.symbols, ['2330', '2368']);

  assert.deepEqual(
    result.eps.map(({ period, low, high, basis, symbols }) => ({ period, low, high, basis, symbols })),
    [
      { period: '2026', low: 12.5, high: 12.5, basis: 'estimate', symbols: ['2368'] },
      { period: '2027', low: 15, high: 16, basis: 'estimate', symbols: ['2368'] },
      { period: '2025', low: 8.1, high: 8.1, basis: 'reported', symbols: ['2368'] },
    ],
    '`EPS年增30%` is a growth rate, not an EPS level',
  );
  assert.deepEqual(
    result.pe.map(({ low, high, symbols }) => ({ low, high, symbols })),
    [
      { low: 15, high: 18, symbols: ['2368'] },
      { low: 20, high: 20, symbols: ['2368'] },
      { low: 12, high: 12, symbols: ['2330'] },
    ],
  );
  assert.equal(result.thesis[0], '看好明年AI伺服器需求帶動營收成長，預計2027年3月新產能開出。');
  assert.equal(result.thesis[1], '風險在於客戶集中度偏高。');
  assert.ok(result.thesis.some((line) => line.startsWith('預估2026年EPS')));
  assert.deepEqual(
    result.catalysts.map(({ date, precision, symbols }) => ({ date, precision, symbols })),
    [{ date: '2027-03-01', precision: 'month', symbols: ['2368'] }],
  );
});

test('quarter periods, relative years and name-only mentions', () => {
  const article = parseArticlePage(ARTICLE2, A2);
  assert.ok(article);
  const result = extractArticle(article, INDEX);
  assert.deepEqual(result.symbols, ['2317']);
  assert.deepEqual(
    result.eps.map(({ period, low, high, basis, symbols }) => ({ period, low, high, basis, symbols })),
    [{ period: '2026Q3', low: 3.2, high: 3.5, basis: 'estimate', symbols: ['2317'] }],
  );
  const relative = extract('鴻海明年EPS上看8元。');
  assert.equal(relative.eps[0].period, '2027');
  assert.equal(extract('鴻海明年EPS上看8元。', '合成', null).eps[0].period, null, 'no publication date, no guessed year');
});

test('numbers without an explicit EPS / P/E label, or outside sane bounds, are not assumptions', () => {
  const result = extract('鴻海營收12.5億元，毛利率15%，股價20倍速成長。EPS 12.5%。本益比 500 倍。EPS 3.2億元。');
  assert.deepEqual(result.eps, []);
  assert.deepEqual(result.pe, []);
  assert.deepEqual(extract('沒有股票的段落：EPS 5元，本益比10倍。').eps[0].symbols, [], 'no stock, no guessed symbol');
});
