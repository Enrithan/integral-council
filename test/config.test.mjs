import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  parseEnvFile, DEFAULT_REGISTRY, mergeRegistry, transcriptDir,
} from '../lib/config.mjs';

test('parseEnvFile reads KEY=VALUE and ignores comments and blanks', () => {
  const text = '# comment\nANTHROPIC_API_KEY=abc123\n\nOPENAI_API_KEY = def456 \n';
  assert.deepEqual(parseEnvFile(text),
    { ANTHROPIC_API_KEY: 'abc123', OPENAI_API_KEY: 'def456' });
});

test('parseEnvFile keeps = inside a value', () => {
  assert.deepEqual(parseEnvFile('K=a=b=c'), { K: 'a=b=c' });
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
