/**
 * Local-only boundary for the `/desk` page (spec: desk-private-report,
 * "Serve the Report Page Only on the Local Machine").
 *
 * Allowed only when `DESK_PAGE_ENABLED=1` AND the request reached the server
 * through a loopback host. A request that carries any proxy header
 * (`x-forwarded-*`, `x-real-ip`, `forwarded`) with a non-loopback value is
 * refused too: a reverse proxy in front of the server means the page is no
 * longer local-only. Pure, so every case is unit-tested; the proxy and the page
 * both call it (defence in depth).
 */

export const DESK_PAGE_ENABLED_ENV = 'DESK_PAGE_ENABLED';
export const DESK_PAGE_PATH = '/desk';

export interface HeaderReader {
  get(name: string): string | null;
}

const PROXY_HEADERS = ['x-forwarded-host', 'x-forwarded-for', 'x-real-ip', 'forwarded'] as const;

/** Host name without port and IPv6 brackets, lower-cased; null when unparsable. */
export function hostName(value: string | null | undefined): string | null {
  const raw = value?.trim().toLowerCase();
  if (!raw) return null;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 1 ? raw.slice(1, end) : null;
  }
  // A bare IPv6 address (`::1`) has more than one colon and no port.
  if ((raw.match(/:/gu) ?? []).length > 1) return raw;
  return raw.split(':')[0] || null;
}

/** `localhost`, `127.0.0.0/8`, `::1` and the IPv4-mapped `::ffff:127.x.x.x`. */
export function isLoopbackHost(value: string | null | undefined): boolean {
  const name = hostName(value);
  if (!name) return false;
  if (name === 'localhost' || name === '::1' || name === '0:0:0:0:0:0:0:1') return true;
  const v4 = name.startsWith('::ffff:') ? name.slice('::ffff:'.length) : name;
  const parts = v4.split('.');
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255);
}

/** Every address named in a `Forwarded` header (`for=` and `host=` pairs). */
function forwardedValues(header: string): string[] {
  return header
    .split(/[;,]/u)
    .map((pair) => pair.trim())
    .filter((pair) => /^(?:for|host)=/iu.test(pair))
    .map((pair) => pair.slice(pair.indexOf('=') + 1).replace(/^"|"$/gu, ''));
}

export interface DeskPageAccessInput {
  /** Value of `DESK_PAGE_ENABLED`. */
  enabled: string | undefined;
  headers: HeaderReader;
}

export type DeskPageAccess = { allowed: true } | { allowed: false; reason: 'disabled' | 'non_loopback_host' | 'proxied' };

export function deskPageAccess(input: DeskPageAccessInput): DeskPageAccess {
  if (input.enabled?.trim() !== '1') return { allowed: false, reason: 'disabled' };
  if (!isLoopbackHost(input.headers.get('host'))) return { allowed: false, reason: 'non_loopback_host' };
  for (const name of PROXY_HEADERS) {
    const value = input.headers.get(name);
    if (value === null || value.trim() === '') continue;
    const values = name === 'forwarded' ? forwardedValues(value) : value.split(',');
    if (!values.length || !values.every((item) => isLoopbackHost(item.trim()))) return { allowed: false, reason: 'proxied' };
  }
  return { allowed: true };
}

export function isDeskPath(pathname: string): boolean {
  return pathname === DESK_PAGE_PATH || pathname.startsWith(`${DESK_PAGE_PATH}/`);
}
