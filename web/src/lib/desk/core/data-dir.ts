/**
 * Private data directory guard.
 *
 * The repository is public; desk data (raw source text, member content, cookies,
 * reports) must never land in a git working tree or on an unmounted external disk.
 * `resolveDeskDataDir` validates and returns the directory WITHOUT creating or
 * writing anything, so a refusal leaves no file behind. Only the branded handle it
 * returns is accepted by the write helpers.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DESK_DATA_DIR_ENV = 'DESK_DATA_DIR';
export const DEFAULT_DESK_DATA_DIR = '/Volumes/1TB_MacBook/04 StockInsider/desk/';
/** Login/session state lives outside the data dir and outside any repo. */
export const DESK_LOGIN_STATE_DIR_NAME = '.stockinsider-desk';

export type DeskDataDirErrorCode =
  | 'desk_data_dir_not_absolute'
  | 'desk_data_dir_inside_git_worktree'
  | 'desk_external_volume_not_mounted'
  | 'desk_data_dir_not_a_directory'
  | 'desk_path_escapes_data_dir';

export class DeskDataDirError extends Error {
  readonly code: DeskDataDirErrorCode;
  constructor(code: DeskDataDirErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'DeskDataDirError';
    this.code = code;
  }
}

/** A directory that passed every guard. Create only via `resolveDeskDataDir`. */
export type DeskDataDir = string & { readonly __deskDataDir: true };

export interface ResolveDeskDataDirOptions {
  env?: Record<string, string | undefined>;
  /** Environment variable that overrides the directory (default `DESK_DATA_DIR`). */
  envName?: string;
  defaultDir?: string;
  /** Mount root holding external volumes. */
  volumesRoot?: string;
  /** Extra repository roots the directory must not sit inside. */
  repoRoots?: readonly string[];
  /** Returns the git work-tree root containing `dir`, or null. */
  gitTopLevel?: (dir: string) => string | null;
  /** Returns whether the external volume at `volumeRoot` is a real mount. */
  isVolumeMounted?: (volumeRoot: string, volumesRoot: string) => boolean;
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function defaultGitTopLevel(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    }).trim();
    return out ? fs.realpathSync(out) : null;
  } catch {
    return null;
  }
}

/** A mount point is a directory on a different device than the mount root itself. */
function defaultIsVolumeMounted(volumeRoot: string, volumesRoot: string): boolean {
  try {
    const volume = fs.statSync(volumeRoot);
    return volume.isDirectory() && volume.dev !== fs.statSync(volumesRoot).dev;
  } catch {
    return false;
  }
}

/** Repository root derived from this file's location: web/src/lib/desk/core -> repo root. */
function moduleRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
}

function nearestExisting(target: string): { existing: string; rest: string } {
  let existing = target;
  const parts: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    parts.unshift(path.basename(existing));
    existing = parent;
  }
  return { existing, rest: path.join(...parts) };
}

/**
 * Validate and resolve the private data directory. Performs no writes.
 * Throws `DeskDataDirError` for: relative path, unmounted external volume,
 * a path inside any git working tree (including this repository), or a non-directory.
 */
