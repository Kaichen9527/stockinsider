/**
 * Login-state directory for member sites the owner logs into themself.
 *
 * Default `~/.stockinsider-desk/`, overridable with `DESK_LOGIN_STATE_DIR`. It
 * holds a browser profile (cookies) and a timestamp marker per site, never a
 * password. The same guards as the data directory apply: absolute, outside any
 * git working tree, created with mode 0700.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DESK_LOGIN_STATE_DIR_NAME,
  resolveDeskDataDir,
  resolveDeskPath,
  writeDeskFile,
  type DeskDataDir,
  type ResolveDeskDataDirOptions,
} from './data-dir.ts';
import { serializeDeskDocument } from './format.ts';

export const DESK_LOGIN_STATE_DIR_ENV = 'DESK_LOGIN_STATE_DIR';

export type DeskLoginStateDir = DeskDataDir;

/** Validate the login-state directory without creating it. */
export function resolveDeskLoginStateDir(options: ResolveDeskDataDirOptions = {}): DeskLoginStateDir {
  return resolveDeskDataDir({
    defaultDir: path.join(os.homedir(), DESK_LOGIN_STATE_DIR_NAME),
    ...options,
    envName: DESK_LOGIN_STATE_DIR_ENV,
  });
}

/** Validate, then create (0700) the login-state directory and the per-site profile directory. */
export function ensureSiteProfileDir(stateDir: DeskLoginStateDir, site: string): string {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  const profile = resolveDeskPath(stateDir, site, 'profile');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(profile), 0o700);
  fs.chmodSync(profile, 0o700);
  return profile;
}

export interface LoginMarker {
  site: string;
  /** ISO instant the owner finished the interactive login window. */
  loggedInAt: string;
}

const markerPath = (site: string) => `${site}/login.json`;

/** Records only when the owner last completed `desk login <site>`; holds no credential. */
export function writeLoginMarker(stateDir: DeskLoginStateDir, site: string, at: Date): LoginMarker {
  const marker = { site, loggedInAt: at.toISOString() };
  writeDeskFile(stateDir, markerPath(site), serializeDeskDocument(marker));
  return marker;
}

export function readLoginMarker(stateDir: DeskLoginStateDir, site: string): LoginMarker | null {
  const file = resolveDeskPath(stateDir, markerPath(site));
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LoginMarker>;
  return typeof parsed.loggedInAt === 'string' && Number.isFinite(Date.parse(parsed.loggedInAt))
    ? { site, loggedInAt: parsed.loggedInAt }
    : null;
}
