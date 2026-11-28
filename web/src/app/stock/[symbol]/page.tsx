import {
  loadPublishedDecisionRevision,
  loadPublishedRadarProjection,
} from '@/lib/radar-projection-read';
import { parseDecisionRevisionQuery, selectUniquePublishedDecisionCard } from '@/lib/opportunity-v3/decision-publication';
import RevisionBoundDecisionBrief, {
  RevisionBoundDecisionUnavailable,
} from './RevisionBoundDecisionBrief';
import ResearchOnlyDetail from './ResearchOnlyDetail';
import CandidateDetailView from './CandidateDetailView';
import { loadCandidateDetail } from '@/lib/candidate-detail';
import { parseCandidateRevision } from '@/lib/candidate-revision-query';
import { legacyDailyRankingHomeEnabled, vnextEnabled } from '@/lib/vnext/policy';
import VnextDetail from '@/app/components/vnext/Detail';
import LaunchDetail from '@/app/components/vnext/LaunchDetail';
import { launchRankingEnabled } from '@/lib/vnext/launch-ranking-read';
import { loadLatestRadarPublicSnapshot } from '@/lib/radar-public-snapshot';
import { legacyPreviewReadbackEnabled, loadPreviewCandidateDetail, loadPreviewClosingPrices } from '@/lib/legacy-preview-readback';
import { CandidateStageCardView } from '@/app/components/RadarTabs';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

const RESEARCH_BUCKETS = ['sourceSignals', 'earlyWatchlist', 'earlySignals', 'partiallyVerified', 'validatedIdeas',
  'opportunities', 'scenarioUpsideCandidates', 'hotTracking', 'recentFormal7d', 'fallbackOpportunities90d'] as const;

function selectResearchOnlyCard(projection: Record<string, unknown> | null, symbol: string,
  decisionRevisionId?: string): Record<string, unknown> | null {
  if (!projection) return null;
  for (const bucket of RESEARCH_BUCKETS) {
    const cards = projection[bucket];
    if (!Array.isArray(cards)) continue;
    const matches = cards.filter((card): card is Record<string, unknown> => Boolean(card && typeof card === 'object'
      && !Array.isArray(card) && (card as Record<string, unknown>).symbol === symbol
      && (!decisionRevisionId || (card as Record<string, unknown>).decisionRevisionId === decisionRevisionId)));
    if (matches.length === 1) return matches[0];
  }
  return null;
}

