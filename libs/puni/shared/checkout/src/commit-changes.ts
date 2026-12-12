import { compareBytes } from './byte-order';
import { normalise } from './checkout-path';
import type { PuniChangedFile, PuniGit, PuniIntegrationChange } from './contract';
import { PuniCommitsUnlistable } from './failures';

function refuseCommit(fullHash: string, reason: string): never {
  throw new PuniCommitsUnlistable({
    details: { rule: 'repository.git', path: '.', range: fullHash, reason },
  });
}

function readTextAt(root: string, fullHash: string, git: PuniGit) {
  return (commit: string, path: string): string | undefined => {
    const read = git.readCommittedText(root, commit, path);
    if ('failure' in read)
      return refuseCommit(fullHash, `cannot read ${path} at ${commit}: ${read.failure}`);
    return 'text' in read ? read.text : undefined;
  };
}

export function readChangedFiles(
  root: string,
  fullHash: string,
  git: PuniGit,
): readonly PuniChangedFile[] {
  const listed = git.listCommitPaths(root, fullHash);
  if ('failure' in listed) return refuseCommit(fullHash, listed.failure);
  const { parents, paths } = listed;
  const textAt = readTextAt(root, fullHash, git);
  return paths.flatMap((path) => {
    const after = textAt(fullHash, path);
    const [before, ...others] = parents.map((parent) => textAt(parent, path));
    if (others.length > 0 && [before, ...others].includes(after)) return [];
    return [{ path, before, after, ...(others.length > 0 ? { others } : {}) }];
  });
}

function findIntegrationParent(
  root: string,
  { fullHash, parents }: { readonly fullHash: string; readonly parents: readonly string[] },
  base: string,
  git: PuniGit,
): string | undefined {
  const [first] = parents;
  if (parents.length < 2) return first;
  const holding = parents.find((parent) => {
    const contained = git.containsCommit(root, parent, base);
    return 'failure' in contained ? refuseCommit(fullHash, contained.failure) : contained.holds;
  });
  return holding ?? first;
}

// Git lists changed paths against the first parent.
function listPathsChangedFrom(
  root: string,
  parent: string,
  fullHash: string,
  selects: (path: string) => boolean,
  git: PuniGit,
): readonly string[] {
  const filesAt = (commit: string) => {
    const listed = git.listCommittedFiles(root, commit);
    return 'failure' in listed ? refuseCommit(fullHash, listed.failure) : listed.files;
  };
  const blobAt = (commit: string, path: string) => {
    const found = git.findCommittedBlob(root, commit, path);
    if ('failure' in found) return refuseCommit(fullHash, found.failure);
    return 'blob' in found ? found.blob : undefined;
  };
  return [...new Set([...filesAt(parent), ...filesAt(fullHash)])]
    .filter(selects)
    .filter((path) => blobAt(parent, path) !== blobAt(fullHash, path))
    .sort(compareBytes);
}

export function readIntegrationChange(
  root: string,
  fullHash: string,
  base: string,
  selects: (path: string) => boolean,
  git: PuniGit,
): PuniIntegrationChange {
  const listed = git.listCommitPaths(root, fullHash);
  if ('failure' in listed) return refuseCommit(fullHash, listed.failure);
  const { parents } = listed;
  const parent = findIntegrationParent(root, { fullHash, parents }, base, git);
  const paths =
    parent === undefined || parent === parents[0]
      ? listed.paths.filter(selects)
      : listPathsChangedFrom(root, parent, fullHash, selects, git);
  const textAt = readTextAt(root, fullHash, git);
  return {
    isMerge: parents.length > 1,
    files: paths.map((path) => ({
      path,
      before: parent === undefined ? undefined : textAt(parent, path),
      after: textAt(fullHash, path),
    })),
    readResult: (path) => textAt(fullHash, normalise(path)),
  };
}
