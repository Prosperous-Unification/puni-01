import { gitText } from './run-sandboxes.repository';
import {
  missingPullRequest,
  originalMergeTarget,
  type PuniOriginalPullRequest,
} from './run-stores.repository';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { agentEnvironment, isRecord } from './agent-processes.repository';
import {
  gitRepositoryPointerEnvUnset,
  gitTimeLimit,
  runGitAwaited,
} from './bun-git-run.repository';
import { runAwaited } from './bun-process-runner.repository';
import { type PuniPullRequestChecks, type PuniPullRequestEnd } from './git-leaf-builds.repository';
import { ambientEnvironment, runGate } from './leaf-commands.repository';
import { type PuniRunPublication, withRunTrailer } from '@puni-monorepo/shared-ports';
import { PuniToolFailed, PuniDeliveryRefused } from './failures';

/** Evidence retained by the build journal, captured while the PR still names this head. */
export interface PuniCheckedPullRequest {
  readonly number: string;
  readonly pull: string;
  readonly branch: string;
  readonly base: string;
  readonly checkedHead: string;
  readonly candidate: string;
  readonly checks: readonly {
    readonly name: string;
    readonly outcome: 'pass';
    readonly link?: string;
    readonly state?: string;
    readonly workflow?: string;
  }[];
}

/** Git reads the original completion commit and verifies that each reported forge merge contains
 * the checked change and is reachable from the proving revision and accepted branch. */
export type PuniBuildHostOperations = ReturnType<typeof createBuildGit>;

const git = (directory: string, args: readonly string[]) => gitText(directory, args, gitTimeLimit);

function refuseForge(reason: string): never {
  throw new PuniToolFailed({ details: { tool: 'gh', reason } });
}

async function ghRun(directory: string, args: readonly string[]) {
  const started = performance.now();
  const run = await runAwaited(['gh', ...args], {
    cwd: directory,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    timeoutMs: gitTimeLimit,
  });
  if (run === 'unstarted') return refuseForge('gh could not be started; is it on the PATH?');
  if (run.code === 137 && performance.now() - started >= gitTimeLimit) {
    return refuseForge(`gh ${args.join(' ')} was killed after ${String(gitTimeLimit / 1000)} s`);
  }
  return run;
}

async function gh(directory: string, args: readonly string[]): Promise<string> {
  const run = await ghRun(directory, args);
  if (run.code !== 0) {
    const reason = `gh ${args[0] ?? ''} ${args[1] ?? ''} failed: ${run.stderr.trim()}`;
    return refuseForge(reason);
  }
  return run.stdout.trim();
}

/** The exact committed blob including its final newline, for the test overlay at the original base. */
export async function committedText(root: string, commit: string, path: string): Promise<string> {
  const run = await runAwaited(['git', '-C', root, 'cat-file', 'blob', `${commit}:${path}`], {
    env: { ...process.env, ...gitRepositoryPointerEnvUnset, LC_ALL: 'C' },
    timeoutMs: gitTimeLimit,
  });
  if (run === 'unstarted' || run.code !== 0) {
    const detail = run === 'unstarted' ? 'git is missing' : run.stderr.trim();
    const reason = `git could not read ${path} at ${commit} in ${root}: ${detail}`;
    throw new PuniToolFailed({ details: { tool: 'git', reason } });
  }
  return run.stdout;
}

const identityFields = 'url,baseRefName,headRefOid,headRefName,isCrossRepository,state';

/** The forge view used to check a PR against its accepted target immediately before delivery. */
export const pullRequestView = (directory: string, head: string) =>
  gh(directory, ['pr', 'view', head, '--json', identityFields]);

type ExpectedPull = Pick<PuniCheckedPullRequest, 'pull' | 'checkedHead'> & {
  readonly baseBranch: string;
};

