import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { runGitAwaited } from './bun-git-run.repository';
import { type PuniProcessExit, runAwaited } from './bun-process-runner.repository';
import { hostStateDirectory } from './round-slots.repository';
import { prepareDependencies } from './worktree-dependencies.repository';
import type {
  PuniOpenedPullRequest,
  PuniPushedRef,
  PuniRemoteTips,
  PuniRunSandbox,
  PuniRunSandboxes,
} from '@puni-monorepo/shared-ports';

/** The hooks git runs that a sandbox passes through to the repository's own. */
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

/** How long one git or gh call may run before it is killed. */
const callTimeoutMs = 5 * 60 * 1000;

/**
 * Runs git with `args` in `directory` by `runGitAwaited`, never prompting for a credential, nor
 * holding the event loop.
 */
const git = (directory: string, args: readonly string[]): Promise<PuniProcessExit> =>
  runGitAwaited(directory, args, { GIT_ASKPASS: 'true' }, callTimeoutMs);

/** The output of git with `args` in `directory`, or an error naming why it failed. */
async function gitText(directory: string, args: readonly string[]): Promise<string> {
  const run = await git(directory, args);
  if (run.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed in ${directory}: ${run.stderr || `exit ${String(run.code)}`}`,
    );
  }
  return run.stdout;
}

/** `text` as one shell word, whatever characters it holds. */
function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * Writes the hooks a sandbox runs with into `hooks`: each runs the repository's own hook of its
 * name from `ownHooks`, when it has one, and `pre-push` first refuses when the round's
 * `PUNI_PUSH` forbids pushing.
 */
function writeHooks(hooks: string, ownHooks: string): void {
  mkdirSync(hooks, { recursive: true });
  for (const name of hookNames) {
    const guard =
      name === 'pre-push'
        ? 'if [ "$PUNI_PUSH" = "forbidden" ]; then\n  echo "puni: this round may not push" >&2\n  exit 1\nfi\n'
        : '';
    const own = shellWord(join(ownHooks, name));
    const script = `#!/bin/sh\n${guard}if [ -x ${own} ]; then exec ${own} "$@"; fi\nexit 0\n`;
    const path = join(hooks, name);
    writeFileSync(path, script);
    chmodSync(path, 0o755);
  }
}

/** The path `file` names, or `undefined` where there is no such file or it is empty. */
function readPath(file: string): string | undefined {
  const text = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  return text === '' ? undefined : text;
}

/** The workspace a run works in itself: the one at `root`, or the one it was opened in before. */
function workspaceSandbox(root: string, opened: string = root): PuniRunSandbox {
  if (!existsSync(opened)) throw new Error(`the workspace ${opened} it was opened in is gone`);
  return {
    kind: 'workspace',
    directory: opened,
    ...(realpathSync(opened) === realpathSync(root) ? {} : { askedFrom: root }),
    environment: {},
  };
}

/** The tips `git ls-remote` reads of `remote` from `directory`, or `undefined` when it cannot. */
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
 * The {@link PuniRunSandboxes} of this host, over git. A worktree of run `runId` lives in the host's
 * puni state directory, under `worktrees/<runId>`, outside any git directory, whose files an agent
 * may refuse to write; it is on the branch `puni/runs/<runId>`, with hooks under `puni/hooks` in
 * the repository's git directory that pass through to the repository's own. A run whose worktree
 * is gone but whose branch is kept gets its worktree back on that branch, its commits with it.
 * Closing a run removes its worktree and deletes its branch.
 * The worktree's own git directory names the checkout it was first opened from in
 * `puni-opened-from`, and keeps naming it when another checkout asks for it or it is made again.
 * Remotes are read with `git ls-remote`, never prompting, and each one's push URL with
 * `git remote get-url --push`; a round's pushes are judged as {@link PuniRunSandboxes.pushesSince}
 * says, `HEAD`'s past read from the worktree's own reflog. Opens of one run at once in this
 * process take turns, so the second finds the worktree the first made. Pull requests are asked of GitHub through `gh`, when it is on
 * this host.
 */
export function createRunSandboxes(): PuniRunSandboxes {
  /** Opens the sandbox `request` asks for; see {@link PuniRunSandboxes.open}. */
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
      throw new Error(
        `the workspace ${root} is not a git repository, so a run cannot have a worktree of it; run it with --sandbox workspace`,
      );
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
          throw new Error(`the commit ${base} the run started at is gone from ${root}`);
        }
        await gitText(root, ['worktree', 'add', '-b', branch, directory, base]);
      }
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

  /** The open in progress of each run, so a second open of it waits for the first. */
  const opening = new Map<string, Promise<unknown>>();
  const sandboxes: PuniRunSandboxes = {
    async open(request) {
      const earlier = opening.get(request.runId) ?? Promise.resolve();
      const mine = earlier.catch(() => undefined).then(() => openSandbox(request));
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
          throw new Error(`the worktree ${directory} cannot be removed: ${removed.stderr}`);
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
      /** Whether `commit` is one `HEAD` holds, or held since the worktree was made. */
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
