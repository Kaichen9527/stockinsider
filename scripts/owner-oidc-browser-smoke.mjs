/** Real local Next HTTP + Chromium/OIDC transport with NONPRODUCTION identity.
 * No production identity, private content, database, provider job or deployment.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, generateKeyPairSync, createHash, sign } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { launchRankingFixture } from '../web/src/lib/vnext/launch-ranking.test-fixture.ts';

const require = createRequire(import.meta.url);
const { chromium } = require('../web/node_modules/playwright');
const root = process.cwd();
for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  assert.ok(!fs.lstatSync(path.join(root, 'web', name), { throwIfNoEntry: false }), 'isolated Next requires absent environment files');
}
const built = process.env.OWNER_OIDC_BUILD_SOURCE_SHA;
assert.match(built || '', /^[a-f0-9]{40}$/u);
assert.equal(process.version, 'v22.14.0');
const current = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const webTree = execFileSync('git', ['rev-parse', `${built}:web`], { encoding: 'utf8' }).trim();
assert.equal(webTree, execFileSync('git', ['rev-parse', 'HEAD:web'], { encoding: 'utf8' }).trim());
execFileSync('git', ['diff', '--quiet', '--', 'web']);
const out = path.resolve(process.env.OWNER_OIDC_SMOKE_OUTPUT || 'work/owner-oidc-browser/result');
assert.ok(!fs.existsSync(out), 'fresh output required');
fs.mkdirSync(out, { recursive: true, mode: 0o700 });
for (const directory of [root, '/tmp']) {
  const stat = fs.statfsSync(directory, { bigint: true });
  assert.ok(stat.bavail * stat.bsize >= 8589934592n + 268435456n);
}
const APP = 'https://127.0.0.1:34441', DISABLED = 'https://127.0.0.1:34444';
const ISSUER = 'http://127.0.0.1:34443';
const RANKING = 'http://127.0.0.1:34446';
const READ_KEY = randomBytes(32).toString('hex');
const publicRanking = launchRankingFixture();
let publicReads = 0;
const CLIENT = 'NONPRODUCTION-owner-client', SECRET = 'NONPRODUCTION-owner-secret';
const OWNER = 'NONPRODUCTION_owner_subject_0001';
const rights = 'nonproduction-owner-rights';
const privateNote = {
  source: 'investanchors',
  statement: 'Synthetic research note visible only to the signed-in owner.',
  publishedAt: '2026-11-17T03:00:00Z',
};
const sessionName = '__Host-stockinsider-owner-session';
const transactionName = '__Host-stockinsider-owner-transaction';
const receipts = [], failures = [], children = [], servers = [];
const navigation = [];
const browserErrors = { console: 0, page: 0, failedRequests: [], http: [] };
const sensitive = new Set([SECRET, OWNER, READ_KEY, 'NONPRODUCTION-unused-access']);
let cleanupVerified = false, summary = null, primaryFailure = null;
let activePage, failureLocation = null, failureCookiePresence = null, activePublicCheck = null;
const cleanupFailures = [];
let browser, scenario = 'owner';
const codes = new Map();
const counts = { authorize: 0, token: 0, jwks: 0, pkce: 0 };
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'NONPRODUCTION-RS256', alg: 'RS256', use: 'sig' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(claims, badSignature = false) {
  const body = `${encode({ alg: 'RS256', typ: 'JWT', kid: jwk.kid })}.${encode(claims)}`;
  const signature = sign('RSA-SHA256', Buffer.from(body), privateKey);
  if (badSignature) signature[0] ^= 1;
  return `${body}.${signature.toString('base64url')}`;
}
function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(value)); }
function noStore(response, html = false) {
  const headers = typeof response.headers === 'function' ? response.headers() : Object.fromEntries(response.headers);
  assert.ok(headers['cache-control']?.includes('private') && headers['cache-control']?.includes('no-store'));
  assert.equal(headers['surrogate-control'], 'no-store');
  assert.equal(headers['referrer-policy'], html ? 'same-origin' : 'no-referrer');
  if (html) assert.ok(headers['x-robots-tag']?.includes('noindex'));
  else assert.ok(headers.vary?.toLowerCase().includes('cookie') && headers.vary?.toLowerCase().includes('authorization'));
}
function record(name) { receipts.push(name); }
function syntheticEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(SUPABASE_|NEXT_PUBLIC_SUPABASE_|OPPORTUNITY_V3_|STOCKINSIDER_|INTERNAL_|CRON_|OPENAI_|ANTHROPIC_|RESEARCH_)/u.test(key)) delete env[key];
  return { ...env, PATH: '/workspace/.tools/node22/node_modules/node/bin:' + env.PATH,
    NEXT_TELEMETRY_DISABLED: '1', STOCKINSIDER_OWNER_OIDC_ENABLED: 'false',
    NODE_TEST_CONTEXT: 'child-v8', LEGACY_RADAR_CORRECTNESS_PROJECTION: 'enabled',
    STOCKINSIDER_VNEXT_ENABLED: 'true', STOCKINSIDER_LAUNCH_RANKING_ENABLED: 'true',
    SUPABASE_URL: RANKING, SUPABASE_SERVICE_ROLE_KEY: READ_KEY };
}
async function startNext(port, preload) {
  const log = fs.openSync(path.join(out, `next-${port}.private.log`), 'wx', 0o600);
  const args = ['--experimental-strip-types', ...(preload ? ['--import', preload] : []),
    'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)];
  const child = spawn(process.execPath, args, { cwd: path.join(root, 'web'), env: syntheticEnvironment(), stdio: ['ignore', log, log] });
  fs.closeSync(log); children.push(child);
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw Error('local_next_exited');
    try { const response = await fetch(`http://127.0.0.1:${port}/private-research`); if (response.status === 200) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('local_next_not_ready');
}
async function front(port, upstream, tls) {
  const server = https.createServer(tls, (req, res) => {
    const proxy = http.request({ host: '127.0.0.1', port: upstream, method: req.method, path: req.url,
      headers: { ...req.headers, host: `127.0.0.1:${port}`, 'x-forwarded-proto': 'https' } }, incoming => {
      res.writeHead(incoming.statusCode || 502, incoming.headers); incoming.pipe(res);
    });
    proxy.on('error', () => { res.writeHead(502).end(); }); req.pipe(proxy);
  });
  server.listen(port, '127.0.0.1'); await once(server, 'listening'); servers.push(server);
}
async function startPublicRanking() {
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/rest/v1/rpc/vnext_launch_ranking_read_v1'
      || req.headers.authorization !== 'Bearer ' + READ_KEY || req.headers.cookie) {
      json(res, 403, { error: 'fixture_rank_projection_refused' }); return;
    }
    let body = '';
    for await (const part of req) {
      body += part;
      if (Buffer.byteLength(body) > 256) { json(res, 413, { error: 'fixture_rank_request_bound' }); return; }
    }
    let args;
    try { args = JSON.parse(body); } catch { json(res, 400, { error: 'fixture_rank_invalid_json' }); return; }
    if (!args || Object.keys(args).length !== 2 || args.p_ranking_run_id !== null || args.p_symbol !== null) {
      json(res, 400, { error: 'fixture_rank_query_refused' }); return;
    }
    publicReads++;
    json(res, 200, publicRanking);
  });
  server.listen(34446, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
}

async function checkPublicRanking(context) {
  const response = await context.request.get(APP + '/api/launch-ranking');
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['cache-control'], 'no-store');
  const body = await response.text();
  for (const value of [...sensitive, privateNote.statement, rights]) assert.ok(!body.includes(value));
  const { ok, result } = JSON.parse(body);
  assert.equal(ok, true);
  assert.equal(result.availability, 'ready');
  assert.equal(result.snapshot.rankingRunId, publicRanking.snapshot.rankingRunId);
  assert.equal(result.snapshot.members.length, 1);
  return result.snapshot;
}

async function checkPublicHome(context, snapshot) {
  activePublicCheck = 'homepage_http_status';
  const response = await context.request.get(APP + '/');
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['set-cookie'], undefined);
  activePublicCheck = 'homepage_owner_data_exclusion';
  const html = await response.text();
  for (const value of [...sensitive, privateNote.statement, rights]) assert.ok(!html.includes(value));
  activePublicCheck = 'homepage_owner_navigation';
  assert.ok(html.includes('href="/private-research"'));
  activePublicCheck = 'homepage_frozen_launch_member';
  assert.ok(html.includes(`data-testid="launch-top10" data-ranking-run-id="${snapshot.rankingRunId}"`));
  assert.equal([...html.matchAll(/data-testid="launch-ranked-member"/gu)].length, snapshot.members.length);
  activePublicCheck = null;
}

async function checkApi(context, url, expected, options = {}) {
  const response = await context.request.get(url, options); assert.equal(response.status(), expected);
  noStore(response);
  return response;
}
async function state(page, value) {
  await page.getByTestId('owner-private-state').waitFor();
  await page.waitForFunction(expected => document.querySelector('[data-testid="owner-private-state"]')?.getAttribute('data-state') === expected, value);
}
try {
  const identity = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', ISSUER);
      if (url.pathname === '/jwks' && req.method === 'GET') { counts.jwks++; return json(res, 200, { keys: [jwk] }); }
      if (url.pathname === '/authorize' && req.method === 'GET') {
        counts.authorize++;
        const p = url.searchParams;
        assert.equal(p.get('client_id'), CLIENT); assert.equal(p.get('redirect_uri'), APP + '/api/owner/callback');
        assert.equal(p.get('response_type'), 'code'); assert.equal(p.get('scope'), 'openid');
        assert.equal(p.get('code_challenge_method'), 'S256'); assert.ok(p.get('nonce') && p.get('state') && p.get('code_challenge'));
        const code = randomBytes(24).toString('base64url');
        sensitive.add(code);
        codes.set(code, { nonce: p.get('nonce'), challenge: p.get('code_challenge'), scenario });
        const target = new URL(p.get('redirect_uri')); target.searchParams.set('code', code);
        target.searchParams.set('state', p.get('state')); target.searchParams.set('iss', ISSUER);
        res.writeHead(303, { location: target.href, 'cache-control': 'no-store' }).end(); return;
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        counts.token++; let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 4096) throw Error('fixture_token_body_bound'); }
        const p = new URLSearchParams(body), grant = codes.get(p.get('code'));
        if (!grant) return json(res, 400, { error: 'invalid_grant' }); codes.delete(p.get('code'));
        assert.equal(p.get('client_id'), CLIENT); assert.equal(p.get('client_secret'), SECRET);
        assert.equal(p.get('grant_type'), 'authorization_code'); assert.equal(p.get('redirect_uri'), APP + '/api/owner/callback');
        const challenge = createHash('sha256').update(p.get('code_verifier') || '').digest('base64url');
        if (challenge !== grant.challenge) return json(res, 400, { error: 'invalid_grant' }); counts.pkce++;
        const now = Math.floor(Date.now() / 1000);
        const claims = { iss: ISSUER, aud: CLIENT, sub: grant.scenario === 'nonowner' ? 'NONPRODUCTION_wrong_owner' : OWNER,
          iat: now - 1, exp: now + 120, nonce: grant.nonce };
        if (grant.scenario === 'expired') { claims.iat = now - 120; claims.exp = now - 60; }
        if (grant.scenario === 'nonce') claims.nonce = 'NONPRODUCTION_wrong_nonce';
        if (grant.scenario === 'issuer') claims.iss = 'https://wrong-issuer.invalid';
        if (grant.scenario === 'audience') claims.aud = 'NONPRODUCTION_wrong_audience';
        const token = jwt(claims, grant.scenario === 'signature'); sensitive.add(token);
        return json(res, 200, { access_token: 'NONPRODUCTION-unused-access', token_type: 'Bearer', expires_in: 120, id_token: token });
      }
      res.writeHead(404).end();
    } catch { failures.push('fixture_identity_protocol_error'); json(res, 400, { error: 'fixture_request_invalid' }); }
  });
  identity.listen(34443, '127.0.0.1'); await once(identity, 'listening'); servers.push(identity);
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=NONPRODUCTION-local-oidc', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', path.join(out, 'fixture-tls.private.key'), '-out', path.join(out, 'fixture-tls.crt')], { stdio: 'ignore' });
  fs.chmodSync(path.join(out, 'fixture-tls.private.key'), 0o600);
  const tls = { key: fs.readFileSync(path.join(out, 'fixture-tls.private.key')), cert: fs.readFileSync(path.join(out, 'fixture-tls.crt')) };
  const bootstrap = path.join(out, 'trusted-bootstrap.mjs');
  const ownerSource = pathToFileURL(path.join(root, 'web/src/lib/vnext/owner-oidc.ts')).href;
  const notesSource = pathToFileURL(path.join(root, 'web/src/lib/vnext/owner-research-notes.ts')).href;
  fs.writeFileSync(bootstrap, `
import { createOwnerOidcRuntime, installOwnerOidcRuntimeForTests } from ${JSON.stringify(ownerSource)};
import { createOwnerNotesReader } from ${JSON.stringify(notesSource)};
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (!${JSON.stringify([ISSUER, RANKING])}.includes(u.origin)) throw Error('nonproduction_outbound_refused');
  return originalFetch(input, init);
};
const readNotes = createOwnerNotesReader(${JSON.stringify(JSON.stringify({ [OWNER]: rights }))}, async rightsSubject => {
  if (rightsSubject !== ${JSON.stringify(rights)}) throw Error('unexpected_synthetic_rights_binding');
  return ${JSON.stringify([privateNote])};
});
installOwnerOidcRuntimeForTests(createOwnerOidcRuntime(
  ${JSON.stringify({ appOrigin: APP, clientId: CLIENT, clientSecret: SECRET, ownerSubjects: [OWNER] })},
  ${JSON.stringify({ providerOrigin: ISSUER, sessionTtlSeconds: 12 })},
  readNotes,
));
`, { mode: 0o600, flag: 'wx' });
  await startPublicRanking();
  await startNext(34442, bootstrap); await startNext(34445);
  await front(34441, 34442, tls); await front(34444, 34445, tls);
  const executablePath = [process.env.OWNER_OIDC_BROWSER_EXECUTABLE, '/usr/bin/chromium',
    '/usr/bin/google-chrome', chromium.executablePath()].find(candidate => candidate && fs.existsSync(candidate));
  assert.ok(executablePath, 'installed Chromium-engine browser required');
  browser = await chromium.launch({ executablePath, headless: true });
  for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
    await context.route('**/*', route => [APP + '/', DISABLED + '/', ISSUER + '/'].some(prefix => route.request().url().startsWith(prefix)) ? route.continue() : route.abort());
    const page = await context.newPage();
    activePage = page;
    page.on('console', message => { if (message.type() === 'error') browserErrors.console++; });
    page.on('pageerror', () => { browserErrors.page++; });
    page.on('requestfailed', request => {
      if (browserErrors.failedRequests.length >= 100) return;
      const url = new URL(request.url());
      const reason = request.failure()?.errorText;
      const route = url.pathname === '/api/owner/session' ? 'session'
        : url.pathname === '/api/owner/research' ? 'research' : 'other';
      browserErrors.failedRequests.push({
        route, blockedExternal: ![APP, DISABLED, ISSUER].includes(url.origin),
        reason: ['net::ERR_ABORTED', 'net::ERR_FAILED'].includes(reason) ? reason : 'other',
      });
    });
    page.on('response', response => {
      const url = new URL(response.url());
      if (response.status() >= 400 && browserErrors.http.length < 100) {
        const route = ['/api/owner/session', '/api/owner/research', '/api/owner/callback'].includes(url.pathname)
          ? url.pathname : 'other';
        browserErrors.http.push({ route, status: response.status(), disabled: url.origin === DISABLED });
      }
      if (response.request().isNavigationRequest()) navigation.push({ origin: url.origin === ISSUER ? 'local_idp' : url.origin === APP ? 'enabled_app' : 'disabled_app', path: url.pathname, status: response.status() });
    });
    noStore(await page.goto(APP + '/private-research'), true); await state(page, 'signed_out');
    await checkApi(context, APP + '/api/owner/research', 401); record(viewport.name + ':unauthenticated-http');
    const publicBefore = await checkPublicRanking(context);
    const csrf = await context.request.post(APP + '/api/owner/login', { headers: { Origin: 'https://attacker.invalid' }, maxRedirects: 0 });
    assert.equal(csrf.status(), 403); noStore(csrf); record(viewport.name + ':csrf-rejected');
    scenario = 'owner'; await page.getByTestId('owner-login-submit').click(); await state(page, 'authenticated');
    const cookies = await context.cookies(APP); const sessionCookie = cookies.find(value => value.name === sessionName);
    assert.ok(sessionCookie?.httpOnly && sessionCookie.secure && sessionCookie.sameSite === 'Lax' && sessionCookie.path === '/');
    assert.ok(!cookies.some(value => value.name === transactionName));
    const savedSession = sessionCookie.value;
    sensitive.add(savedSession);
    const status = await checkApi(context, APP + '/api/owner/session', 200); assert.equal((await status.json()).authenticated, true);
    const privateResult = await checkApi(context, APP + '/api/owner/research', 200);
    assert.deepEqual((await privateResult.json()).research, { status: 'available', rows: [privateNote] });
    const visibleNote = page.getByText(privateNote.statement, { exact: true });
    await visibleNote.waitFor({ state: 'visible' });
    assert.equal(await page.locator(`time[datetime="${privateNote.publishedAt}"]`).count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const privateHtml = await page.content(); for (const value of sensitive) assert.ok(!privateHtml.includes(value));
    await page.screenshot({ path: path.join(out, `${viewport.name}-owner.png`), fullPage: true });
    record(viewport.name + ':oidc-owner-secure-cookie-shows-private-note');

    const anonymous = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const afterOwnerRead = await checkApi(anonymous, APP + '/api/owner/research', 401);
      assert.ok(!(await afterOwnerRead.text()).includes(privateNote.statement));
      assert.deepEqual(await checkPublicRanking(anonymous), publicBefore);
      await checkPublicHome(anonymous, publicBefore);
    } finally {
      await anonymous.close();
    }
    record(viewport.name + ':anonymous-after-owner-read-has-no-note');
    record(viewport.name + ':anonymous-public-html-excludes-owner-after-owner-read');
    await checkPublicHome(context, publicBefore);
    record(viewport.name + ':public-html-excludes-owner');
    activePublicCheck = 'api_frozen_launch_snapshot';
    assert.deepEqual(await checkPublicRanking(context), publicBefore);
    record(viewport.name + ':public-rank-200-snapshot-unchanged-after-owner-login');
    activePublicCheck = null;
    const logoutCsrf = await context.request.post(APP + '/api/owner/logout', { headers: { Origin: 'https://attacker.invalid' }, maxRedirects: 0 });
    assert.equal(logoutCsrf.status(), 403); noStore(logoutCsrf); record(viewport.name + ':logout-csrf-rejected');
    const loggedOut = page.waitForResponse(response => new URL(response.url()).pathname === '/api/owner/logout' && response.request().method() === 'POST');
    await page.getByTestId('owner-logout-submit').click(); await state(page, 'signed_out');
    assert.equal(await visibleNote.count(), 0);
    const logoutResponse = await loggedOut; assert.equal(logoutResponse.status(), 303); noStore(logoutResponse);
    const replay = await context.request.get(APP + '/api/owner/session', { headers: { Cookie: `${sessionName}=${savedSession}` } });
    assert.equal(replay.status(), 401); record(viewport.name + ':logout-revokes-server-session');
    for (const mode of ['nonowner', 'expired', 'nonce', 'issuer', 'audience', 'signature']) {
      scenario = mode; await page.goto(APP + '/private-research'); await state(page, 'signed_out');
      const rejected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/owner/callback' && response.request().isNavigationRequest());
      await page.getByTestId('owner-login-submit').click(); await page.waitForURL(url => url.pathname === '/api/owner/callback');
      const rejectionResponse = await rejected; assert.equal(rejectionResponse.status(), 401); noStore(rejectionResponse);
      assert.equal((await context.request.get(APP + '/api/owner/session')).status(), 401);
      if (mode === 'nonowner') {
        const rejectedResearch = await checkApi(context, APP + '/api/owner/research', 401);
        assert.ok(!(await rejectedResearch.text()).includes(privateNote.statement));
        record(viewport.name + ':nonowner-research-http-denied');
      }
      record(viewport.name + ':' + mode + '-rejected');
    }
    scenario = 'owner'; await page.goto(APP + '/private-research'); await state(page, 'signed_out');
    await page.getByTestId('owner-login-submit').click(); await state(page, 'authenticated');
    await state(page, 'signed_out'); // Real short-lived fixture session expiry, no clock change.
    assert.equal(await visibleNote.count(), 0);
    await checkApi(context, APP + '/api/owner/research', 401); record(viewport.name + ':session-real-time-expiry');
    const before = { ...counts };
    noStore(await page.goto(DISABLED + '/private-research'), true); await state(page, 'unconfigured');
    await checkApi(context, DISABLED + '/api/owner/session', 503);
    assert.deepEqual(counts, before); assert.equal(await page.getByTestId('owner-login-submit').count(), 0);
    await page.screenshot({ path: path.join(out, `${viewport.name}-disabled.png`), fullPage: true }); record(viewport.name + ':disabled-zero-provider-io');
    await context.close();
  }
  // Actual HTTP callback binding/replay: no browser-cookie shortcut creates a session.
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  scenario = 'owner';
  const login = await context.request.post(APP + '/api/owner/login', { headers: { Origin: APP }, maxRedirects: 0 });
  assert.equal(login.status(), 303); noStore(login); const authorize = login.headers().location;
  const issued = await context.request.get(authorize, { maxRedirects: 0 }); assert.equal(issued.status(), 303);
  const callback = issued.headers().location;
  const bad = new URL(callback); bad.searchParams.set('state', 'NONPRODUCTION-wrong-state');
  const before = counts.token;
  const deniedState = await context.request.get(bad.href, { maxRedirects: 0 });
  assert.equal(deniedState.status(), 401); noStore(deniedState);
  assert.equal(counts.token, before); record('http:state-mismatch-zero-token-exchange');
  assert.equal((await context.request.get(callback, { maxRedirects: 0 })).status(), 401); record('http:consumed-transaction-no-replay');
  await context.close();
  const oneUse = await browser.newContext({ ignoreHTTPSErrors: true });
  const start = await oneUse.request.post(APP + '/api/owner/login', { headers: { Origin: APP }, maxRedirects: 0 });
  const tx = (await oneUse.cookies(APP)).find(value => value.name === transactionName); assert.ok(tx);
  const auth = await oneUse.request.get(start.headers().location, { maxRedirects: 0 });
  const successUrl = auth.headers().location;
  const accepted = await oneUse.request.get(successUrl, { maxRedirects: 0 });
  assert.equal(accepted.status(), 303); noStore(accepted);
  const tokenCount = counts.token;
  assert.equal((await oneUse.request.get(successUrl, { headers: { Cookie: `${transactionName}=${tx.value}` }, maxRedirects: 0 })).status(), 401);
  assert.equal(counts.token, tokenCount); record('http:successful-callback-cannot-redeem-twice');
  await oneUse.close();
  assert.ok(counts.jwks > 0 && counts.pkce > 0 && publicReads >= 6); assert.deepEqual(failures, []);
  assert.equal(browserErrors.page, 0);
  for (const response of browserErrors.http) {
    assert.ok(response.status === 401 && response.route !== 'other'
      || response.status === 503 && response.disabled && response.route === '/api/owner/session');
  }
  const screenshots = fs.readdirSync(out).filter(name => name.endsWith('.png')).map(name => ({ name, sha256: createHash('sha256').update(fs.readFileSync(path.join(out, name))).digest('hex') }));
  summary = { schema: 'stockinsider-owner-oidc-local-browser-v1', buildSource: built,
    harnessCommit: current, runtimeWebTree: webTree, status: 'PASS', cases: receipts.length, receipts, counts, screenshots,
    identity: 'NONPRODUCTION_LOCAL_CONTROLLED_OIDC_ONLY', secureCookieOnTls: true, productionTlsVerificationDisabled: false,
    actualGoogleOwnerOrPrivateContent: false, syntheticNoteRenderedAfterOidc: true, publicApiDataAcceptance: 'SYNTHETIC_ONE_MEMBER_FROZEN_RANK_200_BEFORE_AND_AFTER_OWNER_LOGIN', publicReads,
    browserErrors, databaseOrPaidProviderCalls: 0, productionActions: 0 };
} catch (error) {
  primaryFailure = error;
  try {
    if (activePage) {
      const url = new URL(activePage.url()); failureLocation = { origin: url.origin === ISSUER ? 'local_idp' : url.origin === APP ? 'enabled_app' : 'disabled_app', path: url.pathname };
      const cookies = await activePage.context().cookies(APP);
      failureCookiePresence = { transaction: cookies.some(value => value.name === transactionName), session: cookies.some(value => value.name === sessionName) };
      await activePage.screenshot({ path: path.join(out, 'failure.png'), timeout: 3000 });
    }
  } catch { /* No raw URL, cookie or token is retained in diagnostics. */ }
}
finally {
  try { if (browser) await browser.close(); } catch { cleanupFailures.push('owned_browser_close_failed'); }
  for (const child of children) {
    try {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            const killed = setTimeout(() => reject(Error('owned_next_cleanup_timeout')), 3000);
            child.once('exit', () => { clearTimeout(killed); resolve(); });
          }, 10000);
          child.once('exit', () => { clearTimeout(timer); resolve(); });
          child.kill('SIGTERM');
        });
      }
    } catch { cleanupFailures.push('owned_next_close_failed'); }
  }
  for (const server of servers) {
    try {
      server.closeAllConnections?.();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('owned_listener_cleanup_timeout')), 3000);
        server.close(() => { clearTimeout(timer); resolve(); });
      });
    } catch { cleanupFailures.push('owned_listener_close_failed'); }
  }
  cleanupVerified = cleanupFailures.length === 0;
}
if (primaryFailure || !cleanupVerified) {
  fs.writeFileSync(path.join(out, 'failure-receipt.json'), JSON.stringify({ status: 'FAIL', completedCases: receipts,
    ownedProcessesStopped: cleanupVerified, cleanupFailures, primaryFailure: !!primaryFailure, counts, navigation,
    failureLocation, failureCookiePresence, activePublicCheck, browserErrors }, null, 2) + '\n', { mode: 0o600 });
  throw primaryFailure || Error('owned_fixture_cleanup_failed');
}
assert.ok(summary && cleanupVerified);
fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify({ ...summary, ownedProcessesStopped: cleanupVerified }, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ status: 'PASS', cases: receipts.length, counts, ownedProcessesStopped: true }));
