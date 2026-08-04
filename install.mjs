#!/usr/bin/env node
/** Copy this skill into the personal skills directory. */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// An allowlist, not an exclusion filter: the repo root also holds docs, tests,
// a README and .git, and a denylist quietly ships whatever it forgot to name.
const RUNTIME = ['SKILL.md', 'bin', 'lib'];

const src = path.dirname(fileURLToPath(import.meta.url));
const dest = path.join(os.homedir(), '.claude', 'skills', 'council');

await fs.rm(dest, { recursive: true, force: true });
await fs.mkdir(dest, { recursive: true });
for (const entry of RUNTIME) {
  await fs.cp(path.join(src, entry), path.join(dest, entry), { recursive: true });
}
console.log(`Installed council skill to ${dest}`);
