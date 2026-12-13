/**
 * `desk` command line: a small registry so later cards add a subcommand by
 * replacing its entry here (no package.json change needed).
 *
 * Usage: npm run desk -- <command> [args]
 */
import { DESK_POLICY_VERSION } from '../core/policy.ts';
import { DESK_DATA_DIR_ENV, DeskDataDirError, ensureDeskDataDir, resolveDeskDataDir, writeDeskFile } from '../core/data-dir.ts';
import { createTradingCalendar } from '../core/calendar.ts';
import { isIsoDate, taipeiDate } from '../core/time.ts';
import { DEFAULT_BACKFILL_TRADING_DAYS, runMarketIngest, type IngestReport } from '../core/market/ingest.ts';
import { loadMarketCalendar, summarizeMarketData } from '../core/market/read.ts';
import { FINMIND_TOKEN_ENV } from '../core/market/finmind-fallback.ts';
import { DAILY_DATASETS, MONTHLY_DATASETS, MARKET_BOARDS, type MarketDataset } from '../core/market/types.ts';
import type { MarketBoard } from '../core/types.ts';
import {
  DESK_LOGIN_STATE_DIR_ENV,
  ensureSiteProfileDir,
  resolveDeskLoginStateDir,
  writeLoginMarker,
  type DeskLoginStateDir,
} from '../core/login-state.ts';
import { SOURCE_CONNECTORS, runSourceSync } from '../sources/index.ts';
import { INVESTANCHORS_SITE, type OpenInvestanchorsSession } from '../sources/investanchors.ts';
import { DEFAULT_PODCAST_IMPORT_DIR, createLocalPodcastTools, type PodcastLocalTools } from '../sources/podcast.ts';
import { INVESTANCHORS_LOGIN_URL } from '../sources/investanchors-page.ts';
import { THREADS_SOURCE } from '../sources/threads-discovery.ts';
import { runMarketRegime } from '../regime/run.ts';
import { runLaunchedScan } from '../launched/run.ts';
import { runValuation } from '../valuation/run.ts';
import { runTiming } from '../timing/run.ts';
import { runCheapValue } from '../cheap-value/run.ts';
import { runDailyReport } from '../funnel/run.ts';
import { runOutcomes } from '../outcomes/run.ts';
import { winRateText } from '../outcomes/render.ts';
import type { InteractiveLoginOptions, InteractiveLoginResult } from '../sources/investanchors-browser.ts';
import { runScheduledClose } from '../schedule/close-job.ts';
import { buildCloseJobPlist, LAUNCHD_LABEL, machineOffsetMinutes, taipeiClockToLocal } from '../schedule/launchd.ts';
import { DESK_POLICY } from '../core/policy.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Browser seams; the defaults load Playwright lazily. */
export interface DeskBrowserAdapter {
  openSession: OpenInvestanchorsSession;
  interactiveLogin: (profileDir: string, options: InteractiveLoginOptions) => Promise<InteractiveLoginResult>;
}

const playwrightAdapter: DeskBrowserAdapter = {
  openSession: async (profileDir) => (await import('../sources/investanchors-browser.ts')).openPlaywrightSession(profileDir),
  interactiveLogin: async (profileDir, options) =>
    (await import('../sources/investanchors-browser.ts')).runInteractiveLogin(profileDir, options),
};

export interface DeskCommandContext {
  args: string[];
  env: Record<string, string | undefined>;
  now: () => Date;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  fetch: typeof fetch;
  browser: DeskBrowserAdapter;
  /** Local transcription seam; defaults to mlx-whisper + OpenCC on the external disk. */
  podcastTools?: PodcastLocalTools;
}

export interface DeskCommand {
  name: string;
  summary: string;
  /** Card that implements the command; `null` once implemented. */
  plannedBy: string | null;
  run: (context: DeskCommandContext) => Promise<number> | number;
}

function planned(name: string, summary: string, card: string): DeskCommand {
  return {
    name,
    summary,
    plannedBy: card,
    run(context) {
      context.stderr(`desk ${name}: not implemented yet (planned in ${card}).`);
      return 2;
    },
  };
}

