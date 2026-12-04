#!/usr/bin/env node
/** Private audio-to-locator replay. Reads a locally produced ASR transcript and
 * dated roster CSVs from outside the repository, applies the production
 * spoken-locator resolver, and prints a receipt with no transcript text.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { locatePodcastStockMentions } from '../src/lib/podcast-rss.ts';

export const REPLAY_SCHEMA = 'podcast-private-transcript-replay-v1';
const MAX_TRANSCRIPT_BYTES = 8_000_000;
const MAX_ROSTER_BYTES = 4_000_000;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function receiptSource(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[?#]/u.test(value)) return null;
  const url = URL.parse(value);
  return url?.protocol === 'https:' && url.href === value && !url.username && !url.password ? value : null;
}

function receiptPublicationTime(value) {
  if (typeof value !== 'string' || value.length > 29) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const canonical = date.toISOString();
  const utc = canonical.replace(/\.000Z$/u, 'Z');
  return value === canonical || value === utc || value === date.toUTCString() ? utc : null;
}

export function toTimedSegments(document) {
  const rows = document?.segments;
  if (!Array.isArray(rows) || rows.length === 0) throw Error('transcript_segments_missing');
  let previousStart = -1;
  return rows.map(row => {
    // Local ASR clips use start/end; offset clips use startSeconds/endSeconds.
    const start = row?.start ?? row?.startSeconds;
    const end = row?.end ?? row?.endSeconds;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start
      || start < previousStart || typeof row.text !== 'string') throw Error('transcript_segment_invalid');
    previousStart = start;
    return { startSeconds: start, endSeconds: end, text: row.text };
  });
}

/** Roster CSV columns: date, code, name, ... Only four-digit ordinary codes are kept. */
export function rosterCodes(csvText) {
  const codes = new Set();
  for (const line of csvText.split(/\r?\n/).slice(1)) {
    const code = line.split(',', 3)[1]?.replaceAll('"', '').trim();
    if (code && /^[1-9]\d{3}$/.test(code)) codes.add(code);
  }
  return codes;
}

export function replayTranscript(document, transcriptBytes, rosterTexts) {
  const segments = toTimedSegments(document);
  const roster = new Set();
  for (const text of rosterTexts) for (const code of rosterCodes(text)) roster.add(code);
  if (roster.size === 0) throw Error('roster_empty');
  const locators = locatePodcastStockMentions(segments, roster);
  return {
    schemaVersion: REPLAY_SCHEMA,
    episode: typeof document.episode === 'string' && /^EP\d{1,8}$/u.test(document.episode) ? document.episode : null,
    source: receiptSource(document.source),
    publishedAt: receiptPublicationTime(document.publishedAt),
    audioSha256: [document.audioSha256, document.episodeSha256].find(v => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v)) ?? null,
    transcriptFileSha256: sha256(transcriptBytes),
    segmentCount: segments.length,
    lastEndSeconds: segments.at(-1).endSeconds,
    rosterCodeCount: roster.size,
    resolver: 'podcastStockCodes/explicit-marker',
    locators,
    status: locators.length ? 'locators_found' : 'no_marked_roster_codes',
    candidateWrites: 0,
  };
}

async function readBounded(path, limit) {
  const bytes = await readFile(path);
  if (bytes.length < 1 || bytes.length > limit) throw Error('input_size');
  return bytes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [transcriptPath, ...rosterPaths] = process.argv.slice(2);
  if (!transcriptPath || rosterPaths.length === 0) {
    throw Error('usage: replay-podcast-private-transcript.mjs transcript.json roster.csv [roster.csv...]');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const transcriptBytes = await readBounded(transcriptPath, MAX_TRANSCRIPT_BYTES);
  const rosters = await Promise.all(rosterPaths.map(async path => decoder.decode(await readBounded(path, MAX_ROSTER_BYTES))));
  let document;
  try {
    document = JSON.parse(decoder.decode(transcriptBytes));
  } catch {
    throw Error('transcript_json_invalid');
  }
  const result = replayTranscript(document, transcriptBytes, rosters);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
