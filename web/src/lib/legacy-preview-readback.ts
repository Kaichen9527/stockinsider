import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { CandidateDetailPayload } from './candidate-detail';

export type PreviewClosingPrice = { market: 'TWSE' | 'TPEx'; close: string; session: string };
export type PreviewClosingPrices = Record<string, PreviewClosingPrice>;

type PreviewReadback = {
  publishedAt: string;
  quotes: PreviewClosingPrices;
  details: CandidateDetailPayload[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseReadback(value: unknown): PreviewReadback | null {
  if (!isRecord(value) || typeof value.publishedAt !== 'string'
    || !isRecord(value.quotes) || !Array.isArray(value.details)) return null;
  const entries = Object.entries(value.quotes);
  if (entries.length > 500 || value.details.length > 500
    || entries.some(([symbol, quote]) => !/^\d{4}$/.test(symbol) || !isRecord(quote)
      || !['TWSE', 'TPEx'].includes(String(quote.market))
      || typeof quote.close !== 'string' || !/^\d+(?:\.\d+)?$/.test(quote.close)
      || typeof quote.session !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(quote.session))
    || value.details.some(detail => !isRecord(detail) || typeof detail.symbol !== 'string'
      || !/^\d{4}$/.test(detail.symbol) || typeof detail.revisionId !== 'string'
      || !/^[a-f0-9-]{36}$/.test(detail.revisionId)
      || !['sections', 'facts', 'sources', 'sourceLinks', 'claims', 'unmetConditions'].every(key => Array.isArray(detail[key]))
      || !isRecord(detail.valuation) || !isRecord(detail.technical))) return null;
  return value as PreviewReadback;
}

let pending: Promise<PreviewReadback | null> | undefined;

async function readCapture(path: string, expectedHash: string) {
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 5 * 1024 ** 2) return null;
    const bytes = await handle.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== expectedHash) return null;
    return parseReadback(JSON.parse(bytes.toString('utf8')));
  } finally {
    await handle.close();
  }
}

export function legacyPreviewReadbackEnabled() {
  return process.env.NODE_TEST_CONTEXT === 'child-v8'
    && process.env.STOCKINSIDER_LEGACY_DAILY_RANKING_HOME_ENABLED === 'true'
    && Boolean(process.env.STOCKINSIDER_LEGACY_PREVIEW_CAPTURE);
}

async function loadPreviewReadback(publishedAt: string | null | undefined) {
  // The capture is part of a controlled, read-only local acceptance run.
  if (!publishedAt || !legacyPreviewReadbackEnabled()) return null;
  const path = process.env.STOCKINSIDER_LEGACY_PREVIEW_CAPTURE;
  const hash = process.env.STOCKINSIDER_LEGACY_PREVIEW_SHA256;
  if (!path || !isAbsolute(path) || !hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  pending ??= readCapture(path, hash).catch(() => null);
  const capture = await pending;
  return capture?.publishedAt === publishedAt ? capture : null;
}

export async function loadPreviewClosingPrices(publishedAt: string | null | undefined) {
  return (await loadPreviewReadback(publishedAt))?.quotes;
}

export async function loadPreviewCandidateDetail(publishedAt: string, symbol: string, revisionId: string) {
  const readback = await loadPreviewReadback(publishedAt);
  return readback?.details.find(item => item.symbol === symbol && item.revisionId === revisionId);
}
