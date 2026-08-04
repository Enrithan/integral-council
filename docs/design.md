# LLM Council as a Global Claude Code Skill

**Date:** 2026-08-03
**Status:** Approved design, ready for implementation planning

## Purpose

Make multi-model second opinions available from any project directory, invoked inline in Claude Code, calling Anthropic, OpenAI, and Google APIs directly with the user's own developer keys.

The value being bought is **surfaced disagreement**, not a blended answer. When independent models diverge, that marks uncertainty a single model would have delivered in the same confident tone as everything else. The design therefore treats disagreement as the headline output and synthesis as secondary.

Diversity is pursued on **two independent axes at once**:

- **Different models** — different training corpora and architectures, so factual errors and hallucinations are uncorrelated. One model's invented citation is not reproduced by the others.
- **Different reasoning stances** — each member is assigned a distinct analytical lens, so the council attacks the question from genuinely different directions rather than producing three polite paraphrases.

Either axis alone is weaker. Personas on a single base model share that model's blind spots completely: if it believes something false, every persona believes it and they agree with each other confidently. Multiple models without assigned stances converge on the same safe framing. Combining both costs nothing extra — the lens is a system prompt, not an additional call.

## Non-goals

- No web UI. The existing FastAPI + React app in this repo is untouched and keeps using OpenRouter.
- No automatic inclusion of project files. Claude Code already reads files and folds relevant context into the question; auto-stuffing a repo would inflate all calls.
- Not a replacement for asking one model. Routine coding, factual lookups, and iterative work should not invoke this.

## Design decisions and rationale

Three decisions depart from the original llm-council behavior, each driven by a specific weakness:

**Peer review (stage 2) is opt-in, not default.** LLM-as-judge carries verbosity bias, self-preference, and position bias. Anonymizing model identities defeats brand favoritism only. The stage roughly doubles cost for the least trustworthy signal in the pipeline. Enabled with `--review`.

**Default council size is 3, not 4** — one member per provider, each carrying a different lens. Three is the smallest council that covers the full triangle of fundamentals, attack, and execution. A fourth adds cost faster than insight.

**Disagreement is rendered above the synthesis.** A chairman that blends answers averages away dissent — destroying the signal the council was paid to produce.

Combined effect with review off: 4 calls, roughly $0.03 per question, and about half the latency of the full four-member, three-stage pipeline.

## Advisor lenses

Each member receives a lens as its system prompt, instructing it to argue its angle fully rather than hedge toward balance. Hedging is what makes multi-model output read as three paraphrases of the same cautious answer; the synthesis stage is where balance is restored.

| Lens | Default provider | Posture |
|---|---|---|
| First principles | `claude` | Strip the question to fundamentals and rebuild from base truths. Reject inherited assumptions. |
| Contrarian | `gpt` | Assume a fatal flaw exists and hunt it. Name the question being avoided. |
| Executor | `gemini` | Judge by what ships. What breaks in practice, what it costs, what to do first. |

Two further lenses are available for larger councils: **Expansionist** (what does this look like at ten times the scale or ambition) and **Outsider** (how does an unrelated field solve this shape of problem).

Lens-to-provider assignment is a default, not a coupling. `--lens` reassigns, and `--no-lens` runs members unstyled for a pure model-diversity comparison — which also makes the effect of the lenses measurable rather than assumed.

## Architecture

Installed at `~/.claude/skills/council/`, alongside the user's existing personal skills.

```
~/.claude/skills/council/
  SKILL.md              trigger conditions + usage for Claude
  bin/council.mjs       CLI entry: arg parsing, orchestration, exit codes
  lib/config.mjs        key resolution, model registry, price table
  lib/providers.mjs     three API adapters behind one contract
  lib/stages.mjs        council stages; no HTTP knowledge
  lib/render.mjs        terminal output + transcript formatting
  test/*.test.mjs       node --test suites
```

**Zero runtime dependencies.** Node 24 (confirmed present) provides global `fetch`. No `npm install`, no venv, no uv — the skill runs from any directory with nothing to bootstrap. This is a deliberate response to the uv managed-Python failure already encountered on this machine.

### Module boundaries

`lib/providers.mjs` is the only module that knows HTTP exists. Each adapter normalizes one vendor's shape to a single contract:

```js
ask({ model, system, prompt, timeoutMs }) → { text, usage: {inputTokens, outputTokens}, error }
```

The three shapes it absorbs:

