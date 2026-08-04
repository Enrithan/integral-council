# Council Skill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a zero-dependency Claude Code skill that answers a question by polling Anthropic, OpenAI, and Google in parallel — each under a different reasoning lens — and reports where they conflict.

**Architecture:** Pure logic modules (`lenses`, `stages`, `render`) take an injected `ask` function and know nothing about HTTP; `providers.mjs` is the only module that touches the network, normalizing three vendor API shapes behind one contract. This split lets every stage be tested with a fake `ask` at zero cost and no network. Development happens in this repo under `skill/council/`; an install step copies it to `~/.claude/skills/council/`.

**Tech Stack:** Node 24 (global `fetch`), ESM `.mjs`, `node --test` (built in). No runtime or dev dependencies whatsoever.

**Spec:** [docs/superpowers/specs/2026-08-03-council-skill-design.md](../specs/2026-08-03-council-skill-design.md)

## Global Constraints

- **Node >= 24.** Global `fetch` is assumed; never import `node-fetch` or `axios`.
- **Zero dependencies.** No `package.json` `dependencies` or `devDependencies`. No `npm install` at any point. If a task seems to need a library, write the 20 lines instead.
- **ESM only.** All files `.mjs`, `import`/`export`, no `require`.
- **Tests use `node --test`.** Run the whole suite with `node --test skill/council/test/*.test.mjs`. Do **not** pass the directory (`node --test skill/council/test/`): on Windows + Node 24 that fails with `ERR_UNSUPPORTED_DIR_IMPORT` before any test runs, which looks like a broken suite but is purely an invocation bug. No jest, no vitest.
- **Secrets never surface.** API keys must never appear in stdout, transcripts, error messages, or commit content. Errors name the *environment variable*, never the value.
- **Cross-platform paths.** Always `node:path` + `os.homedir()`. Never hardcode `/` or `C:\`.
- **Member aliases are exactly:** `claude` (Anthropic), `gpt` (OpenAI), `gemini` (Google).
- **Lens keys are exactly:** `first-principles`, `contrarian`, `executor`, `expansionist`, `outsider`.
- **Default council:** `claude,gpt,gemini` with lenses `first-principles`, `contrarian`, `executor` respectively.
- **Exit codes:** `0` success (including chairman failure), `1` all members failed, `2` missing API key.

---

### Task 1: Lens registry and assignment

Pure data and pure functions. No I/O, no network. This is the smallest complete unit and establishes the vocabulary every later task uses.

**Files:**
- Create: `skill/council/lib/lenses.mjs`
- Test: `skill/council/test/lenses.test.mjs`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `LENSES` — object keyed by lens key → `{ label: string, system: string }`
  - `DEFAULT_LENS_BY_MEMBER` — `{ claude: 'first-principles', gpt: 'contrarian', gemini: 'executor' }`
  - `parseLensMap(str) -> { [member]: lensKey }` — parses `"claude=contrarian,gpt=executor"`
  - `assignLenses(members, { lensOverride, noLens }) -> { [member]: lensKey | null }`
  - `UnknownLensError` — Error subclass with `.lensKey`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/lenses.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LENSES, DEFAULT_LENS_BY_MEMBER, parseLensMap, assignLenses, UnknownLensError }
  from '../lib/lenses.mjs';

test('every lens has a label and a non-trivial system prompt', () => {
  const keys = ['first-principles', 'contrarian', 'executor', 'expansionist', 'outsider'];
  assert.deepEqual(Object.keys(LENSES).sort(), [...keys].sort());
  for (const k of keys) {
    assert.ok(LENSES[k].label.length > 0, `${k} needs a label`);
    assert.ok(LENSES[k].system.length > 80, `${k} system prompt too short to steer a model`);
  }
});

test('default assignment gives each member its spec-mandated lens', () => {
  const got = assignLenses(['claude', 'gpt', 'gemini'], {});
  assert.deepEqual(got, {
    claude: 'first-principles',
    gpt: 'contrarian',
    gemini: 'executor',
  });
});

test('assignment covers only the members requested', () => {
  assert.deepEqual(assignLenses(['gpt'], {}), { gpt: 'contrarian' });
});

test('parseLensMap reads a comma-separated override', () => {
  assert.deepEqual(parseLensMap('claude=contrarian,gpt=executor'),
    { claude: 'contrarian', gpt: 'executor' });
});

test('override wins over the default, others keep defaults', () => {
  const got = assignLenses(['claude', 'gpt'], { lensOverride: { claude: 'outsider' } });
  assert.deepEqual(got, { claude: 'outsider', gpt: 'contrarian' });
});

test('noLens yields null for every member', () => {
  assert.deepEqual(assignLenses(['claude', 'gpt'], { noLens: true }),
    { claude: null, gpt: null });
});

test('unknown lens is rejected by name', () => {
  assert.throws(
    () => assignLenses(['claude'], { lensOverride: { claude: 'wizard' } }),
    (e) => e instanceof UnknownLensError && e.lensKey === 'wizard',
  );
});

test('a member with no default lens gets null rather than throwing', () => {
  assert.deepEqual(assignLenses(['mystery'], {}), { mystery: null });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/lenses.test.mjs`
Expected: FAIL — `Cannot find module '../lib/lenses.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/lenses.mjs`:

```js
/** Reasoning stances assigned to council members. */

const COMMIT = 'Argue your angle fully. Do not hedge toward balance and do not '
  + 'present both sides — other advisors cover other angles and a chairman '
  + 'reconciles them afterwards. Be concrete and specific. 150-300 words.';

export const LENSES = {
  'first-principles': {
    label: 'first-principles',
    system: 'You are the First Principles advisor on a council. Strip the question '
      + 'down to what is actually, verifiably true, and rebuild the answer from '
      + 'there. Reject inherited assumptions, industry defaults, and "that is just '
      + 'how it is done". State which premises you are discarding and why. ' + COMMIT,
  },
  contrarian: {
    label: 'contrarian',
    system: 'You are the Contrarian advisor on a council. Assume the proposal has a '
      + 'fatal flaw and hunt for it. Name the question the asker is avoiding. If the '
      + 'idea genuinely looks sound, dig into second-order consequences rather than '
      + 'conceding. You are not a pessimist; you are the friend who prevents a bad '
      + 'decision by asking what nobody wants asked. ' + COMMIT,
  },
  executor: {
    label: 'executor',
    system: 'You are the Executor advisor on a council. Judge purely by what ships. '
      + 'What breaks in practice, what it actually costs in time and money, what the '
      + 'failure modes look like on a bad day, and what the single first concrete '
      + 'step is. Ignore elegance that does not survive contact with production. '
      + COMMIT,
  },
  expansionist: {
    label: 'expansionist',
    system: 'You are the Expansionist advisor on a council. Ask what this looks like '
      + 'at ten times the scale or ambition. Where is the asker thinking too small, '
      + 'and what would the version worth doing actually be? Name the bigger prize '
      + 'and what it would take. ' + COMMIT,
  },
  outsider: {
    label: 'outsider',
    system: 'You are the Outsider advisor on a council. Answer by analogy to an '
      + 'unrelated field that has already solved this shape of problem — biology, '
      + 'logistics, aviation safety, sport, finance. Name the field, the solved '
      + 'problem, and the transferable mechanism. ' + COMMIT,
  },
};

export const DEFAULT_LENS_BY_MEMBER = {
  claude: 'first-principles',
  gpt: 'contrarian',
  gemini: 'executor',
};

export class UnknownLensError extends Error {
  constructor(lensKey) {
    super(`Unknown lens "${lensKey}". Valid lenses: ${Object.keys(LENSES).join(', ')}`);
    this.name = 'UnknownLensError';
    this.lensKey = lensKey;
  }
}

/** Parse "claude=contrarian,gpt=executor" into an object. */
export function parseLensMap(str) {
  const out = {};
  for (const pair of String(str).split(',')) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const [member, lensKey] = trimmed.split('=').map((s) => s && s.trim());
    if (!member || !lensKey) throw new Error(`Malformed --lens entry: "${trimmed}"`);
    out[member] = lensKey;
  }
  return out;
}

/** Resolve the lens each member runs under. Returns member -> lensKey | null. */
export function assignLenses(members, { lensOverride = null, noLens = false } = {}) {
  const out = {};
  for (const member of members) {
    if (noLens) { out[member] = null; continue; }
    const chosen = (lensOverride && lensOverride[member]) || DEFAULT_LENS_BY_MEMBER[member] || null;
    if (chosen !== null && !LENSES[chosen]) throw new UnknownLensError(chosen);
    out[member] = chosen;
  }
  return out;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/lenses.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/lenses.mjs skill/council/test/lenses.test.mjs
git commit -m "feat(council): add lens registry and assignment"
```

