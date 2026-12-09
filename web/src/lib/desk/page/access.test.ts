import assert from 'node:assert/strict';
import test from 'node:test';
import { deskPageAccess, deskPageAccessFromEnv, hostName, isDeskPath, isLoopbackBoundOrigin, isLoopbackHost } from './access.ts';

const bound = 'http://127.0.0.1:3000';

const headers = (values: Record<string, string>) => ({ get: (name: string) => values[name.toLowerCase()] ?? null });

test('host names: ports and IPv6 brackets are stripped', () => {
  assert.equal(hostName('127.0.0.1:3000'), '127.0.0.1');
  assert.equal(hostName('[::1]:3000'), '::1');
  assert.equal(hostName('LOCALHOST'), 'localhost');
  assert.equal(hostName('::1'), '::1');
  assert.equal(hostName(''), null);
  assert.equal(hostName(null), null);
});

test('loopback hosts', () => {
  for (const host of ['localhost', 'localhost:18004', '127.0.0.1', '127.1.2.3:80', '[::1]:3000', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  for (const host of ['5.104.83.211', '192.168.1.10:3000', 'example.com', 'localhost.example.com', '127.0.0.1.nip.io', '0.0.0.0', '128.0.0.1', '127.0.0.256', '[::2]', null]) {
    assert.equal(isLoopbackHost(host), false, String(host));
  }
});

test('page is off unless DESK_PAGE_ENABLED is exactly 1', () => {
  const local = headers({ host: '127.0.0.1:3000' });
  for (const enabled of [undefined, '', '0', 'true', 'yes']) {
    assert.deepEqual(deskPageAccess({ enabled, serverOrigin: bound, headers: local }), { allowed: false, reason: 'disabled' }, String(enabled));
  }
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: bound, headers: local }), { allowed: true });
});

test('a non-loopback host is refused even when enabled', () => {
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: bound, headers: headers({ host: '5.104.83.211' }) }), { allowed: false, reason: 'non_loopback_host' });
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: bound, headers: headers({}) }), { allowed: false, reason: 'non_loopback_host' });
});

test('a non-loopback proxy header is refused (the page sits behind a proxy)', () => {
  const cases: Array<Record<string, string>> = [
    { 'x-forwarded-host': 'desk.example.com' },
    { 'x-forwarded-for': '203.0.113.9' },
    { 'x-forwarded-for': '127.0.0.1, 203.0.113.9' },
    { 'x-real-ip': '10.0.0.5' },
    { forwarded: 'for=203.0.113.9;host=127.0.0.1' },
    { forwarded: 'proto=https' },
  ];
  for (const extra of cases) {
    assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: bound, headers: headers({ host: 'localhost:3000', ...extra }) }), { allowed: false, reason: 'proxied' }, JSON.stringify(extra));
  }
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: bound, headers: headers({ host: 'localhost:3000', 'x-forwarded-for': '127.0.0.1', forwarded: 'for="[::1]"' }) }), { allowed: true });
});

test('desk paths', () => {
  assert.equal(isDeskPath('/desk'), true);
  assert.equal(isDeskPath('/desk/anything'), true);
  assert.equal(isDeskPath('/desktop'), false);
  assert.equal(isDeskPath('/'), false);
});

test('the server must listen on 127.0.0.1: next reports every-interface binds as localhost or [::1]', () => {
  assert.equal(isLoopbackBoundOrigin('http://127.0.0.1:3117'), true);
  assert.equal(isLoopbackBoundOrigin('http://127.0.0.2:80'), true);
  // No --hostname / 0.0.0.0 -> `localhost`; `--hostname ::` -> `[::1]`: both listen on the LAN.
  for (const origin of ['http://localhost:3000', 'http://[::1]:3000', 'http://192.168.0.179:3000', 'http://0.0.0.0:3000', 'not a url', '', undefined]) {
    assert.equal(isLoopbackBoundOrigin(origin), false, String(origin));
  }
});

test('a LAN client spoofing Host and X-Forwarded-For is refused when the server listens on every interface', () => {
  const spoofed = headers({ host: 'localhost', 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1' });
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: 'http://localhost:3119', headers: spoofed }), { allowed: false, reason: 'server_not_loopback_bound' });
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: undefined, headers: spoofed }), { allowed: false, reason: 'server_not_loopback_bound' });
  assert.deepEqual(deskPageAccess({ enabled: '1', serverOrigin: 'http://127.0.0.1:3119', headers: spoofed }), { allowed: true });
});

test('env reader uses DESK_PAGE_ENABLED and __NEXT_PRIVATE_ORIGIN', () => {
  const local = headers({ host: '127.0.0.1:3000' });
  assert.deepEqual(deskPageAccessFromEnv(local, { DESK_PAGE_ENABLED: '1', __NEXT_PRIVATE_ORIGIN: bound }), { allowed: true });
  assert.deepEqual(deskPageAccessFromEnv(local, { DESK_PAGE_ENABLED: '1' }), { allowed: false, reason: 'server_not_loopback_bound' });
  assert.deepEqual(deskPageAccessFromEnv(local, { __NEXT_PRIVATE_ORIGIN: bound }), { allowed: false, reason: 'disabled' });
});
