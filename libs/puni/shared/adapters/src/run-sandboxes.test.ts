import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentEnvironment } from './agent-processes.repository';
import { gitCallerConfigEnvUnset } from './bun-git-run.repository';
import {
  createProcessStopper,
  createRoundSlots,
  hostStateDirectory,
} from './round-slots.repository';
import { createRunSandboxes } from './run-sandboxes.repository';

/**
 * A leaf's gate runs these tests with PUNI_PUSH forbidden and its sandbox's hooks in git's
 * configuration; their pushes go to their own remotes, and their git reads their own hooks.
 */
const unset = ['PUNI_PUSH', ...Object.keys(gitCallerConfigEnvUnset)];
const inherited = new Map(unset.map((name) => [name, process.env[name]]));
beforeAll(() => {
  for (const name of unset) Reflect.deleteProperty(process.env, name);
});
afterAll(() => {
  for (const [name, value] of inherited) if (value !== undefined) process.env[name] = value;
});

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** How often a 20 ms timer fired while `work` ran: near none when `work` held the event loop. */
async function ticksDuring(work: () => Promise<unknown>): Promise<number> {
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 20);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  return ticks;
}

/** Runs git in `directory` with `env` added, answering its exit code and output. */
function git(
  directory: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
) {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: run.exitCode, out: run.stdout.toString().trim(), err: run.stderr.toString() };
}