const doctor: DeskCommand = {
  name: 'doctor',
  summary: 'Check the private data directory guard and print the policy version',
  plannedBy: null,
  run(context) {
    context.stdout(`policy: ${DESK_POLICY_VERSION}`);
    context.stdout(`taipei date: ${taipeiDate(context.now())}`);
    const calendar = createTradingCalendar();
    context.stdout(`latest closed trading day (weekday-only calendar): ${calendar.latestClosedTradingDay(context.now())}`);
    try {
      const dir = resolveDeskDataDir({ env: context.env });
      context.stdout(`data dir: ${dir} (ok; nothing written)`);
      const official = loadMarketCalendar(dir);
      if (official.closedDatesKnown) context.stdout(`latest closed trading day (official calendar): ${official.latestClosedTradingDay(context.now())}`);
      return 0;
    } catch (error) {
      if (error instanceof DeskDataDirError) {
        context.stderr(`data dir: ${error.message}`);
        return 1;
      }
      throw error;
    }
  },
};

function loginStateDirOrReport(context: DeskCommandContext): DeskLoginStateDir | null {
  try {
    return resolveDeskLoginStateDir({ env: context.env });
  } catch (error) {
    if (!(error instanceof DeskDataDirError)) throw error;
    context.stderr(`login state dir: ${error.message}`);
    return null;
  }
}

const LOGIN_SITES: Record<string, string> = { [INVESTANCHORS_SITE]: INVESTANCHORS_LOGIN_URL };

/** 定錨 keeps its browser profile and Threads an owner-provided token file in the login-state directory. */
const needsLoginState = (ids: readonly string[]) => ids.includes(INVESTANCHORS_SITE) || ids.includes(THREADS_SOURCE);