/** A head with no pull request, as a leaf stopped before it opened one has, has none ended. */
async function pullRequestEnd(
  directory: string,
  head: string,
  expected?: ExpectedPull,
): Promise<PuniPullRequestEnd> {
  const fields = expected ? identityFields + ',mergeCommit' : 'state,mergeCommit,url';
  const list = ['pr', 'list', '--head', head, '--state', 'all', '--limit', '1', '--json', fields];
  const listed: unknown = JSON.parse(await gh(directory, list));
  if (Array.isArray(listed) && listed.length === 0) {
    if (expected)
      throw new PuniDeliveryRefused({
        details: { reason: `no forge PR matches the checked receipt for ${expected.pull}` },
      });
    return undefined;
  }
  const viewed: unknown = Array.isArray(listed) ? listed[0] : undefined;
  if (!isRecord(viewed))
    return refuseForge(`gh says nothing readable of the pull request of ${head}`);
  if (
    expected &&
    (viewed['url'] !== expected.pull ||
      viewed['headRefOid'] !== expected.checkedHead ||
      viewed['headRefName'] !== head ||
      viewed['baseRefName'] !== expected.baseBranch ||
      viewed['isCrossRepository'] !== false)
  )
    throw new PuniDeliveryRefused({
      details: { reason: `forge identity contradicts the checked receipt for ${expected.pull}` },
    });
  if (viewed['state'] === 'CLOSED') {
    const url = typeof viewed['url'] === 'string' ? `${viewed['url']} ` : '';
    return { closed: `the pull request ${url}of ${head} was closed without being merged` };
  }
  if (viewed['state'] !== 'MERGED') return undefined;
  const merge = viewed['mergeCommit'];
  const oid = isRecord(merge) ? merge['oid'] : undefined;
  if (typeof oid !== 'string') {
    return refuseForge(`gh says the pull request of ${head} is merged, but names no merge commit`);
  }
  return { merged: oid };
}

