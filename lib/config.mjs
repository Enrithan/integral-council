/** Paths, the config-file parser, and the default model/price registry. */

import os from 'node:os';
import path from 'node:path';

/**
 * Placeholder IDs, replaced by verified values from `--doctor`.
 * Prices are USD per million tokens and drift; models.json overrides them.
 */
export const DEFAULT_REGISTRY = {
  models: {
    claude: 'claude-sonnet-5',
    gpt: 'gpt-5.1',
    // Verified by an actual generateContent probe, not by appearing in the
    // models list — the list includes models a given key cannot call. The pro
    // tier is quota-limited on the free plan; these flash models are not.
    gemini: 'gemini-3.6-flash',
    'gemini-flash': 'gemini-3.5-flash',
    'gemini-lite': 'gemini-3.1-flash-lite',
    // Reached through the local `agy` CLI on an OAuth subscription — no API
    // key, no per-call cost. Verified against `agy models`.
    'agy-claude': 'claude-sonnet-4-6',
    'agy-gemini': 'gemini-3.1-pro-high',
    'agy-gpt': 'gpt-oss-120b-medium',
    'agy-opus': 'claude-opus-4-6-thinking',
    // OpenRouter-routed. IDs and prices verified against the live model list.
    'or-claude': 'anthropic/claude-sonnet-4.5',
    'or-gpt': 'openai/gpt-5.1',
    'or-gemini': 'google/gemini-3.1-pro-preview',
    'or-grok': 'x-ai/grok-4.5',
  },
  prices: {
    'claude-sonnet-5': { inPerM: 2.0, outPerM: 10.0 },
    'gpt-5.1': { inPerM: 1.25, outPerM: 10.0 },
    // Zero because these run on the free tier, where they genuinely cost
    // nothing. If you enable billing, put real rates in ~/.council/models.json
    // or the estimate will keep reporting $0.
    'gemini-3.6-flash': { inPerM: 0, outPerM: 0 },
    'gemini-3.5-flash': { inPerM: 0, outPerM: 0 },
    'gemini-3.1-flash-lite': { inPerM: 0, outPerM: 0 },
    // Subscription-covered: no marginal cost per call, and `agy` reports no
    // token counts anyway.
    'claude-sonnet-4-6': { inPerM: 0, outPerM: 0 },
    'gemini-3.1-pro-high': { inPerM: 0, outPerM: 0 },
    'gpt-oss-120b-medium': { inPerM: 0, outPerM: 0 },
    'claude-opus-4-6-thinking': { inPerM: 0, outPerM: 0 },
    'anthropic/claude-sonnet-4.5': { inPerM: 3.0, outPerM: 15.0 },
    'openai/gpt-5.1': { inPerM: 1.25, outPerM: 10.0 },
    'google/gemini-3.1-pro-preview': { inPerM: 2.0, outPerM: 12.0 },
    'x-ai/grok-4.5': { inPerM: 2.0, outPerM: 6.0 },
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

export function mergeRegistry(defaults, loaded) {
  if (!loaded) return defaults;
  return {
    models: { ...defaults.models, ...(loaded.models || {}) },
    prices: { ...defaults.prices, ...(loaded.prices || {}) },
  };
}
