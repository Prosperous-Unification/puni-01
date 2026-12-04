import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { hostStateDirectory } from './round-slots.repository';
import type {
  OpenedPullRequest,
  PushedRef,
  RemoteTips,
  RunSandbox,
  RunSandboxes,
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

/** What git answered: its exit code and its output. */
interface GitRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs git with `args` in `directory`, never prompting for a credential. */
function git(directory: string, args: readonly string[]): GitRun {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: run.exitCode,
    stdout: run.stdout.toString().trim(),
    stderr: run.stderr.toString().trim(),
  };
}

/** The output of git with `args` in `directory`, or an error naming why it failed. */
function gitText(directory: string, args: readonly string[]): string {
  const run = git(directory, args);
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
function workspaceSandbox(root: string, opened: string = root): RunSandbox {
  if (!existsSync(opened)) throw new Error(`the workspace ${opened} it was opened in is gone`);
  return {
    kind: 'workspace',
    directory: opened,
    ...(realpathSync(opened) === realpathSync(root) ? {} : { askedFrom: root }),
    environment: {},
  };
}

/** The tips `git ls-remote` reads of `remote` from `directory`, or `undefined` when it cannot. */
function tipsOf(directory: string, remote: string): Readonly<Record<string, string>> | undefined {
  const run = git(directory, ['ls-remote', '--heads', '--tags', remote]);
  if (run.code !== 0) return undefined;
  const tips: Record<string, string> = {};
  for (const line of run.stdout.split('\n')) {
    const [sha, ref] = line.split('\t');
    if (sha !== undefined && ref !== undefined && sha !== '' && ref !== '') tips[ref] = sha;
  }
  return tips;
}

/**
 * The {@link RunSandboxes} of this host, over git. A worktree of run `runId` lives in the host's
 * puni state directory, under `worktrees/<runId>`, outside any git directory, whose files an agent
 * may refuse to write; it is on the branch `puni/runs/<runId>`, with hooks under `puni/hooks` in
 * the repository's git directory that pass through to the repository's own. A run whose worktree
 * is gone but whose branch is kept gets its worktree back on that branch, its commits with it.
 * The worktree's own git directory names the checkout it was first opened from in
 * `puni-opened-from`, and keeps naming it when another checkout asks for it or it is made again.
 * Remotes are read with `git ls-remote`, never prompting; a remote that cannot be read is left
 * out, so its pushes are not seen; when it can be read after a round, each of its refs that the
 * worktree's `HEAD` holds counts as that round's push. Pull requests are asked of GitHub through `gh`, when it is on
 * this host.
 */
export function createRunSandboxes(): RunSandboxes {
  return {
    open({ runId, root: asking, kind, startCommit, opened }) {
      if (kind === 'workspace') {
        return Promise.try(() => workspaceSandbox(asking, opened?.directory));
      }
      const first = opened?.openedFrom;
      const root = first !== undefined && existsSync(first) ? first : asking;
      const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      if (common.code !== 0) {
        return Promise.reject(
          new Error(
            `the workspace ${root} is not a git repository, so a run cannot have a worktree of it; run it with --sandbox workspace`,
          ),
        );
      }
      const directory = join(hostStateDirectory(process.env), 'worktrees', runId);
      const branch = `puni/runs/${runId}`;
      const hooks = join(common.stdout, 'puni', 'hooks');
      try {
        writeHooks(
          hooks,
          gitText(root, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']),
        );
        if (!existsSync(directory)) {
          if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0) {
            gitText(root, ['worktree', 'prune']);
            gitText(root, ['worktree', 'add', directory, branch]);
          } else {
            const base = startCommit ?? gitText(root, ['rev-parse', 'HEAD']);
            if (git(root, ['cat-file', '-e', `${base}^{commit}`]).code !== 0) {
              throw new Error(`the commit ${base} the run started at is gone from ${root}`);
            }
            gitText(root, ['worktree', 'add', '-b', branch, directory, base]);
          }
        }
        const own = gitText(directory, ['rev-parse', '--path-format=absolute', '--git-dir']);
        const note = join(own, 'puni-opened-from');
        const from = gitText(asking, ['rev-parse', '--show-toplevel']);
        const openedFrom = first ?? readPath(note) ?? from;
        if (readPath(note) !== openedFrom) writeFileSync(note, `${openedFrom}\n`);
        const isElsewhere =
          from !== openedFrom && from !== gitText(directory, ['rev-parse', '--show-toplevel']);
        const baseCommit = gitText(directory, ['reflog', 'show', '--format=%H', branch])
          .split('\n')
          .at(-1);
        return Promise.resolve({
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
        } satisfies RunSandbox);
      } catch (cause) {
        return Promise.reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    },
    headOf(root) {
      const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
      return Promise.resolve(head.code === 0 ? head.stdout : undefined);
    },
    remoteTips(directory) {
      const remotes = git(directory, ['remote'])
        .stdout.split('\n')
        .filter((name) => name !== '');
      const tips: Record<string, Readonly<Record<string, string>>> = {};
      for (const remote of remotes) {
        const read = tipsOf(directory, remote);
        if (read !== undefined) tips[remote] = read;
      }
      return Promise.resolve(tips);
    },
    async pushesSince(directory, before: RemoteTips) {
      const after = await this.remoteTips(directory);
      const pushes: PushedRef[] = [];
      for (const [remote, refs] of Object.entries(after)) {
        const earlier = before[remote] ?? {};
        for (const [ref, to] of Object.entries(refs)) {
          const from = earlier[ref];
          if (from === to) continue;
          if (git(directory, ['merge-base', '--is-ancestor', to, 'HEAD']).code !== 0) continue;
          const tipsBefore = Object.values(earlier);
          const already = tipsBefore.some(
            (tip) => git(directory, ['merge-base', '--is-ancestor', to, tip]).code === 0,
          );
          if (already) continue;
          pushes.push({ remote, ref, ...(from === undefined ? {} : { from }), to });
        }
      }
      return pushes;
    },
    pullRequestsFor(directory, pushes, since) {
      const heads = pushes
        .map((push) => push.ref)
        .filter((ref) => ref.startsWith('refs/heads/'))
        .map((ref) => ref.slice('refs/heads/'.length));
      if (heads.length === 0) return Promise.resolve([]);
      const found: OpenedPullRequest[] = [];
      for (const head of heads) {
        let run;
        try {
          run = Bun.spawnSync(
            ['gh', 'pr', 'list', '--head', head, '--state', 'all', '--json', 'url,createdAt'],
            {
              cwd: directory,
              env: { ...process.env, GH_PROMPT_DISABLED: '1' },
              stdout: 'pipe',
              stderr: 'pipe',
            },
          );
        } catch {
          return Promise.resolve(undefined);
        }
        if (run.exitCode !== 0) return Promise.resolve(undefined);
        const listed: unknown = JSON.parse(run.stdout.toString() || '[]');
        if (!Array.isArray(listed)) return Promise.resolve(undefined);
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
      return Promise.resolve(found);
    },
  };
}
