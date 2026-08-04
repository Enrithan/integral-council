/** Canned, deliberately divergent answers for --dry-run. No network, no cost. */

const OPINIONS = {
  claude: 'Stripped to fundamentals, the question is whether the current design '
    + 'actually constrains you or merely annoys you. Rewrites are usually paying '
    + 'to relearn known problems.',
  gpt: 'The fatal flaw is that nobody has written down what "better" means. '
    + 'Without that, a rewrite is a guaranteed cost against an unmeasured benefit.',
  gemini: 'In practice a rewrite lands late. Ship a strangler-fig migration behind '
    + 'a flag and measure one endpoint first.',
};

const REPORT = `## Where they agree
All three treat an unmeasured motivation as the core risk.

## Where they conflict
Response A calls the rewrite avoidable; Response C accepts it if incremental.

## Blind spots caught
Response B alone notes that "better" was never defined.

## Recommendation
Define the success metric first, then migrate incrementally.

## Do this first
Write down the one measurable outcome that would make this worth doing.`;

const RANKING = 'Reasoning omitted in dry run.\n\nFINAL RANKING:\n'
  + '1. Response A\n2. Response B\n3. Response C';

export function makeFakeAsk(member) {
  return async ({ prompt }) => {
    const usage = { inputTokens: 400, outputTokens: 180 };
    if (/You are the chairman/.test(prompt)) return { text: REPORT, error: null, usage, latencyMs: 8 };
    if (/FINAL RANKING/.test(prompt)) return { text: RANKING, error: null, usage, latencyMs: 6 };
    return { text: OPINIONS[member] || `${member} has no strong view.`,
             error: null, usage, latencyMs: 7 };
  };
}
