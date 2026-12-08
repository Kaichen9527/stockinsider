/**
 * Podcast transcripts (STOCK-520): 股癌 first; 投資癮 and 財報狗 are registered
 * but stay off until the 股癌 results are reviewed.
 *
 * Episodes are transcribed on this Mac with mlx-whisper (no API, no fee). An
 * episode already transcribed on the external disk is imported, not redone.
 * Whisper often writes Simplified characters, so every transcript is converted
 * to Taiwan Traditional (OpenCC s2twp) before stocks are matched.
 *
 *   <DESK_DATA_DIR>/sources/podcast/transcripts/<show>/<guid>.json   segments (private text)
 *   <DESK_DATA_DIR>/sources/podcast/episodes/<show>.json             text-free records:
 *                                                                    symbols + spoken time ranges
 *   <DESK_DATA_DIR>/sources/podcast/health.json                      source-health lines
 *
 * Audio is downloaded into the data directory only for transcription and is
 * deleted afterwards; its SHA-256 is kept.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDeskPath, writeDeskFile, type DeskDataDir } from '../core/data-dir.ts';
import { serializeDeskDocument } from '../core/format.ts';
import { DESK_POLICY } from '../core/policy.ts';
import { addCalendarDays, taipeiDate, taipeiInstant, taipeiTimestamp, type IsoDate } from '../core/time.ts';
import type { SourceHealthLine, SourceMention } from '../core/types.ts';
import { evaluateMention, extractCatalysts, type Catalyst } from './freshness.ts';
import { parsePodcastFeed, type PodcastFeedItem } from './podcast-feed.ts';
import { loadStockMaster } from './stock-master.ts';
import { buildSymbolIndex, extractStockMentions, type SymbolIndex, type UnresolvedMention } from './symbols.ts';
import type { SourceContext } from './telegram.ts';

export interface PodcastShow {
  id: string;
  label: string;
  feedUrl: string;
  /** Off until the owner reviews 股癌 results (card STOCK-520: 先做股癌). */
  enabled: boolean;
}

export const PODCAST_SHOWS: readonly PodcastShow[] = [
  { id: 'gooaye', label: '股癌', feedUrl: 'https://feeds.soundon.fm/podcasts/954689a5-3096-43a4-a80b-7810b219cef3.xml', enabled: true },
  { id: 'wealtholic', label: '投資癮', feedUrl: 'https://feeds.soundon.fm/podcasts/686ddd56-9b4d-4585-8e9d-31e722f989cf.xml', enabled: false },
  { id: 'statementdog', label: '財報狗', feedUrl: 'https://feed.firstory.me/rss/user/clcftm46z000201z45w1c47fi', enabled: false },
];

export const ACTIVE_PODCAST_SHOWS: readonly PodcastShow[] = PODCAST_SHOWS.filter((show) => show.enabled);

/** Local transcription runtime on the external disk (mlx-whisper venv + model). */
export const DEFAULT_PODCAST_RUNTIME_DIR = '/Volumes/1TB_MacBook/04 StockInsider/private-source-validation/runtime';
/** Episodes transcribed before this card (e.g. 股癌 EP717). */
export const DEFAULT_PODCAST_IMPORT_DIR = '/Volumes/1TB_MacBook/04 StockInsider/private-source-validation/2026-11-25-source-replay';

/** Safety limits (not research thresholds). */
export const MAX_NEW_TRANSCRIPTIONS_PER_RUN = 3;
const MAX_AUDIO_BYTES = 400 * 1024 * 1024;
const MAX_SEGMENTS = 20_000;
const FEED_TIMEOUT_MS = 30_000;
const AUDIO_TIMEOUT_MS = 15 * 60_000;
const TRANSCRIBE_TIMEOUT_MS = 90 * 60_000;
const CONVERT_TIMEOUT_MS = 5 * 60_000;
/** Mentions of one stock closer than this are one spoken range. */
const RANGE_MERGE_GAP_SECONDS = 30;
const MAX_RANGES_PER_SYMBOL = 10;
const MAX_UNRESOLVED = 50;

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface PodcastLocalTools {
  /** Throws when this machine cannot transcribe; checked before any audio is downloaded. */
  checkTranscriber?(): void;
  transcribe(audioFile: string): Promise<{ model: string; segments: TranscriptSegment[] }>;
  toTraditional(texts: string[]): Promise<string[]>;
}

