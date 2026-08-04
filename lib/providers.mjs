/** The only module that speaks HTTP. Three vendor shapes, one contract. */

const ANTHROPIC_VERSION = '2023-06-01';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

/**
 * Members prefixed `or-` reach their model through OpenRouter instead of the
 * vendor's own API: one key and one bill, still genuinely different models.
 * OpenRouter speaks the OpenAI wire format, so these share that shape.
 */
export const isOpenRouter = (member) => String(member).startsWith('or-');

/** `gemini`, `gemini-flash`, `gemini-lite` — all one wire format and one key. */
export const isGemini = (member) => !isOpenRouter(member)
  && (member === 'gemini' || String(member).startsWith('gemini-'));

/**
 * A declared transport wins over the name. Built-in members keep working by
 * inference; a member from members.json says what it is, so it need not be
 * named to match a prefix.
 */
export function transportOf(member, declared = null) {
  if (declared) return declared;
  if (isOpenRouter(member)) return 'openrouter';
  if (isGemini(member)) return 'gemini';
  if (member === 'claude') return 'anthropic';
  if (member === 'gpt') return 'openai';
  return null;
}

export function buildRequest(member, {
  model, system, prompt, apiKey, maxTokens = 1200, transport = null,
}) {
  const t = transportOf(member, transport);
  if (t === 'openrouter') {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });
    return {
      url: `${OPENROUTER_BASE}/chat/completions`,
      init: {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
      },
    };
  }
  if (t === 'anthropic') {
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
  if (t === 'openai') {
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
  if (t === 'gemini') {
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
  throw new Error(`Unknown transport for member "${member}"`);
}

export function parseResponse(member, json, transport = null) {
  const t = transportOf(member, transport);
  if (t === 'openrouter') {
    const u = json.usage || {};
    return {
      text: ((json.choices || [])[0]?.message?.content || '').trim(),
      usage: { inputTokens: u.prompt_tokens || 0, outputTokens: u.completion_tokens || 0 },
    };
  }
  if (t === 'anthropic') {
    const u = json.usage || {};
    return {
      text: (json.content || []).map((c) => c.text || '').join('').trim(),
      usage: { inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0 },
    };
  }
  if (t === 'openai') {
    const u = json.usage || {};
    return {
      text: ((json.choices || [])[0]?.message?.content || '').trim(),
      usage: { inputTokens: u.prompt_tokens || 0, outputTokens: u.completion_tokens || 0 },
    };
  }
  if (t === 'gemini') {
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
  throw new Error(`Unknown transport for member "${member}"`);
}

const openRouterModels = (apiKey) => ({
  url: `${OPENROUTER_BASE}/models`,
  init: { headers: { Authorization: `Bearer ${apiKey}` } },
});

const geminiModels = (apiKey) => ({
  url: `${GEMINI_BASE}/models?key=${encodeURIComponent(apiKey)}&pageSize=1000`,
  init: {},
});

/** Keyed by transport so a member from members.json is checkable too. */
export const MODELS_ENDPOINT = {
  openrouter: openRouterModels,
  gemini: geminiModels,
  anthropic: (apiKey) => ({
    url: 'https://api.anthropic.com/v1/models?limit=1000',
    init: { headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION } },
  }),
  openai: (apiKey) => ({
    url: 'https://api.openai.com/v1/models',
    init: { headers: { Authorization: `Bearer ${apiKey}` } },
  }),
};

export function parseModelList(transport, json) {
  if (transport === 'gemini') {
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
  fetchImpl = fetch, model, maxTokens = 1200, retryDelayMs = 2000, transport = null,
} = {}) {
  return async function ask({ system = '', prompt, timeoutMs = 120000 } = {}) {
    const started = Date.now();
    const attempt = async () => {
      const { url, init } = buildRequest(member,
        { model, system, prompt, apiKey, maxTokens, transport });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { ...init, signal: controller.signal });
        if (!res.ok) {
          const body = redact(await res.text().catch(() => ''), apiKey);
          return { retryable: res.status === 429 || res.status >= 500,
                   error: `HTTP ${res.status}: ${body.slice(0, 200)}` };
        }
        return { ok: parseResponse(member, await res.json(), transport) };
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
