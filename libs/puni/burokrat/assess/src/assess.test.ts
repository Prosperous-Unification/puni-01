import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import type { PuniGitMerge } from '@puni-monorepo/shared-ports';
import {
  closeAfterEach,
  fixtureRemotes,
  memoryHome,
  createMemoryHost,
  type PuniMemoryHostOptions,
  type PuniMemoryTree,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type {
  PuniAssessOutcomesRequest,
  PuniDeliveries,
  PuniDelivery,
  PuniOutcomeBreakdown,
} from './contract';
import { assessCommandBindings } from './group';
import { burokratAssessModule } from './module';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const claudeProjects = `${memoryHome}/.claude/projects`;
const codexSessions = `${memoryHome}/.codex/sessions`;
const period = { since: '2026-11-22T00:00:00Z', until: '2026-11-23T00:00:00Z' } as const;

/** Prices per million tokens of the two fixture models. */
const card = {
  schemaVersion: 1,
  currency: 'USD',
  unit: 'perMillionTokens',
  entries: [
    {
      provider: 'anthropic',
      model: 'claude-test',
      prices: { input: 1, cacheWrite: 2, cacheWriteExtended: 3, cacheRead: 0.5, output: 10 },
      source: 'https://example.com/claude',
      accessedAt: '2026-11-22',
    },
    {
      provider: 'openai',
      model: 'gpt-test',
      prices: { input: 1, cacheWrite: 1, cacheRead: 0.1, output: 4 },
      source: 'https://example.com/openai',
      accessedAt: '2026-11-22',
    },
  ],
};

interface ClaudeLine {
  readonly session: string;
  readonly request?: string;
  readonly at?: string;
  readonly branch?: string;
  readonly model?: string;
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: { readonly short: number; readonly extended: number };
}

/** One Claude Code assistant transcript line. */
function claude(line: ClaudeLine): string {
  const write = line.cacheWrite;
  return JSON.stringify({
    type: 'assistant',
    sessionId: line.session,
    timestamp: line.at ?? '2026-11-22T10:00:00.000Z',
    version: '2.1.0',
    ...(line.request === undefined ? {} : { requestId: line.request }),
    ...(line.branch === undefined ? {} : { gitBranch: line.branch }),
    message: {
      model: line.model ?? 'claude-test',
      usage: {
        input_tokens: line.input ?? 0,
        output_tokens: line.output ?? 0,
        cache_read_input_tokens: line.cacheRead ?? 0,
        cache_creation_input_tokens: write === undefined ? 0 : write.short + write.extended,
        ...(write === undefined
          ? {}
          : {
              cache_creation: {
                ephemeral_5m_input_tokens: write.short,
                ephemeral_1h_input_tokens: write.extended,
              },
            }),
      },
    },
  });
}

/** A Claude Code line that only links to `pull`, as a tool's output would. */
function claudeLink(session: string, ...pulls: number[]): string {
  const text = pulls.map((pull) => `https://github.com/acme/demo/pull/${String(pull)}`).join(' ');
  return JSON.stringify({ type: 'user', sessionId: session, message: { content: text } });
}

const codexMeta = (id: string, branch: string) =>
  JSON.stringify({ type: 'session_meta', payload: { id, cli_version: '0.1', git: { branch } } });
const codexModel = (model: string) => JSON.stringify({ type: 'turn_context', payload: { model } });

/** A Codex `token_count` event with cumulative totals; `last_token_usage` is never read. */
function codexCount(at: string, input: number, cached: number, output: number): string {
  const usage = {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_write_input_tokens: 0,
    output_tokens: output,
    total_tokens: input + output,
  };
  const misleading = { ...usage, input_tokens: 9e9, output_tokens: 9e9, total_tokens: 18e9 };
  return JSON.stringify({
    type: 'event_msg',
    timestamp: at,
    payload: {
      type: 'token_count',
      info: { total_token_usage: usage, last_token_usage: misleading },
    },
  });
}

const merge = (hash: string, mergedAt: string, subject: string): PuniGitMerge => ({
  hash,
  committedAt: new Date(mergedAt),
  subject,
});
const [m0, m1, m2] = ['0'.repeat(40), '1'.repeat(40), '2'.repeat(40)];

/** `main` merged #5 the day before, then #7 (feat-a) and #8 (feat-b, which merged #6, feat-c). */
const merges: NonNullable<PuniMemoryHostOptions['merges']> = {
  [state]: {
    'first-parent main': [
      merge(m2, '2026-11-22T20:00:00Z', 'Merge pull request #8 from acme/feat-b'),
      merge(m1, '2026-11-22T12:00:00Z', 'Merge pull request #7 from acme/feat-a'),
      merge(m0, '2026-11-21T12:00:00Z', 'Merge pull request #5 from acme/feat-z'),
    ],
    [`all ${m1}^1..${m1}`]: [
      merge(m1, '2026-11-22T12:00:00Z', 'Merge pull request #7 from acme/feat-a'),
    ],
    [`all ${m2}^1..${m2}`]: [
      merge(m2, '2026-11-22T20:00:00Z', 'Merge pull request #8 from acme/feat-b'),
      merge('6'.repeat(40), '2026-11-22T18:00:00Z', 'Merge pull request #6 from acme/feat-c'),
    ],
  },
};

/** One first-parent commit as `git log` lists it, with the files it changes. */
const listed = (
  hash: string,
  committedAt: string,
  message: string,
  parents: readonly string[],
  changes: Readonly<Record<string, string | null>> = {},
) => ({ hash, parents, committedAt: new Date(committedAt), message: `${message}\n`, changes });

/** What each checkout fetched of its remote's `main`, as the deliveries are read from it. */
const fetchedMain = 'refs/remotes/origin/main';

/** Each merge of `main` brings in one commit of its own branch; records hold one earlier commit. */
const [f0, f1, f2] = ['f0'.repeat(20), 'f1'.repeat(20), 'f2'.repeat(20)];
const r0 = 'e0'.repeat(20);
const commitHistory = {
  [state]: {
    [fetchedMain]: [
      listed(m2, '2026-11-22T20:00:00Z', 'Merge pull request #8 from acme/feat-b', [m1, f2]),
      listed(m1, '2026-11-22T12:00:00Z', 'Merge pull request #7 from acme/feat-a', [m0, f1]),
      listed(m0, '2026-11-21T12:00:00Z', 'Merge pull request #5 from acme/feat-z', [f0]),
    ],
    [`all ${m1}..${f2}`]: [listed(f2, '2026-11-22T19:00:00Z', 'feat-b', [m1])],
    [`all ${m0}..${f1}`]: [listed(f1, '2026-11-22T11:00:00Z', 'feat-a', [m0])],
  },
  [records]: { [fetchedMain]: [listed(r0, '2026-11-21T12:00:00Z', 'records', [])] },
};

const lines = (...entries: readonly string[]) => `${entries.join('\n')}\n`;

/**
 * Every case at once. Costs at {@link card}, in millionths of a dollar: feat-a 1,001,000 (a
 * request streamed in three lines) and 1,300,000 (a subagent's cache traffic); #8 by reference
 * 2,000,000; feat-c by Codex 3,550,000; the remainder 300,000 ambiguous, 210,000 with no branch,
 * 500,000 on main and 100,000 on a branch no outcome merged.
 */
const tree: PuniMemoryTree = {
  [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
  [`${records}/puni.json`]: formatRegistry('system-records', fixtureRemotes, 1),
  [`${state}/card.json`]: JSON.stringify(card),
  [`${claudeProjects}/-w-demo/s1.jsonl`]: lines(
    claudeLink('s1'),
    claude({ session: 's1', request: 'r1', branch: 'feat-a', input: 1000, output: 10_000 }),
    claude({ session: 's1', request: 'r1', branch: 'feat-a', input: 1000, output: 50_000 }),
    claude({ session: 's1', request: 'r1', branch: 'feat-a', input: 1000, output: 100_000 }),
    claude({ session: 's1', branch: 'feat-a', model: '<synthetic>' }),
    '{"type":"assistant","sess',
  ),
  [`${claudeProjects}/-w-demo/s1/subagents/agent-a.jsonl`]: lines(
    claude({
      session: 's1',
      request: 'r2',
      at: '2026-11-22T11:00:00.000Z',
      branch: 'feat-a',
      cacheWrite: { short: 100_000, extended: 200_000 },
      cacheRead: 1_000_000,
    }),
  ),
  [`${claudeProjects}/-w-other/s2.jsonl`]: lines(
    claudeLink('s2', 8),
    claude({ session: 's2', request: 'r3', branch: 'main', output: 200_000 }),
    claude({ session: 's3', request: 'r4', branch: 'main', output: 50_000 }),
    claudeLink('s4', 7, 8),
    claude({ session: 's4', request: 'r5', branch: 'feat-a', output: 30_000 }),
    claude({
      session: 's5',
      request: 'r6',
      branch: 'feat-a',
      model: 'claude-unknown',
      output: 1000,
    }),
    claude({ session: 's6', request: 'r7', at: '2026-11-23T00:00:00.000Z', output: 1000 }),
    claude({ session: 's7', request: 'r8', branch: 'experiment', output: 10_000 }),
    claude({ session: 's8', request: 'r9', output: 21_000 }),
  ),
  [`${codexSessions}/2026/11/22/rollout-1.jsonl`]: lines(
    codexMeta('c1', 'feat-c'),
    codexModel('gpt-test'),
    codexCount('2026-11-22T10:00:00.000Z', 1_000_000, 400_000, 100_000),
    codexCount('2026-11-22T10:00:01.000Z', 1_000_000, 400_000, 100_000),
    codexCount('2026-11-22T10:05:00.000Z', 3_000_000, 1_400_000, 300_000),
    codexCount('2026-11-22T10:10:00.000Z', 500_000, 100_000, 50_000),
    '{"type":"event_msg","timest',
  ),
  [`${codexSessions}/2026/11/01/rollout-0.jsonl`]: lines(
    codexMeta('c0', 'feat-c'),
    codexModel('gpt-test'),
    codexCount('2026-11-22T10:00:00.000Z', 1_000_000, 0, 0),
    'torn',
  ),
};

const options: PuniMemoryHostOptions = {
  merges,
  commitHistory,
  modified: { [`${codexSessions}/2026/11/01/rollout-0.jsonl`]: new Date('2026-11-01T12:00:00Z') },
};

const request: PuniAssessOutcomesRequest = {
  kind: 'burokrat assess outcomes',
  ...period,
  rateCard: 'card.json',
  claudeProjects: [],
  codexSessions: [],
  json: false,
};

async function assess(
  changes: Partial<PuniAssessOutcomesRequest> = {},
  fixture: PuniMemoryTree = tree,
  hostOptions: PuniMemoryHostOptions = options,
) {
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, burokratAssessModule])
      .withServices(createMemoryHost(fixture, hostOptions).services)
      .buildContainer(),
  );
  return runTestCliCommand(
    { commands: assessCommandBindings, services: container.resolve('burokratAssessServices') },
    'burokrat assess outcomes',
    { ...request, ...changes },
    state,
  );
}

