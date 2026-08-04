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

/** Crude but stable: ~4 characters per token, good enough to gate on. */
export const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

/**
 * Worst-case cost of a run, computed before any call is made, by assuming
 * every member spends its entire output budget. A hard cap has to be an upper
 * bound or it is not a cap — under-estimating would let a run exceed the
 * ceiling the user set.
 */
export function projectCost({
  members, chairman, question, maxTokens, registry, review = false,
}) {
  const price = (member) => registry.prices[registry.models[member]]
    || { inPerM: 0, outPerM: 0 };
  const cost = (member, inTok, outTok) => {
    const p = price(member);
    return (inTok / 1e6) * p.inPerM + (outTok / 1e6) * p.outPerM;
  };

  const qTok = estimateTokens(question) + 200; // question plus lens preamble
  let total = members.reduce((sum, m) => sum + cost(m, qTok, maxTokens), 0);

  // Later stages read every opinion, so their input grows with the council.
  const digestTok = qTok + members.length * maxTokens;
  if (review) total += members.reduce((sum, m) => sum + cost(m, digestTok, maxTokens), 0);
  if (chairman && chairman !== 'none') total += cost(chairman, digestTok, maxTokens);
  return total;
}

function memberTag(member, lens) {
  return lens ? `${member}/${lens}` : member;
}

export function renderTerminal({
  members, lensByMember, calls, elapsedMs, cost, report, opinions, full = false,
  transcriptPath = null, noChairman = false, notices = [],
}) {
  const out = [];
  const roster = members.map((m) => memberTag(m, lensByMember[m])).join(', ');
  out.push(`COUNCIL · ${roster}`);
  out.push(`${calls} calls · ${(elapsedMs / 1000).toFixed(1)}s · ~$${cost.toFixed(3)} est.`);

  for (const n of notices) out.push(n);
  const failed = (opinions || []).filter((o) => o.error);
  for (const f of failed) out.push(`! ${f.member} failed: ${f.error}`);
  out.push('');

  if (noChairman) {
    out.push('No chairman was run. The opinions below are unsynthesized —');
    out.push('read them and do the synthesis yourself.', '');
  } else if (!report) {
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