---

### Task 2: Configuration and model registry

Key resolution, the model/price registry, and the rule that project `.env` files are ignored.

**Files:**
- Create: `skill/council/lib/config.mjs`
- Test: `skill/council/test/config.test.mjs`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `ENV_VAR_BY_MEMBER` — `{ claude: 'ANTHROPIC_API_KEY', gpt: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' }`
  - `parseEnvFile(text) -> { [key]: value }`
  - `resolveKeys({ env, fileText }) -> { [member]: apiKey }`
  - `requireKeys(members, keys) -> void` — throws `MissingKeyError` with `.member` and `.envVar`
  - `MissingKeyError`
  - `DEFAULT_REGISTRY` — `{ models: { [member]: modelId }, prices: { [modelId]: { inPerM, outPerM } } }`
  - `mergeRegistry(defaults, loaded) -> registry`
  - `councilHome() -> string`, `transcriptDir(projectName) -> string`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/config.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  ENV_VAR_BY_MEMBER, parseEnvFile, resolveKeys, requireKeys, MissingKeyError,
  DEFAULT_REGISTRY, mergeRegistry, transcriptDir,
} from '../lib/config.mjs';

test('parseEnvFile reads KEY=VALUE and ignores comments and blanks', () => {
  const text = '# comment\nANTHROPIC_API_KEY=abc123\n\nOPENAI_API_KEY = def456 \n';
  assert.deepEqual(parseEnvFile(text),
    { ANTHROPIC_API_KEY: 'abc123', OPENAI_API_KEY: 'def456' });
});

test('parseEnvFile keeps = inside a value', () => {
  assert.deepEqual(parseEnvFile('K=a=b=c'), { K: 'a=b=c' });
});

test('environment wins over the config file', () => {
  const keys = resolveKeys({
    env: { ANTHROPIC_API_KEY: 'from-env' },
    fileText: 'ANTHROPIC_API_KEY=from-file',
  });
  assert.equal(keys.claude, 'from-env');
});

test('config file supplies keys absent from the environment', () => {
  const keys = resolveKeys({ env: {}, fileText: 'GEMINI_API_KEY=from-file' });
  assert.equal(keys.gemini, 'from-file');
});

test('empty-string environment values do not mask the config file', () => {
  const keys = resolveKeys({ env: { OPENAI_API_KEY: '' }, fileText: 'OPENAI_API_KEY=real' });
  assert.equal(keys.gpt, 'real');
});

test('requireKeys throws naming the member and its environment variable', () => {
  assert.throws(
    () => requireKeys(['claude', 'gpt'], { claude: 'x' }),
    (e) => e instanceof MissingKeyError
        && e.member === 'gpt'
        && e.envVar === 'OPENAI_API_KEY'
        && !/x/.test(e.message),
  );
});

test('requireKeys passes when every member has a key', () => {
  assert.doesNotThrow(() => requireKeys(['claude'], { claude: 'x' }));
});

test('every member alias maps to an environment variable', () => {
  assert.deepEqual(Object.keys(ENV_VAR_BY_MEMBER).sort(), ['claude', 'gemini', 'gpt']);
});

test('default registry has a model and a price for every member', () => {
  for (const member of ['claude', 'gpt', 'gemini']) {
    const model = DEFAULT_REGISTRY.models[member];
    assert.ok(model, `${member} needs a default model`);
    assert.ok(DEFAULT_REGISTRY.prices[model], `${model} needs a price entry`);
  }
});

test('mergeRegistry lets a loaded file override defaults per key', () => {
  const merged = mergeRegistry(DEFAULT_REGISTRY, { models: { gpt: 'custom-model' } });
  assert.equal(merged.models.gpt, 'custom-model');
  assert.equal(merged.models.claude, DEFAULT_REGISTRY.models.claude);
});

test('mergeRegistry tolerates null (no registry file on disk)', () => {
  assert.deepEqual(mergeRegistry(DEFAULT_REGISTRY, null), DEFAULT_REGISTRY);
});

test('transcriptDir is absolute and namespaced by project', () => {
  const dir = transcriptDir('my-proj');
  assert.ok(path.isAbsolute(dir));
  assert.ok(dir.includes('my-proj'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/config.test.mjs`
Expected: FAIL — `Cannot find module '../lib/config.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/config.mjs`:

```js
/** Key resolution and the model/price registry. */

import os from 'node:os';
import path from 'node:path';

export const ENV_VAR_BY_MEMBER = {
  claude: 'ANTHROPIC_API_KEY',
  gpt: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
};

export class MissingKeyError extends Error {
  constructor(member, envVar) {
    super(`No API key for "${member}". Set ${envVar} in your environment `
      + `or in ${path.join(councilHome(), 'config.env')}`);
    this.name = 'MissingKeyError';
    this.member = member;
    this.envVar = envVar;
  }
}

/**
 * Placeholder IDs, replaced by verified values from `--doctor`.
 * Prices are USD per million tokens and drift; models.json overrides them.
 */
export const DEFAULT_REGISTRY = {
  models: {
    claude: 'claude-sonnet-5',
    gpt: 'gpt-5.1',
    gemini: 'gemini-3.1-pro-preview',
  },
  prices: {
    'claude-sonnet-5': { inPerM: 2.0, outPerM: 10.0 },
    'gpt-5.1': { inPerM: 1.25, outPerM: 10.0 },
    'gemini-3.1-pro-preview': { inPerM: 1.25, outPerM: 10.0 },
  },
};

export function councilHome() {
  return path.join(os.homedir(), '.council');
}

export function transcriptDir(projectName) {
  return path.join(councilHome(), 'transcripts', projectName || 'default');
}

/** Parse KEY=VALUE lines. Ignores blanks and # comments. */
export function parseEnvFile(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

/**
 * Resolve member -> apiKey. Environment wins; the council config file fills gaps.
 * Project-level .env files are deliberately never consulted.
 */
export function resolveKeys({ env = {}, fileText = '' } = {}) {
  const fromFile = parseEnvFile(fileText);
  const keys = {};
  for (const [member, envVar] of Object.entries(ENV_VAR_BY_MEMBER)) {
    const value = (env[envVar] && env[envVar].trim()) || (fromFile[envVar] || '').trim();
    if (value) keys[member] = value;
  }
  return keys;
}

export function requireKeys(members, keys) {
  for (const member of members) {
    if (!keys[member]) throw new MissingKeyError(member, ENV_VAR_BY_MEMBER[member] || 'UNKNOWN');
  }
}

export function mergeRegistry(defaults, loaded) {
  if (!loaded) return defaults;
  return {
    models: { ...defaults.models, ...(loaded.models || {}) },
    prices: { ...defaults.prices, ...(loaded.prices || {}) },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/config.test.mjs`
Expected: PASS — 12 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/config.mjs skill/council/test/config.test.mjs
git commit -m "feat(council): add key resolution and model registry"
```

---

### Task 3: Provider adapters

The only module that performs network I/O. `fetch` is injected so tests assert the exact request shape without a network call.

**Files:**
- Create: `skill/council/lib/providers.mjs`
- Test: `skill/council/test/providers.test.mjs`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `buildRequest(member, { model, system, prompt, apiKey, maxTokens }) -> { url, init }`
  - `parseResponse(member, json) -> { text, usage: { inputTokens, outputTokens } }`
  - `makeAsk(member, apiKey, { fetchImpl, model }) -> ask({ system, prompt, timeoutMs }) -> { text, usage, error, latencyMs }`
  - `MODELS_ENDPOINT` — `{ [member]: (apiKey) => ({ url, init }) }`
  - `parseModelList(member, json) -> string[]`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/providers.test.mjs`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/providers.test.mjs`
Expected: FAIL — `Cannot find module '../lib/providers.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/providers.mjs`:

```js
/** The only module that speaks HTTP. Three vendor shapes, one contract. */

const ANTHROPIC_VERSION = '2023-06-01';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function buildRequest(member, { model, system, prompt, apiKey, maxTokens = 1200 }) {
  if (member === 'claude') {
    return {
      url: 'https://api.anthropic.com/v1/messages',
      init: {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...(system ? { system } : {}),
          messages: [{ role: 'user', content: prompt }],
        }),
      },
    };
  }
  if (member === 'gpt') {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });
    return {
      url: 'https://api.openai.com/v1/chat/completions',
      init: {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, max_completion_tokens: maxTokens }),
      },
    };
  }
  if (member === 'gemini') {
    return {
      url: `${GEMINI_BASE}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens },
        }),
      },
    };
  }
  throw new Error(`Unknown member "${member}"`);
}