export interface SpokenRange {
  start: number;
  end: number;
}

export interface SpokenSymbol {
  symbol: string;
  /** First spoken range: where to start listening. */
  firstStart: number;
  firstEnd: number;
  /** Transcript segments naming the stock. */
  cueCount: number;
  ranges: SpokenRange[];
}

export interface PodcastEpisodeRecord {
  show: string;
  guid: string;
  episode: number | null;
  title: string;
  url: string | null;
  publishedAt: string;
  durationSeconds: number | null;
  audioSha256: string | null;
  /** SHA-256 of the stored (Traditional) transcript text, segments joined by newlines. */
  transcriptSha256: string;
  transcription: {
    origin: 'imported' | 'local';
    model: string;
    transcribedAt: string;
    segmentCount: number;
    /** SHA-256 of the imported file as found on disk; null for local runs. */
    sourceSha256: string | null;
  };
  symbols: SpokenSymbol[];
  unresolved: Array<UnresolvedMention & { count: number }>;
  catalysts: Array<Catalyst & { symbols: string[] }>;
}

interface StoredTranscript {
  show: string;
  guid: string;
  episode: number | null;
  publishedAt: string;
  audioSha256: string | null;
  origin: 'imported' | 'local';
  model: string;
  transcribedAt: string;
  sourceSha256: string | null;
  script: 'zh-Hant (OpenCC s2twp)';
  segments: TranscriptSegment[];
}

export const HEALTH_PATH = 'sources/podcast/health.json';
const episodesPath = (show: string) => `sources/podcast/episodes/${show}.json`;
const transcriptDir = (show: string) => `sources/podcast/transcripts/${show}`;
const fileKey = (guid: string) =>
  /^[A-Za-z0-9._-]{1,100}$/u.test(guid) && !guid.startsWith('.') ? guid : createHash('sha256').update(guid).digest('hex').slice(0, 40);
const transcriptPath = (show: string, guid: string) => `${transcriptDir(show)}/${fileKey(guid)}.json`;
const audioPath = (show: string, guid: string) => `sources/podcast/audio/${show}/${fileKey(guid)}.audio`;

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
export const transcriptText = (segments: readonly TranscriptSegment[]) => segments.map((segment) => segment.text).join('\n');

function readJson<T>(dataDir: DeskDataDir, relative: string, fallback: T): T {
  const file = resolveDeskPath(dataDir, relative);
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/** Whole-track checks: a transcript that fails one is rejected as a unit. */
export function validateSegments(value: unknown): TranscriptSegment[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('transcript_empty');
  if (value.length > MAX_SEGMENTS) throw new Error('transcript_too_many_segments');
  let previousStart = 0;
  return value.map((raw) => {
    const segment = raw as Partial<TranscriptSegment>;
    const { start, end, text } = segment;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw new Error('transcript_bad_timecode');
    }
    if (start < 0 || end < start) throw new Error('transcript_bad_timecode');
    if (start < previousStart) throw new Error('transcript_unordered');
    if (typeof text !== 'string') throw new Error('transcript_bad_text');
    previousStart = start;
    return { start, end, text };
  });
}

