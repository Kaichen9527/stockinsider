/**
 * `/desk` (STOCK-517, spec desk-private-report). Runs only with
 * `playwright.desk.config.ts`, against invented fixture data (symbols 99xx).
 */
import { expect, test, type Page } from '@playwright/test';

const TABS = ['大盤', 'Top 10', '便宜價值', '觀察名單', '純動能候補', '來源動態', '辯論與用量'];
const TAB_IDS = ['market', 'top10', 'cheap', 'watch', 'momentum', 'sources', 'debate'];

/** Fails the test on any console error, page error or failed (4xx/5xx) request. */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`http ${response.status()}: ${response.url()}`);
  });
  return errors;
}

test.describe('local-only boundary', () => {
  test('loopback + DESK_PAGE_ENABLED=1 serves the page', async ({ request }) => {
    const response = await request.get('/desk');
    expect(response.status()).toBe(200);
    // `next dev` rewrites Cache-Control to `no-cache, must-revalidate`; `next start` sends next.config's `no-store`.
    expect(response.headers()['cache-control']).toMatch(/no-store|no-cache/u);
    expect(response.headers()['cache-control']).not.toMatch(/public|s-maxage/u);
    expect(response.headers()['x-robots-tag']).toContain('noindex');
    expect(await response.text()).toContain('研究台');
  });

  for (const [label, headers] of [
    ['non-loopback Host', { host: 'desk.example.com' }],
    ['LAN Host', { host: '192.168.1.20:3117' }],
    ['proxied X-Forwarded-For', { 'x-forwarded-for': '203.0.113.9' }],
    ['proxied X-Forwarded-Host', { 'x-forwarded-host': 'stockinsider.example.com' }],
    ['Forwarded header', { forwarded: 'for=203.0.113.9' }],
  ] as const) {
    test(`${label} gets 404 with no report content`, async ({ request }) => {
      for (const path of ['/desk', '/desk?tab=top10', '/desk/anything']) {
        const response = await request.get(path, { headers: { ...headers } });
        expect(response.status(), path).toBe(404);
        const body = await response.text();
        for (const secret of ['測試甲', '9901', '研究台', 'Top 10']) expect(body, `${path} leaked ${secret}`).not.toContain(secret);
      }
    });
  }
});