| Provider | Endpoint | Auth | Response path |
|---|---|---|---|
| Anthropic | `POST /v1/messages` | `x-api-key` + `anthropic-version` header | `content[0].text` |
| OpenAI | `POST /v1/chat/completions` | `Authorization: Bearer` | `choices[0].message.content` |
| Gemini | `POST /v1beta/models/{m}:generateContent` | `key` query param | `candidates[0].content.parts[0].text` |

Anthropic additionally requires `max_tokens`. Adding a fourth provider means one new adapter and one registry entry; nothing else changes.

`lib/stages.mjs` holds the logic worth preserving from [backend/council.py](../../../backend/council.py) — anonymization and rank aggregation — and is pure with respect to I/O, taking an injected `ask` function. This is what makes zero-cost testing possible.

## Data flow

**Stage 1 — first opinions.** The question goes to each member in parallel, each with its assigned lens as the system prompt and an explicit instruction to commit to its angle rather than hedge. Responses are capped at roughly 150–300 words: long enough to be substantive, short enough that three of them plus the synthesis stay readable in a terminal. Collect `{member, lens, text, error, latencyMs, usage}`.

**Stage 2 — peer review (only with `--review`).** Each member receives the others' answers labeled `Response A`, `Response B`, … in shuffled order with identities stripped, and ranks them on accuracy and insight with brief justification. Rankings are aggregated by Borda count.

**Stage 3 — synthesis.** The chairman receives the question and all answers **under anonymized labels**, and returns markdown under five fixed headings:

```
## Where they agree
## Where they conflict
## Blind spots caught
## Recommendation
## Do this first
```

The final two headings are the point of the whole exercise. A council that ends on a balanced summary has handed the decision back to the user unchanged; ending on a single concrete next action is what converts three opinions into something usable. `Blind spots caught` captures items raised by only one member and not contradicted by the others — the highest-value output of a multi-model run, since it is precisely what a single model would have silently omitted.

Labels are mapped back to real model names only after the response returns. This preserves anti-favoritism during synthesis while still allowing the output to attribute each dissenting position to the model and lens that held it.

Heading parsing is lenient; if the chairman omits the structure, the raw response is printed with a warning rather than failing.

## Output

Default output is deliberately compact, because every line enters the Claude Code context window on every invocation:

```
COUNCIL · claude/first-principles, gpt/contrarian, gemini/executor
4 calls · 14.2s · ~$0.031 est.

## Where they conflict
- <attributed bullets: which model, which lens, which position>

## Blind spots caught
- <raised by one member, uncontested by the others>

## Recommendation
<synthesis>

## Do this first
<single concrete action>

Full transcript: ~/.council/transcripts/<project>/2026-08-03-181500.md
```

`Where they agree` is deliberately omitted from default output and kept in the transcript — agreement is the least informative section and the most verbose. When members fully agree, the conflict section collapses to one line. `--full` prints every raw response and every section inline.

The complete transcript — all prompts, all responses, all rankings, timings, token counts — is always written to disk regardless of what is printed. Transcripts default to `~/.council/transcripts/<project-name>/` rather than the working directory, so the skill never pollutes a project tree and never requires editing a `.gitignore`. `--out` overrides.

## Configuration

Keys resolve in order: environment variables `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, then `~/.council/config.env` (`KEY=VALUE` lines). Project-level `.env` files are deliberately **not** read, to avoid picking up unrelated or wrong project credentials.

Keys are never printed, never written to transcripts, and never included in error messages — errors name the missing variable only.

### Model registry

Model IDs are not hardcoded from memory. Two of four IDs in this repo's OpenRouter config were already dead on arrival, and the direct APIs use different identifiers than OpenRouter does.

`--doctor` queries each provider's models endpoint with the user's key, reports what is actually available, verifies each key with a 1-token request, and writes verified defaults to `~/.council/models.json`. That file also carries the per-model price table used for cost estimates, so prices can be corrected without a code change.

## CLI

Members are referred to by fixed aliases: `claude` (Anthropic), `gpt` (OpenAI), `gemini` (Google). An alias resolves to the verified default model ID for that provider in `~/.council/models.json`; an explicit model ID may be given instead of an alias.

The default chairman, `claude`, also sits on the council, so it synthesizes a set containing its own answer. This is accepted rather than overlooked: anonymized labels mean it cannot identify which answer is its own, and adding a fourth non-member model purely to chair would raise cost by 25% for a marginal gain. `--chairman` reassigns it for anyone who disagrees.

```
council "question"
  --members <list>    default: claude,gpt,gemini
  --lens <map>        override assignment, e.g. claude=contrarian,gpt=executor
  --no-lens           run members unstyled (model diversity only)
  --review            enable stage 2 peer review (default off)
  --chairman <name>   default: claude
  --full              print all raw responses and all sections inline
  --out <path>        transcript destination
  --timeout <ms>      per-call timeout (default 120000)
  --doctor            verify keys, list models, write models.json
  --dry-run           fake providers; no network, no cost
