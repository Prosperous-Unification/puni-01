import { posix } from 'node:path';
import { leavesRoot, repositoryScope } from '@puni-monorepo/shared-checkout';
import { holdsAddress } from '@puni-monorepo/shared-failures';
import { type PuniRuleBreach, reachesReference, type PuniRepositoryRule } from '../finding';
import { holdsCredential } from './secrets.rule';

/** Never prints what the secrets rules refuse to print; they report it. */
function showTarget(target: string): string {
  return holdsCredential(target) || holdsAddress(target)
    ? 'a target the secrets rules refuse to print'
    : target;
}

const removal = (path: string): string => `remove it: git rm --cached ${path}`;

/** Git modes decide, whatever the working tree holds. */
export const judgeEntryKinds: PuniRepositoryRule = {
  id: 'entries.kind',
  since: 1,
  remedy:
    'point the symlink at a tracked file inside the repository by a relative path (ln -sfn <relative-target> <path>), or remove it',
  judge({ files, scope, references }) {
    const ownRun = references.kind !== 'cross-project';
    const tracked = new Set(
      files
        .listIndexEntries(repositoryScope)
        .filter(({ kind }) => kind === 'file')
        .map(({ path }) => path),
    );
    return files.listIndexEntries(scope).flatMap((entry): PuniRuleBreach[] => {
      const { path } = entry;
      if (entry.kind === 'file') return [];
      if (entry.kind === 'gitlink') {
        if (!ownRun) return [];
        return [
          {
            path,
            message: 'is a gitlink, a commit of another repository, which no rule here can judge',
            remedy: `${removal(path)}, and copy in the files it needs or reach the repository through puni.json`,
          },
        ];
      }
      const { target } = entry;
      const shown = showTarget(target);
      if (posix.isAbsolute(target)) {
        return ownRun ? [{ path, message: `is a symlink to the absolute path ${shown}` }] : [];
      }
      const resolved = posix.normalize(posix.join(posix.dirname(path), target));
      if (leavesRoot(resolved)) {
        return ownRun
          ? [{ path, message: `is a symlink to ${shown}, which leaves the repository` }]
          : [];
      }
      if (!reachesReference(references, path, resolved) || tracked.has(resolved)) return [];
      return [
        {
          path,
          message: `is a symlink to ${shown}, which is no tracked file`,
          remedy: `point it at a tracked file, or ${removal(path)}`,
        },
      ];
    });
  },
};
