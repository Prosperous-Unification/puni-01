import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { burokratAdrModule } from '@puni-monorepo/burokrat-adr';
import { burokratAssessModule } from '@puni-monorepo/burokrat-assess';
import { burokratCheckModule } from '@puni-monorepo/burokrat-check';
import { burokratRecordModule } from '@puni-monorepo/burokrat-record';
import { burokratRepoModule } from '@puni-monorepo/burokrat-repo';
import { burokratReviewModule } from '@puni-monorepo/burokrat-review';
import { burokratSkillsModule } from '@puni-monorepo/burokrat-skills';
import { burokratWikiModule } from '@puni-monorepo/burokrat-wiki';
import { dashCiModule } from '@puni-monorepo/dash-ci';
import { dashAuthModule, type PuniAuthPrompt } from '@puni-monorepo/dash-auth';
import { authClientModule } from '@puni-monorepo/shared-auth-client';
import { dashOpsModule, servicesNamespaceOfHost } from '@puni-monorepo/dash-ops';
import { dashResourcesModule } from '@puni-monorepo/dash-resources';
import { dashRunModule } from '@puni-monorepo/dash-run';
import { dashUiModule } from '@puni-monorepo/dash-ui';
import { navigatorPlanningModule } from '@puni-monorepo/navigator-planning';
import { navigatorPlanModule } from '@puni-monorepo/navigator-plan';
import { navigatorResearchModule } from '@puni-monorepo/navigator-research';
import { navigatorIdeaModule } from '@puni-monorepo/navigator-idea';
import {
  gitRepositoryPointerEnvUnset,
  createBuildGit,
  createBunAttachedSessions,
  createGitLeafBuilds,
  createAcpAgent,
  createClaudeCliAgent,
  createCodexCliAgent,
  nodeHostModule,
} from '@puni-monorepo/shared-adapters';
import { apiAgentNames, createApiChatAgent } from '@puni-monorepo/shared-adapters/api-agents';
import {
  checkoutModule,
  type PuniRepositoryPairsRequirements,
  type PuniProjectSource,
  type PuniSourceReader,
} from '@puni-monorepo/shared-checkout';
import shippedAgents from './shipped/AGENTS.md' with { type: 'text' };
import shippedRegistry from './shipped/puni.json' with { type: 'json' };
import {
  type PuniCommandCatalog,
  listCommands,
  type PuniProgramBuildFacts,
} from '@puni-monorepo/shared-command';
import { nxModule } from '@puni-monorepo/shared-nx';
import { typescriptModule } from '@puni-monorepo/shared-typescript';
import { judgeBuildable } from '@puni-monorepo/shared-plan';
import {
  createSettingsMigration,
  type PuniPlanningSettingsResolver,
  planningModule,
  settingsExplanationModule,
  settingsDefinition,
  type PuniSettingsExplanationExports,
} from '@puni-monorepo/shared-planning';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  type PuniServiceCallEnv,
  envOutsideCall,
  serviceModule,
  serviceOf,
  defectToolUnstarted,
  refuseCall,
} from '@puni-monorepo/shared-service';
import {
  buildWorkflow,
  convergeWorkflow,
  createBuildHost,
  createConvergeReceipt,
  planWorkflow,
  reviewWorkflow,
} from '@puni-monorepo/workflow-builtins';
import {
  type PuniAgentAdapterEntry,
  catalogGraphWorkflow,
  catalogOnUse,
  workflowAuthoring,
  workflowAuthoringSpecifier,
  type PuniWorkflowCatalog,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { workflowRunModule } from '@puni-monorepo/workflow-run';
import { DiBag } from 'di-bag';
import type { PuniPlanningRunExports } from '@puni-monorepo/navigator-planning';
import type { PuniPlanExports } from '@puni-monorepo/navigator-plan';
import type { PuniResearchExports } from '@puni-monorepo/navigator-research';
import type { PuniIdeaExports } from '@puni-monorepo/navigator-idea';
import type { PuniOpsExports } from '@puni-monorepo/dash-ops';
import type { PuniDashCiExports } from '@puni-monorepo/dash-ci';
import type { PuniDashAuthExports } from '@puni-monorepo/dash-auth';
import type { PuniDashRunExports } from '@puni-monorepo/dash-run';
import type { PuniResourcesExports } from '@puni-monorepo/dash-resources';
import type { PuniUiExports } from '@puni-monorepo/dash-ui';
import type { PuniCheckExports } from '@puni-monorepo/burokrat-check';
import type { PuniWikiExports } from '@puni-monorepo/burokrat-wiki';
import type { PuniRepoExports } from '@puni-monorepo/burokrat-repo';
import type { PuniAdrExports } from '@puni-monorepo/burokrat-adr';
import type { PuniRecordExports } from '@puni-monorepo/burokrat-record';
import type { PuniAssessExports } from '@puni-monorepo/burokrat-assess';
import type { PuniReviewExports } from '@puni-monorepo/burokrat-review';
import type { PuniSkillsExports } from '@puni-monorepo/burokrat-skills';
import type { PuniWorkflowGroupExports } from '@puni-monorepo/workflow-run';

import { puniProgram } from './root-parser';
import { createPuniSdk, type PuniSdk, type PuniServices } from './sdk';
import { PuniShippedRegistryInvalid } from './failures';

/** One ACP client serves every agent; the name says which agent a profile's command starts. */
const acpAgents = ['claude', 'codex', 'gemini'];

type PuniServiceTables = {
  migrateSettings: ReturnType<typeof createSettingsMigration>;
} & PuniSettingsExplanationExports &
  PuniPlanExports &
  PuniPlanningRunExports &
  PuniResearchExports &
  PuniIdeaExports &
  PuniOpsExports &
  PuniDashRunExports &
  PuniResourcesExports &
  PuniDashCiExports &
  PuniDashAuthExports &
  PuniUiExports &
  PuniCheckExports &
  PuniWikiExports &
  PuniRepoExports &
  PuniAdrExports &
  PuniRecordExports &
  PuniAssessExports &
  PuniReviewExports &
  PuniSkillsExports &
  PuniWorkflowGroupExports;

/** Lazy: a run builds only its command's services. */
export const puniGraph = DiBag.createBuilder()
  .withInstalledModules([nodeHostModule])
  .withInstalledModules([
    checkoutModule,
    recordsModule,
    planningModule,
    nxModule,
    typescriptModule,
    serviceModule,
    workflowModule,
    authClientModule,
  ])
  .withInstalledModules([
    navigatorPlanningModule,
    navigatorPlanModule,
    navigatorResearchModule,
    navigatorIdeaModule,
    dashOpsModule,
    dashRunModule,
    dashResourcesModule,
    dashCiModule,
    dashAuthModule,
    dashUiModule,
    burokratCheckModule,
    burokratWikiModule,
    burokratRepoModule,
    burokratAdrModule,
    burokratRecordModule,
    burokratAssessModule,
    burokratReviewModule,
    burokratSkillsModule,
    settingsExplanationModule,
    workflowRunModule,
  ])
  .withServices({
    migrateSettings: ({
      fileSystem,
      git,
      checkoutRegistry,
      planningSettings,
      processRunner,
    }: PuniRepositoryPairsRequirements & {
      planningSettings: PuniPlanningSettingsResolver;
      processRunner: PuniProcessRunner;
    }) =>
      createSettingsMigration({
        fileSystem,
        git,
        checkoutRegistry,
        planningSettings,
        createCandidateDirectory: () => mkdtempSync(join(tmpdir(), 'puni-settings-')),
        removeCandidate(directory) {
          rmSync(directory, { recursive: true, force: true });
        },
        runGitCommand(root, args, env) {
          const child = processRunner.run(['git', ...args], {
            cwd: root,
            env: { ...gitRepositoryPointerEnvUnset, ...env },
          });
          if (child.kind === 'unstarted') return defectToolUnstarted('git', child.reason);
          if (child.exitCode !== 0)
            return refuseCall('Git migration failed: ' + child.stderr.trim());
          return child.stdout.trim();
        },
      }),
    commandCatalog: (): PuniCommandCatalog => ({ list: () => listCommands(puniProgram) }),
    // On stderr, so that what the command prints on stdout stays its answer alone.
    authPrompt: (): PuniAuthPrompt => ({
      show: (text) => {
        process.stderr.write(text);
      },
    }),
    projectSources: ({ nxProjectSource }: { nxProjectSource: PuniProjectSource }) => [
      nxProjectSource,
    ],
    sourceReaders: ({
      typescriptSourceReaders,
    }: {
      typescriptSourceReaders: readonly PuniSourceReader[];
    }) => typescriptSourceReaders,
    programSource: (): PuniProgramBuildFacts => ({
      version: puniProgram.version,
      agents: shippedAgents,
      owner: shippedOwner(),
    }),
    attachedSessions: DiBag.providerWithLifetime({
      provider: createBunAttachedSessions,
      lifetime: 'singleton:one-per-container-tree',
    }),
    serviceEnv: DiBag.providerWithLifetime({
      provider: envOutsideCall,
      lifetime: 'scoped:one-per-container',
    }),
    agentAdapters: (): readonly PuniAgentAdapterEntry[] => [
      { strategy: 'cli', agent: 'claude', load: () => Promise.resolve(createClaudeCliAgent()) },
      ...apiAgentNames.map((agent) => ({
        strategy: 'api',
        agent,
        load: () => Promise.resolve(createApiChatAgent(agent)),
      })),
      ...acpAgents.map((agent) => ({
        strategy: 'acp',
        agent,
        load: () => Promise.resolve(createAcpAgent(agent)),
      })),
      { strategy: 'cli', agent: 'codex', load: () => Promise.resolve(createCodexCliAgent()) },
    ],
    workflowCatalog: DiBag.providerWithLifetime({
      provider: (): PuniWorkflowCatalog => ({ list: () => Promise.resolve([]) }),
      lifetime: 'scoped:one-per-container',
    }),
    // Fixed here, so no flag or variable of a services command moves the shared services.
    testServicesNamespace: servicesNamespaceOfHost,
  })
  .withServices({
    puniServices: ({
      settingsAtRef,
      migrateSettings,
      navigatorPlanningServices,
      navigatorPlanServices,
      navigatorPlanRunServices,
      navigatorResearchServices,
      navigatorIdeaServices,
      dashOpsServices,
      dashRunServices,
      dashResourcesServices,
      dashCiServices,
      dashAuthServices,
      dashUiServices,
      burokratCheckServices,
      burokratWikiServices,
      burokratRepoServices,
      burokratAdrServices,
      burokratRecordServices,
      burokratCandidateServices,
      burokratAssessServices,
      burokratReviewServices,
      burokratSkillsServices,
      workflowRunServices,
    }: PuniServiceTables): PuniServices => ({
      'navigator settings migrate': serviceOf('navigator settings migrate', migrateSettings),
      'navigator settings explain': serviceOf('navigator settings explain', settingsAtRef),
      ...navigatorPlanningServices,
      ...navigatorPlanServices,
      ...navigatorPlanRunServices,
      ...navigatorResearchServices,
      ...navigatorIdeaServices,
      ...dashOpsServices,
      ...dashRunServices,
      ...dashResourcesServices,
      ...dashCiServices,
      ...dashAuthServices,
      ...dashUiServices,
      ...burokratCheckServices,
      ...burokratWikiServices,
      ...burokratRepoServices,
      ...burokratAdrServices,
      ...burokratRecordServices,
      ...burokratCandidateServices,
      ...burokratAssessServices,
      ...burokratReviewServices,
      ...burokratSkillsServices,
      ...workflowRunServices,
    }),
  });

let served = false;

/** Idempotent; every module loaded afterwards builds on the LangGraph this puni runs. */
function serveWorkflowAuthoring(): void {
  if (served) return;
  served = true;
  Bun.plugin({
    name: 'puni-workflow-authoring',
    setup(build) {
      build.module(workflowAuthoringSpecifier, () => ({
        exports: { ...workflowAuthoring },
        loader: 'object',
      }));
    },
  });
}

/** Its owner closes it. */
export function createPuniContainer() {
  serveWorkflowAuthoring();
  return puniGraph.buildContainer();
}

export type PuniContainer = ReturnType<typeof createPuniContainer>;

/** @throws Error when the bundled `puni.json` names no state remote with an owner. */
function shippedOwner(): string {
  const remote = shippedRegistry['all-repos'].find((repo) => repo.type === 'system-state')?.remote;
  const owner = remote?.url.split('/').at(-2);
  if (owner === undefined || owner === '') {
    throw new PuniShippedRegistryInvalid();
  }
  return owner;
}

const catalogs = new WeakMap<PuniContainer, PuniWorkflowCatalog>();

function catalogOf(container: PuniContainer): PuniWorkflowCatalog {
  let catalog = catalogs.get(container);
  if (catalog === undefined) {
    const graphEngine = container.resolve('graphWorkflowEngine');
    const puni = createPuniSdk(puniHostOf(container));
    const convergeReceipt = createConvergeReceipt({
      ...puni,
      git: container.resolve('git'),
      checkoutRegistry: container.resolve('checkoutRegistry'),
      recordsCatalog: container.resolve('recordsCatalog'),
      remoteRecords: container.resolve('remoteRecords'),
    });
    const shipped = [
      catalogGraphWorkflow(graphEngine, planWorkflow, {
        ...puni,
        checkoutRegistry: container.resolve('checkoutRegistry'),
        reviewTemplates: container.resolve('reviewTemplates'),
      }),
      catalogGraphWorkflow(graphEngine, buildWorkflow, {
        build: createBuildHost({
          recordsGit: container.resolve('git'),
          checkoutRegistry: container.resolve('checkoutRegistry'),
          checkoutFiles: container.resolve('checkoutFiles'),
          remoteRecords: container.resolve('remoteRecords'),
          recordsCatalog: container.resolve('recordsCatalog'),
          judgeBuildable: (document) => judgeBuildable(document).map(({ reason }) => reason),
          git: createBuildGit(),
          leafBuilds: (options) =>
            createGitLeafBuilds({ ...options, sandboxes: container.resolve('runSandboxes') }),
        }),
      }),
      catalogGraphWorkflow(graphEngine, reviewWorkflow, {
        ...puni,
        git: container.resolve('git'),
        remoteRecords: container.resolve('remoteRecords'),
        recordsCatalog: container.resolve('recordsCatalog'),
        checkoutFiles: container.resolve('checkoutFiles'),
        checkoutRegistry: container.resolve('checkoutRegistry'),
        fileSystem: container.resolve('fileSystem'),
        reviewTemplates: container.resolve('reviewTemplates'),
        testRuns: container.resolve('testRuns'),
      }),
      catalogGraphWorkflow(graphEngine, convergeWorkflow, {
        converge: container.resolve('dashOpsConvergeHost'),
        receipt: convergeReceipt,
        fileSystem: container.resolve('fileSystem'),
      }),
    ];
    catalog = {
      list: (env) =>
        Promise.resolve().then(() => [
          ...shipped.map((workflow) => {
            const { name } = workflow;
            return name === 'plan' || name === 'build'
              ? {
                  ...workflow,
                  describe: () => ({ ...workflow.describe(), settings: settingsDefinition(name) }),
                }
              : workflow;
          }),
          ...container
            .resolve('workflowRepositoryWorkflows')
            .load(env)
            .map((declared) =>
              catalogOnUse(declared.heading, () =>
                catalogGraphWorkflow(graphEngine, declared.load(), puni),
              ),
            ),
        ]),
    };
    catalogs.set(container, catalog);
  }
  return catalog;
}

/** Its opener closes it. */
function openPuniCall(container: PuniContainer, env: PuniServiceCallEnv) {
  return container.createChildContainer(['serviceEnv', 'workflowCatalog'], {
    serviceEnv: () => env,
    workflowCatalog: () => catalogOf(container),
  });
}

export function openPuniSdk(): { readonly puni: PuniSdk; close(): Promise<void> } {
  const container = createPuniContainer();
  return { puni: createPuniSdk(puniHostOf(container)), close: () => container.close() };
}

export function puniHostOf(container: PuniContainer) {
  return {
    openCall: (env: PuniServiceCallEnv) => openPuniCall(container, env),
    clock: container.resolve('clock'),
    puniVersion: puniProgram.version,
  };
}
