import { join, posix } from 'node:path';
import { compareBytes } from './byte-order';
import { readChangedFiles, readIntegrationChange } from './commit-changes';
import { normalise, refuse } from './checkout-path';
import type {
  PuniCheckoutFiles,
  PuniCheckoutFilesResource,
  PuniCommitCheckout,
  PuniFileSystem,
  PuniGit,
  PuniGitIndexEntry,
  PuniGitListing,
  PuniNewCheckout,
  PuniNewCheckoutPlace,
} from './contract';
import {
  PuniCheckoutRootRefused,
  PuniCheckoutUnlistable,
  PuniCommitsUnlistable,
  PuniFileUnreadable,
  PuniHeadCommitUnreadable,
  PuniRevisionUnknown,
  PuniStagedTextUnreadable,
} from './failures';
import { type PuniCheckScope, findOwner, ownsPath, type PuniRepositoryProject } from './ownership';
import { commitMessagePath } from './paths';
import { recordDirectories, recordPlaces } from './record-directories';
import type { PuniRepositoryType } from './registry';
import { seedFiles } from './seed-files';
import { readOrRefuse } from './unreadable';
import { errnoOf } from '@puni-monorepo/shared-failures';

const pinnedFiles: readonly string[] = ['puni.json', 'AGENTS.md', 'README.md'];

const recordsEntry = 'AGENTS.md';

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

function normaliseWritten(path: string, type: PuniRepositoryType): string {
  const normal = normalise(path);
  const area = writeAreas[type];
  if (!area.holdsFile(normal)) {
    refuse(path, `is not ${area.description}, the only place a ${type} checkout writes`);
  }
  return normal;
}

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

function requireListed(listing: PuniGitListing): string[] {
  if ('failure' in listing) {
    throw new PuniCheckoutUnlistable({
      details: { rule: 'repository.git', path: '.', reason: listing.failure },
    });
  }
  return [...listing.files].sort(compareBytes);
}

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
        if (errnoOf(cause) === 'EEXIST') return 'exists';
        throw cause;
      }
    },
  };
}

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

function openCommitted(
  root: string,
  type: PuniRepositoryType,
  commit: string,
  git: PuniGit,
): PuniCheckoutFiles {
  const listCommitted = listOnce(() => git.listCommittedFiles(root, commit));
  const readOnly = (path: string): never =>
    refuse(path, `a committed view of a ${type} checkout writes nothing`);
  const describe: PuniCheckoutFiles['describe'] = (path) => {
    const normal = normalise(path);
    if (normal === '.') return 'directory';
    const listed = listCommitted();
    if (listed.includes(normal)) return 'file';
    return listed.some((held) => held.startsWith(`${normal}/`)) ? 'directory' : 'absent';
  };
  return {
    root,
    readText(path) {
      const read = git.readCommittedText(root, commit, normalise(path));
      if ('text' in read) return read.text;
      const reason = 'failure' in read ? read.failure : `commit ${commit} holds no file there`;
      throw new PuniFileUnreadable({ details: { path, reason } });
    },
    describe,
    exists: (path) => describe(path) !== 'absent',
    isShown: (path) => isShownIn(listCommitted(), path, () => true),
    readLinkTarget: (path) => refuse(path, 'a committed view lists no symlink'),
    readHeadCommit: () => commit,
    listVisible: (scope) => listCommitted().filter((path) => ownsPath(scope, path)),
    listVisibleEntries: () => listCommitted().map((path) => ({ path, kind: 'file' })),
    listIndexEntries: () => [],
    write: readOnly,
    createFile: readOnly,
  };
}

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
      readIntegration: (selects) => readIntegrationChange(root, fullHash, base, selects, git),
    };
  });
}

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
    openCommitted: (root, type, commit) => openCommitted(root, type, commit, git),
    openCommits: (root, base, head) => openCommits(root, base, head, fileSystem, git),
    create: (root, type, place) => createCheckout(root, type, place, fileSystem),
  };
}
