import { rejects } from 'node:assert/strict';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuildGit } from './build-git.repository';
import { runCommand } from './leaf-commands.repository';

const identity = {
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

/** Runs git in `directory`, answering its output. */
function git(directory: string, args: readonly string[]): string {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, ...identity },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

let scratch: string;
let stateHome: string | undefined;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'puni-build-git-'));
  stateHome = process.env['PUNI_STATE_HOME'];
  process.env['PUNI_STATE_HOME'] = join(scratch, 'state');
  for (const [name, value] of Object.entries(identity)) process.env[name] = value;
});
afterEach(() => {
  if (stateHome === undefined) delete process.env['PUNI_STATE_HOME'];
  else process.env['PUNI_STATE_HOME'] = stateHome;
  rmSync(scratch, { recursive: true, force: true });
});

/** A checkout of a bare test remote, on `main` with one commit pushed and tracked. */
function checkout(): string {
  const remote = join(scratch, 'remote.git');
  const work = join(scratch, 'work');
  git(scratch, ['init', '-q', '--bare', '-b', 'main', remote]);
  git(scratch, ['clone', '-q', remote, work]);
  writeFileSync(join(work, 'a.md'), 'a\n');
  git(work, ['add', 'a.md']);
  git(work, ['commit', '-q', '-m', 'base']);
  git(work, ['push', '-q', '-u', 'origin', 'HEAD:main']);
  return work;
}