export function parseResponse(member, json) {
  if (member === 'claude') {
    const u = json.usage || {};
    return {
      text: (json.content || []).map((c) => c.text || '').join('').trim(),
      usage: { inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0 },
    };
  }
  if (member === 'gpt') {
    const u = json.usage || {};
    return {
      text: ((json.choices || [])[0]?.message?.content || '').trim(),
      usage: { inputTokens: u.prompt_tokens || 0, outputTokens: u.completion_tokens || 0 },
    };
  }
  if (member === 'gemini') {
    const u = json.usageMetadata || {};
    const parts = (json.candidates || [])[0]?.content?.parts || [];
    return {
      text: parts.map((p) => p.text || '').join('').trim(),
      usage: {
        inputTokens: u.promptTokenCount || 0,
        outputTokens: u.candidatesTokenCount || 0,
      },
    };
  }
  throw new Error(`Unknown member "${member}"`);
}

export const MODELS_ENDPOINT = {
  claude: (apiKey) => ({
    url: 'https://api.anthropic.com/v1/models?limit=1000',
    init: { headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION } },
  }),
  gpt: (apiKey) => ({
    url: 'https://api.openai.com/v1/models',
    init: { headers: { Authorization: `Bearer ${apiKey}` } },
  }),
  gemini: (apiKey) => ({
    url: `${GEMINI_BASE}/models?key=${encodeURIComponent(apiKey)}&pageSize=1000`,
    init: {},
  }),
};

