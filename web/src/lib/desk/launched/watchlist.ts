/**
 * Watchlist of source-mentioned stocks that have not launched. Pure: today's
 * lists follow from today's mentions and the previous day's snapshot, so a re-run
 * of the same day gives the same answer.
 */
import type { IsoDate } from '../core/time.ts';
import type { SourceMention, Symbol4 } from '../core/types.ts';

export interface WatchEntry {
  symbol: Symbol4;
  name: string | null;
  /** First scan day of the current stay on the watchlist. */
  addedOn: IsoDate;
  mentions: SourceMention[];
  /** Why it has not been promoted. */
  reason: string;
}

export interface Promotion {
  watchedSince: IsoDate;
  /** Scan day the watched stock first met the launched rule. */
  promotedOn: IsoDate;
}

export function advanceWatchlist(input: {
  asOf: IsoDate;
  mentions: ReadonlyMap<Symbol4, SourceMention[]>;
  launched: ReadonlySet<Symbol4>;
  /** Name and non-launch reason of a scanned symbol; undefined = no price data. */
  describe: (symbol: Symbol4) => { name: string; reason: string } | undefined;
  previous: { watchlist: readonly WatchEntry[]; launched: ReadonlyArray<{ symbol: Symbol4; promotion: Promotion | null }> } | null;
}): { watchlist: WatchEntry[]; promotions: Map<Symbol4, Promotion>; dropped: Symbol4[] } {
  const { asOf, mentions, launched, describe } = input;
  const watched = new Map((input.previous?.watchlist ?? []).map((entry) => [entry.symbol, entry]));
  const promotions = new Map<Symbol4, Promotion>();
  for (const item of input.previous?.launched ?? []) {
    if (item.promotion && launched.has(item.symbol)) promotions.set(item.symbol, item.promotion);
  }
  for (const [symbol, entry] of watched) {
    if (launched.has(symbol)) promotions.set(symbol, { watchedSince: entry.addedOn, promotedOn: asOf });
  }
  const watchlist = [...mentions.keys()]
    .filter((symbol) => !launched.has(symbol))
    .sort()
    .map((symbol): WatchEntry => {
      const found = describe(symbol);
      return {
        symbol,
        name: found?.name ?? null,
        addedOn: watched.get(symbol)?.addedOn ?? asOf,
        mentions: mentions.get(symbol)!,
        reason: found?.reason ?? 'no_price_data',
      };
    });
  // Left the list because no source mention counts any more.
  const dropped = [...watched.keys()].filter((symbol) => !launched.has(symbol) && !mentions.has(symbol)).sort();
  return { watchlist, promotions, dropped };
}
