import { NextRequest, NextResponse } from 'next/server';
import { deskPageAccessFromEnv, isDeskPath } from './lib/desk/page/access';

const REDIRECT_HOSTS = new Set(['stockinsider-three.vercel.app', 'stockinsider-three-one.vercel.app']);
const CANONICAL_ORIGIN = 'http://5.104.83.211';
const HTTPS_OPERATIONAL_PATHS = new Set([
  '/api/auth/threads/callback',
  '/api/auth/threads/data-deletion',
  '/api/auth/threads/deauthorize',
  '/api/internal/threads-oauth-start',
  '/privacy',
  '/data-deletion',
]);

let warnedDeskNotLoopbackBound = false;

export function proxy(request: NextRequest) {
  // `/desk` is local-only: a bare 404 (no report content) unless enabled, served on 127.0.0.1 and reached via loopback.
  const deskAccess = isDeskPath(request.nextUrl.pathname) ? deskPageAccessFromEnv(request.headers) : null;
  if (deskAccess && !deskAccess.allowed) {
    if (deskAccess.reason === 'server_not_loopback_bound' && !warnedDeskNotLoopbackBound) {
      warnedDeskNotLoopbackBound = true;
      console.warn('[desk] /desk answers 404: DESK_PAGE_ENABLED=1 but the server is not listening on 127.0.0.1 only; start it with `--hostname 127.0.0.1`.');
    }
    return new NextResponse('Not Found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' },
    });
  }
  const host = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '')
    .split(':')[0]
    .toLowerCase();
  if (!REDIRECT_HOSTS.has(host)) return NextResponse.next();
  if (HTTPS_OPERATIONAL_PATHS.has(request.nextUrl.pathname)) return NextResponse.next();
  const destination = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, CANONICAL_ORIGIN);
  return NextResponse.redirect(destination, 308);
}

export const config = {
  matcher: '/((?!_next/static|_next/image|favicon.ico).*)',
};
