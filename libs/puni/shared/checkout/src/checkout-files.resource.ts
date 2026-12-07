import { join, posix } from 'node:path';
import { compareBytes } from './byte-order';
import type {
  PuniCheckoutFiles,
  PuniCheckoutFilesResource,
  PuniChangedFile,
  PuniCommitCheckout,
  PuniFileSystem,
  PuniGit,
  PuniGitIndexEntry,
  PuniGitListing,
  PuniNewCheckout,
  PuniNewCheckoutPlace,
} from './contract';
import {
  PuniCheckoutPathRefused,
  PuniCheckoutRootRefused,
  PuniCheckoutUnlistable,
  PuniCommitsUnlistable,
  PuniHeadCommitUnreadable,
  PuniRevisionUnknown,
  PuniStagedTextUnreadable,
} from './failures';
import { type PuniCheckScope, findOwner, ownsPath, type PuniRepositoryProject } from './ownership';
import { commitMessagePath, leavesRoot } from './paths';
import { recordDirectories, recordPlaces } from './record-directories';
import type { PuniRepositoryType } from './registry';
import { seedFiles } from './seed-files';
import { readOrRefuse } from './unreadable';

function refuse(path: string, reason: string): never {
  throw new PuniCheckoutPathRefused({ details: { path, reason } });
}

/** `path` normalised, refused when it is absolute or leaves the root. */
function normalise(path: string): string {
  const normal = posix.normalize(path);
  if (posix.isAbsolute(normal) || leavesRoot(normal)) {
    refuse(path, 'is not a path inside the checkout');
  }
  return normal;
}

/**
 * The files a system-state checkout writes: the registry and the entry files raising its `rules`
 * pin rewrites, `AGENTS.md` for its rules section and both for their document type.
 */
const pinnedFiles: readonly string[] = ['puni.json', 'AGENTS.md', 'README.md'];

/** The file a records checkout writes outside its kind directories: its `AGENTS.md`, for its type. */
const recordsEntry = 'AGENTS.md';

/** Where a checkout of each type writes, and how to say so. */
const writeAreas: Readonly<
  Record<PuniRepositoryType, { readonly description: string; holdsFile(normal: string): boolean }>
> = {
  'system-state': {
    description: `${pinnedFiles.slice(0, -1).join(', ')} or ${pinnedFiles.at(-1) ?? ''}`,
    holdsFile: (normal) => pinnedFiles.includes(normal),
  },
  'system-records': {
    description: `${recordsEntry} or directly inside a kind directory or that of one of its statuses (${Object.values(recordDirectories).join(', ')})`,
    holdsFile: (normal) => normal === recordsEntry || recordPlaces.includes(posix.dirname(normal)),
  },
};

/**
 * `path` normalised, refused unless a `type` checkout writes it: a system-state checkout writes
 * only the {@link pinnedFiles}; a records checkout writes only its {@link recordsEntry} and
 * record files, directly inside a directory of records.
 */
function normaliseWritten(path: string, type: PuniRepositoryType): string {
  const normal = normalise(path);
  const area = writeAreas[type];
  if (!area.holdsFile(normal)) {
    refuse(path, `is not ${area.description}, the only place a ${type} checkout writes`);
  }
  return normal;
}

/** Makes each missing parent of a new file, checking directory types without following links. */
function ensureCreateParents(fileSystem: PuniFileSystem, root: string, path: string): void {
  const parents = ['.'];
  const directory = posix.dirname(path);
  if (directory !== '.') {
    for (const segment of directory.split('/')) {
      parents.push(posix.join(parents.at(-1) ?? '.', segment));
    }
  }
  for (const parent of parents) {
    const absolute = join(root, parent);
    const kind = fileSystem.stat(absolute, 'no-follow');
    if (kind === 'directory') continue;
    if (kind !== 'absent') refuse(path, `${parent} is a ${kind}; expected a directory`);
    fileSystem.makeDirectory(absolute);
    if (fileSystem.stat(absolute, 'no-follow') !== 'directory') {
      refuse(path, `${parent} did not become a directory`);
    }
  }
  for (const parent of parents) {
    const kind = fileSystem.stat(join(root, parent), 'no-follow');
    if (kind !== 'directory') refuse(path, `${parent} is ${kind}; expected a directory`);
  }
}

