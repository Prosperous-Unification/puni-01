import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import { posix } from 'node:path';
import type { PuniGit, PuniGitWorktree, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniResourceWorktree, PuniWorktreesResource } from './contract';
import {
  PuniResourceExists,
  PuniResourceGitFailed,
  PuniResourceNameRefused,
  PuniResourceNotDisposable,
  PuniResourceUnknown,
} from './failures';

export interface PuniWorktreesResourceRequirements {
  readonly git: PuniGit;
  readonly processRunner: PuniProcessRunner;
}

export const resourcesDirectory = '.worktrees';

export const resourceBranchPrefix = 'resources';

const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

function orThrow<Value>(outcome: PuniOrFailure<Value>, doing: string): Value {
  if (typeof outcome === 'object' && outcome !== null && 'failure' in outcome) {
    throw new PuniResourceGitFailed({ details: { doing, reason: outcome.failure } });
  }
  return outcome;
}

/** Git runs in the main worktree, so `HEAD` is its; commands run without a shell. */
export function createResourceWorktrees({
  git,
  processRunner,
}: PuniWorktreesResourceRequirements): PuniWorktreesResource {
  const listWorktrees = (root: string): readonly PuniGitWorktree[] =>
    orThrow(git.listWorktrees(root), `list the worktrees of ${root}`).worktrees;
  const pathOf = (main: string, name: string): string => posix.join(main, resourcesDirectory, name);
  const branchOf = (name: string): string => `${resourceBranchPrefix}/${name}`;
  const list = (main: string): readonly PuniResourceWorktree[] =>
    listWorktrees(main)
      .flatMap(({ path, branch }) => {
        const name = posix.basename(path);
        if (path !== pathOf(main, name) || branch !== branchOf(name)) return [];
        const changed = orThrow(git.listChangedFiles(path), `read the status of ${path}`).files;
        return [{ name, branch, path, clean: changed.length === 0 }];
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  const find = (main: string, name: string): PuniResourceWorktree => {
    const resources = list(main);
    const found = resources.find((resource) => resource.name === name);
    if (found !== undefined) return found;
    throw new PuniResourceUnknown({
      details: { name, known: resources.map((resource) => resource.name) },
    });
  };
  return {
    findMain(root) {
      const [main] = listWorktrees(root);
      if (main === undefined) {
        throw new PuniResourceGitFailed({
          details: { doing: `find the main worktree of ${root}`, reason: 'git listed none' },
        });
      }
      return main.path;
    },
    list,
    find,
    create(main, name, from) {
      if (!namePattern.test(name)) throw new PuniResourceNameRefused({ details: { name } });
      const path = pathOf(main, name);
      const branch = branchOf(name);
      if (listWorktrees(main).some((worktree) => worktree.path === path)) {
        throw new PuniResourceExists({ details: { name, taken: `a worktree stands at ${path}` } });
      }
      const branches = orThrow(
        git.listBranches(main, resourceBranchPrefix, 'all'),
        `list the branches of ${main}`,
      ).branches;
      if (branches.includes(branch)) {
        throw new PuniResourceExists({ details: { name, taken: `the branch ${branch} exists` } });
      }
      orThrow(git.addWorktree(main, path, branch, from), `add ${path} from ${from}`);
      return { name, branch, path, clean: true };
    },
    remove(main, name, force) {
      const resource = find(main, name);
      if (!force) {
        const unmerged = orThrow(
          git.listBranches(main, resourceBranchPrefix, 'unmerged'),
          `list the unmerged branches of ${main}`,
        ).branches;
        const reasons = [
          ...(resource.clean ? [] : [`${resource.path} has uncommitted changes`]),
          ...(unmerged.includes(resource.branch)
            ? [`the branch ${resource.branch} holds commits HEAD of ${main} lacks`]
            : []),
        ];
        if (reasons.length > 0) throw new PuniResourceNotDisposable({ details: { name, reasons } });
      }
      orThrow(git.removeWorktree(main, resource.path, { force }), `remove ${resource.path}`);
      orThrow(git.deleteBranch(main, resource.branch, { force }), `delete ${resource.branch}`);
      return resource;
    },
    run: (path, command) => processRunner.runAttached(command, { cwd: path }),
  };
}
