import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import type { PuniGitMerge, PuniRunStore, PuniRunStores } from '@puni-monorepo/shared-ports';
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
  runStores: [],
  json: false,
};

/** Run stores held as plain data, by path: each holds the run records `puni workflow run` keeps. */
function runStoresOf(held: Readonly<Record<string, readonly object[]>>): PuniRunStores {
  return {
    open: (location) => {
      const runs = ('path' in location ? held[location.path] : undefined) ?? [];
      const store = {
        records: {
          list: () => Promise.resolve(runs.map((_, index) => `run-${String(index)}`)),
          read: (id: string) =>
            Promise.resolve({ record: runs[Number(id.slice('run-'.length))], revision: 1 }),
        },
        close: () => Promise.resolve(),
      };
      return Promise.resolve(store as unknown as PuniRunStore);
    },
  };
}

async function assess(
  changes: Partial<PuniAssessOutcomesRequest> = {},
  fixture: PuniMemoryTree = tree,
  hostOptions: PuniMemoryHostOptions = options,
  heldStores: Readonly<Record<string, readonly object[]>> = {},
) {
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, burokratAssessModule])
      .withServices({
        ...createMemoryHost(fixture, hostOptions).services,
        runStores: () => runStoresOf(heldStores),
      })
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
        'hook firings:',
        '  claude-code: not observed',
        '  codex: not observed',
        'runs started: 0, run stores: none given',
        'runs conflicting: 0, in no count above',
        'runs delivered: 0',
        'merged leaves: 0, from filed-build-reports',
        'refused attempts: 0, from leaf-journals',
        'stopped leaves: 0, from leaf-journals',
        'leaves whose refusals the journal cannot count: none',
        'builds without a readable journal: none',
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
/** `operations` are leaves that delivered no commit, each with the result it cites. */
function buildReport(
  run: string,
  commits: readonly string[],
  operations: readonly { readonly number: string; readonly cited: string }[] = [],
): string {
  const report = {
    schema: 'puni.assessment/4',
    plan: { path: 'nav/plans/040-completed/2026-11-21-ship-it.md', digest: 'd'.repeat(64) },
    gate: { revision: c5, passed: true },
    review: { record: 'bur/assessment-reviews/020-confirmed/2026-11-22-final-review.md' },
    leaves: [
      { number: '010', commits, tests: [], docs: [], scores: [90], points: [], docsNone: [] },
      ...operations.map(({ number, cited }) => ({
        ...{ number, cited, tests: [], docs: [], scores: [90], points: [], docsNone: [] },
      })),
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

/** The plan the build of run-1 moves, carrying the planning run that filed it. */
const planInProgress = 'nav/plans/030-in-progress/2026-11-21-ship-it.md';
const planRecord = (() => {
  const started = '2026-11-21T08:00:00Z';
  const document = {
    ...{ schema: 'puni.plan/7', revision: 1, replaces: [], reshaped: false, size: 'normal' },
    run: {
      ...{ id: 'plan-run', workflow: 'plan', definitionDigest: 'd'.repeat(64) },
      ...{ startedAt: started, endedAt: started },
    },
    ...{ settings: {}, rounds: [], reviews: [], points: [], confidence: 100 },
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    ...{ outcome: 'abandoned', reason: 'No longer wanted.' },
  };
  const block = JSON.stringify(document, null, 2);
  return `---\nkind: plan\nstatus: 030-in-progress\n---\n\n# Ship it\n\n\`\`\`json puni-data\n${block}\n\`\`\`\n`;
})();
const localFinding = 'bur/findings/020-confirmed/2026-11-22-a-local-finding.md';
/**
 * Records `main` after {@link deliveryCommits}: run-1's status move, then a filing under a run only
 * a store holds. State merge c1, which run-1's filed report lists, names run-2 in a trailer.
 */
const [e6, e7] = ['e6', 'e7'].map((pair) => pair.repeat(20)) as [string, string];
const trackingCommits = {
  ...deliveryCommits,
  [state]: {
    ...deliveryCommits[state],
    [fetchedMain]: deliveryCommits[state][fetchedMain].map((commit) =>
      commit.hash === c1 ? { ...commit, message: `${commit.message}\nPuni-Run: run-2\n` } : commit,
    ),
  },
  [records]: {
    [fetchedMain]: [
      listed(e7, '2026-11-22T23:00:00Z', `file ${localFinding}\n\nPuni-Run: run-local`, [e6], {
        [localFinding]: '---\nkind: finding\n---\n\nA finding a local run filed.\n',
      }),
      listed(
        e6,
        '2026-11-22T22:00:00Z',
        `Move ${planInProgress} to 030-in-progress\n\nPuni-Run: run-1`,
        [deliveryCommits[records][fetchedMain][0]?.hash ?? ''],
        { [planInProgress]: planRecord },
      ),
      ...deliveryCommits[records][fetchedMain],
    ],
  },
};
const trackingOptions: PuniMemoryHostOptions = {
  merges: deliveryMerges,
  commitHistory: trackingCommits,
};

const runStore = '/w/runs/state.sqlite';
/** A run record as `puni workflow run` keeps it in its store. */
const storedRun = (runId: string, workflow: string, startedAt: string, journal?: string) => ({
  ...{ version: 5, runId, workflow, startedAt, definitionDigest: 'e'.repeat(64) },
  inputs: journal === undefined ? {} : { journal },
  env: { workspace: { root: state } },
});

/** The breakdown's delivery section over `fixture`, with `heldStores` given by path. */
async function readTracking(
  changes: Partial<PuniAssessOutcomesRequest> = {},
  fixture: PuniMemoryTree = tree,
  hostOptions: PuniMemoryHostOptions = trackingOptions,
  heldStores: Readonly<Record<string, readonly object[]>> = {},
): Promise<Record<string, unknown>> {
  const run = await assess({ ...changes, json: true }, fixture, hostOptions, heldStores);
  if (run.code !== 0) throw new Error(`assess outcomes exited ${String(run.code)}: ${run.stderr}`);
  const breakdown = JSON.parse(run.stdout) as { readonly deliveries?: Record<string, unknown> };
  return breakdown.deliveries ?? {};
}

const rowOf = (deliveries: Record<string, unknown>, commit: string) =>
  (deliveries['rows'] as readonly PuniDelivery[] | undefined)?.find((row) => row.commit === commit);

/** A Claude Code line recording what a UserPromptSubmit hook added, in a session at `cwd`. */
function hookLine(cwd: string, content: string, at = '2026-11-22T09:00:00.000Z'): string {
  return JSON.stringify({
    type: 'attachment',
    attachment: {
      ...{ type: 'hook_success', hookName: 'UserPromptSubmit', hookEvent: 'UserPromptSubmit' },
      ...{ content, stdout: content, exitCode: 0, command: 'puni burokrat skills route || exit 1' },
    },
    timestamp: at,
    cwd,
    sessionId: 'h1',
  });
}
const directive =
  'PUNI routes every request in this repository through its workflows.\nBefore any other action this turn, load the `puni` skill.';
/** What the route hook prints in a records checkout that no system-state checkout registers. */
const missingStateDirective = `PUNI routes every request in ${records} through its workflows, but no system-state checkout beside it registers it.\n- no puni.json beside it\nBefore acting on a request that changes anything, say so.`;

/** A Codex rollout at `cwd` whose only hook output is `content`, as a developer message. */
const codexHookRollout = (cwd: string, content: string) =>
  lines(
    JSON.stringify({ type: 'session_meta', payload: { id: 'ch', cli_version: '0.1', cwd } }),
    JSON.stringify({
      timestamp: '2026-11-22T09:30:00.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: content }],
      },
    }),
  );

describe('[p20] burokrat assess outcomes tracks runs apart from what they deliver', () => {
  test("a build's status move is linked to the build run its trailer names, not to the planning run its plan carries", async () => {
    const deliveries = await readTracking();
    expect(rowOf(deliveries, e6)?.link).toEqual({
      kind: 'linked',
      run: 'run-1',
      workflow: 'build',
      evidence: 'run-trailer',
      records: [reportPaths.first],
    });
    expect(rowOf(deliveries, e6)?.subject).toBe(`Move ${planInProgress} to 030-in-progress`);
    expect(rowOf(deliveries, c1)?.link).toMatchObject({ kind: 'linked', run: 'run-1' });
  });

  test('a trailer naming a run that only a local run store holds is unlinked with that store and without it', async () => {
    const unfiled = {
      kind: 'unlinked',
      reason: 'trailer-run-unfiled',
      runs: ['run-local'],
    } as const;
    const without = await readTracking();
    expect(rowOf(without, e7)?.link).toEqual(unfiled);
    const withStore = await readTracking(
      { runStores: [runStore] },
      { ...tree, [runStore]: 'sqlite' },
      trackingOptions,
      { [runStore]: [storedRun('run-local', 'record', '2026-11-22T22:30:00Z')] },
    );
    expect(rowOf(withStore, e7)?.link).toEqual(unfiled);
    expect(withStore['rows']).toEqual(without['rows']);
  });

  test('hook firings, started runs and runs that delivered are counted apart', async () => {
    const logged: PuniMemoryTree = {
      ...tree,
      [`${claudeProjects}/-w-demo/hooks.jsonl`]: lines(
        hookLine(state, directive),
        hookLine(state, directive, '2026-11-22T10:00:00.000Z'),
        hookLine(records, directive),
        hookLine(state, directive, '2026-11-21T10:00:00.000Z'),
        hookLine(state, 'Another hook said something else.'),
        hookLine(records, missingStateDirective, '2026-11-22T11:00:00.000Z'),
      ),
      [`${codexSessions}/2026/11/22/rollout-hook.jsonl`]: codexHookRollout(
        records,
        missingStateDirective,
      ),
      [runStore]: 'sqlite',
    };
    const deliveries = await readTracking({ runStores: [runStore] }, logged, trackingOptions, {
      [runStore]: [storedRun('run-local', 'record', '2026-11-22T22:30:00Z')],
    });
    expect(deliveries['hookFirings']).toEqual([
      {
        harness: 'claude-code',
        kind: 'observed',
        roots: [
          { root: state, firings: 2 },
          { root: records, firings: 2 },
        ],
      },
      { harness: 'codex', kind: 'observed', roots: [{ root: records, firings: 1 }] },
    ]);
    const claudeOnly = Object.fromEntries(
      Object.entries(logged).filter(([path]) => !path.startsWith(codexSessions)),
    );
    const unhooked = await readTracking({}, { ...tree, ...claudeOnly });
    expect((unhooked['hookFirings'] as readonly unknown[])[1]).toEqual({
      harness: 'codex',
      kind: 'not-observed',
    });
    expect(deliveries['runsStarted']).toMatchObject({
      runs: [{ run: 'run-1' }, { run: 'run-2' }, { run: 'run-local' }],
      workflows: { build: 2, record: 1 },
      conflicting: [],
      stores: [runStore],
    });
    expect(deliveries['runsDelivered']).toEqual({
      runs: [
        { run: 'run-1', workflow: 'build', deliveries: 3 },
        { run: 'run-2', workflow: 'build', deliveries: 2 },
      ],
      workflows: { build: 2 },
    });
  });

  test('refused attempts and stopped leaves are counted from leaf journals, naming each build whose journal is absent', async () => {
    const journal = `${state}/journal-1/leaves.json`;
    const ownerJournal = `${state}/journal-4/leaves.json`;
    const fixture: PuniMemoryTree = {
      ...tree,
      [runStore]: 'sqlite',
      [journal]: JSON.stringify({
        '010': { state: 'done', failures: 1, delivery: 'merged' },
        '020': { state: 'failed', failures: 1, reason: 'the gate failed', stops: ['gate'] },
        '030': { state: 'failed', failures: 3, reason: 'the gate failed again' },
      }),
      [ownerJournal]: JSON.stringify({
        '010': { state: 'failed', failures: 3, reason: 'the owner holds it' },
      }),
    };
    const mixed = buildReport(
      'run-1',
      [c1, nestedContribution.slice(0, 12)],
      [{ number: '020', cited: 'Puni-Run-Started: run-op plan 2026-11-22T09:00:00Z' }],
    );
    const mixedOptions: PuniMemoryHostOptions = {
      ...trackingOptions,
      commitHistory: {
        ...trackingCommits,
        [records]: {
          [fetchedMain]: trackingCommits[records][fetchedMain].map((commit) => ({
            ...commit,
            changes: Object.fromEntries(
              Object.entries(commit.changes).map(([path, text]) => [
                path,
                path === reportPaths.first ? mixed : text,
              ]),
            ),
          })),
        },
      },
    };
    const deliveries = await readTracking({ runStores: [runStore] }, fixture, mixedOptions, {
      [runStore]: [
        storedRun('run-1', 'build', '2026-11-22T08:00:00Z', 'journal-1'),
        storedRun('run-3', 'build', '2026-11-22T09:00:00Z', 'journal-3'),
        storedRun('run-4', 'build', '2026-11-22T10:00:00Z', 'journal-4'),
      ],
    });
    expect(deliveries['leafOutcomes']).toEqual({
      merged: { count: 2, source: 'filed-build-reports' },
      refusedAttempts: { count: 2, source: 'leaf-journals' },
      stoppedLeaves: { count: 2, source: 'leaf-journals' },
      indeterminateRefusals: [
        { run: 'run-1', leaf: '030' },
        { run: 'run-4', leaf: '010' },
      ],
      journals: [
        { run: 'run-1', path: journal },
        { run: 'run-4', path: ownerJournal },
      ],
      absentJournals: ['run-2', 'run-3'],
    });
    expect(deliveries['runsStarted']).toMatchObject({
      runs: expect.arrayContaining([
        expect.objectContaining({ run: 'run-op', workflow: 'plan' }),
      ]) as unknown,
    });
  });

  test('the delivery report gives counts and observed outcomes and no value field', async () => {
    const deliveries = await readTracking();
    expect(Object.keys(deliveries).sort()).toEqual([
      'counts',
      'hookFirings',
      'leafOutcomes',
      'rows',
      'runsDelivered',
      'runsStarted',
    ]);
    const keys = (value: unknown): readonly string[] =>
      Array.isArray(value)
        ? value.flatMap(keys)
        : typeof value === 'object' && value !== null
          ? Object.entries(value).flatMap(([key, inner]) => [key, ...keys(inner)])
          : [];
    expect(
      keys(deliveries).filter((key) => /value|saving|attribut|micros|cost|price/iu.test(key)),
    ).toEqual([]);
    const run = await assess({}, tree, trackingOptions);
    expect(run.stdout).not.toMatch(/deliveries:[\s\S]*(?:USD|saving|value|attribut)/iu);
  });

  test("a run a filed build report's citation names as started is counted once in its period, with no run store and beside a store that holds it", async () => {
    const cited = 'bur/assessments/040-completed/2026-11-22-build-cited.md';
    const citation = { kind: 'build-report-citation', record: cited, leaf: '010' } as const;
    const report = JSON.stringify(
      {
        schema: 'puni.assessment/4',
        plan: { path: 'nav/plans/040-completed/2026-11-21-ship-it.md', digest: 'd'.repeat(64) },
        gate: { revision: c5, passed: true },
        review: { record: 'bur/assessment-reviews/020-confirmed/2026-11-22-final-review.md' },
        leaves: [
          {
            ...{ number: '010', tests: [], docs: [], scores: [90], points: [], docsNone: [] },
            cited: [
              'Started what the leaf asked.',
              'Puni-Run-Started: run-a plan 2026-11-22T09:00:00Z',
              'Puni-Run-Started: run-b review 2026-11-22T10:00:00Z',
              'Puni-Run-Started: run-c plan 2026-11-20T10:00:00Z',
            ].join('\n'),
          },
        ],
        run: {
          ...{ id: 'run-cite', workflow: 'build', definitionDigest: 'e'.repeat(64) },
          startedAt: '2026-11-20T08:00:00Z',
        },
      },
      null,
      2,
    );
    const filing = `---\nkind: assessment\nstatus: 040-completed\n---\n\n# Build\n\n\`\`\`json puni-data\n${report}\n\`\`\`\n`;
    const e8 = 'e8'.repeat(20);
    const citing: PuniMemoryHostOptions = {
      merges: deliveryMerges,
      commitHistory: {
        ...deliveryCommits,
        [records]: {
          [fetchedMain]: [
            listed(e8, '2026-11-22T12:00:00Z', 'file a build report', [], { [cited]: filing }),
          ],
        },
      },
    };
    const counted = { plan: 1, review: 1 };

    const bare = await readTracking({}, tree, citing);
    expect(bare['runsStarted']).toEqual({
      runs: [
        {
          run: 'run-a',
          workflow: 'plan',
          startedAt: '2026-11-22T09:00:00.000Z',
          sources: [citation],
        },
        {
          run: 'run-b',
          workflow: 'review',
          startedAt: '2026-11-22T10:00:00.000Z',
          sources: [citation],
        },
      ],
      workflows: counted,
      conflicting: [],
      stores: [],
    });

    const store = { kind: 'run-store', path: runStore } as const;
    const beside = await readTracking(
      { runStores: [runStore] },
      { ...tree, [runStore]: 'sqlite' },
      citing,
      { [runStore]: [storedRun('run-a', 'plan', '2026-11-22T09:00:00Z')] },
    );
    expect(beside['runsStarted']).toEqual({
      runs: [
        {
          ...{ run: 'run-a', workflow: 'plan', startedAt: '2026-11-22T09:00:00.000Z' },
          sources: [store, citation],
        },
        {
          run: 'run-b',
          workflow: 'review',
          startedAt: '2026-11-22T10:00:00.000Z',
          sources: [citation],
        },
      ],
      workflows: counted,
      conflicting: [],
      stores: [runStore],
    });
  });
});

describe('[p30] burokrat assess outcomes leaves a run whose sources disagree out of dated counts', () => {
  test.each([
    [
      'the citation starts it in the period and the store before it',
      '2026-11-22T01:00:00Z',
      '2026-11-21T23:00:00Z',
    ],
    [
      'the store starts it in the period and the citation before it',
      '2026-11-21T23:00:00Z',
      '2026-11-22T01:00:00Z',
    ],
  ] as const)('%s', async (_name, citedStart, storedStart) => {
    const cited = 'bur/assessments/040-completed/2026-11-22-build-x.md';
    const report = JSON.stringify({
      schema: 'puni.assessment/4',
      plan: { path: 'nav/plans/040-completed/2026-11-21-ship-it.md', digest: 'd'.repeat(64) },
      gate: { revision: c5, passed: true },
      review: { record: 'bur/assessment-reviews/020-confirmed/2026-11-22-final-review.md' },
      leaves: [
        {
          ...{ number: '010', tests: [], docs: [], scores: [90], points: [], docsNone: [] },
          cited: `Puni-Run-Started: run-x plan ${citedStart}`,
        },
      ],
      run: {
        ...{ id: 'run-cite', workflow: 'build', definitionDigest: 'e'.repeat(64) },
        startedAt: '2026-11-20T08:00:00Z',
      },
    });
    const filing = `---\nkind: assessment\nstatus: 040-completed\n---\n\n# Build\n\n\`\`\`json puni-data\n${report}\n\`\`\`\n`;
    const citing: PuniMemoryHostOptions = {
      merges: deliveryMerges,
      commitHistory: {
        ...deliveryCommits,
        [records]: {
          [fetchedMain]: [
            listed('e9'.repeat(20), '2026-11-22T12:00:00Z', 'file', [], { [cited]: filing }),
          ],
        },
      },
    };
    const other = '/w/runs/other.sqlite';
    const fixture = { ...tree, [runStore]: 'sqlite', [other]: 'sqlite' };
    const held = {
      [runStore]: [storedRun('run-x', 'plan', storedStart)],
      [other]: [storedRun('run-y', 'plan', '2026-11-22T02:00:00Z')],
    };
    const claims = [
      { source: { kind: 'run-store', path: runStore }, workflow: 'plan', startedAt: storedStart },
      {
        source: { kind: 'build-report-citation', record: cited, leaf: '010' },
        workflow: 'plan',
        startedAt: citedStart,
      },
    ];
    for (const stores of [
      [runStore, other],
      [other, runStore],
    ]) {
      const started = (await readTracking({ runStores: stores }, fixture, citing, held))[
        'runsStarted'
      ] as Record<string, unknown>;
      expect(started['conflicting']).toEqual([{ run: 'run-x', claims }]);
      expect(started['runs']).toEqual([
        {
          ...{ run: 'run-y', workflow: 'plan', startedAt: '2026-11-22T02:00:00.000Z' },
          sources: [{ kind: 'run-store', path: other }],
        },
      ]);
      expect(started['workflows']).toEqual({ plan: 1 });
    }
  });
});
