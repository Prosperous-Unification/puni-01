import { DiBag } from 'di-bag';
import { createBunGit } from './bun-git.repository';
import { createHostSecretProviders } from './env-secret-provider.repository';
import { createBunProcessRunner } from './bun-process-runner.repository';
import { createNodeFileSystem } from './node-file-system.repository';
import { createSystemClock } from './system-clock.repository';
import { createSystemTimers } from './system-timers.repository';
import { createAmbientEnvironment, createHostConfiguration } from './host-configuration.repository';
import { createRunSandboxes } from './run-sandboxes.repository';
import {
  createPerformanceLog,
  createProcessStopper,
  createRoundSlots,
} from './round-slots.repository';

import { createRunStores } from './run-stores.repository';
import { createWbsPlans } from './wbs-plans.repository';
import { createWorkflowModules } from './workflow-modules.repository';
import { createWorkingTreeDigest } from './working-tree-digest.repository';
import { createTraceSender } from './trace-sender.repository';

/** One instance for the whole container tree, shared by every call's child container. */
const shared = 'singleton:one-per-container-tree';

/**
 * The host services of this machine, `fileSystem`, `processRunner`, `git`, `clock`, `timers`, the
 * `secretProviders` it resolves secrets from, the `wbsPlans` of WBS servers, the `runStores`
 * workflow runs are kept in and the `traceSender` their spans go out through, as one module. Each is a singleton: a call's child container shares them, since none depends on a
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
    timers: DiBag.providerWithLifetime({ provider: createSystemTimers, lifetime: shared }),
    hostConfiguration: DiBag.providerWithLifetime({
      provider: createHostConfiguration,
      lifetime: shared,
    }),
    ambientEnvironment: DiBag.providerWithLifetime({
      provider: createAmbientEnvironment,
      lifetime: shared,
    }),
    runSandboxes: DiBag.providerWithLifetime({ provider: createRunSandboxes, lifetime: shared }),
    roundSlots: DiBag.providerWithLifetime({ provider: createRoundSlots, lifetime: shared }),
    performanceLog: DiBag.providerWithLifetime({
      provider: createPerformanceLog,
      lifetime: shared,
    }),
    processStopper: DiBag.providerWithLifetime({
      provider: createProcessStopper,
      lifetime: shared,
    }),
    secretProviders: DiBag.providerWithLifetime({
      provider: createHostSecretProviders,
      lifetime: shared,
    }),
    traceSender: DiBag.providerWithLifetime({ provider: createTraceSender, lifetime: shared }),
  })
  .withServices({
    git: DiBag.providerWithLifetime({ provider: createBunGit, lifetime: shared }),
    workingTreeDigest: DiBag.providerWithLifetime({
      provider: createWorkingTreeDigest,
      lifetime: shared,
    }),
    workflowModules: DiBag.providerWithLifetime({
      provider: createWorkflowModules,
      lifetime: shared,
    }),
    wbsPlans: DiBag.providerWithLifetime({ provider: createWbsPlans, lifetime: shared }),
    runStores: DiBag.providerWithLifetime({ provider: createRunStores, lifetime: shared }),
  })
  .buildModule({
    exportedServiceKeys: [
      'ambientEnvironment',
      'clock',
      'fileSystem',
      'git',
      'hostConfiguration',
      'performanceLog',
      'processRunner',
      'processStopper',
      'roundSlots',
      'runSandboxes',
      'runStores',
      'secretProviders',
      'timers',
      'traceSender',
      'wbsPlans',
      'workflowModules',
      'workingTreeDigest',
    ],
    moduleLabel: 'puni-shared-adapters',
  });
