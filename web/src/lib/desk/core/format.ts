/**
 * Shared serialisation: deterministic JSON (sorted keys) so persisted desk files
 * diff cleanly and input fingerprints are stable across runs.
 */
import { createHash } from 'node:crypto';
import { DESK_POLICY_VERSION } from './policy.ts';
import { taipeiTimestamp, assertIsoDate, type IsoDate } from './time.ts';
import type { DeskDocumentMeta } from './types.ts';

export const DESK_SCHEMA_VERSION = 1;

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error('desk_non_finite_number');
    return value.toISOString();
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== undefined) out[key] = sortValue(child);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('desk_non_finite_number');
  return value;
}

/** JSON with recursively sorted keys; `undefined` members dropped; non-finite numbers rejected. */
export function stableStringify(value: unknown, indent = 0): string {
  return JSON.stringify(sortValue(value), null, indent || undefined);
}

/** Serialised desk document: pretty, stable, newline-terminated. */
export function serializeDeskDocument(value: unknown): string {
  return `${stableStringify(value, 2)}\n`;
}

/** SHA-256 hex over the stable serialisation: an input fingerprint (used by the debate stale-input flag). */
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function createDocumentMeta(input: {
  kind: string;
  tradingDate: IsoDate;
  generatedAt?: Date | number;
  inputDates?: Record<string, IsoDate | null>;
}): DeskDocumentMeta {
  return {
    schemaVersion: DESK_SCHEMA_VERSION,
    kind: input.kind,
    policyVersion: DESK_POLICY_VERSION,
    tradingDate: assertIsoDate(input.tradingDate, 'trading_date'),
    generatedAt: taipeiTimestamp(input.generatedAt ?? Date.now()),
    inputDates: input.inputDates ?? {},
  };
}
