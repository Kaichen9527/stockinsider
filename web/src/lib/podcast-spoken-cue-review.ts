import { locatePodcastStockMentions, type TimedPodcastSegment } from './podcast-rss.ts';

export type SpokenCueKind = 'host_opinion' | 'company_disclosure' | 'guest_opinion';
export type ReviewedSpokenCue = {
  startSeconds: number;
  endSeconds: number;
  kind: SpokenCueKind;
  qualifiedTaiwanCandidate: boolean;
};

export type SpokenCueReview = {
  cues: Array<{ startSeconds: number; endSeconds: number; kind: SpokenCueKind; segments: number; taiwanStockMentions: number }>;
  qualifiedCandidates: number;
};

const KINDS = new Set<string>(['host_opinion', 'company_disclosure', 'guest_opinion']);

/**
 * Check reviewed spoken cues against the timed segments they were drawn from.
 * A cue only counts as a Taiwan candidate when a located stock code falls inside
 * its own time window; US or industry commentary stays unqualified. The result
 * carries timing and counts only, never transcript text.
 */
export function reviewSpokenCues(
  segments: readonly TimedPodcastSegment[],
  cues: readonly ReviewedSpokenCue[],
  validSymbols: ReadonlySet<string>,
): SpokenCueReview {
  const located = locatePodcastStockMentions(segments, validSymbols);
  const reviewed = cues.map((cue) => {
    if (!KINDS.has(cue.kind)
      || !Number.isFinite(cue.startSeconds) || !Number.isFinite(cue.endSeconds)
      || cue.startSeconds < 0 || cue.endSeconds <= cue.startSeconds) throw new Error('spoken_cue_invalid_time');
    const inside = segments.filter((s) => s.endSeconds !== null && s.startSeconds >= cue.startSeconds && s.endSeconds <= cue.endSeconds);
    if (inside.length === 0) throw new Error('spoken_cue_without_segments');
    const taiwanStockMentions = located.filter((m) => m.startSeconds >= cue.startSeconds && m.endSeconds <= cue.endSeconds).length;
    if (cue.qualifiedTaiwanCandidate !== (taiwanStockMentions > 0)) throw new Error('spoken_cue_candidate_mismatch');
    return { startSeconds: cue.startSeconds, endSeconds: cue.endSeconds, kind: cue.kind, segments: inside.length, taiwanStockMentions };
  });
  return { cues: reviewed, qualifiedCandidates: reviewed.filter((c) => c.taiwanStockMentions > 0).length };
}
