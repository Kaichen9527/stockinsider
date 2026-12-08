/**
 * 定錨 page parsers on synthetic pages only (no real site, no credentials).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  A1,
  A2,
  A3,
  ARTICLE1,
  ARTICLE2,
  ARTICLE3,
  CATALOG_PAGE1,
  CATALOG_PAGE2,
  CATALOG_PAGE2_URL,
  CATALOG_URL,
  HOME_PAGE,
  LOGIN_FORM,
  PAYWALL,
} from './investanchors-fixtures.test-fixture.ts';
import { articleRef, detectLoginRequired, findDate, htmlToLines, parseArticlePage, parseCatalogPage } from './investanchors-page.ts';

const load = (html: string, url: string, extra: { finalUrl?: string; status?: number | null } = {}) => ({
  requestedUrl: url,
  finalUrl: extra.finalUrl ?? url,
  status: extra.status === undefined ? 200 : extra.status,
  html,
});

test('catalog: member article links only, de-duplicated, with listed dates and the next page', () => {
  const page1 = parseCatalogPage(CATALOG_PAGE1, CATALOG_URL);
  assert.deepEqual(
    page1.entries.map(({ id, listedDate, title }) => ({ id, listedDate, title })),
    [
      { id: '17700000000003', listedDate: '2026-12-01', title: '金像電(2368)：營運簡評' },
      { id: '17700000000002', listedDate: '2026-11-28', title: '合成二：產業筆記' },
    ],
    'off-site and plain-http links are ignored; the mobile duplicate collapses',
  );
  assert.equal(page1.entries[0].url, A3);
  assert.equal(page1.nextUrl, CATALOG_PAGE2_URL);
  const page2 = parseCatalogPage(CATALOG_PAGE2, CATALOG_PAGE2_URL);
  assert.deepEqual(page2.entries.map((entry) => [entry.url, entry.listedDate]), [[A1, '2026-11-20']]);
  assert.equal(page2.nextUrl, null);
});

test('article: title, publication date (meta, <time>, or none) and body without page chrome or scripts', () => {
  const three = parseArticlePage(ARTICLE3, A3);
  assert.ok(three);
  assert.equal(three.id, '17700000000003');
  assert.equal(three.title, '金像電(2368)：營運簡評');
  assert.equal(three.publishedDate, '2026-12-01');
  assert.match(three.text, /^營收結構\n合成段落/u);
  assert.match(three.text, /定錨觀點\n看好明年/u);
  assert.doesNotMatch(three.text, /會員專區|訂閱方案|__secret/u);

  const two = parseArticlePage(ARTICLE2, A2);
  assert.equal(two?.publishedDate, '2026-11-28');
  assert.equal(two?.title, '合成二：產業筆記');
  assert.doesNotMatch(two?.text ?? '', /合成二：產業筆記/u, 'the repeated title is not part of the body');

  const one = parseArticlePage(ARTICLE1, A1);
  assert.equal(one?.publishedDate, null);
  assert.match(one?.text ?? '', /沒有提到任何股票/u);

  assert.equal(parseArticlePage(ARTICLE3, 'https://evil.example/user/vip_contents/17700000000003'), null);
});

test('login wall: 401/403, login redirect, password field, or a paywall teaser without a body', () => {
  assert.equal(detectLoginRequired(load(ARTICLE3, A3), 'article'), false, 'a real body with 訂閱方案 in the footer is logged in');
  assert.equal(detectLoginRequired(load(CATALOG_PAGE1, CATALOG_URL), 'catalog'), false);
  assert.equal(detectLoginRequired(load(ARTICLE3, A3, { status: 401 }), 'article'), true);
  assert.equal(detectLoginRequired(load(ARTICLE3, A3, { status: 403 }), 'article'), true);
  assert.equal(detectLoginRequired(load('', A3, { finalUrl: 'https://investanchors.com/users/sign_in?next=x' }), 'article'), true);
  assert.equal(detectLoginRequired(load(LOGIN_FORM, A3), 'article'), true);
  assert.equal(detectLoginRequired(load(PAYWALL, A3), 'article'), true);
  assert.equal(detectLoginRequired(load(PAYWALL, CATALOG_URL), 'catalog'), true);
});

test('login wall: a member page redirected out of the member area (home page or another host) is logged out', () => {
  const home = 'https://investanchors.com/';
  assert.equal(detectLoginRequired(load(HOME_PAGE, A3, { finalUrl: home }), 'article'), true, 'home page after an article link');
  assert.equal(detectLoginRequired(load(HOME_PAGE, CATALOG_URL, { finalUrl: home }), 'catalog'), true, 'home page after the catalog');
  assert.equal(
    detectLoginRequired(load(HOME_PAGE, A3, { finalUrl: 'https://accounts.example.com/o/oauth2/auth?x=1' }), 'article'),
    true,
    'single sign-on on another host',
  );
  assert.equal(detectLoginRequired(load(ARTICLE3, A3, { finalUrl: `${A3}/` }), 'article'), false, 'a trailing slash is the same page');
  assert.equal(
    detectLoginRequired(load(CATALOG_PAGE1, A3, { finalUrl: CATALOG_URL }), 'article'),
    false,
    'staying in the member area is still logged in',
  );
});

test('helpers: article refs are https 定錨 member paths only; dates are validated', () => {
  assert.deepEqual(articleRef('/user/vip_contents/17700000000003/'), { id: '17700000000003', url: A3 });
  assert.equal(articleRef('https://www.investanchors.com/user/vip_contents/17700000000003')?.url, A3);
  assert.equal(articleRef('https://investanchors.com.evil.example/user/vip_contents/17700000000003'), null);
  assert.equal(articleRef('https://investanchors.com/user/vip_contents/abc'), null);
  assert.equal(findDate('發布 2026/2/30 與 2026.03.05'), '2026-03-05');
  assert.equal(htmlToLines('<p>a&amp;b</p><div>c<br>d</div>'), 'a&b\nc\nd');
});