describe('createBuildGit', () => {
  test('[p10] a push sends the last commit alone, and refuses when other commits wait beneath it', async () => {
    const work = checkout();
    const buildGit = createBuildGit();
    writeFileSync(join(work, 'b.md'), 'b\n');
    await buildGit.commit(work, ['b.md'], 'status move', { run: 'run-1' });
    await buildGit.push(work);
    expect(git(join(scratch, 'remote.git'), ['rev-parse', 'main'])).toBe(
      git(work, ['rev-parse', 'HEAD']),
    );
    expect(git(work, ['log', '-1', '--format=%(trailers:key=Puni-Run,valueonly)'])).toBe('run-1');
    writeFileSync(join(work, 'unrelated.md'), 'not reviewed\n');
    git(work, ['add', 'unrelated.md']);
    git(work, ['commit', '-q', '-m', 'unrelated local work']);
    writeFileSync(join(work, 'c.md'), 'c\n');
    await buildGit.commit(work, ['c.md'], 'another status move', { run: 'run-1' });
    await rejects(buildGit.push(work), { message: /other commits wait unpushed beneath it/u });
    expect(git(join(scratch, 'remote.git'), ['log', '--format=%s', 'main'])).not.toContain(
      'unrelated local work',
    );
  });

  test('[p10] the gate runs without the host variables, with PUNI_PUSH forbidden', async () => {
    const work = checkout();
    process.env['PUNI_HOST_SECRET'] = 'leaked';
    try {
      const run = await createBuildGit().runAt(work, 'HEAD', [
        'sh',
        '-c',
        'test -z "$PUNI_HOST_SECRET" && test "$PUNI_PUSH" = forbidden',
      ]);
      expect(run.passed).toBe(true);
      expect(readdirSync(join(scratch, 'state', 'gate-logs'))).toEqual([]);
    } finally {
      delete process.env['PUNI_HOST_SECRET'];
    }
  });

  test('[p20] a failed gate reports its Nx task and early assertion from retained output', async () => {
    const work = checkout();
    const build = createBuildGit();
    const run = await build.runAt(work, 'HEAD', [
      'sh',
      '-c',
      [
        'echo "gate: starting gate:build"',
        'echo "> nx run engine:test"',
        'echo "error: stale failure from another phase"',
        'echo "gate: starting gate:test"',
        'echo "> nx run client:test"',
        'echo "error: a successful task tests an error"',
        'echo "engine:test: 12 | throw new Error: example from the source"',
        'echo "engine:test: error: expect(received).toBe(expected)"',
        'echo "engine:test: Expected: a committed receipt" >&2',
        'echo "client:test: Expected: another value"',
        'echo "engine:test: Received: a pending receipt"',
        'echo "> nx run engine:test"',
        'echo "token=fixture-value"',
        `bun -e 'console.log("x".repeat(100_000) + "oversized-end")'`,
        'echo "password="',
        'echo "split-fixture-value"',
        'echo "error: later teardown error"',
        'echo "> nx run worker:lint"',
        'echo "links.resolve README.md: missing link; fix: point to an existing file"',
        'echo "NX Running targets failed"',
        'echo "Failed tasks:"',
        'echo "- worker:lint"',
        'echo "- engine:test"',
        'echo "fix: rerun the task"',
        'exit 7',
      ].join('\n'),
    ]);
    expect(run.passed).toBe(false);
    const [reason, path] = run.output.split('\nGate log: ');
    expect(reason).toBe(
      'gate:test: engine:test: error: expect(received).toBe(expected) / Expected: a committed receipt / Received: a pending receipt',
    );
    expect(path).toBeDefined();
    const log = readFileSync(path ?? '', 'utf8');
    expect(log).toContain('fix: rerun the task');
    expect(log).not.toContain('fixture-value');
    expect(log).not.toContain('oversized-end');
    expect(log).toContain('[oversized line withheld]');
    const setup = await build.runAt(work, 'HEAD', [
      'sh',
      '-c',
      'echo "error: lockfile mismatch" >&2; exit 1',
    ]);
    expect(setup.output).toContain('gate setup: error: lockfile mismatch');
    expect(setup.output.split('\nGate log: ')[1]).not.toBe(path);
  });

  test('[p20] the retained gate log redacts the body of a multiline private key', async () => {
    const canary = 'SYNTHETIC_BODY_ONLY';
    const command = [
      'sh',
      '-c',
      [
        'printf "%17000s" ""',
        'printf "%s" "-----BEGIN PRI"',
        'sleep 0.05',
        'printf "%s\\n" "VATE KEY-----" "$1"',
        'sleep 0.05',
        'printf "%s\\n" "-----END PRIVATE KEY-----" "error: safe fixture failure" >&2',
        'printf "%s\\n" "-----BEGIN PRI""VATE KEY-----" "$1"',
        'exit 1',
      ].join('\n'),
      'fixture',
      'error: ' + canary,
    ];
    const run = await runCommand(scratch, command, { PATH: '/usr/bin:/bin' }, 5000, {
      capture: 'gate',
    });
    expect(run.passed).toBe(false);
    const [reason, path] = run.output.split('\nGate log: ');
    expect(reason).toContain('error: safe fixture failure');
    expect(run.output).not.toContain(canary);
    expect(path).toBeDefined();
    const logs = join(scratch, 'state', 'gate-logs');
    const [name, ...others] = readdirSync(logs);
    expect(others).toHaveLength(0);
    const retained = join(logs, name ?? '');
    expect(path).toBe(retained);
    expect(statSync(retained).mode & 0o777).toBe(0o600);
    const content = readFileSync(retained, 'utf8');
    expect(content).toContain('error: safe fixture failure');
    expect(content).not.toContain(canary);
  });

  test("[p20] a fetch lets this process's timers fire while it runs, as a lease's heartbeat must", async () => {
    const work = checkout();
    git(work, ['config', 'remote.origin.uploadpack', 'sleep 1; git-upload-pack']);
    let beats = 0;
    const timer = setInterval(() => {
      beats += 1;
    }, 50);
    try {
      const tip = await createBuildGit().fetchTip(work, 'main');
      expect(tip).toBe(git(work, ['rev-parse', 'HEAD']));
    } finally {
      clearInterval(timer);
    }
    expect(beats).toBeGreaterThan(5);
  });

  test("[p20] a pull request's checks are read from gh: still running or only skipped, failed with what CI said, or passed; a merge gh refuses says why", async () => {
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    const gh = join(bin, 'gh');
    writeFileSync(
      gh,
      [
        '#!/bin/sh',
        'case "$1 $2 $3" in',
        `  "pr view moving") echo before ;;`,
        `  "pr view "*) echo pushed ;;`,
        `  "pr checks moving") echo '[{"name":"gate","bucket":"fail"}]'; exit 1 ;;`,
        `  "pr checks running") echo '[{"name":"gate","bucket":"pending"}]'; exit 8 ;;`,
        `  "pr checks failing") echo '[{"name":"gate","bucket":"fail","description":"3 tests failed","link":"ci/1"}]'; exit 1 ;;`,
        `  "pr checks passing") echo '[{"name":"gate","bucket":"pass"}]' ;;`,
        `  "pr checks skipped") echo '[{"name":"gate","bucket":"skipping"}]' ;;`,
        `  "pr checks rerun") echo '[{"name":"gate","bucket":"skipping"},{"name":"gate","bucket":"pass"}]' ;;`,
        `  "pr checks partly") echo '[{"name":"gate","bucket":"pass"},{"name":"lint","bucket":"skipping"}]' ;;`,
        `  "pr checks silent") echo 'no required checks reported on the silent branch' >&2; exit 1 ;;`,
        `  "pr merge passing") echo 'the head moved' >&2; exit 1 ;;`,
        'esac',
      ].join('\n'),
    );
    chmodSync(gh, 0o755);
    const path = process.env['PATH'];
    process.env['PATH'] = `${bin}:${path ?? ''}`;
    try {
      const buildGit = createBuildGit();
      expect(await buildGit.pullRequestChecks(scratch, 'running', 'pushed')).toBeUndefined();
      expect(await buildGit.pullRequestChecks(scratch, 'silent', 'pushed')).toBeUndefined();
      expect(await buildGit.pullRequestChecks(scratch, 'failing', 'pushed')).toEqual({
        failure: 'gate: 3 tests failed: ci/1',
      });
      expect(await buildGit.pullRequestChecks(scratch, 'skipped', 'pushed')).toBeUndefined();
      expect(await buildGit.pullRequestChecks(scratch, 'moving', 'pushed')).toBeUndefined();
      expect(await buildGit.pullRequestChecks(scratch, 'moving', 'before')).toEqual({
        failure: 'gate',
      });
      expect(await buildGit.pullRequestChecks(scratch, 'partly', 'pushed')).toBeUndefined();
      expect(await buildGit.pullRequestChecks(scratch, 'passing', 'pushed')).toEqual({
        passed: true,
      });
      expect(await buildGit.pullRequestChecks(scratch, 'rerun', 'pushed')).toEqual({
        passed: true,
      });
      expect(await buildGit.mergePullRequest(scratch, 'passing', 'abc')).toEqual({
        refused: 'the head moved',
      });
    } finally {
      process.env['PATH'] = path;
    }
  });

  test('[p20] a pull request already open from the head is taken again, and none is opened beside it', async () => {
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    const gh = join(bin, 'gh');
    writeFileSync(
      gh,
      [
        '#!/bin/sh',
        'case "$1 $2 $4" in',
        `  "pr list open") echo u/3 ;;`,
        `  "pr list unopened") ;;`,
        `  "pr create unopened") echo u/4 ;;`,
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    chmodSync(gh, 0o755);
    const path = process.env['PATH'];
    process.env['PATH'] = `${bin}:${path ?? ''}`;
    try {
      const open = (head: string) =>
        createBuildGit().openPullRequest(scratch, { base: 'main', head, title: 'Leaf 010' });
      expect(await open('open')).toBe('u/3');
      expect(await open('unopened')).toBe('u/4');
    } finally {
      process.env['PATH'] = path;
    }
  });

  test('[p20] a pull request ends merged, closed, open, or not at all when its head never opened one', async () => {
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    const gh = join(bin, 'gh');
    writeFileSync(
      gh,
      [
        '#!/bin/sh',
        'case "$1 $2 $4" in',
        `  "pr list merged") echo '[{"state":"MERGED","mergeCommit":{"oid":"abc"},"url":"u/1"}]' ;;`,
        `  "pr list closed") echo '[{"state":"CLOSED","mergeCommit":null,"url":"u/2"}]' ;;`,
        `  "pr list open") echo '[{"state":"OPEN","mergeCommit":null,"url":"u/3"}]' ;;`,
        `  "pr list unopened") echo '[]' ;;`,
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    chmodSync(gh, 0o755);
    const path = process.env['PATH'];
    process.env['PATH'] = `${bin}:${path ?? ''}`;
    try {
      const buildGit = createBuildGit();
      expect(await buildGit.pullRequestEnd(scratch, 'merged')).toEqual({ merged: 'abc' });
      expect(await buildGit.pullRequestEnd(scratch, 'closed')).toEqual({
        closed: 'the pull request u/2 of closed was closed without being merged',
      });
      expect(await buildGit.pullRequestEnd(scratch, 'open')).toBeUndefined();
      expect(await buildGit.pullRequestEnd(scratch, 'unopened')).toBeUndefined();
    } finally {
      process.env['PATH'] = path;
    }
  });

  test('[p20] a file is written whole beside the old one and renamed onto it, never into it', () => {
    const path = join(scratch, 'journal', 'leaves.json');
    const buildGit = createBuildGit();
    buildGit.writeText(path, 'old');
    const kept = join(scratch, 'kept.json');
    linkSync(path, kept);
    buildGit.writeText(path, 'new');
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readFileSync(kept, 'utf8')).toBe('old');
  });
});

test('[p10] a pinned PR proves its historical head and base, then only the exact reachable merge earns credit', async () => {
  const directory = checkout();
  const original = join(scratch, 'remote.git');
  const repository = 'example/project';
  const pull = `https://github.com/${repository}/pull/447`;
  const head = 'puni/leaves/digest/020';
  git(directory, ['checkout', '-qb', head]);
  writeFileSync(join(directory, 'change'), 'reviewed');
  git(directory, ['add', 'change']);
  git(directory, ['commit', '-qm', 'reviewed']);
  const commit = git(directory, ['rev-parse', 'HEAD']);
  git(directory, ['push', 'origin', head]);
  git(directory, ['checkout', '-q', 'main']);
  git(directory, ['merge', '--squash', head]);
  git(directory, ['commit', '-qm', 'owner squash merge']);
  const merged = git(directory, ['rev-parse', 'HEAD']);
  expect(merged).not.toBe(commit);
  git(directory, ['tag', '-a', 'release', '-m', 'points at the merge', merged]);
  const tag = git(directory, ['rev-parse', 'release']);
  git(directory, ['push', 'origin', 'main', `:${head}`]);
  expect(git(original, ['rev-parse', 'refs/heads/main'])).toBe(merged);
  expect(git(original, ['for-each-ref', '--format=%(refname)', `refs/heads/${head}`])).toBe('');
  git(directory, ['commit', '--allow-empty', '-qm', 'outside original main']);
  const otherTip = git(directory, ['rev-parse', 'HEAD']);
  git(directory, ['push', 'origin', 'HEAD:other']);
  git(scratch, ['clone', '--bare', directory, 'replacement']);
  expect(git(join(scratch, 'replacement'), ['rev-parse', 'main'])).toBe(otherTip);
  expect(git(original, ['rev-parse', 'other'])).toBe(otherTip);
  const receipt = { destination: 'git@github.com:example/project.git', branch: 'main', commit };
  git(directory, ['config', `url.${original}.insteadOf`, `https://github.com/${repository}.git`]);
  git(directory, ['remote', 'set-url', 'origin', join(scratch, 'replacement')]);
  git(original, ['symbolic-ref', 'HEAD', 'refs/heads/other']);
  const page = {
    totalCount: 8,
    nodes: [],
    pageInfo: { hasPreviousPage: false, hasNextPage: false, endCursor: null },
  };
  const pr = {
    url: pull,
    repository: { nameWithOwner: repository },
    state: 'MERGED',
    headRefName: head,
    headRepository: { nameWithOwner: repository },
    headRefOid: commit,
    baseRefName: 'main',
    mergeCommit: { oid: merged },
    timelineItems: page,
  };
  const responseOf = (value: unknown) => ({ ['data']: { repository: { pullRequest: value } } });
  const replies = join(scratch, 'replies');
  const calls = join(scratch, 'calls');
  writeFileSync(
    join(scratch, 'gh'),
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] !== 'api' || args[1] !== 'graphql' || !args.includes('github.com') ||
    !args.includes('owner=example') || !args.includes('name=project') || !args.includes('number=447') ||
    !args.some(s => s.includes('itemTypes:[BASE_REF_CHANGED_EVENT]'))) process.exit(1);
const cursor = args.find(s => s.startsWith('after=')) ?? 'first';
require('node:fs').appendFileSync(${JSON.stringify(calls)}, cursor+'\\n');
const response = (await Bun.file(${JSON.stringify(replies)}).json())[cursor];
console.log(JSON.stringify(response));
if (response.errors) process.exit(1);`,
    { mode: 0o755 },
  );
  const lookup = createBuildGit().verifiedPullRequestMerge;
  const path = process.env['PATH'];
  process.env['PATH'] = `${scratch}:${path ?? ''}`;
  try {
    const writePages = (first: unknown, next?: unknown) => {
      writeFileSync(
        replies,
        JSON.stringify({ first: responseOf(first), 'after=next': responseOf(next) }),
      );
    };
    for (const type of ['NOT_FOUND', 'FORBIDDEN']) {
      writeFileSync(replies, JSON.stringify({ first: { errors: [{ type }] } }));
      if (type === 'NOT_FOUND') expect(await lookup(directory, { pull, head })).toBeUndefined();
      else await rejects(lookup(directory, { pull, head }), /gh api graphql failed/u);
    }
    writePages(pr);
    expect(await lookup(directory, { pull, head })).toBe(merged);
    expect(await lookup(directory, { pull, head, receipt })).toBe(merged);
    for (const mismatch of [
      { branch: 'other' },
      { commit: 'd'.repeat(40) },
      { destination: 'git@github.com:other/project.git' },
    ])
      expect(
        await lookup(directory, { pull, head, receipt: { ...receipt, ...mismatch } }),
      ).toBeUndefined();
    for (const ref of [
      pull + '?x=1',
      pull + '#issue',
      pull + '/other',
      'PR #447',
      pull.replace('https://', 'http://'),
    ])
      expect(await lookup(directory, { pull: ref, head })).toBeUndefined();
    const continued = {
      ...pr,
      timelineItems: {
        ...page,
        pageInfo: { ...page.pageInfo, hasNextPage: true, endCursor: 'next' },
      },
    };
    writePages(continued, pr);
    writeFileSync(calls, '');
    expect(await lookup(directory, { pull, head })).toBe(merged);
    expect(readFileSync(calls, 'utf8')).toBe('first\nafter=next\n');
    const restored = {
      ...pr,
      timelineItems: {
        ...page,
        totalCount: 2,
        nodes: [{ __typename: 'BaseRefChangedEvent' }, { __typename: 'BaseRefChangedEvent' }],
      },
    };
    writePages(continued, restored);
    writeFileSync(calls, '');
    expect(await lookup(directory, { pull, head, receipt })).toBeUndefined();
    expect(readFileSync(calls, 'utf8')).toBe('first\nafter=next\n');
    writePages(continued, pr);
    writeFileSync(calls, '');
    expect(await lookup(directory, { pull, head, receipt })).toBe(merged);
    expect(readFileSync(calls, 'utf8')).toBe('first\nafter=next\n');
    for (const second of [
      continued,
      { ...pr, baseRefName: 'other' },
      { ...pr, timelineItems: null },
      restored,
    ]) {
      writePages(continued, second);
      expect(await lookup(directory, { pull, head })).toBeUndefined();
    }
    for (const override of [
      { url: pull + '0' },
      { state: 'OPEN' },
      { state: 'CLOSED' },
      { headRefName: 'other' },
      { repository: { nameWithOwner: 'other/project' } },
      { headRepository: null },
      { headRepository: { nameWithOwner: 'fork/project' } },
      { timelineItems: null },
      { timelineItems: { ...page, nodes: [null] } },
      { timelineItems: { ...page, pageInfo: { ...page.pageInfo, hasPreviousPage: true } } },
      { timelineItems: { ...page, pageInfo: { ...page.pageInfo, hasNextPage: true } } },
      { mergeCommit: { oid: 'f'.repeat(40) } },
      { mergeCommit: { oid: tag } },
    ]) {
      writePages({ ...pr, ...override });
      expect(await lookup(directory, { pull, head })).toBeUndefined();
    }
    writePages([pr, pr]);
    expect(await lookup(directory, { pull, head })).toBeUndefined();
    writePages({ ...pr, mergeCommit: { oid: otherTip } });
    expect(await lookup(directory, { pull, head })).toBeUndefined();
  } finally {
    process.env['PATH'] = path;
  }
}, 30_000);
