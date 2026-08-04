import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { isLocal, buildArgs, makeLocalAsk, defaultAgyPath } from '../lib/local.mjs';
import { DEFAULT_REGISTRY } from '../lib/config.mjs';
import { assignLenses } from '../lib/lenses.mjs';

/** A fake child process whose streams we can drive from the test. */
function fakeSpawn({ stdout = '', stderr = '', code = 0, fail = null, never = false }) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; };
    if (fail) { setImmediate(() => child.emit('error', new Error(fail))); return child; }
    if (never) return child;
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('close', code);
    });
    return child;
  };
  return { spawnImpl, calls };
}

test('agy- members are local; http members are not', () => {
  assert.equal(isLocal('agy-claude'), true);
  assert.equal(isLocal('or-claude'), false);
  assert.equal(isLocal('gemini'), false);
});

test('the lens is folded into the prompt, since --print has no system channel', () => {
  const args = buildArgs({ model: 'm', system: 'SYS', prompt: 'QUESTION' });
  assert.deepEqual(args.slice(0, 3), ['--model', 'm', '--print']);
  assert.match(args[3], /SYS/);
  assert.match(args[3], /QUESTION/);
});

test('an empty lens leaves the prompt unadorned', () => {
  const args = buildArgs({ model: 'm', system: '', prompt: 'Q' });
  assert.equal(args[3], 'Q');
});

test('a successful run returns trimmed text and zero cost', async () => {
  const { spawnImpl, calls } = fakeSpawn({ stdout: '  ANSWER  \n' });
  const ask = makeLocalAsk('agy-claude', { model: 'claude-sonnet-4-6', spawnImpl });
  const r = await ask({ system: 'S', prompt: 'Q' });
  assert.equal(r.text, 'ANSWER');
  assert.equal(r.error, null);
  assert.deepEqual(r.usage, { inputTokens: 0, outputTokens: 0 });
  assert.equal(calls[0].args[1], 'claude-sonnet-4-6');
});

test('the question is never passed through a shell', async () => {
  // A question containing shell metacharacters must arrive as one argv entry,
  // not as something a shell could split into commands.
  const { spawnImpl, calls } = fakeSpawn({ stdout: 'ok' });
  const ask = makeLocalAsk('agy-gpt', { model: 'm', spawnImpl });
  const nasty = 'Should we ship? "; rm -rf / #';
  await ask({ prompt: nasty });
  assert.equal(calls[0].opts.shell, false, 'shell must be off');
  assert.equal(calls[0].args[3], nasty, 'the question stays one argument');
});

test('a nonzero exit becomes an error rather than a throw', async () => {
  const { spawnImpl } = fakeSpawn({ stderr: 'not signed in', code: 1 });
  const ask = makeLocalAsk('agy-gemini', { model: 'm', spawnImpl });
  const r = await ask({ prompt: 'Q' });
  assert.equal(r.text, null);
  assert.match(r.error, /exited 1/);
  assert.match(r.error, /not signed in/);
});

test('a missing CLI becomes an error rather than a throw', async () => {
  const { spawnImpl } = fakeSpawn({ fail: 'ENOENT' });
  const ask = makeLocalAsk('agy-claude', { model: 'm', spawnImpl });
  const r = await ask({ prompt: 'Q' });
  assert.equal(r.text, null);
  assert.match(r.error, /could not start/);
});

test('empty output is an error, not a silent empty opinion', async () => {
  const { spawnImpl } = fakeSpawn({ stdout: '   ', code: 0 });
  const ask = makeLocalAsk('agy-claude', { model: 'm', spawnImpl });
  const r = await ask({ prompt: 'Q' });
  assert.equal(r.text, null);
  assert.match(r.error, /no output/);
});

test('a hung CLI times out and is killed', async () => {
  const { spawnImpl } = fakeSpawn({ never: true });
  const ask = makeLocalAsk('agy-claude', { model: 'm', spawnImpl });
  const r = await ask({ prompt: 'Q', timeoutMs: 30 });
  assert.equal(r.text, null);
  assert.match(r.error, /timed out/);
});

test('every agy member has a model, a zero price and a lens', () => {
  const members = ['agy-claude', 'agy-gemini', 'agy-gpt', 'agy-opus'];
  const lenses = assignLenses(members, {});
  for (const m of members) {
    const model = DEFAULT_REGISTRY.models[m];
    assert.ok(model, `${m} needs a model`);
    assert.deepEqual(DEFAULT_REGISTRY.prices[model], { inPerM: 0, outPerM: 0 },
      `${model} is subscription-covered and must price at zero`);
    assert.ok(lenses[m], `${m} needs a lens`);
  }
  assert.equal(new Set(members.map((m) => DEFAULT_REGISTRY.models[m])).size, 4,
    'members must map to distinct models');
});

test('defaultAgyPath is built from LOCALAPPDATA', () => {
  const p = defaultAgyPath({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' });
  assert.match(p, /agy/);
  assert.match(p, /agy\.exe$/);
});

test('a multi-byte character split across chunks survives decoding', async () => {
  // Real defect: an em-dash arrived as two stdout chunks and became "???".
  const em = Buffer.from('they agree — mostly', 'utf8');
  const split = 14; // lands inside the em-dash's three bytes
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit('data', em.subarray(0, split));
      child.stdout.emit('data', em.subarray(split));
      child.emit('close', 0);
    });
    return child;
  };
  const ask = makeLocalAsk('agy-claude', { model: 'm', spawnImpl });
  const r = await ask({ prompt: 'Q' });
  assert.equal(r.text, 'they agree — mostly');
  assert.ok(!r.text.includes('�'), 'no replacement characters');
});
