/**
 * `desk` command line: a small registry so later cards add a subcommand by
 * replacing its entry here (no package.json change needed).
 *
 * Usage: npm run desk -- <command> [args]
 */
import { DESK_POLICY_VERSION } from '../core/policy.ts';
import { DESK_DATA_DIR_ENV, DeskDataDirError, ensureDeskDataDir, resolveDeskDataDir } from '../core/data-dir.ts';
import { createTradingCalendar } from '../core/calendar.ts';
import { taipeiDate } from '../core/time.ts';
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
import type { InteractiveLoginOptions, InteractiveLoginResult } from '../sources/investanchors-browser.ts';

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
  summary: 'Sync sources (`sources [telegram] [investanchors] [podcast]`); PTT is not connected yet',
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
    const loginStateDir = wanted.includes(INVESTANCHORS_SITE) ? (loginStateDirOrReport(context) ?? undefined) : undefined;
    const lines = await runSourceSync(
      {
        dataDir,
        fetch: context.fetch,
        now: context.now,
        loginStateDir,
        openInvestanchorsSession: context.browser.openSession,
        podcastTools: context.podcastTools ?? createLocalPodcastTools(context.env),
        podcastImportDir: context.env.DESK_PODCAST_IMPORT_DIR?.trim() || DEFAULT_PODCAST_IMPORT_DIR,
      },
      SOURCE_CONNECTORS.filter((connector) => wanted.includes(connector.id)),
    );
    for (const line of lines) context.stdout(`${line.ok ? 'ok  ' : 'FAIL'} ${line.source}  ${line.detail}`);
    return lines.every((line) => line.ok) ? 0 : 1;
  },
};

export const DESK_COMMANDS: readonly DeskCommand[] = [
  { name: 'help', summary: 'List desk subcommands', plannedBy: null, run: (context) => runHelp(context) },
  doctor,
  planned('ingest', 'Fetch full-market daily data and backfill 250 days', 'STOCK-502'),
  planned('run', 'Run the daily funnel and write report.json / report.md', 'STOCK-513'),
  sources,
  login,
  planned('debate', 'Manually run the multi-role debate for the shortlist (at most 12 stocks)', 'STOCK-516'),
  planned('outcomes', 'Update 5/20/60-day outcomes of listed stocks', 'STOCK-519'),
  planned('schedule', 'Generate (never install) the launchd plist', 'STOCK-518'),
];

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
