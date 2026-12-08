import assert from 'node:assert/strict';
import test from 'node:test';
import { DeskHttp } from './http.ts';

function harness(responses: Array<() => Response | Promise<Response>>) {
  const clock = { now: 0 };
  const calls: Array<{ url: string; at: number }> = [];
  const sleeps: number[] = [];
  const http = new DeskHttp({
    fetchImpl: async (url) => {
      calls.push({ url, at: clock.now });
      const next = responses.shift();
      if (!next) throw new Error('no more responses');
      return next();
    },
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.now += ms;
    },
    minIntervalMs: { 'www.twse.com.tw': 3_000 },
    retryDelaysMs: [5_000, 30_000],
    curlFallbackHosts: [],
  });
  return { http, calls, sleeps, clock };
}

const URL_A = 'https://www.twse.com.tw/rwd/zh/fund/T86?date=20261204&selectType=ALLBUT0999&response=json';

test('JSON success returns the payload, its hash and size', async () => {
  const { http } = harness([() => Response.json({ stat: 'OK' })]);
  const outcome = await http.getJson(URL_A);
  assert.equal(outcome.terminal, 'complete');
  assert.deepEqual(outcome.payload, { stat: 'OK' });
  assert.match(outcome.sha256 ?? '', /^[0-9a-f]{64}$/u);
  assert.equal(outcome.tries, 1);
});

test('5xx and network errors are retried with back-off, then succeed', async () => {
  const { http, sleeps, calls } = harness([
    () => new Response('oops', { status: 502 }),
    () => {
      throw new TypeError('fetch failed');
    },
    () => Response.json({ stat: 'OK' }),
  ]);
  const outcome = await http.getJson(URL_A);
  assert.equal(outcome.terminal, 'complete');
  assert.equal(outcome.tries, 3);
  assert.equal(calls.length, 3);
  assert.ok(sleeps.includes(5_000) && sleeps.includes(30_000));
});

test('an HTML edge page is `blocked` and retried; a 404 is not retried', async () => {
  const blocked = harness([0, 1, 2].map(() => () => new Response('<html>Request Rejected</html>', { status: 200 })));
  const outcome = await blocked.http.getJson(URL_A);
  assert.equal(outcome.terminal, 'blocked');
  assert.equal(outcome.tries, 3);
  assert.equal(outcome.payload, null);

  const missing = harness([() => new Response('{"error":"nope"}', { status: 404 })]);
  const notFound = await missing.http.getJson(URL_A);
  assert.equal(notFound.terminal, 'http_error');
  assert.equal(notFound.tries, 1);
});

test('oversized bodies are refused without parsing', async () => {
  const clock = { now: 0 };
  const http = new DeskHttp({
    fetchImpl: async () => new Response('x'.repeat(2_000)),
    now: () => clock.now,
    sleep: async () => undefined,
    maxBodyBytes: 1_000,
    retryDelaysMs: [],
  });
  const outcome = await http.getJson(URL_A);
  assert.equal(outcome.terminal, 'http_error');
  assert.equal(outcome.detail, 'response_too_large');
});

test('requests to the same host wait for the minimum interval; other hosts do not', async () => {
  const { http, calls } = harness([0, 1, 2].map(() => () => Response.json({})));
  await http.getJson(URL_A);
  await http.getJson(URL_A);
  await http.getJson('https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=x');
  assert.equal(calls[1].at - calls[0].at, 3_000);
  assert.equal(calls[2].at, calls[1].at, 'a different host is not delayed by TWSE pacing');
});

test('concurrent requests to one host are serialised and spaced', async () => {
  const { http, calls } = harness([0, 1, 2].map(() => () => Response.json({})));
  await Promise.all([http.getJson(URL_A), http.getJson(URL_A), http.getJson(URL_A)]);
  assert.deepEqual(calls.map((c) => c.at), [0, 3_000, 6_000]);
});

test('a network error on a curl-enabled host falls back to curl, but never with credentials', async () => {
  const curlCalls: string[] = [];
  const http = new DeskHttp({
    fetchImpl: async () => {
      throw new TypeError('socket hang up');
    },
    now: () => 0,
    sleep: async () => undefined,
    retryDelaysMs: [],
    curlFallbackHosts: ['www.tpex.org.tw'],
    curlImpl: async (url) => {
      curlCalls.push(url);
      return { status: 200, body: '{"ok":true}' };
    },
  });
  const viaCurl = await http.getJson('https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=x');
  assert.equal(viaCurl.terminal, 'complete');
  assert.equal(curlCalls.length, 1);
  const withToken = await http.getJson('https://www.tpex.org.tw/x', { Authorization: 'Bearer secret' });
  assert.equal(withToken.terminal, 'network_error');
  assert.equal(curlCalls.length, 1);
  assert.ok(!JSON.stringify(withToken).includes('secret'));
});