export function resolveDeskDataDir(options: ResolveDeskDataDirOptions = {}): DeskDataDir {
  const env = options.env ?? process.env;
  const volumesRoot = options.volumesRoot ?? '/Volumes';
  const gitTopLevel = options.gitTopLevel ?? defaultGitTopLevel;
  const isVolumeMounted = options.isVolumeMounted ?? defaultIsVolumeMounted;
  const envName = options.envName ?? DESK_DATA_DIR_ENV;

  let raw = env[envName]?.trim() || options.defaultDir || DEFAULT_DESK_DATA_DIR;
  if (raw === '~' || raw.startsWith('~/')) raw = path.join(os.homedir(), raw.slice(1));
  if (!path.isAbsolute(raw)) {
    throw new DeskDataDirError('desk_data_dir_not_absolute', `${envName} must be an absolute path (got "${raw}").`);
  }
  const requested = path.resolve(raw);
  const resolvedVolumesRoot = path.resolve(volumesRoot);

  // External volume must be mounted: otherwise writes would silently hit the internal disk (or fail late).
  if (isInside(requested, resolvedVolumesRoot) && requested !== resolvedVolumesRoot) {
    const volumeName = path.relative(resolvedVolumesRoot, requested).split(path.sep)[0];
    const volumeRoot = path.join(resolvedVolumesRoot, volumeName);
    if (!isVolumeMounted(volumeRoot, resolvedVolumesRoot)) {
      throw new DeskDataDirError(
        'desk_external_volume_not_mounted',
        `External volume "${volumeName}" is not mounted, so "${requested}" is unavailable. Mount the disk or set ${envName}.`,
      );
    }
  }

  // Resolve symlinks on the deepest existing ancestor so a link cannot smuggle the path into a repo.
  const { existing, rest } = nearestExisting(requested);
  const realExisting = fs.realpathSync(existing);
  const resolved = rest ? path.join(realExisting, rest) : realExisting;

  const refuse = (why: string): never => {
    throw new DeskDataDirError(
      'desk_data_dir_inside_git_worktree',
      `${envName} resolves to "${resolved}", ${why}. Private desk data must stay outside any git working tree; nothing was written.`,
    );
  };
  if (resolved.split(path.sep).includes('.git')) refuse('which is inside a .git directory');
  const roots = new Set<string>();
  for (const root of [moduleRepoRoot(), ...(options.repoRoots ?? [])]) {
    try {
      roots.add(fs.realpathSync(root));
    } catch {
      roots.add(path.resolve(root));
    }
  }
  const cwdTop = gitTopLevel(process.cwd());
  if (cwdTop) roots.add(cwdTop);
  for (const root of roots) if (isInside(resolved, root)) refuse(`which is inside the repository at "${root}"`);
  const existingIsDir = fs.statSync(realExisting).isDirectory();
  const gitProbeDir = existingIsDir ? realExisting : path.dirname(realExisting);
  const containing = gitTopLevel(gitProbeDir);
  if (containing) refuse(`which is inside the git working tree at "${containing}"`);

  if (!existingIsDir) {
    throw new DeskDataDirError('desk_data_dir_not_a_directory', `"${realExisting}" exists and is not a directory.`);
  }
  return resolved as DeskDataDir;
}

/** `resolveDeskDataDir` then create the directory (mode 0700). Nothing is created if a guard fails. */
export function ensureDeskDataDir(options: ResolveDeskDataDirOptions = {}): DeskDataDir {
  const dir = resolveDeskDataDir(options);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Join under the data dir, rejecting absolute segments and `..` escapes. */
export function resolveDeskPath(dataDir: DeskDataDir, ...segments: string[]): string {
  for (const segment of segments) {
    if (path.isAbsolute(segment)) throw new DeskDataDirError('desk_path_escapes_data_dir', `"${segment}" is absolute.`);
  }
  const target = path.resolve(dataDir, ...segments);
  if (target === dataDir || !isInside(target, dataDir)) {
    throw new DeskDataDirError('desk_path_escapes_data_dir', `"${segments.join('/')}" does not stay inside the data directory.`);
  }
  return target;
}

/** Atomic write (temp file + rename) of a file under the data dir. Returns the absolute path. */
export function writeDeskFile(dataDir: DeskDataDir, relativePath: string, content: string | Uint8Array): string {
  const target = resolveDeskPath(dataDir, relativePath);
  const parent = path.dirname(target);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const realDataDir = fs.realpathSync(dataDir);
  const { existing: existingParent } = nearestExisting(parent);
  // A symlink inside the data dir must not redirect mkdir or the write elsewhere.
  if (!isInside(fs.realpathSync(existingParent), realDataDir)) {
    throw new DeskDataDirError('desk_path_escapes_data_dir', `"${relativePath}" resolves outside the data directory through a link.`);
  }
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!isInside(fs.realpathSync(parent), realDataDir)) {
    throw new DeskDataDirError('desk_path_escapes_data_dir', `"${relativePath}" resolves outside the data directory through a link.`);
  }
  const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, content, { mode: 0o600 });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return target;
}