/** Stocks named in a transcript, each with the time ranges where it is spoken. */
export function analyzeTranscript(
  segments: readonly TranscriptSegment[],
  index: SymbolIndex,
  publishedDate: IsoDate,
): Pick<PodcastEpisodeRecord, 'symbols' | 'unresolved' | 'catalysts'> {
  const cues = new Map<string, number[]>();
  const unresolved = new Map<string, UnresolvedMention & { count: number }>();
  segments.forEach((segment, position) => {
    const found = extractStockMentions(segment.text, index, { explicitCodesOnly: true });
    for (const symbol of found.symbols) cues.set(symbol, [...(cues.get(symbol) ?? []), position]);
    for (const item of found.unresolved) {
      const key = `${item.token}|${item.reason}`;
      const known = unresolved.get(key);
      if (known) known.count += 1;
      else unresolved.set(key, { ...item, count: 1 });
    }
  });

  const symbols: SpokenSymbol[] = [];
  const catalysts: Array<Catalyst & { symbols: string[] }> = [];
  for (const [symbol, positions] of cues) {
    const groups: number[][] = [];
    for (const position of positions) {
      const last = groups.at(-1);
      if (last && segments[position].start - segments[last.at(-1)!].end <= RANGE_MERGE_GAP_SECONDS) last.push(position);
      else groups.push([position]);
    }
    const ranges = groups.map((group) => ({
      start: segments[group[0]].start,
      end: Math.max(...group.map((position) => segments[position].end)),
    }));
    symbols.push({
      symbol,
      firstStart: ranges[0].start,
      firstEnd: ranges[0].end,
      cueCount: positions.length,
      ranges: ranges.slice(0, MAX_RANGES_PER_SYMBOL),
    });
    const spoken = groups.map((group) => group.map((position) => segments[position].text).join('')).join('\n');
    for (const catalyst of extractCatalysts(spoken, publishedDate)) catalysts.push({ ...catalyst, symbols: [symbol] });
  }
  symbols.sort((a, b) => a.firstStart - b.firstStart || a.symbol.localeCompare(b.symbol));
  return {
    symbols,
    unresolved: [...unresolved.values()]
      .filter((item) => !(item.candidates.length === 1 && cues.has(item.candidates[0])))
      .sort((a, b) => b.count - a.count || a.token.localeCompare(b.token))
      .slice(0, MAX_UNRESOLVED),
    catalysts,
  };
}

async function fetchText(context: SourceContext, url: string): Promise<string> {
  const response = await context.fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (research-desk)' },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`feed_http_${response.status}`);
  return response.text();
}

