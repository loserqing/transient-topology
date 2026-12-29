import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCases } from '../scripts/compare-structure-models.mjs';
import { FAMILIES } from '../src/generation/index.js';

test('offline model comparison includes every catalog variant exactly once', async () => {
  const { cases } = await buildCases();
  const expected = FAMILIES.flatMap(({ id, variants }) => variants.map(variant => id + '/' + variant));
  assert.deepEqual(cases.map(item => item.design).sort(), expected.sort());
});
