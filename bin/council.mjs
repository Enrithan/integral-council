#!/usr/bin/env node
/** Council CLI: fan out to several providers under different lenses. */

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assignLenses, parseLensMap } from '../lib/lenses.mjs';
import { mergeRegistry, councilHome, transcriptDir } from '../lib/config.mjs';
import { makeAsk } from '../lib/providers.mjs';
import { makeLocalAsk } from '../lib/local.mjs';
import {
  resolveMembers, registryFrom, makeKeyResolver, usableMembers,
  ENV_VAR_BY_TRANSPORT, MemberConfigError,
} from '../lib/members.mjs';
import { stage1, stage2, stage3 } from '../lib/stages.mjs';
import { estimateCost, projectCost, renderTerminal, renderTranscript } from '../lib/render.mjs';
import { makeFakeAsk } from '../lib/fake.mjs';
import { doctor, renderDoctor } from '../lib/doctor.mjs';

const USAGE = `usage: council "question" [options]

  --members <list>   default: claude,gpt,gemini
  --lens <map>       e.g. claude=contrarian,gpt=executor
  --no-lens          run members unstyled
  --review           enable anonymized peer review (extra calls)
  --chairman <name>  default: claude; "none" prints the raw opinions unsynthesized,
                     for when you want to chair it yourself
  --context <path>   prepend a file as background (repeatable). The council
                     reads no project files on its own, so anything it needs
                     to know must arrive this way or in the question
  --no-brief         skip the standing briefs, for a clean-room answer
  --full             print every section and raw opinion
  --out <path>       transcript destination
  --timeout <ms>     per-call timeout (default 120000)
  --max-tokens <n>   output budget per call (default 4000; Gemini 3.x spends
                     part of it on hidden reasoning, so a low cap truncates)
  --max-cost <usd>   refuse to run if the worst case exceeds this
  --warn-cost <usd>  warn, but proceed, above this
  --doctor           verify keys and list available models
  --dry-run          fake providers; no network, no cost`;

export function parseArgs(argv) {
  const o = {
    question: null, members: ['claude', 'gpt', 'gemini'], lensOverride: null,
    noLens: false, review: false, chairman: 'claude', full: false, out: null,
    timeoutMs: 120000, dryRun: false, doctor: false,
    maxTokens: 4000, maxCost: null, warnCost: null, context: [], noBrief: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[i += 1];
    if (a === '--members') o.members = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--lens') o.lensOverride = parseLensMap(next());
    else if (a === '--no-lens') o.noLens = true;
    else if (a === '--review') o.review = true;
    else if (a === '--chairman') o.chairman = next();
    else if (a === '--full') o.full = true;
    else if (a === '--out') o.out = next();
    else if (a === '--context') o.context.push(next());
    else if (a === '--no-brief') o.noBrief = true;
    else if (a === '--timeout') o.timeoutMs = Number(next());
    else if (a === '--max-tokens') o.maxTokens = Number(next());
    else if (a === '--max-cost') o.maxCost = Number(next());
    else if (a === '--warn-cost') o.warnCost = Number(next());
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--doctor') o.doctor = true;
    else if (!a.startsWith('--') && o.question === null) o.question = a;
  }
  return o;
}

async function defaultWriteTranscript(body, outPath) {
  const target = outPath || path.join(
    transcriptDir(path.basename(process.cwd())),
    `${new Date().toISOString().replace(/[:.]/g, '-')}.md`,
  );
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, body, 'utf8');
  return target;
}

/**
 * Standing briefs: the background the council always has. The global one holds
 * the business; the project one holds whatever is specific to the directory you
 * are standing in. Both are opt-in by existing — nothing is scanned or guessed.
 */
async function loadBriefs(cwd = process.cwd()) {
  const candidates = [
    { label: 'global brief', file: path.join(councilHome(), 'context.md') },
    { label: 'project brief', file: path.join(cwd, '.council', 'context.md') },
  ];
  const found = [];
  for (const { label, file } of candidates) {
    const body = await fs.readFile(file, 'utf8').catch(() => null);
    if (body && body.trim()) found.push({ label, body });
  }
  return found;
}

