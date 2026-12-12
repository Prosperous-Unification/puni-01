import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isRecordStatus, recordNameOf, type PuniRecordStatus } from '@puni-monorepo/shared-records';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { type PuniTestCheckHost, openCheckHost } from './check.test-host';
import {
  describeRecord,
  makeRepositoryPair,
  pinFixtureRulesVersion,
  writeRecord,
} from './repository-pair.test-host';
import { latestRulesVersion } from './rule-set.rule';
import { judgeRecordLifecycle } from './rules/records-lifecycle.rule';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const author = 'h_host/u_user/w_none/h_claude-code/m_model-1/e_high';
const draft = 'nav/research/010-draft/2026-01-05-tea.md';
const confirmed = 'nav/research/020-confirmed/2026-01-05-tea.md';
const started = 'nav/research/030-in-progress/2026-01-05-tea.md';
const other = 'nav/research/020-confirmed/2026-01-05-coffee.md';

let state = '';
let records = '';
let host: PuniTestCheckHost;

beforeAll(() => {
  host = openCheckHost();
});

afterAll(async () => {
  await host.close();
});

function git(...args: string[]): string {
  const child = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: records,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

/** Commits everything in the records repository, returning the commit's abbreviated hash. */
function commit(message = 'change'): string {
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', '--short', 'HEAD');
}

const readText = (path: string): string => readFileSync(join(records, path), 'utf8');

/** Replaces `from`, which `path` must hold, with `to`. */
function replaceIn(path: string, from: string | RegExp, to: string): void {
  const text = readText(path);
  const changed = text.replace(from, to);
  if (changed === text) throw new Error(`${path} does not hold ${String(from)}`);
  writeRepositoryFile(records, path, changed);
}

/** Moves the file at `from` to `to`, as `git mv` does. */
function carry(from: string, to: string): void {
  mkdirSync(dirname(join(records, to)), { recursive: true });
  renameSync(join(records, from), join(records, to));
}

function openRecords() {
  return host.container.resolve('checkoutFiles').open(records, 'system-records');
}

/** Moves `record` as `puni burokrat record status` does. */
function moveRecord(record: string, status: PuniRecordStatus): void {
  host.container
    .resolve('recordsCatalog')
    .changeStatus(openRecords(), { record: recordNameOf(record), status, author });
}

/** Files a record that supersedes `supersedes`, as the commands that file records do. */
function fileSuccessor(supersedes: string): string {
  return host.container.resolve('recordsCatalog').file(openRecords(), {
    kind: 'research',
    title: 'Newer tea',
    commit: 'abc1234',
    topics: 'tea',
    summary: 'What tea is now.',
    supersedes,
    body: '# Newer tea\n\nIt is green.\n',
    author,
    rules: latestRulesVersion,
  });
}

/** Each finding since `base` as its commit and path, then its message. */
async function listFindings(base = 'base'): Promise<readonly (readonly [string, string])[]> {
  const run = await host.runCheck({ repo: 'system-records', commits: `${base}..HEAD` }, state);
  expect(run.stderr).toBe('');
  return [...run.stdout.matchAll(/^records\.lifecycle (\S+): (.*?); fix: /gmu)].map(
    ([, at = '', message = '']) => [at, message],
  );
}

beforeEach(() => {
  ({ state, records } = makeRepositoryPair(scratchDirectories, latestRulesVersion));
  writeRecord(records, draft, describeRecord(draft), 'It is black.');
  writeRecord(records, other, describeRecord(other), 'It is brown.');
  writeRepositoryFile(records, 'dash/now.md', 'Running.\n');
  writeRepositoryFile(records, 'nav/settings/plan/fast.json', '{}\n');
  commit('records');
  git('tag', 'base');
});

describe('[p10] a commit that rewrites what is filed', () => {
  test('is named with its record though the next commit reverts it', async () => {
    replaceIn(draft, 'black', 'white');
    const rewritten = commit();
    replaceIn(draft, 'white', 'black');
    const restored = commit();
    expect(git('diff', 'base', 'HEAD')).toBe('');
    expect(await listFindings()).toEqual(
      [rewritten, restored].sort().map((hash) => [`${hash}:${draft}`, 'changes its body'] as const),
    );
  });

  test('by removing a record is named though the next commit adds it back', async () => {
    const text = readText(draft);
    rmSync(join(records, draft));
    const removed = commit();
    writeRepositoryFile(records, draft, text);
    commit();
    expect(await listFindings()).toEqual([
      [`${removed}:${draft}`, 'is a filed record the commit removes'],
    ]);
  });

  test('fails the check, saying how to keep the record and which principle it breaks', async () => {
    replaceIn(draft, 'black', 'white');
    commit();
    const run = await host.runCheck({ repo: 'system-records', commits: 'base..HEAD' }, state);
    expect(run.code).toBe(1);
    expect(run.stdout).toContain(`; fix: ${judgeRecordLifecycle.remedy}\n`);
    expect(run.stdout).toContain('breaks state (State, not history): records.lifecycle\n');
  });

  test.each<[string, () => void, string, string]>([
    [
      'another title',
      () => {
        replaceIn(draft, 'title: A fixture record', 'title: Tea');
      },
      draft,
      'changes title',
    ],
    [
      'a new key',
      () => {
        replaceIn(draft, 'topics:', 'mood: calm\ntopics:');
      },
      draft,
      'changes mood',
    ],
    [
      'a second status',
      () => {
        replaceIn(draft, 'topics:', 'status: 010-draft\ntopics:');
      },
      draft,
      'adds, drops or reorders front matter keys',
    ],
    [
      'stamps alone',
      () => {
        replaceIn(draft, /updated-at: .*/u, 'updated-at: 2026-01-06T10:00:00Z');
      },
      draft,
      'changes updated-at with neither a status move nor a supersession',
    ],
    [
      'front matter nothing reads',
      () => {
        replaceIn(draft, 'title: A fixture record', 'A fixture record');
      },
      draft,
      'changes a record whose front matter cannot be read',
    ],
    [
      'a status no move gives',
      () => {
        replaceIn(draft, 'status: 010-draft', 'status: 030-in-progress');
        carry(draft, started);
      },
      started,
      'goes from status 010-draft to 030-in-progress with prev-status none, which is not one allowed move; commit each move on its own',
    ],
    [
      'a skipped status, hidden by the prev-status it would have had',
      () => {
        replaceIn(draft, 'status: 010-draft', 'status: 030-in-progress');
        replaceIn(draft, 'prev-status: none', 'prev-status: 020-confirmed');
        carry(draft, started);
      },
      started,
      'goes from status 010-draft to 030-in-progress with prev-status 020-confirmed, which is not one allowed move; commit each move on its own',
    ],
    [
      'another directory and not its status',
      () => {
        carry(draft, confirmed);
      },
      confirmed,
      'status is 010-draft, and it lies in 020-confirmed',
    ],
    [
      'a successor that does not answer',
      () => {
        replaceIn(draft, 'summary:', `superseded-by: ${recordNameOf(other)}\nsummary:`);
      },
      draft,
      `gains superseded-by: ${recordNameOf(other)}, which does not say supersedes: ${recordNameOf(draft)}`,
    ],
    [
      'another name',
      () => {
        carry(draft, draft.replace('tea', 'chai'));
      },
      draft,
      'is a filed record the commit removes',
    ],
    [
      'a symlink in its place',
      () => {
        rmSync(join(records, draft));
        symlinkSync('../../../dash/now.md', join(records, draft));
      },
      draft,
      'is a filed record the commit removes',
    ],
  ])('is found where it gives a record %s', async (_what, change, path, message) => {
    change();
    const hash = commit();
    expect(await listFindings()).toEqual([[`${hash}:${path}`, message]]);
  });
});

describe('[p10] a commit that makes the edits a filed record takes', () => {
  test.each<[string, () => void]>([
    [
      'one status move',
      () => {
        moveRecord(draft, '020-confirmed');
      },
    ],
    ['a supersession', () => void fileSuccessor(recordNameOf(draft))],
    [
      'a supersession and the move that closes the older record',
      () => {
        fileSuccessor(recordNameOf(draft));
        moveRecord(draft, '040-completed');
      },
    ],
    [
      'a supersession of several records',
      () => void fileSuccessor(`${recordNameOf(draft)}, ${recordNameOf(other)}`),
    ],
  ])('passes with %s', async (_what, change) => {
    change();
    commit();
    expect(await listFindings()).toEqual([]);
  });

  test('passes with a commit for each of several moves, back to a status it had', async () => {
    const statuses = ['020-confirmed', '030-in-progress', '040-completed', '030-in-progress'];
    for (const status of statuses.filter(isRecordStatus)) {
      moveRecord(draft, status);
      commit();
    }
    expect(await listFindings()).toEqual([]);
  });

  test('passes where a superseded record moves in a later commit, and its successor does', async () => {
    const successor = fileSuccessor(recordNameOf(draft));
    commit();
    moveRecord(draft, '040-completed');
    moveRecord(successor, '030-in-progress');
    commit();
    expect(await listFindings()).toEqual([]);
  });

  test('passes where a move that left both copies is finished in a later commit', async () => {
    const text = readText(draft);
    moveRecord(draft, '020-confirmed');
    writeRepositoryFile(records, draft, text);
    commit();
    rmSync(join(records, draft));
    commit();
    expect(await listFindings()).toEqual([]);
  });

  test('is found where the copy a stopped move left is not the record it replaces', async () => {
    const text = readText(draft);
    moveRecord(draft, '020-confirmed');
    replaceIn(confirmed, 'black', 'white');
    writeRepositoryFile(records, draft, text);
    commit();
    rmSync(join(records, draft));
    const finished = commit();
    expect(await listFindings()).toEqual([[`${finished}:${confirmed}`, 'changes its body']]);
  });

  test('passes where live files in dash/ and settings change or go', async () => {
    writeRepositoryFile(records, 'dash/now.md', 'Stopped.\n');
    writeRepositoryFile(records, 'nav/settings/plan/fast.json', '{"a":1}\n');
    commit();
    rmSync(join(records, 'dash/now.md'));
    rmSync(join(records, 'nav/settings/plan/fast.json'));
    commit();
    expect(await listFindings()).toEqual([]);
  });
});

test('[p10] a superseded-by is never dropped or pointed elsewhere', async () => {
  const successor = recordNameOf(fileSuccessor(recordNameOf(draft)));
  commit();
  git('tag', 'superseded');
  replaceIn(draft, `superseded-by: ${successor}`, `superseded-by: ${recordNameOf(other)}`);
  const pointed = commit();
  expect(await listFindings('superseded')).toEqual([
    [`${pointed}:${draft}`, `changes superseded-by from ${successor} to ${recordNameOf(other)}`],
  ]);
  git('tag', 'pointed');
  replaceIn(draft, /superseded-by: .*\n/u, '');
  const dropped = commit();
  expect(await listFindings('pointed')).toEqual([
    [`${dropped}:${draft}`, `drops superseded-by: ${recordNameOf(other)}`],
  ]);
});

describe('[p10] a merge is judged by what it does to the branch it lands on', () => {
  /** Merges `branch`, leaving the records as `from` holds them, and returns the merge's short hash. */
  function mergeKeeping(branch: string, from: string): string {
    git('merge', '-q', '--no-ff', '--no-commit', '-s', 'ours', branch);
    git('rm', '-rq', '--cached', '.');
    git('read-tree', '--reset', '-u', from);
    git('commit', '-q', '-m', 'merge');
    return git('rev-parse', '--short', 'HEAD');
  }

  /** A `side` branch from `base` that only adds a live file, then a record and a move on `main`. */
  function divergeFromBase(): void {
    git('branch', '-M', 'main');
    git('checkout', '-q', '-b', 'side');
    writeRepositoryFile(records, 'dash/side.md', 'Side.\n');
    commit('side');
    git('checkout', '-q', 'main');
    moveRecord(draft, '020-confirmed');
    writeRecord(records, newRecord, describeRecord(newRecord), 'It is red.');
    commit('main');
  }

  const newRecord = 'nav/research/020-confirmed/2026-01-06-rooibos.md';

  test('one that restores the side branch is found, though every other commit passes', async () => {
    divergeFromBase();
    const merge = mergeKeeping('side', 'side');
    const undone =
      'goes from status 020-confirmed to 010-draft with prev-status none, which no run of allowed moves gives';
    expect(await listFindings()).toEqual([
      [`${merge}:${draft}`, undone],
      [`${merge}:${newRecord}`, 'is a filed record the commit removes'],
    ]);
  });

  test('one a pull made, whose second parent is the published branch, is found the same', async () => {
    divergeFromBase();
    git('checkout', '-q', 'side');
    const merge = mergeKeeping('main', 'side');
    expect((await listFindings('main')).map(([at]) => at)).toEqual([
      `${merge}:${draft}`,
      `${merge}:${newRecord}`,
    ]);
  });

  test('one that brings a stale copy of a reopened record is found by its stamps', async () => {
    const stamps = (from: string, to: string, day: string) => ({
      ...{ status: to, 'prev-status': from, 'status-changed-at': `2026-02-${day}T10:00:00Z` },
      'updated-at': `2026-02-${day}T10:00:00Z`,
    });
    const reworked = describeRecord(draft, stamps('020-confirmed', '010-draft', '03'));
    const stale = describeRecord(confirmed, stamps('010-draft', '020-confirmed', '02'));
    rmSync(join(records, draft));
    writeRecord(records, confirmed, stale, 'It is black.');
    commit();
    git('branch', '-M', 'main');
    git('branch', 'side');
    rmSync(join(records, confirmed));
    writeRecord(records, draft, reworked, 'It is black.');
    commit();
    git('tag', 'reworked');
    git('checkout', '-q', 'side');
    commit('side');
    git('checkout', '-q', 'main');
    const merge = mergeKeeping('side', 'side');
    expect(await listFindings('reworked')).toEqual([
      [
        `${merge}:${confirmed}`,
        'takes status-changed-at back, as one restored to an earlier state does',
      ],
      [`${merge}:${confirmed}`, 'takes updated-at back, as one restored to an earlier state does'],
    ]);
  });

  test.each(['main', 'side'])(
    'one that brings several lifecycle edits passes, merged into %s',
    async (into) => {
      divergeFromBase();
      git('checkout', '-q', 'side');
      fileSuccessor(recordNameOf(other));
      commit();
      moveRecord(other, '030-in-progress');
      commit();
      moveRecord(other, '040-completed');
      commit();
      git('checkout', '-q', into);
      git('merge', '-q', '--no-ff', '-m', 'merge', into === 'main' ? 'side' : 'main');
      expect(await listFindings()).toEqual([]);
      expect(await listFindings('main~1')).toEqual([]);
    },
  );

  test('a rewrite on the side branch is named in its own commit and in the merge', async () => {
    divergeFromBase();
    git('checkout', '-q', 'side');
    replaceIn(other, 'brown', 'grey');
    const rewritten = commit();
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    const merge = git('rev-parse', '--short', 'HEAD');
    expect(new Set(await listFindings())).toEqual(
      new Set([rewritten, merge].map((hash) => [`${hash}:${other}`, 'changes its body'] as const)),
    );
  });
});

test('[p30] below its rules version the rule judges nothing and is named as newer', async () => {
  pinFixtureRulesVersion(state, judgeRecordLifecycle.since - 1);
  replaceIn(draft, 'black', 'white');
  commit();
  const run = await host.runCheck({ repo: 'system-records', commits: 'base..HEAD' }, state);
  expect(run.code).toBe(0);
  expect(run.stdout).toContain('add or change: records.lifecycle; run');
});
