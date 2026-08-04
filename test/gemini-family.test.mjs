import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGemini, buildRequest, MODELS_ENDPOINT } from '../lib/providers.mjs';
import { DEFAULT_REGISTRY } from '../lib/config.mjs';
import { ENV_VAR_BY_TRANSPORT, builtinMembers } from '../lib/members.mjs';
import { parseArgs, run } from '../bin/council.mjs';

test('the gemini family is recognised, and or-gemini is not part of it', () => {
  assert.equal(isGemini('gemini'), true);
  assert.equal(isGemini('gemini-flash'), true);
  assert.equal(isGemini('gemini-lite'), true);
  assert.equal(isGemini('or-gemini'), false, 'or-gemini goes through OpenRouter');
  assert.equal(isGemini('claude'), false);
});

test('every gemini member posts to the Google endpoint with its own model', () => {
  for (const member of ['gemini', 'gemini-flash', 'gemini-lite']) {
    const model = DEFAULT_REGISTRY.models[member];
    const { url } = buildRequest(member, { model, prompt: 'Q', apiKey: 'K' });
    assert.match(url, /generativelanguage\.googleapis\.com/);
    assert.ok(url.includes(model), `${member} must request ${model}`);
    assert.equal(builtinMembers()[member].transport, 'gemini');
    assert.equal(ENV_VAR_BY_TRANSPORT.gemini, 'GEMINI_API_KEY');
    assert.ok(DEFAULT_REGISTRY.prices[model], `${model} needs a price`);
    assert.ok(MODELS_ENDPOINT.gemini, 'the gemini transport needs a doctor endpoint');
  }
});

test('gemini model ids are the direct-API form, not OpenRouter slugs', () => {
  for (const member of ['gemini', 'gemini-flash', 'gemini-lite']) {
    assert.ok(!DEFAULT_REGISTRY.models[member].includes('/'),
      'a slash means an OpenRouter slug, which the direct API rejects');
  }
});

test('--chairman none skips synthesis and asks for no chairman key', async () => {
  const asked = [];
  const askFactory = (member) => async () => {
    asked.push(member);
    return { text: `${member} opinion`, error: null,
             usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 };
  };
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'gemini,gemini-flash', '--chairman', 'none']),
    { env: { GEMINI_API_KEY: 'k' }, askFactory, writeTranscript: async () => '/tmp/x.md' });

  assert.equal(exitCode, 0);
  assert.deepEqual(asked.sort(), ['gemini', 'gemini-flash'], 'no third chairman call');
  assert.match(text, /2 calls/);
  assert.match(text, /No chairman was run/);
  assert.match(text, /gemini opinion/, 'raw opinions must be shown to be synthesized by hand');
});

test('--chairman none needs no key beyond the members', async () => {
  // A "none" chairman must not be resolved as a member, or the run dies
  // demanding a NONE_API_KEY that cannot exist.
  const { exitCode } = await run(
    parseArgs(['Q', '--members', 'gemini', '--chairman', 'none']),
    {
      env: { GEMINI_API_KEY: 'k' },
      askFactory: () => async () => ({ text: 'x', error: null, usage: {}, latencyMs: 1 }),
      writeTranscript: async () => '/tmp/x.md',
    });
  assert.equal(exitCode, 0);
});
