import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, parseResponse, makeAsk, parseModelList } from '../lib/providers.mjs';

const base = { model: 'm1', system: 'SYS', prompt: 'Q', apiKey: 'SECRET', maxTokens: 900 };

test('anthropic request uses x-api-key, a version header and required max_tokens', () => {
  const { url, init } = buildRequest('claude', base);
  assert.match(url, /api\.anthropic\.com\/v1\/messages$/);
  assert.equal(init.headers['x-api-key'], 'SECRET');
  assert.ok(init.headers['anthropic-version']);
  const body = JSON.parse(init.body);
  assert.equal(body.max_tokens, 900);
  assert.equal(body.system, 'SYS');
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Q' }]);
});

test('openai request uses a bearer token and a system message', () => {
  const { url, init } = buildRequest('gpt', base);
  assert.match(url, /api\.openai\.com\/v1\/chat\/completions$/);
  assert.equal(init.headers.Authorization, 'Bearer SECRET');
  const body = JSON.parse(init.body);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'Q' },
  ]);
});

test('gemini request carries the key in the query and system_instruction in the body', () => {
  const { url, init } = buildRequest('gemini', base);
  assert.match(url, /generativelanguage\.googleapis\.com/);
  assert.match(url, /key=SECRET/);
  const body = JSON.parse(init.body);
  assert.equal(body.system_instruction.parts[0].text, 'SYS');
  assert.equal(body.contents[0].parts[0].text, 'Q');
});

test('each provider response shape parses to text plus usage', () => {
  assert.deepEqual(
    parseResponse('claude', {
      content: [{ text: 'A' }],
      usage: { input_tokens: 10, output_tokens: 3 },
    }),
    { text: 'A', usage: { inputTokens: 10, outputTokens: 3 } });

  assert.deepEqual(
    parseResponse('gpt', {
      choices: [{ message: { content: 'B' } }],
      usage: { prompt_tokens: 11, completion_tokens: 4 },
    }),
    { text: 'B', usage: { inputTokens: 11, outputTokens: 4 } });

  assert.deepEqual(
    parseResponse('gemini', {
      candidates: [{ content: { parts: [{ text: 'C' }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 },
    }),
    { text: 'C', usage: { inputTokens: 12, outputTokens: 5 } });
});

test('gemini multi-part responses are concatenated', () => {
  const r = parseResponse('gemini', {
    candidates: [{ content: { parts: [{ text: 'one ' }, { text: 'two' }] } }],
    usageMetadata: {},
  });
  assert.equal(r.text, 'one two');
});

test('ask returns text on success', async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ content: [{ text: 'hello' }], usage: { input_tokens: 1, output_tokens: 2 } }),
  });
  const ask = makeAsk('claude', 'SECRET', { fetchImpl, model: 'm1' });
  const r = await ask({ system: 'S', prompt: 'P' });
  assert.equal(r.text, 'hello');
  assert.equal(r.error, null);
  assert.equal(r.usage.outputTokens, 2);
});

test('ask retries once on 429 then succeeds', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 429, text: async () => 'slow down' };
    return { ok: true, status: 200, json: async () => ({ content: [{ text: 'ok' }], usage: {} }) };
  };
  const ask = makeAsk('claude', 'SECRET', { fetchImpl, model: 'm1', retryDelayMs: 0 });
  const r = await ask({ prompt: 'P' });
  assert.equal(calls, 2);
  assert.equal(r.text, 'ok');
});

test('ask does not retry a 400 and never leaks the key', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: false, status: 400, text: async () => 'bad request for SECRET' };
  };
  const ask = makeAsk('claude', 'SECRET', { fetchImpl, model: 'm1', retryDelayMs: 0 });
  const r = await ask({ prompt: 'P' });
  assert.equal(calls, 1);
  assert.match(r.error, /400/);
  assert.ok(!r.error.includes('SECRET'), 'error must not contain the API key');
});

test('ask reports a thrown network error rather than rejecting', async () => {
  const fetchImpl = async () => { throw new Error('ENOTFOUND'); };
  const ask = makeAsk('gpt', 'SECRET', { fetchImpl, model: 'm1', retryDelayMs: 0 });
  const r = await ask({ prompt: 'P' });
  assert.equal(r.text, null);
  assert.match(r.error, /ENOTFOUND/);
});

test('parseModelList extracts ids from each provider shape', () => {
  assert.deepEqual(parseModelList('claude', { data: [{ id: 'a' }, { id: 'b' }] }), ['a', 'b']);
  assert.deepEqual(parseModelList('gpt', { data: [{ id: 'c' }] }), ['c']);
  assert.deepEqual(parseModelList('gemini', { models: [{ name: 'models/d' }] }), ['d']);
});
