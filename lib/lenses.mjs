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
  // A one-vendor council leans harder on the lenses for its diversity, so these
  // deliberately take the three most opposed stances.
  'gemini-flash': 'contrarian',
  'gemini-lite': 'first-principles',
  // Same lens per vendor, whether reached over HTTP or the local agy CLI.
  'agy-claude': 'first-principles',
  'agy-gpt': 'contrarian',
  'agy-gemini': 'executor',
  'agy-opus': 'expansionist',
  // Same lens per vendor, whether reached directly or through OpenRouter.
  'or-claude': 'first-principles',
  'or-gpt': 'contrarian',
  'or-gemini': 'executor',
  'or-grok': 'expansionist',
};

export class UnknownLensError extends Error {
  constructor(lensKey, lensTable = LENSES) {
    super(`Unknown lens "${lensKey}". Valid lenses: ${Object.keys(lensTable).join(', ')}`);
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
export function assignLenses(members, {
  lensOverride = null, noLens = false, lensTable = LENSES, defaults = DEFAULT_LENS_BY_MEMBER,
} = {}) {
  const out = {};
  for (const member of members) {
    if (noLens) { out[member] = null; continue; }
    const chosen = (lensOverride && lensOverride[member]) || defaults[member] || null;
    if (chosen !== null && !lensTable[chosen]) throw new UnknownLensError(chosen, lensTable);
    out[member] = chosen;
  }
  return out;
}