/** A repository with one commit, whose own pre-commit hook logs that it ran, and a bare remote. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'puni-sandbox-'));
  directories.push(root);
  const work = join(root, 'work');
  const remote = join(root, 'remote.git');
  mkdirSync(work);
  git(root, ['init', '-q', '--bare', remote]);
  git(work, ['init', '-q', '-b', 'main']);
  writeFileSync(join(work, 'a.txt'), 'a\n');
  git(work, ['add', 'a.txt']);
  git(work, ['commit', '-q', '-m', 'first']);
  git(work, ['remote', 'add', 'origin', remote]);
  git(work, ['push', '-q', 'origin', 'main']);
  const log = join(root, 'hook.log');
  const hook = join(work, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, `#!/bin/sh\necho ran >> '${log}'\n`);
  chmodSync(hook, 0o755);
  return { root, work, remote, log };
}

describe('[p20] the run sandboxes of this host', () => {
  test('a worktree names the checkout it was opened from, in its own git directory', async () => {
    const { root, work } = repository();
    const before = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const linked = join(root, 'linked');
      git(work, ['worktree', 'add', '-q', '-b', 'linked', linked]);
      const sandbox = await createRunSandboxes().open({
        runId: 'run-from',
        root: linked,
        kind: 'worktree',
      });
      const own = git(sandbox.directory, ['rev-parse', '--absolute-git-dir']).out;

      expect(readFileSync(join(own, 'puni-opened-from'), 'utf8').trim()).toBe(
        git(linked, ['rev-parse', '--show-toplevel']).out,
      );
      expect(git(sandbox.directory, ['status', '--porcelain']).out).toBe('');
    } finally {
      if (before === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = before;
    }
  });

  test('a first worktree starts at the commit the run did, and not when that is gone', async () => {
    const { root, work } = repository();
    const before = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandboxes = createRunSandboxes();
      const startCommit = await sandboxes.headOf(work);
      expect(startCommit).toBe(git(work, ['rev-parse', 'HEAD']).out);
      git(work, ['commit', '-q', '--allow-empty', '-m', 'later']);
      const asked = { root: work, kind: 'worktree' } as const;
      const sandbox = await sandboxes.open({ ...asked, runId: 'run-start', startCommit });

      expect(sandbox.baseCommit).toBe(startCommit);
      expect(git(sandbox.directory, ['rev-parse', 'HEAD']).out).toBe(startCommit ?? '');
      const gone = 'd'.repeat(40);
      await rejects(
        sandboxes.open({ ...asked, runId: 'run-gone', startCommit: gone }),
        new RegExp(`the commit ${gone} the run started at is gone`, 'u'),
      );
      expect(await sandboxes.headOf(root)).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = before;
    }
  });

  test('a run keeps the checkout it was first opened from, whoever asks, even made again', async () => {
    const { root, work } = repository();
    const before = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const place = join(root, 'elsewhere', 'linked');
      mkdirSync(join(root, 'elsewhere'));
      git(work, ['worktree', 'add', '-q', '-b', 'linked', place]);
      const linked = realpathSync(place);
      const sandboxes = createRunSandboxes();
      const first = { runId: 'run-from', root: linked, kind: 'worktree' } as const;
      const opened = await sandboxes.open(first);
      const noted = () => {
        const own = git(opened.directory, ['rev-parse', '--absolute-git-dir']).out;
        return readFileSync(join(own, 'puni-opened-from'), 'utf8');
      };

      expect(opened).toMatchObject({ openedFrom: linked });
      expect(await sandboxes.open({ ...first, root: opened.directory })).toEqual(opened);
      const asked = await sandboxes.open({ ...first, root: work });
      expect(asked).toEqual({ ...opened, askedFrom: realpathSync(work) });
      expect(noted()).toBe(`${linked}\n`);

      rmSync(opened.directory, { recursive: true, force: true });
      expect(await sandboxes.open({ ...first, root: work, opened })).toEqual(asked);
      expect(noted()).toBe(`${linked}\n`);

      rmSync(opened.directory, { recursive: true, force: true });
      git(work, ['worktree', 'remove', '--force', linked]);
      expect(await sandboxes.open({ ...first, root: work, opened })).toEqual(asked);
      expect(noted()).toBe(`${linked}\n`);
    } finally {
      if (before === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = before;
    }
  });

  test('a run in its workspace stays in the one it was first opened in, refused when that is gone', async () => {
    const { root, work } = repository();
    const sandboxes = createRunSandboxes();
    const opened = { directory: work };
    const ask = { runId: 'r', root, kind: 'workspace', opened } as const;

    expect(await sandboxes.open(ask)).toEqual({
      kind: 'workspace',
      directory: work,
      askedFrom: root,
      environment: {},
    });
    rmSync(work, { recursive: true });
    await rejects(sandboxes.open(ask), /the workspace .*work it was opened in is gone/u);
  });

  test('a worktree runs the repository own hooks, guards pushes, and sees only its own pushes', async () => {
    const { root, work, log } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    const sandboxes = createRunSandboxes();

    const sandbox = await sandboxes.open({ runId: 'run-1', root: work, kind: 'worktree' });
    const again = await sandboxes.open({ runId: 'run-1', root: work, kind: 'worktree' });
    const head = git(work, ['rev-parse', 'HEAD']).out;

    expect(again).toEqual(sandbox);
    expect(sandbox).toMatchObject({
      kind: 'worktree',
      branch: 'puni/runs/run-1',
      baseCommit: head,
    });
    expect(sandbox.directory).toBe(join(root, 'state', 'worktrees', 'run-1'));
    expect(existsSync(join(sandbox.directory, 'a.txt'))).toBe(true);
    if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
    else process.env['PUNI_STATE_HOME'] = previous;

    writeFileSync(join(sandbox.directory, 'b.txt'), 'b\n');
    git(sandbox.directory, ['add', 'b.txt'], sandbox.environment);
    expect(git(sandbox.directory, ['commit', '-q', '-m', 'second'], sandbox.environment).code).toBe(
      0,
    );
    expect(readFileSync(log, 'utf8')).toBe('ran\n');

    const before = await sandboxes.remoteTips(sandbox.directory);
    const refused = git(sandbox.directory, ['push', '-q', 'origin', 'puni/runs/run-1'], {
      ...sandbox.environment,
      PUNI_PUSH: 'forbidden',
    });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('puni: this round may not push');
    expect(await sandboxes.pushesSince(sandbox.directory, before)).toEqual([]);

    writeFileSync(join(work, 'c.txt'), 'c\n');
    git(work, ['add', 'c.txt']);
    git(work, ['commit', '-q', '-m', 'elsewhere']);
    git(work, ['push', '-q', 'origin', 'main']);
    expect(await sandboxes.pushesSince(sandbox.directory, before)).toEqual([]);

    const beforeTag = await sandboxes.remoteTips(sandbox.directory);
    git(work, ['tag', 'v1', head]);
    git(work, ['push', '-q', 'origin', 'v1']);
    expect(await sandboxes.pushesSince(sandbox.directory, beforeTag)).toEqual([]);

    const fromHere = await sandboxes.remoteTips(sandbox.directory);
    expect(
      git(sandbox.directory, ['push', '-q', 'origin', 'puni/runs/run-1'], sandbox.environment).code,
    ).toBe(0);
    expect(await sandboxes.pushesSince(sandbox.directory, fromHere)).toEqual([
      {
        remote: 'origin',
        ref: 'refs/heads/puni/runs/run-1',
        to: git(sandbox.directory, ['rev-parse', 'HEAD']).out,
      },
    ]);
  });

  test("a worktree runs the hooks core.hooksPath names, absolute or relative, by git's rules", async () => {
    const previous = process.env['PUNI_STATE_HOME'];
    try {
      for (const where of ['absolute', 'relative'] as const) {
        const { root, work } = repository();
        process.env['PUNI_STATE_HOME'] = join(root, 'state');
        const hooks = where === 'absolute' ? join(root, "it's hooks") : join(work, "it's hooks");
        mkdirSync(hooks);
        const log = join(root, 'configured.log');
        writeFileSync(
          join(hooks, 'pre-commit'),
          `#!/bin/sh\necho ran >> "$(dirname "$0")/../configured.log"\n`,
        );
        chmodSync(join(hooks, 'pre-commit'), 0o755);
        git(work, ['config', 'core.hooksPath', where === 'absolute' ? hooks : "it's hooks"]);
        const sandbox = await createRunSandboxes().open({
          runId: `run-${where}`,
          root: work,
          kind: 'worktree',
        });

        const committed = git(
          sandbox.directory,
          ['commit', '-q', '--allow-empty', '-m', 'hooked'],
          sandbox.environment,
        );

        expect(committed.code).toBe(0);
        const ran = where === 'absolute' ? log : join(work, 'configured.log');
        expect(existsSync(ran) ? readFileSync(ran, 'utf8') : 'not run').toBe('ran\n');
      }
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('an agent that may not push gets no credential or path to push with, and keeps its hooks', async () => {
    const { root, work, remote, log } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandbox = await createRunSandboxes().open({
        runId: 'run-unpushed',
        root: work,
        kind: 'worktree',
      });
      const host = { PATH: process.env['PATH'] ?? '', HOME: root, SSH_AUTH_SOCK: '/agent.sock' };
      const agentOf = (push: string) =>
        agentEnvironment(host, { workspace: { ...sandbox.environment, PUNI_PUSH: push } });
      const forbidden = agentOf('forbidden');
      const asAgent = (args: readonly string[]) => {
        const run = Bun.spawnSync(['git', '-C', sandbox.directory, ...args], {
          env: {
            ...forbidden,
            GIT_AUTHOR_NAME: 'a',
            GIT_AUTHOR_EMAIL: 'a@example.invalid',
            GIT_COMMITTER_NAME: 'a',
            GIT_COMMITTER_EMAIL: 'a@example.invalid',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        });
        return { code: run.exitCode, out: run.stdout.toString().trim() };
      };

      expect(asAgent(['commit', '-q', '--allow-empty', '-m', 'mine']).code).toBe(0);
      expect(readFileSync(log, 'utf8')).toBe('ran\n');
      expect(asAgent(['push', '-q', '--no-verify', 'origin', 'HEAD:refs/heads/a']).code).not.toBe(
        0,
      );
      expect(asAgent(['push', '-q', '--no-verify', remote, 'HEAD:refs/heads/b']).code).not.toBe(0);
      expect(asAgent(['remote', 'add', 'other', remote]).code).toBe(0);
      expect(asAgent(['push', '-q', '--no-verify', 'other', 'HEAD:refs/heads/c']).code).not.toBe(0);
      expect(git(root, ['--git-dir', remote, 'for-each-ref', '--format=%(refname)']).out).toBe(
        'refs/heads/main',
      );
      expect(asAgent(['config', '--get-all', 'credential.helper']).out).toBe('');
      expect(forbidden['SSH_AUTH_SOCK']).toBeUndefined();
      expect(agentOf('allowed')).toMatchObject({
        SSH_AUTH_SOCK: '/agent.sock',
        GIT_CONFIG_COUNT: '1',
      });
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('sees every ref pushed to a remote added during the round', async () => {
    const { root, work } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandboxes = createRunSandboxes();
      const sandbox = await sandboxes.open({ runId: 'run-added', root: work, kind: 'worktree' });
      const before = await sandboxes.remoteTips(sandbox.directory);
      const other = join(root, 'other.git');
      git(root, ['init', '-q', '--bare', other]);
      git(sandbox.directory, ['commit', '-q', '--allow-empty', '-m', 'mine'], sandbox.environment);
      git(sandbox.directory, ['remote', 'add', 'other', other]);
      git(sandbox.directory, [
        'push',
        '-q',
        'other',
        'HEAD:refs/heads/away',
        'origin/main:refs/heads/old',
      ]);

      expect(await sandboxes.pushesSince(sandbox.directory, before)).toEqual([
        {
          remote: 'other',
          ref: 'refs/heads/away',
          to: git(sandbox.directory, ['rev-parse', 'HEAD']).out,
        },
        { remote: 'other', ref: 'refs/heads/old', to: git(work, ['rev-parse', 'main']).out },
      ]);
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('sees a deleted ref, a push its HEAD was reset from, a changed URL and a remote it can no longer read', async () => {
    const { root, work, remote } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandboxes = createRunSandboxes();
      const sandbox = await sandboxes.open({ runId: 'run-routes', root: work, kind: 'worktree' });
      const { directory, environment } = sandbox;
      const base = git(directory, ['rev-parse', 'HEAD']).out;
      git(work, ['push', '-q', 'origin', 'main:refs/heads/old']);

      const beforeDelete = await sandboxes.remoteTips(directory);
      git(directory, ['push', '-q', 'origin', ':refs/heads/old'], environment);
      expect(await sandboxes.pushesSince(directory, beforeDelete)).toEqual([
        { remote: 'origin', ref: 'refs/heads/old', from: base, to: '0'.repeat(40) },
      ]);

      const beforeReset = await sandboxes.remoteTips(directory);
      git(directory, ['commit', '-q', '--allow-empty', '-m', 'mine'], environment);
      const mine = git(directory, ['rev-parse', 'HEAD']).out;
      git(directory, ['push', '-q', 'origin', 'HEAD:refs/heads/away'], environment);
      git(directory, ['reset', '-q', '--hard', base], environment);
      expect(await sandboxes.pushesSince(directory, beforeReset)).toEqual([
        { remote: 'origin', ref: 'refs/heads/away', to: mine },
      ]);

      const beforeUrl = await sandboxes.remoteTips(directory);
      const elsewhere = join(root, 'elsewhere.git');
      git(root, ['init', '-q', '--bare', elsewhere]);
      git(directory, ['remote', 'set-url', 'origin', elsewhere]);
      git(directory, ['push', '-q', 'origin', `${base}:refs/heads/copy`], environment);
      expect(await sandboxes.pushesSince(directory, beforeUrl)).toContainEqual({
        remote: 'origin',
        ref: '(the URL it pushes to changed during the round)',
        to: '',
      });
      git(directory, ['remote', 'set-url', 'origin', remote]);

      const beforeGone = await sandboxes.remoteTips(directory);
      renameSync(remote, `${remote}.moved`);
      expect(await sandboxes.pushesSince(directory, beforeGone)).toEqual([
        { remote: 'origin', ref: '(it could not be read after the round)', to: '' },
      ]);
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('opens from a linked worktree whose relative core.hooksPath names no directory there', async () => {
    const { root, work } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      git(work, ['config', 'core.hooksPath', '.git/hooks']);
      const linked = join(root, 'linked');
      git(work, ['worktree', 'add', '-q', '-b', 'linked', linked]);

      const sandbox = await createRunSandboxes().open({
        runId: 'run-linked-hooks',
        root: linked,
        kind: 'worktree',
      });

      expect(
        git(sandbox.directory, ['commit', '-q', '--allow-empty', '-m', 'x'], sandbox.environment)
          .code,
      ).toBe(0);
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('opened twice at once, answers the same worktree to both', async () => {
    const { root, work } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandboxes = createRunSandboxes();
      const ask = { runId: 'run-twice', root: work, kind: 'worktree' } as const;

      const [first, second] = await Promise.all([sandboxes.open(ask), sandboxes.open(ask)]);

      expect(second).toEqual(first);
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('reads a slow remote without holding the event loop', async () => {
    const { root, work } = repository();
    const slow = join(root, 'slow.sh');
    writeFileSync(slow, '#!/bin/sh\nsleep 0.5\nexit 1\n');
    chmodSync(slow, 0o755);
    git(work, ['config', 'protocol.ext.allow', 'always']);
    git(work, ['remote', 'add', 'slow', `ext::${slow}`]);

    expect(await ticksDuring(() => createRunSandboxes().remoteTips(work))).toBeGreaterThan(10);
  });

  test('reads the remotes of its own directory, though a hook set GIT_DIR to another repository', async () => {
    const { root, work } = repository();
    const other = join(root, 'other');
    git(root, ['init', '-q', other]);
    const main = git(work, ['rev-parse', 'main']).out;
    process.env['GIT_DIR'] = join(other, '.git');
    try {
      const tips = await createRunSandboxes().remoteTips(work);
      expect(tips['origin']?.tips).toEqual({ 'refs/heads/main': main });
    } finally {
      delete process.env['GIT_DIR'];
    }
  });

  test('closing a run removes its worktree and its branch, and closing it again does nothing', async () => {
    const { root, work } = repository();
    const before = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandboxes = createRunSandboxes();
      const sandbox = await sandboxes.open({ runId: 'run-closed', root: work, kind: 'worktree' });
      writeFileSync(join(sandbox.directory, 'b.txt'), 'b\n');
      git(sandbox.directory, ['add', 'b.txt']);
      git(sandbox.directory, ['commit', '-q', '--no-verify', '-m', 'work of the run']);

      await sandboxes.close({ runId: 'run-closed', root: work });
      await sandboxes.close({ runId: 'run-closed', root: work });

      expect(existsSync(sandbox.directory)).toBe(false);
      expect(git(work, ['branch', '--list', 'puni/runs/run-closed']).out).toBe('');
      expect(git(work, ['worktree', 'list', '--porcelain']).out).not.toContain('run-closed');
    } finally {
      if (before === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = before;
    }
  });

  test('closing a run that ended done keeps its branch only while it holds work no other ref holds', async () => {
    const { root, work } = repository();
    const before = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    try {
      const sandboxes = createRunSandboxes();
      const kept = await sandboxes.open({ runId: 'run-kept', root: work, kind: 'worktree' });
      writeFileSync(join(kept.directory, 'b.txt'), 'b\n');
      git(kept.directory, ['add', 'b.txt']);
      git(kept.directory, ['commit', '-q', '--no-verify', '-m', 'work only the run holds']);
      const merged = await sandboxes.open({ runId: 'run-merged', root: work, kind: 'worktree' });
      writeFileSync(join(merged.directory, 'c.txt'), 'c\n');
      git(merged.directory, ['add', 'c.txt']);
      git(merged.directory, ['commit', '-q', '--no-verify', '-m', 'work merged elsewhere']);
      git(work, ['branch', 'delivered', 'puni/runs/run-merged']);

      await sandboxes.close({ runId: 'run-kept', root: work, keepWork: true });
      await sandboxes.close({ runId: 'run-merged', root: work, keepWork: true });

      expect([existsSync(kept.directory), existsSync(merged.directory)]).toEqual([false, false]);
      expect(git(work, ['branch', '--list', 'puni/runs/*']).out.trim()).toBe('puni/runs/run-kept');
    } finally {
      if (before === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = before;
    }
  });

  test('a run whose worktree is gone gets it back on its kept branch, its commits with it', async () => {
    const { root, work } = repository();
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(root, 'state');
    const sandboxes = createRunSandboxes();
    const first = await sandboxes.open({ runId: 'run-2', root: work, kind: 'worktree' });
    writeFileSync(join(first.directory, 'b.txt'), 'b\n');
    git(first.directory, ['add', 'b.txt'], first.environment);
    git(first.directory, ['commit', '-q', '-m', 'kept'], first.environment);
    rmSync(first.directory, { recursive: true, force: true });

    const again = await sandboxes.open({ runId: 'run-2', root: work, kind: 'worktree' });
    if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
    else process.env['PUNI_STATE_HOME'] = previous;

    expect(again).toEqual(first);
    expect(readFileSync(join(again.directory, 'b.txt'), 'utf8')).toBe('b\n');
  });

  test('a workspace sandbox is the workspace; a directory outside git has no worktree', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'puni-sandbox-'));
    directories.push(outside);
    const sandboxes = createRunSandboxes();

    expect(await sandboxes.open({ runId: 'r', root: outside, kind: 'workspace' })).toEqual({
      kind: 'workspace',
      directory: outside,
      environment: {},
    });
    const refused = await sandboxes.open({ runId: 'r', root: outside, kind: 'worktree' }).then(
      () => '',
      (caught: unknown) => (caught instanceof Error ? caught.message : ''),
    );
    expect(refused).toMatch(
      /is not a git repository, so a run cannot have a worktree of it; run it with --sandbox workspace/u,
    );
  });

  test('a login runs as many rounds at once as its limit, across holders, until they expire', async () => {
    const state = mkdtempSync(join(tmpdir(), 'puni-state-'));
    directories.push(state);
    const previous = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = state;
    try {
      const slots = createRoundSlots();

      expect(
        await slots.acquire('claude', { limit: 1, holder: 'a', now: 1_000, until: 2_000 }),
      ).toBe(true);
      expect(
        await slots.acquire('claude', { limit: 1, holder: 'b', now: 1_500, until: 2_500 }),
      ).toBe(false);
      expect(
        await slots.acquire('codex', { limit: 1, holder: 'b', now: 1_500, until: 2_500 }),
      ).toBe(true);
      expect(
        await slots.acquire('claude', { limit: 2, holder: 'b', now: 1_500, until: 2_500 }),
      ).toBe(true);
      expect(
        await slots.acquire('claude', { limit: 2, holder: 'c', now: 1_600, until: 2_600 }),
      ).toBe(false);
      expect(
        await slots.acquire('claude', { limit: 2, holder: 'c', now: 2_100, until: 3_000 }),
      ).toBe(true);
      await slots.release('claude', 'b');
      expect(
        await slots.acquire('claude', { limit: 2, holder: 'd', now: 2_200, until: 3_200 }),
      ).toBe(true);
      expect(await slots.renew('claude', { holder: 'd', until: 9_000 })).toBe(true);
      expect(
        await slots.acquire('claude', { limit: 1, holder: 'e', now: 5_000, until: 6_000 }),
      ).toBe(false);
      expect(await slots.renew('claude', { holder: 'b', until: 9_000 })).toBe(false);
      expect(hostStateDirectory(process.env)).toBe(state);
    } finally {
      if (previous === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = previous;
    }
  });

  test('stopping a process that is gone is no failure', async () => {
    const stopper = createProcessStopper();
    const child = Bun.spawn(['sleep', '30'], { detached: true });
    const identity = (await stopper.identify(child.pid)) ?? '';
    await stopper.stop(child.pid, identity);
    expect(await child.exited).not.toBe(0);
    await stopper.stop(child.pid, identity);
  });
});
