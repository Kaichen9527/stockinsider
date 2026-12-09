import { NextRequest, NextResponse } from 'next/server';
import { deskPageAccess, isDeskPath } from './lib/desk/page/access';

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

export function proxy(request: NextRequest) {
  // `/desk` is local-only: a bare 404 (no report content) unless enabled and reached via loopback.
  if (isDeskPath(request.nextUrl.pathname) && !deskPageAccess({ enabled: process.env.DESK_PAGE_ENABLED, headers: request.headers }).allowed) {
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
