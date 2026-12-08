/**
 * Polite, bounded JSON fetching for the desk's market ingest.
 *
 * - One lane per host, requests in a lane are spaced by `minIntervalMs`
 *   (TWSE answers bursts above ~3 requests / 5 s with a block page).
 * - Retries with back-off on network errors, 429, 5xx and HTML block pages.
 * - Bodies are capped; nothing is retried past the cap.
 * - Credentials never appear in URLs or in returned diagnostics.
 *
 * The curl transport is a trimmed copy of `bounded-official-curl-fetch.ts`
 * (GET-only, HTTPS-only, host-closed, no credentials), used only for TPEx when
 * Node's stack is reset by the edge.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { AttemptTerminal } from './types.ts';

const execFileAsync = promisify(execFile);

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;

export interface HttpOptions {
  fetchImpl?: FetchLike;
  sleep?: Sleep;
  now?: () => number;
  /** Minimum spacing per host. */
  minIntervalMs?: Record<string, number>;
  defaultMinIntervalMs?: number;
  timeoutMs?: number;
  maxBodyBytes?: number;
  /** Back-off before each retry; length = number of retries. */
  retryDelaysMs?: readonly number[];
  /** Hosts allowed to fall back to the curl transport on a network error. */
  curlFallbackHosts?: readonly string[];
  curlImpl?: (url: string, maxBytes: number, timeoutMs: number) => Promise<{ status: number; body: string }>;
  userAgent?: string;
}

export interface JsonOutcome {
  terminal: Extract<AttemptTerminal, 'complete' | 'timeout' | 'http_error' | 'blocked' | 'network_error' | 'schema_invalid'>;
  url: string;
  httpStatus: number | null;
  payload: unknown;
  sha256: string | null;
  bytes: number;
  detail: string | null;
  tries: number;
}

export const DEFAULT_HTTP_OPTIONS = {
  defaultMinIntervalMs: 3_000,
  minIntervalMs: { 'www.twse.com.tw': 3_200, 'www.tpex.org.tw': 2_200, 'openapi.twse.com.tw': 2_000, 'mopsov.twse.com.tw': 3_200, 'api.finmindtrade.com': 4_000 },
  timeoutMs: 25_000,
  maxBodyBytes: 8_000_000,
  retryDelaysMs: [5_000, 30_000],
  curlFallbackHosts: ['www.tpex.org.tw'],
  userAgent: 'Mozilla/5.0 (Macintosh) StockInsider-desk/1 (private research; low rate)',
} as const;

const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function defaultCurl(url: string, maxBytes: number, timeoutMs: number): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('curl_url_not_allowed');
  const marker = '\n__DESK_STATUS__:';
  const result = await execFileAsync(
    '/usr/bin/curl',
    [
      '--silent', '--show-error', '--location', '--http1.1',
      '--proto', '=https', '--proto-redir', '=https',
      '--connect-timeout', '8', '--max-time', String(Math.ceil(timeoutMs / 1000)), '--max-filesize', String(maxBytes),
      '--header', 'Accept: application/json',
      '--header', `User-Agent: ${DEFAULT_HTTP_OPTIONS.userAgent}`,
      '--write-out', `${marker}%{http_code}`,
      parsed.toString(),
    ],
    { encoding: 'utf8', maxBuffer: maxBytes + 1_000, timeout: timeoutMs + 2_000 },
  );
  const at = result.stdout.lastIndexOf(marker);
  if (at < 0) throw new Error('curl_status_missing');
  const status = Number(result.stdout.slice(at + marker.length));
  if (!Number.isInteger(status)) throw new Error('curl_status_invalid');
  return { status, body: result.stdout.slice(0, at) };
}

/** Rate-limited JSON client. Create one per ingest run and share it across lanes. */
export class DeskHttp {
  private readonly options: Required<Omit<HttpOptions, 'fetchImpl' | 'curlImpl'>> & Pick<HttpOptions, 'fetchImpl' | 'curlImpl'>;
  private readonly nextAt = new Map<string, number>();
  private readonly chains = new Map<string, Promise<void>>();
  requestCount = 0;

  constructor(options: HttpOptions = {}) {
    this.options = {
      fetchImpl: options.fetchImpl,
      curlImpl: options.curlImpl,
      sleep: options.sleep ?? realSleep,
      now: options.now ?? Date.now,
      minIntervalMs: { ...DEFAULT_HTTP_OPTIONS.minIntervalMs, ...options.minIntervalMs },
      defaultMinIntervalMs: options.defaultMinIntervalMs ?? DEFAULT_HTTP_OPTIONS.defaultMinIntervalMs,
      timeoutMs: options.timeoutMs ?? DEFAULT_HTTP_OPTIONS.timeoutMs,
      maxBodyBytes: options.maxBodyBytes ?? DEFAULT_HTTP_OPTIONS.maxBodyBytes,
      retryDelaysMs: options.retryDelaysMs ?? DEFAULT_HTTP_OPTIONS.retryDelaysMs,
      curlFallbackHosts: options.curlFallbackHosts ?? DEFAULT_HTTP_OPTIONS.curlFallbackHosts,
      userAgent: options.userAgent ?? DEFAULT_HTTP_OPTIONS.userAgent,
    };
  }

