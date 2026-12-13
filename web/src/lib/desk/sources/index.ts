/**
 * Source registry: later cards (PTT, 定錨, Podcast) add one connector here. A failing
 * connector becomes a source-health failure and never stops the others.
 */
import { resolveDeskPath } from '../core/data-dir.ts';
import { taipeiTimestamp } from '../core/time.ts';
import type { SourceHealthLine } from '../core/types.ts';
import { HEALTH_PATH as INVESTANCHORS_HEALTH_PATH, INVESTANCHORS_SITE, syncInvestanchors } from './investanchors.ts';
import { HEALTH_PATH as PODCAST_HEALTH_PATH, syncPodcasts } from './podcast.ts';
import { HEALTH_PATH as TELEGRAM_HEALTH_PATH, syncTelegram, type SourceContext } from './telegram.ts';
import { HEALTH_PATH as THREADS_HEALTH_PATH, THREADS_SOURCE, syncThreads } from './threads-discovery.ts';

export interface SourceConnector {
  id: string;
  sync(context: SourceContext): Promise<SourceHealthLine[]>;
}

async function investanchorsConnector(context: SourceContext): Promise<SourceHealthLine[]> {
  if (!context.loginStateDir || !context.openInvestanchorsSession) {
    return [
      {
        source: INVESTANCHORS_SITE,
        ok: false,
        checkedAt: taipeiTimestamp(context.now()),
        detail: '定錨: login_state_unavailable (login-state directory failed its guard or no browser adapter)',
      },
    ];
  }
  return syncInvestanchors({
    ...context,
    loginStateDir: context.loginStateDir,
    profileDir: resolveDeskPath(context.loginStateDir, INVESTANCHORS_SITE, 'profile'),
    openSession: context.openInvestanchorsSession,
  });
}

export const SOURCE_CONNECTORS: readonly SourceConnector[] = [
  { id: 'telegram', sync: (context) => syncTelegram(context) },
  { id: INVESTANCHORS_SITE, sync: investanchorsConnector },
  { id: 'podcast', sync: (context) => syncPodcasts(context) },
  { id: THREADS_SOURCE, sync: (context) => syncThreads(context) },
];

/** Where each connector keeps the health lines of its last sync (read by the daily report). */
export const SOURCE_HEALTH_FILES: ReadonlyArray<{ id: string; path: string }> = [
  { id: 'telegram', path: TELEGRAM_HEALTH_PATH },
  { id: INVESTANCHORS_SITE, path: INVESTANCHORS_HEALTH_PATH },
  { id: 'podcast', path: PODCAST_HEALTH_PATH },
  { id: THREADS_SOURCE, path: THREADS_HEALTH_PATH },
];

/** Sources in the spec without a connector yet; the report names them instead of staying silent. */
export const PLANNED_SOURCES: ReadonlyArray<{ id: string; card: string }> = [{ id: 'ptt', card: 'STOCK-506' }];

export async function runSourceSync(
  context: SourceContext,
  connectors: readonly SourceConnector[] = SOURCE_CONNECTORS,
): Promise<SourceHealthLine[]> {
  const lines: SourceHealthLine[] = [];
  for (const connector of connectors) {
    try {
      lines.push(...(await connector.sync(context)));
    } catch (error) {
      lines.push({
        source: connector.id,
        ok: false,
        checkedAt: taipeiTimestamp(context.now()),
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return lines;
}
