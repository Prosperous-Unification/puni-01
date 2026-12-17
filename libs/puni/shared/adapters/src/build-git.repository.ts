import {
  missingPullRequest,
  originalMergeTarget,
  type PuniOriginalPullRequest,
} from './run-stores.repository';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { agentEnvironment, isRecord } from './agent-processes.repository';
import { gitTimeLimit, runGitAwaited } from './bun-git-run.repository';
import { runAwaited } from './bun-process-runner.repository';
import { type PuniPullRequestChecks, type PuniPullRequestEnd } from './git-leaf-builds.repository';
import { ambientEnvironment, runGate } from './leaf-commands.repository';
import { PuniToolFailed, PuniDeliveryRefused } from './failures';

/**
 * Recovery reads the commit that added the completed plan, so later local changes stay private.
 * For an exhausted leaf, Git checks reachability on the base identified by the original PR evidence.
 */
export interface PuniBuildHostOperations {
  readRecordAddition<T>(
    root: string,
    path: string,
    read: (checkout: string, commit: string) => T,
  ): Promise<T | undefined>;
  baseBranch(root: string): Promise<string>;
  fetchTip(root: string, branch: string): Promise<string>;
  commit(root: string, paths: readonly string[], message: string): Promise<void>;
  /** Its parent must be the upstream's tip as fetched now, which a lease holds while it pushes. */
  push(root: string): Promise<void>;
  runAt(
    root: string,
    revision: string,
    command: readonly string[],
  ): Promise<{ readonly passed: boolean; readonly output: string }>;
  /** The one already open from `head`, as of a build stopped before it merged, is taken again. */
  openPullRequest(
    directory: string,
    pullRequest: { readonly base: string; readonly head: string; readonly title: string },
  ): Promise<string>;
  /**
   * An unreported check is still waiting, so a build that may merge needs CI; so is `commit` until
   * the forge names it last of `head`: just after a push it tells the prior commit's checks.
   */
  pullRequestChecks(
    directory: string,
    head: string,
    commit: string,
  ): Promise<PuniPullRequestChecks>;
  mergePullRequest(
    directory: string,
    head: string,
    commit: string,
  ): Promise<{ readonly merged: string } | { readonly refused: string }>;
  readonly verifiedPullRequestMerge: (
    directory: string,
    proof: PuniOriginalPullRequest,
  ) => Promise<string | undefined>;
  pullRequestEnd(directory: string, head: string): Promise<PuniPullRequestEnd>;
  readText(path: string): string | undefined;
  /** Through a file renamed onto it, so a kill leaves the old text or the new. */
  writeText(path: string, text: string): void;
}

async function git(directory: string, args: readonly string[]): Promise<string> {
  const run = await runGitAwaited(directory, args);
  if (run.code !== 0) {
    throw new PuniToolFailed({
      details: {
        tool: 'git',
        reason: `git ${args.join(' ')} failed in ${directory}: ${run.stderr}`,
      },
    });
  }
  return run.stdout;
}

async function ghRun(directory: string, args: readonly string[]) {
  const started = performance.now();
  const run = await runAwaited(['gh', ...args], {
    cwd: directory,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    timeoutMs: gitTimeLimit,
  });
  if (run === 'unstarted')
    throw new PuniToolFailed({
      details: { tool: 'gh', reason: 'gh could not be started; is it on the PATH?' },
    });
  if (run.code === 137 && performance.now() - started >= gitTimeLimit) {
    throw new PuniToolFailed({
      details: {
        tool: 'gh',
        reason: `gh ${args.join(' ')} was killed after ${String(gitTimeLimit / 1000)} s`,
      },
    });
  }
  return run;
}

async function gh(directory: string, args: readonly string[]): Promise<string> {
  const run = await ghRun(directory, args);
  if (run.code !== 0) {
    throw new PuniToolFailed({
      details: {
        tool: 'gh',
        reason: `gh ${args[0] ?? ''} ${args[1] ?? ''} failed: ${run.stderr.trim()}`,
      },
    });
  }
  return run.stdout.trim();
}

/** A head with no pull request, as a leaf stopped before it opened one has, has none ended. */
async function pullRequestEnd(directory: string, head: string): Promise<PuniPullRequestEnd> {
  const listed: unknown = JSON.parse(
    await gh(directory, [
      'pr',
      'list',
      '--head',
      head,
      '--state',
      'all',
      '--limit',
      '1',
      '--json',
      'state,mergeCommit,url',
    ]),
  );
  if (Array.isArray(listed) && listed.length === 0) return undefined;
  const viewed: unknown = Array.isArray(listed) ? listed[0] : undefined;
  if (!isRecord(viewed))
    throw new PuniToolFailed({
      details: { tool: 'gh', reason: `gh says nothing readable of the pull request of ${head}` },
    });
  if (viewed['state'] === 'CLOSED') {
    const url = typeof viewed['url'] === 'string' ? `${viewed['url']} ` : '';
    return { closed: `the pull request ${url}of ${head} was closed without being merged` };
  }
  if (viewed['state'] !== 'MERGED') return undefined;
  const merge = viewed['mergeCommit'];
  const oid = isRecord(merge) ? merge['oid'] : undefined;
  if (typeof oid !== 'string') {
    throw new PuniToolFailed({
      details: {
        tool: 'gh',
        reason: `gh says the pull request of ${head} is merged, but names no merge commit`,
      },
    });
  }
  return { merged: oid };
}

