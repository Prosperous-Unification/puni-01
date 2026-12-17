import { worktreeReceipts } from './run-stores.repository';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  rmSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { type PuniFailure, settled } from '@puni-monorepo/shared-failures';
import { runGitAwaited, gitTimeLimit } from './bun-git-run.repository';
import { type PuniProcessExit, runAwaited } from './bun-process-runner.repository';
import { hostStateDirectory } from './round-slots.repository';
import { prepareDependencies } from './worktree-dependencies.repository';
import type {
  PuniOpenedPullRequest,
  PuniUnplannedDecision,
  PuniPushedRef,
  PuniRemoteTips,
  PuniRunSandbox,
  PuniRunSandboxes,
} from '@puni-monorepo/shared-ports';
import { PuniToolFailed, PuniWorktreeBroken, PuniSandboxRefused } from './failures';

const hookNames = [
  'applypatch-msg',
  'commit-msg',
  'post-checkout',
  'post-commit',
  'post-merge',
  'post-rewrite',
  'pre-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'pre-push',
  'pre-rebase',
  'prepare-commit-msg',
] as const;

const callTimeoutMs = 5 * 60 * 1000;

const git = (directory: string, args: readonly string[]): Promise<PuniProcessExit> =>
  runGitAwaited(directory, args, { GIT_ASKPASS: 'true' }, callTimeoutMs);

export async function gitText(
  directory: string,
  args: readonly string[],
  timeoutMs = callTimeoutMs,
): Promise<string> {
  const run = await runGitAwaited(directory, args, { GIT_ASKPASS: 'true' }, timeoutMs);
  if (run.code !== 0) {
    throw new PuniToolFailed({
      details: {
        tool: 'git',
        reason: `git ${args.join(' ')} failed in ${directory}: ${run.stderr || `exit ${String(run.code)}`}`,
      },
    });
  }
  return run.stdout;
}

function writeHooks(hooks: string, ownHooks: string): void {
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, 'puni-own-hooks'), ownHooks);
  const script = `#!/usr/bin/env bun
import { accessSync, constants, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
const name = basename(import.meta.path);
const own = join(readFileSync(join(import.meta.dirname, 'puni-own-hooks'), 'utf8'), name);
if (name === 'pre-push' && Bun.env['PUNI_PUSH'] === 'forbidden') {
  console.error('puni: this round may not push');
  process.exitCode = 1;
} else {
  let executable = true;
  try { accessSync(own, constants.X_OK); } catch (error) {
    if (!error || !['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    executable = false;
  }
  if (executable) {
    const child = Bun.spawn([own, ...Bun.argv.slice(2)], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
    process.exitCode = await child.exited;
  }
}
`;
  for (const name of hookNames) {
    const path = join(hooks, name);
    writeFileSync(path, script);
    chmodSync(path, 0o755);
  }
}

function readPath(file: string): string | undefined {
  const text = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  return text === '' ? undefined : text;
}

function workspaceSandbox(root: string, opened: string = root): PuniRunSandbox {
  if (!existsSync(opened))
    throw new PuniWorktreeBroken({
      details: { reason: `the workspace ${opened} it was opened in is gone` },
    });
  return {
    kind: 'workspace',
    directory: opened,
    ...(realpathSync(opened) === realpathSync(root) ? {} : { askedFrom: root }),
    environment: {},
  };
}

async function tipsOf(
  directory: string,
  remote: string,
): Promise<Readonly<Record<string, string>> | undefined> {
  const run = await git(directory, ['ls-remote', '--heads', '--tags', remote]);
  if (run.code !== 0) return undefined;
  const tips: Record<string, string> = {};
  for (const line of run.stdout.split('\n')) {
    const [sha, ref] = line.split('\t');
    if (sha !== undefined && ref !== undefined && sha !== '' && ref !== '') tips[ref] = sha;
  }
  return tips;
}

/**
 * Worktrees live outside any git directory, whose files an agent may refuse to write. Opens
 * of one run in this process take turns, so the second finds the first's worktree.
 */
