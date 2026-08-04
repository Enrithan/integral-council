import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost, renderTerminal, renderTranscript } from '../lib/render.mjs';

const prices = { m1: { inPerM: 2, outPerM: 10 } };

const report = {
  ok: true,
  sections: {
    agree: 'AGREED THING',
    conflict: 'CONFLICT THING',
    blindSpots: 'BLINDSPOT THING',
    recommendation: 'RECOMMEND THING',
    first: 'FIRST THING',
  },
  // `raw` is the chairman's full markdown, which in production contains every
  // section. The transcript prints `raw`, which is how it retains agreement.
  raw: [
    '## Where they agree', 'AGREED THING',
    '## Where they conflict', 'CONFLICT THING',
    '## Blind spots caught', 'BLINDSPOT THING',
    '## Recommendation', 'RECOMMEND THING',
    '## Do this first', 'FIRST THING',
  ].join('\n'),
};

const opinions = [
  { member: 'claude', lens: 'first-principles', text: 'OPINION ONE', error: null,
    usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 10 },
  { member: 'gpt', lens: 'contrarian', text: 'OPINION TWO', error: null,
    usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 12 },
];

const baseArgs = {
  members: ['claude', 'gpt'],
  lensByMember: { claude: 'first-principles', gpt: 'contrarian' },
  calls: 3, elapsedMs: 14200, cost: 0.031, report, opinions,
};

test('estimateCost prices input and output separately', () => {
  const cost = estimateCost(
    [{ model: 'm1', usage: { inputTokens: 1_000_000, outputTokens: 100_000 } }], prices);
  assert.equal(Math.round(cost * 100) / 100, 3);
});

test('estimateCost treats an unpriced model as zero rather than NaN', () => {
  const cost = estimateCost([{ model: 'unknown', usage: { inputTokens: 10, outputTokens: 10 } }], prices);
  assert.equal(cost, 0);
});

test('default output omits the agreement section', () => {
  const out = renderTerminal(baseArgs);
  assert.ok(!out.includes('AGREED THING'), 'agreement belongs in the transcript only');
  assert.ok(out.includes('CONFLICT THING'));
  assert.ok(out.includes('FIRST THING'));
});

test('default output omits raw opinions', () => {
  const out = renderTerminal(baseArgs);
  assert.ok(!out.includes('OPINION ONE'));
});

test('full output includes agreement and every raw opinion', () => {
  const out = renderTerminal({ ...baseArgs, full: true });
  assert.ok(out.includes('AGREED THING'));
  assert.ok(out.includes('OPINION ONE'));
  assert.ok(out.includes('OPINION TWO'));
});

test('the header names each member with its lens, plus calls, time and cost', () => {
  const out = renderTerminal(baseArgs);
  assert.match(out, /claude\/first-principles/);
  assert.match(out, /gpt\/contrarian/);
  assert.match(out, /3 calls/);
  assert.match(out, /14\.2s/);
  assert.match(out, /\$0\.031/);
});

test('a failed member is reported inline', () => {
  const out = renderTerminal({
    ...baseArgs,
    opinions: [...opinions, { member: 'gemini', lens: 'executor', text: null,
      error: 'HTTP 500', usage: {}, latencyMs: 1 }],
  });
  assert.match(out, /gemini/);
  assert.match(out, /HTTP 500/);
});

test('a missing report falls back to printing the opinions', () => {
  const out = renderTerminal({ ...baseArgs, report: null });
  assert.match(out, /chairman/i);
  assert.ok(out.includes('OPINION ONE'), 'opinions still have value without synthesis');
});

test('an unstructured report prints its raw text rather than empty sections', () => {
  const out = renderTerminal({
    ...baseArgs,
    report: { ok: false, sections: { agree: null, conflict: null, blindSpots: null,
      recommendation: null, first: null }, raw: 'UNPARSED BODY' },
  });
  assert.ok(out.includes('UNPARSED BODY'));
});

test('the transcript retains everything including agreement and raw opinions', () => {
  const out = renderTranscript({
    question: 'THE QUESTION', opinions, reviews: [], aggregate: [], report,
    meta: { calls: 3, elapsedMs: 14200, cost: 0.031, models: { claude: 'm1' } },
  });
  assert.ok(out.includes('THE QUESTION'));
  assert.ok(out.includes('OPINION ONE'));
  assert.ok(out.includes('AGREED THING'));
});