/** Stream the enclosure into the data directory, hashing as it goes. */
async function downloadAudio(context: SourceContext, url: string, target: string): Promise<string> {
  const response = await context.fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (research-desk)' },
    signal: AbortSignal.timeout(AUDIO_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) throw new Error(`audio_http_${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) throw new Error('audio_too_large');
  const hash = createHash('sha256');
  const out = fs.openSync(target, 'w', 0o600);
  let bytes = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > MAX_AUDIO_BYTES) throw new Error('audio_too_large');
      hash.update(chunk);
      fs.writeSync(out, chunk);
    }
  } finally {
    fs.closeSync(out);
  }
  if (bytes === 0) throw new Error('audio_empty');
  return hash.digest('hex');
}

interface LegacyTranscript {
  episode: number;
  audioSha256: string;
  model: string;
  sourceSha256: string;
  segments: TranscriptSegment[];
}

/**
 * Transcripts made before this card: `<show>-ep<N>-transcript.private.json` with
 * a `<show>-ep<N>-receipt.json` naming the same feed and audio hash.
 */
export function findLegacyTranscripts(
  importDir: string | null | undefined,
  show: PodcastShow,
): { found: LegacyTranscript[]; rejected: string[] } {
  const found: LegacyTranscript[] = [];
  const rejected: string[] = [];
  if (!importDir || !fs.existsSync(importDir)) return { found, rejected };
  const pattern = new RegExp(`^${show.id}-ep(\\d+)-transcript\\.private\\.json$`, 'u');
  for (const name of fs.readdirSync(importDir).sort()) {
    const match = pattern.exec(name);
    if (!match) continue;
    const episode = Number(match[1]);
    try {
      const bytes = fs.readFileSync(path.join(importDir, name));
      const transcript = JSON.parse(bytes.toString('utf8')) as { audioSha256?: unknown; model?: unknown; segments?: unknown };
      const receiptFile = path.join(importDir, `${show.id}-ep${match[1]}-receipt.json`);
      if (!fs.existsSync(receiptFile)) throw new Error('no_receipt');
      const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8')) as { feed?: unknown; audioSha256?: unknown };
      if (receipt.feed !== show.feedUrl) throw new Error('receipt_feed_mismatch');
      if (typeof transcript.audioSha256 !== 'string' || transcript.audioSha256 !== receipt.audioSha256) {
        throw new Error('receipt_audio_hash_mismatch');
      }
      found.push({
        episode,
        audioSha256: transcript.audioSha256,
        model: typeof transcript.model === 'string' ? transcript.model : 'unknown',
        sourceSha256: sha256(bytes),
        segments: validateSegments(
          (transcript.segments as Array<Record<string, unknown>> | undefined)?.map((segment) => ({
            start: segment?.start,
            end: segment?.end,
            text: typeof segment?.text === 'string' ? segment.text.trim() : segment?.text,
          })),
        ),
      });
    } catch (error) {
      rejected.push(`EP${episode}:${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { found, rejected };
}

async function storeTranscript(
  context: SourceContext,
  tools: PodcastLocalTools,
  show: PodcastShow,
  item: PodcastFeedItem,
  source: Omit<StoredTranscript, 'show' | 'guid' | 'episode' | 'publishedAt' | 'script' | 'transcribedAt' | 'segments'> & {
    segments: TranscriptSegment[];
  },
): Promise<void> {
  const converted = await tools.toTraditional(source.segments.map((segment) => segment.text));
  if (converted.length !== source.segments.length) throw new Error('conversion_count_mismatch');
  const stored: StoredTranscript = {
    ...source,
    show: show.id,
    guid: item.guid,
    episode: item.episode,
    publishedAt: item.publishedAt,
    transcribedAt: taipeiTimestamp(context.now()),
    script: 'zh-Hant (OpenCC s2twp)',
    segments: source.segments.map((segment, position) => ({ ...segment, text: converted[position] })),
  };
  writeDeskFile(context.dataDir, transcriptPath(show.id, item.guid), serializeDeskDocument(stored));
}

export interface PodcastSyncOptions {
  shows?: readonly PodcastShow[];
  maxNewTranscriptions?: number;
}

export async function syncPodcasts(context: SourceContext, options: PodcastSyncOptions = {}): Promise<SourceHealthLine[]> {
  const shows = options.shows ?? ACTIVE_PODCAST_SHOWS;
  const maxNew = options.maxNewTranscriptions ?? MAX_NEW_TRANSCRIPTIONS_PER_RUN;
  const checkedAt = taipeiTimestamp(context.now());
  const line = (show: PodcastShow, ok: boolean, detail: string): SourceHealthLine => ({
    source: `podcast:${show.id}`,
    ok,
    checkedAt,
    detail: `${show.label}: ${detail}`,
  });
  const saveHealth = (lines: SourceHealthLine[]) => {
    writeDeskFile(context.dataDir, HEALTH_PATH, serializeDeskDocument(lines));
    return lines;
  };

  const tools = context.podcastTools;
  if (!tools) return saveHealth(shows.map((show) => line(show, false, 'transcription_tools_unavailable')));

  let index: SymbolIndex;
  let masterNote = '';
  try {
    const master = await loadStockMaster(context.dataDir, {
      fetch: context.fetch,
      now: context.now,
      minRowsPerBoard: context.minMasterRowsPerBoard,
    });
    index = buildSymbolIndex(master.stocks);
    if (master.staleReason) masterNote = `; cached stock master of ${master.fetchedAt}`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return saveHealth(shows.map((show) => line(show, false, reason)));
  }

  const cutoffDate = addCalendarDays(taipeiDate(context.now()), -DESK_POLICY.sources.lookbackDays);
  const cutoff = taipeiInstant(cutoffDate).getTime();
  const health: SourceHealthLine[] = [];

  for (const show of shows) {
    try {
      const feed = parsePodcastFeed(await fetchText(context, show.feedUrl));
      if (feed.items.length === 0) throw new Error('feed_has_no_episodes');
      const byGuid = new Map(feed.items.map((item) => [item.guid, item]));
      const hasTranscript = (guid: string) => fs.existsSync(resolveDeskPath(context.dataDir, transcriptPath(show.id, guid)));
      const problems: string[] = [];
      if (feed.unreadable) problems.push(`unreadable_feed_items_${feed.unreadable}`);

      // 1. Reuse episodes already transcribed on the external disk.
      let imported = 0;
      const legacy = findLegacyTranscripts(context.podcastImportDir, show);
      problems.push(...legacy.rejected.map((reason) => `import ${reason}`));
      for (const transcript of legacy.found) {
        const item = feed.items.find((candidate) => candidate.episode === transcript.episode);
        if (!item) {
          problems.push(`import EP${transcript.episode}:not_in_feed`);
          continue;
        }
        if (hasTranscript(item.guid)) continue;
        await storeTranscript(context, tools, show, item, { ...transcript, origin: 'imported' });
        imported += 1;
      }

      // 2. Transcribe new episodes in the look-back window locally, newest first.
      const missing = feed.items
        .filter((item) => Date.parse(item.publishedAt) >= cutoff && !hasTranscript(item.guid))
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
      let transcribed = 0;
      let queue = missing.slice(0, maxNew);
      if (queue.length) {
        try {
          tools.checkTranscriber?.();
        } catch (error) {
          // No runtime (e.g. external disk unmounted): do not download audio for nothing.
          problems.push(`transcription_skipped:${error instanceof Error ? error.message : String(error)}`);
          queue = [];
        }
      }
      for (const item of queue) {
        const label = item.episode ? `EP${item.episode}` : item.guid;
        const audioRelative = audioPath(show.id, item.guid);
        const audioFile = resolveDeskPath(context.dataDir, audioRelative);
        try {
          // Creates the private audio folder through the data-dir guard.
          writeDeskFile(context.dataDir, audioRelative, '');
          const audioSha256 = await downloadAudio(context, item.audioUrl, audioFile);
          const result = await tools.transcribe(audioFile);
          await storeTranscript(context, tools, show, item, {
            origin: 'local',
            model: result.model,
            audioSha256,
            sourceSha256: null,
            segments: validateSegments(result.segments),
          });
          transcribed += 1;
        } catch (error) {
          problems.push(`${label}:${error instanceof Error ? error.message : String(error)}`);
        } finally {
          fs.rmSync(audioFile, { force: true });
        }
      }

      // 3. Re-derive text-free records from every stored transcript of the show.
      const previous = new Map(
        readJson<PodcastEpisodeRecord[]>(context.dataDir, episodesPath(show.id), []).map((record) => [record.guid, record]),
      );
      const records: PodcastEpisodeRecord[] = [];
      const dir = resolveDeskPath(context.dataDir, transcriptDir(show.id));
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith('.json')).sort() : []) {
        let stored: StoredTranscript;
        let segments: TranscriptSegment[];
        try {
          stored = readJson<StoredTranscript>(context.dataDir, `${transcriptDir(show.id)}/${name}`, null as never);
          if (!stored || typeof stored.guid !== 'string') throw new Error('transcript_bad_record');
          segments = validateSegments(stored.segments);
        } catch (error) {
          // One damaged file must not hide the show's other episodes.
          problems.push(`stored ${name}:${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        const item = byGuid.get(stored.guid);
        const before = previous.get(stored.guid);
        records.push({
          show: show.id,
          guid: stored.guid,
          episode: item?.episode ?? stored.episode,
          title: item?.title ?? before?.title ?? '',
          url: item?.link ?? before?.url ?? null,
          publishedAt: item?.publishedAt ?? stored.publishedAt,
          durationSeconds: item?.durationSeconds ?? before?.durationSeconds ?? null,
          audioSha256: stored.audioSha256,
          transcriptSha256: sha256(transcriptText(segments)),
          transcription: {
            origin: stored.origin,
            model: stored.model,
            transcribedAt: stored.transcribedAt,
            segmentCount: segments.length,
            sourceSha256: stored.sourceSha256,
          },
          ...analyzeTranscript(segments, index, taipeiDate(new Date(item?.publishedAt ?? stored.publishedAt))),
        });
      }
      records.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
      writeDeskFile(context.dataDir, episodesPath(show.id), serializeDeskDocument(records));

      const inWindow = feed.items.filter((item) => Date.parse(item.publishedAt) >= cutoff);
      const covered = inWindow.filter((item) => hasTranscript(item.guid)).length;
      const pending = inWindow.length - covered;
      const symbols = new Set(records.flatMap((record) => record.symbols.map((entry) => entry.symbol)));
      const detail =
        `${covered}/${inWindow.length} episodes since ${cutoffDate} transcribed ` +
        `(${imported} imported, ${transcribed} transcribed locally this run` +
        `${pending ? `, ${pending} pending at ${maxNew} per run` : ''}); ` +
        `${records.length} stored, ${symbols.size} stocks spoken${masterNote}` +
        `${problems.length ? `; problems: ${problems.join(', ')}` : ''}`;
      health.push(line(show, problems.length === 0, detail));
    } catch (error) {
      health.push(line(show, false, error instanceof Error ? error.message : String(error)));
    }
  }
  return saveHealth(health);
}

/** Mentions that count on `asOf`; the URL carries the first spoken time (`#t=<seconds>`). */
export function readPodcastMentions(
  dataDir: DeskDataDir,
  asOf: IsoDate,
  shows: readonly PodcastShow[] = ACTIVE_PODCAST_SHOWS,
): Map<string, SourceMention[]> {
  const mentions = new Map<string, SourceMention[]>();
  for (const show of shows) {
    for (const record of readJson<PodcastEpisodeRecord[]>(dataDir, episodesPath(show.id), [])) {
      for (const spoken of record.symbols) {
        const { counts } = evaluateMention(
          {
            originalDate: taipeiDate(new Date(record.publishedAt)),
            repost: false,
            catalysts: record.catalysts.filter((catalyst) => catalyst.symbols.includes(spoken.symbol)),
          },
          asOf,
        );
        if (!counts) continue;
        const list = mentions.get(spoken.symbol) ?? [];
        list.push({
          source: `podcast:${show.id}`,
          publishedAt: record.publishedAt,
          url: record.url ? `${record.url}#t=${Math.floor(spoken.firstStart)}` : undefined,
        });
        mentions.set(spoken.symbol, list);
      }
    }
  }
  for (const list of mentions.values()) list.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  return mentions;
}

const HELPER_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '..', '..', 'scripts', 'desk', 'podcast_local.py',
);

function runHelper(python: string, args: string[], env: Record<string, string | undefined>, timeoutMs: number, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', HELPER_SCRIPT, ...args], {
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    const out: Buffer[] = [];
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-400);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else {
        const lastLine = err.trim().split('\n').at(-1) ?? '';
        reject(new Error(`local_helper_${args[0]}_failed_${signal ?? code}${lastLine ? `: ${lastLine.slice(0, 160)}` : ''}`));
      }
    });
    child.stdin.end(input ?? '');
  });
}

