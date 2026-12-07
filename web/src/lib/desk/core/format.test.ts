import assert from 'node:assert/strict';
import test from 'node:test';
import { createDocumentMeta, DESK_SCHEMA_VERSION, fingerprint, serializeDeskDocument, stableStringify } from './format.ts';
import { DESK_POLICY_VERSION } from './policy.ts';

test('stableStringify sorts keys recursively and drops undefined', () => {
  assert.equal(stableStringify({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: undefined } }), '{"a":{"d":[3,{"x":2,"y":1}]},"b":1}');
});

test('stableStringify rejects non-finite numbers instead of writing null', () => {
  assert.throws(() => stableStringify({ a: Number.NaN }), /desk_non_finite_number/u);
  assert.throws(() => stableStringify([Number.POSITIVE_INFINITY]));
});

test('fingerprint is order-independent and sensitive to values', () => {
  assert.equal(fingerprint({ a: 1, b: 2 }), fingerprint({ b: 2, a: 1 }));
  assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: 2 }));
  assert.notEqual(fingerprint({ at: new Date('2026-12-07T00:00:00Z') }), fingerprint({ at: new Date('2026-12-08T00:00:00Z') }));
  assert.throws(() => stableStringify({ at: new Date('invalid') }), /desk_non_finite_number/u);
  assert.match(fingerprint({}), /^[0-9a-f]{64}$/u);
});

test('serializeDeskDocument is pretty, stable and newline-terminated', () => {
  assert.equal(serializeDeskDocument({ b: 1, a: 2 }), '{\n  "a": 2,\n  "b": 1\n}\n');
});

test('createDocumentMeta records schema, policy version, trading date and Taipei timestamp', () => {
  const meta = createDocumentMeta({
    kind: 'desk-report',
    tradingDate: '2026-12-07',
    generatedAt: new Date('2026-12-07T13:35:00Z'),
    inputDates: { prices: '2026-12-07', margin: null },
  });
  assert.deepEqual(meta, {
    schemaVersion: DESK_SCHEMA_VERSION,
    kind: 'desk-report',
    policyVersion: DESK_POLICY_VERSION,
    tradingDate: '2026-12-07',
    generatedAt: '2026-12-07T21:35:00+08:00',
    inputDates: { prices: '2026-12-07', margin: null },
  });
  assert.throws(() => createDocumentMeta({ kind: 'x', tradingDate: '2026-02-30' }));
});