export const verifiedPullRequestMerge: PuniBuildHostOperations['verifiedPullRequestMerge'] = async (
  directory,
  proof,
) => {
  const target = await originalMergeTarget(proof, async (args) => {
    const reply = await ghRun(directory, args);
    if (reply.code === 0) return JSON.parse(reply.stdout) as unknown;
    if (reply.stdout.trim().startsWith('{')) {
      const response: unknown = JSON.parse(reply.stdout);
      if (missingPullRequest.allows(response)) return undefined;
    }
    throw new PuniToolFailed({
      details: { tool: 'gh', reason: `gh api graphql failed: ${reply.stderr.trim()}` },
    });
  });
  if (target === undefined) return undefined;
  const { repository, originalBase, merge } = target;
  const ref = `refs/heads/${originalBase}`;
  const gitEvidence = async (args: readonly string[]) => {
    const checked = await runGitAwaited(directory, args);
    if (checked.code === 1) return undefined;
    if (checked.code !== 0)
      throw new PuniToolFailed({ details: { tool: 'git', reason: checked.stderr } });
    return checked.stdout;
  };
  if ((await gitEvidence(['check-ref-format', ref])) === undefined) return undefined;
  const fetched = await git(directory, [
    'fetch',
    '--porcelain',
    '--no-tags',
    '--refmap=',
    `https://github.com/${repository}.git`,
    ref,
  ]);
  const tip = /^\* [0-9a-f]+ ([0-9a-f]+) FETCH_HEAD$/u.exec(fetched)?.[1];
  if (tip === undefined)
    throw new PuniToolFailed({
      details: { tool: 'git', reason: `git fetch named no tip for ${ref}` },
    });
  const commit = await gitEvidence(['rev-parse', '--quiet', '--verify', `${merge}^{commit}`]);
  if (commit !== merge) return undefined;
  const ancestry = await gitEvidence(['merge-base', '--is-ancestor', merge, tip]);
  return ancestry === undefined ? undefined : merge;
};

async function withCheckout<T>(
  root: string,
  revision: string,
  read: (directory: string) => T | Promise<T>,
): Promise<T> {
  const directory = join(mkdtempSync(join(tmpdir(), 'puni-build-')), 'checkout');
  try {
    await git(root, ['worktree', 'add', '--quiet', '--detach', directory, revision]);
    try {
      return await read(directory);
    } finally {
      await git(root, ['worktree', 'remove', '--force', directory]);
    }
  } finally {
    rmSync(dirname(directory), { recursive: true, force: true });
  }
}

