import {
  PuniRegistryMissing,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { resolve } from 'node:path';
import {
  type PuniServiceCallSecrets,
  defectCall,
  type PuniServiceCallEnv,
  refuseCall,
  PuniSecretNotDeclared,
  type PuniServiceTable,
} from '@puni-monorepo/shared-service';
import {
  type PuniCatalogedWorkflow,
  judgeInputs,
  matchSteps,
  readStepManifest,
  type PuniRunStepProgress,
  type PuniWbsPlans,
  PuniWbsSyncFailed,
  type PuniWorkflowCatalog,
  PuniWorkflowRefused,
  PuniWorkflowStateFailed,
} from '@puni-monorepo/shared-workflow';
import type {
  PuniJsonFilesResource,
  PuniRepositoryWorkflowFilesResource,
  PuniRepositoryWorkflows,
  PuniRunLocator,
  PuniWorkflowGroupCommandSignatures,
} from './contract';
import { PuniJsonFileUnreadable } from './failures';

async function findWorkflow(
  catalog: PuniWorkflowCatalog,
  env: PuniServiceCallEnv,
  name: string,
): Promise<PuniCatalogedWorkflow> {
  const workflows = await catalog.list(env);
  const named = workflows.filter((workflow) => workflow.name === name);
  if (named.length > 1) {
    throw new PuniWorkflowRefused({
      details: {
        reason: `the host lists the workflow ${name} ${String(named.length)} times; each name is one workflow`,
      },
    });
  }
  const [found] = named;
  if (found === undefined) {
    const known = workflows.map((workflow) => workflow.name).join(', ') || 'none';
    throw new PuniWorkflowRefused({
      details: { reason: `there is no workflow ${name}; the workflows: ${known}` },
    });
  }
  return found;
}

async function workflowOfRun(
  catalog: PuniWorkflowCatalog,
  engine: PuniRunLocator,
  env: PuniServiceCallEnv,
  state: string,
): Promise<PuniCatalogedWorkflow> {
  return findWorkflow(catalog, env, await engine.workflowOf(env, state));
}

async function answering<Output>(
  work: () => Promise<Output>,
): Promise<{ readonly output: Output }> {
  try {
    return { output: await work() };
  } catch (caught) {
    if (caught instanceof PuniWorkflowRefused) return refuseCall(caught.message, caught);
    if (
      caught instanceof PuniWorkflowStateFailed ||
      caught instanceof PuniJsonFileUnreadable ||
      caught instanceof PuniWbsSyncFailed
    ) {
      return defectCall(caught.message, caught);
    }
    throw caught;
  }
}

function progressOf(jsonFiles: PuniJsonFilesResource, env: PuniServiceCallEnv, state: string) {
  const path = resolve(env.workspace.root, `${state}.progress.jsonl`);
  return (progress: PuniRunStepProgress): void => {
    jsonFiles.appendLine(path, progress);
  };
}

export function createWorkflowRunServices({
  workflowCatalog,
  workflowRunLocator,
  jsonFiles,
  wbsPlans,
  serviceSecrets,
}: {
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly workflowRunLocator: PuniRunLocator;
  readonly jsonFiles: PuniJsonFilesResource;
  readonly wbsPlans: PuniWbsPlans;
  readonly serviceSecrets: PuniServiceCallSecrets;
}): PuniServiceTable<PuniWorkflowGroupCommandSignatures> {
  const wbsApiKey = async () => {
    try {
      return await serviceSecrets.get('wbs');
    } catch (caught) {
      if (!(caught instanceof PuniSecretNotDeclared)) throw caught;
      return refuseCall(
        'the call declares no WBS API key as the secret wbs; on the command line, set PUNI_WBS_API_KEY',
      );
    }
  };
  return {
    'workflow list': {
      name: 'workflow list',
      run: ({ env }) =>
        answering(async () =>
          (await workflowCatalog.list(env)).map(({ name, description, inputs }) => ({
            name,
            description,
            inputs,
          })),
        ),
    },
    'workflow run': {
      name: 'workflow run',
      run: async ({ input, env }) =>
        answering(async () => {
          const workflow = await findWorkflow(workflowCatalog, env, input.name);
          let subject = input.subject;
          let runId: string | undefined;
          let expectedDefinitionDigest: string | undefined;
          const wbs = input.wbs ?? input.wbsNext;
          if (wbs !== undefined) {
            judgeInputs(workflow, input.inputs);
            const workPackageId = subject?.workPackageId ?? input.wbsNext?.workPackageId;
            if (workPackageId === undefined || wbsPlans.startStep === undefined)
              return refuseCall(
                'the guarded WBS workflow requires a work package and a runtime adapter',
              );
            expectedDefinitionDigest = workflow.describe().digest;
            const claimed = await wbsPlans.startStep(
              { mcpUrl: wbs.mcpUrl, apiKey: await wbsApiKey() },
              {
                workflow: workflow.name,
                definitionDigest: expectedDefinitionDigest,
                workPackageId,
                ...(input.wbs === undefined || subject === undefined
                  ? {}
                  : { node: { workItemId: subject.workItemId, stepId: input.wbs.stepId } }),
                personId: wbs.personId,
                ...(input.wbsBudget === undefined ? {} : { budget: input.wbsBudget }),
                journalPath: resolve(env.workspace.root, `${input.state}.wbs.sqlite`),
              },
            );
            if (claimed === null)
              return refuseCall('WBS has no ready Step for this workflow version');
            runId = claimed.runId;
            if (input.wbsNext !== undefined) {
              const { projectId, projectRevision } = input.wbsNext;
              subject = {
                projectId,
                projectRevision,
                workPackageId,
                workItemId: claimed.workItemId,
              };
            }
          }
          return workflow.start({
            inputs: input.inputs,
            env,
            state: input.state,
            subject,
            ...(runId === undefined ? {} : { runId, expectedDefinitionDigest }),
            profileChoice: input.profileChoice,
            sandbox: input.sandbox,
            observe: progressOf(jsonFiles, env, input.state),
          });
        }),
    },
    'workflow next': {
      name: 'workflow next',
      run: async ({ input, env }) =>
        answering(async () =>
          (await workflowOfRun(workflowCatalog, workflowRunLocator, env, input.state)).next(
            env,
            input.state,
            {
              ...(input.profileChoice === undefined ? {} : { profileChoice: input.profileChoice }),
              observe: progressOf(jsonFiles, env, input.state),
            },
          ),
        ),
    },
    'workflow submit': {
      name: 'workflow submit',
      run: async ({ input, env }) =>
        answering(async () => {
          const workflow = await workflowOfRun(
            workflowCatalog,
            workflowRunLocator,
            env,
            input.state,
          );
          const reply = jsonFiles.read(resolve(env.workspace.root, input.replyFile), 'the reply');
          return workflow.submit(
            env,
            {
              state: input.state,
              task: input.task,
              attempt: input.attempt,
              pause: input.pause,
              reply,
            },
            { observe: progressOf(jsonFiles, env, input.state) },
          );
        }),
    },
    'workflow sync': {
      name: 'workflow sync',
      run: async ({ input, env }) =>
        answering(async () => {
          const workflow = await workflowOfRun(
            workflowCatalog,
            workflowRunLocator,
            env,
            input.state,
          );
          const server = { mcpUrl: input.mcpUrl, apiKey: await wbsApiKey() };
          if (input.blocked === true) {
            if (wbsPlans.blockStep === undefined)
              return refuseCall('the WBS runtime adapter is unavailable');
            const { runId, subject } = await workflow.report(env, input.state);
            if (subject === undefined) return refuseCall('the run has no WBS work item');
            await wbsPlans.blockStep(server, {
              journalPath: resolve(env.workspace.root, `${input.state}.wbs.sqlite`),
              runId,
            });
            return {
              runId,
              workItemId: subject.workItemId,
              workPackageId: subject.workPackageId,
              commands: [],
              blocked: true,
            };
          }
          if (input.events === true) {
            if (wbsPlans.readStepEvents === undefined)
              return refuseCall('the WBS runtime adapter is unavailable');
            const { runId, subject } = await workflow.report(env, input.state);
            if (subject === undefined) return refuseCall('the run has no WBS work item');
            const transitions = await wbsPlans.readStepEvents(server, {
              journalPath: resolve(env.workspace.root, `${input.state}.wbs.sqlite`),
              runId,
              ...(input.renew === true ? { renew: true } : {}),
            });
            return {
              runId,
              workItemId: subject.workItemId,
              workPackageId: subject.workPackageId,
              commands: [],
              transitions,
            };
          }
          const explicitCompletion =
            input.head !== undefined && input.pullNumber !== undefined
              ? { head: input.head, pullNumber: input.pullNumber }
              : undefined;
          if (input.complete === true || explicitCompletion !== undefined) {
            if (wbsPlans.completeStep === undefined)
              return refuseCall('the WBS runtime adapter is unavailable');
            const report = await workflow.report(env, input.state);
            if (report.completed !== true || report.subject === undefined)
              return refuseCall(
                'complete the workflow successfully before submitting its WBS evidence',
              );
            const completion = explicitCompletion ?? report.wbsCompletion;
            if (completion === undefined)
              return refuseCall('the completed workflow has no retained WBS completion evidence');
            await wbsPlans.completeStep(server, {
              journalPath: resolve(env.workspace.root, `${input.state}.wbs.sqlite`),
              runId: report.runId,
              ...completion,
            });
            return {
              runId: report.runId,
              workItemId: report.subject.workItemId,
              workPackageId: report.subject.workPackageId,
              commands: [],
              completion,
            };
          }
          return workflow.syncToWbs(env, input.state, {
            readSteps: (workPackageId) => wbsPlans.readSteps(server, workPackageId),
            applyCommands: (workPackageId, commands) =>
              wbsPlans.applyCommands(server, workPackageId, commands),
          });
        }),
    },
    'workflow status': {
      name: 'workflow status',
      run: async ({ input, env }) =>
        answering(async () =>
          (await workflowOfRun(workflowCatalog, workflowRunLocator, env, input.state)).report(
            env,
            input.state,
          ),
        ),
    },
    'workflow cancel': {
      name: 'workflow cancel',
      run: async ({ input, env }) =>
        answering(async () => {
          const workflow = await workflowOfRun(
            workflowCatalog,
            workflowRunLocator,
            env,
            input.state,
          );
          await workflow.cancel(env, input.state, input.reason, {
            observe: progressOf(jsonFiles, env, input.state),
          });
          return workflow.report(env, input.state);
        }),
    },
    'workflow describe': {
      name: 'workflow describe',
      run: async ({ input, env }) =>
        answering(async () => (await findWorkflow(workflowCatalog, env, input.name)).describe()),
    },
    'workflow match': {
      name: 'workflow match',
      run: async ({ input, env }) =>
        answering(async () => {
          const workflow = await findWorkflow(workflowCatalog, env, input.name);
          const path = resolve(env.workspace.root, input.stepManifest);
          const read = readStepManifest(jsonFiles.read(path, 'the step manifest'));
          if ('problem' in read) {
            throw new PuniWorkflowRefused({
              details: { reason: `the step manifest ${path} ${read.problem}` },
            });
          }
          return matchSteps(workflow.describe(), read.manifest, input.workItemType);
        }),
    },
  };
}

export function createRepositoryWorkflows({
  checkoutRegistry,
  repositoryWorkflowFiles,
}: {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly repositoryWorkflowFiles: PuniRepositoryWorkflowFilesResource;
}): PuniRepositoryWorkflows {
  return {
    load(env) {
      let found;
      try {
        found = checkoutRegistry.locate(env.workspace.root);
      } catch (caught) {
        if (caught instanceof PuniRegistryMissing) return [];
        throw caught;
      }
      return repositoryWorkflowFiles.load(checkoutRegistry.resolve(found, 'system-state').root);
    },
  };
}
