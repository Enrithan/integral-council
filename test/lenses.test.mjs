import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LENSES, DEFAULT_LENS_BY_MEMBER, parseLensMap, assignLenses, UnknownLensError }
  from '../lib/lenses.mjs';

test('every lens has a label and a non-trivial system prompt', () => {
  const stances = ['first-principles', 'contrarian', 'executor', 'expansionist', 'outsider'];
  const board = ['cfo', 'cto', 'cmo', 'coo', 'counsel'];
  assert.deepEqual(Object.keys(LENSES).sort(), [...stances, ...board].sort());
  for (const k of Object.keys(LENSES)) {
    assert.ok(LENSES[k].label.length > 0, `${k} needs a label`);
    assert.ok(LENSES[k].system.length > 80, `${k} system prompt too short to steer a model`);
  }
});

test('a board role owns one function and is told to stay in it', () => {
  // A CFO that also opines on positioning is just another generalist, and the
  // point of a board is that each seat answers for something different.
  for (const role of ['cfo', 'cto', 'cmo', 'coo', 'counsel']) {
    assert.match(LENSES[role].system, /Answer only for/,
      `${role} must be scoped to its own function`);
  }
  assert.match(LENSES.cfo.system, /margin|cash|unit economics/i);
  assert.match(LENSES.cto.system, /feasibilit|maintain|debt/i);
  assert.match(LENSES.cmo.system, /demand|customer|positioning/i);
  assert.match(LENSES.coo.system, /capacity|deliver|process/i);
  assert.match(LENSES.counsel.system, /liabilit|contract|regulat/i);
});

test('board roles still argue their corner rather than summarizing both sides', () => {
  for (const role of ['cfo', 'cto', 'cmo', 'coo', 'counsel']) {
    assert.match(LENSES[role].system, /Do not hedge toward balance/, `${role} must commit`);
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