/**
 * mlx-whisper + OpenCC from the venv on the external disk. Overrides:
 * `DESK_WHISPER_RUNTIME_DIR`, `DESK_WHISPER_PYTHON`, `DESK_WHISPER_MODEL_DIR`.
 */
export function createLocalPodcastTools(env: Record<string, string | undefined>): PodcastLocalTools {
  const runtime = env.DESK_WHISPER_RUNTIME_DIR?.trim() || DEFAULT_PODCAST_RUNTIME_DIR;
  const python = env.DESK_WHISPER_PYTHON?.trim() || path.join(runtime, 'venv', 'bin', 'python');
  const modelDir = env.DESK_WHISPER_MODEL_DIR?.trim() || path.join(runtime, 'whisper-turbo-4bit-local-layout');
  const childEnv: Record<string, string | undefined> = {
    PATH: `${env.PATH ?? '/usr/bin:/bin'}:/opt/homebrew/bin:/usr/local/bin`,
    HOME: env.HOME,
    HF_HOME: path.join(runtime, 'hf'),
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
    TMPDIR: path.join(runtime, 'tmp'),
  };
  const ready = (needsModel: boolean) => {
    if (!fs.existsSync(python)) throw new Error(`whisper_runtime_missing: ${python}`);
    if (needsModel && !fs.existsSync(path.join(modelDir, 'weights.safetensors'))) {
      throw new Error(`whisper_model_missing: ${modelDir}`);
    }
  };
  return {
    checkTranscriber: () => ready(true),
    async transcribe(audioFile) {
      ready(true);
      const parsed = JSON.parse(await runHelper(python, ['transcribe', audioFile, modelDir], childEnv, TRANSCRIBE_TIMEOUT_MS)) as {
        model: string;
        segments: TranscriptSegment[];
      };
      return { model: parsed.model, segments: parsed.segments };
    },
    async toTraditional(texts) {
      ready(false);
      const parsed = JSON.parse(
        await runHelper(python, ['to-traditional'], childEnv, CONVERT_TIMEOUT_MS, JSON.stringify(texts)),
      ) as unknown;
      if (!Array.isArray(parsed) || !parsed.every((text) => typeof text === 'string')) throw new Error('conversion_bad_output');
      return parsed;
    },
  };
}
