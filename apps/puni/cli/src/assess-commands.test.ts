import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  fixtureRemotes,
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { makeStateRepository } from './repository.test-host';
import { type PuniTestInProcessCli, openInProcessPuni } from './in-process.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: PuniTestInProcessCli;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

function runPuni(args: readonly string[], cwd: string) {
  return puni.run(args, cwd);
}

/** Runs git in `root` with its commits dated `date`. */
function runGitAt(root: string, args: readonly string[], date: string): void {
  const child = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: root,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
}

/** The full hash of the commit `revision` names in `root`. */
function readHash(root: string, revision: string): string {
  const child = Bun.spawnSync(['git', 'rev-parse', '--verify', `${revision}^{commit}`], {
    cwd: root,
  });
  if (child.exitCode !== 0)
    throw new Error(`git rev-parse ${revision}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

/** The first twelve digits of the commit `revision` names in `root`, as the summary shows it. */
function readShownHash(root: string, revision: string): string {
  return readHash(root, revision).slice(0, 12);
}

/** Lets git reach a scratch remote by its path or `file://` URL, which a harness may forbid. */
const fileTransport = ['-c', 'protocol.file.allow=always'] as const;

/**
 * Moves `main` of the bare `remote` to that of `root`, as a push from `root` would; the remote
 * fetches it, since a leaf's round refuses every push.
 */
function moveRemoteMain(remote: string, root: string): void {
  runGit(remote, [...fileTransport, 'fetch', '-q', root, 'main:main']);
}

/** Publishes `main` of `root` to a new bare remote, made its `origin`, and fetches it back. */
function publishMain(root: string): string {
  const remote = join(scratchDirectories.createDirectory('puni-assess-remote-'), 'remote.git');
  runGit(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  moveRemoteMain(remote, root);
  runGit(root, ['remote', 'add', 'origin', remote]);
  runGit(root, [...fileTransport, 'fetch', '-q', 'origin']);
  return remote;
}

/** One streamed line of a Claude Code request on `feat-a`, at the shipped card's Opus 5.5. */
function claudeLine(output: number): string {
  return JSON.stringify({
    type: 'assistant',
    sessionId: 's1',
    timestamp: '2026-11-22T10:00:00.000Z',
    version: '2.1.0',
    requestId: 'r1',
    gitBranch: 'feat-a',
    message: {
      model: 'claude-opus-5-5',
      usage: { input_tokens: 1_000_000, output_tokens: output, cache_read_input_tokens: 0 },
    },
  });
}

describe('[p20] burokrat assess outcomes in process, over a repository with a merge', () => {
  let state = '';
  let records = '';
  let logs = '';

  beforeEach(() => {
    state = makeStateRepository(scratchDirectories);
    runGit(state, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    runGitAt(state, ['add', '-A'], '2026-11-22T08:00:00Z');
    runGitAt(state, ['commit', '-qm', 'state'], '2026-11-22T08:00:00Z');
    runGit(state, ['checkout', '-qb', 'feat-a']);
    writeRepositoryFile(state, 'a.md', 'a');
    runGitAt(state, ['add', '-A'], '2026-11-22T09:00:00Z');
    runGitAt(state, ['commit', '-qm', 'a'], '2026-11-22T09:00:00Z');
    runGit(state, ['checkout', '-q', 'main']);
    runGitAt(
      state,
      ['merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from acme/feat-a', 'feat-a'],
      '2026-11-22T12:00:00Z',
    );
    records = join(dirname(state), 'demo-records');
    writeRepositoryFile(records, 'puni.json', formatRegistry('system-records', fixtureRemotes, 1));
    runGit(records, ['init', '-q', '-b', 'main']);
    runGitAt(records, ['add', '-A'], '2026-11-22T13:00:00Z');
    runGitAt(records, ['commit', '-qm', 'records'], '2026-11-22T13:00:00Z');
    publishMain(state);
    publishMain(records);
    logs = scratchDirectories.createDirectory('puni-assess-logs-');
    writeRepositoryFile(
      logs,
      'claude/-demo/s1.jsonl',
      `${[claudeLine(10_000), claudeLine(100_000), '{"type":"assis'].join('\n')}\n`,
    );
    writeRepositoryFile(logs, 'codex/2026/11/22/rollout.jsonl', '');
  });

  const assess = (cwd: string, ...extra: string[]) =>
    runPuni(
      [
        'burokrat',
        'assess',
        'outcomes',
        '--since',
        '2026-11-22T00:00:00Z',
        '--until',
        '2026-11-23T00:00:00Z',
        '--claude-projects',
        join(logs, 'claude'),
        '--codex-sessions',
        join(logs, 'codex'),
        ...extra,
      ],
      cwd,
    );

  test('prints the summary at the shipped list prices and exits 0', async () => {
    expect(await assess(state)).toEqual({
      code: 0,
      stderr: '',
      stdout: [
        'acme/demo from 2026-11-22T00:00:00.000Z to 2026-11-23T00:00:00.000Z',
        'accepted outcomes: 1',
        'cost: 6.00 USD API-equivalent at the shipped rate card, 1 usage rows',
        'per outcome: 6.00 USD',
        'attributed: 6.00 USD, coverage 100.0%',
        'remainder: 0.00 USD',
        '  ambiguous-references: 0.00 USD',
        '  no-branch: 0.00 USD',
        '  on-default-branch: 0.00 USD',
        '  branch-not-accepted: 0.00 USD',
        'unpriced: 0 rows',
        'unreadable lines skipped: 1',
        'deliveries: 3, 0 linked, 3 unlinked',
        `  acme/demo origin/main at ${readHash(state, 'origin/main')}: 2 delivered, 0 linked, 2 unlinked`,
        `  acme/demo-records origin/main at ${readHash(records, 'origin/main')}: 1 delivered, 0 linked, 1 unlinked`,
        ...[readShownHash(state, 'main~1'), readShownHash(state, 'main')].map(
          (hash) => `  acme/demo ${hash} unlinked, no filed report or record names its run`,
        ),
        `  acme/demo-records ${readShownHash(records, 'main')} unlinked, no filed report or record names its run`,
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

  test('--json prints the whole breakdown, the merge read from git', async () => {
    const run = await assess(state, '--json');
    expect([run.code, run.stderr]).toEqual([0, '']);
    const breakdown: unknown = JSON.parse(run.stdout);
    expect(breakdown).toMatchObject({
      acceptedOutcomes: 1,
      pricedMicros: 6_000_000,
      outcomes: [
        {
          mergedAt: '2026-11-22T12:00:00.000Z',
          pullRequest: 7,
          headBranch: 'feat-a',
          micros: 6_000_000,
          rules: { 'pull-request-reference': 0, branch: 1 },
        },
      ],
      unreadableLines: [{ path: join(logs, 'claude/-demo/s1.jsonl'), line: 3 }],
    });
  });

  test('a period that is none exits 2; no repository exits 10, each with one error line', async () => {
    const refused = await runPuni(
      [
        'b',
        'assess',
        'outcomes',
        '--since',
        '2026-11-22T00:00:00Z',
        '--until',
        '2026-11-21T00:00:00Z',
      ],
      state,
    );
    expect(refused).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: the period is refused: 2026-11-21T00:00:00Z is not after 2026-11-22T00:00:00Z\n',
    });
    const nowhere = await assess(logs);
    expect([nowhere.code, nowhere.stdout]).toEqual([10, '']);
    expect(nowhere.stderr).toStartWith(`error: no puni.json in ${logs} or any directory above it`);
  });

  test('a checkout with no fetched origin/main fails naming it and the ref', async () => {
    runGit(records, ['update-ref', '-d', 'refs/remotes/origin/main']);
    const run = await assess(state);
    expect([run.code, run.stdout]).toEqual([1, '']);
    expect(run.stderr).toStartWith(
      `error: the records repository's checkout ${records} has no fetched refs/remotes/origin/main: `,
    );
    expect(run.stderr).toContain('run git fetch in it');
  });

  test('without the records checkout the command fails naming it', async () => {
    rmSync(records, { recursive: true, force: true });
    const run = await assess(state);
    expect([run.code, run.stdout]).toEqual([11, '']);
    expect(run.stderr).toContain(`the system-records repository is not checked out at ${records}`);
  });
});

/** A commit message and the instant it is committed at. */
type Step = readonly [message: string, date: string];

/** Writes `text` at `path` in `root` and commits it alone with `message` at `date`. */
function commitFile(root: string, path: string, text: string, [message, date]: Step): void {
  writeRepositoryFile(root, path, text);
  runGitAt(root, ['add', '--', path], date);
  runGitAt(root, ['commit', '-qm', message], date);
}

/**
 * Bare state and records remotes, each `main` holding the registry's commit dated the day before
 * the period, then `steps` oldest first.
 */
function makeRemotes(steps: {
  readonly state: readonly Step[];
  readonly records: readonly Step[];
}): Readonly<Record<'state' | 'records', string>> {
  const state = makeStateRepository(scratchDirectories);
  runGit(state, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  runGitAt(state, ['add', '-A'], '2026-11-21T08:00:00Z');
  runGitAt(state, ['commit', '-qm', 'state'], '2026-11-21T08:00:00Z');
  const records = join(dirname(state), 'demo-records');
  writeRepositoryFile(records, 'puni.json', formatRegistry('system-records', fixtureRemotes, 1));
  runGit(records, ['init', '-q', '-b', 'main']);
  runGitAt(records, ['add', '-A'], '2026-11-21T13:00:00Z');
  runGitAt(records, ['commit', '-qm', 'records'], '2026-11-21T13:00:00Z');
  steps.state.forEach((step, index) => {
    commitFile(state, `step-${String(index)}.md`, step[0], step);
  });
  steps.records.forEach((step, index) => {
    commitFile(records, `step-${String(index)}.md`, step[0], step);
  });
  return { state: publishMain(state), records: publishMain(records) };
}

/**
 * A state and a records checkout cloned beside each other from the `file://` URLs of `remotes`,
 * each with its own `git clone` options, as one person's pair.
 */
function cloneBeside(
  remotes: Readonly<Record<'state' | 'records', string>>,
  options: { readonly state?: readonly string[]; readonly records?: readonly string[] } = {},
): Readonly<Record<'state' | 'records', string>> {
  const place = scratchDirectories.createDirectory('puni-assess-pair-');
  const clone = (remote: string, given: readonly string[], name: string) => {
    const root = join(place, name);
    runGit(place, [...fileTransport, 'clone', '-q', ...given, `file://${remote}`, root]);
    return root;
  };
  return {
    state: clone(remotes.state, options.state ?? [], 'demo'),
    records: clone(remotes.records, options.records ?? [], 'demo-records'),
  };
}

/** A filed build report of `run` whose one leaf lists `commits`. */
function buildReport(run: string, commits: readonly string[]): string {
  const report = {
    schema: 'puni.assessment/4',
    plan: { path: 'nav/plans/040-completed/2026-11-21-ship-it.md', digest: 'd'.repeat(64) },
    gate: { revision: commits[0] ?? '', passed: true },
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

const reportPath = (name: string) => `bur/assessments/040-completed/2026-11-22-${name}.md`;

interface PrintedDeliveries {
  readonly counts?: readonly { readonly repository: string; readonly tip: string }[];
  readonly rows?: readonly { readonly commit: string; readonly link: unknown }[];
}

const noRunEvidence = { kind: 'unlinked', reason: 'no-run-evidence' } as const;

describe('[p20] burokrat assess outcomes reads what was fetched', () => {
  let logs = '';

  beforeEach(() => {
    logs = scratchDirectories.createDirectory('puni-assess-logs-');
    writeRepositoryFile(logs, 'claude/.keep', '');
    writeRepositoryFile(logs, 'codex/.keep', '');
  });

  const assess = (cwd: string, ...extra: string[]) =>
    runPuni(
      [
        ...['burokrat', 'assess', 'outcomes'],
        ...['--since', '2026-11-22T00:00:00Z', '--until', '2026-11-23T00:00:00Z'],
        ...['--claude-projects', join(logs, 'claude'), '--codex-sessions', join(logs, 'codex')],
        ...extra,
      ],
      cwd,
    );

  /** The deliveries `--json` gives from `cwd`; a breakdown without them gives none. */
  const readDeliveries = async (cwd: string): Promise<PrintedDeliveries> => {
    const run = await assess(cwd, '--json');
    if (run.code !== 0)
      throw new Error(`assess outcomes exited ${String(run.code)}: ${run.stderr}`);
    const breakdown = JSON.parse(run.stdout) as { readonly deliveries?: PrintedDeliveries };
    return breakdown.deliveries ?? {};
  };
  const linkOf = (deliveries: PrintedDeliveries, commit: string) =>
    deliveries.rows?.find((row) => row.commit === commit)?.link;
  const commitsOf = (deliveries: PrintedDeliveries) =>
    deliveries.rows?.map(({ commit }) => commit) ?? [];

  test('deliveries come from each fetched origin/main and the records committed at its tip, not local commits or uncommitted records', async () => {
    const remotes = makeRemotes({
      state: [
        ['x: a delivery', '2026-11-22T09:00:00Z'],
        ['y: another delivery', '2026-11-22T10:00:00Z'],
      ],
      records: [],
    });
    const reader = cloneBeside(remotes);
    const publisher = cloneBeside(remotes);
    const fetched = {
      state: readHash(reader.state, 'origin/main'),
      records: readHash(reader.records, 'origin/main'),
    };
    const [x, y] = [readHash(reader.state, 'origin/main~1'), fetched.state];
    commitFile(reader.state, 'local.md', 'local', ['only on local main', '2026-11-22T11:00:00Z']);
    const local = readHash(reader.state, 'main');
    const localReport = reportPath('local-build');
    commitFile(reader.records, localReport, buildReport('run-local', [x]), [
      'assessment: a build filed only on local main',
      '2026-11-22T11:00:00Z',
    ]);
    writeRepositoryFile(reader.records, localReport, buildReport('run-local', [x, y]));
    writeRepositoryFile(
      reader.records,
      reportPath('untracked-build'),
      buildReport('run-untracked', [y]),
    );
    commitFile(publisher.state, 'z.md', 'z', ['z: a pushed delivery', '2026-11-22T12:00:00Z']);
    moveRemoteMain(remotes.state, publisher.state);
    const published = reportPath('published-build');
    commitFile(publisher.records, published, buildReport('run-pub', [x]), [
      'assessment: the published build',
      '2026-11-22T12:00:00Z',
    ]);
    moveRemoteMain(remotes.records, publisher.records);
    const pushed = {
      state: readHash(remotes.state, 'main'),
      records: readHash(remotes.records, 'main'),
    };

    const before = await readDeliveries(reader.state);
    expect(before.counts?.map(({ tip }) => tip)).toEqual([fetched.state, fetched.records]);
    expect(pushed).not.toEqual(fetched);
    expect((await assess(reader.state)).stdout).toContain(
      [
        `  acme/demo origin/main at ${fetched.state}: 2 delivered, 0 linked, 2 unlinked`,
        `  acme/demo-records origin/main at ${fetched.records}: 0 delivered, 0 linked, 0 unlinked`,
      ].join('\n'),
    );
    expect([linkOf(before, x), linkOf(before, y)]).toEqual([noRunEvidence, noRunEvidence]);
    expect(commitsOf(before)).toEqual([x, y]);

    runGit(reader.state, [...fileTransport, 'fetch', '-q']);
    runGit(reader.records, [...fileTransport, 'fetch', '-q']);
    const after = await readDeliveries(reader.state);
    expect(after.counts?.map(({ tip }) => tip)).toEqual([pushed.state, pushed.records]);
    expect(linkOf(after, x)).toEqual({
      kind: 'linked',
      run: 'run-pub',
      workflow: 'build',
      evidence: 'report-lists-commit',
      records: [published],
    });
    expect(linkOf(after, y)).toEqual(noRunEvidence);
    expect(commitsOf(after)).toEqual([x, y, pushed.state, pushed.records]);
    expect(commitsOf(after)).not.toContain(local);
  });
});

/**
 * Remotes whose state tip is dated before the period above a first parent dated inside it, so a
 * depth-one clone's cut is dated before the period yet hides an in-period delivery; records hold
 * two deliveries, the earlier hidden by a depth-one clone.
 */
function makeHistoryRemotes() {
  return makeRemotes({
    state: [
      ['a delivery dated inside the period', '2026-11-22T10:00:00Z'],
      ['a tip dated before the period', '2026-11-21T20:00:00Z'],
    ],
    records: [
      ['a records delivery', '2026-11-22T11:00:00Z'],
      ['a later records delivery', '2026-11-22T12:00:00Z'],
    ],
  });
}

describe.each([
  {
    clone: 'a depth-one clone',
    options: ['--depth', '1'],
    settings: [],
    problem: 'is a shallow clone',
    remedy: 'clone it without --depth, or run git fetch --unshallow in it',
  },
  {
    clone: 'a full clone marked only by remote.origin.partialclonefilter',
    options: [],
    settings: [['remote.origin.partialclonefilter', 'blob:none']],
    problem: 'is a partial clone',
    remedy: 'use an ordinary full clone made without --filter',
  },
] as const)(
  '[p20] burokrat assess outcomes refuses $clone',
  ({ options, settings, problem, remedy }) => {
    let logs = '';

    beforeEach(() => {
      logs = scratchDirectories.createDirectory('puni-assess-logs-');
      writeRepositoryFile(logs, 'claude/.keep', '');
      writeRepositoryFile(logs, 'codex/.keep', '');
    });

    const assess = (cwd: string, ...extra: string[]) =>
      runPuni(
        [
          ...['burokrat', 'assess', 'outcomes'],
          ...['--since', '2026-11-22T00:00:00Z', '--until', '2026-11-23T00:00:00Z'],
          ...['--claude-projects', join(logs, 'claude'), '--codex-sessions', join(logs, 'codex')],
          ...extra,
        ],
        cwd,
      );

    test.each(['state', 'records'] as const)(
      'of the %s remote, naming it, its checkout and what to do, with no delivery rows or counts',
      async (refused) => {
        const remotes = makeHistoryRemotes();
        const pair = cloneBeside(remotes, { [refused]: options });
        for (const [key, value] of settings) runGit(pair[refused], ['config', key, value]);
        for (const json of [[], ['--json']]) {
          const run = await assess(pair.state, ...json);
          expect([run.code, run.stdout]).toEqual([1, '']);
          expect(run.stderr).toStartWith(
            `error: the ${refused} repository's checkout ${pair[refused]} ${problem}`,
          );
          expect(run.stderr).toContain(remedy);
        }
      },
    );

    test('while ordinary full clones of the same remotes at the same tips report every delivery', async () => {
      const remotes = makeHistoryRemotes();
      const pair = cloneBeside(remotes);
      const run = await assess(pair.state, '--json');
      expect([run.code, run.stderr]).toEqual([0, '']);
      const { deliveries } = JSON.parse(run.stdout) as { readonly deliveries: PrintedDeliveries };
      expect(deliveries.counts?.map(({ tip }) => tip)).toEqual([
        readHash(remotes.state, 'main'),
        readHash(remotes.records, 'main'),
      ]);
      expect(deliveries.rows?.map(({ commit }) => commit)).toEqual([
        readHash(remotes.state, 'main~1'),
        readHash(remotes.records, 'main~1'),
        readHash(remotes.records, 'main'),
      ]);
    });
  },
);