  /** Serialise per host and wait until the host's next slot. */
  private async pace(host: string): Promise<() => void> {
    const previous = this.chains.get(host) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    this.chains.set(host, previous.then(() => mine));
    await previous;
    const wait = (this.nextAt.get(host) ?? 0) - this.options.now();
    if (wait > 0) await this.options.sleep(wait);
    return () => {
      this.nextAt.set(host, this.options.now() + (this.options.minIntervalMs[host] ?? this.options.defaultMinIntervalMs));
      release();
    };
  }

  private async once(url: string, headers: Record<string, string>, format: 'json' | 'text'): Promise<Omit<JsonOutcome, 'tries'>> {
    const host = new URL(url).hostname;
    const done = await this.pace(host);
    this.requestCount += 1;
    try {
      let status: number;
      let text: string;
      try {
        const fetchImpl = this.options.fetchImpl ?? fetch;
        const response = await fetchImpl(url, {
          headers: { Accept: format === 'json' ? 'application/json' : 'text/csv, text/plain', 'User-Agent': this.options.userAgent, ...headers },
          signal: AbortSignal.timeout(this.options.timeoutMs),
          redirect: 'follow',
        });
        status = response.status;
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > this.options.maxBodyBytes) {
          return { terminal: 'http_error', url, httpStatus: status, payload: null, sha256: null, bytes: declared, detail: 'response_too_large' };
        }
        text = await response.text();
      } catch (error) {
        const name = (error as Error)?.name;
        if (name === 'TimeoutError' || name === 'AbortError') {
          return { terminal: 'timeout', url, httpStatus: null, payload: null, sha256: null, bytes: 0, detail: 'timeout' };
        }
        if (!this.options.curlFallbackHosts.includes(host) || Object.keys(headers).length > 0) throw error;
        const curl = this.options.curlImpl ?? defaultCurl;
        ({ status, body: text } = await curl(url, this.options.maxBodyBytes, this.options.timeoutMs));
      }
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > this.options.maxBodyBytes) {
        return { terminal: 'http_error', url, httpStatus: status, payload: null, sha256: null, bytes, detail: 'response_too_large' };
      }
      const sha256 = createHash('sha256').update(text).digest('hex');
      const trimmed = text.trimStart();
      if (trimmed.startsWith('<')) {
        // Exchange edge security / maintenance pages are HTML.
        return { terminal: 'blocked', url, httpStatus: status, payload: null, sha256, bytes, detail: `html response (http ${status})` };
      }
      let payload: unknown;
      try {
        payload = format === 'json' ? JSON.parse(text) : text;
      } catch {
        return { terminal: status >= 400 ? 'http_error' : 'schema_invalid', url, httpStatus: status, payload: null, sha256, bytes, detail: 'not json' };
      }
      if (status === 429 || status === 403) return { terminal: 'blocked', url, httpStatus: status, payload, sha256, bytes, detail: `http ${status}` };
      if (status >= 400) return { terminal: 'http_error', url, httpStatus: status, payload, sha256, bytes, detail: `http ${status}` };
      return { terminal: 'complete', url, httpStatus: status, payload, sha256, bytes, detail: null };
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      return { terminal: 'network_error', url, httpStatus: null, payload: null, sha256: null, bytes: 0, detail: message.slice(0, 200) };
    } finally {
      done();
    }
  }

  /**
   * GET JSON with retries. `headers` may carry a bearer token; it is never echoed
   * into the outcome. A 4xx other than 403/429 is not retried.
   */
  async getJson(url: string, headers: Record<string, string> = {}): Promise<JsonOutcome> {
    return this.get(url, headers, 'json');
  }

  /** Same pacing and retries for a plain-text body (CSV); `payload` is the string. HTML pages are `blocked`. */
  async getText(url: string): Promise<JsonOutcome> {
    return this.get(url, {}, 'text');
  }

  private async get(url: string, headers: Record<string, string>, format: 'json' | 'text'): Promise<JsonOutcome> {
    let last: Omit<JsonOutcome, 'tries'> | null = null;
    const delays = this.options.retryDelaysMs;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (attempt > 0) await this.options.sleep(delays[attempt - 1]);
      last = await this.once(url, headers, format);
      const retryable =
        last.terminal === 'network_error' ||
        last.terminal === 'timeout' ||
        last.terminal === 'blocked' ||
        (last.terminal === 'http_error' && (last.httpStatus ?? 0) >= 500);
      if (!retryable) return { ...last, tries: attempt + 1 };
    }
    return { ...last!, tries: delays.length + 1 };
  }
}
