import { rejects } from 'node:assert/strict';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuildGit } from './build-git.repository';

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
  return run.stdout.toString().trim();
}

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'puni-build-git-'));
  for (const [name, value] of Object.entries(identity)) process.env[name] = value;
});
afterEach(() => {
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
    await buildGit.commit(work, ['b.md'], 'status move');
    await buildGit.push(work);
    expect(git(join(scratch, 'remote.git'), ['rev-parse', 'main'])).toBe(
      git(work, ['rev-parse', 'HEAD']),
    );
    writeFileSync(join(work, 'unrelated.md'), 'not reviewed\n');
    git(work, ['add', 'unrelated.md']);
    git(work, ['commit', '-q', '-m', 'unrelated local work']);
    writeFileSync(join(work, 'c.md'), 'c\n');
    await buildGit.commit(work, ['c.md'], 'another status move');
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
    } finally {
      delete process.env['PUNI_HOST_SECRET'];
    }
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
