/**
 * Playwright adapter for the 定錨 reader: a persistent Chromium profile under the
 * login-state directory.
 *
 * - `runInteractiveLogin` opens a visible window; the owner types their own
 *   credentials into the site. The desk never reads form fields, never asks for
 *   a password and turns off the browser's password manager for this profile.
 *   Only the site's own cookies remain in the profile.
 * - `openPlaywrightSession` reuses that profile headless and only loads pages.
 *
 * Playwright is a `web/` dependency, loaded lazily so the rest of the desk (and
 * its tests) run without it.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserType, Page } from 'playwright';
import type { PageLoad } from './investanchors-page.ts';
import type { InvestanchorsSession } from './investanchors.ts';

const NAVIGATION_TIMEOUT_MS = 30_000;
const SETTLE_TIMEOUT_MS = 5_000;
/** The login window closes itself after this long if the owner leaves it open. */
export const LOGIN_WINDOW_TIMEOUT_MS = 20 * 60_000;

const LAUNCH_OPTIONS = {
  locale: 'zh-TW',
  timezoneId: 'Asia/Taipei',
  viewport: { width: 1280, height: 900 },
  acceptDownloads: false,
} as const;

type PlaywrightModule = { chromium: BrowserType };

async function loadPlaywright(): Promise<PlaywrightModule> {
  try {
    const loaded = (await import('playwright')) as PlaywrightModule & { default?: PlaywrightModule };
    return loaded.chromium ? loaded : (loaded.default as PlaywrightModule);
  } catch (error) {
    throw new Error(
      `playwright_not_installed: run \`cd web && npm install && npx playwright install chromium\` (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

/**
 * Turn off Chromium's "save password" offer and autofill for this profile, so a
 * password the owner types is never kept by the browser either.
 */
export function disablePasswordSaving(profileDir: string): void {
  const file = path.join(profileDir, 'Default', 'Preferences');
  let prefs: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      prefs = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return; // Chromium owns this file; never clobber one we cannot read.
    }
  }
  const profile = (prefs.profile ?? {}) as Record<string, unknown>;
  const autofill = (prefs.autofill ?? {}) as Record<string, unknown>;
  prefs.credentials_enable_service = false;
  prefs.credentials_enable_autosignin = false;
  prefs.profile = { ...profile, password_manager_enabled: false };
  prefs.autofill = { ...autofill, profile_enabled: false, credit_card_enabled: false };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(prefs), { mode: 0o600 });
}

export interface PlaywrightSessionOptions {
  headless?: boolean;
  navigationTimeoutMs?: number;
}

export async function openPlaywrightSession(
  profileDir: string,
  options: PlaywrightSessionOptions = {},
): Promise<InvestanchorsSession> {
  const { chromium } = await loadPlaywright();
  disablePasswordSaving(profileDir);
  const context = await chromium.launchPersistentContext(profileDir, { ...LAUNCH_OPTIONS, headless: options.headless ?? true });
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultNavigationTimeout(options.navigationTimeoutMs ?? NAVIGATION_TIMEOUT_MS);
  return {
    async load(url: string): Promise<PageLoad> {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
      // Client-rendered bodies need a moment; a busy page is read as it is.
      await page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT_MS }).catch(() => {});
      return { requestedUrl: url, finalUrl: page.url(), status: response?.status() ?? null, html: await page.content() };
    },
    async close() {
      await context.close();
    },
  };
}

export interface InteractiveLoginOptions {
  url: string;
  /** Called once the window shows the page. */
  onReady?: () => void;
  timeoutMs?: number;
  /** Test seam: a headless window that the test closes itself. */
  headless?: boolean;
  /** Test seam: called with the open page so a test can close it. */
  onPage?: (page: Page) => void;
}

/** Outcome of the visible login window. */
export type InteractiveLoginResult = 'closed_by_owner' | 'timed_out';

/**
 * Open a visible browser on `url` with the persistent profile and wait until the
 * owner closes every window (or quits the browser). Nothing typed is read.
 */
export async function runInteractiveLogin(profileDir: string, options: InteractiveLoginOptions): Promise<InteractiveLoginResult> {
  const { chromium } = await loadPlaywright();
  disablePasswordSaving(profileDir);
  const context = await chromium.launchPersistentContext(profileDir, { ...LAUNCH_OPTIONS, headless: options.headless ?? false });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS }).catch(() => {});
    options.onReady?.();
    options.onPage?.(page);
    return await new Promise<InteractiveLoginResult>((resolve) => {
      const timer = setTimeout(() => resolve('timed_out'), options.timeoutMs ?? LOGIN_WINDOW_TIMEOUT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve('closed_by_owner');
      };
      // macOS keeps Chromium running with no window, so "all pages closed" is the signal.
      const check = () => {
        if (context.pages().length === 0) done();
      };
      context.on('close', done);
      context.on('page', (opened) => opened.on('close', check));
      for (const open of context.pages()) open.on('close', check);
      check();
    });
  } finally {
    await context.close().catch(() => {});
  }
}
