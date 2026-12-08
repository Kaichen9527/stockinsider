/**
 * Source registry: later cards (PTT, 定錨) add one connector here. A failing
 * connector becomes a source-health failure and never stops the others.
 */
import { taipeiTimestamp } from '../core/time.ts';
import type { SourceHealthLine } from '../core/types.ts';
import { syncTelegram, type SourceContext } from './telegram.ts';

export interface SourceConnector {
  id: string;
  sync(context: SourceContext): Promise<SourceHealthLine[]>;
}

export const SOURCE_CONNECTORS: readonly SourceConnector[] = [{ id: 'telegram', sync: (context) => syncTelegram(context) }];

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
