/**
 * 定錨 reader against a fake browser session serving synthetic pages.
 * No real site, no network (the stock master is a fake fetch), no credentials.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureDeskDataDir, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import { ensureSiteProfileDir, resolveDeskLoginStateDir, writeLoginMarker } from '../core/login-state.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { runSourceSync, SOURCE_CONNECTORS } from './index.ts';
import {
  A1,
  A2,
  A3,
  ARTICLE1,
  ARTICLE2,
  ARTICLE3,
  CATALOG_PAGE1,
  CATALOG_PAGE2,
  CATALOG_PAGE2_URL,
  CATALOG_URL,
  HOME_PAGE,
  LOGIN_FORM,
  MASTER,
} from './investanchors-fixtures.test-fixture.ts';
import type { PageLoad } from './investanchors-page.ts';
import {
  readInvestanchorsArticles,
  readInvestanchorsMentions,
  readInvestanchorsState,
  syncInvestanchors,
  type InvestanchorsContext,
} from './investanchors.ts';

const NOW = new Date('2026-12-08T06:00:00Z');
const INTERVAL = DESK_POLICY.sources.investanchorsMinIntervalMs;
const CAP = DESK_POLICY.sources.investanchorsDailyArticleCap;

type Pages = Record<string, string | Partial<PageLoad>>;
const SITE: Pages = {
  [CATALOG_URL]: CATALOG_PAGE1,
  [CATALOG_PAGE2_URL]: CATALOG_PAGE2,
  [A3]: ARTICLE3,
  [A2]: ARTICLE2,
  [A1]: ARTICLE1,
};

function harness(options: { pages?: Pages; loggedIn?: boolean } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-investanchors-')));
  const dataDir = ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(root, 'desk') } });
  const loginStateDir = resolveDeskLoginStateDir({ env: { DESK_LOGIN_STATE_DIR: path.join(root, 'login') } });
  const profileDir = ensureSiteProfileDir(loginStateDir, 'investanchors');
  if (options.loggedIn !== false) writeLoginMarker(loginStateDir, 'investanchors', new Date('2026-12-07T00:00:00Z'));
  const loads: string[] = [];
  const sleeps: number[] = [];
  const opened: string[] = [];
  let closed = 0;
  let pages = options.pages ?? SITE;
  let now = NOW;
  const context: InvestanchorsContext = {
    dataDir,
    loginStateDir,
    profileDir,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    minMasterRowsPerBoard: 1,
    fetch: (async (input: string) => {
      if (input.includes('openapi')) return Response.json(MASTER);
      throw new Error(`unexpected network call: ${input}`);
    }) as unknown as typeof fetch,
    openSession: async (dir) => {
      opened.push(dir);
      return {
        async load(url) {
          loads.push(url);
          const page = pages[url];
          if (page === undefined) return { requestedUrl: url, finalUrl: url, status: 404, html: '<html><body>not found</body></html>' };
          return typeof page === 'string'
            ? { requestedUrl: url, finalUrl: url, status: 200, html: page }
            : { requestedUrl: url, finalUrl: url, status: 200, html: '', ...page };
        },
        async close() {
          closed += 1;
        },
      };
    },
  };
  return {
    context,
    dataDir,
    loginStateDir,
    loads,
    sleeps,
    opened,
    closed: () => closed,
    setPages: (next: Pages) => {
      pages = next;
    },
    setNow: (next: Date) => {
      now = next;
    },
  };
}

const health = (dataDir: DeskDataDir) =>
  JSON.parse(fs.readFileSync(path.join(dataDir, 'sources/investanchors/health.json'), 'utf8')) as Array<{ ok: boolean; detail: string }>;

test('without an owner login nothing is opened and login_required is reported', async () => {
  const h = harness({ loggedIn: false });
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.match(line.detail, /^定錨: login_required: no owner login yet; run `npm run desk -- login investanchors`/u);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.loads, []);
  assert.deepEqual(health(h.dataDir), [line]);
});

test('reads new articles rate-limited, stores raw text privately and extracts the research fields', async () => {
  const h = harness();
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, true, line.detail);
  assert.match(line.detail, /3 new article\(s\) read \(3\/\d+ today\)/u);
  assert.deepEqual(h.opened, [h.context.profileDir], 'reads only through the owner profile');
  assert.deepEqual(h.loads, [CATALOG_URL, CATALOG_PAGE2_URL, A3, A2, A1], 'newest first; off-site links never opened');
  assert.deepEqual(h.sleeps, [INTERVAL, INTERVAL, INTERVAL, INTERVAL], 'every load after the first waits the minimum interval');
  assert.equal(h.closed(), 1);

  const records = readInvestanchorsArticles(h.dataDir);
  assert.deepEqual(
    records.map(({ id, publishedDate, symbols }) => ({ id, publishedDate, symbols })),
    [
      { id: '17700000000001', publishedDate: '2026-11-20', symbols: [] },
      { id: '17700000000002', publishedDate: '2026-11-28', symbols: ['2317'] },
      { id: '17700000000003', publishedDate: '2026-12-01', symbols: ['2330', '2368'] },
    ],
    'an article page without a date falls back to the catalog date',
  );
  const three = records[2];
  assert.equal(three.eps[0].low, 12.5);
  assert.equal(three.pe[0].high, 18);
  assert.ok(three.thesis.length > 0);
  assert.equal(three.textHash.length, 64);

  const raw = path.join(h.dataDir, 'sources/investanchors/raw/17700000000003.json');
  assert.equal(fs.statSync(raw).mode & 0o777, 0o600);
  assert.match(JSON.parse(fs.readFileSync(raw, 'utf8')).text, /定錨觀點/u);
  assert.equal(readInvestanchorsState(h.dataDir).articleReads, 3);

  // Second run the same day: only the catalog is opened, known articles are skipped,
  // and the persisted last-request time still enforces the interval.
  h.loads.length = 0;
  h.sleeps.length = 0;
  const [again] = await syncInvestanchors(h.context);
  assert.match(again.detail, /0 new article\(s\) read \(3\/\d+ today\)/u);
  assert.deepEqual(h.loads, [CATALOG_URL]);
  assert.deepEqual(h.sleeps, [INTERVAL]);
});

test('the daily cap stops reading and leaves the rest for a later day', async () => {
  const h = harness();
  writeDeskFile(
    h.dataDir,
    'sources/investanchors/state.json',
    serializeDeskDocument({ day: '2026-12-08', articleReads: CAP - 1, lastRequestAt: null, loginRequiredAt: null, failed: {} }),
  );
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, true);
  assert.match(line.detail, new RegExp(`1 new article\\(s\\) read \\(${CAP}/${CAP} today\\); 2 left for a later day`, 'u'));
  assert.deepEqual(h.loads, [CATALOG_URL, CATALOG_PAGE2_URL, A3]);

  h.loads.length = 0;
  h.opened.length = 0;
  const [capped] = await syncInvestanchors(h.context);
  assert.match(capped.detail, /daily cap reached .*nothing opened/u);
  assert.deepEqual(h.opened, [], 'no browser once the cap is used up');

  assert.deepEqual(
    readInvestanchorsState(h.dataDir).pending.map((entry) => entry.id),
    ['17700000000002', '17700000000001'],
    'unread articles are remembered even after they leave the first catalog page',
  );
  // A new Taipei day resets the counter.
  h.setNow(new Date('2026-12-08T16:30:00Z'));
  const [nextDay] = await syncInvestanchors(h.context);
  assert.match(nextDay.detail, /2 new article\(s\) read \(2\//u);
});

test('an expired session at the catalog stops with login_required and is not retried until a new login', async () => {
  const h = harness({ pages: { ...SITE, [CATALOG_URL]: { finalUrl: 'https://investanchors.com/users/sign_in', html: LOGIN_FORM } } });
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.match(line.detail, /login_required: session not logged in at catalog; stopped after 0 new article/u);
  assert.deepEqual(h.loads, [CATALOG_URL], 'exactly one request, no loop');
  assert.equal(readInvestanchorsState(h.dataDir).loginRequiredAt, NOW.toISOString());

  h.opened.length = 0;
  for (let run = 0; run < 3; run += 1) {
    const [again] = await syncInvestanchors(h.context);
    assert.match(again.detail, /login_required: session expired .*not retried, nothing opened/u);
  }
  assert.deepEqual(h.opened, [], 'later runs do not touch the site');
  assert.deepEqual(h.loads, [CATALOG_URL]);

  // The owner logs in again: reading resumes.
  writeLoginMarker(h.loginStateDir, 'investanchors', new Date(NOW.getTime() + 60_000));
  h.setPages(SITE);
  const [resumed] = await syncInvestanchors(h.context);
  assert.equal(resumed.ok, true, resumed.detail);
  assert.equal(readInvestanchorsState(h.dataDir).loginRequiredAt, null);
});

test('a session that expires between articles keeps what was read and opens nothing more', async () => {
  const h = harness({ pages: { ...SITE, [A2]: LOGIN_FORM } });
  const [line] = await syncInvestanchors(h.context);
  assert.match(line.detail, /login_required: session not logged in at article 17700000000002; stopped after 1 new article/u);
  assert.deepEqual(h.loads, [CATALOG_URL, CATALOG_PAGE2_URL, A3, A2]);
  assert.deepEqual(readInvestanchorsArticles(h.dataDir).map((record) => record.id), ['17700000000003']);
  assert.equal(h.closed(), 1, 'the browser is closed on the way out');
});

const SENT_HOME: Partial<PageLoad> = { finalUrl: 'https://investanchors.com/', html: HOME_PAGE };

test('an expired session that sends an article to the home page is confirmed by the catalog, then stops with login_required', async () => {
  const h = harness();
  // The session expires right before A2: from then on every member page goes home.
  const open = h.context.openSession;
  h.context.openSession = async (dir) => {
    const session = await open(dir);
    return {
      ...session,
      async load(url) {
        if (url === A2) h.setPages({ ...SITE, [A2]: SENT_HOME, [CATALOG_URL]: SENT_HOME });
        return session.load(url);
      },
    };
  };
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.match(line.detail, /login_required: session not logged in at article 17700000000002; stopped after 1 new article/u);
  assert.deepEqual(h.loads, [CATALOG_URL, CATALOG_PAGE2_URL, A3, A2, CATALOG_URL], 'one catalog check, no article after the expired one');
  assert.equal(h.sleeps.length, h.loads.length - 1, 'the confirming catalog load is rate-limited too');
  assert.deepEqual(readInvestanchorsArticles(h.dataDir).map((record) => record.id), ['17700000000003']);
  assert.equal(fs.existsSync(path.join(h.dataDir, 'sources/investanchors/raw/17700000000002.json')), false);
  const [again] = await syncInvestanchors(h.context);
  assert.match(again.detail, /login_required: session expired .*not retried, nothing opened/u);
});

test('an article sent to the home page while the catalog still lists articles fails alone and the run goes on', async () => {
  const h = harness({ pages: { ...SITE, [A2]: SENT_HOME } });
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.doesNotMatch(line.detail, /login_required/u);
  assert.match(line.detail, /2 new article\(s\) read .*problems: 17700000000002:article_redirected_out/u);
  assert.deepEqual(h.loads, [CATALOG_URL, CATALOG_PAGE2_URL, A3, A2, CATALOG_URL, A1], 'catalog confirms the login, then the next article is read');
  assert.equal(h.sleeps.length, h.loads.length - 1, 'every load, the confirming catalog included, waits the interval');
  assert.deepEqual(readInvestanchorsArticles(h.dataDir).map((record) => record.id), ['17700000000001', '17700000000003']);
  assert.equal(fs.existsSync(path.join(h.dataDir, 'sources/investanchors/raw/17700000000002.json')), false);
  const state = readInvestanchorsState(h.dataDir);
  assert.equal(state.loginRequiredAt, null, 'still logged in: no new login demanded');
  assert.equal(state.failed['17700000000002']?.reason, 'article_redirected_out');

  // Same day: not reopened. Next day: tried again (and read once the site serves it).
  h.loads.length = 0;
  const [again] = await syncInvestanchors(h.context);
  assert.doesNotMatch(again.detail, /login_required/u);
  assert.deepEqual(h.loads, [CATALOG_URL]);
  h.loads.length = 0;
  h.setPages(SITE);
  h.setNow(new Date('2026-12-09T06:00:00Z'));
  const [nextDay] = await syncInvestanchors(h.context);
  assert.equal(nextDay.ok, true, nextDay.detail);
  assert.deepEqual(h.loads, [CATALOG_URL, A2]);
  assert.deepEqual(readInvestanchorsState(h.dataDir).failed, {});
});

test('an article sent to a login route stops at once without a catalog check', async () => {
  const h = harness({ pages: { ...SITE, [A2]: { finalUrl: 'https://investanchors.com/users/sign_in', html: LOGIN_FORM } } });
  const [line] = await syncInvestanchors(h.context);
  assert.match(line.detail, /login_required: session not logged in at article 17700000000002/u);
  assert.deepEqual(h.loads, [CATALOG_URL, CATALOG_PAGE2_URL, A3, A2]);
});

test('an expired session that sends the catalog to the home page reports login_required, not a page change', async () => {
  const h = harness({ pages: { ...SITE, [CATALOG_URL]: { finalUrl: 'https://investanchors.com/', html: HOME_PAGE } } });
  const [line] = await syncInvestanchors(h.context);
  assert.match(line.detail, /login_required: session not logged in at catalog/u);
  assert.deepEqual(h.loads, [CATALOG_URL]);
});

test('an article redirected to another member page is a failure for that article, never stored under its id', async () => {
  const h = harness({ pages: { ...SITE, [A2]: { finalUrl: A1, html: ARTICLE1 } } });
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.match(line.detail, /problems: 17700000000002:article_redirected/u);
  const ids = readInvestanchorsArticles(h.dataDir).map((record) => record.id);
  assert.deepEqual(ids, ['17700000000001', '17700000000003']);
  assert.equal(readInvestanchorsState(h.dataDir).failed['17700000000002']?.reason, 'article_redirected');
});

test('a failing article is recorded, skipped for the rest of the day and retried on a later day', async () => {
  const h = harness({ pages: { ...SITE, [A2]: { status: 500, html: '<html><body>error</body></html>' } } });
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.match(line.detail, /2 new article\(s\) read .*problems: 17700000000002:http_500/u);
  assert.equal(readInvestanchorsState(h.dataDir).failed['17700000000002'].reason, 'http_500');

  h.loads.length = 0;
  await syncInvestanchors(h.context);
  assert.deepEqual(h.loads, [CATALOG_URL], 'not reopened the same day');
  assert.deepEqual(readInvestanchorsState(h.dataDir).pending.map((entry) => entry.id), ['17700000000002']);

  h.loads.length = 0;
  h.setPages(SITE);
  h.setNow(new Date('2026-12-09T06:00:00Z'));
  const [nextDay] = await syncInvestanchors(h.context);
  assert.equal(nextDay.ok, true, nextDay.detail);
  assert.ok(h.loads.includes(A2));
  assert.deepEqual(readInvestanchorsState(h.dataDir).failed, {});
});

test('a browser that cannot start becomes a source-health failure', async () => {
  const h = harness();
  h.context.openSession = async () => {
    throw new Error('playwright_not_installed');
  };
  const [line] = await syncInvestanchors(h.context);
  assert.equal(line.ok, false);
  assert.match(line.detail, /browser_unavailable: playwright_not_installed/u);
});

test('mentions follow the shared 30-day / dated-catalyst freshness rule', async () => {
  const h = harness();
  await syncInvestanchors(h.context);
  const fresh = readInvestanchorsMentions(h.dataDir, '2026-12-08');
  assert.deepEqual([...fresh.keys()].sort(), ['2317', '2330', '2368']);
  assert.equal(fresh.get('2368')?.[0].source, 'investanchors');
  // 2027-02-01: older than 30 days; only 2368 has a dated catalyst (2027-03) ahead.
  assert.deepEqual([...readInvestanchorsMentions(h.dataDir, '2027-02-01').keys()], ['2368']);
});

test('the registry runs 定錨 next to Telegram and reports a missing login-state dir as a health line', async () => {
  assert.deepEqual(
    SOURCE_CONNECTORS.map((connector) => connector.id),
    ['telegram', 'investanchors', 'podcast', 'threads'],
  );
  const h = harness();
  const investanchors = SOURCE_CONNECTORS.filter((connector) => connector.id === 'investanchors');
  const [missing] = await runSourceSync({ dataDir: h.dataDir, fetch: h.context.fetch, now: h.context.now }, investanchors);
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /login_state_unavailable/u);

  const [line] = await runSourceSync(
    {
      dataDir: h.dataDir,
      fetch: h.context.fetch,
      now: h.context.now,
      sleep: h.context.sleep,
      minMasterRowsPerBoard: 1,
      loginStateDir: h.loginStateDir,
      openInvestanchorsSession: h.context.openSession,
    },
    investanchors,
  );
  assert.equal(line.ok, true, line.detail);
  assert.deepEqual(h.opened, [path.join(h.loginStateDir, 'investanchors', 'profile')]);
});
