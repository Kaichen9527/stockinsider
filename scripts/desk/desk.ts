import { runDeskCli } from '../../web/src/lib/desk/cli/index.ts';

process.exitCode = await runDeskCli(process.argv.slice(2));
