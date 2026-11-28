import { DiBag } from 'di-bag';
import { createBunGit } from './bun-git.repository';
import { createBunProcessRunner } from './bun-process-runner.repository';
import { createNodeFileSystem } from './node-file-system.repository';
import { createSystemClock } from './system-clock.repository';

import { createWorkingTreeDigest } from './working-tree-digest.repository';

/** One instance for the whole container tree, shared by every call's child container. */
const shared = 'singleton:one-per-container-tree';

/**
 * The host services of this machine, `fileSystem`, `processRunner`, `git` and `clock`, as one
 * module. Each is a singleton: a call's child container shares them, since none depends on a
 * call's env.
 */
export const nodeHostModule = DiBag.createBuilder()
  .withServices({
    fileSystem: DiBag.providerWithLifetime({ provider: createNodeFileSystem, lifetime: shared }),
    processRunner: DiBag.providerWithLifetime({
      provider: createBunProcessRunner,
      lifetime: shared,
    }),
    clock: DiBag.providerWithLifetime({ provider: createSystemClock, lifetime: shared }),
  })
  .withServices({
    git: DiBag.providerWithLifetime({ provider: createBunGit, lifetime: shared }),
    workingTreeDigest: DiBag.providerWithLifetime({
      provider: createWorkingTreeDigest,
      lifetime: shared,
    }),
  })
  .buildModule({
    exportedServiceKeys: ['clock', 'fileSystem', 'git', 'processRunner', 'workingTreeDigest'],
    moduleLabel: 'puni-shared-adapters',
  });
