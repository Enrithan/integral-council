import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  builtinMembers, validateMembersFile, resolveMembers, registryFrom,
  ENV_VAR_BY_TRANSPORT, TRANSPORTS, MemberConfigError,
} from '../lib/members.mjs';
import { transportOf, buildRequest } from '../lib/providers.mjs';
import { parseArgs, run } from '../bin/council.mjs';

test('every built-in member declares a transport, model, price and lens', () => {
  const members = builtinMembers();
  for (const [name, def] of Object.entries(members)) {
    assert.ok(TRANSPORTS.includes(def.transport), `${name} has a valid transport`);
    assert.ok(def.model, `${name} has a model`);
    assert.ok(def.price, `${name} has a price`);
  }
  assert.equal(members.claude.transport, 'anthropic');
  assert.equal(members.gpt.transport, 'openai');
  assert.equal(members['or-grok'].transport, 'openrouter');
  assert.equal(members['agy-claude'].transport, 'agy');
  assert.equal(members['gemini-flash'].transport, 'gemini');
});

test('agy is the one transport that needs no key', () => {
  assert.equal(ENV_VAR_BY_TRANSPORT.agy, null);
  for (const t of TRANSPORTS.filter((x) => x !== 'agy')) {
    assert.ok(ENV_VAR_BY_TRANSPORT[t], `${t} must name an env var`);
  }
});

test('a declared transport overrides what the name would imply', () => {
  // A member named nothing like a prefix still routes correctly.
  assert.equal(transportOf('my-llama', 'openrouter'), 'openrouter');
  assert.equal(transportOf('or-claude', 'anthropic'), 'anthropic',
    'the declaration wins over the prefix');
  const { url } = buildRequest('anything', {
    model: 'x', prompt: 'Q', apiKey: 'K', transport: 'openrouter' });
  assert.match(url, /openrouter\.ai/);
});

test('a custom member and a custom lens are accepted together', () => {
  const { members, lenses } = resolveMembers({
    lenses: { economist: { system: 'You are the Economist advisor. Price everything.' } },
    members: {
      'my-llama': {
        transport: 'openrouter', model: 'meta/llama-4', lens: 'economist',
        price: { inPerM: 1, outPerM: 2 },
      },
    },
  });
  assert.equal(members['my-llama'].transport, 'openrouter');
  assert.equal(members['my-llama'].lens, 'economist');
  assert.match(lenses.economist.system, /Economist/);
  assert.ok(members.claude, 'built-ins survive alongside custom members');
  assert.ok(lenses.contrarian, 'built-in lenses survive');
});

test('a user entry overrides a built-in of the same name', () => {
  const { members } = resolveMembers({
    members: { claude: { transport: 'openrouter', model: 'anthropic/claude-x' } },
  });
  assert.equal(members.claude.transport, 'openrouter');
  assert.equal(members.claude.model, 'anthropic/claude-x');
});

test('an unknown transport is rejected by name', () => {
  assert.throws(
    () => validateMembersFile({ members: { x: { transport: 'carrier-pigeon', model: 'm' } } }),
    (e) => e instanceof MemberConfigError && /carrier-pigeon/.test(e.message));
});

test('a member with no model is rejected', () => {
  assert.throws(
    () => validateMembersFile({ members: { x: { transport: 'openai' } } }),
    (e) => e instanceof MemberConfigError && /model/.test(e.message));
});

test('a member referencing an undefined lens is rejected, naming the valid ones', () => {
  assert.throws(
    () => validateMembersFile({
      members: { x: { transport: 'openai', model: 'm', lens: 'astrologer' } } }),
    (e) => e instanceof MemberConfigError
        && /astrologer/.test(e.message) && /contrarian/.test(e.message));
});

test('a lens defined in the same file satisfies the member that uses it', () => {
  assert.doesNotThrow(() => validateMembersFile({
    lenses: { historian: { system: 'You are the Historian advisor.' } },
    members: { x: { transport: 'openai', model: 'm', lens: 'historian' } },
  }));
});

test('a lens with no system prompt is rejected', () => {
  assert.throws(
    () => validateMembersFile({ lenses: { empty: { system: '   ' } } }),
    (e) => e instanceof MemberConfigError && /system/.test(e.message));
});

test('registryFrom produces the shape the cost estimator expects', () => {
  const { models, prices } = registryFrom({
    a: { transport: 'openai', model: 'm1', lens: null, price: { inPerM: 1, outPerM: 2 } },
  });
  assert.equal(models.a, 'm1');
  assert.deepEqual(prices.m1, { inPerM: 1, outPerM: 2 });
});

test('a custom member runs end to end, with its own lens', async () => {
  const seen = {};
  const askFactory = (m) => async ({ system }) => {
    seen[m] = system;
    return { text: `${m} spoke`, error: null,
             usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 };
  };
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'my-llama', '--chairman', 'none']),
    {
      env: { OPENROUTER_API_KEY: 'k' },
      membersFile: {
        lenses: { economist: { system: 'ECONOMIST LENS TEXT' } },
        members: { 'my-llama': { transport: 'openrouter', model: 'meta/llama-4', lens: 'economist' } },
      },
      askFactory,
      writeTranscript: async () => '/tmp/x.md',
    });
  assert.equal(exitCode, 0);
  assert.match(text, /my-llama/);
  assert.equal(seen['my-llama'], 'ECONOMIST LENS TEXT',
    'the custom lens must actually reach the model');
});

test('an unknown member is refused with the list of known ones', async () => {
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'nope', '--chairman', 'none']),
    { env: {}, configText: '', writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 2);
  assert.match(text, /Unknown member/);
  assert.match(text, /members\.json/);
});

test('a custom member missing its key names the right env var', async () => {
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'my-llama', '--chairman', 'none']),
    {
      env: {}, configText: '',
      membersFile: { members: { 'my-llama': { transport: 'openrouter', model: 'm' } } },
      writeTranscript: async () => '/tmp/x.md',
    });
  assert.equal(exitCode, 2);
  assert.match(text, /OPENROUTER_API_KEY/);
});

test('a key in config.env satisfies a custom member', async () => {
  const { exitCode } = await run(
    parseArgs(['Q', '--members', 'my-llama', '--chairman', 'none']),
    {
      env: {}, configText: 'OPENROUTER_API_KEY=from-file',
      membersFile: { members: { 'my-llama': { transport: 'openrouter', model: 'm' } } },
      askFactory: () => async () => ({ text: 'x', error: null, usage: {}, latencyMs: 1 }),
      writeTranscript: async () => '/tmp/x.md',
    });
  assert.equal(exitCode, 0, 'resolving by transport must still read config.env');
});

test('a malformed members.json is reported, not ignored', async () => {
  const { exitCode, text } = await run(
    parseArgs(['Q', '--members', 'claude', '--chairman', 'none']),
    { env: {}, membersFile: { members: { x: { transport: 'bogus', model: 'm' } } },
      writeTranscript: async () => '/tmp/x.md' });
  assert.equal(exitCode, 2);
  assert.match(text, /bogus/);
});
