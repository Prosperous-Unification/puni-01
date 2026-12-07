import type { PuniFailure } from '@puni-monorepo/shared-failures';
import type {
  PuniGit,
  PuniGitAddedLine,
  PuniGitBranches,
  PuniGitChangeResult,
  PuniGitCommit,
  PuniGitCommitPaths,
  PuniGitCommitsResult,
  PuniGitIndexEntriesResult,
  PuniGitIndexEntry,
  PuniGitListing,
  PuniGitMerge,
  PuniGitMergesResult,
  PuniGitText,
  PuniGitWorktree,
  PuniGitWorktreesResult,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { createGitPublishing } from './bun-git-publishing.repository';
import { type PuniGitRunResult, readRun, startGit } from './bun-git-run.repository';

/** The escapes git writes inside a quoted path, by the letter after the backslash. */
const pathEscapes: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/**
 * A path as a diff header prints it: bare, or quoted with C escapes and octal bytes when it holds
 * a character git quotes; `undefined` for a quoted path git would not write.
 */
function unquotePath(printed: string): string | undefined {
  if (!printed.startsWith('"')) return printed;
  if (printed.length < 2 || !printed.endsWith('"')) return undefined;
  const bytes: number[] = [];
  const body = printed.slice(1, -1);
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] ?? '';
    if (char !== '\\') {
      bytes.push(...new TextEncoder().encode(char));
      continue;
    }
    const octal = /^[0-7]{3}/u.exec(body.slice(index + 1))?.[0];
    const escaped = pathEscapes[body[index + 1] ?? ''];
    if (octal !== undefined) {
      bytes.push(parseInt(octal, 8));
      index += 3;
    } else if (escaped !== undefined) {
      bytes.push(escaped);
      index += 1;
    } else {
      return undefined;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/**
 * The lines a zero-context patch adds, each with its path and its line number in the new file;
 * a patch git would not print is the line it cannot read.
 */
function readAddedLines(
  patch: string,
): readonly PuniGitAddedLine[] | { readonly unreadable: string } {
  const addedLines: PuniGitAddedLine[] = [];
  let path: string | undefined;
  let removedLinesLeft = 0;
  let addedLinesLeft = 0;
  let nextLineNumber = 0;
  for (const line of patch.split('\n')) {
    if (removedLinesLeft > 0 || addedLinesLeft > 0) {
      const mark = line[0];
      if (mark === '\\') continue;
      if (mark === '-' && removedLinesLeft > 0) {
        removedLinesLeft -= 1;
        continue;
      }
      if (mark !== '+' || addedLinesLeft === 0 || path === undefined) return { unreadable: line };
      addedLines.push({ path, line: nextLineNumber, text: line.slice(1) });
      addedLinesLeft -= 1;
      nextLineNumber += 1;
      continue;
    }
    if (line.startsWith('+++ ')) {
      // Git ends a header path holding a space with a tab; a tab in a path is quoted.
      const printed = line.slice('+++ '.length).replace(/\t$/u, '');
      const target = printed === '/dev/null' ? '' : unquotePath(printed);
      if (target === undefined) return { unreadable: line };
      path = target.startsWith('b/') ? target.slice(2) : undefined;
      continue;
    }
    if (line.startsWith('@@ ')) {
      const counts = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
      if (counts === null) return { unreadable: line };
      removedLinesLeft = Number(counts[1] ?? '1');
      nextLineNumber = Number(counts[2]);
      addedLinesLeft = Number(counts[3] ?? '1');
    }
  }
  if (removedLinesLeft > 0 || addedLinesLeft > 0) {
    return { unreadable: 'the patch ends inside a hunk' };
  }
  return addedLines;
}

/** The kind of index entry each mode git writes names. */
const indexModes: Readonly<Record<string, PuniGitIndexEntry['kind']>> = {
  '100644': 'file',
  '100755': 'file',
  '120000': 'symlink',
  '160000': 'gitlink',
};

/**
 * The {@link PuniGit} of this machine, run in the root through `processRunner`. A git that cannot
 * start is `git could not run: <reason>`; a non-zero exit is
 * `git <command> exited <code>: <first stderr line>`. Visible files are
 * `git ls-files -z --cached --others --exclude-standard`, refused while
 * `git ls-files --unmerged` lists anything; index entries are `git ls-files -z --stage`, refused
 * the same way, a symlink's target read with `git cat-file blob <object>`; staged files are
 * `git diff --cached --raw -z --diff-filter=ACMR` but for gitlinks, read with
 * `git cat-file blob :<path>`; the
 * `HEAD` commit is `git rev-parse --short --verify HEAD`. Worktrees are
 * `git worktree list --porcelain -z`; branches `git for-each-ref` over `refs/heads/<prefix>`,
 * `--no-merged=HEAD` for unmerged ones; changed files `git status --porcelain -z
 * --untracked-files=all`; merges `git log --merges [--first-parent] --format=%H%x1f%ct%x1f%s`
 * with the revisions after `--end-of-options`, the time the committer time; the changes are `git worktree add -b`, `git worktree remove [--force]`
 * and `git branch -d` or `-D`. A commit range is checked end by end with
 * `git rev-parse --verify --quiet <rev>^{commit}`, whose exit 1 is an unknown revision, then listed
 * by full and short hash with `git rev-list --reverse --format='%H %h'`; git is asked only by full
 * hash after that, so no ref named like a short hash can stand in for a commit. A commit's message
 * is what `git cat-file commit` holds after its header; its added lines are
 * `git diff-tree -p -U0 --root --text --diff-merges=first-parent --no-renames`, with fixed `a/` and
 * `b/` prefixes, no external diff or text conversion, no global attributes file and the empty tree
 * as the attribute source, so no `.gitattributes`, in any commit, can mark a path binary or
 * otherwise change what is printed. Every revision follows `--end-of-options`, so none is read as
 * an option. A run is {@link startGit}'s; the two that read what is staged keep `GIT_INDEX_FILE`, which
 * names the index a hook must judge. Reading, making and pushing commits is {@link createGitPublishing}'s.
 */
export function createBunGit({ processRunner }: { processRunner: PuniProcessRunner }): PuniGit {
  const runWith = (
    root: string,
    globals: readonly string[],
    args: readonly string[],
  ): PuniGitRunResult => readRun(args, startGit(processRunner, root, [...globals, ...args]));
  const run = (root: string, args: readonly string[]): PuniGitRunResult => runWith(root, [], args);
  /** `run` over the index of the commit being made, which git names to its hooks, if one is. */
  const runStaged = (root: string, args: readonly string[]): PuniGitRunResult => {
    const index = process.env['GIT_INDEX_FILE'];
    const env = index === undefined ? {} : { GIT_INDEX_FILE: index };
    return readRun(args, startGit(processRunner, root, args, env));
  };
  const split = (stdout: string): string[] => stdout.split('\0').filter((path) => path !== '');
  const change = (root: string, args: readonly string[]): PuniGitChangeResult => {
    const outcome = run(root, args);
    return 'failure' in outcome ? outcome : { changed: true };
  };
  /** Why the index at `root` cannot be listed: it holds unmerged entries, or git failed. */
  const refuseUnmerged = (root: string): PuniFailure | undefined => {
    const unmerged = run(root, ['ls-files', '-z', '--unmerged']);
    if ('failure' in unmerged) return unmerged;
    const conflicted = [...new Set(split(unmerged.stdout).map((line) => line.split('\t')[1]))];
    return conflicted.length > 0
      ? { failure: `the git index has unmerged entries: ${conflicted.join(', ')}` }
      : undefined;
  };
  return {
    ...createGitPublishing({ processRunner }),
    listVisibleFiles(root): PuniGitListing {
      const refused = refuseUnmerged(root);
      if (refused !== undefined) return refused;
      const visible = run(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
      return 'failure' in visible ? visible : { files: split(visible.stdout) };
    },
    listIndexEntries(root): PuniGitIndexEntriesResult {
      const refused = refuseUnmerged(root);
      if (refused !== undefined) return refused;
      const listed = run(root, ['ls-files', '-z', '--stage']);
      if ('failure' in listed) return listed;
      const entries: PuniGitIndexEntry[] = [];
      for (const line of split(listed.stdout)) {
        const [header = '', path = ''] = line.split('\t');
        const [mode = '', object = ''] = header.split(' ');
        const kind = indexModes[mode];
        if (kind === undefined) return { failure: `the git index holds ${path} in mode ${mode}` };
        if (kind !== 'symlink') {
          entries.push({ path, kind });
          continue;
        }
        const target = run(root, ['cat-file', 'blob', object]);
        if ('failure' in target) return target;
        entries.push({ path, kind, target: target.stdout });
      }
      return { entries };
    },
    listStagedFiles(root): PuniGitListing {
      const staged = runStaged(root, ['diff', '--cached', '--raw', '-z', '--diff-filter=ACMR']);
      if ('failure' in staged) return staged;
      const fields = split(staged.stdout);
      const files: string[] = [];
      for (let index = 0; index < fields.length; index += 1) {
        const newMode = (fields[index] ?? '').split(' ')[1];
        const copiedOrRenamed = /^[CR]/u.test((fields[index] ?? '').split(' ')[4] ?? '');
        if (copiedOrRenamed) index += 1;
        index += 1;
        if (newMode !== '160000') files.push(fields[index] ?? '');
      }
      return { files };
    },
    readStagedText(root, path): PuniGitText {
      const blob = runStaged(root, ['cat-file', 'blob', `:${path}`]);
      return 'failure' in blob ? blob : { text: blob.stdout };
    },
    readFullHead(root): PuniGitText {
      const head = run(root, ['rev-parse', '--verify', 'HEAD']);
      if ('failure' in head) return head;
      const text = head.stdout.trim();
      return /^[0-9a-f]{40,64}$/u.test(text)
        ? { text }
        : { failure: 'git rev-parse gave no full hash of a commit' };
    },
    listCommittedFiles(root, commit) {
      const listed = run(root, ['ls-tree', '-r', '-z', '--full-tree', commit]);
      if ('failure' in listed) return listed;
      const entries = split(listed.stdout).filter((entry) => entry.startsWith('100'));
      return { files: entries.map((entry) => entry.slice(entry.indexOf('\t') + 1)) };
    },
    findCommittedBlob(root, commit, path) {
      const listed = run(root, ['ls-tree', '-z', '--full-tree', commit, '--', path]);
      if ('failure' in listed) return listed;
      const blob = /^100\d{3} blob ([0-9a-f]+)\t/u.exec(listed.stdout)?.[1];
      return blob === undefined ? { absent: true } : { blob };
    },
    readRemoteUrls(root, remote) {
      const read = run(root, ['config', '--get-all', '-z', `remote.${remote}.url`]);
      if ('failure' in read) return read;
      return { urls: split(read.stdout) };
    },
    readHeadCommit(root): PuniGitText {
      const head = run(root, ['rev-parse', '--short', '--verify', 'HEAD']);
      return 'failure' in head ? head : { text: head.stdout.trim() };
    },
    listWorktrees(root): PuniGitWorktreesResult {
      const listed = run(root, ['worktree', 'list', '--porcelain', '-z']);
      if ('failure' in listed) return listed;
      const worktrees: PuniGitWorktree[] = [];
      for (const field of split(listed.stdout)) {
        if (field.startsWith('worktree '))
          worktrees.push({ path: field.slice('worktree '.length) });
        const last = worktrees.at(-1);
        if (field.startsWith('branch refs/heads/') && last !== undefined) {
          worktrees[worktrees.length - 1] = {
            ...last,
            branch: field.slice('branch refs/heads/'.length),
          };
        }
      }
      return { worktrees };
    },
    listBranches(root, prefix, filter): PuniGitBranches {
      const listed = run(root, [
        'for-each-ref',
        '--format=%(refname:lstrip=2)',
        ...(filter === 'unmerged' ? ['--no-merged=HEAD'] : []),
        `refs/heads/${prefix}`,
      ]);
      if ('failure' in listed) return listed;
      return {
        branches: listed.stdout
          .split('\n')
          .filter((name) => name !== '')
          .sort(),
      };
    },
    listChangedFiles(root): PuniGitListing {
      const status = run(root, ['status', '--porcelain', '-z', '--untracked-files=all']);
      if ('failure' in status) return status;
      const files: string[] = [];
      const fields = split(status.stdout);
      for (let index = 0; index < fields.length; index += 1) {
        const field = fields[index] ?? '';
        files.push(field.slice(3));
        // A rename or copy is followed by the field of its original path.
        if (/^(?:[RC].|.[RC])/u.test(field)) index += 1;
      }
      return { files };
    },
    listMerges(root, revisions, ancestry): PuniGitMergesResult {
      const logged = run(root, [
        'log',
        '--merges',
        ...(ancestry === 'first-parent' ? ['--first-parent'] : []),
        '--format=%H%x1f%ct%x1f%s',
        '--end-of-options',
        revisions,
        '--',
      ]);
      if ('failure' in logged) return logged;
      const merges: PuniGitMerge[] = [];
      for (const line of logged.stdout.split('\n')) {
        if (line === '') continue;
        const [hash, seconds, subject, ...rest] = line.split('\x1f');
        if (
          hash === undefined ||
          seconds === undefined ||
          subject === undefined ||
          rest.length > 0 ||
          !/^[0-9]+$/u.test(seconds)
        ) {
          return { failure: `git log printed an unexpected line: ${JSON.stringify(line)}` };
        }
        merges.push({ hash, committedAt: new Date(Number(seconds) * 1000), subject });
      }
      return { merges };
    },
    listCommits(root, base, head): PuniGitCommitsResult {
      for (const revision of [base, head]) {
        const verify = [
          'rev-parse',
          '--verify',
          '--quiet',
          '--end-of-options',
          `${revision}^{commit}`,
        ];
        const outcome = startGit(processRunner, root, verify);
        if (outcome.kind === 'exited' && outcome.exitCode === 1) return { unknown: revision };
        const verified = readRun(verify, outcome);
        if ('failure' in verified) return verified;
      }
      const emptyTree = run(root, ['hash-object', '-t', 'tree', '/dev/null']);
      if ('failure' in emptyTree) return emptyTree;
      const listed = run(root, [
        'rev-list',
        '--reverse',
        '--no-commit-header',
        '--format=%H %h',
        '--end-of-options',
        `${base}..${head}`,
        '--',
      ]);
      if ('failure' in listed) return listed;
      const commits: PuniGitCommit[] = [];
      for (const line of listed.stdout.split('\n').filter((listedLine) => listedLine !== '')) {
        const [fullHash, shortHash, ...rest] = line.split(' ');
        if (fullHash === undefined || shortHash === undefined || rest.length > 0) {
          return { failure: `git rev-list printed an unexpected line: ${JSON.stringify(line)}` };
        }
        const raw = run(root, ['cat-file', 'commit', fullHash]);
        if ('failure' in raw) return raw;
        const bodyStart = raw.stdout.indexOf('\n\n');
        const message = bodyStart === -1 ? '' : raw.stdout.slice(bodyStart + 2);
        const patch = runWith(
          root,
          ['-c', 'core.attributesFile=/dev/null', `--attr-source=${emptyTree.stdout.trim()}`],
          [
            'diff-tree',
            '-p',
            '-U0',
            '-r',
            '--root',
            '--text',
            '--no-commit-id',
            '--diff-merges=first-parent',
            '--no-renames',
            '--no-ext-diff',
            '--no-textconv',
            '--no-color',
            '--src-prefix=a/',
            '--dst-prefix=b/',
            '--end-of-options',
            fullHash,
            '--',
          ],
        );
        if ('failure' in patch) return patch;
        const addedLines = readAddedLines(patch.stdout);
        if ('unreadable' in addedLines) {
          return {
            failure: `git diff-tree printed an unexpected line for ${fullHash}: ${JSON.stringify(addedLines.unreadable)}`,
          };
        }
        commits.push({ fullHash, shortHash, message, addedLines });
      }
      return { commits };
    },
    listCommitPaths(root, fullHash): PuniGitCommitPaths {
      const listed = run(root, [
        'rev-list',
        '--parents',
        '--max-count=1',
        '--end-of-options',
        fullHash,
        '--',
      ]);
      if ('failure' in listed) return listed;
      const [, ...parents] = listed.stdout.trim().split(' ');
      const changed = run(root, [
        'diff-tree',
        '--name-only',
        '-z',
        '-r',
        '--root',
        '--no-commit-id',
        '--diff-merges=first-parent',
        '--no-renames',
        '--end-of-options',
        fullHash,
        '--',
      ]);
      if ('failure' in changed) return changed;
      return { parents, paths: changed.stdout.split('\0').filter((path) => path !== '') };
    },
    addWorktree: (root, path, branch, from) =>
      change(root, ['worktree', 'add', '-q', '-b', branch, path, from]),
    removeWorktree: (root, path, force) =>
      change(root, ['worktree', 'remove', ...(force ? ['--force'] : []), path]),
    deleteBranch: (root, branch, force) => change(root, ['branch', force ? '-D' : '-d', branch]),
  };
}
