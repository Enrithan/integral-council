# Council

Ask several models the same question — each under a different reasoning stance —
then report **where they disagree**.

A single model gives you one perspective with the confidence of many. A council
gives you the disagreement, which is the part that carries information.

```bash
node ~/.claude/skills/council/bin/council.mjs "should we migrate the database before or after launch?"
```

```
COUNCIL · agy-claude/first-principles, agy-gpt/contrarian, agy-gemini/executor
7 calls · 68.1s · ~$0.000 est.

## Where they conflict
...

## Blind spots caught
...

## Recommendation

## Do this first
```

Agreement is deliberately kept out of the terminal output and left in the
transcript. Three models can be confidently wrong together, and a council that
agrees wrongly does so with more apparent authority than one model would.

## How it works

1. **Independent opinions.** Every member answers in parallel, each under an
   assigned lens — first-principles, contrarian, executor, expansionist or
   outsider. Diversity comes from two axes at once: different vendors *and*
   different reasoning postures.
2. **Blind peer review** (`--review`). Members rank each other's answers with
   the authors' identities stripped, so nobody can play favourites. Ranks are
   aggregated by Borda count.
3. **Synthesis.** A chairman reads every answer — still anonymised — and writes
   the report. Identities are restored only afterwards, so the synthesis is
   unbiased but the conclusions are still attributable.

## Install

Node 24+. No dependencies, no build, no `npm install`.

```bash
node install.mjs
```

Then verify what your keys can actually reach:

```bash
node ~/.claude/skills/council/bin/council.mjs --doctor
```

As a Claude Code skill it also triggers on its own for questions with a genuine
tradeoff. See [SKILL.md](SKILL.md) for the trigger contract.

## Providers

Members are grouped by **transport**, and keys are needed per transport, not per
member:

| Transport | Key | Members |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` | `claude` |
| `openai` | `OPENAI_API_KEY` | `gpt` |
| `gemini` | `GEMINI_API_KEY` | `gemini`, `gemini-flash`, `gemini-lite` |
| `openrouter` | `OPENROUTER_API_KEY` | `or-claude`, `or-gpt`, `or-gemini`, `or-grok` |
| `agy` | *none* | `agy-claude`, `agy-gpt`, `agy-gemini`, `agy-opus` |

You need none of them in full. One OpenRouter key reaches every vendor. The
`agy-*` members run through a locally installed [Antigravity](https://antigravity.google)
CLI on its own OAuth session — a genuinely multi-vendor council at no per-call
cost.

Keys are read from the environment or `~/.council/config.env`. **Project `.env`
files are never read**, so running the council inside a repository cannot pick up
that repository's credentials. Keys are stripped from error output before it
reaches your terminal or a transcript.

## The standing brief

`~/.council/context.md` is background the council always has — who is asking,
what the business is, which constraints are real. `.council/context.md` in the
working directory adds what is specific to that project. Both load
automatically and are always announced in the output: background you cannot see
is background you cannot check. `--no-brief` skips them.

This is what lets a bare question work. The members already know the business,
the way a board does, so you ask the question rather than re-explaining the
company each time. `--context <path>` adds per-run background on top.

## Two families of lens

**Reasoning stances** — `first-principles`, `contrarian`, `executor`,
`expansionist`, `outsider` — argue a posture. Good for design and strategy.

**Board roles** — `cfo`, `cto`, `cmo`, `coo`, `counsel` — each answer for one
function and nothing else, the way an executive team does. Good for commercial
decisions, where "what does this do to cash" beats "be contrarian":

```bash
council "ship now or negotiate the contract first?" --lens agy-claude=cfo,agy-gpt=cmo,agy-gemini=cto
```

## Adding your own members and lenses

`~/.council/members.json` adds or overrides members without touching code:

```json
{
  "lenses": {
    "economist": { "system": "You are the Economist advisor. Judge by incentives and opportunity cost..." }
  },
  "members": {
    "the-economist": { "transport": "agy", "model": "gemini-3.1-pro-high", "lens": "economist" }
  }
}
```

## Cost control

`--max-cost` refuses to start when the worst case exceeds a ceiling — priced
before any request is sent, because a cap that reports afterwards is a receipt,
not a cap. `--warn-cost` warns and proceeds. `--dry-run` exercises the whole
pipeline with no network and no cost.

## Flags

| | |
|---|---|
| `--members <list>` | who sits on the council |
| `--chairman <name>` | who synthesizes; `none` prints raw opinions for you to judge |
| `--lens <map>` | reassign a lens, e.g. `claude=contrarian` |
| `--review` | add the blind peer-review stage |
| `--full` | print every section and every raw opinion |
| `--max-tokens <n>` | output budget per call |
| `--doctor` | verify keys and list reachable models |

## Tests

```bash
node --test test/*.test.mjs
```

137 tests, no network: every stage takes an injected `ask()`, so nothing under
test can reach a provider or read a key.

## Prior art

The three-stage pattern — parallel answers, anonymised peer review, chairman
synthesis — is from Andrej Karpathy's
[llm-council](https://github.com/karpathy/llm-council), a web app built on
OpenRouter. This is an independent implementation and shares no code with it.

It differs in being a terminal skill rather than a web app, in running on five
transports including subscription-backed CLIs rather than one broker, and in
assigning each member a distinct reasoning lens so that diversity of framing is
added to diversity of model.

The packaging idea — a council as an agent skill with an explicit trigger
contract — follows [tenfoldmarc/llm-council-skill](https://github.com/tenfoldmarc/llm-council-skill).
