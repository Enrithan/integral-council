import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, run } from '../bin/council.mjs';

test('parseArgs takes the first positional as the question', () => {
  assert.equal(parseArgs(['Should we ship?']).question, 'Should we ship?');
});

test('parseArgs defaults to the three-member lensed council', () => {
  const o = parseArgs(['Q']);
  assert.deepEqual(o.members, ['claude', 'gpt', 'gemini']);
  assert.equal(o.review, false);
  assert.equal(o.chairman, 'claude');
  assert.equal(o.full, false);
});

test('parseArgs reads members, lens, flags and timeout', () => {
  const o = parseArgs(['Q', '--members', 'claude,gpt', '--lens', 'claude=executor',
    '--review', '--full', '--timeout', '5000']);
  assert.deepEqual(o.members, ['claude', 'gpt']);
  assert.deepEqual(o.lensOverride, { claude: 'executor' });
  assert.equal(o.review, true);
  assert.equal(o.full, true);
  assert.equal(o.timeoutMs, 5000);
});

test('parseArgs supports --no-lens and --dry-run', () => {
  const o = parseArgs(['Q', '--no-lens', '--dry-run']);
  assert.equal(o.noLens, true);
  assert.equal(o.dryRun, true);
});

test('dry run produces a full report and exits zero without touching the network', async () => {
  const fetchImpl = () => { throw new Error('network must not be used in a dry run'); };
  const { text, exitCode } = await run(parseArgs(['Should we rewrite it?', '--dry-run']),
    { fetchImpl, writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 0);
  assert.match(text, /COUNCIL/);
  assert.match(text, /Where they conflict/);
  assert.match(text, /Do this first/);
});

test('dry run with --review still succeeds', async () => {
  const { exitCode } = await run(parseArgs(['Q', '--dry-run', '--review']),
    { writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 0);
});

test('a missing key exits 2 naming the environment variable, not the key', async () => {
  const { text, exitCode } = await run(
    parseArgs(['Q', '--members', 'claude']),
    { env: {}, configText: '', writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 2);
  assert.match(text, /ANTHROPIC_API_KEY/);
});

test('all members failing exits 1', async () => {
  const failing = async () => ({ text: null, error: 'HTTP 500', usage: {}, latencyMs: 1 });
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'claude']),
    {
      env: { ANTHROPIC_API_KEY: 'k' },
      askFactory: () => failing,
      writeTranscript: async () => '/tmp/x.md',
    });
  assert.equal(exitCode, 1);
  assert.match(text, /HTTP 500/);
});

test('a chairman failure still exits 0 because the opinions have value', async () => {
  const askFactory = (member) => async ({ prompt }) => (
    /You are the chairman/.test(prompt)
      ? { text: null, error: 'HTTP 503', usage: {}, latencyMs: 1 }
      : { text: `${member} opinion`, error: null,
          usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 });
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'claude']),
    { env: { ANTHROPIC_API_KEY: 'k' }, askFactory, writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 0);
  assert.match(text, /claude opinion/);
});

test('no question exits 2 with usage', async () => {
  const { exitCode, text } = await run(parseArgs([]), {});
  assert.equal(exitCode, 2);
  assert.match(text, /usage/i);
});
