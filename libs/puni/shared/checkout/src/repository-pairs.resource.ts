import { dirname, join } from 'node:path';
import { errnoOf } from '@puni-monorepo/shared-failures';
import type {
  PuniRecordsCheckout,
  PuniRepositoryPairsRequirements,
  PuniRepositoryPairsResource,
} from './contract';
import { PuniCheckoutMissing, PuniFileUnreadable, PuniRegistryInvalid } from './failures';
import { gitRootOf, realPathOf } from './git-root';
import {
  parseRegistry,
  type PuniRegisteredRepository,
  type PuniRepositoryRegistry,
  repositoryNameOf,
} from './registry';
import { remoteIdentityOf } from './remote-identity';
import { readOrRefuse } from './unreadable';
import { peerOrigins, sharedGitDirectory } from './worktree-origin';

const hiddenErrnos: readonly (string | undefined)[] = ['EACCES', 'EPERM', 'ELOOP'];

/** A neighbour the user cannot look into is no checkout of theirs: `/tmp` holds such directories. */
function unlessHidden<Value>(read: () => Value, hidden: Value): Value {
  try {
    return read();
  } catch (caught) {
    if (hiddenErrnos.includes(errnoOf(caught))) return hidden;
    throw caught;
  }
}

export function createRepositoryPairs({
  fileSystem,
  git,
  checkoutRegistry,
}: PuniRepositoryPairsRequirements): PuniRepositoryPairsResource {
  function readRegistryIn(directory: string): PuniRepositoryRegistry | undefined {
    const file = join(directory, 'puni.json');
    if (fileSystem.stat(file, 'no-follow') !== 'file') return undefined;
    return parseRegistry(
      readOrRefuse(file, () => fileSystem.readText(file)),
      file,
    );
  }

  /** Never shows the configured URL, which can hold a credential. */
  function findOriginProblem(root: string, state: PuniRegisteredRepository): string | undefined {
    const { url } = state.registry.repos['system-records'].remote;
    const origin = git.readRemoteUrls(root, 'origin');
    const [configured = '', ...more] = 'failure' in origin ? [] : origin.urls;
    if (more.length === 0 && remoteIdentityOf(configured) === remoteIdentityOf(url)) {
      return undefined;
    }
    return `origin of ${root} is not ${url}, the system-records repository ${state.root}/puni.json registers`;
  }

  /** Each Git checkout in `directory` whose own `puni.json` gives it the system-state type and its name. */
  function listStatesIn(directory: string, problems: string[]): PuniRegisteredRepository[] {
    return unlessHidden(() => fileSystem.list(directory), []).flatMap(({ name }) => {
      const root = join(directory, name);
      const kindOf = (held: string) =>
        unlessHidden(() => fileSystem.stat(join(root, held), 'no-follow'), 'absent');
      if (kindOf('puni.json') !== 'file' || kindOf('.git') === 'absent') return [];
      try {
        const registry = readRegistryIn(root);
        return registry?.thisType === 'system-state' &&
          repositoryNameOf(registry.repos['system-state']) === name
          ? [{ root, type: registry.thisType, registry }]
          : [];
      } catch (caught) {
        if (!(caught instanceof PuniRegistryInvalid || caught instanceof PuniFileUnreadable)) {
          throw caught;
        }
        problems.push(caught.message);
        return [];
      }
    });
  }

  /** The records the state names must be this very repository, by its place and by its origin. */
  function isRegisteredBy(
    state: PuniRegisteredRepository,
    root: string,
    problems: string[],
  ): boolean {
    let named: string | undefined;
    try {
      named = realPathOf(fileSystem, checkoutRegistry.resolve(state, 'system-records').root);
    } catch (caught) {
      if (caught instanceof PuniCheckoutMissing) return false;
      throw caught;
    }
    const listed = git.listWorktrees(root);
    if ('failure' in listed) {
      problems.push(`git cannot read ${root}: ${listed.failure}`);
      return false;
    }
    if (named !== root && named !== listed.worktrees[0]?.path) return false;
    const problem = findOriginProblem(root, state);
    if (problem !== undefined) problems.push(problem);
    return problem === undefined;
  }

  function findStateOf(
    root: string,
  ):
    | { readonly state: PuniRegisteredRepository }
    | { readonly state: undefined; readonly problems: readonly string[] } {
    const problems: string[] = [];
    const places = new Set(peerOrigins(fileSystem, root).map((origin) => dirname(origin)));
    for (const place of places) {
      const [state, ...others] = listStatesIn(place, problems).filter((candidate) =>
        isRegisteredBy(candidate, root, problems),
      );
      if (state === undefined) continue;
      if (others.length === 0) return { state };
      const roots = [state, ...others].map((each) => each.root).join(' and ');
      problems.push(`${roots} each register ${root}; keep one`);
      break;
    }
    return { state: undefined, problems };
  }

  const describeRecords = (root: string): PuniRecordsCheckout => ({
    root,
    gitDirectory: sharedGitDirectory(fileSystem, root),
  });

  return {
    locateState(cwd) {
      const root = gitRootOf(fileSystem, cwd);
      if (root === undefined) return { kind: 'outside-git' };
      const registry = readRegistryIn(root);
      if (registry?.thisType === 'system-state') {
        return {
          kind: 'found',
          state: { root, type: registry.thisType, registry },
          enteredRecords: undefined,
        };
      }
      const found = findStateOf(root);
      return found.state === undefined
        ? { kind: 'unregistered', root, registry, problems: found.problems }
        : { kind: 'found', state: found.state, enteredRecords: describeRecords(root) };
    },
    locateRecords(state) {
      let root: string;
      try {
        ({ root } = checkoutRegistry.resolve(state, 'system-records'));
      } catch (caught) {
        if (caught instanceof PuniCheckoutMissing) {
          return { kind: 'unusable', reason: caught.message };
        }
        throw caught;
      }
      if (fileSystem.stat(join(root, '.git'), 'no-follow') === 'absent') {
        return { kind: 'unusable', reason: `${root} is not the root of a Git checkout` };
      }
      const reason = findOriginProblem(root, state);
      return reason === undefined
        ? { kind: 'found', records: describeRecords(root) }
        : { kind: 'unusable', reason };
    },
  };
}