export default async function StockDetail({
  params,
  searchParams,
}: {
  params: Promise<{ symbol: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { symbol } = await params;
  const query = await searchParams;
  const normalizedSymbol = symbol.toUpperCase();
  if (['launchRunId','launchResearchRevision','launchScoreRevision'].some(key=>query[key]!==undefined)) return <LaunchDetail symbol={normalizedSymbol} query={query}/>;
  if (vnextEnabled() && (query.vnextRevision!==undefined || query.rankingRunId!==undefined)) return <VnextDetail symbol={normalizedSymbol} revision={query.vnextRevision} rankingRunId={query.rankingRunId}/>;
  if (vnextEnabled() && !legacyDailyRankingHomeEnabled()) {
    if (launchRankingEnabled()) return <LaunchDetail symbol={normalizedSymbol} query={query}/>;
    return <VnextDetail symbol={normalizedSymbol} revision={query.vnextRevision} rankingRunId={query.rankingRunId} />;
  }
  const revisionQuery=parseDecisionRevisionQuery(query);
  const revisionParameterPresent=revisionQuery.status!=='absent';
  const validRequestedRevision=revisionQuery.status==='valid'?revisionQuery.revisionId:null;
  const candidateRevision = parseCandidateRevision(query.candidateRevision);
  if (candidateRevision.status !== 'absent') {
    if (candidateRevision.status === 'invalid' || revisionParameterPresent) {
      return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol} revisionId="invalid"
        reason="candidate_revision_parameter_invalid_or_ambiguous"/>;
    }
    const requestedSnapshot = query.radarSnapshotPublishedAt;
    const snapshot = typeof requestedSnapshot === 'string' || legacyPreviewReadbackEnabled()
      ? await loadLatestRadarPublicSnapshot('home').catch(() => null)
      : null;
    const stageRows = snapshot && (requestedSnapshot === undefined || snapshot.publishedAt === requestedSnapshot) ? snapshot.payload.stages : undefined;
    const card = stageRows ? [...stageRows.found, ...stageRows.waiting, ...stageRows.actionable].find(item =>
      item.symbol === normalizedSymbol && item.detailRevisionId === candidateRevision.revisionId) : null;
    if (requestedSnapshot !== undefined && !card) {
      return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol} revisionId={candidateRevision.revisionId}
        reason="candidate_detail_snapshot_unavailable"/>;
    }
    const quote = (await loadPreviewClosingPrices(card ? snapshot?.publishedAt : undefined))?.[normalizedSymbol];
    try {
      const detail = await loadCandidateDetail(normalizedSymbol, candidateRevision.revisionId);
      if (detail) return <CandidateDetailView detail={detail} quote={quote}/>;
    } catch {
      if (!card) return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol} revisionId={candidateRevision.revisionId}
        reason="candidate_detail_temporarily_unavailable"/>;
    }
    if (card && snapshot) {
      const captured = await loadPreviewCandidateDetail(snapshot.publishedAt, normalizedSymbol, candidateRevision.revisionId);
      if (captured) return <CandidateDetailView detail={captured} quote={quote}/>;
      return <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
        <Link className="text-accent underline" href="/">返回首頁</Link>
        <h1 className="text-xl font-semibold">已發布候選摘要</h1>
        <p className="text-sm">交易資料日期 <time dateTime={snapshot.payload.asOf}>{snapshot.payload.asOf}</time> · 完整研究明細暫缺</p>
        <CandidateStageCardView card={card} snapshotPublishedAt={snapshot.publishedAt} quote={quote} />
      </main>;
    }
    return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol} revisionId={candidateRevision.revisionId}
      reason="candidate_detail_revision_unavailable"/>;
  }

  // Every public detail route is a closed read-only decision-revision read. It never
  // runs a refresh and never falls back to a legacy recommendation, technical entry
  // plan or playbook when the authoritative envelope is missing or stale.
  if (revisionParameterPresent && !validRequestedRevision) {
    return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol} revisionId="invalid"
      reason="decision_revision_parameter_invalid_or_ambiguous"/>;
  }

  // Candidate research is an independent append-only publication plane. It is
  // readable even when no legacy decision envelope exists, so a valid found
  // stock never collapses into an empty "decision unavailable" page.
  if (!validRequestedRevision && process.env.OPPORTUNITY_V3_UI_FIXTURE !== 'enabled') {
    let candidateDetail;
    try { candidateDetail = await loadCandidateDetail(normalizedSymbol); }
    catch {
      return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol} revisionId="candidate"
        reason="candidate_detail_temporarily_unavailable"/>;
    }
    if (candidateDetail) return <CandidateDetailView detail={candidateDetail}/>;
    if (legacyPreviewReadbackEnabled()) {
      const snapshot = await loadLatestRadarPublicSnapshot('home').catch(() => null);
      const quotes = await loadPreviewClosingPrices(snapshot?.publishedAt);
      const stages = snapshot?.payload.stages;
      const card = stages ? [...stages.found, ...stages.waiting, ...stages.actionable]
        .find(item => item.symbol === normalizedSymbol) : undefined;
      if (card && snapshot) {
        const quote = quotes?.[normalizedSymbol];
        const captured = card.detailRevisionId
          ? await loadPreviewCandidateDetail(snapshot.publishedAt, normalizedSymbol, card.detailRevisionId) : undefined;
        if (captured) return <CandidateDetailView detail={captured} quote={quote}/>;
        if (quote) return <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
          <Link className="text-accent underline" href="/">返回首頁</Link>
          <h1 className="text-xl font-semibold">已發布候選摘要</h1>
          <p className="text-sm">完整研究明細暫缺。</p>
          <CandidateStageCardView card={card} snapshotPublishedAt={snapshot.publishedAt} quote={quote} />
        </main>;
      }
    }
  }

  if (process.env.OPPORTUNITY_V3_UI_FIXTURE === 'enabled') {
    const { v313FixtureSignals, v313DetailFailureFixtures, v317ResearchOnlyFixture, v317ResearchDataNeededFixture } = await import('../../v313-decision-fixture/fixture-data');
    const fixture = [...v313FixtureSignals, ...v313DetailFailureFixtures, v317ResearchOnlyFixture, v317ResearchDataNeededFixture].find((candidate) => candidate.symbol === normalizedSymbol
      && (!validRequestedRevision || candidate.decisionRevisionId === validRequestedRevision));
    if (fixture?.researchSnapshot) {
      return <ResearchOnlyDetail symbol={normalizedSymbol} card={fixture as unknown as Record<string, unknown>}
        projectionBlockers={['action_authority_disabled']}/>;
    }
    if (fixture?.decisionEnvelope) {
      return <RevisionBoundDecisionBrief symbol={normalizedSymbol} envelope={fixture.decisionEnvelope}
        card={fixture as unknown as Record<string, unknown>}/>;
    }
    if (!validRequestedRevision) {
      const {v314ReadonlyRadar}=await import('../../v314-readonly-fixture/fixture-data');
      const researchCard=selectResearchOnlyCard(v314ReadonlyRadar as unknown as Record<string,unknown>,normalizedSymbol);
      if(researchCard)return <ResearchOnlyDetail symbol={normalizedSymbol} card={researchCard}
        projectionBlockers={['legacy_schema_without_v314_decision_authority']}/>;
    }
  } else {
    const projection = validRequestedRevision
      ? await loadPublishedDecisionRevision(normalizedSymbol, validRequestedRevision).catch(() => null)
      : await loadPublishedRadarProjection('home').catch(() => null);
    const resolved = selectUniquePublishedDecisionCard(projection as Record<string, unknown> | null,
      normalizedSymbol, validRequestedRevision??undefined);
    if (resolved) {
      // A checksum-valid readonly revision remains useful research.  It must
      // never render an executable action, but hiding its valuation/technical
      // snapshot was worse than an honest stale-readonly detail page.
      if (resolved.card.projectionReadOnly === true || resolved.briefAvailability === 'unavailable') {
        const health = projection?.projectionHealth as {actionBlockers?:unknown}|undefined;
        return <ResearchOnlyDetail symbol={normalizedSymbol} card={resolved.card}
          projectionBlockers={Array.isArray(health?.actionBlockers)
            ? health.actionBlockers.filter((value):value is string=>typeof value==='string') : []}/>;
      }
      return <RevisionBoundDecisionBrief symbol={normalizedSymbol} envelope={resolved.envelope}
        card={resolved.card}/>;
    }
    {
      const researchCard = selectResearchOnlyCard(projection as Record<string, unknown> | null, normalizedSymbol,
        validRequestedRevision ?? undefined);
      if (researchCard) {
        const health = projection?.projectionHealth as {actionBlockers?:unknown}|undefined;
        return <ResearchOnlyDetail symbol={normalizedSymbol} card={researchCard}
          projectionBlockers={Array.isArray(health?.actionBlockers)
            ? health.actionBlockers.filter((value):value is string=>typeof value==='string') : []}/>;
      }
    }
  }

  return <RevisionBoundDecisionUnavailable symbol={normalizedSymbol}
    revisionId={validRequestedRevision ?? 'current'}
    reason={validRequestedRevision ? 'decision_revision_unavailable' : 'authoritative_decision_envelope_missing'}/>;
}
