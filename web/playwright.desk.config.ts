/**
 * `/desk` page tests. Self-contained on purpose: unlike `playwright.config.ts`
 * this config never reads `../.env` (no production credentials). The server
 * gets only the desk switches and an invented fixture data dir in the OS temp
 * directory (outside any git working tree).
 */
import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3117';
const port = new URL(baseURL).port || '3117';
export const DESK_E2E_DATA_DIR = path.join(os.tmpdir(), 'stockinsider-desk-e2e');

/** Inherit the shell (PATH, HOME) but drop anything that could point the page at real data. */
const serverEnv: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !entry[0].startsWith('DESK_')),
);

export default defineConfig({
  testDir: './e2e',
  testMatch: ['desk.spec.ts'],
  globalSetup: './e2e/desk-global-setup.ts',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  outputDir: path.join(os.tmpdir(), 'stockinsider-desk-e2e-results'),
  use: {
    baseURL,
    screenshot: 'only-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--disable-gpu', '--no-zygote'] }
      : undefined,
  },
  webServer: process.env.PLAYWRIGHT_SKIP_WEBSERVER === '1' ? undefined : {
    // Webpack: Turbopack refuses the symlinked node_modules used by hub worktrees.
    command: `npm run dev -- --webpack --hostname 127.0.0.1 --port ${port}`,
    env: { ...serverEnv, DESK_PAGE_ENABLED: '1', DESK_DATA_DIR: DESK_E2E_DATA_DIR, NEXT_TELEMETRY_DISABLED: '1' },
    url: `${baseURL}/favicon.ico`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