export function createRunSandboxes(): PuniRunSandboxes {
  async function openSandbox({
    runId,
    root: asking,
    kind,
    startCommit,
    opened,
  }: Parameters<PuniRunSandboxes['open']>[0]): Promise<PuniRunSandbox> {
    if (kind === 'workspace') return workspaceSandbox(asking, opened?.directory);
    const first = opened?.openedFrom;
    const root = first !== undefined && existsSync(first) ? first : asking;
    const common = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (common.code !== 0) {
      throw new PuniSandboxRefused({
        details: {
          reason: `the workspace ${root} is not a git repository, so a run cannot have a worktree of it; run it with --sandbox workspace`,
        },
      });
    }
    const directory = join(hostStateDirectory(process.env), 'worktrees', runId);
    const branch = `puni/runs/${runId}`;
    const hooks = join(common.stdout, 'puni', 'hooks');
    writeHooks(hooks, resolve(root, await gitText(root, ['rev-parse', '--git-path', 'hooks'])));
    if (!existsSync(directory)) {
      const kept = await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
      if (kept.code === 0) {
        await gitText(root, ['worktree', 'prune']);
        await gitText(root, ['worktree', 'add', directory, branch]);
      } else {
        const base = startCommit ?? (await gitText(root, ['rev-parse', 'HEAD']));
        if ((await git(root, ['cat-file', '-e', `${base}^{commit}`])).code !== 0) {
          throw new PuniWorktreeBroken({
            details: { reason: `the commit ${base} the run started at is gone from ${root}` },
          });
        }
        await gitText(root, ['worktree', 'add', '-b', branch, directory, base]);
      }
    }
    const actualBranch = await gitText(directory, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const repository = await gitText(directory, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    if (actualBranch !== branch || realpathSync(repository) !== realpathSync(common.stdout)) {
      throw new PuniWorktreeBroken({
        details: { reason: `the worktree ${directory} no longer belongs to ${branch} in ${root}` },
      });
    }
    await prepareDependencies(root, directory, process.env);
    const own = await gitText(directory, ['rev-parse', '--path-format=absolute', '--git-dir']);
    const note = join(own, 'puni-opened-from');
    const from = await gitText(asking, ['rev-parse', '--show-toplevel']);
    const openedFrom = first ?? readPath(note) ?? from;
    if (readPath(note) !== openedFrom) writeFileSync(note, `${openedFrom}\n`);
    const isElsewhere =
      from !== openedFrom && from !== (await gitText(directory, ['rev-parse', '--show-toplevel']));
    const baseCommit = (await gitText(directory, ['reflog', 'show', '--format=%H', branch]))
      .split('\n')
      .at(-1);
    return {
      kind,
      directory,
      baseCommit,
      branch,
      openedFrom,
      ...(isElsewhere ? { askedFrom: from } : {}),
      environment: {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.hooksPath',
        GIT_CONFIG_VALUE_0: hooks,
      },
    } satisfies PuniRunSandbox;
  }

  const opening = new Map<string, Promise<unknown>>();
  const sandboxes: PuniRunSandboxes = {
    async open(request) {
      const earlier = opening.get(request.runId) ?? Promise.resolve();
      const mine = settled(earlier).then(() => openSandbox(request));
      opening.set(request.runId, mine);
      try {
        return await mine;
      } finally {
        if (opening.get(request.runId) === mine) opening.delete(request.runId);
      }
    },
    async close({ runId, root, keepWork = false }) {
      const directory = join(hostStateDirectory(process.env), 'worktrees', runId);
      const branch = `refs/heads/puni/runs/${runId}`;
      if (existsSync(directory)) {
        const removed = await git(root, ['worktree', 'remove', '--force', directory]);
        if (removed.code !== 0) {
          throw new PuniWorktreeBroken({
            details: { reason: `the worktree ${directory} cannot be removed: ${removed.stderr}` },
          });
        }
      }
      const kept = await git(root, ['rev-parse', '--verify', '--quiet', branch]);
      if (kept.code !== 0) return;
      await gitText(root, ['worktree', 'prune']);
      if (keepWork) {
        const others = ['--not', `--exclude=${branch}`, '--all'];
        const own = await gitText(root, ['rev-list', '--max-count=1', branch, ...others]);
        if (own !== '') return;
      }
      await gitText(root, ['update-ref', '-d', branch]);
    },
    async headOf(root) {
      const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
      return head.code === 0 ? head.stdout : undefined;
    },
    async remoteTips(directory) {
      const remotes = (await git(directory, ['remote'])).stdout
        .split('\n')
        .filter((name) => name !== '');
      const read: Record<string, PuniRemoteTips[string]> = {};
      for (const remote of remotes) {
        const url = (await git(directory, ['remote', 'get-url', '--push', remote])).stdout;
        const tips = await tipsOf(directory, remote);
        read[remote] = { url, ...(tips === undefined ? {} : { tips }) };
      }
      return read;
    },
    async pushesSince(directory, before: PuniRemoteTips) {
      const after = await sandboxes.remoteTips(directory);
      const reached = [
        'HEAD',
        ...new Set(
          (await git(directory, ['reflog', 'show', '--format=%H', 'HEAD'])).stdout
            .split('\n')
            .filter((commit) => commit !== ''),
        ),
      ];
      const isOurs = async (commit: string): Promise<boolean> => {
        for (const tip of reached) {
          if ((await git(directory, ['merge-base', '--is-ancestor', commit, tip])).code === 0) {
            return true;
          }
        }
        return false;
      };
      const pushes: PuniPushedRef[] = [];
      const unseen = (remote: string, why: string) => {
        pushes.push({ remote, ref: `(${why})`, to: '' });
      };
      for (const [remote, then] of Object.entries(before)) {
        const now = after[remote];
        const hadTips = typeof then.url === 'string' && then.tips !== undefined;
        if (now === undefined) unseen(remote, 'it was removed during the round');
        else if (hadTips && now.url !== then.url) {
          unseen(remote, 'the URL it pushes to changed during the round');
        } else if (hadTips && now.tips === undefined) {
          unseen(remote, 'it could not be read after the round');
        }
      }
      for (const [remote, { tips: refs }] of Object.entries(after)) {
        if (refs === undefined) continue;
        const earlier = before[remote]?.tips ?? {};
        for (const [ref, from] of Object.entries(earlier)) {
          if (refs[ref] === undefined && (await isOurs(from))) {
            pushes.push({ remote, ref, from, to: '0'.repeat(40) });
          }
        }
        for (const [ref, to] of Object.entries(refs)) {
          const from = earlier[ref];
          if (from === to || !(await isOurs(to))) continue;
          let already = false;
          for (const tip of Object.values(earlier)) {
            if ((await git(directory, ['merge-base', '--is-ancestor', to, tip])).code === 0) {
              already = true;
              break;
            }
          }
          if (already) continue;
          pushes.push({ remote, ref, ...(from === undefined ? {} : { from }), to });
        }
      }
      return pushes;
    },
    async pullRequestsFor(directory, pushes, since) {
      const heads = pushes
        .map((push) => push.ref)
        .filter((ref) => ref.startsWith('refs/heads/'))
        .map((ref) => ref.slice('refs/heads/'.length));
      const found: PuniOpenedPullRequest[] = [];
      for (const head of heads) {
        const run = await runAwaited(
          ['gh', 'pr', 'list', '--head', head, '--state', 'all', '--json', 'url,createdAt'],
          {
            cwd: directory,
            env: { ...process.env, GH_PROMPT_DISABLED: '1' },
            timeoutMs: callTimeoutMs,
          },
        );
        if (run === 'unstarted' || run.code !== 0) return undefined;
        const listed: unknown = JSON.parse(run.stdout || '[]');
        if (!Array.isArray(listed)) return undefined;
        for (const entry of listed) {
          const url: unknown =
            typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'url') : undefined;
          const created: unknown =
            typeof entry === 'object' && entry !== null
              ? Reflect.get(entry, 'createdAt')
              : undefined;
          const recent = typeof created !== 'string' || Date.parse(created) >= Date.parse(since);
          if (typeof url === 'string' && recent) found.push({ url, head });
        }
      }
      return found;
    },
  };
  return sandboxes;
}

/** A durable reply can be used again only for the same clean worktree and head. */
export async function performInRunSandbox({
  sandboxes,
  dispatch,
  bindReceipt,
  perform,
  ...identity
}: Omit<Parameters<typeof worktreeReceipts>[0], 'gitDirectory' | 'observed'> & {
  readonly sandboxes: PuniRunSandboxes;
  readonly dispatch: (apply?: () => void) => Promise<void>;
  readonly bindReceipt: (receipt: string) => Promise<void> | undefined;
  readonly perform: () => Promise<
    { readonly points: readonly PuniUnplannedDecision[] } | PuniFailure
  >;
}) {
  const { directory } = identity;
  const receipts = worktreeReceipts({
    ...identity,
    gitDirectory: await gitText(directory, ['rev-parse', '--absolute-git-dir']),
    observed: await sandboxes.remoteTips(directory),
  });
  await dispatch(receipts.begin);
  await bindReceipt(receipts.id);
  const previous = receipts.candidate;
  if (previous !== undefined) {
    const commit = await gitText(directory, ['rev-parse', 'HEAD']);
    if (commit !== previous.commit || (await gitText(directory, ['status', '--porcelain'])) !== '')
      throw new PuniWorktreeBroken({
        details: { reason: `the work in ${directory} changed after its candidate receipt` },
      });
    return previous;
  }
  const reply = await perform();
  await dispatch();
  if ('failure' in reply) return reply;
  const pushes = await sandboxes.pushesSince(directory, receipts.tips);
  const candidate = {
    commit: await gitText(directory, ['rev-parse', 'HEAD']),
    points: reply.points.map((point) => ({ ...point, touches: [...point.touches] })),
    pushes: pushes.map(({ remote: pushedTo, ref }) => `${pushedTo} ${ref}`),
  };
  if ((await gitText(directory, ['status', '--porcelain'])) !== '')
    return { failure: `the agent left changes it did not commit in ${directory}` };
  await dispatch(() => {
    receipts.save(candidate);
  });
  return candidate;
}

export async function inCheckWorktree<Value>(
  root: string,
  inTurn: <T>(run: () => Promise<T>) => Promise<T>,
  commit: string,
  work: (directory: string) => Promise<Value>,
): Promise<Value> {
  const updateWorktree = (args: readonly string[]) =>
    inTurn(() => gitText(root, ['worktree', ...args], gitTimeLimit));
  const directory = join(mkdtempSync(join(tmpdir(), 'puni-leaf-check-')), 'checkout');
  try {
    await updateWorktree(['add', '--quiet', '--detach', directory, commit]);
    try {
      await prepareDependencies(root, directory, process.env);
      return await work(directory);
    } finally {
      await updateWorktree(['remove', '--force', '--force', directory]);
    }
  } finally {
    rmSync(join(directory, '..'), { recursive: true, force: true });
  }
}