/** The files of `listing`, sorted by their bytes; a failure is the one defect of every listing. */
function requireListed(listing: PuniGitListing): string[] {
  if ('failure' in listing) {
    throw new PuniCheckoutUnlistable({
      details: { rule: 'repository.git', path: '.', reason: listing.failure },
    });
  }
  return [...listing.files].sort(compareBytes);
}

/**
 * Asks git for the index entries of `root` once, on the first call, and answers every later call
 * the same; a failure is the one defect of every listing.
 */
function listIndexOnce(git: PuniGit, root: string): () => readonly PuniGitIndexEntry[] {
  let listed: readonly PuniGitIndexEntry[] | undefined;
  return () => {
    if (listed !== undefined) return listed;
    const entries = git.listIndexEntries(root);
    if ('failure' in entries) {
      throw new PuniCheckoutUnlistable({
        details: { rule: 'repository.git', path: '.', reason: entries.failure },
      });
    }
    listed = [...entries.entries].sort((left, right) => compareBytes(left.path, right.path));
    return listed;
  };
}

/** Asks `list` once, on the first call, and answers every later call the same. */
function listOnce(list: () => PuniGitListing): () => string[] {
  let listed: string[] | undefined;
  return () => (listed ??= requireListed(list()));
}

function openCheckout(
  root: string,
  type: PuniRepositoryType,
  fileSystem: PuniFileSystem,
  git: PuniGit,
): PuniCheckoutFiles {
  const listGit = listOnce(() => git.listVisibleFiles(root));
  const listIndex = listIndexOnce(git, root);
  // The owner of each path, found once for each list of projects a scope names.
  const owners = new WeakMap<readonly PuniRepositoryProject[], Map<string, string | undefined>>();
  const owns = (scope: PuniCheckScope, path: string): boolean => {
    if (scope.kind === 'repository') return true;
    let known = owners.get(scope.projects);
    if (known === undefined) {
      known = new Map();
      owners.set(scope.projects, known);
    }
    if (!known.has(path)) known.set(path, findOwner(scope.projects, path));
    return known.get(path) === scope.project.directory;
  };
  const absolute = (path: string): string => join(root, normalise(path));
  const describe: PuniCheckoutFiles['describe'] = (path) =>
    fileSystem.stat(absolute(path), 'no-follow');
  return {
    root,
    readText(path) {
      const file = absolute(path);
      return readOrRefuse(path, () => fileSystem.readText(file));
    },
    describe,
    exists: (path) => fileSystem.exists(absolute(path)),
    isShown: (path) => isShownIn(listGit(), path, (shown) => describe(shown) === 'file'),
    readLinkTarget: (path) => fileSystem.readLink(absolute(path)),
    listVisible: (scope) =>
      listGit().filter((path) => owns(scope, path) && describe(path) === 'file'),
    listVisibleEntries: () =>
      listGit().flatMap((path) => {
        const kind = describe(path);
        return kind === 'absent' ? [] : [{ path, kind }];
      }),
    listIndexEntries: (scope) => listIndex().filter(({ path }) => owns(scope, path)),
    readHeadCommit() {
      const head = git.readHeadCommit(root);
      if ('failure' in head) {
        throw new PuniHeadCommitUnreadable({
          details: { rule: 'repository.git', path: '.', root, reason: head.failure },
        });
      }
      return head.text;
    },
    write(path, text) {
      const normal = normaliseWritten(path, type);
      fileSystem.makeDirectory(join(root, posix.dirname(normal)));
      fileSystem.write(join(root, normal), text);
    },
    createFile(path, text) {
      const normal = normaliseWritten(path, type);
      ensureCreateParents(fileSystem, root, normal);
      try {
        fileSystem.writeNew(join(root, normal), text);
        return 'created';
      } catch (cause) {
        if (cause instanceof Error && 'code' in cause && cause.code === 'EEXIST') return 'exists';
        throw cause;
      }
    },
  };
}