test.describe('seven tabs', () => {
  test('nav lists the seven tabs and each one renders without errors', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/desk');
    const nav = page.getByRole('navigation', { name: '研究台分頁' });
    await expect(nav.getByRole('link')).toHaveCount(7);
    for (const [i, label] of TABS.entries()) {
      await nav.getByRole('link', { name: new RegExp(`^${label}`) }).click();
      await expect(page).toHaveURL(new RegExp(`tab=${TAB_IDS[i]}`));
      await expect(nav.getByRole('link', { name: new RegExp(`^${label}`) })).toHaveAttribute('aria-current', 'page');
      await expect(page.locator(`[data-tab="${TAB_IDS[i]}"]`)).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test('market tab: exposure, factor gap, funnel, entries/exits, report gaps', async ({ page }) => {
    await page.goto('/desk?tab=market');
    await expect(page.getByRole('heading', { name: '大盤判斷：減碼' })).toBeVisible();
    await expect(page.getByText('缺：期交所未平倉資料抓取失敗').first()).toBeVisible();
    await expect(page.getByText(/掃描 1800 → 已發動 42/u)).toBeVisible();
    await expect(page.getByText(/9902 測試乙（第 2 名/u)).toBeVisible();
    await expect(page.getByText(/9909 測試退/u)).toBeVisible();
    await expect(page.getByText('缺：step/ingest：測試缺口：TPEx 融資資料未更新（最後可用 2026-12-04）')).toBeVisible();
  });
});

test.describe('Top 10', () => {
  test('a full entry shows every required part', async ({ page }) => {
    await page.goto('/desk?tab=top10');
    const card = page.getByTestId('top10-9901');
    await expect(card.getByRole('heading', { name: /1\. 9901 測試甲/u })).toBeVisible();
    await expect(card.locator('[data-section="trigger"]')).toContainText('漲停（2026-12-07）');
    const valuation = card.locator('[data-section="valuation"]');
    for (const text of ['保守', '基準', '樂觀', '+26.0%', '定錨 2027 EPS 預估', 'investanchors', 'fiscal_year', 'Forward P/E（收盤 ÷ 預估 EPS）', '收盤 100 ÷ 預估 EPS 9 = 11.11', '可溯源定錨／券商', 'EPS 期間', 'P25 12 / P50 14 / P75 16（60 個樣本，2021-12-31~2026-11-30）', '收盤 100']) {
      await expect(valuation).toContainText(text);
    }
    await expect(valuation.getByRole('link', { name: /example\.invalid/u })).toHaveAttribute('href', 'https://example.invalid/investanchors/article/1');
    const timing = card.locator('[data-section="timing"]');
    for (const text of ['時機分 40', 'MACD', 'KD', 'K 72.1 / D 65.4', '外資短期買賣超', '10 / 10']) await expect(timing).toContainText(text);
    // The missing margin reading is named, and gets no points.
    const marginRow = timing.getByRole('row', { name: /融資變化/u });
    await expect(marginRow).toContainText('缺：融資餘額 2026-12-07 尚未公布（最後可用 2026-12-04）');
    await expect(marginRow.locator('td').nth(2)).toHaveText('—');
    await expect(card.locator('[data-section="plan"]')).toContainText('進場區 97.5 ~ 100');
    await expect(card.locator('[data-section="plan"]')).toContainText('停損 93.2（ATR 3.4）');
    const mentions = card.locator('[data-section="mentions"]');
    await expect(mentions).toContainText('telegram:Gooaye');
    await expect(mentions).toContainText('2026-12-06');
    await expect(mentions).toContainText('2026-11-20');
    const debate = card.locator('[data-section="debate"]');
    await expect(debate).toContainText('維持');
    await expect(debate).toContainText('辯論於 2026-12-07');
    await expect(debate).not.toContainText('輸入已在上次辯論後變更');
  });

  test('a system estimate is labelled, with its formula, cutoff and assumptions', async ({ page }) => {
    await page.goto('/desk?tab=top10');
    const valuation = page.getByTestId('top10-9902').locator('[data-section="valuation"]');
    await expect(valuation.getByTestId('forward-pe')).toContainText('11.67');
    await expect(valuation.getByTestId('system-estimate')).toContainText('系統估算');
    await expect(valuation.getByTestId('system-estimate')).toContainText('預估歸屬普通股淨利 9000 ÷ 稀釋加權股數 1000 = EPS 9');
    await expect(valuation.getByTestId('system-estimate')).toContainText('截止後發布而排除 3 筆');
    await expect(valuation.getByTestId('system-estimate')).toContainText('revenue_growth');
    await expect(valuation).toContainText('2026-10-01..2027-09-30');
    await expect(page.getByTestId('top10-9901').getByTestId('system-estimate')).toHaveCount(0);
  });

  test('missing inputs are named gaps, never invented values', async ({ page }) => {
    await page.goto('/desk?tab=top10');
    const second = page.getByTestId('top10-9902');
    const plan = second.locator('[data-section="plan"]');
    await expect(plan).toContainText('缺：進場區無法計算');
    await expect(plan).toContainText('缺：停損無法計算');
    await expect(plan).not.toContainText(/進場區\s*\d/u);
    await expect(plan).not.toContainText(/停損\s*\d/u);
    await expect(second.locator('[data-section="mentions"]')).toContainText('缺：近 30 日無來源提及');
    await expect(second.locator('[data-section="debate"]')).toContainText('降級');
    await expect(second.locator('[data-section="debate"]')).toContainText('輸入已在上次辯論後變更');
    await expect(page.getByTestId('top10-9903').locator('[data-section="debate"]')).toContainText('缺：尚未辯論');
  });
});

test.describe('other tabs', () => {
  test('cheap value: band gap and unknown launch state are named', async ({ page }) => {
    await page.goto('/desk?tab=cheap');
    await expect(page.getByTestId('cheap-9931')).toContainText('9.1（60）');
    await expect(page.getByTestId('cheap-9932')).toContainText('缺：本益比帶樣本不足');
    await expect(page.getByTestId('cheap-9932')).toContainText('缺：無法判斷');
  });

  test('cheap value on a day the step did not run', async ({ page }) => {
    await page.goto('/desk?tab=cheap&date=2026-12-04');
    await expect(page.getByText('缺：便宜價值本日未產出')).toBeVisible();
  });

  test('watchlist and momentum-only', async ({ page }) => {
    await page.goto('/desk?tab=watch');
    await expect(page.getByTestId('watch-9911')).toContainText('缺：無價格資料，名稱未知');
    await expect(page.getByTestId('watch-9912')).toContainText('近期沒有漲停或放量突破');
    await expect(page.getByTestId('watch-9912')).toContainText('2026-12-05');
    // A launched stock with only a historical EPS is on the watch list with what is missing.
    await expect(page.getByTestId('watch-9921')).toContainText('待補前瞻 EPS');
    await expect(page.getByTestId('watch-9921')).toContainText('缺：待補原因：只有歷史 EPS，缺可核實的前瞻 EPS');
    await expect(page.getByTestId('watch-9921')).toContainText('缺：可核實的前瞻 EPS（只有歷史 EPS）');
    await page.goto('/desk?tab=momentum');
    await expect(page.getByTestId('momentum-9921')).toContainText('缺：估值無法計算：只有歷史 EPS，缺可核實的前瞻 EPS');
    await expect(page.getByTestId('momentum-9921')).toContainText('漲停（2026-12-07）');
  });

  test('sources: health states and mention feed', async ({ page }) => {
    await page.goto('/desk?tab=sources');
    const health = page.getByRole('region', { name: '來源健康' });
    await expect(health.getByRole('row', { name: /ptt/u })).toContainText('失敗');
    await expect(health.getByRole('row', { name: /ptt/u })).toContainText('缺：從未檢查');
    await expect(health.getByRole('row', { name: /investanchors/u })).toContainText('過期（4 天）');
    await expect(health.getByRole('row', { name: /^telegram/u })).toContainText('正常');
    await expect(page.getByRole('region', { name: '各來源提及' }).getByRole('row', { name: /telegram:Gooaye/u })).toContainText('2026-12-07');
  });

  test('debate and usage', async ({ page }) => {
    await page.goto('/desk?tab=debate');
    await expect(page.getByTestId('debate-9901')).toContainText('與辯論時相同');
    await expect(page.getByTestId('debate-9902')).toContainText('輸入已在上次辯論後變更');
    await expect(page.getByTestId('debate-9903')).toContainText('缺：尚未辯論');
    const usage = page.getByRole('region', { name: '各模型用量' });
    await expect(usage.getByRole('row', { name: /claude-sonnet-5-5/u })).toContainText('18,000');
    await expect(usage.getByRole('row', { name: /gpt-6.1-terra/u })).toContainText('缺：CLI 未回報');
    await expect(page.getByText(/未辯論：9903（達到每次請求上限）/u)).toBeVisible();
  });

  test('unknown report date is a gap, not another day', async ({ page }) => {
    await page.goto('/desk?tab=top10&date=2020-01-01');
    await expect(page.getByText('缺：沒有 2020-01-01 的日報')).toBeVisible();
    await expect(page.getByText('測試甲')).toHaveCount(0);
  });
});

test.describe('readable on desktop and phone widths', () => {
  for (const viewport of [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 900 }]) {
    test(`${viewport.name} ${viewport.width}px: no page-level horizontal overflow on any tab`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const errors = watchErrors(page);
      for (const id of TAB_IDS) {
        await page.goto(`/desk?tab=${id}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${id} overflows by ${overflow}px`).toBeLessThanOrEqual(0);
        // Tab links stay large enough to tap.
        const box = await page.getByRole('navigation', { name: '研究台分頁' }).getByRole('link').first().boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        if (id === 'top10' || id === 'market') {
          await testInfo.attach(`${viewport.name}-${id}.png`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
        }
      }
      expect(errors).toEqual([]);
    });
  }
});
