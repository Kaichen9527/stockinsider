import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { reviewSpokenCues } from '../src/lib/podcast-spoken-cue-review.ts';

// usage: replay-podcast-spoken-cues.mjs transcript.json analysis.json
// Prints timing, counts and digests only; transcript text is never emitted.
if (process.argv.length !== 4) throw Error('usage: replay-podcast-spoken-cues.mjs transcript.json analysis.json');
const LIMIT = 2_000_000;
async function readBounded(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size < 1 || info.size > LIMIT) throw Error('spoken_cue_input_size');
  return readFile(path);
}
const transcriptBytes = await readBounded(process.argv[2]);
const transcript = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(transcriptBytes));
const analysis = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(process.argv[3])));
const transcriptSha256 = createHash('sha256').update(transcriptBytes).digest('hex');
if (transcriptSha256 !== analysis.transcriptSha256) throw Error('spoken_cue_transcript_digest');
if (analysis.episodeSha256 !== transcript.episodeSha256 || analysis.source !== transcript.source) throw Error('spoken_cue_episode_binding');
const validSymbols = new Set(Array.from({ length: 9000 }, (_, i) => String(i + 1000)));
const review = reviewSpokenCues(transcript.segments, analysis.cues, validSymbols);
const times = transcript.segments.flatMap((s) => [s.startSeconds, s.endSeconds]);
process.stdout.write(JSON.stringify({
  source: transcript.source,
  publishedAt: transcript.publishedAt,
  transcriptSha256,
  episodeSha256: transcript.episodeSha256,
  asrMethod: transcript.method,
  segments: transcript.segments.length,
  segmentWindowSeconds: [Math.min(...times), Math.max(...times)],
  symbolUniverse: 'every four-digit code 1000-9999',
  ...review,
}, null, 2) + '\n');