/** The staged view of the checkout at `root`: what the git index holds, read-only. */
function openStaged(root: string, fileSystem: PuniFileSystem, git: PuniGit): PuniCheckoutFiles {
  const working = openCheckout(root, 'system-state', fileSystem, git);
  const listStaged = listOnce(() => git.listStagedFiles(root));
  const readOnly = (path: string): never => refuse(path, 'a staged view writes nothing');
  return {
    ...working,
    readText(path) {
      const staged = git.readStagedText(root, normalise(path));
      if ('failure' in staged) {
        throw new PuniStagedTextUnreadable({ details: { path, reason: staged.failure } });
      }
      return staged.text;
    },
    isShown: (path) => isShownIn(listStaged(), path, () => true),
    listVisible: (scope) => listStaged().filter((path) => ownsPath(scope, path)),
    listVisibleEntries: () => listStaged().map((path) => ({ path, kind: 'file' })),
    listIndexEntries: () => [],
    write: readOnly,
    createFile: readOnly,
  };
}

/**
 * The files the commit `fullHash` of the checkout at `root` changes, as `PuniCommitChange` says.
 *
 * @throws PuniCommitsUnlistable when git cannot list the commit's paths or read one of its texts.
 */
function readChangedFiles(
  root: string,
  fullHash: string,
  git: PuniGit,
): readonly PuniChangedFile[] {
  const refuseCommit = (reason: string): never => {
    throw new PuniCommitsUnlistable({
      details: { rule: 'repository.git', path: '.', range: fullHash, reason },
    });
  };
  const listed = git.listCommitPaths(root, fullHash);
  if ('failure' in listed) return refuseCommit(listed.failure);
  const { parents, paths } = listed;
  const textAt = (commit: string, path: string): string | undefined => {
    const read = git.readCommittedText(root, commit, path);
    if ('failure' in read) return refuseCommit(`cannot read ${path} at ${commit}: ${read.failure}`);
    return 'text' in read ? read.text : undefined;
  };
  return paths.flatMap((path) => {
    const after = textAt(fullHash, path);
    const [before, ...others] = parents.map((parent) => textAt(parent, path));
    if (others.length > 0 && [before, ...others].includes(after)) return [];
    return [{ path, before, after, ...(others.length > 0 ? { others } : {}) }];
  });
}

/**
 * The commits of `base..head` in the checkout at `root`, each as its view, as
 * {@link PuniCheckoutFilesResource.openCommits} says.
 */
function openCommits(
  root: string,
  base: string,
  head: string,
  fileSystem: PuniFileSystem,
  git: PuniGit,
): readonly PuniCommitCheckout[] {
  const listed = git.listCommits(root, base, head);
  if ('unknown' in listed) throw new PuniRevisionUnknown({ details: { revision: listed.unknown } });
  if ('failure' in listed) {
    throw new PuniCommitsUnlistable({
      details: {
        rule: 'repository.git',
        path: '.',
        range: `${base}..${head}`,
        reason: listed.failure,
      },
    });
  }
  const workingTree = openCheckout(root, 'system-state', fileSystem, git);
  const readOnly = (path: string): never => refuse(path, 'a commit view writes nothing');
  /** A read-only view whose visible files are the keys of `linesByPath`, read as their lines. */
  const view = (shortHash: string, linesByPath: ReadonlyMap<string, readonly string[]>) => {
    const paths = [...linesByPath.keys()].sort(compareBytes);
    const files: PuniCheckoutFiles = {
      ...workingTree,
      readText(path) {
        const lines = linesByPath.get(normalise(path));
        if (lines === undefined) refuse(path, `is not a path commit ${shortHash} adds to`);
        return lines.join('\n');
      },
      isShown: (path) => isShownIn(paths, path, () => true),
      listVisible: (scope) => paths.filter((path) => ownsPath(scope, path)),
      listVisibleEntries: () => paths.map((path) => ({ path, kind: 'file' })),
      listIndexEntries: () => [],
      write: readOnly,
      createFile: readOnly,
    };
    return files;
  };
  return listed.commits.map(({ fullHash, shortHash, message, addedLines }) => {
    const addedLinesByPath = new Map<string, string[]>();
    for (const { path, line, text } of addedLines) {
      const lines = addedLinesByPath.get(path) ?? [];
      while (lines.length < line) lines.push('');
      lines[line - 1] = text;
      addedLinesByPath.set(path, lines);
    }
    return {
      fullHash,
      shortHash,
      files: view(shortHash, addedLinesByPath),
      message: view(shortHash, new Map([[commitMessagePath, message.split('\n')]])),
      readChange: () => ({ message, files: readChangedFiles(root, fullHash, git) }),
    };
  });
}

