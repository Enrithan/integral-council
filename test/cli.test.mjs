import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

test('--context reaches every member, so nobody reasons on less than the others', async () => {
  const seen = {};
  const askFactory = (m) => async ({ prompt }) => {
    seen[m] = prompt;
    return { text: `${m} spoke`, error: null,
             usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 };
  };
  const file = path.join(os.tmpdir(), `council-ctx-${Date.now()}.md`);
  await fs.writeFile(file, 'THE PROJECT SHIPS ON FRIDAY.', 'utf8');
  try {
    const { exitCode, text } = await run(
      parseArgs(['Should we cut scope?', '--members', 'claude,gpt',
        '--chairman', 'claude', '--context', file]),
      { env: { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k' }, askFactory,
        writeTranscript: async () => '/tmp/x.md' });

    assert.equal(exitCode, 0);
    for (const m of ['claude', 'gpt']) {
      assert.match(seen[m], /SHIPS ON FRIDAY/, `${m} must receive the background`);
      assert.match(seen[m], /Should we cut scope/, `${m} must still receive the question`);
    }
    assert.match(text, /context:/, 'the run reports what background it loaded');
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('the chairman sees the same background as the members, never more', async () => {
  let chairmanPrompt = '';
  const askFactory = () => async ({ prompt }) => {
    if (/You are the chairman/.test(prompt)) chairmanPrompt = prompt;
    return { text: 'said', error: null, usage: {}, latencyMs: 1 };
  };
  const file = path.join(os.tmpdir(), `council-ctx2-${Date.now()}.md`);
  await fs.writeFile(file, 'BUDGET IS FIXED.', 'utf8');
  try {
    await run(parseArgs(['Q', '--members', 'claude', '--context', file]),
      { env: { ANTHROPIC_API_KEY: 'k' }, askFactory, writeTranscript: async () => '/tmp/x.md' });
    assert.match(chairmanPrompt, /BUDGET IS FIXED/);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('an unreadable --context file stops the run instead of asking on less', async () => {
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'claude', '--chairman', 'none',
      '--context', path.join(os.tmpdir(), 'definitely-not-here.md')]),
    { env: { ANTHROPIC_API_KEY: 'k' },
      askFactory: () => async () => ({ text: 'x', error: null, usage: {}, latencyMs: 1 }),
      writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 2);
  assert.match(text, /Cannot read --context/);
});

test('context counts toward the budget, so a huge file cannot slip past a cap', async () => {
  const file = path.join(os.tmpdir(), `council-ctx3-${Date.now()}.md`);
  await fs.writeFile(file, 'x'.repeat(400000), 'utf8');
  try {
    const { exitCode, text } = await run(
      parseArgs(['Q', '--members', 'or-claude', '--chairman', 'none',
        '--context', file, '--max-cost', '0.05']),
      { env: { OPENROUTER_API_KEY: 'k' }, writeTranscript: async () => '/tmp/x.md' });
    assert.equal(exitCode, 2);
    assert.match(text, /Refusing to run/);
  } finally {
    await fs.rm(file, { force: true });
  }
});

test('a standing brief reaches every member without being passed each run', async () => {
  const seen = {};
  const askFactory = (m) => async ({ prompt }) => {
    seen[m] = prompt;
    return { text: `${m} spoke`, error: null, usage: {}, latencyMs: 1 };
  };
  const { exitCode, text } = await run(
    parseArgs(['Should we raise prices?', '--members', 'claude,gpt', '--chairman', 'none']),
    {
      env: { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k' },
      briefs: [{ label: 'global brief', body: 'WE SELL HANDMADE JEWELRY IN COLOMBIA.' }],
      askFactory, writeTranscript: async () => '/tmp/x.md',
    });
  assert.equal(exitCode, 0);
  for (const m of ['claude', 'gpt']) {
    assert.match(seen[m], /HANDMADE JEWELRY/, `${m} must already know the business`);
  }
  assert.match(text, /global brief/, 'a loaded brief must be announced, never silent');
});

test('--no-brief gives a clean-room answer', async () => {
  let seen = '';
  const askFactory = () => async ({ prompt }) => {
    seen = prompt;
    return { text: 'spoke', error: null, usage: {}, latencyMs: 1 };
  };
  await run(
    parseArgs(['Q', '--members', 'claude', '--chairman', 'none', '--no-brief']),
    {
      env: { ANTHROPIC_API_KEY: 'k' },
      briefs: [{ label: 'global brief', body: 'SECRET BACKGROUND' }],
      askFactory, writeTranscript: async () => '/tmp/x.md',
    });
  assert.ok(!seen.includes('SECRET BACKGROUND'));
});

test('briefs come before per-run context, broadest background first', async () => {
  let seen = '';
  const askFactory = () => async ({ prompt }) => {
    seen = prompt;
    return { text: 'spoke', error: null, usage: {}, latencyMs: 1 };
  };
  const file = path.join(os.tmpdir(), `council-order-${Date.now()}.md`);
  await fs.writeFile(file, 'NARROW DETAIL', 'utf8');
  try {
    await run(parseArgs(['Q', '--members', 'claude', '--chairman', 'none', '--context', file]),
      {
        env: { ANTHROPIC_API_KEY: 'k' },
        briefs: [{ label: 'global brief', body: 'BROAD BUSINESS' }],
        askFactory, writeTranscript: async () => '/tmp/x.md',
      });
    assert.ok(seen.indexOf('BROAD BUSINESS') < seen.indexOf('NARROW DETAIL'),
      'the standing brief frames the specific context, not the other way round');
  } finally {
    await fs.rm(file, { force: true });
  }
});
