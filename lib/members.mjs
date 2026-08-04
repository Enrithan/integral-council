/**
 * The member table: one place that says, for every council member, how to
 * reach it, which model to ask, what it costs and which lens it wears.
 *
 * Built-in members are derived from the defaults; ~/.council/members.json can
 * add or override any of them without touching code. Transport is a declared
 * property here rather than something inferred from a name prefix, which is
 * what lets a user add a member the code has never heard of.
 */

import { DEFAULT_REGISTRY, parseEnvFile } from './config.mjs';
import { DEFAULT_LENS_BY_MEMBER, LENSES } from './lenses.mjs';
import { isOpenRouter, isGemini } from './providers.mjs';
import { isLocal } from './local.mjs';

export const ENV_VAR_BY_TRANSPORT = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  agy: null, // authenticates through the local CLI's own OAuth session
};

export const TRANSPORTS = Object.keys(ENV_VAR_BY_TRANSPORT);

export class MemberConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MemberConfigError';
  }
}

/** How a built-in member's name implies its transport. */
function inferTransport(member) {
  if (isLocal(member)) return 'agy';
  if (isOpenRouter(member)) return 'openrouter';
  if (isGemini(member)) return 'gemini';
  if (member === 'claude') return 'anthropic';
  if (member === 'gpt') return 'openai';
  return null;
}

export function builtinMembers() {
  const out = {};
  for (const [member, model] of Object.entries(DEFAULT_REGISTRY.models)) {
    const transport = inferTransport(member);
    if (!transport) continue;
    out[member] = {
      transport,
      model,
      lens: DEFAULT_LENS_BY_MEMBER[member] || null,
      price: DEFAULT_REGISTRY.prices[model] || { inPerM: 0, outPerM: 0 },
    };
  }
  return out;
}

/**
 * Validate a parsed members.json. Rejects loudly rather than silently
 * half-configuring a member: a typo'd transport that fell through to a default
 * would send the question to the wrong vendor.
 */
export function validateMembersFile(data, { knownLenses = LENSES } = {}) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new MemberConfigError('members.json must be a JSON object');
  }
  const lenses = {};
  for (const [key, def] of Object.entries(data.lenses || {})) {
    if (!def || typeof def.system !== 'string' || !def.system.trim()) {
      throw new MemberConfigError(`lens "${key}" needs a non-empty "system" string`);
    }
    lenses[key] = { label: def.label || key, system: def.system };
  }

  const allLenses = { ...knownLenses, ...lenses };
  const members = {};
  for (const [name, def] of Object.entries(data.members || {})) {
    if (!def || typeof def !== 'object') {
      throw new MemberConfigError(`member "${name}" must be an object`);
    }
    if (!TRANSPORTS.includes(def.transport)) {
      throw new MemberConfigError(
        `member "${name}" has transport "${def.transport}"; valid: ${TRANSPORTS.join(', ')}`);
    }
    if (typeof def.model !== 'string' || !def.model.trim()) {
      throw new MemberConfigError(`member "${name}" needs a "model" string`);
    }
    if (def.lens != null && !allLenses[def.lens]) {
      throw new MemberConfigError(
        `member "${name}" uses unknown lens "${def.lens}"; `
        + `define it under "lenses" or use one of: ${Object.keys(allLenses).join(', ')}`);
    }
    members[name] = {
      transport: def.transport,
      model: def.model,
      lens: def.lens ?? null,
      price: def.price || { inPerM: 0, outPerM: 0 },
    };
  }
  return { members, lenses };
}

/** Built-ins, then the user's file on top. A user entry wins outright. */
export function resolveMembers(fileData = null) {
  const members = builtinMembers();
  let lenses = { ...LENSES };
  if (fileData) {
    const parsed = validateMembersFile(fileData, { knownLenses: lenses });
    lenses = { ...lenses, ...parsed.lenses };
    Object.assign(members, parsed.members);
  }
  return { members, lenses };
}

/**
 * Resolve keys by transport rather than by member name. A member invented in
 * members.json appears in no member-keyed table, so name-based lookup would
 * leave it keyless however well the environment is configured.
 *
 * The environment wins; ~/.council/config.env fills the gaps. Project-level
 * .env files are deliberately never consulted, so running the council inside a
 * repo cannot pick up that repo's credentials.
 */
export function makeKeyResolver({ env = {}, fileText = '' } = {}) {
  const fromFile = parseEnvFile(fileText);
  return function keyFor(transport) {
    const envVar = ENV_VAR_BY_TRANSPORT[transport];
    if (!envVar) return null; // agy: authenticated by the local CLI itself
    return (env[envVar] || '').trim() || (fromFile[envVar] || '').trim() || null;
  };
}

/** Members that could actually run right now, for pointing the user somewhere. */
export function usableMembers(members, keyFor) {
  return Object.entries(members)
    .filter(([, def]) => !ENV_VAR_BY_TRANSPORT[def.transport] || keyFor(def.transport))
    .map(([name]) => name);
}

/** The registry shape the cost estimator already understands. */
export function registryFrom(members) {
  const models = {}; const prices = {};
  for (const [name, def] of Object.entries(members)) {
    models[name] = def.model;
    prices[def.model] = def.price;
  }
  return { models, prices };
}
