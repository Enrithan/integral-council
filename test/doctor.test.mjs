import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doctor, renderDoctor } from '../lib/doctor.mjs';

const members = {
  claude: { transport: 'anthropic', model: 'c' },
  'or-a': { transport: 'openrouter', model: 'x/a' },
  'or-b': { transport: 'openrouter', model: 'x/b' },
  'agy-claude': { transport: 'agy', model: 'claude-sonnet-4-6' },
};
const allKeys = () => 'SECRET';

test('one probe per transport, not one per member', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({ data: [{ id: 'm1' }] }) };
  };
  const { results } = await doctor({ members, keyFor: allKeys, fetchImpl });

  const openrouter = results.find((r) => r.transport === 'openrouter');
  assert.deepEqual(openrouter.members, ['or-a', 'or-b'], 'both members reported');
  assert.equal(urls.filter((u) => u.includes('openrouter')).length, 1,
    'two OpenRouter members must cost one request, not two identical ones');
});

test('a member from members.json is checked like any other', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
  const { results } = await doctor({
    members: { 'my-llama': { transport: 'openrouter', model: 'meta/llama-4' } },
    keyFor: allKeys, fetchImpl,
  });
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].members, ['my-llama']);
  assert.equal(results[0].ok, true);
});

test('the keyless local transport passes without a network call', async () => {
  const fetchImpl = async () => { throw new Error('agy must not be probed over HTTP'); };
  const { results } = await doctor({
    members: { 'agy-claude': { transport: 'agy', model: 'm' } },
    keyFor: () => null, fetchImpl,
  });
  assert.equal(results[0].ok, true);
  assert.match(results[0].note, /no API key/i);
});

test('a transport with no key fails, naming the variable to set', async () => {
  const fetchImpl = async () => { throw new Error('must not be called without a key'); };
  const { results } = await doctor({
    members: { claude: { transport: 'anthropic', model: 'c' } },
    keyFor: () => null, fetchImpl,
  });
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /ANTHROPIC_API_KEY/);
});

test('a rejected key is reported without leaking it', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => 'bad key SECRET' });
  const { results } = await doctor({
    members: { claude: { transport: 'anthropic', model: 'c' } }, keyFor: allKeys, fetchImpl });
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /401/);
  assert.ok(!results[0].error.includes('SECRET'));
});

test('gemini model names are stripped of their models/ prefix', async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200, json: async () => ({ models: [{ name: 'models/gem-x' }] }) });
  const { results } = await doctor({
    members: { gemini: { transport: 'gemini', model: 'g' } }, keyFor: allKeys, fetchImpl });
  assert.deepEqual(results[0].models, ['gem-x']);
});

test('the report names each transport and the members it carries', () => {
  const out = renderDoctor([
    { transport: 'openrouter', members: ['or-a', 'or-b'], ok: true, models: ['m1'], error: null },
    { transport: 'anthropic', members: ['claude'], ok: false, models: [], error: 'no key' },
  ]);
  assert.match(out, /openrouter/);
  assert.match(out, /or-a, or-b/);
  assert.match(out, /FAIL/);
  assert.match(out, /claude/);
});