async function loadJson(name) {
  try {
    return JSON.parse(await fs.readFile(path.join(councilHome(), name), 'utf8'));
  } catch (e) {
    // A malformed file must not be mistaken for an absent one: silently
    // ignoring a typo would run a council the user did not configure.
    if (e.code === 'ENOENT') return null;
    throw new MemberConfigError(`${name}: ${e.message}`);
  }
}

export async function run(options, deps = {}) {
  const {
    env = process.env,
    configText = null,
    fetchImpl = fetch,
    askFactory = null,
    writeTranscript = defaultWriteTranscript,
    membersFile = null,
    briefs = null,
  } = deps;

  const configFileText = configText ?? await fs.readFile(
    path.join(councilHome(), 'config.env'), 'utf8').catch(() => '');
  const keyFor = makeKeyResolver({ env, fileText: configFileText });

  let members; let lensTable; let registry;
  try {
    const resolved = resolveMembers(membersFile ?? await loadJson('members.json'));
    members = resolved.members;
    lensTable = resolved.lenses;
    // models.json still overrides model ids and prices, so an existing one keeps working.
    registry = mergeRegistry(registryFrom(members), await loadJson('models.json'));
  } catch (e) {
    if (e instanceof MemberConfigError) return { text: e.message, exitCode: 2 };
    throw e;
  }

  if (options.doctor) {
    const { results } = await doctor({ members, keyFor, fetchImpl });
    return { text: renderDoctor(results), exitCode: results.some((r) => !r.ok) ? 1 : 0 };
  }

  if (!options.question) return { text: USAGE, exitCode: 2 };

  const started = Date.now();
  const notices = [];

  // Context is folded into the question itself, before anything else reads it.
  // Every member, the reviewers and the chairman therefore see exactly the same
  // background — a chairman that knew more than the members would synthesize
  // beyond what they said and attribute it to them.
  // Blocks are collected in reading order and joined once, so the standing
  // brief frames the per-run context rather than the other way round.
  const blocks = [];
  const contextNotes = [];
  const addBlock = (heading, label, body) => {
    contextNotes.push(`${label} (~${Math.ceil(body.length / 4)} tokens)`);
    blocks.push(`## ${heading}: ${label}\n\n${body.trim()}`);
  };

  // A standing brief is how the board already knows the business. It loads
  // automatically but is always announced: background the council reasons from
  // must never be invisible, or you cannot tell whether a claim came from your
  // brief or from the model inventing one.
  const briefSources = options.noBrief ? [] : (briefs ?? await loadBriefs());
  for (const b of briefSources) addBlock('Standing brief', b.label, b.body);

  for (const file of options.context || []) {
    let body;
    try {
      body = await fs.readFile(file, 'utf8');
    } catch (e) {
      return { text: `Cannot read --context file "${file}": ${e.message}`, exitCode: 2 };
    }
    if (!body.trim()) return { text: `--context file "${file}" is empty.`, exitCode: 2 };
    addBlock('Background', path.basename(file), body);
  }

  const question = blocks.length
    ? `${blocks.join('\n\n---\n\n')}\n\n---\n\n${options.question}`
    : options.question;
  if (contextNotes.length) notices.push(`context: ${contextNotes.join(', ')}`);

  const defaultLenses = Object.fromEntries(
    Object.entries(members).map(([n, d]) => [n, d.lens]));
  // "none" is a sentinel, not a member: it must never reach key resolution or
  // the ask factory, or the run fails asking for a NONE_API_KEY.
  const noChairman = options.chairman === 'none';
  const roster = noChairman
    ? [...new Set(options.members)]
    : [...new Set([...options.members, options.chairman])];

  let lensByMember;
  try {
    lensByMember = assignLenses(options.members, {
      lensOverride: options.lensOverride, noLens: options.noLens,
      lensTable, defaults: defaultLenses,
    });
  } catch (e) {
    return { text: e.message, exitCode: 2 };
  }

  // The budget gate sits above key resolution and every ask: a cap that only
  // reports after the calls have gone out is a receipt, not a cap.
  if (!options.dryRun && (options.maxCost !== null || options.warnCost !== null)) {
    const projected = projectCost({
      members: options.members, chairman: noChairman ? null : options.chairman,
      question, maxTokens: options.maxTokens, registry,
      review: options.review,
    });
    if (options.maxCost !== null && projected > options.maxCost) {
      return {
        text: `Refusing to run: worst case is about $${projected.toFixed(3)}, `
          + `over the --max-cost of $${options.maxCost.toFixed(3)}.\n`
          + 'Lower --max-tokens, drop a member, or raise --max-cost.',
        exitCode: 2,
      };
    }
    if (options.warnCost !== null && projected > options.warnCost) {
      notices.push(`! worst case about $${projected.toFixed(3)}, `
        + `over the --warn-cost of $${options.warnCost.toFixed(3)}`);
    }
  }

  const askByMember = {};
  if (options.dryRun) {
    for (const m of roster) askByMember[m] = makeFakeAsk(m);
  } else if (askFactory) {
    for (const m of roster) askByMember[m] = askFactory(m);
  } else {
    const unknown = roster.filter((m) => !members[m]);
    if (unknown.length) {
      return {
        text: [
          `Unknown member(s): ${unknown.join(', ')}.`,
          `Known: ${Object.keys(members).join(', ')}.`,
          'Add your own in ~/.council/members.json.',
        ].join('\n'),
        exitCode: 2,
      };
    }

    for (const m of roster) {
      const envVar = ENV_VAR_BY_TRANSPORT[members[m].transport];
      if (envVar && !keyFor(members[m].transport)) {
        const usable = usableMembers(members, keyFor);
        return {
          text: [
            `No API key for member "${m}". Set ${envVar} in the environment `
              + 'or in ~/.council/config.env.',
            usable.length
              ? `Members you can run right now: ${usable.join(', ')}`
              : 'No member is currently runnable. Run --doctor to see what is configured.',
          ].join('\n'),
          exitCode: 2,
        };
      }
    }
    for (const m of roster) {
      const def = members[m];
      askByMember[m] = def.transport === 'agy'
        ? makeLocalAsk(m, { model: registry.models[m] })
        : makeAsk(m, keyFor(def.transport), {
          fetchImpl, model: registry.models[m],
          maxTokens: options.maxTokens, transport: def.transport,
        });
    }
  }

  const opinions = await stage1({
    question, members: options.members, lensByMember, askByMember, lensTable,
  });
  let calls = options.members.length;

  const survivors = opinions.filter((o) => o.text && !o.error);
  if (survivors.length === 0) {
    const errs = opinions.map((o) => `${o.member}: ${o.error}`).join('\n');
    return { text: `Every council member failed.\n${errs}`, exitCode: 1 };
  }

  let reviews = []; let aggregate = [];
  if (options.review) {
    const r = await stage2({ question, opinions, askByMember });
    reviews = r.reviews; aggregate = r.aggregate;
    calls += survivors.length;
    // A ballot that fails to parse is dropped from the Borda count. Say so —
    // an aggregate quietly computed from fewer votes than it appears to have
    // is worse than no aggregate.
    for (const rev of reviews) {
      if (rev.text && rev.ranking.length === 0) {
        notices.push(`! ${rev.member}'s ranking could not be parsed; its vote was not counted`);
      }
    }
  }

  const s3 = noChairman
    ? { report: null, raw: null, error: null, usage: {} }
    : await stage3({
      question, opinions,
      chairmanAsk: askByMember[options.chairman], lensByMember,
    });
  if (!noChairman) calls += 1;

  const usageEntries = [
    ...opinions.map((o) => ({ model: registry.models[o.member], usage: o.usage })),
    ...reviews.map((r) => ({ model: registry.models[r.member], usage: r.usage })),
    ...(noChairman ? [] : [{ model: registry.models[options.chairman], usage: s3.usage }]),
  ];
  const cost = estimateCost(usageEntries, registry.prices);
  const elapsedMs = Date.now() - started;

  const transcriptPath = await writeTranscript(
    renderTranscript({
      question, opinions, reviews, aggregate, report: s3.report,
      meta: { calls, elapsedMs, cost, models: registry.models },
    }),
    options.out,
  );

  const text = renderTerminal({
    members: options.members, lensByMember, calls, elapsedMs, cost,
    report: s3.report, opinions, full: options.full || noChairman, transcriptPath,
    noChairman, notices,
  });
  return { text, exitCode: 0 };
}

// pathToFileURL is required for correctness on Windows: a hand-built
// `file://C:/...` string does not equal Node's `file:///C:/...` form.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { text, exitCode } = await run(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${text}\n`);
  process.exit(exitCode);
}
