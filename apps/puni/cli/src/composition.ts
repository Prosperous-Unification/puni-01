import { burokratAdrModule } from '@puni-monorepo/burokrat-adr';
import { burokratAssessModule } from '@puni-monorepo/burokrat-assess';
import { burokratCheckModule } from '@puni-monorepo/burokrat-check';
import { burokratRecordModule } from '@puni-monorepo/burokrat-record';
import { burokratRepoModule } from '@puni-monorepo/burokrat-repo';
import { burokratReviewModule } from '@puni-monorepo/burokrat-review';
import { burokratSkillsModule } from '@puni-monorepo/burokrat-skills';
import { burokratWikiModule } from '@puni-monorepo/burokrat-wiki';
import { dashOpsModule } from '@puni-monorepo/dash-ops';
import { dashResourcesModule } from '@puni-monorepo/dash-resources';
import { dashRunModule } from '@puni-monorepo/dash-run';
import { navigatorInspectionModule } from '@puni-monorepo/navigator-inspection';
import { navigatorIntentModule } from '@puni-monorepo/navigator-intent';
import { navigatorPlanningModule } from '@puni-monorepo/navigator-planning';
import { judgeBuildable, navigatorPlanModule } from '@puni-monorepo/navigator-plan';
import { navigatorResearchModule } from '@puni-monorepo/navigator-research';
import {
  createBuildGit,
  createGitLeafBuilds,
  createAcpAgent,
  createClaudeCliAgent,
  createCodexCliAgent,
  nodeHostModule,
} from '@puni-monorepo/shared-adapters';
import { apiAgentNames, createApiChatAgent } from '@puni-monorepo/shared-adapters/api-agents';
import {
  checkoutModule,
  type ProjectSource,
  type SourceReader,
} from '@puni-monorepo/shared-checkout';
import shippedAgents from './shipped/AGENTS.md' with { type: 'text' };
import shippedRegistry from './shipped/puni.json' with { type: 'json' };
import {
  type CommandCatalog,
  listCommands,
  type ProgramSource,
} from '@puni-monorepo/shared-command';
import { nxModule } from '@puni-monorepo/shared-nx';
import { typescriptModule } from '@puni-monorepo/shared-typescript';
import { planningModule } from '@puni-monorepo/shared-planning';
import { recordsModule } from '@puni-monorepo/shared-records';
import { type Env, envOutsideCall, serviceModule } from '@puni-monorepo/shared-service';
import {
  assessment,
  findings,
  initRepo,
  inspect,
  intent,
  plan,
  planStressTest,
  review,
  quickPlan,
  build,
  createBuildHost,
} from '@puni-monorepo/workflow-builtins';
import {
  type AgentAdapterEntry,
  catalogGraphWorkflow,
  workflowAuthoring,
  workflowAuthoringSpecifier,
  type WorkflowCatalog,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { workflowRunModule } from '@puni-monorepo/workflow-run';
import { DiBag } from 'di-bag';
import type { InspectionExports } from '@puni-monorepo/navigator-inspection';
import type { IntentExports } from '@puni-monorepo/navigator-intent';
import type { PlanningRunExports } from '@puni-monorepo/navigator-planning';
import type { PlanExports } from '@puni-monorepo/navigator-plan';
import type { ResearchExports } from '@puni-monorepo/navigator-research';
import type { OpsExports } from '@puni-monorepo/dash-ops';
import type { RunExports } from '@puni-monorepo/dash-run';
import type { ResourcesExports } from '@puni-monorepo/dash-resources';
import type { CheckExports } from '@puni-monorepo/burokrat-check';
import type { WikiExports } from '@puni-monorepo/burokrat-wiki';
import type { RepoExports } from '@puni-monorepo/burokrat-repo';
import type { AdrExports } from '@puni-monorepo/burokrat-adr';
import type { RecordExports } from '@puni-monorepo/burokrat-record';
import type { AssessExports } from '@puni-monorepo/burokrat-assess';
import type { ReviewExports } from '@puni-monorepo/burokrat-review';
import type { SkillsExports } from '@puni-monorepo/burokrat-skills';
import type { WorkflowRunExports } from '@puni-monorepo/workflow-run';

import { puniProgram } from './root-parser';
import { createPuniSdk, type PuniSdk, type PuniServices } from './sdk';

/**
 * The agent names the ACP client is registered under, one entry each under `acp`: the client is
 * the same for every agent, and the name only says which agent a profile's command starts. An
 * agent not named here is added by naming it.
 */
const acpAgents = ['claude', 'codex', 'gemini'];

/** The services tables of every group, as `puniServices` merges them. */
type PuniServiceTables = PlanExports &
  InspectionExports &
  IntentExports &
  PlanningRunExports &
  ResearchExports &
  OpsExports &
  RunExports &
  ResourcesExports &
  CheckExports &
  WikiExports &
  RepoExports &
  AdrExports &
  RecordExports &
  AssessExports &
  ReviewExports &
  SkillsExports &
  WorkflowRunExports;

/**
 * The one `puni` graph: every module, and the host services they require over this machine.
 * Resolution is lazy, so a run builds only the services of its command. The map reads a
 * repository's projects through `projectSources`, one project source per build tool puni knows:
 * Nx; the check reads source files through `sourceReaders`, the source readers puni knows: those
 * of TypeScript and JavaScript. The program source is the program's version and the `AGENTS.md`
 * and owner of the repository it was built from, bundled with it so an installed `puni` reads no
 * checkout of its own. The env is a call's own: only
 * the child container a service call opens holds one.
 */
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
  ])
  .withInstalledModules([
    navigatorInspectionModule,
    navigatorIntentModule,
    navigatorPlanningModule,
    navigatorPlanModule,
    navigatorResearchModule,
    dashOpsModule,
    dashRunModule,
    dashResourcesModule,
    burokratCheckModule,
    burokratWikiModule,
    burokratRepoModule,
    burokratAdrModule,
    burokratRecordModule,
    burokratAssessModule,
    burokratReviewModule,
    burokratSkillsModule,
    workflowRunModule,
  ])
  .withServices({
    commandCatalog: (): CommandCatalog => ({ list: () => listCommands(puniProgram) }),
    projectSources: ({ nxProjectSource }: { nxProjectSource: ProjectSource }) => [nxProjectSource],
    sourceReaders: ({
      typescriptSourceReaders,
    }: {
      typescriptSourceReaders: readonly SourceReader[];
    }) => typescriptSourceReaders,
    programSource: (): ProgramSource => ({
      version: puniProgram.version,
      agents: shippedAgents,
      owner: shippedOwner(),
    }),
    serviceEnv: DiBag.providerWithLifetime({
      provider: envOutsideCall,
      lifetime: 'scoped:one-per-container',
    }),
    agentAdapters: (): readonly AgentAdapterEntry[] => [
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
      provider: (): WorkflowCatalog => ({ list: () => Promise.resolve([]) }),
      lifetime: 'scoped:one-per-container',
    }),
  })
  .withServices({
    puniServices: ({
      navigatorInspectionServices,
      navigatorInspectionRunServices,
      navigatorIntentServices,
      navigatorIntentRunServices,
      navigatorPlanningServices,
      navigatorPlanServices,
      navigatorPlanRunServices,
      navigatorResearchServices,
      dashOpsServices,
      dashRunServices,
      dashResourcesServices,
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
      ...navigatorInspectionServices,
      ...navigatorInspectionRunServices,
      ...navigatorIntentServices,
      ...navigatorIntentRunServices,
      ...navigatorPlanningServices,
      ...navigatorPlanServices,
      ...navigatorPlanRunServices,
      ...navigatorResearchServices,
      ...dashOpsServices,
      ...dashRunServices,
      ...dashResourcesServices,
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

/** Whether this process serves `@puni-01/puni/workflow` to the modules it loads. */
let served = false;

/**
 * Serves `@puni-01/puni/workflow` ({@link workflowAuthoringSpecifier}) to every module this process
 * loads from then on, as puni's own authoring API: a repository's workflow module, wherever it
 * lives and whatever it installs, builds its graph on the LangGraph this puni runs. Idempotent.
 */
export function serveWorkflowAuthoring(): void {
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

/**
 * A fresh container of {@link puniGraph}; its owner closes it. From then on the modules this
 * process loads get `@puni-01/puni/workflow` from this puni, as a repository's workflows and
 * `burokrat check` load them.
 */
export function createPuniContainer() {
  serveWorkflowAuthoring();
  return puniGraph.buildContainer();
}

/** A container of {@link puniGraph}. */
export type PuniContainer = ReturnType<typeof createPuniContainer>;

/**
 * The GitHub owner of the system-state repository `puni` was built from, as the `puni.json` it
 * bundles names it: the default owner of a repository pair it sets up.
 *
 * @throws Error when that `puni.json` names no system-state remote with an owner, a defect of the
 * build.
 */
function shippedOwner(): string {
  const remote = shippedRegistry['all-repos'].find((repo) => repo.type === 'system-state')?.remote;
  const owner = remote?.url.split('/').at(-2);
  if (owner === undefined || owner === '') {
    throw new Error('the puni.json puni ships names no system-state remote with an owner');
  }
  return owner;
}

/** The workflows each container runs, bound once to its engine and its own `puni.*` SDK. */
const catalogs = new WeakMap<PuniContainer, WorkflowCatalog>();

/**
 * The workflows `container` runs for a call: every workflow puni ships, then every workflow the
 * governed repository of the call's workspace declares, each bound to the engine and to the
 * `puni.*` SDK over `container`. Binding a shipped workflow checks the SDK has the shape it calls.
 */
function catalogOf(container: PuniContainer): WorkflowCatalog {
  let catalog = catalogs.get(container);
  if (catalog === undefined) {
    const graphEngine = container.resolve('graphWorkflowEngine');
    const puni = createPuniSdk(puniHostOf(container));
    const shipped = [
      catalogGraphWorkflow(graphEngine, initRepo, puni),
      catalogGraphWorkflow(graphEngine, findings, puni),
      catalogGraphWorkflow(graphEngine, assessment, puni),
      catalogGraphWorkflow(graphEngine, inspect, puni),
      catalogGraphWorkflow(graphEngine, intent, puni),
      catalogGraphWorkflow(graphEngine, plan, {
        ...puni,
        checkoutRegistry: container.resolve('checkoutRegistry'),
        reviewTemplates: container.resolve('reviewTemplates'),
      }),
      catalogGraphWorkflow(graphEngine, quickPlan, puni),
      catalogGraphWorkflow(graphEngine, planStressTest, {
        ...puni,
        checkoutRegistry: container.resolve('checkoutRegistry'),
        fileSystem: container.resolve('fileSystem'),
      }),
      catalogGraphWorkflow(graphEngine, build, {
        build: createBuildHost({
          checkoutRegistry: container.resolve('checkoutRegistry'),
          checkoutFiles: container.resolve('checkoutFiles'),
          recordsCatalog: container.resolve('recordsCatalog'),
          reviewTemplates: container.resolve('reviewTemplates'),
          judgeBuildable: (document) => judgeBuildable(document).map(({ reason }) => reason),
          git: createBuildGit(),
          leafBuilds: (options) =>
            createGitLeafBuilds({ ...options, sandboxes: container.resolve('runSandboxes') }),
        }),
      }),
      catalogGraphWorkflow(graphEngine, review, {
        ...puni,
        checkoutRegistry: container.resolve('checkoutRegistry'),
        fileSystem: container.resolve('fileSystem'),
        reviewTemplates: container.resolve('reviewTemplates'),
      }),
    ];
    catalog = {
      list: (env) =>
        Promise.resolve().then(() => [
          ...shipped,
          ...container
            .resolve('workflowRepositoryWorkflows')
            .load(env)
            .map((workflow) => catalogGraphWorkflow(graphEngine, workflow, puni)),
        ]),
    };
    catalogs.set(container, catalog);
  }
  return catalog;
}

/**
 * The container of one call in `container`: a child holding `env` and the workflows the
 * container runs, which its opener closes.
 */
export function openPuniCall(container: PuniContainer, env: Env) {
  return container.createChildContainer(['serviceEnv', 'workflowCatalog'], {
    serviceEnv: () => env,
    workflowCatalog: () => catalogOf(container),
  });
}

/** The `puni.*` SDK over a graph of its own, and a way to close that graph once done. */
export function openPuniSdk(): { readonly puni: PuniSdk; close(): Promise<void> } {
  const container = createPuniContainer();
  return { puni: createPuniSdk(puniHostOf(container)), close: () => container.close() };
}

/** The host leaves of `container` run in: a call per leaf, the host's clock and puni's version. */
export function puniHostOf(container: PuniContainer) {
  return {
    openCall: (env: Env) => openPuniCall(container, env),
    clock: container.resolve('clock'),
    puniVersion: puniProgram.version,
  };
}