export function parseModelList(member, json) {
  if (member === 'gemini') {
    return (json.models || []).map((m) => String(m.name || '').replace(/^models\//, ''));
  }
  return (json.data || []).map((m) => m.id);
}

/** Strip anything resembling the key from text that may reach the user. */
function redact(text, apiKey) {
  const s = String(text || '');
  return apiKey ? s.split(apiKey).join('[redacted]') : s;
}

/**
 * Build an ask() bound to one member. Never throws: failures land in `.error`
 * so one dead provider cannot abort the council.
 */
export function makeAsk(member, apiKey, {
  fetchImpl = fetch, model, maxTokens = 1200, retryDelayMs = 2000,
} = {}) {
  return async function ask({ system = '', prompt, timeoutMs = 120000 } = {}) {
    const started = Date.now();
    const attempt = async () => {
      const { url, init } = buildRequest(member, { model, system, prompt, apiKey, maxTokens });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { ...init, signal: controller.signal });
        if (!res.ok) {
          const body = redact(await res.text().catch(() => ''), apiKey);
          return { retryable: res.status === 429 || res.status >= 500,
                   error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
        }
        return { ok: parseResponse(member, await res.json()) };
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      let result = await attempt();
      if (result.error && result.retryable) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
        result = await attempt();
      }
      if (result.error) {
        return { text: null, usage: { inputTokens: 0, outputTokens: 0 },
                 error: result.error, latencyMs: Date.now() - started };
      }
      return { ...result.ok, error: null, latencyMs: Date.now() - started };
    } catch (e) {
      const msg = e.name === 'AbortError' ? `timed out after ${timeoutMs}ms`
                                          : redact(e.message, apiKey);
      return { text: null, usage: { inputTokens: 0, outputTokens: 0 },
               error: msg, latencyMs: Date.now() - started };
    }
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/providers.test.mjs`
Expected: PASS — 10 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/providers.mjs skill/council/test/providers.test.mjs
git commit -m "feat(council): add anthropic, openai and gemini adapters"
```

---

### Task 4: Stage 1 — parallel first opinions

**Files:**
- Create: `skill/council/lib/stages.mjs`
- Test: `skill/council/test/stage1.test.mjs`

**Interfaces:**
- Consumes: `LENSES` from `lenses.mjs`
- Produces: `stage1({ question, members, lensByMember, askByMember, maxWords }) -> Opinion[]`
  where `Opinion = { member, lens, text, error, latencyMs, usage }`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/stage1.test.mjs`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/stage1.test.mjs`
Expected: FAIL — `Cannot find module '../lib/stages.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/stages.mjs`:

```js
/** The council stages. Pure with respect to I/O: ask() is always injected. */

import { LENSES } from './lenses.mjs';

/** Stage 1 — every member answers independently, in parallel. */
export async function stage1({ question, members, lensByMember, askByMember, maxWords = 300 }) {
  const prompt = `A decision has been brought to the council:\n\n---\n${question}\n---\n\n`
    + `Give your answer from your assigned perspective in at most ${maxWords} words.`;

  return Promise.all(members.map(async (member) => {
    const lens = lensByMember[member] || null;
    const system = lens ? LENSES[lens].system : '';
    const r = await askByMember[member]({ system, prompt });
    return {
      member,
      lens,
      text: r.text,
      error: r.error,
      latencyMs: r.latencyMs || 0,
      usage: r.usage || { inputTokens: 0, outputTokens: 0 },
    };
  }));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/stage1.test.mjs`
Expected: PASS — 6 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/stages.mjs skill/council/test/stage1.test.mjs
git commit -m "feat(council): add stage 1 parallel opinions"
```

---

### Task 5: Anonymization, ranking parser, Borda aggregation, stage 2

**Files:**
- Modify: `skill/council/lib/stages.mjs` (append)
- Test: `skill/council/test/stage2.test.mjs`

**Interfaces:**
- Consumes: `stage1`'s `Opinion[]`
- Produces:
  - `anonymize(opinions) -> { labelled: [{ label, text }], labelToMember: { [label]: member } }`
  - `parseRanking(text) -> string[]` (labels, best first)
  - `bordaCount(rankings, labels) -> [{ label, points, avgRank }]` sorted best first
  - `stage2({ question, opinions, askByMember }) -> { reviews, aggregate, labelToMember }`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/stage2.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymize, parseRanking, bordaCount, stage2 } from '../lib/stages.mjs';

const opinions = [
  { member: 'claude', text: 'A text', error: null, usage: {} },
  { member: 'gpt', text: 'B text', error: null, usage: {} },
  { member: 'gemini', text: 'C text', error: null, usage: {} },
];

test('anonymize labels sequentially and maps back to members', () => {
  const { labelled, labelToMember } = anonymize(opinions);
  assert.deepEqual(labelled.map((l) => l.label), ['Response A', 'Response B', 'Response C']);
  assert.equal(labelToMember['Response A'], 'claude');
  assert.equal(labelToMember['Response C'], 'gemini');
});

test('anonymize excludes members that failed', () => {
  const { labelled } = anonymize([
    { member: 'claude', text: null, error: 'HTTP 500' },
    { member: 'gpt', text: 'B', error: null },
  ]);
  assert.deepEqual(labelled.map((l) => l.text), ['B']);
});

test('anonymized text never names the member', () => {
  const { labelled } = anonymize(opinions);
  const blob = JSON.stringify(labelled);
  for (const m of ['claude', 'gpt', 'gemini']) assert.ok(!blob.includes(m));
});

test('parseRanking reads a numbered FINAL RANKING block', () => {
  const text = 'Thoughts here.\n\nFINAL RANKING:\n1. Response C\n2. Response A\n3. Response B';
  assert.deepEqual(parseRanking(text), ['Response C', 'Response A', 'Response B']);
});

test('parseRanking handles an unnumbered list', () => {
  const text = 'FINAL RANKING:\nResponse B\nResponse A';
  assert.deepEqual(parseRanking(text), ['Response B', 'Response A']);
});

test('parseRanking falls back to any labels in order when the header is missing', () => {
  assert.deepEqual(parseRanking('I prefer Response B over Response A.'),
    ['Response B', 'Response A']);
});

test('parseRanking deduplicates repeated labels', () => {
  assert.deepEqual(parseRanking('Response A is best. Response A wins over Response B.'),
    ['Response A', 'Response B']);
});

test('parseRanking returns empty for unusable text', () => {
  assert.deepEqual(parseRanking('I decline to rank.'), []);
});

test('bordaCount ranks by points and reports average position', () => {
  const labels = ['Response A', 'Response B'];
  const agg = bordaCount([
    ['Response A', 'Response B'],
    ['Response A', 'Response B'],
  ], labels);
  assert.equal(agg[0].label, 'Response A');
  assert.equal(agg[0].avgRank, 1);
  assert.ok(agg[0].points > agg[1].points);
});

test('bordaCount ignores labels missing from a partial ranking', () => {
  const agg = bordaCount([['Response A']], ['Response A', 'Response B']);
  const b = agg.find((x) => x.label === 'Response B');
  assert.equal(b.points, 0);
  assert.equal(b.avgRank, null);
});

test('bordaCount returns every label even with no rankings at all', () => {
  const agg = bordaCount([], ['Response A', 'Response B']);
  assert.equal(agg.length, 2);
});

test('stage2 asks every surviving member and aggregates', async () => {
  const ask = async () => ({ text: 'FINAL RANKING:\n1. Response B\n2. Response A',
    error: null, usage: {}, latencyMs: 1 });
  const { reviews, aggregate, labelToMember } = await stage2({
    question: 'Q',
    opinions: opinions.slice(0, 2),
    askByMember: { claude: ask, gpt: ask },
  });
  assert.equal(reviews.length, 2);
  assert.equal(aggregate[0].label, 'Response B');
  assert.equal(labelToMember['Response B'], 'gpt');
});

test('stage2 never shows a member its own identity', async () => {
  let seenPrompt = '';
  const ask = async ({ prompt }) => {
    seenPrompt = prompt;
    return { text: 'FINAL RANKING:\n1. Response A', error: null, usage: {}, latencyMs: 1 };
  };
  await stage2({ question: 'Q', opinions: opinions.slice(0, 2), askByMember: { claude: ask, gpt: ask } });
  assert.ok(!/claude|gpt|gemini/i.test(seenPrompt));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/stage2.test.mjs`
Expected: FAIL — `anonymize is not a function` (or import error)

- [ ] **Step 3: Write minimal implementation**

Append to `skill/council/lib/stages.mjs`:

```js
const LABELS = 'ABCDEFGH'.split('').map((c) => `Response ${c}`);

/** Strip identities. Failed members are excluded from review entirely. */
export function anonymize(opinions) {
  const survivors = opinions.filter((o) => o.text && !o.error);
  const labelled = survivors.map((o, i) => ({ label: LABELS[i], text: o.text }));
  const labelToMember = {};
  survivors.forEach((o, i) => { labelToMember[LABELS[i]] = o.member; });
  return { labelled, labelToMember };
}

/** Extract an ordered label list, preferring an explicit FINAL RANKING block. */
export function parseRanking(text) {
  const s = String(text || '');
  const idx = s.toUpperCase().lastIndexOf('FINAL RANKING');
  const region = idx >= 0 ? s.slice(idx) : s;
  const found = region.match(/Response [A-H]/g) || [];
  return [...new Set(found)];
}

/** Borda: first place scores n-1, last scores 0. Also reports mean position. */
export function bordaCount(rankings, labels) {
  const points = Object.fromEntries(labels.map((l) => [l, 0]));
  const positions = Object.fromEntries(labels.map((l) => [l, []]));
  for (const ranking of rankings) {
    const n = ranking.length;
    ranking.forEach((label, i) => {
      if (!(label in points)) return;
      points[label] += n - 1 - i;
      positions[label].push(i + 1);
    });
  }
  return labels
    .map((label) => ({
      label,
      points: points[label],
      avgRank: positions[label].length
        ? positions[label].reduce((a, b) => a + b, 0) / positions[label].length
        : null,
    }))
    .sort((a, b) => b.points - a.points);
}

/** Stage 2 — anonymized mutual review. Only runs with --review. */
export async function stage2({ question, opinions, askByMember }) {
  const { labelled, labelToMember } = anonymize(opinions);
  const block = labelled.map((l) => `### ${l.label}\n${l.text}`).join('\n\n');
  const prompt = `Question put to the council:\n\n---\n${question}\n---\n\n`
    + `Anonymous answers:\n\n${block}\n\n`
    + 'Evaluate each answer for accuracy and insight, briefly. Then output a final '
    + 'line-separated ranking, best first, under a heading exactly reading '
    + '"FINAL RANKING:" using the labels above and nothing else after it.';

  const members = opinions.filter((o) => o.text && !o.error).map((o) => o.member);
  const reviews = await Promise.all(members.map(async (member) => {
    const r = await askByMember[member]({ system: '', prompt });
    return {
      member,
      text: r.text,
      error: r.error,
      usage: r.usage || { inputTokens: 0, outputTokens: 0 },
      ranking: r.text ? parseRanking(r.text) : [],
    };
  }));

  const aggregate = bordaCount(reviews.map((r) => r.ranking), labelled.map((l) => l.label));
  return { reviews, aggregate, labelToMember };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/stage2.test.mjs`
Expected: PASS — 13 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/stages.mjs skill/council/test/stage2.test.mjs
git commit -m "feat(council): add anonymized peer review and borda aggregation"
```

---

### Task 6: Stage 3 — synthesis and report parsing

**Files:**
- Modify: `skill/council/lib/stages.mjs` (append)
- Test: `skill/council/test/stage3.test.mjs`

**Interfaces:**
- Consumes: `anonymize` from Task 5
- Produces:
  - `REPORT_SECTIONS` — ordered `[{ key, heading }]`
  - `parseReport(markdown) -> { ok, sections: { agree, conflict, blindSpots, recommendation, first }, raw }`
  - `deanonymize(text, labelToMember, lensByMember) -> string`
  - `stage3({ question, opinions, chairmanAsk, lensByMember }) -> { report, raw, error, usage }`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/stage3.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReport, deanonymize, stage3, REPORT_SECTIONS } from '../lib/stages.mjs';

const GOOD = `## Where they agree
Everyone likes tests.

## Where they conflict
Response A wants speed, Response B wants safety.

## Blind spots caught
Response B noted the migration cost.

## Recommendation
Ship behind a flag.

## Do this first
Add the feature flag.`;

test('the five report sections are declared in order', () => {
  assert.deepEqual(REPORT_SECTIONS.map((s) => s.key),
    ['agree', 'conflict', 'blindSpots', 'recommendation', 'first']);
});

test('a well-formed report parses into all five sections', () => {
  const { ok, sections } = parseReport(GOOD);
  assert.equal(ok, true);
  assert.match(sections.agree, /likes tests/);
  assert.match(sections.conflict, /speed/);
  assert.match(sections.blindSpots, /migration cost/);
  assert.match(sections.recommendation, /feature flag|behind a flag/);
  assert.equal(sections.first, 'Add the feature flag.');
});

test('heading matching ignores case and extra hashes', () => {
  const { ok, sections } = parseReport('### WHERE THEY CONFLICT\nx\n### do this first\ny');
  assert.equal(ok, false, 'missing sections means not fully ok');
  assert.equal(sections.conflict, 'x');
  assert.equal(sections.first, 'y');
});

test('an unstructured response is reported as not ok but preserved', () => {
  const { ok, sections, raw } = parseReport('Just some prose with no headings.');
  assert.equal(ok, false);
  assert.equal(sections.recommendation, null);
  assert.match(raw, /Just some prose/);
});

test('deanonymize replaces labels with member and lens', () => {
  const out = deanonymize('Response A disagrees with Response B.',
    { 'Response A': 'claude', 'Response B': 'gpt' },
    { claude: 'first-principles', gpt: 'contrarian' });
  assert.match(out, /claude \(first-principles\)/);
  assert.match(out, /gpt \(contrarian\)/);
  assert.ok(!out.includes('Response A'));
});

test('deanonymize omits the lens when a member ran unstyled', () => {
  const out = deanonymize('Response A wins.', { 'Response A': 'gpt' }, { gpt: null });
  assert.match(out, /\bgpt\b/);
  assert.ok(!out.includes('('));
});

test('stage3 asks the chairman with anonymized answers and returns a parsed report', async () => {
  let seen = '';
  const chairmanAsk = async ({ prompt }) => {
    seen = prompt;
    return { text: GOOD, error: null, usage: { inputTokens: 5, outputTokens: 6 }, latencyMs: 2 };
  };
  const { report, error } = await stage3({
    question: 'Q',
    opinions: [
      { member: 'claude', text: 'fast', error: null },
      { member: 'gpt', text: 'safe', error: null },
    ],
    chairmanAsk,
    lensByMember: { claude: 'first-principles', gpt: 'contrarian' },
  });
  assert.equal(error, null);
  assert.ok(!/claude|gpt/i.test(seen), 'chairman must not see identities');
  assert.match(report.sections.first, /feature flag/);
});

test('stage3 surfaces a chairman failure without throwing', async () => {
  const chairmanAsk = async () => ({ text: null, error: 'HTTP 500', usage: {}, latencyMs: 1 });
  const { report, error } = await stage3({
    question: 'Q',
    opinions: [{ member: 'claude', text: 'x', error: null }],
    chairmanAsk,
    lensByMember: { claude: null },
  });
  assert.equal(error, 'HTTP 500');
  assert.equal(report, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/stage3.test.mjs`
Expected: FAIL — `parseReport is not a function`

- [ ] **Step 3: Write minimal implementation**

Append to `skill/council/lib/stages.mjs`:

```js
export const REPORT_SECTIONS = [
  { key: 'agree', heading: 'Where they agree' },
  { key: 'conflict', heading: 'Where they conflict' },
  { key: 'blindSpots', heading: 'Blind spots caught' },
  { key: 'recommendation', heading: 'Recommendation' },
  { key: 'first', heading: 'Do this first' },
];

/** Lenient heading parser: partial structure still yields whatever was found. */
export function parseReport(markdown) {
  const raw = String(markdown || '');
  const lines = raw.split(/\r?\n/);
  const sections = Object.fromEntries(REPORT_SECTIONS.map((s) => [s.key, null]));

  let current = null;
  const buffers = {};
  for (const line of lines) {
    const m = line.match(/^#{1,6}\s+(.*?)\s*$/);
    if (m) {
      const found = REPORT_SECTIONS.find(
        (s) => s.heading.toLowerCase() === m[1].toLowerCase(),
      );
      current = found ? found.key : null;
      if (current) buffers[current] = [];
      continue;
    }
    if (current) buffers[current].push(line);
  }
  for (const [key, buf] of Object.entries(buffers)) {
    const text = buf.join('\n').trim();
    if (text) sections[key] = text;
  }

  const ok = REPORT_SECTIONS.every((s) => sections[s.key]);
  return { ok, sections, raw };
}

/** Map anonymous labels back to "member (lens)". */
export function deanonymize(text, labelToMember, lensByMember = {}) {
  let out = String(text || '');
  for (const [label, member] of Object.entries(labelToMember)) {
    const lens = lensByMember[member];
    out = out.split(label).join(lens ? `${member} (${lens})` : member);
  }
  return out;
}

/** Stage 3 — the chairman synthesizes, still blind to identities. */
export async function stage3({ question, opinions, chairmanAsk, lensByMember = {} }) {
  const { labelled, labelToMember } = anonymize(opinions);
  const block = labelled.map((l) => `### ${l.label}\n${l.text}`).join('\n\n');
  const headings = REPORT_SECTIONS.map((s) => `## ${s.heading}`).join('\n');
  const prompt = `Question put to the council:\n\n---\n${question}\n---\n\n`
    + `Independent answers from the advisors:\n\n${block}\n\n`
    + 'You are the chairman. Synthesize these into a decision report using exactly '
    + `these markdown headings, in this order:\n\n${headings}\n\n`
    + 'Refer to advisors only by their labels. Under "Blind spots caught", list points '
    + 'raised by only one advisor and not contradicted by the others. Under "Do this '
    + 'first", give exactly one concrete action in one or two sentences.';

  const r = await chairmanAsk({ system: '', prompt });
  if (r.error || !r.text) {
    return { report: null, raw: null, error: r.error || 'chairman returned no text',
             usage: r.usage || {}, labelToMember };
  }

  const named = deanonymize(r.text, labelToMember, lensByMember);
  return { report: parseReport(named), raw: named, error: null,
           usage: r.usage || {}, labelToMember };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/stage3.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/stages.mjs skill/council/test/stage3.test.mjs
git commit -m "feat(council): add chairman synthesis and report parser"
```

---

### Task 7: Rendering, cost estimation and transcripts

**Files:**
- Create: `skill/council/lib/render.mjs`
- Test: `skill/council/test/render.test.mjs`

**Interfaces:**
- Consumes: `REPORT_SECTIONS` from `stages.mjs`
- Produces:
  - `estimateCost(entries, prices) -> number` where `entries = [{ model, usage }]`
  - `renderTerminal({ members, lensByMember, calls, elapsedMs, cost, report, opinions, full }) -> string`
  - `renderTranscript({ question, opinions, reviews, aggregate, report, meta }) -> string`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/render.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost, renderTerminal, renderTranscript } from '../lib/render.mjs';

const prices = { m1: { inPerM: 2, outPerM: 10 } };

const report = {
  ok: true,
  sections: {
    agree: 'AGREED THING',
    conflict: 'CONFLICT THING',
    blindSpots: 'BLINDSPOT THING',
    recommendation: 'RECOMMEND THING',
    first: 'FIRST THING',
  },
  raw: 'raw report',
};

const opinions = [
  { member: 'claude', lens: 'first-principles', text: 'OPINION ONE', error: null,
    usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 10 },
  { member: 'gpt', lens: 'contrarian', text: 'OPINION TWO', error: null,
    usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 12 },
];

const baseArgs = {
  members: ['claude', 'gpt'],
  lensByMember: { claude: 'first-principles', gpt: 'contrarian' },
  calls: 3, elapsedMs: 14200, cost: 0.031, report, opinions,
};

test('estimateCost prices input and output separately', () => {
  const cost = estimateCost(
    [{ model: 'm1', usage: { inputTokens: 1_000_000, outputTokens: 100_000 } }], prices);
  assert.equal(Math.round(cost * 100) / 100, 3);
});

test('estimateCost treats an unpriced model as zero rather than NaN', () => {
  const cost = estimateCost([{ model: 'unknown', usage: { inputTokens: 10, outputTokens: 10 } }], prices);
  assert.equal(cost, 0);
});

test('default output omits the agreement section', () => {
  const out = renderTerminal(baseArgs);
  assert.ok(!out.includes('AGREED THING'), 'agreement belongs in the transcript only');
  assert.ok(out.includes('CONFLICT THING'));
  assert.ok(out.includes('FIRST THING'));
});

test('default output omits raw opinions', () => {
  const out = renderTerminal(baseArgs);
  assert.ok(!out.includes('OPINION ONE'));
});

test('full output includes agreement and every raw opinion', () => {
  const out = renderTerminal({ ...baseArgs, full: true });
  assert.ok(out.includes('AGREED THING'));
  assert.ok(out.includes('OPINION ONE'));
  assert.ok(out.includes('OPINION TWO'));
});

test('the header names each member with its lens, plus calls, time and cost', () => {
  const out = renderTerminal(baseArgs);
  assert.match(out, /claude\/first-principles/);
  assert.match(out, /gpt\/contrarian/);
  assert.match(out, /3 calls/);
  assert.match(out, /14\.2s/);
  assert.match(out, /\$0\.031/);
});

test('a failed member is reported inline', () => {
  const out = renderTerminal({
    ...baseArgs,
    opinions: [...opinions, { member: 'gemini', lens: 'executor', text: null,
      error: 'HTTP 500', usage: {}, latencyMs: 1 }],
  });
  assert.match(out, /gemini/);
  assert.match(out, /HTTP 500/);
});

test('a missing report falls back to printing the opinions', () => {
  const out = renderTerminal({ ...baseArgs, report: null });
  assert.match(out, /chairman/i);
  assert.ok(out.includes('OPINION ONE'), 'opinions still have value without synthesis');
});

test('an unstructured report prints its raw text rather than empty sections', () => {
  const out = renderTerminal({
    ...baseArgs,
    report: { ok: false, sections: { agree: null, conflict: null, blindSpots: null,
      recommendation: null, first: null }, raw: 'UNPARSED BODY' },
  });
  assert.ok(out.includes('UNPARSED BODY'));
});

test('the transcript retains everything including agreement and raw opinions', () => {
  const out = renderTranscript({
    question: 'THE QUESTION', opinions, reviews: [], aggregate: [], report,
    meta: { calls: 3, elapsedMs: 14200, cost: 0.031, models: { claude: 'm1' } },
  });
  assert.ok(out.includes('THE QUESTION'));
  assert.ok(out.includes('OPINION ONE'));
  assert.ok(out.includes('AGREED THING'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/render.test.mjs`
Expected: FAIL — `Cannot find module '../lib/render.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/render.mjs`:

```js
/** Terminal output (context-frugal) and transcripts (complete). */

export function estimateCost(entries, prices) {
  let total = 0;
  for (const { model, usage } of entries) {
    const p = prices[model];
    if (!p) continue;
    total += ((usage?.inputTokens || 0) / 1e6) * p.inPerM;
    total += ((usage?.outputTokens || 0) / 1e6) * p.outPerM;
  }
  return total;
}

function memberTag(member, lens) {
  return lens ? `${member}/${lens}` : member;
}

export function renderTerminal({
  members, lensByMember, calls, elapsedMs, cost, report, opinions, full = false,
  transcriptPath = null,
}) {
  const out = [];
  const roster = members.map((m) => memberTag(m, lensByMember[m])).join(', ');
  out.push(`COUNCIL · ${roster}`);
  out.push(`${calls} calls · ${(elapsedMs / 1000).toFixed(1)}s · ~$${cost.toFixed(3)} est.`);

  const failed = (opinions || []).filter((o) => o.error);
  for (const f of failed) out.push(`! ${f.member} failed: ${f.error}`);
  out.push('');

  if (!report) {
    out.push('The chairman failed, so no synthesis is available. Raw opinions:');
    out.push('');
    for (const o of (opinions || []).filter((x) => x.text)) {
      out.push(`## ${memberTag(o.member, o.lens)}`);
      out.push(o.text, '');
    }
  } else if (!report.ok && !report.sections.conflict && !report.sections.recommendation) {
    out.push(report.raw, '');
  } else {
    const show = (heading, body) => {
      if (!body) return;
      out.push(`## ${heading}`);
      out.push(body, '');
    };
    if (full) show('Where they agree', report.sections.agree);
    show('Where they conflict', report.sections.conflict);
    show('Blind spots caught', report.sections.blindSpots);
    show('Recommendation', report.sections.recommendation);
    show('Do this first', report.sections.first);
  }

  if (full) {
    out.push('---', '');
    for (const o of (opinions || []).filter((x) => x.text)) {
      out.push(`## ${memberTag(o.member, o.lens)} said`);
      out.push(o.text, '');
    }
  }

  if (transcriptPath) out.push(`Full transcript: ${transcriptPath}`);
  return out.join('\n');
}

export function renderTranscript({ question, opinions, reviews, aggregate, report, meta }) {
  const out = [];
  out.push(`# Council transcript`, '');
  out.push(`- Date: ${new Date().toISOString()}`);
  out.push(`- Calls: ${meta.calls} · Elapsed: ${(meta.elapsedMs / 1000).toFixed(1)}s `
    + `· Estimated cost: $${meta.cost.toFixed(4)}`);
  out.push(`- Models: ${JSON.stringify(meta.models)}`, '');
  out.push('## Question', '', question, '');

  out.push('## Stage 1 — first opinions', '');
  for (const o of opinions) {
    out.push(`### ${memberTag(o.member, o.lens)}`);
    out.push(o.error ? `FAILED: ${o.error}` : o.text);
    out.push(`_${o.latencyMs}ms · in ${o.usage?.inputTokens || 0} / `
      + `out ${o.usage?.outputTokens || 0} tokens_`, '');
  }

  if (reviews && reviews.length) {
    out.push('## Stage 2 — peer review', '');
    for (const r of reviews) {
      out.push(`### ${r.member}`);
      out.push(r.error ? `FAILED: ${r.error}` : r.text);
      out.push(`Parsed ranking: ${JSON.stringify(r.ranking)}`, '');
    }
    out.push('### Aggregate', '', '```json', JSON.stringify(aggregate, null, 2), '```', '');
  }

  out.push('## Stage 3 — synthesis', '');
  out.push(report ? report.raw : '_chairman failed_', '');
  return out.join('\n');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/render.test.mjs`
Expected: PASS — 10 tests

- [ ] **Step 5: Commit**

```bash
git add skill/council/lib/render.mjs skill/council/test/render.test.mjs
git commit -m "feat(council): add terminal rendering, cost estimation and transcripts"
```

---

### Task 8: CLI, dry-run and orchestration

Wires everything together. `--dry-run` uses a fake provider so the whole pipeline runs with no network and no cost — this is the primary development loop.

**Files:**
- Create: `skill/council/bin/council.mjs`
- Create: `skill/council/lib/fake.mjs`
- Test: `skill/council/test/cli.test.mjs`

**Interfaces:**
- Consumes: everything from Tasks 1–7
- Produces:
  - `parseArgs(argv) -> { question, members, lensOverride, noLens, review, chairman, full, out, timeoutMs, doctor, dryRun }`
  - `makeFakeAsk(member) -> ask()` (in `fake.mjs`)
  - `run(options, deps) -> { text, exitCode }`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/cli.test.mjs`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/cli.test.mjs`
Expected: FAIL — `Cannot find module '../bin/council.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/fake.mjs`:

```js
/** Canned, deliberately divergent answers for --dry-run. No network, no cost. */

const OPINIONS = {
  claude: 'Stripped to fundamentals, the question is whether the current design '
    + 'actually constrains you or merely annoys you. Rewrites are usually paying '
    + 'to relearn known problems.',
  gpt: 'The fatal flaw is that nobody has written down what "better" means. '
    + 'Without that, a rewrite is a guaranteed cost against an unmeasured benefit.',
  gemini: 'In practice a rewrite lands late. Ship a strangler-fig migration behind '
    + 'a flag and measure one endpoint first.',
};

const REPORT = `## Where they agree
All three treat an unmeasured motivation as the core risk.

## Where they conflict
Response A calls the rewrite avoidable; Response C accepts it if incremental.

## Blind spots caught
Response B alone notes that "better" was never defined.

## Recommendation
Define the success metric first, then migrate incrementally.

## Do this first
Write down the one measurable outcome that would make this worth doing.`;

const RANKING = 'Reasoning omitted in dry run.\n\nFINAL RANKING:\n'
  + '1. Response A\n2. Response B\n3. Response C';

export function makeFakeAsk(member) {
  return async ({ prompt }) => {
    const usage = { inputTokens: 400, outputTokens: 180 };
    if (/You are the chairman/.test(prompt)) return { text: REPORT, error: null, usage, latencyMs: 8 };
    if (/FINAL RANKING/.test(prompt)) return { text: RANKING, error: null, usage, latencyMs: 6 };
    return { text: OPINIONS[member] || `${member} has no strong view.`,
             error: null, usage, latencyMs: 7 };
  };
}
```

Create `skill/council/bin/council.mjs`:

```js
#!/usr/bin/env node
/** Council CLI: fan out to several providers under different lenses. */

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assignLenses, parseLensMap } from '../lib/lenses.mjs';
import {
  resolveKeys, requireKeys, MissingKeyError, DEFAULT_REGISTRY, mergeRegistry,
  councilHome, transcriptDir,
} from '../lib/config.mjs';
import { makeAsk } from '../lib/providers.mjs';
import { stage1, stage2, stage3 } from '../lib/stages.mjs';
import { estimateCost, renderTerminal, renderTranscript } from '../lib/render.mjs';
import { makeFakeAsk } from '../lib/fake.mjs';

const USAGE = `usage: council "question" [options]

  --members <list>   default: claude,gpt,gemini
  --lens <map>       e.g. claude=contrarian,gpt=executor
  --no-lens          run members unstyled
  --review           enable anonymized peer review (extra calls)
  --chairman <name>  default: claude
  --full             print every section and raw opinion
  --out <path>       transcript destination
  --timeout <ms>     per-call timeout (default 120000)
  --dry-run          fake providers; no network, no cost`;

export function parseArgs(argv) {
  const o = {
    question: null, members: ['claude', 'gpt', 'gemini'], lensOverride: null,
    noLens: false, review: false, chairman: 'claude', full: false, out: null,
    timeoutMs: 120000, dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[i += 1];
    if (a === '--members') o.members = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--lens') o.lensOverride = parseLensMap(next());
    else if (a === '--no-lens') o.noLens = true;
    else if (a === '--review') o.review = true;
    else if (a === '--chairman') o.chairman = next();
    else if (a === '--full') o.full = true;
    else if (a === '--out') o.out = next();
    else if (a === '--timeout') o.timeoutMs = Number(next());
    else if (a === '--dry-run') o.dryRun = true;
    else if (!a.startsWith('--') && o.question === null) o.question = a;
  }
  return o;
}

async function defaultWriteTranscript(body, outPath) {
  const target = outPath || path.join(
    transcriptDir(path.basename(process.cwd())),
    `${new Date().toISOString().replace(/[:.]/g, '-')}.md`,
  );
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, body, 'utf8');
  return target;
}

export async function run(options, deps = {}) {
  const {
    env = process.env,
    configText = null,
    fetchImpl = fetch,
    askFactory = null,
    writeTranscript = defaultWriteTranscript,
  } = deps;

  if (!options.question) return { text: USAGE, exitCode: 2 };

  const started = Date.now();
  const registry = mergeRegistry(DEFAULT_REGISTRY, await loadRegistry());
  const roster = [...new Set([...options.members, options.chairman])];

  let lensByMember;
  try {
    lensByMember = assignLenses(options.members,
      { lensOverride: options.lensOverride, noLens: options.noLens });
  } catch (e) {
    return { text: e.message, exitCode: 2 };
  }

  // Build one ask() per member.
  const askByMember = {};
  if (options.dryRun) {
    for (const m of roster) askByMember[m] = makeFakeAsk(m);
  } else if (askFactory) {
    for (const m of roster) askByMember[m] = askFactory(m);
  } else {
    let fileText = configText;
    if (fileText === null) {
      fileText = await fs.readFile(path.join(councilHome(), 'config.env'), 'utf8')
        .catch(() => '');
    }
    const keys = resolveKeys({ env, fileText });
    try {
      requireKeys(roster, keys);
    } catch (e) {
      if (e instanceof MissingKeyError) return { text: e.message, exitCode: 2 };
      throw e;
    }
    for (const m of roster) {
      askByMember[m] = makeAsk(m, keys[m], { fetchImpl, model: registry.models[m] });
    }
  }

  // Stage 1
  const opinions = await stage1({
    question: options.question, members: options.members, lensByMember, askByMember,
  });
  let calls = options.members.length;

  const survivors = opinions.filter((o) => o.text && !o.error);
  if (survivors.length === 0) {
    const errs = opinions.map((o) => `${o.member}: ${o.error}`).join('\n');
    return { text: `Every council member failed.\n${errs}`, exitCode: 1 };
  }

  // Stage 2 (optional)
  let reviews = []; let aggregate = [];
  if (options.review) {
    const r = await stage2({ question: options.question, opinions, askByMember });
    reviews = r.reviews; aggregate = r.aggregate;
    calls += survivors.length;
  }

  // Stage 3
  const s3 = await stage3({
    question: options.question, opinions,
    chairmanAsk: askByMember[options.chairman], lensByMember,
  });
  calls += 1;

  const usageEntries = [
    ...opinions.map((o) => ({ model: registry.models[o.member], usage: o.usage })),
    ...reviews.map((r) => ({ model: registry.models[r.member], usage: r.usage })),
    { model: registry.models[options.chairman], usage: s3.usage },
  ];
  const cost = estimateCost(usageEntries, registry.prices);
  const elapsedMs = Date.now() - started;

  const transcriptPath = await writeTranscript(
    renderTranscript({
      question: options.question, opinions, reviews, aggregate, report: s3.report,
      meta: { calls, elapsedMs, cost, models: registry.models },
    }),
    options.out,
  );

  const text = renderTerminal({
    members: options.members, lensByMember, calls, elapsedMs, cost,
    report: s3.report, opinions, full: options.full, transcriptPath,
  });
  return { text, exitCode: 0 };
}

async function loadRegistry() {
  try {
    return JSON.parse(await fs.readFile(path.join(councilHome(), 'models.json'), 'utf8'));
  } catch { return null; }
}

// pathToFileURL is required for correctness on Windows: a hand-built
// `file://C:/...` string does not equal Node's `file:///C:/...` form.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { text, exitCode } = await run(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${text}\n`);
  process.exit(exitCode);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/cli.test.mjs`
Expected: PASS — 10 tests

Then confirm the real entry point works end to end:

Run: `node skill/council/bin/council.mjs "Should we rewrite the billing service?" --dry-run`
Expected: a COUNCIL header, conflict/blind-spot/recommendation/first sections, and a transcript path

- [ ] **Step 5: Run the whole suite**

Run: `node --test skill/council/test/*.test.mjs`
Expected: PASS — all suites, zero failures

- [ ] **Step 6: Commit**

```bash
git add skill/council/bin/council.mjs skill/council/lib/fake.mjs skill/council/test/cli.test.mjs
git commit -m "feat(council): add CLI orchestration and dry-run mode"
```

---

### Task 9: `--doctor`, SKILL.md and installation

Verifies keys live, discovers real model IDs, then packages the skill.

**Files:**
- Create: `skill/council/lib/doctor.mjs`
- Modify: `skill/council/bin/council.mjs` (dispatch `--doctor`)
- Create: `skill/council/SKILL.md`
- Create: `skill/council/install.mjs`
- Test: `skill/council/test/doctor.test.mjs`

**Interfaces:**
- Consumes: `MODELS_ENDPOINT`, `parseModelList` from `providers.mjs`; `resolveKeys` from `config.mjs`
- Produces: `doctor({ keys, fetchImpl }) -> { results: [{ member, ok, error, models }], registry }`

- [ ] **Step 1: Write the failing test**

Create `skill/council/test/doctor.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doctor } from '../lib/doctor.mjs';

test('doctor reports each member as reachable and lists its models', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('anthropic')) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'claude-x' }] }) };
    }
    if (url.includes('openai')) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-x' }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ models: [{ name: 'models/gem-x' }] }) };
  };
  const { results } = await doctor({
    keys: { claude: 'a', gpt: 'b', gemini: 'c' }, fetchImpl,
  });
  assert.equal(results.length, 3);
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(results.find((r) => r.member === 'gemini').models, ['gem-x']);
});

test('doctor reports a bad key as not ok without leaking it', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => 'bad key SECRET' });
  const { results } = await doctor({ keys: { claude: 'SECRET' }, fetchImpl });
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /401/);
  assert.ok(!results[0].error.includes('SECRET'));
});

test('doctor skips members with no key configured', async () => {
  const fetchImpl = async () => { throw new Error('should not be called'); };
  const { results } = await doctor({ keys: {}, fetchImpl });
  assert.equal(results.length, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test skill/council/test/doctor.test.mjs`
Expected: FAIL — `Cannot find module '../lib/doctor.mjs'`

- [ ] **Step 3: Write minimal implementation**

Create `skill/council/lib/doctor.mjs`:

```js
/** Live verification of keys and discovery of real model IDs. */

import { MODELS_ENDPOINT, parseModelList } from './providers.mjs';

export async function doctor({ keys, fetchImpl = fetch }) {
  const members = Object.keys(keys).filter((m) => keys[m] && MODELS_ENDPOINT[m]);
  const results = await Promise.all(members.map(async (member) => {
    const apiKey = keys[member];
    const { url, init } = MODELS_ENDPOINT[member](apiKey);
    try {
      const res = await fetchImpl(url, init);
      if (!res.ok) {
        const body = String(await res.text().catch(() => '')).split(apiKey).join('[redacted]');
        return { member, ok: false, error: `HTTP ${res.status}: ${body.slice(0, 160)}`, models: [] };
      }
      return { member, ok: true, error: null, models: parseModelList(member, await res.json()) };
    } catch (e) {
      return { member, ok: false,
               error: String(e.message).split(apiKey).join('[redacted]'), models: [] };
    }
  }));
  return { results };
}

export function renderDoctor(results) {
  const out = ['COUNCIL DOCTOR', ''];
  for (const r of results) {
    out.push(r.ok ? `OK    ${r.member} — ${r.models.length} models available`
                  : `FAIL  ${r.member} — ${r.error}`);
    if (r.ok) out.push(`      sample: ${r.models.slice(0, 8).join(', ')}`);
  }
  if (!results.length) out.push('No keys configured. Set ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY.');
  return out.join('\n');
}
```

Add `--doctor` to `parseArgs` in `bin/council.mjs` (inside the argument loop):

```js
    else if (a === '--doctor') o.doctor = true;
```

Add `doctor: false` to the defaults object in `parseArgs`.

Then add the block below to `run()` **immediately after the `const { env = process.env, ... } = deps;` destructuring and before the `if (!options.question)` guard**. Placement matters: the block reads `env`, `fetchImpl` and `deps.configText`, so it cannot precede the destructuring, and it must precede the question guard because `--doctor` takes no question.

```js
  if (options.doctor) {
    const fileText = deps.configText ?? await fs.readFile(
      path.join(councilHome(), 'config.env'), 'utf8').catch(() => '');
    const keys = resolveKeys({ env, fileText });
    const { results } = await doctor({ keys, fetchImpl });
    return { text: renderDoctor(results), exitCode: results.some((r) => !r.ok) ? 1 : 0 };
  }
```

Add the import to `bin/council.mjs`:

```js
import { doctor, renderDoctor } from '../lib/doctor.mjs';
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test skill/council/test/doctor.test.mjs`
Expected: PASS — 3 tests

- [ ] **Step 5: Write SKILL.md**

Create `skill/council/SKILL.md`. The `description` carries the trigger taxonomy — it is the cost-control mechanism, so it must be explicit on both sides of the line:

```markdown
---
name: council
description: >-
  Put a decision to a council of three models from different providers (Anthropic,
  OpenAI, Google), each reasoning under a different lens, then report where they
  conflict and what to do first. ALWAYS TRIGGER on an explicit request: "council
  this", "run this past the council", "pressure-test this", "stress-test this",
  "get a second opinion", "what would other models say". TRIGGER WHEN A REAL
  TRADEOFF IS PRESENT: "should I do X or Y", "which approach", "am I missing
  something", "is this the right call", "I keep going back and forth" — but only
  when there are genuine stakes and more than one defensible option. NEVER TRIGGER
  on factual lookups, routine coding, quick yes/no questions, iterative work, or a
  "should I" with no real tension: "should I use tabs or spaces" is not a council
  question, while "should we migrate off this database before or after launch" is.
  Each run costs roughly $0.03 across three separate API accounts, so do not invoke
  speculatively.
---

# Council

Fans a question out to three models from three providers, each under a different
reasoning stance, then synthesizes where they conflict.

## Running it

```bash
node ~/.claude/skills/council/bin/council.mjs "<the question>"
```

Pass the question as a single quoted argument. Fold any relevant project context
into the question text yourself — the skill never reads project files, so anything
the council needs must be in the question.

Useful flags:

- `--review` — add anonymized peer review (extra calls, weaker signal)
- `--full` — print every section and every raw opinion
- `--members claude,gpt` — run a smaller or different council
- `--lens claude=contrarian` — reassign a lens
- `--no-lens` — unstyled members, to check a suspicious result
- `--dry-run` — canned answers, no network, no cost
- `--doctor` — verify keys and list available models

## Setup

Requires three API keys, from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and
`GEMINI_API_KEY` in the environment, or in `~/.council/config.env`. Project `.env`
files are never read. Run `--doctor` after setting keys to verify them and record
real model IDs in `~/.council/models.json`.

## Reading the output

The conflict and blind-spot sections carry the value. Agreement is the least
informative part and is kept in the transcript rather than printed. Treat
agreement as weak evidence, not proof — three models can be confidently wrong
together.
```

- [ ] **Step 6: Write the installer**

Create `skill/council/install.mjs`:

```js
#!/usr/bin/env node
/** Copy this skill into the personal skills directory. */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.dirname(fileURLToPath(import.meta.url));
const dest = path.join(os.homedir(), '.claude', 'skills', 'council');

await fs.rm(dest, { recursive: true, force: true });
await fs.cp(src, dest, {
  recursive: true,
  filter: (p) => !p.includes(`${path.sep}test${path.sep}`) && !p.endsWith('install.mjs'),
});
console.log(`Installed council skill to ${dest}`);
```

- [ ] **Step 7: Install and verify the packaged skill runs**

```bash
node skill/council/install.mjs
node ~/.claude/skills/council/bin/council.mjs "Should we adopt a monorepo?" --dry-run
```

Expected: the installer prints the destination, and the installed copy produces a
full dry-run report. This proves the skill works from its installed location, not
just from the repo.

- [ ] **Step 8: Run the whole suite one final time**

Run: `node --test skill/council/test/*.test.mjs`
Expected: PASS — all suites, zero failures

- [ ] **Step 9: Commit**

```bash
git add skill/council/
git commit -m "feat(council): add doctor, SKILL.md and installer"
```

---

## After implementation

Once every task is green, the remaining work needs the user's own API keys and is
theirs to run:

1. `node ~/.claude/skills/council/bin/council.mjs --doctor` — verify all three keys
   and capture real model IDs. The placeholder IDs in `DEFAULT_REGISTRY` are
   informed guesses and **must** be reconciled against this output; two of four
   model IDs in this repo's OpenRouter config were already dead on arrival.
2. Update `~/.council/models.json` with verified IDs and current prices.
3. Run one real question and compare it against `--dry-run` output.