async function readBreakdown(
  changes: Partial<PuniAssessOutcomesRequest> = {},
  fixture: PuniMemoryTree = tree,
  hostOptions: PuniMemoryHostOptions = options,
): Promise<PuniOutcomeBreakdown> {
  const run = await assess({ ...changes, json: true }, fixture, hostOptions);
  expect([run.code, run.stderr]).toEqual([0, '']);
  return JSON.parse(run.stdout) as PuniOutcomeBreakdown;
}

/** The tokens and cost the breakdown gives `model`. */
function modelUsage(breakdown: PuniOutcomeBreakdown, model: string) {
  return breakdown.models.find((usage) => usage.model === model);
}

describe('burokrat assess outcomes', () => {
  test('[p20] prints the summary of the period and exits 0', async () => {
    expect(await assess()).toEqual({
      code: 0,
      stderr: '',
      stdout: [
        'acme/demo from 2026-11-22T00:00:00.000Z to 2026-11-23T00:00:00.000Z',
        'accepted outcomes: 2',
        'cost: 8.96 USD API-equivalent at the /w/demo/card.json rate card, 11 usage rows',
        'per outcome: 4.48 USD',
        'attributed: 7.85 USD, coverage 87.6%',
        'remainder: 1.11 USD',
        '  ambiguous-references: 0.30 USD',
        '  no-branch: 0.21 USD',
        '  on-default-branch: 0.50 USD',
        '  branch-not-accepted: 0.10 USD',
        'unpriced: 1 rows',
        '  claude-code claude-unknown: 1 rows, unknown-model',
        'unreadable lines skipped: 2',
        'deliveries: 2, 0 linked, 2 unlinked',
        `  acme/demo origin/main at ${m2}: 2 delivered, 0 linked, 2 unlinked`,
        `  acme/demo-records origin/main at ${r0}: 0 delivered, 0 linked, 0 unlinked`,
        '  acme/demo 111111111111 unlinked, no filed report or record names its run',
        '  acme/demo 222222222222 unlinked, no filed report or record names its run',
        '',
      ].join('\n'),
    });
  });

  test('[p20] a Claude request streamed in several lines counts once, at its last line', async () => {
    const usage = modelUsage(await readBreakdown(), 'claude-test');
    expect(usage?.rows).toBe(7);
    expect(usage?.tokens.input).toBe(1000);
    expect(usage?.tokens.output).toBe(100_000 + 200_000 + 50_000 + 30_000 + 10_000 + 21_000);
  });

  test('[p30] a subagent transcript below its session directory is read, its cache writes split', async () => {
    const usage = modelUsage(await readBreakdown(), 'claude-test');
    expect(usage?.tokens).toMatchObject({
      cacheWrite: 100_000,
      cacheWriteExtended: 200_000,
      cacheRead: 1_000_000,
    });
  });

  test('[p30] a repeated request whose input counts differ is malformed: exit 1', async () => {
    const repeated = {
      ...tree,
      [`${claudeProjects}/-w-demo/s9.jsonl`]: lines(
        claude({ session: 's9', request: 'r', input: 1, output: 1 }),
        claude({ session: 's9', request: 'r', input: 2, output: 2 }),
      ),
    };
    const run = await assess({}, repeated);
    expect([run.code, run.stdout]).toEqual([1, '']);
    expect(run.stderr).toBe(
      `error: the harness log ${claudeProjects}/-w-demo/s9.jsonl:2 repeats request r of ${claudeProjects}/-w-demo/s9.jsonl:1 with other input counts\n`,
    );
  });

  test('[p30] a synthetic entry without a requestId is dropped; one carrying usage is malformed', async () => {
    expect((await readBreakdown()).models.map(({ model }) => model)).not.toContain('<synthetic>');
    const run = await assess(
      {},
      {
        ...tree,
        [`${claudeProjects}/-w-demo/s9.jsonl`]: lines(claude({ session: 's9', output: 5 })),
      },
    );
    expect([run.code, run.stderr]).toEqual([
      1,
      `error: the harness log ${claudeProjects}/-w-demo/s9.jsonl:1 has usage but no requestId\n`,
    ]);
  });

  test('[p20] Codex usage is the advance of its cumulative totals: repeats once, restarts from zero, cached input apart', async () => {
    expect(modelUsage(await readBreakdown(), 'gpt-test')).toEqual({
      harness: 'codex',
      model: 'gpt-test',
      rows: 3,
      tokens: {
        input: 600_000 + 1_000_000 + 400_000,
        cacheWrite: 0,
        cacheWriteExtended: 0,
        cacheRead: 400_000 + 1_000_000 + 100_000,
        output: 100_000 + 200_000 + 50_000,
      },
      micros: 3_550_000,
    });
  });

  test('[p30] a Codex count that falls while its total does not is malformed', async () => {
    const falling = JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-11-22T11:00:00.000Z',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 10,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 1_000_000_000,
            total_tokens: 1_000_000_010,
          },
        },
      },
    });
    const path = `${codexSessions}/2026/11/22/rollout-1.jsonl`;
    const run = await assess({}, { ...tree, [path]: `${tree[path] as string}${falling}\n` });
    expect([run.code, run.stderr]).toEqual([
      1,
      `error: the harness log ${path}:8 has a cumulative count lower than the one before while its total is not\n`,
    ]);
  });

  test('[p30] torn lines are skipped and listed, never fatal', async () => {
    expect((await readBreakdown()).unreadableLines).toEqual([
      { path: `${claudeProjects}/-w-demo/s1.jsonl`, line: 6 },
      { path: `${codexSessions}/2026/11/22/rollout-1.jsonl`, line: 7 },
    ]);
  });

  test('[p30] a log last modified before the period is not read', async () => {
    const breakdown = await readBreakdown({}, tree, { merges, commitHistory });
    expect(breakdown.unreadableLines).toContainEqual({
      path: `${codexSessions}/2026/11/01/rollout-0.jsonl`,
      line: 4,
    });
    expect(breakdown.rows).toBe(12);
  });

  test('[p20] an unknown model is reported unpriced, never priced at a default', async () => {
    const breakdown = await readBreakdown();
    expect(breakdown.unpriced).toEqual([
      {
        harness: 'claude-code',
        model: 'claude-unknown',
        reason: 'unknown-model',
        rows: 1,
        tokens: { input: 0, cacheWrite: 0, cacheWriteExtended: 0, cacheRead: 0, output: 1000 },
      },
    ]);
    expect(modelUsage(breakdown, 'claude-unknown')?.micros).toBeNull();
  });

  test('[p30] a category the entry does not price leaves the row unpriced', async () => {
    const extended = {
      ...tree,
      [`${codexSessions}/2026/11/22/rollout-1.jsonl`]: lines(codexMeta('c1', 'feat-c')),
      [`${claudeProjects}/-w-other/s2.jsonl`]: '',
      [`${claudeProjects}/-w-demo/s1.jsonl`]: '',
      [`${claudeProjects}/-w-demo/s1/subagents/agent-a.jsonl`]: lines(
        claude({
          session: 's1',
          request: 'r2',
          model: 'gpt-test',
          cacheWrite: { short: 0, extended: 10 },
        }),
      ),
    };
    expect((await readBreakdown({}, extended)).unpriced.map(({ reason }) => reason)).toEqual([
      'missing-category',
    ]);
  });

  test('[p20] each outcome is charged by pull request reference, head branch or member branch', async () => {
    const outcomes = (await readBreakdown()).outcomes.map(
      ({
        pullRequest,
        headBranch,
        nestedPullRequests,
        memberBranches,
        micros,
        rules,
        sessions,
      }) => ({
        pullRequest,
        headBranch,
        nestedPullRequests,
        memberBranches,
        micros,
        rules,
        sessions,
      }),
    );
    expect(outcomes).toEqual([
      {
        pullRequest: 7,
        headBranch: 'feat-a',
        nestedPullRequests: [],
        memberBranches: [],
        micros: 2_301_000,
        rules: { 'pull-request-reference': 0, branch: 2 },
        sessions: ['s1'],
      },
      {
        pullRequest: 8,
        headBranch: 'feat-b',
        nestedPullRequests: [6],
        memberBranches: ['feat-c'],
        micros: 5_550_000,
        rules: { 'pull-request-reference': 1, branch: 3 },
        sessions: ['c1', 's2'],
      },
    ]);
  });

  test('[p30] a branch two outcomes merged goes to the first merged at or after the row, else the last', async () => {
    const reused = {
      [state]: {
        ...merges[state],
        'first-parent main': [
          merge(m2, '2026-11-22T20:00:00Z', 'Merge pull request #8 from acme/feat-a'),
          merge(m1, '2026-11-22T12:00:00Z', 'Merge pull request #7 from acme/feat-a'),
        ],
        [`all ${m2}^1..${m2}`]: [],
      },
    };
    const late = {
      ...tree,
      [`${claudeProjects}/-w-demo/late.jsonl`]: lines(
        claude({
          session: 'late',
          request: 'x',
          at: '2026-11-22T21:00:00.000Z',
          branch: 'feat-a',
          output: 1,
        }),
      ),
    };
    const sessions = (await readBreakdown({}, late, { ...options, merges: reused })).outcomes.map(
      (outcome) => outcome.sessions,
    );
    expect(sessions).toEqual([['s1'], ['late', 's2']]);
  });

  test('[p20] the shipped list-price card is used when none is given', async () => {
    const shipped = {
      ...tree,
      [`${claudeProjects}/-w-demo/s1.jsonl`]: lines(
        claude({ session: 's1', request: 'r1', model: 'claude-opus-5-5', input: 1_000_000 }),
      ),
    };
    const breakdown = await readBreakdown({ rateCard: undefined }, shipped);
    expect([breakdown.rateCard, modelUsage(breakdown, 'claude-opus-5-5')?.micros]).toEqual([
      'shipped',
      4_000_000,
    ]);
  });

  test('[p20] log directories given on the command line replace the defaults, relative ones read from the repository', async () => {
    const elsewhere = {
      [`${state}/puni.json`]: tree[`${state}/puni.json`] ?? '',
      [`${records}/puni.json`]: tree[`${records}/puni.json`] ?? '',
      [`${state}/card.json`]: JSON.stringify(card),
      [`${state}/logs/claude/p/s.jsonl`]: lines(claude({ session: 's', request: 'r', output: 1 })),
      [`${state}/logs/codex/r.jsonl`]: lines(codexMeta('c', 'x'), codexModel('gpt-test')),
    };
    const breakdown = await readBreakdown(
      { claudeProjects: ['logs/claude'], codexSessions: [`${state}/logs/codex`] },
      elsewhere,
    );
    expect(breakdown.rows).toBe(1);
  });

  test('[p20] a period that is none is refused: exit 2', async () => {
    expect(await assess({ until: period.since })).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: the period is refused: ${period.since} is not after ${period.since}\n`,
    });
    expect((await assess({ since: '2026-02-30T00:00:00Z' })).code).toBe(2);
    expect((await assess({ since: '2026-11-22' })).stderr).toBe(
      'error: the period is refused: 2026-11-22 is no UTC instant\n',
    );
  });

  test.each([
    [
      'a missing rate card',
      { rateCard: 'none.json' },
      tree,
      `error: the rate card ${state}/none.json cannot be read: ENOENT: ${state}/none.json\n`,
    ],
    [
      'a rate card that is no JSON',
      {},
      { ...tree, [`${state}/card.json`]: '{' },
      `error: the rate card ${state}/card.json is not valid JSON: `,
    ],
    [
      'a rate card listing a model twice',
      {},
      {
        ...tree,
        [`${state}/card.json`]: JSON.stringify({
          ...card,
          entries: [...card.entries, ...card.entries],
        }),
      },
      `error: the rate card ${state}/card.json lists the model claude-test twice\n`,
    ],
    [
      'a missing log directory',
      { codexSessions: ['/nowhere'] },
      tree,
      'error: the harness log /nowhere cannot be read: nothing is there\n',
    ],
    [
      'no repository',
      {},
      { [`${state}/card.json`]: JSON.stringify(card) },
      `error: no puni.json in ${state} or any directory above it; `,
    ],
  ] as const)(
    '[p30] %s fails with one error async line: exit 1',
    async (_name, changes, fixture, error) => {
      const run = await assess(changes, fixture);
      expect([run.code, run.stdout]).toEqual([1, '']);
      expect(run.stderr).toStartWith(error);
    },
  );

  test('[p20] a repository whose merges git cannot list fails: exit 1', async () => {
    const run = await assess({}, tree, {});
    expect([run.code, run.stderr]).toEqual([
      1,
      `error: the merges into main of ${state} cannot be listed: unknown revision main in ${state}\n`,
    ]);
  });
});

/**
 * State `main` over the period, oldest first: the merges of leaves k1/010 and k2/020, a merge of
 * leaf k3/030 no report names, a squash merge and a direct commit; `c0` lands the day before.
 */
const [c0, c1, c2, c3, c4, c5] = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'].map((pair) =>
  pair.repeat(20),
) as [string, string, string, string, string, string];
/** The leaf commit each leaf merge brings in. */
const [b1, b2, b3] = ['b1', 'b2', 'b3'].map((pair) => pair.repeat(20)) as [string, string, string];
const nestedContribution = 'd2'.repeat(20);
/** Records `main`: a finding, both reports at once, the second report again, then one at the end. */
const [e2, e3, e4, e5] = ['e2', 'e3', 'e4', 'e5'].map((pair) => pair.repeat(20)) as [
  string,
  string,
  string,
  string,
];

const leafMerge = (pull: number, leaf: string) =>
  `Merge pull request #${String(pull)} from acme/puni/leaves/${leaf}`;

/** A filed build report of `run` whose one leaf lists `commits`. */
function buildReport(run: string, commits: readonly string[]): string {
  const report = {
    schema: 'puni.assessment/4',
    plan: { path: 'nav/plans/040-completed/2026-11-21-ship-it.md', digest: 'd'.repeat(64) },
    gate: { revision: c5, passed: true },
    review: { record: 'bur/assessment-reviews/020-confirmed/2026-11-22-final-review.md' },
    leaves: [
      { number: '010', commits, tests: [], docs: [], scores: [90], points: [], docsNone: [] },
    ],
    run: {
      id: run,
      workflow: 'build',
      definitionDigest: 'e'.repeat(64),
      startedAt: '2026-11-22T08:00:00Z',
    },
  };
  const block = JSON.stringify(report, null, 2);
  return `---\nkind: assessment\nstatus: 040-completed\n---\n\n# Build\n\n\`\`\`json puni-data\n${block}\n\`\`\`\n`;
}

const reportPaths = {
  first: 'bur/assessments/040-completed/2026-11-22-build-one.md',
  second: 'bur/assessments/040-completed/2026-11-22-build-two.md',
} as const;
const finding = 'bur/findings/020-confirmed/2026-11-22-a-finding.md';
/** run-1 lists the merge SHA of leaf k1 and the commit leaf k2 brings in; run-2 the squash merge. */
const reports = {
  first: buildReport('run-1', [c1, nestedContribution.slice(0, 12)]),
  second: buildReport('run-2', [c4]),
} as const;

const deliveryCommits = {
  [state]: {
    [fetchedMain]: [
      listed(c5, '2026-11-22T21:00:00Z', 'fix: a direct commit', [c4]),
      listed(c4, '2026-11-22T19:00:00Z', 'Add the thing (#12)', [c3]),
      listed(c3, '2026-11-22T17:00:00Z', leafMerge(11, 'a1b2c3d4e5f6/030'), [c2, b3]),
      listed(c2, '2026-11-22T15:00:00Z', leafMerge(10, 'k2/020'), [c1, b2]),
      listed(c1, '2026-11-22T13:00:00Z', leafMerge(9, 'k1/010'), [c0, b1]),
      listed(c0, '2026-11-21T13:00:00Z', 'init', []),
    ],
    [`all ${c0}..${b1}`]: [listed(b1, '2026-11-22T12:00:00Z', 'leaf 010', [c0])],
    [`all ${c1}..${b2}`]: [
      listed(b2, '2026-11-22T14:00:00Z', 'leaf 020 merges a nested branch', [
        c1,
        nestedContribution,
      ]),
      listed(nestedContribution, '2026-11-22T13:30:00Z', 'nested work', [c1]),
    ],
    [`all ${c2}..${b3}`]: [listed(b3, '2026-11-22T16:00:00Z', 'leaf 030', [c2])],
  },
  [records]: {
    [fetchedMain]: [
      listed(e5, '2026-11-23T00:00:00Z', 'file a report after the period', [e4], {
        [reportPaths.first]: reports.first,
      }),
      listed(e4, '2026-11-22T18:00:00Z', 'assessment: the second build', [e3], {
        [reportPaths.second]: reports.second,
        'nav/plans/030-in-progress/2026-11-21-ship-it.md': null,
      }),
      listed(e3, '2026-11-22T16:00:00Z', 'assessment: both builds', [e2], {
        [reportPaths.first]: reports.first,
        [reportPaths.second]: reports.second,
      }),
      listed(e2, '2026-11-22T14:00:00Z', 'file a finding', [], {
        [finding]: '---\nkind: finding\n---\n\nA finding with no run.\n',
      }),
    ],
  },
};

/** The merges the usage accounting reads, the same history as {@link deliveryCommits}. */
const deliveryMerges: NonNullable<PuniMemoryHostOptions['merges']> = {
  [state]: {
    'first-parent main': deliveryCommits[state][fetchedMain]
      .filter(({ parents }) => parents.length > 1)
      .map(({ hash, committedAt, message }) => merge(hash, committedAt.toISOString(), message)),
    ...Object.fromEntries(
      [c1, c2, c3].map((hash) => [`all ${hash}^1..${hash}`, [merge(hash, period.since, 'x')]]),
    ),
  },
};

const deliveryOptions: PuniMemoryHostOptions = {
  merges: deliveryMerges,
  commitHistory: deliveryCommits,
};

/**
 * The deliveries the JSON gives over `fixture`, by default both checkouts with usage logs beside
 * them, as a machine that ran the builds has; one printed before deliveries were linked gives none.
 * No report is in the records working tree: each is filed in the records the records tip holds.
 */
async function readDeliveries(fixture: PuniMemoryTree = tree): Promise<Partial<PuniDeliveries>> {
  const run = await assess({ json: true }, fixture, deliveryOptions);
  if (run.code !== 0) throw new Error(`assess outcomes exited ${String(run.code)}: ${run.stderr}`);
  const breakdown = JSON.parse(run.stdout) as Partial<PuniOutcomeBreakdown>;
  return breakdown.deliveries ?? {};
}

function deliveryOf(deliveries: Partial<PuniDeliveries>, commit: string): PuniDelivery | undefined {
  return deliveries.rows?.find((row) => row.commit === commit);
}

describe('[p20] burokrat assess outcomes links each delivery to its run', () => {
  test('a leaf merge on state main is linked to the build run whose filed report records its delivered merge SHA', async () => {
    const deliveries = await readDeliveries();
    expect(deliveryOf(deliveries, c1)?.link).toEqual({
      kind: 'linked',
      run: 'run-1',
      workflow: 'build',
      evidence: 'report-lists-commit',
      records: [reportPaths.first],
    });
    expect(deliveryOf(deliveries, c1)).toMatchObject({
      repository: 'acme/demo',
      parents: [c0, b1],
      committedAt: '2026-11-22T13:00:00.000Z',
      subject: leafMerge(9, 'k1/010'),
    });
  });

  test('a leaf merge is linked through a commit its second parent brings in when the report lists only that commit', async () => {
    expect(deliveryOf(await readDeliveries(), c2)?.link).toEqual({
      kind: 'linked',
      run: 'run-1',
      workflow: 'build',
      evidence: 'report-lists-brought-commit',
      records: [reportPaths.first],
    });
  });

  test('a direct commit and a squash merge on state main each get a delivery row', async () => {
    const deliveries = await readDeliveries();
    expect(deliveryOf(deliveries, c4)).toEqual({
      repository: 'acme/demo',
      commit: c4,
      parents: [c3],
      committedAt: '2026-11-22T19:00:00.000Z',
      subject: 'Add the thing (#12)',
      link: {
        kind: 'linked',
        run: 'run-2',
        workflow: 'build',
        evidence: 'report-lists-commit',
        records: [reportPaths.second],
      },
    });
    expect(deliveryOf(deliveries, c5)).toMatchObject({
      parents: [c4],
      subject: 'fix: a direct commit',
      link: { kind: 'unlinked', reason: 'no-run-evidence' },
    });
  });

  test('a records commit that files a record carrying a run link is linked to that run', async () => {
    expect(deliveryOf(await readDeliveries(), e4)).toMatchObject({
      repository: 'acme/demo-records',
      link: {
        kind: 'linked',
        run: 'run-2',
        workflow: 'build',
        evidence: 'record-run-link',
        records: [reportPaths.second],
      },
    });
  });

  test('a records commit whose changed records name different runs is unlinked as ambiguous, naming them', async () => {
    expect(deliveryOf(await readDeliveries(), e3)?.link).toEqual({
      kind: 'unlinked',
      reason: 'ambiguous',
      runs: ['run-1', 'run-2'],
    });
  });

  test('a delivery on either main with no matching run evidence is listed as unlinked with its reason', async () => {
    const deliveries = await readDeliveries();
    expect(deliveryOf(deliveries, c3)?.link).toEqual({
      kind: 'unlinked',
      reason: 'leaf-without-report',
      leaf: { key: 'a1b2c3d4e5f6', number: '030' },
    });
    expect(deliveryOf(deliveries, c5)?.link).toEqual({
      kind: 'unlinked',
      reason: 'no-run-evidence',
    });
    expect(deliveryOf(deliveries, e2)?.link).toEqual({
      kind: 'unlinked',
      reason: 'no-run-evidence',
    });
    const run = await assess({}, tree, deliveryOptions);
    expect(run.stdout).toContain(
      [
        '  acme/demo c3c3c3c3c3c3 unlinked, no filed report names leaf 030 of build a1b2c3d4e5f6',
        '  acme/demo c4c4c4c4c4c4 linked to build run run-2',
        '  acme/demo c5c5c5c5c5c5 unlinked, no filed report or record names its run',
        '  acme/demo-records e2e2e2e2e2e2 unlinked, no filed report or record names its run',
        '  acme/demo-records e3e3e3e3e3e3 unlinked, ambiguous between runs run-1, run-2',
      ].join('\n'),
    );
  });

  test('deliveries of both repositories are counted per workflow, linked and unlinked, over the period', async () => {
    const deliveries = await readDeliveries();
    expect(deliveries.counts).toEqual([
      {
        repository: 'acme/demo',
        tip: c5,
        delivered: 5,
        linked: 3,
        unlinked: 2,
        workflows: { build: 3 },
      },
      {
        repository: 'acme/demo-records',
        tip: e5,
        delivered: 3,
        linked: 1,
        unlinked: 2,
        workflows: { build: 1 },
      },
    ]);
    expect(deliveries.rows?.map(({ commit }) => commit)).toEqual([c1, c2, c3, c4, c5, e2, e3, e4]);
    const run = await assess({}, tree, deliveryOptions);
    expect(run.stdout).toContain(
      [
        'deliveries: 8, 4 linked, 4 unlinked',
        `  acme/demo origin/main at ${c5}: 5 delivered, 3 linked, 2 unlinked`,
        '    build: 3',
        `  acme/demo-records origin/main at ${e5}: 3 delivered, 1 linked, 2 unlinked`,
        '    build: 1',
      ].join('\n'),
    );
  });

  test('links are drawn from the two repositories alone, with no harness log or run store present', async () => {
    const bare: PuniMemoryTree = {
      [`${state}/puni.json`]: tree[`${state}/puni.json`] ?? '',
      [`${state}/card.json`]: JSON.stringify(card),
      [`${records}/puni.json`]: tree[`${records}/puni.json`] ?? '',
      [claudeProjects]: { directory: true },
      [codexSessions]: { directory: true },
    };
    const links = (deliveries: Partial<PuniDeliveries>) =>
      deliveries.rows?.map(({ commit, link }) => [
        commit,
        link.kind === 'linked' ? link.run : link.reason,
      ]);
    expect(links(await readDeliveries(bare))).toEqual([
      [c1, 'run-1'],
      [c2, 'run-1'],
      [c3, 'leaf-without-report'],
      [c4, 'run-2'],
      [c5, 'no-run-evidence'],
      [e2, 'no-run-evidence'],
      [e3, 'ambiguous'],
      [e4, 'run-2'],
    ]);
    expect(links(await readDeliveries(bare))).toEqual(links(await readDeliveries()));
  });
});

// Hosted qualification range fixture.
