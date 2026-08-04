import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectCost, estimateTokens, renderTerminal } from '../lib/render.mjs';
import { parseArgs, run } from '../bin/council.mjs';

const registry = {
  models: { a: 'm1', b: 'm2', chair: 'm1' },
  prices: { m1: { inPerM: 3, outPerM: 15 }, m2: { inPerM: 0, outPerM: 0 } },
};

test('estimateTokens grows with the text', () => {
  assert.ok(estimateTokens('x'.repeat(400)) >= 100);
  assert.equal(estimateTokens(''), 0);
});

test('projectCost counts every member plus the chairman', () => {
  const one = projectCost({
    members: ['a'], chairman: null, question: 'Q', maxTokens: 1000, registry });
  const withChair = projectCost({
    members: ['a'], chairman: 'chair', question: 'Q', maxTokens: 1000, registry });
  assert.ok(withChair > one, 'the chairman is a real call and must be priced');
});

test('projectCost charges nothing for zero-priced members', () => {
  const cost = projectCost({
    members: ['b'], chairman: null, question: 'Q', maxTokens: 100000, registry });
  assert.equal(cost, 0, 'subscription members must not consume a budget');
});

test('projectCost rises with the output budget and with --review', () => {
  const base = { members: ['a'], chairman: null, question: 'Q', registry };
  assert.ok(projectCost({ ...base, maxTokens: 4000 })
          > projectCost({ ...base, maxTokens: 1000 }));
  assert.ok(projectCost({ ...base, maxTokens: 1000, review: true })
          > projectCost({ ...base, maxTokens: 1000 }));
});

test('an unknown model is priced at zero rather than NaN', () => {
  const cost = projectCost({
    members: ['ghost'], chairman: null, question: 'Q', maxTokens: 1000, registry });
  assert.equal(cost, 0);
});

test('--max-cost refuses to run, and spends nothing doing so', async () => {
  let asked = 0;
  const askFactory = () => async () => { asked += 1; return { text: 'x', error: null }; };
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'claude', '--chairman', 'none', '--max-cost', '0.0001']),
    { env: { ANTHROPIC_API_KEY: 'k' }, askFactory, writeTranscript: async () => '/tmp/x.md' });

  assert.equal(exitCode, 2);
  assert.match(text, /Refusing to run/);
  assert.match(text, /max-cost/);
  assert.equal(asked, 0, 'a cap that spends before refusing is not a cap');
});

test('a run inside the cap proceeds', async () => {
  const askFactory = (m) => async () => ({ text: `${m} says`, error: null,
    usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 });
  const { exitCode } = await run(
    parseArgs(['Q', '--members', 'claude', '--chairman', 'none', '--max-cost', '100']),
    { env: { ANTHROPIC_API_KEY: 'k' }, askFactory, writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 0);
});

test('--warn-cost warns but still runs', async () => {
  const askFactory = (m) => async () => ({ text: `${m} says`, error: null,
    usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 });
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'claude', '--chairman', 'none', '--warn-cost', '0.0001']),
    { env: { ANTHROPIC_API_KEY: 'k' }, askFactory, writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 0, 'a soft threshold must not block');
  assert.match(text, /warn-cost/);
});

test('a dry run is never blocked by a budget, because it spends nothing', async () => {
  const { exitCode } = await run(
    parseArgs(['Q', '--dry-run', '--members', 'claude', '--chairman', 'none',
      '--max-cost', '0']),
    { writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 0);
});

test('parseArgs reads the budget and token flags', () => {
  const o = parseArgs(['Q', '--max-cost', '0.05', '--warn-cost', '0.02', '--max-tokens', '900']);
  assert.equal(o.maxCost, 0.05);
  assert.equal(o.warnCost, 0.02);
  assert.equal(o.maxTokens, 900);
});

test('the default output budget leaves room for hidden reasoning tokens', () => {
  // Gemini 3.x counts thinking against the output budget, so the old 1200
  // truncated answers mid-sentence before they reached a conclusion.
  assert.ok(parseArgs(['Q']).maxTokens >= 4000);
});

test('notices are printed above the report', () => {
  const out = renderTerminal({
    members: ['a'], lensByMember: { a: null }, calls: 1, elapsedMs: 1, cost: 0,
    report: null, opinions: [], notices: ['! budget notice here'],
  });
  assert.match(out, /budget notice here/);
});