const login: DeskCommand = {
  name: 'login',
  summary: 'Open a visible browser so the owner logs into 定錨 once (`login investanchors`); no password is asked or stored',
  plannedBy: null,
  async run(context) {
    const [site, ...rest] = context.args;
    if (!site || !(site in LOGIN_SITES) || rest.length) {
      context.stderr(`desk login: usage \`npm run desk -- login <site>\`; sites: ${Object.keys(LOGIN_SITES).join(', ')}.`);
      return 2;
    }
    const stateDir = loginStateDirOrReport(context);
    if (!stateDir) return 1;
    const profileDir = ensureSiteProfileDir(stateDir, site);
    const url = LOGIN_SITES[site];
    let result: InteractiveLoginResult;
    try {
      result = await context.browser.interactiveLogin(profileDir, {
        url,
        onReady: () => {
          context.stdout(`A browser window is open at ${url}.`);
          context.stdout('Log in there yourself. The desk never asks for, reads or stores your password.');
          context.stdout('Close the browser window when you are done.');
        },
      });
    } catch (error) {
      context.stderr(`desk login: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (result === 'timed_out') {
      context.stderr('desk login: the window was left open too long and was closed; run the command again.');
      return 1;
    }
    writeLoginMarker(stateDir, site, context.now());
    context.stdout(`Login state kept under ${stateDir} (browser profile and a timestamp; no password).`);
    context.stdout(`Next: \`npm run desk -- sources ${site}\` reads new articles; an expired session reports login_required.`);
    return 0;
  },
};

const sources: DeskCommand = {
  name: 'sources',
  summary: 'Sync sources (`sources [telegram] [investanchors] [podcast] [threads]`); PTT is not connected yet',
  plannedBy: null,
  async run(context) {
    const wanted = context.args.length ? context.args : SOURCE_CONNECTORS.map((connector) => connector.id);
    const unknown = wanted.filter((id) => !SOURCE_CONNECTORS.some((connector) => connector.id === id));
    if (unknown.length) {
      context.stderr(`desk sources: unknown source "${unknown.join(', ')}".`);
      return 2;
    }
    let dataDir;
    try {
      dataDir = ensureDeskDataDir({ env: context.env });
    } catch (error) {
      if (!(error instanceof DeskDataDirError)) throw error;
      context.stderr(`data dir: ${error.message}`);
      return 1;
    }
    const loginStateDir = needsLoginState(wanted) ? (loginStateDirOrReport(context) ?? undefined) : undefined;
    const lines = await runSourceSync(
      {
        dataDir,
        fetch: context.fetch,
        now: context.now,
        loginStateDir,
        openInvestanchorsSession: context.browser.openSession,
        podcastTools: context.podcastTools ?? createLocalPodcastTools(context.env),
        podcastImportDir: context.env.DESK_PODCAST_IMPORT_DIR?.trim() || DEFAULT_PODCAST_IMPORT_DIR,
        env: context.env,
      },
      SOURCE_CONNECTORS.filter((connector) => wanted.includes(connector.id)),
    );
    for (const line of lines) context.stdout(`${line.ok ? 'ok  ' : 'FAIL'} ${line.source}  ${line.detail}`);
    return lines.every((line) => line.ok) ? 0 : 1;
  },
};

const MARKET_USAGE = 'Usage: npm run desk -- market [--date YYYY-MM-DD] [--offline]';

const market: DeskCommand = {
  name: 'market',
  summary: 'Market exposure call: normal / reduced / cash / unknown (`market [--date YYYY-MM-DD] [--offline]`)',
  plannedBy: null,
  async run(context) {
    const rest = [...context.args];
    let date: string | undefined;
    let offline = false;
    while (rest.length) {
      const flag = rest.shift();
      if (flag === '--offline') offline = true;
      else if (flag === '--date' && isIsoDate(rest[0])) date = rest.shift();
      else {
        context.stderr(MARKET_USAGE);
        return 2;
      }
    }
    try {
      const dataDir = ensureDeskDataDir({ env: context.env });
      const result = await runMarketRegime({ dataDir, now: context.now, date, offline, fetch: context.fetch });
      context.stdout(result.markdown);
      context.stdout(`written: ${result.jsonPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk market: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};

const LAUNCHED_USAGE = 'Usage: npm run desk -- launched [--date YYYY-MM-DD]';

const launched: DeskCommand = {
  name: 'launched',
  summary: 'Scan stored data for launched stocks and update the watchlist (`launched [--date YYYY-MM-DD]`)',
  plannedBy: null,
  run(context) {
    const [flag, value, ...rest] = context.args;
    if (context.args.length && (flag !== '--date' || !isIsoDate(value) || rest.length)) {
      context.stderr(LAUNCHED_USAGE);
      return 2;
    }
    try {
      const dataDir = ensureDeskDataDir({ env: context.env });
      const result = runLaunchedScan({ dataDir, now: context.now, date: value });
      const { document } = result;
      const eligible = document.launched.filter((item) => item.top10Eligible).length;
      context.stdout(`launched ${document.tradingDate}: scanned ${document.scanned}, launched ${document.launched.length} (Top 10 eligible ${eligible}), watchlist ${document.watchlist.length}, insufficient_history ${document.insufficientHistory.length}`);
      for (const gap of document.gaps) context.stdout(`gap ${gap.dataset}: ${gap.reason}`);
      context.stdout(`written: ${result.jsonPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk launched: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};

const VALUATION_USAGE = 'Usage: npm run desk -- valuation [--date YYYY-MM-DD]';

const valuation: DeskCommand = {
  name: 'valuation',
  summary: 'Anchored valuation of the launched stocks: EPS x own P/E band, 15% base-upside gate (`valuation [--date YYYY-MM-DD]`)',
  plannedBy: null,
  run(context) {
    const [flag, value, ...rest] = context.args;
    if (context.args.length && (flag !== '--date' || !isIsoDate(value) || rest.length)) {
      context.stderr(VALUATION_USAGE);
      return 2;
    }
    try {
      const dataDir = ensureDeskDataDir({ env: context.env });
      const { document, jsonPath } = runValuation({ dataDir, now: context.now, date: value });
      context.stdout(
        `valuation ${document.tradingDate}: launched ${document.counts.launched}, promoted ${document.promoted.length} (base upside >= ${Math.round(document.gate * 100)}%), below gate ${document.belowGate.length}, momentum-only ${document.momentumOnly.length}`,
      );
      context.stdout(`P/E history: ${document.peHistory.monthEndsStored} month-ends stored (${document.peHistory.from ?? '-'}..${document.peHistory.to ?? '-'})`);
      for (const gap of document.gaps) context.stdout(`gap ${gap.dataset}: ${gap.reason}`);
      for (const error of document.inputErrors) context.stdout(`input error: ${error}`);
      context.stdout(`written: ${jsonPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk valuation: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};

const TIMING_USAGE = 'Usage: npm run desk -- timing [--date YYYY-MM-DD]';

const timing: DeskCommand = {
  name: 'timing',
  summary: 'Technical and chips timing score, ordering only stocks that passed valuation (`timing [--date YYYY-MM-DD]`)',
  plannedBy: null,
  run(context) {
    const [flag, value, ...rest] = context.args;
    if (context.args.length && (flag !== '--date' || !isIsoDate(value) || rest.length)) {
      context.stderr(TIMING_USAGE);
      return 2;
    }
    try {
      const dataDir = ensureDeskDataDir({ env: context.env });
      const { document, jsonPath } = runTiming({ dataDir, now: context.now, date: value });
      context.stdout(
        `timing ${document.tradingDate}: passed valuation ${document.counts.promoted}, ordered ${document.ordered.length}, not ordered ${document.notOrdered.length}, chips gaps ${document.counts.chips_incomplete}; not scored ${document.notScored.length}`,
      );
      for (const item of document.ordered) {
        const plan = item.timing.plan;
        context.stdout(`${item.rank}. ${item.symbol} ${item.name} ${item.timing.score}/${item.timing.maxScore}${plan ? ` zone ${plan.entryZone.low}~${plan.entryZone.high} stop ${plan.stop.price} (research reference)` : ''}`);
      }
      for (const item of document.notOrdered) context.stdout(`not ordered ${item.symbol} ${item.name}: ${item.notOrderedReason}`);
      for (const gap of document.gaps) context.stdout(`gap ${gap.dataset}: ${gap.reason}`);
      context.stdout(`written: ${jsonPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk timing: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};

const CHEAP_VALUE_USAGE = 'Usage: npm run desk -- cheap-value [--date YYYY-MM-DD]';

const cheapValue: DeskCommand = {
  name: 'cheap-value',
  summary: 'Cheap-value list (low P/E vs own history and market; no launch required) (`cheap-value [--date YYYY-MM-DD]`)',
  plannedBy: null,
  run(context) {
    const [flag, value, ...rest] = context.args;
    if (context.args.length && (flag !== '--date' || !isIsoDate(value) || rest.length)) {
      context.stderr(CHEAP_VALUE_USAGE);
      return 2;
    }
    try {
      const dataDir = ensureDeskDataDir({ env: context.env });
      const { document, jsonPath } = runCheapValue({ dataDir, now: context.now, date: value });
      context.stdout(`cheap-value ${document.tradingDate}: scanned ${document.scanned}, listed ${document.list.length}, market median P/E ${document.marketMedianPe ?? 'missing'}`);
      for (const item of document.list) context.stdout(`${item.symbol} ${item.name} P/E ${item.pe}${item.launched === false ? ' (not launched)' : item.launched ? ' (launched)' : ''}`);
      for (const [reason, count] of Object.entries(document.excludedCounts)) context.stdout(`excluded ${count}: ${reason}`);
      for (const gap of document.gaps) context.stdout(`gap ${gap.dataset}: ${gap.reason}`);
      context.stdout(`written: ${jsonPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk cheap-value: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};

const RUN_USAGE = 'Usage: npm run desk -- run [--date YYYY-MM-DD] [--offline] [--sources telegram,investanchors,podcast,threads|all]';

export function parseRunArgs(args: readonly string[]): { date?: string; offline: boolean; sources: string[] } | string {
  const rest = [...args];
  const out: { date?: string; offline: boolean; sources: string[] } = { offline: false, sources: [] };
  while (rest.length) {
    const flag = rest.shift();
    if (flag === '--offline') out.offline = true;
    else if (flag === '--date' && isIsoDate(rest[0]) && out.date === undefined) out.date = rest.shift();
    else if (flag === '--sources' && rest[0] && !rest[0].startsWith('--')) {
      const ids = rest.shift()!.split(',').map((id) => id.trim()).filter(Boolean);
      const known = SOURCE_CONNECTORS.map((connector) => connector.id);
      const wanted = ids.includes('all') ? known : ids;
      const unknown = wanted.filter((id) => !known.includes(id));
      if (unknown.length) return `unknown source "${unknown.join(', ')}" (sources: ${known.join(', ')}, all)`;
      out.sources = wanted;
    } else return RUN_USAGE;
  }
  if (out.offline && out.sources.length) return '--offline and --sources cannot be combined (source sync needs the network)';
  return out;
}

const run: DeskCommand = {
  name: 'run',
  summary: 'Daily funnel: ingest -> market -> launched -> valuation -> timing -> cheap value; writes reports/<date>/report.{json,md} and snapshot.json (`run [--date] [--offline] [--sources ...]`)',
  plannedBy: null,
  async run(context) {
    const parsed = parseRunArgs(context.args);
    if (typeof parsed === 'string') {
      context.stderr(`desk run: ${parsed}`);
      if (parsed !== RUN_USAGE) context.stderr(RUN_USAGE);
      return 2;
    }
    let dataDir;
    try {
      dataDir = ensureDeskDataDir({ env: context.env });
    } catch (error) {
      if (!(error instanceof DeskDataDirError)) throw error;
      context.stderr(`data dir: ${error.message}`);
      return 1;
    }
    const syncSources = parsed.sources.length
      ? () => {
          const loginStateDir = needsLoginState(parsed.sources) ? (loginStateDirOrReport(context) ?? undefined) : undefined;
          return runSourceSync(
            {
              dataDir,
              fetch: context.fetch,
              now: context.now,
              loginStateDir,
              openInvestanchorsSession: context.browser.openSession,
              podcastTools: context.podcastTools ?? createLocalPodcastTools(context.env),
              podcastImportDir: context.env.DESK_PODCAST_IMPORT_DIR?.trim() || DEFAULT_PODCAST_IMPORT_DIR,
              env: context.env,
            },
            SOURCE_CONNECTORS.filter((connector) => parsed.sources.includes(connector.id)),
          );
        }
      : undefined;
    try {
      const result = await runDailyReport({
        dataDir,
        now: context.now,
        date: parsed.date,
        offline: parsed.offline,
        fetch: context.fetch,
        finMindToken: context.env[FINMIND_TOKEN_ENV]?.trim() || null,
        syncSources,
        log: context.stdout,
      });
      const { report } = result;
      context.stdout(
        `report ${report.tradingDate} (${report.policyVersion}): market ${report.exposure.level}${report.referenceOnly ? ' (Top 10 reference only)' : ''}, Top ${report.thresholds.topN} listed ${report.top10.length}, watchlist ${report.watchlist.length}, momentum-only ${report.momentumOnly.length}, cheap value ${report.cheapValue.length}`,
      );
      for (const entry of report.top10) context.stdout(`${entry.rank}. ${entry.symbol} ${entry.name} timing ${entry.timingScore} base ${(entry.baseUpside! * 100).toFixed(1)}%`);
      if (report.shortfall) context.stdout(report.shortfall);
      for (const member of report.entered) context.stdout(`entered ${member.symbol}`);
      for (const member of report.exited) context.stdout(`exited ${member.symbol} at ${member.failedGate}: ${member.reason}`);
      context.stdout(`gaps: ${report.gaps.length}`);
      context.stdout(`written: ${result.reportPath}`);
      context.stdout(`written: ${result.markdownPath}`);
      context.stdout(`written: ${result.snapshotPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk run: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};


const outcomes: DeskCommand = {
  name: 'outcomes',
  summary: 'Record Top 10 entries and update their 5/20/60-day returns, excess vs market and +20%/-15% first touch (stored data only)',
  plannedBy: null,
  run(context) {
    if (context.args.length) {
      context.stderr('Usage: npm run desk -- outcomes');
      return 2;
    }
    try {
      const dataDir = ensureDeskDataDir({ env: context.env });
      const { document, jsonPath, markdownPath } = runOutcomes({ dataDir, now: context.now });
      context.stdout(`outcomes: ${document.records.length} entries (${document.backfilledCount} backfilled, not counted)`);
      for (const stats of document.stats) {
        context.stdout(`${stats.group}: win rate ${winRateText(stats)} (n=${stats.sampleSize}), indeterminate ${stats.indeterminate}, not hit ${stats.notHit}, pending ${stats.pending}, data gap ${stats.dataGap}`);
      }
      context.stdout(`gaps: ${document.gaps.length}`);
      context.stdout(`written: ${jsonPath}`);
      context.stdout(`written: ${markdownPath}`);
      return 0;
    } catch (error) {
      context.stderr(`desk outcomes: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  },
};

const SCHEDULE_USAGE = 'Usage: npm run desk -- schedule close | schedule plist';

const schedule: DeskCommand = {
  name: 'schedule',
  summary: 'Post-close run for launchd: `schedule close` (no AI CLI; skips non-trading days); `schedule plist` writes the launchd plist and prints install steps (never installs)',
  plannedBy: null,
  async run(context) {
    const [sub, ...rest] = context.args;
    if (rest.length || (sub !== 'close' && sub !== 'plist')) {
      context.stderr(`desk schedule: ${SCHEDULE_USAGE}`);
      return 2;
    }
    let dataDir;
    try {
      dataDir = ensureDeskDataDir({ env: context.env });
    } catch (error) {
      if (!(error instanceof DeskDataDirError)) throw error;
      context.stderr(`data dir: ${error.message}`);
      return 1;
    }
    if (sub === 'close') {
      const outcome = await runScheduledClose({
        dataDir,
        now: context.now,
        fetch: context.fetch,
        finMindToken: context.env[FINMIND_TOKEN_ENV]?.trim() || null,
        log: context.stdout,
      });
      return outcome.status === 'failed' ? 1 : 0;
    }
    const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url)).replace(/\/$/u, '');
    const local = taipeiClockToLocal(DESK_POLICY.schedule.dailyRunLocalTime, machineOffsetMinutes(context.now()));
    const logDir = path.join(dataDir, 'logs');
    fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
    const plist = buildCloseJobPlist({
      nodePath: process.execPath,
      repoRoot,
      dataDir,
      local,
      runnerPath: path.join(repoRoot, 'scripts', 'run-node22.js'),
      logDir,
    });
    const file = writeDeskFile(dataDir, `schedule/${LAUNCHD_LABEL}.plist`, plist);
    context.stdout(`written: ${file}`);
    context.stdout(`fires daily at ${DESK_POLICY.schedule.dailyRunLocalTime} ${DESK_POLICY.schedule.timeZone} = ${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')} machine-local (weekends and closed days exit without writing)`);
    context.stdout('Install (run yourself; this tool does not load it):');
    context.stdout(`  cp "${file}" ~/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`);
    context.stdout(`  launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`);
    context.stdout('Uninstall: launchctl bootout gui/$(id -u)/' + LAUNCHD_LABEL + ' && rm ~/Library/LaunchAgents/' + LAUNCHD_LABEL + '.plist');
    context.stdout('Details and troubleshooting: docs/desk-launchd.md');
    return 0;
  },
};

export const DESK_COMMANDS: readonly DeskCommand[] = [
  { name: 'help', summary: 'List desk subcommands', plannedBy: null, run: (context) => runHelp(context) },
  doctor,
  {
    name: 'ingest',
    summary: `Fetch full-market daily data and backfill ${DEFAULT_BACKFILL_TRADING_DAYS} trading days (resumable); \`ingest status\` shows coverage`,
    plannedBy: null,
    run: (context) => runIngestCommand(context),
  },
  run,
  market,
  launched,
  valuation,
  timing,
  cheapValue,
  sources,
  login,
  planned('debate', 'Manually run the multi-role debate for the shortlist (at most 12 stocks)', 'STOCK-516'),
  outcomes,
  schedule,
];

const INGEST_USAGE = [
  'Usage: npm run desk -- ingest [--days N] [--end YYYY-MM-DD] [--datasets a,b] [--boards TWSE,TPEx]',
  '                               [--max-requests N] [--no-retry-gaps] [--retry-fallback] [--month-end] [--quiet]',
  '       --month-end: daily datasets for the last trading day of each month only (P/E history: --month-end --datasets valuation --days 1300)',
  '       npm run desk -- ingest status [--days N] [--end YYYY-MM-DD]',
  `Datasets: ${[...DAILY_DATASETS, ...MONTHLY_DATASETS].join(', ')}`,
].join('\n');

interface IngestArgs {
  status: boolean;
  days: number;
  end?: string;
  datasets?: MarketDataset[];
  boards?: MarketBoard[];
  maxRequests?: number;
  retryGaps: boolean;
  retryFallback: boolean;
  monthEnd: boolean;
  quiet: boolean;
}

export function parseIngestArgs(args: readonly string[]): IngestArgs | string {
  const out: IngestArgs = { status: false, days: DEFAULT_BACKFILL_TRADING_DAYS, retryGaps: true, retryFallback: false, monthEnd: false, quiet: false };
  const rest = [...args];
  if (rest[0] === 'status') {
    out.status = true;
    rest.shift();
  }
  const value = (flag: string) => {
    const next = rest.shift();
    if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`);
    return next;
  };
  const positiveInt = (flag: string, raw: string) => {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${flag} must be a positive integer`);
    return parsed;
  };
  try {
    while (rest.length) {
      const flag = rest.shift()!;
      if (flag === '--days') out.days = positiveInt(flag, value(flag));
      else if (flag === '--end') {
        out.end = value(flag);
        if (!isIsoDate(out.end)) throw new Error('--end must be YYYY-MM-DD');
      } else if (flag === '--datasets') {
        const all: readonly string[] = [...DAILY_DATASETS, ...MONTHLY_DATASETS];
        const list = value(flag).split(',').map((item) => item.trim()).filter(Boolean);
        const bad = list.filter((item) => !all.includes(item));
        if (bad.length) throw new Error(`unknown dataset(s): ${bad.join(', ')}`);
        out.datasets = list as MarketDataset[];
      } else if (flag === '--boards') {
        const list = value(flag).split(',').map((item) => item.trim()).filter(Boolean);
        const bad = list.filter((item) => !(MARKET_BOARDS as readonly string[]).includes(item));
        if (bad.length) throw new Error(`unknown board(s): ${bad.join(', ')} (use TWSE, TPEx)`);
        out.boards = list as MarketBoard[];
      } else if (flag === '--max-requests') out.maxRequests = positiveInt(flag, value(flag));
      else if (flag === '--no-retry-gaps') out.retryGaps = false;
      else if (flag === '--retry-fallback') out.retryFallback = true;
      else if (flag === '--quiet') out.quiet = true;
      else if (flag === '--month-end') out.monthEnd = true;
      else throw new Error(`unknown option ${flag}`);
    }
  } catch (error) {
    return (error as Error).message;
  }
  if (out.days > 2_000) return '--days must be at most 2000';
  return out;
}

function printIngestReport(context: DeskCommandContext, report: IngestReport) {
  context.stdout(`window: ${report.window.start} .. ${report.window.end} (${report.window.tradingDays} trading days; official calendar: ${report.window.closedDatesKnown ? 'yes' : 'NO'})`);
  context.stdout(`requests: ${report.requests}${report.stopped ? ` — stopped: ${report.stopped} (re-run to resume)` : ''}`);
  for (const [key, counts] of Object.entries(report.counts).sort()) {
    context.stdout(`  ${key.padEnd(24)} ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  }
  if (report.gaps.length) {
    context.stdout(`gaps (${report.gaps.length}, stored as explicit gap documents, retried next run):`);
    for (const gap of report.gaps.slice(0, 30)) context.stdout(`  ${gap.dataset}/${gap.board} ${gap.period}: ${gap.reason}`);
    if (report.gaps.length > 30) context.stdout(`  ... ${report.gaps.length - 30} more`);
  }
  for (const note of report.notes) context.stdout(`note: ${note}`);
}

async function runIngestCommand(context: DeskCommandContext): Promise<number> {
  const parsed = parseIngestArgs(context.args);
  if (typeof parsed === 'string') {
    context.stderr(`desk ingest: ${parsed}`);
    context.stderr(INGEST_USAGE);
    return 2;
  }
  let dataDir;
  try {
    dataDir = parsed.status ? resolveDeskDataDir({ env: context.env }) : ensureDeskDataDir({ env: context.env });
  } catch (error) {
    if (error instanceof DeskDataDirError) {
      context.stderr(`data dir: ${error.message}`);
      return 1;
    }
    throw error;
  }
  if (parsed.status) {
    const calendar = loadMarketCalendar(dataDir);
    const end = parsed.end ?? calendar.latestClosedTradingDay(context.now());
    const window = calendar.lastTradingDays(end, parsed.days);
    context.stdout(`data dir: ${dataDir}`);
    context.stdout(`window: ${window[0]} .. ${window.at(-1)} (${window.length} trading days; official calendar: ${calendar.closedDatesKnown ? 'yes' : 'NO — run ingest first'})`);
    context.stdout('dataset/board            files complete fallback no_session gap missing  earliest..latest           rows(latest)');
    for (const row of summarizeMarketData(dataDir, window)) {
      context.stdout(
        `  ${`${row.dataset}/${row.board}`.padEnd(22)} ${String(row.files).padStart(5)} ${String(row.complete).padStart(8)} ${String(row.completeFallback).padStart(8)} ${String(row.noSession).padStart(10)} ${String(row.gap).padStart(3)} ${String(row.missing).padStart(7)}  ${`${row.earliest ?? '-'}..${row.latest ?? '-'}`.padEnd(26)} ${row.latestRows ?? '-'}`,
      );
      for (const gap of row.gapPeriods.slice(0, 5)) context.stdout(`      gap ${gap}`);
      if (row.gapPeriods.length > 5) context.stdout(`      ... ${row.gapPeriods.length - 5} more gaps`);
    }
    return 0;
  }
  const report = await runMarketIngest({
    dataDir,
    now: context.now,
    endDate: parsed.end,
    days: parsed.days,
    datasets: parsed.datasets,
    boards: parsed.boards,
    retryGaps: parsed.retryGaps,
    retryFallback: parsed.retryFallback,
    maxRequests: parsed.maxRequests,
    monthEndOnly: parsed.monthEnd,
    finMindToken: context.env[FINMIND_TOKEN_ENV]?.trim() || null,
    log: parsed.quiet ? undefined : context.stdout,
  });
  printIngestReport(context, report);
  return 0;
}

function runHelp(context: DeskCommandContext): number {
  const width = Math.max(...DESK_COMMANDS.map((command) => command.name.length));
  context.stdout('StockInsider research desk (local-only; nothing here is published)');
  context.stdout('');
  context.stdout('Usage: npm run desk -- <command> [args]');
  context.stdout('');
  context.stdout('Commands:');
  for (const command of DESK_COMMANDS) {
    const status = command.plannedBy ? ` [planned: ${command.plannedBy}]` : '';
    context.stdout(`  ${command.name.padEnd(width)}  ${command.summary}${status}`);
  }
  context.stdout('');
  context.stdout(`Environment: ${DESK_DATA_DIR_ENV} overrides the private data directory (must be outside the git working tree).`);
  context.stdout(`             ${DESK_LOGIN_STATE_DIR_ENV} overrides the login-state directory (default ~/.stockinsider-desk/).`);
  context.stdout(`Policy: ${DESK_POLICY_VERSION}`);
  return 0;
}

export async function runDeskCli(
  argv: readonly string[],
  overrides: Partial<Omit<DeskCommandContext, 'args'>> = {},
): Promise<number> {
  const context: DeskCommandContext = {
    args: [],
    env: overrides.env ?? process.env,
    now: overrides.now ?? (() => new Date()),
    stdout: overrides.stdout ?? ((line) => console.log(line)),
    stderr: overrides.stderr ?? ((line) => console.error(line)),
    fetch: overrides.fetch ?? fetch,
    browser: overrides.browser ?? playwrightAdapter,
    podcastTools: overrides.podcastTools,
  };
  const [name, ...args] = argv;
  if (!name || name === '--help' || name === '-h') return runHelp(context);
  const command = DESK_COMMANDS.find((candidate) => candidate.name === name);
  if (!command) {
    context.stderr(`desk: unknown command "${name}". Run \`npm run desk -- help\`.`);
    return 2;
  }
  return command.run({ ...context, args });
}
