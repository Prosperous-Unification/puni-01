import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  PuniTestOutcome,
  PuniTestRequest,
  PuniTestRuns,
  PuniTestSelector,
} from '@puni-monorepo/shared-ports';
import { createGitLeafBuilds } from './git-leaf-builds.repository';
import { createRunSandboxes } from './run-sandboxes.repository';

const identity = {
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Runs git in `directory`, answering its trimmed output; throws, naming the command, if it fails. */
function git(directory: string, args: readonly string[]): string {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, ...identity },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** Writes `files` in `root`, removes `gone`, and commits, answering the commit. */
function commit(
  root: string,
  files: Readonly<Record<string, string>>,
  gone: readonly string[] = [],
): string {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(root, path), content);
  for (const path of gone) git(root, ['rm', '-q', path]);
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'step']);
  return git(root, ['rev-parse', 'HEAD']);
}

const refused = () => Promise.reject(new Error('runTest needs no more than the root and testRuns'));

const sumTest = [
  "import { expect, test } from 'bun:test';",
  "import { existsSync } from 'node:fs';",
  "test('sum exists', () => { expect(existsSync('sum.ts')).toBe(true); });",
  '',
].join('\n');

/** Leaf builds in `root` whose test runs answer `outcome` and whose gate runs `true`. */
function leafBuildsOf(root: string, outcome: PuniTestOutcome) {
  return createGitLeafBuilds({
    root,
    remote: 'origin',
    branch: 'main',
    runId: 'leaf-test',
    key: 'digest',
    sandboxes: createRunSandboxes(),
    agent: refused,
    mayMerge: false,
    openPullRequest: refused,
    pullRequestEnd: refused,
    pullRequestChecks: refused,
    mergePullRequest: refused,
    gateCommand: ['true'],
    testRuns: { run: () => Promise.resolve(outcome) },
  });
}

const candidateAt = (commit: string) => ({
  base: commit,
  commit,
  commits: [commit],
  paths: [],
  pushes: [],
  docsNone: [],
  points: [],
});

describe('[p20] the leaf test of a candidate', () => {
  test('a named case that passed is not failed because a sibling its title selected failed', async () => {
    const sibling = { name: 'a.test.ts > parses dates', message: 'no' };
    const outcome: PuniTestOutcome = { kind: 'failed', cases: [sibling] };
    const { checks } = leafBuildsOf(tmpdir(), outcome);
    const ran = await checks.runTest(candidateAt('abc'), 'a.test.ts > parses', 'without');
    expect(ran).toEqual({ kind: 'passed' });
    const own: PuniTestOutcome = { kind: 'failed', cases: [{ ...sibling, named: true }, sibling] };
    const failed = leafBuildsOf(tmpdir(), own).checks;
    expect(await failed.runTest(candidateAt('abc'), 'a.test.ts > parses', 'without')).toEqual({
      kind: 'failed',
    });
    const whole = leafBuildsOf(tmpdir(), outcome).checks;
    expect(await whole.runTest(candidateAt('abc'), 'a.test.ts', 'without')).toEqual({
      kind: 'failed',
    });
  });

  test('a gate whose checkout cannot be added leaves no temporary directory behind', async () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-leaf-test-'));
    const temporary = mkdtempSync(join(tmpdir(), 'puni-leaf-tmp-'));
    directories.push(root, temporary);
    git(root, ['init', '-q', '-b', 'main']);
    commit(root, { 'README.md': 'base\n' });
    const before = process.env['TMPDIR'];
    process.env['TMPDIR'] = temporary;
    try {
      const { checks } = leafBuildsOf(root, { kind: 'passed' });
      await rejects(checks.gate(candidateAt('0'.repeat(40))), /worktree add/u);
    } finally {
      if (before === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = before;
    }
    expect(readdirSync(temporary)).toEqual([]);
  });

  test("runTest hands the candidate's test files to the shared adapter", async () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-leaf-test-'));
    directories.push(root);
    git(root, ['init', '-q', '-b', 'main']);
    const base = commit(root, { 'README.md': 'base\n', 'gone.test.ts': '' });
    const made = commit(root, { 'sum.ts': 'export {};\n', 'sum.test.ts': sumTest }, [
      'gone.test.ts',
    ]);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createGitTestRuns } = await import('./git-test-runs.repository');
    const shared = createGitTestRuns();
    const requests: PuniTestRequest[] = [];
    const testRuns: Pick<PuniTestRuns, 'run'> = {
      run: (request) => {
        requests.push(request);
        return shared.run(request);
      },
    };
    const { checks } = createGitLeafBuilds({
      root,
      remote: 'origin',
      branch: 'main',
      runId: 'leaf-test',
      key: 'digest',
      sandboxes: createRunSandboxes(),
      agent: refused,
      mayMerge: false,
      openPullRequest: refused,
      pullRequestEnd: refused,
      pullRequestChecks: refused,
      mergePullRequest: refused,
      gateCommand: ['false'],
      testRuns,
    });
    const candidate = {
      base,
      commit: made,
      commits: [made],
      paths: ['gone.test.ts', 'sum.test.ts', 'sum.ts'],
      pushes: [],
      docsNone: [],
      points: [],
    };
    const name = 'sum.test.ts > sum exists';
    expect(await checks.runTest(candidate, name, 'without')).toEqual({ kind: 'failed' });
    expect(await checks.runTest(candidate, name, 'with')).toEqual({ kind: 'passed' });
    const selector: PuniTestSelector = { kind: 'case', file: 'sum.test.ts', title: 'sum exists' };
    expect(requests).toEqual([
      {
        source: { root, commit: base },
        selector,
        files: [{ path: 'sum.test.ts', content: sumTest }],
      },
      { source: { root, commit: made }, selector, files: [] },
    ]);
  }, 30_000);
});
