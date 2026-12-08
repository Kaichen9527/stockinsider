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
import { SOURCE_CONNECTORS, runSourceSync } from '../sources/index.ts';

export interface DeskCommandContext {
  args: string[];
  env: Record<string, string | undefined>;
  now: () => Date;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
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

const sources: DeskCommand = {
  name: 'sources',
  summary: 'Sync public sources (`sources [telegram]`); PTT / 定錨 are not connected yet',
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
    const lines = await runSourceSync(
      { dataDir, fetch, now: context.now },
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
  planned('login', 'One-time owner login for the 定錨 browser profile (`login investanchors`)', 'STOCK-507'),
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
