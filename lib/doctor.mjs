/** Live verification of keys and discovery of real model IDs. */

import { MODELS_ENDPOINT, parseModelList } from './providers.mjs';
import { ENV_VAR_BY_TRANSPORT } from './members.mjs';

/**
 * Probe one endpoint per configured transport, then report which members it
 * carries. Probing transports rather than member names means a member invented
 * in members.json is checked like any other — and four OpenRouter members cost
 * one request instead of four identical ones.
 */
export async function doctor({ members, keyFor, fetchImpl = fetch }) {
  const byTransport = new Map();
  for (const [name, def] of Object.entries(members)) {
    if (!byTransport.has(def.transport)) byTransport.set(def.transport, []);
    byTransport.get(def.transport).push(name);
  }

  const results = await Promise.all([...byTransport.entries()].map(
    async ([transport, names]) => {
      const base = { transport, members: names.sort(), models: [] };

      // agy owns its own OAuth session and exposes no HTTP model listing.
      if (!ENV_VAR_BY_TRANSPORT[transport]) {
        return { ...base, ok: true, error: null, note: 'local CLI, no API key needed' };
      }
      const apiKey = keyFor(transport);
      if (!apiKey) {
        return { ...base, ok: false, error: `no ${ENV_VAR_BY_TRANSPORT[transport]} set` };
      }
      const endpoint = MODELS_ENDPOINT[transport];
      if (!endpoint) return { ...base, ok: true, error: null, note: 'no model listing available' };

      const { url, init } = endpoint(apiKey);
      try {
        const res = await fetchImpl(url, init);
        if (!res.ok) {
          const body = String(await res.text().catch(() => '')).split(apiKey).join('[redacted]');
          return { ...base, ok: false, error: `HTTP ${res.status}: ${body.slice(0, 160)}` };
        }
        return { ...base, ok: true, error: null,
                 models: parseModelList(transport, await res.json()) };
      } catch (e) {
        return { ...base, ok: false,
                 error: String(e.message).split(apiKey).join('[redacted]') };
      }
    },
  ));
  return { results: results.sort((a, b) => a.transport.localeCompare(b.transport)) };
}

export function renderDoctor(results) {
  const out = ['COUNCIL DOCTOR', ''];
  for (const r of results) {
    const detail = r.ok ? (r.note || `${r.models.length} models available`) : r.error;
    out.push(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.transport} — ${detail}`);
    out.push(`      members: ${r.members.join(', ')}`);
    if (r.ok && r.models.length) out.push(`      sample: ${r.models.slice(0, 6).join(', ')}`);
  }
  if (!results.length) out.push('No members configured.');
  return out.join('\n');
}
