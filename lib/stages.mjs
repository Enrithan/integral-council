/** The council stages. Pure with respect to I/O: ask() is always injected. */

import { LENSES } from './lenses.mjs';

/** Stage 1 — every member answers independently, in parallel. */
export async function stage1({
  question, members, lensByMember, askByMember, maxWords = 300, lensTable = LENSES,
}) {
  const prompt = `A decision has been brought to the council:\n\n---\n${question}\n---\n\n`
    + `Give your answer from your assigned perspective in at most ${maxWords} words.`;

  return Promise.all(members.map(async (member) => {
    const lens = lensByMember[member] || null;
    const system = lens ? lensTable[lens].system : '';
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

  // With no header, only the explicit form is trustworthy: a lone capital
  // somewhere in prose is not a vote.
  if (idx < 0) return [...new Set(s.match(/Response [A-H]/g) || [])];

  // Inside a declared ranking block the model has told us every line is a
  // vote, so the shortened forms it actually emits — "A", "1. A", "**A**" —
  // are safe to read. Missing these silently dropped a member's whole ballot
  // from the Borda count, which is worse than any parse error.
  const found = [];
  for (const line of s.slice(idx).split(/\r?\n/)) {
    const explicit = line.match(/Response ([A-H])\b/);
    const bare = line.match(/^\s*(?:\d+[.)]\s*)?\**([A-H])\**[.,:]?\s*$/);
    if (explicit) found.push(`Response ${explicit[1]}`);
    else if (bare) found.push(`Response ${bare[1]}`);
  }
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
    const name = lens ? `${member} (${lens})` : member;
    out = out.split(label).join(name);

    // Chairmen frequently shorten "Response A" to a bare or bolded "A", which
    // would otherwise leave the report unattributed — the one thing the
    // conflict section exists to provide. Match only a lone capital that is
    // bolded or delimited, so ordinary prose containing "A" is untouched.
    const letter = label.slice(-1);
    out = out.replace(new RegExp(`\\*\\*${letter}\\*\\*`, 'g'), `**${name}**`);
    out = out.replace(new RegExp(`(^|[\\s(])${letter}(?=[\\s,.:;)'’]|$)`, 'gm'), `$1${name}`);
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
    + 'Refer to advisors only by their labels, and always write a label in full — '
    + '"Response A", never a bare "A". Under "Blind spots caught", list points '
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
