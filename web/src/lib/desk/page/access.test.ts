import assert from 'node:assert/strict';
import test from 'node:test';
import { deskPageAccess, hostName, isDeskPath, isLoopbackHost } from './access.ts';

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
    assert.deepEqual(deskPageAccess({ enabled, headers: local }), { allowed: false, reason: 'disabled' }, String(enabled));
  }
  assert.deepEqual(deskPageAccess({ enabled: '1', headers: local }), { allowed: true });
});

test('a non-loopback host is refused even when enabled', () => {
  assert.deepEqual(deskPageAccess({ enabled: '1', headers: headers({ host: '5.104.83.211' }) }), { allowed: false, reason: 'non_loopback_host' });
  assert.deepEqual(deskPageAccess({ enabled: '1', headers: headers({}) }), { allowed: false, reason: 'non_loopback_host' });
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
    assert.deepEqual(deskPageAccess({ enabled: '1', headers: headers({ host: 'localhost:3000', ...extra }) }), { allowed: false, reason: 'proxied' }, JSON.stringify(extra));
  }
  assert.deepEqual(deskPageAccess({ enabled: '1', headers: headers({ host: 'localhost:3000', 'x-forwarded-for': '127.0.0.1', forwarded: 'for="[::1]"' }) }), { allowed: true });
});

test('desk paths', () => {
  assert.equal(isDeskPath('/desk'), true);
  assert.equal(isDeskPath('/desk/anything'), true);
  assert.equal(isDeskPath('/desktop'), false);
  assert.equal(isDeskPath('/'), false);
});
