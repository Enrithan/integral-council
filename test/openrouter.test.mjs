import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, parseResponse, makeAsk, isOpenRouter, MODELS_ENDPOINT } from '../lib/providers.mjs';
import { DEFAULT_REGISTRY } from '../lib/config.mjs';
import { ENV_VAR_BY_TRANSPORT, builtinMembers } from '../lib/members.mjs';
import { assignLenses } from '../lib/lenses.mjs';

test('or- prefixed members route through OpenRouter', () => {
  assert.equal(isOpenRouter('or-claude'), true);
  assert.equal(isOpenRouter('claude'), false);
});

test('an or- member posts the OpenAI wire format to openrouter.ai', () => {
  const { url, init } = buildRequest('or-claude', {
    model: 'anthropic/claude-sonnet-4.5', system: 'SYS', prompt: 'Q',
    apiKey: 'SECRET', maxTokens: 900,
  });
  assert.match(url, /openrouter\.ai\/api\/v1\/chat\/completions$/);
  assert.equal(init.headers.Authorization, 'Bearer SECRET');
  const body = JSON.parse(init.body);
  assert.equal(body.model, 'anthropic/claude-sonnet-4.5');
  assert.equal(body.max_tokens, 900);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'Q' },
  ]);
});

test('an or- member parses the OpenAI response shape', () => {
  assert.deepEqual(
    parseResponse('or-gemini', {
      choices: [{ message: { content: 'ANSWER' } }],
      usage: { prompt_tokens: 7, completion_tokens: 9 },
    }),
    { text: 'ANSWER', usage: { inputTokens: 7, outputTokens: 9 } });
});

test('every or- member shares the one OpenRouter key', () => {
  const members = builtinMembers();
  for (const m of ['or-claude', 'or-gpt', 'or-gemini', 'or-grok']) {
    assert.equal(members[m].transport, 'openrouter');
  }
  assert.equal(ENV_VAR_BY_TRANSPORT.openrouter, 'OPENROUTER_API_KEY');
});

test('every or- member has a distinct model and a price entry', () => {
  const members = ['or-claude', 'or-gpt', 'or-gemini', 'or-grok'];
  const models = members.map((m) => DEFAULT_REGISTRY.models[m]);
  assert.equal(new Set(models).size, models.length, 'models must be distinct vendors');
  for (const model of models) {
    assert.ok(DEFAULT_REGISTRY.prices[model], `${model} needs a price`);
  }
});

test('or- members carry the same lenses as their direct counterparts', () => {
  assert.deepEqual(assignLenses(['or-claude', 'or-gpt', 'or-gemini'], {}), {
    'or-claude': 'first-principles',
    'or-gpt': 'contrarian',
    'or-gemini': 'executor',
  });
});

test('or- members expose a models endpoint for --doctor', () => {
  const { url, init } = MODELS_ENDPOINT.openrouter('SECRET');
  assert.match(url, /openrouter\.ai\/api\/v1\/models$/);
  assert.equal(init.headers.Authorization, 'Bearer SECRET');
});

test('an or- member never leaks its key in an error', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => 'bad key SECRET' });
  const ask = makeAsk('or-gpt', 'SECRET', { fetchImpl, model: 'openai/gpt-5.1', retryDelayMs: 0 });
  const r = await ask({ prompt: 'P' });
  assert.match(r.error, /401/);
  assert.ok(!r.error.includes('SECRET'));
});
