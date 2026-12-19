import { DiBag } from 'di-bag';
import { createBunGit } from './bun-git.repository';
import { createBunShims } from './bun-shim.repository';
import { createHostSecretProviders } from './env-secret-provider.repository';
import { createBunProcessRunner } from './bun-process-runner.repository';
import { createNodeFileSystem } from './node-file-system.repository';
import { createSystemClock } from './system-clock.repository';
import { createSystemTimers } from './system-timers.repository';
import { createSystemIds } from './system-ids.repository';
import {
  createAmbientEnvironment,
  createHostConfiguration,
  createTomlParser,
} from './host-configuration.repository';
import { createHostState } from './host-state.repository';
import { createRunSandboxes } from './run-sandboxes.repository';
import {
  createHeavyAdmission,
  createPerformanceLog,
  createProcessStopper,
  createRoundSlots,
} from './round-slots.repository';
import { createGitTestRuns } from './git-test-runs.repository';

import { createRunStores } from './run-stores.repository';
import { createWbsPlans } from './wbs-plans.repository';
import { createWorkflowModules } from './workflow-modules.repository';
import { createWorkingTreeDigest } from './working-tree-digest.repository';
import { createTraceSender } from './trace-sender.repository';
import { createTestServiceHost } from './test-service-host.repository';

const shared = 'singleton:one-per-container-tree';

/** Each is a singleton: none depends on a call's env. */
export const nodeHostModule = DiBag.createBuilder()
  .withServices({
    fileSystem: DiBag.providerWithLifetime({ provider: createNodeFileSystem, lifetime: shared }),
    processRunner: DiBag.providerWithLifetime({
      provider: createBunProcessRunner,
      lifetime: shared,
    }),
    clock: DiBag.providerWithLifetime({ provider: createSystemClock, lifetime: shared }),
    timers: DiBag.providerWithLifetime({ provider: createSystemTimers, lifetime: shared }),
    ids: DiBag.providerWithLifetime({ provider: createSystemIds, lifetime: shared }),
    hostConfiguration: DiBag.providerWithLifetime({
      provider: createHostConfiguration,
      lifetime: shared,
    }),
    ambientEnvironment: DiBag.providerWithLifetime({
      provider: createAmbientEnvironment,
      lifetime: shared,
    }),
    hostState: DiBag.providerWithLifetime({ provider: createHostState, lifetime: shared }),
    tomlParser: DiBag.providerWithLifetime({ provider: createTomlParser, lifetime: shared }),
    runSandboxes: DiBag.providerWithLifetime({ provider: createRunSandboxes, lifetime: shared }),
    heavyAdmission: DiBag.providerWithLifetime({
      provider: createHeavyAdmission,
      lifetime: shared,
    }),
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
    testServiceHost: DiBag.providerWithLifetime({
      provider: createTestServiceHost,
      lifetime: shared,
    }),
  })
  .withServices({
    git: DiBag.providerWithLifetime({ provider: createBunGit, lifetime: shared }),
    bunShims: DiBag.providerWithLifetime({ provider: createBunShims, lifetime: shared }),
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
    testRuns: DiBag.providerWithLifetime({ provider: () => createGitTestRuns(), lifetime: shared }),
  })
  .buildModule({
    exportedServiceKeys: [
      'ambientEnvironment',
      'bunShims',
      'clock',
      'fileSystem',
      'git',
      'hostConfiguration',
      'heavyAdmission',
      'hostState',
      'ids',
      'performanceLog',
      'processRunner',
      'processStopper',
      'roundSlots',
      'runSandboxes',
      'runStores',
      'secretProviders',
      'testRuns',
      'testServiceHost',
      'tomlParser',
      'timers',
      'traceSender',
      'wbsPlans',
      'workflowModules',
      'workingTreeDigest',
    ],
    moduleLabel: 'puni-shared-adapters',
  });