/**
 * Whether `path`, repository-relative with no trailing slash, is one of `listed` or a directory
 * above one, counting only listed paths `present` accepts.
 */
function isShownIn(
  listed: readonly string[],
  path: string,
  present: (listedPath: string) => boolean,
): boolean {
  const target = path.replace(/\/+$/u, '');
  if (target === '' || target === '.') return true;
  return listed.some(
    (shown) => (shown === target || shown.startsWith(`${target}/`)) && present(shown),
  );
}

/** Refuses `root` unless it is `place`, as {@link PuniCheckoutFilesResource.create} says. */
function requirePlace(root: string, place: PuniNewCheckoutPlace, fileSystem: PuniFileSystem): void {
  const kind = fileSystem.stat(root, 'no-follow');
  const refuseRoot = (reason: string): never => {
    throw new PuniCheckoutRootRefused({ details: { root, reason } });
  };
  if (place === 'absent') {
    if (kind !== 'absent') refuseRoot('already exists; a new repository goes where nothing is');
    return;
  }
  if (kind !== 'directory') refuseRoot(`is not a directory (${kind})`);
  const held = fileSystem
    .list(root)
    .map((entry) => entry.name)
    .filter((name) => name !== '.git')
    .sort(compareBytes);
  if (held.length > 0) {
    refuseRoot(
      `holds ${held.join(', ')}; a new repository starts in an empty directory, where only .git may exist`,
    );
  }
}

/**
 * The {@link PuniNewCheckout} at `root`: it adds the {@link seedFiles} of `type`, each only where
 * nothing exists.
 */
function createCheckout(
  root: string,
  type: PuniRepositoryType,
  place: PuniNewCheckoutPlace,
  fileSystem: PuniFileSystem,
): PuniNewCheckout {
  requirePlace(root, place, fileSystem);
  const seeds = seedFiles[type];
  const normaliseNew = (path: string, kind: 'file' | 'symlink'): string => {
    const normal = normalise(path);
    if (seeds[normal] !== kind) {
      const listed = Object.keys(seeds).filter((seed) => seeds[seed] === kind);
      refuse(path, `is not a ${kind} a new ${type} repository starts with (${listed.join(', ')})`);
    }
    if (fileSystem.stat(join(root, normal), 'no-follow') !== 'absent') {
      refuse(path, 'already exists; a new repository replaces nothing');
    }
    return normal;
  };
  return {
    root,
    write(path, text) {
      const normal = normaliseNew(path, 'file');
      fileSystem.makeDirectory(join(root, posix.dirname(normal)));
      fileSystem.write(join(root, normal), text);
    },
    link(path, target) {
      const normal = normaliseNew(path, 'symlink');
      fileSystem.makeDirectory(root);
      fileSystem.makeLink(join(root, normal), target);
    },
  };
}

/** The {@link PuniCheckoutFilesResource} over `fileSystem` and `git`. */
export function createCheckoutFiles({
  fileSystem,
  git,
}: {
  fileSystem: PuniFileSystem;
  git: PuniGit;
}): PuniCheckoutFilesResource {
  return {
    open: (root, type) => openCheckout(root, type, fileSystem, git),
    openStaged: (root) => openStaged(root, fileSystem, git),
    openCommits: (root, base, head) => openCommits(root, base, head, fileSystem, git),
    create: (root, type, place) => createCheckout(root, type, place, fileSystem),
  };
}
