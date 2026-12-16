import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitLeafBuilds, type PuniGitLeafBuildOptions } from './git-leaf-builds.repository';
import { createRunSandboxes } from './run-sandboxes.repository';

const identity = {
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

const directories: string[] = [];

// The delivery's own merge commit takes its author from the environment, which CI leaves bare.
const ambient = Object.fromEntries(Object.keys(identity).map((name) => [name, process.env[name]]));
beforeAll(() => Object.assign(process.env, identity));
afterAll(() => {
  for (const [name, value] of Object.entries(ambient)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
});

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

// Runs git in `directory`, answering its trimmed output; throws, naming the command, if it fails.
function git(directory: string, args: readonly string[]): string {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, ...identity },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

function commit(root: string, path: string, content: string, message = 'step'): string {
  writeFileSync(join(root, path), content);
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

// A clone of a bare origin whose main holds one commit, answering both and that commit.
function cloned() {
  const origin = mkdtempSync(join(tmpdir(), 'puni-leaf-origin-'));
  const root = mkdtempSync(join(tmpdir(), 'puni-leaf-root-'));
  directories.push(origin, root);
  git(origin, ['init', '-q', '--bare', '-b', 'main']);
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['remote', 'add', 'origin', origin]);
  const base = commit(root, 'README.md', 'base\n');
  git(root, ['push', '-q', 'origin', 'main']);
  return { origin, root, base };
}

const refused = () => Promise.reject(new Error('this test needs no more'));

function leafBuilds(root: string, overrides: Partial<PuniGitLeafBuildOptions>) {
  return createGitLeafBuilds({
    root,
    remote: 'origin',
    branch: 'main',
    runId: `leaf-delivery-${String(process.hrtime.bigint())}`,
    key: 'digest',
    sandboxes: createRunSandboxes(),
    agent: refused,
    mayMerge: true,
    openPullRequest: refused,
    pullRequestEnd: refused,
    pullRequestChecks: refused,
    mergePullRequest: refused,
    gateCommand: ['true'],
    checksPollMs: 1,
    ...overrides,
  });
}

const leaf = { number: '1' };

describe('[p20] the delivery of a leaf', () => {
  test('a retry after failed CI reuses the pull request it opened', async () => {
    const { root, base } = cloned();
    git(root, ['checkout', '-q', '-b', 'work']);
    const made = commit(root, 'sum.ts', 'export {};\n');
    const opened: string[] = [];
    let checked = 0;
    const { deliveries } = leafBuilds(root, {
      openPullRequest: (_directory, head) => {
        if (opened.includes(head)) return Promise.reject(new Error('pull request already exists'));
        opened.push(head);
        return Promise.resolve(`https://forge.invalid/pull/${String(opened.length)}`);
      },
      pullRequestChecks: () => {
        checked += 1;
        return Promise.resolve(checked === 1 ? { failure: 'ci red' } : { passed: true });
      },
      mergePullRequest: () => Promise.resolve({ merged: 'f'.repeat(40) }),
    });
    const candidate = {
      base,
      commit: made,
      commits: [made],
      paths: ['sum.ts'],
      pushes: [],
      docsNone: [],
      points: [],
    };
    const recheck = () => Promise.resolve(undefined);
    expect(await deliveries.deliver(leaf, candidate, recheck)).toEqual({
      failure: 'CI failed on https://forge.invalid/pull/1: ci red',
    });
    expect(await deliveries.deliver(leaf, candidate, recheck)).toEqual({
      delivered: 'f'.repeat(40),
    });
    expect(opened).toEqual(['puni/leaves/digest/1']);
  }, 30_000);

  test('a build that may merge finds a leaf the owner squash-merged', async () => {
    const { root } = cloned();
    const squashed = commit(root, 'sum.ts', 'export {};\n', 'Leaf 1 (#7)');
    git(root, ['push', '-q', 'origin', 'main']);
    const { deliveries } = leafBuilds(root, {
      pullRequestEnd: () => Promise.resolve({ merged: squashed }),
    });
    expect(await deliveries.find(leaf)).toBe(squashed);
  }, 30_000);

  test('a gate fails loudly rather than leave its worktree registered', async () => {
    const { root, base } = cloned();
    const { checks } = leafBuilds(root, { gateCommand: ['git', 'worktree', 'lock', '.'] });
    const candidate = {
      base,
      commit: base,
      commits: [base],
      paths: [],
      pushes: [],
      docsNone: [],
      points: [],
    };
    expect(await checks.gate(candidate)).toBeUndefined();
    expect(git(root, ['worktree', 'list', '--porcelain'])).not.toContain('\nlocked');
  }, 30_000);
});

test('[p10] strict recovery reads only the fixed position of a saved failure', async () => {
  const { root } = cloned();
  const pull = 'https://github.com/example/project/pull/447';
  const foreign = 'https://github.com/other/project/pull/8';
  const seen: string[] = [];
  const { deliveries } = leafBuilds(root, {
    verifiedPullRequestMerge: (_directory, proof) => {
      seen.push(proof.pull);
      expect(proof.head).toBe('puni/leaves/digest/1');
      return Promise.resolve(proof.pull === foreign ? 'unrelated merge' : undefined);
    },
  });
  for (const exhaustedReason of [
    `CI failed on ${pull}: ${foreign}`,
    `the forge refused to merge ${pull}: ${foreign}`,
    `the checks of ${pull} had not passed after 3 s ${foreign}`,
    `the checks of ${foreign} had not passed after gibberish`,
    `diagnostic mentions ${foreign}`,
    `CI failed on ${pull} ${foreign}: failed`,
    `CI failed on : ${foreign}`,
    `the checks of ${foreign}: old check`,
  ]) {
    expect(await deliveries.find(leaf, { exhaustedReason })).toBeUndefined();
  }
  expect(seen).toEqual([pull, pull, pull]);
});

test('[p10] a receipt from delivery supplies the PR, requested branch, pushed head and destination only for its exact tuple', async () => {
  const { root, origin, base } = cloned();
  const made = commit(root, 'sum.ts', 'export {};');
  const runId = `leaf-delivery-${String(process.hrtime.bigint())}`;
  const pull = 'https://github.com/example/project/pull/447';
  const { deliveries } = leafBuilds(root, {
    runId,
    openPullRequest: () => Promise.resolve(pull),
    pullRequestChecks: () => Promise.resolve({ failure: 'failed' }),
    verifiedPullRequestMerge: (_at, proof) => {
      expect(proof).toEqual({
        pull,
        head: 'puni/leaves/digest/1',
        receipt: {
          branch: 'main',
          commit: git(origin, ['rev-parse', 'refs/heads/puni/leaves/digest/1']),
          destination: origin,
        },
      });
      return Promise.resolve(base);
    },
  });
  await deliveries.deliver(
    leaf,
    {
      base,
      commit: made,
      commits: [made],
      paths: ['sum.ts'],
      pushes: [],
      docsNone: [],
      points: [],
    },
    () => Promise.resolve(undefined),
  );
  const reason = { exhaustedReason: 'another reason' };
  expect(await deliveries.find(leaf, reason)).toBe(base);
  expect(
    await deliveries.find(leaf, {
      exhaustedReason: 'CI failed on https://github.com/other/project/pull/1: failed',
    }),
  ).toBeUndefined();
  for (const change of [
    { runId: runId + '-other' },
    { branch: 'replacement' },
    { key: 'other' },
    { mayMerge: false },
  ]) {
    expect(
      await leafBuilds(root, { runId, ...change }).deliveries.find(leaf, reason),
    ).toBeUndefined();
  }
  git(root, ['remote', 'set-url', '--push', 'origin', origin + '/replacement']);
  expect(await deliveries.find(leaf, reason)).toBeUndefined();
}, 30_000);
