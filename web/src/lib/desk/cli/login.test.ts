/**
 * `desk login investanchors` and `desk sources investanchors` with a fake browser
 * adapter: no real browser, no real site, no credentials.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { InteractiveLoginOptions, InteractiveLoginResult } from '../sources/investanchors-browser.ts';
import { DESK_COMMANDS, runDeskCli, type DeskBrowserAdapter } from './index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-08T06:00:00Z');

function fakeBrowser(result: InteractiveLoginResult | Error = 'closed_by_owner') {
  const logins: Array<{ profileDir: string; options: InteractiveLoginOptions }> = [];
  const sessions: string[] = [];
  const adapter: DeskBrowserAdapter = {
    async interactiveLogin(profileDir, options) {
      logins.push({ profileDir, options });
      if (result instanceof Error) throw result;
      options.onReady?.();
      return result;
    },
    async openSession(profileDir) {
      sessions.push(profileDir);
      throw new Error('test: no browser');
    },
  };
  return { adapter, logins, sessions };
}

async function run(argv: string[], env: Record<string, string>, browser: DeskBrowserAdapter) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDeskCli(argv, {
    env,
    browser,
    now: () => NOW,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    fetch: (async (input: string) => {
      throw new Error(`unexpected network call: ${input}`);
    }) as unknown as typeof fetch,
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

function tempRoot() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-login-')));
}

test('login is implemented and listed without a planned marker', () => {
  const login = DESK_COMMANDS.find((command) => command.name === 'login');
  assert.equal(login?.plannedBy, null);
});

test('`login investanchors` opens a visible window on the site, keeps only a profile and a timestamp', async () => {
  const root = tempRoot();
  const stateDir = path.join(root, '.stockinsider-desk');
  const browser = fakeBrowser();
  const result = await run(['login', 'investanchors'], { DESK_LOGIN_STATE_DIR: stateDir }, browser.adapter);
  assert.equal(result.code, 0, result.err);
  assert.equal(browser.logins.length, 1);
  const [{ profileDir, options }] = browser.logins;
  assert.equal(profileDir, path.join(stateDir, 'investanchors', 'profile'));
  assert.equal(options.url, 'https://investanchors.com/');
  assert.equal(options.headless, undefined, 'the real login window is visible (headed)');
  assert.match(result.out, /never asks for, reads or stores your password/u);

  for (const dir of [stateDir, path.join(stateDir, 'investanchors'), profileDir]) {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700, `${dir} is private`);
  }
  const marker = JSON.parse(fs.readFileSync(path.join(stateDir, 'investanchors', 'login.json'), 'utf8'));
  assert.deepEqual(Object.keys(marker).sort(), ['loggedInAt', 'site']);
  assert.equal(marker.loggedInAt, NOW.toISOString());
  assert.doesNotMatch(JSON.stringify(marker), /pass|secret|token|cookie/iu);
});

test('`login` refuses unknown sites, a login-state dir inside the repository, and a window left open', async () => {
  const browser = fakeBrowser();
  const root = tempRoot();
  assert.equal((await run(['login'], {}, browser.adapter)).code, 2);
  assert.equal((await run(['login', 'nope'], {}, browser.adapter)).code, 2);
  assert.equal((await run(['login', 'investanchors', 'extra'], {}, browser.adapter)).code, 2);

  const inside = path.resolve(HERE, '..', '..', '..', '..', 'desk-login-probe');
  const blocked = await run(['login', 'investanchors'], { DESK_LOGIN_STATE_DIR: inside }, browser.adapter);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /DESK_LOGIN_STATE_DIR resolves to .*inside/u);
  assert.ok(!fs.existsSync(inside), 'nothing created inside the repository');
  assert.equal(browser.logins.length, 0);

  const timedOut = fakeBrowser('timed_out');
  const stateDir = path.join(root, 'state');
  const late = await run(['login', 'investanchors'], { DESK_LOGIN_STATE_DIR: stateDir }, timedOut.adapter);
  assert.equal(late.code, 1);
  assert.ok(!fs.existsSync(path.join(stateDir, 'investanchors', 'login.json')), 'no login marker without a closed window');

  const missing = fakeBrowser(new Error('playwright_not_installed: run `cd web && npm install`'));
  const noBrowser = await run(['login', 'investanchors'], { DESK_LOGIN_STATE_DIR: stateDir }, missing.adapter);
  assert.equal(noBrowser.code, 1);
  assert.match(noBrowser.err, /playwright_not_installed/u);
});

test('`sources investanchors` before any login reports login_required and opens nothing', async () => {
  const root = tempRoot();
  const browser = fakeBrowser();
  const result = await run(
    ['sources', 'investanchors'],
    { DESK_DATA_DIR: path.join(root, 'desk'), DESK_LOGIN_STATE_DIR: path.join(root, 'login') },
    browser.adapter,
  );
  assert.equal(result.code, 1);
  assert.match(result.out, /^FAIL investanchors {2}定錨: login_required: no owner login yet/u);
  assert.deepEqual(browser.sessions, []);
});
