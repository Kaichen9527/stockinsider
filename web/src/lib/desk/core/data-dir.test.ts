import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_DESK_DATA_DIR,
  DeskDataDirError,
  ensureDeskDataDir,
  resolveDeskDataDir,
  resolveDeskPath,
  writeDeskFile,
} from './data-dir.ts';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function tmp(label: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `desk-${label}-`)));
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof DeskDataDirError, `expected DeskDataDirError, got ${String(error)}`);
    return error.code;
  }
  assert.fail('expected the call to throw');
}

test('default is the external-disk desk directory', () => {
  assert.equal(path.resolve(DEFAULT_DESK_DATA_DIR), '/Volumes/1TB_MacBook/04 StockInsider/desk');
  // Unmounted-volume simulation: the default is refused without touching the disk.
  const code = codeOf(() => resolveDeskDataDir({ env: {}, isVolumeMounted: () => false }));
  assert.equal(code, 'desk_external_volume_not_mounted');
});

test('an unmounted external volume is an explicit error and nothing is created', () => {
  const volumes = tmp('volumes');
  const target = path.join(volumes, 'GhostDisk', 'desk');
  const env = { DESK_DATA_DIR: target };
  assert.equal(codeOf(() => ensureDeskDataDir({ env, volumesRoot: volumes })), 'desk_external_volume_not_mounted');
  assert.deepEqual(fs.readdirSync(volumes), []);
  // A plain directory on the same device as the mount root is a leftover stub, not a mount.
  fs.mkdirSync(path.join(volumes, 'StubDisk'));
  assert.equal(
    codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(volumes, 'StubDisk', 'desk') }, volumesRoot: volumes })),
    'desk_external_volume_not_mounted',
  );
});

test('a mounted external volume is accepted', () => {
  const volumes = tmp('volumes');
  fs.mkdirSync(path.join(volumes, 'Disk'));
  const dir = resolveDeskDataDir({
    env: { DESK_DATA_DIR: path.join(volumes, 'Disk', 'desk') },
    volumesRoot: volumes,
    isVolumeMounted: () => true,
  });
  assert.equal(dir, path.join(volumes, 'Disk', 'desk'));
  assert.ok(!fs.existsSync(dir), 'resolve must not create the directory');
});

test('a directory outside every repository is accepted, and ensure creates it with private mode', () => {
  const root = tmp('ok');
  const target = path.join(root, 'a', 'desk');
  const dir = ensureDeskDataDir({ env: { DESK_DATA_DIR: target } });
  assert.equal(dir, target);
  assert.ok(fs.statSync(dir).isDirectory());
  assert.equal(fs.statSync(dir).mode & 0o077, 0);
});

test('a path inside this repository is refused and no file is written', () => {
  const inside = path.resolve(HERE, '..', '..', '..', '..', 'desk-guard-probe', 'nested');
  const before = fs.existsSync(path.dirname(inside));
  assert.equal(codeOf(() => ensureDeskDataDir({ env: { DESK_DATA_DIR: inside } })), 'desk_data_dir_inside_git_worktree');
  assert.equal(fs.existsSync(path.dirname(inside)), before);
});

test('any git working tree is refused, even one unrelated to this repository', () => {
  const repo = tmp('repo');
  execFileSync('git', ['init', '-q', repo]);
  const target = path.join(repo, 'private', 'desk');
  assert.equal(codeOf(() => ensureDeskDataDir({ env: { DESK_DATA_DIR: target } })), 'desk_data_dir_inside_git_worktree');
  assert.ok(!fs.existsSync(path.join(repo, 'private')), 'nothing may be created inside the work tree');
});

test('a .git directory is refused', () => {
  const repo = tmp('gitdir');
  execFileSync('git', ['init', '-q', repo]);
  assert.equal(
    codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(repo, '.git', 'desk') } })),
    'desk_data_dir_inside_git_worktree',
  );
});

test('a symlink pointing into a repository cannot smuggle the data dir inside it', () => {
  const repo = tmp('linkrepo');
  execFileSync('git', ['init', '-q', repo]);
  const outside = tmp('linkholder');
  const link = path.join(outside, 'link');
  fs.symlinkSync(repo, link);
  assert.equal(
    codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(link, 'desk') } })),
    'desk_data_dir_inside_git_worktree',
  );
});

test('relative paths and non-directories are rejected', () => {
  assert.equal(codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: 'relative/desk' } })), 'desk_data_dir_not_absolute');
  const root = tmp('file');
  const file = path.join(root, 'plain.txt');
  fs.writeFileSync(file, 'x');
  assert.equal(codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: file } })), 'desk_data_dir_not_a_directory');
  assert.equal(codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(file, 'desk') } })), 'desk_data_dir_not_a_directory');

  const repo = tmp('fileinrepo');
  execFileSync('git', ['init', '-q', repo]);
  const repoFile = path.join(repo, 'tracked.txt');
  fs.writeFileSync(repoFile, 'x');
  assert.equal(
    codeOf(() => resolveDeskDataDir({ env: { DESK_DATA_DIR: path.join(repoFile, 'desk') } })),
    'desk_data_dir_inside_git_worktree',
  );
});

test('resolveDeskPath keeps paths inside the data dir', () => {
  const dir = ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(tmp('paths'), 'desk') } });
  assert.equal(resolveDeskPath(dir, 'reports', '2026-12-07', 'report.json'), path.join(dir, 'reports', '2026-12-07', 'report.json'));
  assert.equal(codeOf(() => resolveDeskPath(dir, '..', 'escape.txt')), 'desk_path_escapes_data_dir');
  assert.equal(codeOf(() => resolveDeskPath(dir, '/etc/passwd')), 'desk_path_escapes_data_dir');
  assert.equal(codeOf(() => resolveDeskPath(dir, 'a/../../escape')), 'desk_path_escapes_data_dir');
  assert.equal(codeOf(() => resolveDeskPath(dir)), 'desk_path_escapes_data_dir');
});

test('writeDeskFile writes atomically under the data dir and refuses link escapes', () => {
  const dir = ensureDeskDataDir({ env: { DESK_DATA_DIR: path.join(tmp('write'), 'desk') } });
  const written = writeDeskFile(dir, 'reports/a/report.json', '{"ok":true}\n');
  assert.equal(fs.readFileSync(written, 'utf8'), '{"ok":true}\n');
  assert.equal(fs.statSync(written).mode & 0o077, 0);
  assert.deepEqual(fs.readdirSync(path.dirname(written)), ['report.json'], 'no temp file left behind');

  const elsewhere = tmp('elsewhere');
  fs.symlinkSync(elsewhere, path.join(dir, 'linked'));
  assert.equal(codeOf(() => writeDeskFile(dir, 'linked/leak.txt', 'x')), 'desk_path_escapes_data_dir');
  assert.equal(codeOf(() => writeDeskFile(dir, 'linked/nested/leak.txt', 'x')), 'desk_path_escapes_data_dir');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});
