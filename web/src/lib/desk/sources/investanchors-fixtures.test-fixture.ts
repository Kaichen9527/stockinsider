/**
 * Synthetic 定錨-like pages for tests. Invented text only: no real article,
 * no real member content, no credential, and nothing here is ever fetched.
 */

const FILLER =
  '<p>合成段落：這是一段為了測試而撰寫的虛構敘述，描述示例公司的營收結構、產品組合與客戶分布，內容不代表任何真實文章或真實公司的研究結論。</p>'.repeat(
    2,
  );

const chrome = (body: string) => `<!doctype html><html><head><title>合成頁 | 定錨</title></head><body>
<nav><a href="/user/vip_contents">會員專區</a> <a href="/plans">訂閱方案</a></nav>
${body}
<footer>成為會員 · 訂閱方案 · 常見問題</footer></body></html>`;

export const CATALOG_URL = 'https://investanchors.com/user/vip_contents';
export const CATALOG_PAGE2_URL = 'https://investanchors.com/user/vip_contents?page=2';
export const A3 = 'https://investanchors.com/user/vip_contents/17700000000003';
export const A2 = 'https://investanchors.com/user/vip_contents/17700000000002';
export const A1 = 'https://investanchors.com/user/vip_contents/17700000000001';

export const CATALOG_PAGE1 = chrome(`<ul class="list">
<li><a href="/user/vip_contents/17700000000003">金像電(2368)：營運簡評</a><span class="date">2026-12-01</span></li>
<li class="mobile"><a href="https://investanchors.com/user/vip_contents/17700000000003">金像電(2368)：營運簡評</a></li>
<li><a href="/user/vip_contents/17700000000002">合成二：產業筆記</a> 2026/11/28</li>
<li><a href="https://evil.example/user/vip_contents/17700000000009">外站連結</a></li>
<li><a href="http://investanchors.com/user/vip_contents/17700000000008">非 https</a></li>
</ul>
<a rel="next" href="/user/vip_contents?page=2">下一頁</a>`);

export const CATALOG_PAGE2 = chrome(`<ul class="list">
<li><a href="/user/vip_contents/17700000000001">合成一：舊文</a><span>2026年11月20日</span></li>
</ul>`);

export const ARTICLE3 = `<!doctype html><html><head><title>合成標題 | 定錨</title>
<meta property="article:published_time" content="2026-12-01T09:30:00+08:00"></head>
<body><nav><a href="/user/vip_contents">會員專區</a> 訂閱方案</nav>
<h1>金像電(2368)：營運簡評</h1>
<div class="vip_content-wrap"><div class="vip_content">
<p><b>營收結構</b></p>${FILLER}
<p>預估2026年EPS 12.5元，2027年EPS上看15~16元。</p>
<p>以本益比15~18倍評價，另以20倍本益比為樂觀情境。</p>
<p>台積電(2330)示例段落：EPS年增30%，這只是變化率；PE 12x 為示例。</p>
<p>2025年全年EPS為8.1元，已公布。</p>
<p><b>定錨觀點</b></p>
<p>看好明年AI伺服器需求帶動營收成長，預計2027年3月新產能開出。</p>
<p>風險在於客戶集中度偏高。</p>
<script>window.__secret = 'not-text';</script>
</div></div>
<footer>成為會員 訂閱方案</footer></body></html>`;

export const ARTICLE2 = chrome(`<article><header><h1>合成二：產業筆記</h1><time datetime="2026-11-28">2026/11/28</time></header>
${FILLER}<p>鴻海示例段落，26年第三季EPS 3.2~3.5元，可望受惠新平台。</p></article>`);

/** No date on the page: the catalog date is used. */
export const ARTICLE1 = chrome(`<main><h1>合成一：舊文</h1>${FILLER}<p>沒有提到任何股票的合成段落。</p></main>`);

/** A logged-out article: paywall teaser, no body. */
export const PAYWALL = chrome(`<h1>金像電(2368)：營運簡評</h1><div class="vip_content"><p>本文為會員專屬內容，請先登入後觀看完整內容。</p></div>`);

/** The public home page a logged-out member link may be redirected to (no form, no paywall words, long text). */
export const HOME_PAGE = chrome(`<main><h1>合成首頁</h1>${FILLER}${FILLER}</main>`);

/** A login form (the reader must never touch it). */
export const LOGIN_FORM = chrome(`<form action="/users/sign_in"><input type="email" name="email"><input type="password" name="password"><button>登入</button></form>`);

export const MASTER = [
  { 公司代號: '2330', 公司簡稱: '台積電', SecuritiesCompanyCode: '2317', CompanyAbbreviation: '鴻海' },
  { 公司代號: '2368', 公司簡稱: '金像電' },
];
