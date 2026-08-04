/**
 * A second transport: a locally installed agent CLI instead of an HTTP API.
 *
 * `agy` (the Antigravity CLI) authenticates with the user's Google account via
 * OAuth, so these members run on an existing subscription and cost nothing per
 * call — and it exposes Claude, Gemini and GPT-family models, which makes a
 * genuinely multi-vendor council available without a single API key.
 *
 * providers.mjs stays the only module that speaks HTTP; this one speaks
 * subprocess. Both produce the same ask() contract, so no stage can tell them
 * apart.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';

export const isLocal = (member) => String(member).startsWith('agy-');

/** Where the Antigravity installer puts the CLI on Windows. */
export function defaultAgyPath(env = process.env) {
  const base = env.LOCALAPPDATA
    || (env.HOME ? path.join(env.HOME, 'AppData', 'Local') : '');
  return path.join(base, 'agy', 'bin', 'agy.exe');
}

/**
 * `--print` takes a single prompt with no separate system channel, so the lens
 * has to be folded into the prompt body.
 */
export function buildArgs({ model, system, prompt }) {
  const body = system ? `${system}\n\n---\n\n${prompt}` : prompt;
  return ['--model', model, '--print', body];
}

export function makeLocalAsk(member, {
  model, agyPath = defaultAgyPath(), spawnImpl = spawn,
} = {}) {
  return async function ask({ system = '', prompt, timeoutMs = 180000 } = {}) {
    const started = Date.now();
    const args = buildArgs({ model, system, prompt });

    return new Promise((resolve) => {
      const done = (r) => resolve({
        usage: { inputTokens: 0, outputTokens: 0 },
        latencyMs: Date.now() - started,
        ...r,
      });

      let child;
      try {
        // No shell: the question reaches the process as one argv entry, so a
        // question containing shell metacharacters cannot become a command.
        child = spawnImpl(agyPath, args, { shell: false });
      } catch (e) {
        return done({ text: null, error: `could not start ${member}: ${e.message}` });
      }

      // Collect raw bytes and decode once at the end. Concatenating chunks as
      // strings corrupts any multi-byte character that straddles a chunk
      // boundary — an em-dash arriving in two pieces became "???".
      const outChunks = []; const errChunks = [];
      let settled = false;
      const finish = (r) => { if (!settled) { settled = true; done(r); } };

      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* already gone */ }
        finish({ text: null, error: `timed out after ${timeoutMs}ms` });
      }, timeoutMs);

      child.stdout?.on('data', (d) => outChunks.push(Buffer.from(d)));
      child.stderr?.on('data', (d) => errChunks.push(Buffer.from(d)));
      child.on('error', (e) => {
        clearTimeout(timer);
        finish({ text: null, error: `could not start ${member}: ${e.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const text = Buffer.concat(outChunks).toString('utf8').trim();
        if (code !== 0) {
          const err = Buffer.concat(errChunks).toString('utf8').trim();
          return finish({ text: null,
                          error: `${member} exited ${code}: ${err.slice(0, 200)}` });
        }
        if (!text) return finish({ text: null, error: `${member} returned no output` });
        finish({ text, error: null });
      });
    });
  };
}
