import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PuniProcessRunner, PuniWorkingTreeDigest } from '@puni-monorepo/shared-ports';
import { startGit } from './bun-git-run.repository';
import {
  PuniSnapshotMissing,
  PuniSnapshotRefExists,
  PuniSnapshotReplayDiffers,
  PuniToolFailed,
  PuniWorkingTreeMoved,
  PuniWorkingTreeUnfingerprintable,
} from './failures';

function hashFile(path: string, buffer: Buffer): string {
  const hash = createHash('sha256');
  const descriptor = openSync(path, 'r');
  try {
    for (let read = readSync(descriptor, buffer); read > 0; read = readSync(descriptor, buffer)) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest('hex');
}

// Fixed, so a snapshot commit differs from another only by its tree and its message.
const snapshotAuthor = {
  GIT_AUTHOR_NAME: 'puni',
  GIT_AUTHOR_EMAIL: 'snapshot@puni.invalid',
  GIT_AUTHOR_DATE: '1970-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'puni',
  GIT_COMMITTER_EMAIL: 'snapshot@puni.invalid',
  GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z',
};

export function createWorkingTreeDigest({
  processRunner,
}: {
  readonly processRunner: PuniProcessRunner;
}): PuniWorkingTreeDigest {
  function gitExit(root: string, args: readonly string[], env: Record<string, string> = {}) {
    const run = startGit(processRunner, root, args, env);
    if (run.kind === 'unstarted')
      throw new PuniToolFailed({
        details: { tool: 'git', reason: `git ${args[0] ?? ''}: ${run.reason}` },
      });
    return run;
  }

  function gitText(root: string, args: readonly string[], env: Record<string, string> = {}) {
    const run = gitExit(root, args, env);
    if (run.exitCode !== 0)
      throw new PuniToolFailed({
        details: { tool: 'git', reason: `git ${args[0] ?? ''}: ${run.stderr.trim()}` },
      });
    return run.stdout;
  }

  // The commit `ref` points at, or undefined where it is absent; refs are shared by every worktree.
  function pointedAt(root: string, ref: string): string | undefined {
    const run = gitExit(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref]);
    return run.exitCode === 0 ? run.stdout.trim() : undefined;
  }

  function keptTree(root: string, ref: string): string {
    const run = gitExit(root, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${ref}^{tree}`,
    ]);
    if (run.exitCode !== 0) throw new PuniSnapshotMissing({ details: { root, ref } });
    return run.stdout.trim();
  }

  function read(root: string, commit: string): string {
    const listed = gitText(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
    const paths = [...new Set(listed.split('\0').filter(Boolean))].sort();
    const directories = new Map<string, boolean>([['.', true]]);
    const buffer = Buffer.alloc(64 * 1024);
    const digest = createHash('sha256').update(commit);

    function isDirectory(path: string): boolean {
      const known = directories.get(path);
      if (known !== undefined) return known;
      const directory =
        isDirectory(dirname(path)) &&
        lstatSync(join(root, path), { throwIfNoEntry: false })?.isDirectory() === true;
      directories.set(path, directory);
      return directory;
    }

    for (const path of paths) {
      const absolute = join(root, path);
      const info = isDirectory(dirname(path))
        ? lstatSync(absolute, { throwIfNoEntry: false })
        : undefined;
      if (info === undefined) {
        digest.update(JSON.stringify([path, 'absent']));
      } else if (info.isSymbolicLink()) {
        const target = readlinkSync(absolute, { encoding: 'buffer' });
        digest.update(
          JSON.stringify([path, info.mode, createHash('sha256').update(target).digest('hex')]),
        );
      } else if (info.isFile()) {
        digest.update(JSON.stringify([path, info.mode, hashFile(absolute, buffer)]));
      } else if (info.isDirectory() && paths.some((child) => child.startsWith(`${path}/`))) {
        digest.update(JSON.stringify([path, info.mode, 'directory']));
      } else {
        throw new PuniWorkingTreeUnfingerprintable({ details: { path } });
      }
    }
    return digest.digest('hex');
  }

  return {
    read,

    capture(root, commit, { runId, nonce }) {
      const digest = read(root, commit);
      const scratch = mkdtempSync(join(tmpdir(), 'puni-snapshot-'));
      let tree: string;
      try {
        // An index read from the commit, not a copy of root's, so an edit that root's index marks
        // assume-unchanged or skip-worktree is captured; a new file staged though ignored is not.
        const index = { GIT_INDEX_FILE: join(scratch, 'index') };
        gitText(root, ['read-tree', commit], index);
        gitText(root, ['add', '--all'], index);
        tree = gitText(root, ['write-tree'], index).trim();
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
      if (read(root, commit) !== digest) {
        throw new PuniWorkingTreeMoved({ details: { root } });
      }
      const message = `puni review snapshot\n\nRun: ${runId}\nNonce: ${nonce}\n`;
      const snapshotCommit = gitText(
        root,
        ['commit-tree', '--no-gpg-sign', tree, '-p', commit, '-m', message],
        snapshotAuthor,
      ).trim();
      return { digest, snapshotCommit };
    },

    publish(root, ref, snapshotCommit) {
      const absent = '0'.repeat(snapshotCommit.length);
      const run = gitExit(root, ['update-ref', ref, snapshotCommit, absent]);
      if (run.exitCode === 0) return;
      if (pointedAt(root, ref) !== undefined) {
        throw new PuniSnapshotRefExists({ details: { root, ref } });
      }
      throw new PuniToolFailed({
        details: { tool: 'git', reason: `git update-ref: ${run.stderr.trim()}` },
      });
    },

    replay(directory, commit, { ref, digest }) {
      gitText(directory, ['read-tree', '--reset', '-u', keptTree(directory, ref)]);
      const replayed = read(directory, commit);
      if (replayed !== digest) {
        throw new PuniSnapshotReplayDiffers({ details: { digest, replayed } });
      }
    },

    holds(root, ref, path) {
      return gitExit(root, ['cat-file', '-e', `${keptTree(root, ref)}:${path}`]).exitCode === 0;
    },

    release(root, ref, snapshotCommit) {
      if (pointedAt(root, ref) !== snapshotCommit) return;
      const run = gitExit(root, ['update-ref', '-d', ref, snapshotCommit]);
      if (run.exitCode !== 0 && pointedAt(root, ref) === snapshotCommit) {
        throw new PuniToolFailed({
          details: { tool: 'git', reason: `git update-ref -d: ${run.stderr.trim()}` },
        });
      }
    },
  };
}
