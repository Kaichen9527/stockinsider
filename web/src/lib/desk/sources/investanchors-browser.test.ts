/**
 * Playwright adapter against a synthetic page served on 127.0.0.1 (never the
 * real site, no credentials). Skipped when Playwright or its Chromium is not
 * installed in this checkout.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { disablePasswordSaving, openPlaywrightSession, runInteractiveLogin } from './investanchors-browser.ts';

async function playwrightReady(): Promise<string | null> {
  try {
    const { chromium } = await import('playwright');
    return fs.existsSync(chromium.executablePath()) ? null : 'Chromium for Playwright is not installed';
  } catch {
    return 'playwright is not installed in web/node_modules';
  }
}

const skip = await playwrightReady();

function tempProfile() {
  return path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-browser-'))), 'profile');
}

test('password saving is turned off in the profile preferences, keeping existing settings', () => {
  const profile = tempProfile();
  disablePasswordSaving(profile);
  const file = path.join(profile, 'Default', 'Preferences');
  const prefs = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(prefs.credentials_enable_service, false);
  assert.equal(prefs.profile.password_manager_enabled, false);
  fs.writeFileSync(file, JSON.stringify({ ...prefs, profile: { ...prefs.profile, name: 'kept' }, credentials_enable_service: true }));
  disablePasswordSaving(profile);
  const again = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(again.credentials_enable_service, false);
  assert.equal(again.profile.name, 'kept');
  fs.writeFileSync(file, '{not json');
  disablePasswordSaving(profile);
  assert.equal(fs.readFileSync(file, 'utf8'), '{not json', 'an unreadable Chromium file is never clobbered');
});

test('a persistent profile keeps the site session between the login window and later reads', { skip: skip ?? false }, async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/login') {
      response.writeHead(200, { 'set-cookie': 'synthetic_session=1; Path=/; Max-Age=3600', 'content-type': 'text/html' });
      response.end('<html><body><h1>synthetic login page</h1></body></html>');
    } else if (request.url === '/article') {
      if (!/synthetic_session=1/u.test(request.headers.cookie ?? '')) {
        response.writeHead(302, { location: '/users/sign_in' });
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<html><body><div class="vip_content"><p>合成內文</p></div></body></html>');
    } else {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body>sign in</body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const profile = tempProfile();
  try {
    // Before login: redirected to the sign-in route.
    const before = await openPlaywrightSession(profile);
    const loggedOut = await before.load(`${base}/article`);
    await before.close();
    assert.equal(new URL(loggedOut.finalUrl).pathname, '/users/sign_in');

    // The "owner" visits the login page; the test closes the window like the owner would.
    let ready = false;
    const outcome = await runInteractiveLogin(profile, {
      url: `${base}/login`,
      headless: true,
      onReady: () => {
        ready = true;
      },
      onPage: (page) => {
        setTimeout(() => void page.close(), 50);
      },
      timeoutMs: 15_000,
    });
    assert.equal(outcome, 'closed_by_owner');
    assert.ok(ready);

    // Later read: same profile, cookie kept, article served.
    const after = await openPlaywrightSession(profile);
    const loggedIn = await after.load(`${base}/article`);
    await after.close();
    assert.equal(loggedIn.status, 200);
    assert.equal(new URL(loggedIn.finalUrl).pathname, '/article');
    assert.match(loggedIn.html, /合成內文/u);
  } finally {
    server.close();
  }
});

test('the login window gives up after its timeout', { skip: skip ?? false }, async () => {
  const outcome = await runInteractiveLogin(tempProfile(), { url: 'about:blank', headless: true, timeoutMs: 200 });
  assert.equal(outcome, 'timed_out');
});
