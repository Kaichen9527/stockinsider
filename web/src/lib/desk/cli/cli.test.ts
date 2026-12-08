import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DESK_COMMANDS, runDeskCli } from './index.ts';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

async function capture(argv: string[], env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDeskCli(argv, { env, stdout: (l) => out.push(l), stderr: (l) => err.push(l), now: () => new Date('2026-12-07T14:00:00Z') });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('help lists every subcommand and the policy version', async () => {
  const { code, out } = await capture(['help']);
  assert.equal(code, 0);
  for (const command of DESK_COMMANDS) assert.match(out, new RegExp(`\\b${command.name}\\b`, 'u'));
  assert.match(out, /desk-policy-v/u);
  assert.equal((await capture([])).out, out, 'no arguments behaves like help');
});

test('unknown and not-yet-implemented commands exit non-zero with a clear message', async () => {
  const unknown = await capture(['nope']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /unknown command/u);
  const planned = await capture(['debate']);
  assert.equal(planned.code, 2);
  assert.match(planned.err, /not implemented yet \(planned in STOCK-/u);
});

test('doctor passes for an outside directory and fails for one inside the repository, writing nothing', async () => {
  const outside = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-cli-'))), 'desk');
  const ok = await capture(['doctor'], { DESK_DATA_DIR: outside });
  assert.equal(ok.code, 0);
  assert.match(ok.out, /nothing written/u);
  assert.ok(!fs.existsSync(outside));

  const inside = path.resolve(HERE, '..', '..', '..', '..', 'desk-cli-probe');
  const bad = await capture(['doctor'], { DESK_DATA_DIR: inside });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /desk_data_dir_inside_git_worktree/u);
  assert.ok(!fs.existsSync(inside));
});

test('`npm run desk -- help` works end to end through the package script', () => {
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: HERE, encoding: 'utf8' }).trim();
  const result = spawnSync('npm', ['run', '-s', 'desk', '--', 'help'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Commands:/u);
  assert.match(result.stdout, /doctor/u);
  assert.equal(result.stderr, '', 'no node warnings on stderr');

  const unmounted = spawnSync('npm', ['run', '-s', 'desk', '--', 'doctor'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, DESK_DATA_DIR: '/Volumes/NonExistentDeskQaVol/desk' },
  });
  assert.equal(unmounted.status, 1);
  assert.match(unmounted.stderr, /desk_external_volume_not_mounted/u);

  const inside = path.resolve(HERE, '..', '..', '..', '..', 'desk-cli-e2e-probe');
  const blocked = spawnSync('npm', ['run', '-s', 'desk', '--', 'doctor'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, DESK_DATA_DIR: inside },
  });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /desk_data_dir_inside_git_worktree/u);
  assert.ok(!fs.existsSync(inside));
});

test('ingest argument parsing: defaults, flags and refusals', async () => {
  const { parseIngestArgs } = await import('./index.ts');
  assert.deepEqual(parseIngestArgs([]), { status: false, days: 250, retryGaps: true, retryFallback: false, monthEnd: false, quiet: false });
  assert.equal((parseIngestArgs(['--month-end', '--datasets', 'valuation']) as { monthEnd: boolean }).monthEnd, true);
  assert.deepEqual(parseIngestArgs(['--days', '5', '--end', '2026-12-04', '--datasets', 'prices,limits', '--boards', 'TPEx', '--max-requests', '40', '--no-retry-gaps', '--quiet']), {
    status: false,
    days: 5,
    end: '2026-12-04',
    datasets: ['prices', 'limits'],
    boards: ['TPEx'],
    maxRequests: 40,
    retryGaps: false,
    retryFallback: false,
    monthEnd: false,
    quiet: true,
  });
  assert.equal((parseIngestArgs(['status']) as { status: boolean }).status, true);
  assert.match(String(parseIngestArgs(['--days', '0'])), /positive integer/u);
  assert.match(String(parseIngestArgs(['--end', '2026-02-30'])), /YYYY-MM-DD/u);
  assert.match(String(parseIngestArgs(['--datasets', 'prices,quotes'])), /unknown dataset/u);
  assert.match(String(parseIngestArgs(['--boards', 'OTC'])), /unknown board/u);
  assert.match(String(parseIngestArgs(['--days'])), /needs a value/u);
});

test('ingest refuses a data dir inside the repository and writes nothing', async () => {
  const inside = path.resolve(HERE, '..', '..', '..', '..', 'desk-ingest-probe');
  const result = await capture(['ingest', '--days', '1'], { DESK_DATA_DIR: inside });
  assert.equal(result.code, 1);
  assert.match(result.err, /desk_data_dir_inside_git_worktree/u);
  assert.ok(!fs.existsSync(inside));
});

test('ingest status on an empty data dir reports missing data without any network access', async () => {
  const outside = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-cli-status-'))), 'desk');
  fs.mkdirSync(outside);
  const result = await capture(['ingest', 'status', '--days', '3'], { DESK_DATA_DIR: outside });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /official calendar: NO/u);
  assert.match(result.out, /prices\/TWSE\s+0\s+0\s+0\s+0\s+0\s+3/u);
});