/** Recovers the exact merge of the original PR on its verified target. */
export const verifiedPullRequestMerge = async (
  directory: string,
  proof: PuniOriginalPullRequest,
): Promise<string | undefined> => {
  const target = await originalMergeTarget(proof, async (args) => {
    const reply = await ghRun(directory, args);
    if (reply.code === 0) return JSON.parse(reply.stdout) as unknown;
    if (reply.stdout.trim().startsWith('{')) {
      const response: unknown = JSON.parse(reply.stdout);
      if (missingPullRequest.allows(response)) return undefined;
    }
    return refuseForge(`gh api graphql failed: ${reply.stderr.trim()}`);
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
  const fetch = ['fetch', '--porcelain', '--no-tags', '--refmap='];
  const fetched = await git(directory, [...fetch, `https://github.com/${repository}.git`, ref]);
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
  const directory = join(fs.mkdtempSync(join(tmpdir(), 'puni-build-')), 'checkout');
  try {
    await git(root, ['worktree', 'add', '--quiet', '--detach', directory, revision]);
    try {
      return await read(directory);
    } finally {
      await git(root, ['worktree', 'remove', '--force', directory]);
    }
  } finally {
    fs.rmSync(dirname(directory), { recursive: true, force: true });
  }
}

/** Reads the exact required check outcomes and verifies landed revisions against the accepted source branch. */
export function createBuildGit() {
  return {
    async checkLandedRevision(
      root: string,
      receipt: PuniCheckedPullRequest & { merged: string },
      proving: string,
      tip: string,
    ) {
      const { base, candidate, checkedHead, merged, pull } = receipt;
      for (const [ancestor, descendant] of [
        [candidate, checkedHead],
        [merged, proving],
        [proving, tip],
      ] as const) {
        await git(root, ['merge-base', '--is-ancestor', ancestor, descendant]);
      }
      const changes = (from: string, to: string) =>
        git(root, [
          'diff',
          '--ignore-submodules=none',
          '--no-renames',
          '--raw',
          '--no-abbrev',
          '-z',
          from,
          to,
        ]);
      if (
        merged !== checkedHead &&
        (await changes(base, checkedHead)) !== (await changes(merged + '^1', merged))
      )
        throw new PuniDeliveryRefused({
          details: { reason: `the landed change of ${pull} differs from its checked change` },
        });
    },
    async baseBranch(root: string) {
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
    async fetchTip(root: string, branch: string) {
      await git(root, ['fetch', '--quiet', 'origin', branch]);
      return git(root, ['rev-parse', 'FETCH_HEAD']);
    },
    /** One commit of `paths` whose message names the build's run in a `Puni-Run` trailer. */
    async commit(
      root: string,
      paths: readonly string[],
      message: string,
      { run }: PuniRunPublication,
    ) {
      const deleted = ['diff', '--cached', '--no-renames', '--diff-filter=D', '--name-only', '-z'];
      const stagedDeletions = new Set((await git(root, [...deleted, '--', ...paths])).split('\0'));
      // A refused commit can already have staged the deletion. Git add no longer recognizes that path.
      const toStage = paths.filter(
        (path) =>
          !stagedDeletions.has(path) ||
          fs.lstatSync(join(root, path), { throwIfNoEntry: false }) !== undefined,
      );
      if (toStage.length > 0) await git(root, ['add', '-A', '--', ...toStage]);
      await git(root, ['commit', '--quiet', '-m', withRunTrailer(message, run), '--', ...paths]);
    },
    /** Read the commit that introduced the completed plan, independently of later local edits. */
    async readRecordAddition<T>(
      root: string,
      path: string,
      read: (checkout: string, commit: string) => T,
    ) {
      const log = [
        '--literal-pathspecs',
        'log',
        '-1',
        '--format=%H',
        '--no-renames',
        '--diff-filter=A',
      ];
      const commit = await git(root, [...log, 'HEAD', '--', path]);
      if (commit === '') return undefined;
      return withCheckout(root, commit, (directory) => read(directory, commit));
    },
    /** Push only the local commit immediately above the fetched upstream, under a lease. */
    async push(root: string) {
      const upstreamRef = ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'];
      const upstream = await runGitAwaited(root, upstreamRef);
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
    async runAt(root: string, revision: string, command: readonly string[]) {
      const environment = agentEnvironment(ambientEnvironment(), {
        added: { PUNI_PUSH: 'forbidden' },
      });
      return withCheckout(root, revision, (directory) =>
        runGate(directory, command, { environment }),
      );
    },
    /** Resume an already open head before attempting creation. */
    async openPullRequest(
      directory: string,
      { base, head, title }: Readonly<{ base: string; head: string; title: string }>,
    ) {
      const open = await gh(directory, [
        ...['pr', 'list', '--head', head, '--base', base, '--state', 'open'],
        ...['--json', 'url', '--jq', '.[0].url // empty'],
      ]);
      if (open !== '') return open;
      const create = ['pr', 'create', '--head', head, '--base', base];
      return gh(directory, [...create, '--title', title, '--body', title]);
    },
    async pullRequestChecks(
      directory: string,
      head: string,
      commit: string,
      options?: { readonly evidence: 'required' },
    ): Promise<PuniPullRequestChecks> {
      const last = await gh(directory, [
        ...['pr', 'view', head, '--json', 'commits', '--jq', '.commits[-1].oid'],
      ]);
      if (last !== commit) return undefined;
      // gh exits 8 while a check is pending and 1 when one failed, with the checks as JSON still.
      const fields = options
        ? 'name,state,bucket,description,link,workflow'
        : 'name,bucket,description,link';
      const run = await ghRun(directory, ['pr', 'checks', head, '--required', '--json', fields]);
      let listed: unknown;
      try {
        listed = JSON.parse(run.stdout);
      } catch {
        if (/no (required )?checks reported/u.test(run.stderr)) return undefined;
        return refuseForge(`gh pr checks failed for ${head}: ${run.stderr.trim()}`);
      }
      if (!Array.isArray(listed)) return refuseForge(`gh pr checks gave no list for ${head}`);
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
      if (options?.evidence === 'required') {
        if (run.code !== 0 || !hasPassed || checks.length !== listed.length) return undefined;
        const outcomes = [];
        for (const { name, bucket, state, workflow, link } of checks) {
          if (
            bucket === 'skipping' &&
            checks.some(
              (one) =>
                one['name'] === name && one['workflow'] === workflow && one['bucket'] === 'pass',
            )
          )
            continue;
          if (typeof name !== 'string' || !name.trim() || bucket !== 'pass') return undefined;
          outcomes.push({
            name,
            outcome: 'pass' as const,
            ...(typeof state === 'string' && state && { state }),
            ...(typeof workflow === 'string' && workflow && { workflow }),
            ...(typeof link === 'string' && link && { link }),
          });
        }
        return { passed: true, checks: outcomes };
      }
      return hasPassed && !isPending ? { passed: true } : undefined;
    },
    async mergePullRequest(
      directory: string,
      head: string,
      commit: string,
    ): Promise<{ readonly refused: string } | { readonly merged: string }> {
      const merge = ['pr', 'merge', head, '--merge', '--match-head-commit', commit];
      const run = await ghRun(directory, merge);
      if (run.code !== 0)
        return { refused: run.stderr.trim() || `gh pr merge exited ${String(run.code)}` };
      const ended = await pullRequestEnd(directory, head);
      if (ended === undefined || !('merged' in ended)) {
        return refuseForge(`gh merged the pull request of ${head}, but does not say it is merged`);
      }
      return ended;
    },
    verifiedPullRequestMerge,
    pullRequestEnd,
    readText: (path: string) => (fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : undefined),
    /** Rename a complete receipt onto the old file so a stopped writer leaves readable evidence. */
    writeText(path: string, text: string) {
      fs.mkdirSync(dirname(path), { recursive: true });
      const written = join(dirname(path), `.${basename(path)}.${String(process.pid)}.writing`);
      fs.writeFileSync(written, text);
      fs.renameSync(written, path);
    },
  };
}
