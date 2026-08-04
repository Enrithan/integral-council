---
name: council
description: >-
  Put a decision to a council of three models from different providers (Anthropic,
  OpenAI, Google), each reasoning under a different lens, then report where they
  conflict and what to do first. ALWAYS TRIGGER on an explicit request: "council
  this", "run this past the council", "pressure-test this", "stress-test this",
  "get a second opinion", "what would other models say". TRIGGER WHEN A REAL
  TRADEOFF IS PRESENT: "should I do X or Y", "which approach", "am I missing
  something", "is this the right call", "I keep going back and forth" — but only
  when there are genuine stakes and more than one defensible option. NEVER TRIGGER
  on factual lookups, routine coding, quick yes/no questions, iterative work, or a
  "should I" with no real tension: "should I use tabs or spaces" is not a council
  question, while "should we migrate off this database before or after launch" is.
  Each run costs roughly $0.03 across three separate API accounts, so do not invoke
  speculatively.
---

# Council

Fans a question out to three models from three providers, each under a different
reasoning stance, then synthesizes where they conflict.

## Running it

```bash
node ~/.claude/skills/council/bin/council.mjs "<the question>"
```

Pass the question as a single quoted argument. Fold any relevant project context
into the question text yourself — the skill never reads project files, so anything
the council needs must be in the question.

Useful flags:

- `--review` — add anonymized peer review (extra calls, weaker signal)
- `--full` — print every section and every raw opinion
- `--members claude,gpt` — run a smaller or different council
- `--lens claude=contrarian` — reassign a lens
- `--no-lens` — unstyled members, to check a suspicious result
- `--dry-run` — canned answers, no network, no cost
- `--doctor` — verify keys and list available models

## Adding your own members and lenses

`~/.council/members.json` adds or overrides members without touching code. A
member declares how it is reached, so it can be named anything:

```json
{
  "lenses": {
    "economist": { "system": "You are the Economist advisor. Judge by incentives..." }
  },
  "members": {
    "the-economist": { "transport": "agy", "model": "gemini-3.1-pro-high", "lens": "economist" }
  }
}
```

`transport` is one of `anthropic`, `openai`, `gemini`, `openrouter`, `agy`. The
key is demanded per transport, so every OpenRouter member shares one key and
`agy` members need none. Add `price` (`inPerM`/`outPerM`) if you want the cost
estimate and `--max-cost` to account for a paid member.

## Setup

Keys are needed per transport, not per member, and go in the environment or in
`~/.council/config.env` — `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY`, `OPENROUTER_API_KEY`. Project `.env` files are never read, so
running inside a repo cannot pick up that repo's credentials.

You do not need all of them. One `OPENROUTER_API_KEY` reaches every vendor, and
`agy-*` members need no key at all because the local Antigravity CLI carries its
own OAuth session.

Run `--doctor` first: it reports every transport, which members it carries, and
the real model IDs your keys can reach. Model IDs differ between the direct APIs
and OpenRouter, and a listed model is not always a callable one — record what
works in `~/.council/models.json`.

## Reading the output

The conflict and blind-spot sections carry the value. Agreement is the least
informative part and is kept in the transcript rather than printed. Treat
agreement as weak evidence, not proof — three models can be confidently wrong
together, and a council that agrees wrongly does so with more apparent authority
than a single model would.

Transcripts are written to `~/.council/transcripts/<project>/`. They contain your
questions and the models' answers, so treat that directory as sensitive.