export function createBuildGit(): PuniBuildHostOperations {
  return {
    async baseBranch(root) {
      const listed = await git(root, ['ls-remote', '--symref', 'origin', 'HEAD']);
      const [, branch] = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(listed) ?? [];
      if (branch === undefined) {
        throw new PuniDeliveryRefused({
          details: {
            reason: `origin of ${root} names no branch as its HEAD, the base a build delivers to`,
          },
        });
      }
      return branch;
    },
    async fetchTip(root, branch) {
      await git(root, ['fetch', '--quiet', 'origin', branch]);
      return git(root, ['rev-parse', 'FETCH_HEAD']);
    },
    async commit(root, paths, message) {
      const stagedDeletions = new Set(
        (
          await git(root, [
            'diff',
            '--cached',
            '--no-renames',
            '--diff-filter=D',
            '--name-only',
            '-z',
            '--',
            ...paths,
          ])
        ).split('\0'),
      );
      // A refused commit can already have staged the deletion. Git add no longer recognizes that path.
      const toStage = paths.filter(
        (path) =>
          !stagedDeletions.has(path) ||
          lstatSync(join(root, path), { throwIfNoEntry: false }) !== undefined,
      );
      if (toStage.length > 0) await git(root, ['add', '-A', '--', ...toStage]);
      await git(root, ['commit', '--quiet', '-m', message, '--', ...paths]);
    },
    async readRecordAddition(root, path, read) {
      const commit = await git(root, [
        '--literal-pathspecs',
        'log',
        '-1',
        '--format=%H',
        '--no-renames',
        '--diff-filter=A',
        'HEAD',
        '--',
        path,
      ]);
      if (commit === '') return undefined;
      return withCheckout(root, commit, (directory) => read(directory, commit));
    },
    async push(root) {
      const upstream = await runGitAwaited(root, [
        'rev-parse',
        '--abbrev-ref',
        '--symbolic-full-name',
        '@{u}',
      ]);
      const [remote, ...branch] = upstream.stdout.split('/');
      if (upstream.code !== 0 || remote === undefined || branch.length === 0) {
        throw new PuniDeliveryRefused({
          details: { reason: `the checkout ${root} has no upstream to push to` },
        });
      }
      const target = `refs/heads/${branch.join('/')}`;
      await git(root, ['fetch', '--quiet', remote, target]);
      const tip = await git(root, ['rev-parse', 'FETCH_HEAD']);
      const commit = await git(root, ['rev-parse', 'HEAD']);
      const parent = (await runGitAwaited(root, ['rev-parse', '--verify', '--quiet', 'HEAD^']))
        .stdout;
      if (parent !== tip) {
        throw new PuniDeliveryRefused({
          details: {
            reason: `the last commit of ${root} is not made on ${remote}/${branch.join('/')}, so it is not pushed alone: other commits wait unpushed beneath it, or the branch moved`,
          },
        });
      }
      await git(root, [
        'push',
        '--quiet',
        '--no-follow-tags',
        `--force-with-lease=${target}:${tip}`,
        remote,
        `${commit}:${target}`,
      ]);
    },
    async runAt(root, revision, command) {
      const environment = agentEnvironment(ambientEnvironment(), {
        added: { PUNI_PUSH: 'forbidden' },
      });
      return withCheckout(root, revision, (directory) =>
        runGate(directory, command, { environment }),
      );
    },
    async openPullRequest(directory, { base, head, title }) {
      const open = await gh(directory, [
        ...['pr', 'list', '--head', head, '--base', base, '--state', 'open'],
        ...['--json', 'url', '--jq', '.[0].url // empty'],
      ]);
      if (open !== '') return open;
      return gh(directory, [
        'pr',
        'create',
        '--head',
        head,
        '--base',
        base,
        '--title',
        title,
        '--body',
        title,
      ]);
    },
    async pullRequestChecks(directory, head, commit) {
      const last = await gh(directory, [
        ...['pr', 'view', head, '--json', 'commits', '--jq', '.commits[-1].oid'],
      ]);
      if (last !== commit) return undefined;
      // gh exits 8 while a check is pending and 1 when one failed, with the checks as JSON still.
      const run = await ghRun(directory, [
        'pr',
        'checks',
        head,
        '--required',
        '--json',
        'name,bucket,description,link',
      ]);
      let listed: unknown;
      try {
        listed = JSON.parse(run.stdout);
      } catch {
        if (/no (required )?checks reported/u.test(run.stderr)) return undefined;
        throw new PuniToolFailed({
          details: { tool: 'gh', reason: `gh pr checks failed for ${head}: ${run.stderr.trim()}` },
        });
      }
      if (!Array.isArray(listed))
        throw new PuniToolFailed({
          details: { tool: 'gh', reason: `gh pr checks gave no list for ${head}` },
        });
      const checks = listed.filter(isRecord);
      const failed = checks.filter(
        (check) => check['bucket'] === 'fail' || check['bucket'] === 'cancel',
      );
      if (failed.length > 0) {
        const said = failed.map((check) =>
          [check['name'], check['description'], check['link']]
            .filter((part) => typeof part === 'string' && part !== '')
            .join(': '),
        );
        return { failure: said.join('; ') };
      }
      const isPending = checks.some((check) => check['bucket'] === 'pending');
      const passed = new Set(
        checks.filter((check) => check['bucket'] === 'pass').map((check) => check['name']),
      );
      // A branch's push skips the checks its pull request runs, so a skipped one has yet to pass.
      const hasPassed = checks.length > 0 && checks.every((check) => passed.has(check['name']));
      return hasPassed && !isPending ? { passed: true } : undefined;
    },
    async mergePullRequest(directory, head, commit) {
      const run = await ghRun(directory, [
        'pr',
        'merge',
        head,
        '--merge',
        '--match-head-commit',
        commit,
      ]);
      if (run.code !== 0)
        return { refused: run.stderr.trim() || `gh pr merge exited ${String(run.code)}` };
      const ended = await pullRequestEnd(directory, head);
      if (ended === undefined || !('merged' in ended)) {
        throw new PuniToolFailed({
          details: {
            tool: 'gh',
            reason: `gh merged the pull request of ${head}, but does not say it is merged`,
          },
        });
      }
      return ended;
    },
    verifiedPullRequestMerge,
    pullRequestEnd,
    readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
    writeText(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const written = join(dirname(path), `.${basename(path)}.${String(process.pid)}.writing`);
      writeFileSync(written, text);
      renameSync(written, path);
    },
  };
}
