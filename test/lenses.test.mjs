import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LENSES, DEFAULT_LENS_BY_MEMBER, parseLensMap, assignLenses, UnknownLensError }
  from '../lib/lenses.mjs';

test('every lens has a label and a non-trivial system prompt', () => {
  const keys = ['first-principles', 'contrarian', 'executor', 'expansionist', 'outsider'];
  assert.deepEqual(Object.keys(LENSES).sort(), [...keys].sort());
  for (const k of keys) {
    assert.ok(LENSES[k].label.length > 0, `${k} needs a label`);
    assert.ok(LENSES[k].system.length > 80, `${k} system prompt too short to steer a model`);
  }
});

test('default assignment gives each member its spec-mandated lens', () => {
  const got = assignLenses(['claude', 'gpt', 'gemini'], {});
  assert.deepEqual(got, {
    claude: 'first-principles',
    gpt: 'contrarian',
    gemini: 'executor',
  });
});

test('assignment covers only the members requested', () => {
  assert.deepEqual(assignLenses(['gpt'], {}), { gpt: 'contrarian' });
});

test('parseLensMap reads a comma-separated override', () => {
  assert.deepEqual(parseLensMap('claude=contrarian,gpt=executor'),
    { claude: 'contrarian', gpt: 'executor' });
});

test('override wins over the default, others keep defaults', () => {
  const got = assignLenses(['claude', 'gpt'], { lensOverride: { claude: 'outsider' } });
  assert.deepEqual(got, { claude: 'outsider', gpt: 'contrarian' });
});

test('noLens yields null for every member', () => {
  assert.deepEqual(assignLenses(['claude', 'gpt'], { noLens: true }),
    { claude: null, gpt: null });
});

test('unknown lens is rejected by name', () => {
  assert.throws(
    () => assignLenses(['claude'], { lensOverride: { claude: 'wizard' } }),
    (e) => e instanceof UnknownLensError && e.lensKey === 'wizard',
  );
});

test('a member with no default lens gets null rather than throwing', () => {
  assert.deepEqual(assignLenses(['mystery'], {}), { mystery: null });
});
