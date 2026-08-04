import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymize, parseRanking, bordaCount, stage2 } from '../lib/stages.mjs';

const opinions = [
  { member: 'claude', text: 'A text', error: null, usage: {} },
  { member: 'gpt', text: 'B text', error: null, usage: {} },
  { member: 'gemini', text: 'C text', error: null, usage: {} },
];

test('anonymize labels sequentially and maps back to members', () => {
  const { labelled, labelToMember } = anonymize(opinions);
  assert.deepEqual(labelled.map((l) => l.label), ['Response A', 'Response B', 'Response C']);
  assert.equal(labelToMember['Response A'], 'claude');
  assert.equal(labelToMember['Response C'], 'gemini');
});

test('anonymize excludes members that failed', () => {
  const { labelled } = anonymize([
    { member: 'claude', text: null, error: 'HTTP 500' },
    { member: 'gpt', text: 'B', error: null },
  ]);
  assert.deepEqual(labelled.map((l) => l.text), ['B']);
});

test('anonymized text never names the member', () => {
  const { labelled } = anonymize(opinions);
  const blob = JSON.stringify(labelled);
  for (const m of ['claude', 'gpt', 'gemini']) assert.ok(!blob.includes(m));
});

test('parseRanking reads a numbered FINAL RANKING block', () => {
  const text = 'Thoughts here.\n\nFINAL RANKING:\n1. Response C\n2. Response A\n3. Response B';
  assert.deepEqual(parseRanking(text), ['Response C', 'Response A', 'Response B']);
});

test('parseRanking handles an unnumbered list', () => {
  const text = 'FINAL RANKING:\nResponse B\nResponse A';
  assert.deepEqual(parseRanking(text), ['Response B', 'Response A']);
});

test('parseRanking falls back to any labels in order when the header is missing', () => {
  assert.deepEqual(parseRanking('I prefer Response B over Response A.'),
    ['Response B', 'Response A']);
});

test('parseRanking deduplicates repeated labels', () => {
  assert.deepEqual(parseRanking('Response A is best. Response A wins over Response B.'),
    ['Response A', 'Response B']);
});

test('parseRanking returns empty for unusable text', () => {
  assert.deepEqual(parseRanking('I decline to rank.'), []);
});

test('bordaCount ranks by points and reports average position', () => {
  const labels = ['Response A', 'Response B'];
  const agg = bordaCount([
    ['Response A', 'Response B'],
    ['Response A', 'Response B'],
  ], labels);
  assert.equal(agg[0].label, 'Response A');
  assert.equal(agg[0].avgRank, 1);
  assert.ok(agg[0].points > agg[1].points);
});

test('bordaCount ignores labels missing from a partial ranking', () => {
  const agg = bordaCount([['Response A']], ['Response A', 'Response B']);
  const b = agg.find((x) => x.label === 'Response B');
  assert.equal(b.points, 0);
  assert.equal(b.avgRank, null);
});

test('bordaCount returns every label even with no rankings at all', () => {
  const agg = bordaCount([], ['Response A', 'Response B']);
  assert.equal(agg.length, 2);
});

test('stage2 asks every surviving member and aggregates', async () => {
  const ask = async () => ({ text: 'FINAL RANKING:\n1. Response B\n2. Response A',
    error: null, usage: {}, latencyMs: 1 });
  const { reviews, aggregate, labelToMember } = await stage2({
    question: 'Q',
    opinions: opinions.slice(0, 2),
    askByMember: { claude: ask, gpt: ask },
  });
  assert.equal(reviews.length, 2);
  assert.equal(aggregate[0].label, 'Response B');
  assert.equal(labelToMember['Response B'], 'gpt');
});

test('stage2 never shows a member its own identity', async () => {
  let seenPrompt = '';
  const ask = async ({ prompt }) => {
    seenPrompt = prompt;
    return { text: 'FINAL RANKING:\n1. Response A', error: null, usage: {}, latencyMs: 1 };
  };
  await stage2({ question: 'Q', opinions: opinions.slice(0, 2), askByMember: { claude: ask, gpt: ask } });
  assert.ok(!/claude|gpt|gemini/i.test(seenPrompt));
});

test('a ranking written as bare letters is still counted', () => {
  // Observed live: gpt-oss-120b wrote "**FINAL RANKING:**\nA\nB\nC", and the
  // strict parser dropped its entire ballot from the Borda count.
  assert.deepEqual(parseRanking('**FINAL RANKING:**\nA  \nB  \nC'),
    ['Response A', 'Response B', 'Response C']);
});

test('bare-letter rankings survive numbering and bolding', () => {
  assert.deepEqual(parseRanking('FINAL RANKING:\n1. **C**\n2. A\n3. B.'),
    ['Response C', 'Response A', 'Response B']);
});

test('prose after the header does not become a phantom vote', () => {
  assert.deepEqual(parseRanking('FINAL RANKING:\nResponse B\nResponse A\nA clear winner emerges.'),
    ['Response B', 'Response A']);
});

test('a lone capital with no ranking header is not read as a vote', () => {
  assert.deepEqual(parseRanking('Option A looks strong.\nB is weaker.'), []);
});
