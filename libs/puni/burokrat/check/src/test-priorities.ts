/** How a test carries its priority, how levels order, and the level it takes when two seem to fit. */
export const testPriorityMarking = {
  tag: "a test's title, or one enclosing describe's, starts with its level, as `[p10] `; the puni/test-priority lint rule of eslint.config.js refuses a test under no level or under two",
  order:
    'pN is a higher priority than pM when N is less than M: p10 matters most and p30 least; numbers step by 10 so a new level can go between two',
  unsure: 'between two levels, take the lower priority, the higher number',
} as const;

/** The priority levels of a test, highest first. */
export const testPriorities = [
  {
    id: 'p10',
    title: 'The core',
    covers:
      'a failure leaves puni unusable or the gate unsound for everyone, roughly 15-25% of tests',
    examples: [
      "the CLI's entrypoint, parsing, dispatch and exit codes",
      'burokrat check reaching a verdict, and the rules on its main path',
      'the secrets checks, since every commit is public',
      'records read and filed correctly',
      'a workflow run starting and finishing',
      'the port contracts every adapter meets',
      'the gate wiring: CI, package scripts, Nx targets',
    ],
  },
  {
    id: 'p20',
    title: 'Ordinary behaviour',
    covers: "a command's or library's normal outcomes and its named failures, most tests",
    examples: [
      'a command printing what it found',
      'a refused input naming why',
      "an adapter's ordinary calls",
    ],
  },
  {
    id: 'p30',
    title: 'The edges',
    covers: 'what needs unusual inputs or guards the form of output, roughly 20-30% of tests',
    examples: [
      'rare paths and races',
      'exact wording and formatting of output',
      'budgets and limits',
      'older rules versions',
    ],
  },
] as const;

/** The `bun test` filter that runs the tests of one level, as `bun test -t '\[p10\] '`. */
export function formatPriorityFilter(id: string): string {
  return `bun test -t '\\[${id}\\] '`;
}

/**
 * Smoke membership is marked in a test or enclosing suite title and selected within affected projects.
 */
export const smokeTests = {
  run: 'bun run gate:smoke',
  runs: 'tests in Nx affected projects with `[smoke] ` in the test or enclosing suite title',
  when: 'by the CI smoke job, on every push to a branch other than main',
  choose:
    'mark fast p10 tests that run in memory without processes, network, build output or a real repository. Put `[smoke] ` at the start of the title, after its priority tag if present',
} as const;
