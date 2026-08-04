import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stage1 } from '../lib/stages.mjs';
import { LENSES } from '../lib/lenses.mjs';

const ok = (text) => async () => ({ text, error: null, latencyMs: 5,
  usage: { inputTokens: 1, outputTokens: 1 } });

test('each member is asked once and answers are collected in member order', async () => {
  const opinions = await stage1({
    question: 'Q',
    members: ['claude', 'gpt'],
    lensByMember: { claude: 'first-principles', gpt: 'contrarian' },
    askByMember: { claude: ok('A'), gpt: ok('B') },
  });
  assert.deepEqual(opinions.map((o) => [o.member, o.text]), [['claude', 'A'], ['gpt', 'B']]);
});

test('the lens system prompt is passed to the model', async () => {
  let seen = null;
  const spy = async ({ system }) => { seen = system; return (await ok('X')()); };
  await stage1({
    question: 'Q', members: ['gpt'], lensByMember: { gpt: 'contrarian' },
    askByMember: { gpt: spy },
  });
  assert.equal(seen, LENSES.contrarian.system);
});

test('a null lens sends no system prompt', async () => {
  let seen = 'unset';
  const spy = async ({ system }) => { seen = system; return (await ok('X')()); };
  await stage1({
    question: 'Q', members: ['gpt'], lensByMember: { gpt: null }, askByMember: { gpt: spy },
  });
  assert.equal(seen, '');
});

test('the question and a word budget reach the prompt', async () => {
  let seen = null;
  const spy = async ({ prompt }) => { seen = prompt; return (await ok('X')()); };
  await stage1({
    question: 'Should we ship on Friday?', members: ['gpt'],
    lensByMember: { gpt: null }, askByMember: { gpt: spy }, maxWords: 250,
  });
  assert.match(seen, /Should we ship on Friday\?/);
  assert.match(seen, /250/);
});

test('one member failing does not prevent the others from answering', async () => {
  const opinions = await stage1({
    question: 'Q',
    members: ['claude', 'gpt'],
    lensByMember: { claude: null, gpt: null },
    askByMember: {
      claude: async () => ({ text: null, error: 'HTTP 500', latencyMs: 1, usage: {} }),
      gpt: ok('B'),
    },
  });
  assert.equal(opinions[0].error, 'HTTP 500');
  assert.equal(opinions[0].text, null);
  assert.equal(opinions[1].text, 'B');
});

test('members are asked concurrently, not one after another', async () => {
  const slow = (ms, text) => async () => {
    await new Promise((r) => setTimeout(r, ms));
    return { text, error: null, latencyMs: ms, usage: {} };
  };
  const started = Date.now();
  await stage1({
    question: 'Q', members: ['a', 'b', 'c'],
    lensByMember: { a: null, b: null, c: null },
    askByMember: { a: slow(60, '1'), b: slow(60, '2'), c: slow(60, '3') },
  });
  assert.ok(Date.now() - started < 150, 'three 60ms calls in parallel must not take 180ms');
});
