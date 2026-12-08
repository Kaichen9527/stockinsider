/**
 * Source registry: later cards (PTT, 定錨, Podcast) add one connector here. A failing
 * connector becomes a source-health failure and never stops the others.
 */
import { resolveDeskPath } from '../core/data-dir.ts';
import { taipeiTimestamp } from '../core/time.ts';
import type { SourceHealthLine } from '../core/types.ts';
import { INVESTANCHORS_SITE, syncInvestanchors } from './investanchors.ts';
import { syncPodcasts } from './podcast.ts';
import { syncTelegram, type SourceContext } from './telegram.ts';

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
];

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
