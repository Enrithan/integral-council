import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReport, deanonymize, stage3, REPORT_SECTIONS } from '../lib/stages.mjs';

const GOOD = `## Where they agree
Everyone likes tests.

## Where they conflict
Response A wants speed, Response B wants safety.

## Blind spots caught
Response B noted the migration cost.

## Recommendation
Ship behind a flag.

## Do this first
Add the feature flag.`;

test('the five report sections are declared in order', () => {
  assert.deepEqual(REPORT_SECTIONS.map((s) => s.key),
    ['agree', 'conflict', 'blindSpots', 'recommendation', 'first']);
});

test('a well-formed report parses into all five sections', () => {
  const { ok, sections } = parseReport(GOOD);
  assert.equal(ok, true);
  assert.match(sections.agree, /likes tests/);
  assert.match(sections.conflict, /speed/);
  assert.match(sections.blindSpots, /migration cost/);
  assert.match(sections.recommendation, /feature flag|behind a flag/);
  assert.equal(sections.first, 'Add the feature flag.');
});

test('heading matching ignores case and extra hashes', () => {
  const { ok, sections } = parseReport('### WHERE THEY CONFLICT\nx\n### do this first\ny');
  assert.equal(ok, false, 'missing sections means not fully ok');
  assert.equal(sections.conflict, 'x');
  assert.equal(sections.first, 'y');
});

test('an unstructured response is reported as not ok but preserved', () => {
  const { ok, sections, raw } = parseReport('Just some prose with no headings.');
  assert.equal(ok, false);
  assert.equal(sections.recommendation, null);
  assert.match(raw, /Just some prose/);
});

test('deanonymize replaces labels with member and lens', () => {
  const out = deanonymize('Response A disagrees with Response B.',
    { 'Response A': 'claude', 'Response B': 'gpt' },
    { claude: 'first-principles', gpt: 'contrarian' });
  assert.match(out, /claude \(first-principles\)/);
  assert.match(out, /gpt \(contrarian\)/);
  assert.ok(!out.includes('Response A'));
});

test('deanonymize recovers attribution when the chairman shortens the label', () => {
  // Observed live: grok-4.5 wrote "**A**" and "**B**" instead of "Response A",
  // which left the whole report unattributed.
  const out = deanonymize('- **A** says ship. **B** disagrees.',
    { 'Response A': 'or-gpt', 'Response B': 'or-gemini' },
    { 'or-gpt': 'contrarian', 'or-gemini': 'executor' });
  assert.match(out, /or-gpt \(contrarian\)/);
  assert.match(out, /or-gemini \(executor\)/);
});

test('deanonymize leaves ordinary prose containing a lone capital alone', () => {
  const out = deanonymize('Plan A is fine and B testing helps.',
    { 'Response C': 'gemini' }, { gemini: 'executor' });
  assert.equal(out, 'Plan A is fine and B testing helps.');
});

test('deanonymize omits the lens when a member ran unstyled', () => {
  const out = deanonymize('Response A wins.', { 'Response A': 'gpt' }, { gpt: null });
  assert.match(out, /\bgpt\b/);
  assert.ok(!out.includes('('));
});

test('stage3 asks the chairman with anonymized answers and returns a parsed report', async () => {
  let seen = '';
  const chairmanAsk = async ({ prompt }) => {
    seen = prompt;
    return { text: GOOD, error: null, usage: { inputTokens: 5, outputTokens: 6 }, latencyMs: 2 };
  };
  const { report, error } = await stage3({
    question: 'Q',
    opinions: [
      { member: 'claude', text: 'fast', error: null },
      { member: 'gpt', text: 'safe', error: null },
    ],
    chairmanAsk,
    lensByMember: { claude: 'first-principles', gpt: 'contrarian' },
  });
  assert.equal(error, null);
  assert.ok(!/claude|gpt/i.test(seen), 'chairman must not see identities');
  assert.match(report.sections.first, /feature flag/);
});

test('stage3 surfaces a chairman failure without throwing', async () => {
  const chairmanAsk = async () => ({ text: null, error: 'HTTP 500', usage: {}, latencyMs: 1 });
  const { report, error } = await stage3({
    question: 'Q',
    opinions: [{ member: 'claude', text: 'x', error: null }],
    chairmanAsk,
    lensByMember: { claude: null },
  });
  assert.equal(error, 'HTTP 500');
  assert.equal(report, null);
});