```

## Error handling

Failures are isolated per member. A provider that errors is marked failed in the output, and the council proceeds with the survivors — one dead key must not kill the run.

- Per-call timeout, default 120s, with one retry on 429 or 5xx after a 2s backoff
- At least one surviving member: continue, report the failure inline
- Zero surviving members: exit 1, printing one error line per provider
- Chairman fails: fall back to printing member answers raw, with a warning; exit 0, since the opinions still have value
- Requested member has no key: exit 2 naming the missing environment variable

## Testing

`--dry-run` substitutes a fake provider returning canned, deliberately divergent answers. This exercises stage sequencing, anonymization, Borda aggregation, disagreement rendering, and transcript writing at zero cost and with no network. It is the primary development loop.

Unit suites under `node --test` (built in, no dependencies) cover:

- Borda count aggregation, including ties and partial rankings
- Anonymization label mapping, asserting a clean round-trip back to real names
- Ranking parser against malformed and partial model output
- Config resolution order, including the rule that project `.env` is ignored
- Heading parser fallback when the chairman omits structure
- Lens assignment: defaults, `--lens` overrides, `--no-lens`, and rejection of an unknown lens name

`--doctor` serves as the live smoke test, costing one token per provider.

## SKILL.md triggering

Triggering is a cost-control mechanism, not a convenience. Every run bills four calls across three accounts, so a vague description that fires on any question containing the word "should" is a direct financial bug. The `description` frontmatter therefore specifies three tiers explicitly, with examples on both sides of the line:

**Always trigger** on an explicit request for the council: "council this", "run this past the council", "pressure-test this", "stress-test this", "get me a second opinion", "what would other models say".

**Trigger when a genuine tradeoff is present** — a real decision with stakes and more than one defensible option: "should I do X or Y", "which approach", "am I missing something here", "is this the right call", "I keep going back and forth".

**Never trigger** on factual lookups, routine coding, quick yes/no questions, anything iterative, or a "should I" with no real tension behind it. The distinction is stakes and genuine uncertainty, not sentence shape: *"should I use tabs or spaces"* is not a council question, while *"should we migrate off this database before or after the launch"* is.

The description must also state the cost per run, so the decision to invoke is made knowingly rather than by reflex.

## Risks accepted

**Consensus is not correctness.** If two members are confidently wrong and one is right, the council will likely produce the wrong answer carrying majority confidence. Rendering disagreement prominently mitigates but does not eliminate this. Users must treat agreement as weak evidence, not proof.

**Model convergence.** Frontier models have grown similar; on ordinary questions the members would often agree trivially. Assigned lenses are the main defense — they force divergence in approach even where the underlying knowledge overlaps. Tight triggering keeps the cost of the remaining trivial-agreement cases low.

**Lenses can manufacture false disagreement.** A member told to be contrarian will find something to object to even when the proposal is sound, which risks dressing up a non-issue as a genuine conflict. This is the mirror image of the convergence risk and is accepted deliberately: a spurious objection is cheap to dismiss when read, whereas a real flaw that no member was looking for is expensive to miss. `--no-lens` exists partly to check a suspicious result against an unstyled run.

**Provider API drift.** Three vendors' shapes must be maintained instead of one. Isolating all HTTP in a single adapter module keeps the blast radius to one file, and `--doctor` detects ID rot before a run fails.

## Prior art

Two implementations informed this design.

[karpathy/llm-council](https://github.com/karpathy/llm-council) contributes the three-stage pipeline and the anonymized peer review, routed through OpenRouter with a web UI. Its author states it is unsupported and will not be improved.

[tenfoldmarc/llm-council-skill](https://github.com/tenfoldmarc/llm-council-skill) contributes the packaging insight — a council as a Claude Code skill rather than an app — along with the disciplined trigger taxonomy and the action-oriented report shape. It runs five Claude sub-agents with different personas and makes **no external API calls of any kind**, so it varies stance without varying model; its members share one base model's blind spots entirely. This design takes its structural lessons and supplies the model diversity it lacks.

That repository carries **no license file**, meaning all rights are reserved by default. Its concepts inform this work; none of its text is copied. All prompts, headings, and documentation here are written independently.

## Out of scope for this iteration

Streaming output, conversation history across invocations, and using the existing OpenRouter key as a fourth adapter. The last is a natural follow-up: the OpenRouter key already works and would add a fourth opinion without a fourth billing relationship.
