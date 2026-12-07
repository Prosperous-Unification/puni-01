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

/** The workflow of `catalog` named `name`, refused naming every one it has when there is none. */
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

/** The workflow whose run the state at `state` holds. */
async function workflowOfRun(
  catalog: PuniWorkflowCatalog,
  engine: PuniRunLocator,
  env: PuniServiceCallEnv,
  state: string,
): Promise<PuniCatalogedWorkflow> {
  return findWorkflow(catalog, env, await engine.workflowOf(env, state));
}

/**
 * What `work` answers; a refused workflow, input, state path or step is thrown as `PuniServiceCallRefused`,
 * a state or reply file that cannot be read as `PuniServiceCallDefective`. Anything else propagates.
 */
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

/**
 * Where a step or cancel of the run at `state` reports what its performed rounds do while they
 * run, and spans it could not send: a line of JSON each, appended to `<state>.progress.jsonl`
 * beside the state file, which a person follows as the run goes.
 */
function progressOf(jsonFiles: PuniJsonFilesResource, env: PuniServiceCallEnv, state: string) {
  const path = resolve(env.workspace.root, `${state}.progress.jsonl`);
  return (progress: PuniRunStepProgress): void => {
    jsonFiles.appendLine(path, progress);
  };
}

/**
 * The services of the workflow group. `workflow list` answers every workflow of the host, its
 * description and inputs. `workflow run` starts a run of the workflow its input names, its state
 * file relative to the call's workspace root, and answers where the run stands; an unknown
 * workflow is refused naming every one there is. `workflow next` continues the run its state file
 * holds. `workflow submit` reads the reply file, relative to the call's workspace root, and
 * submits it for the task of the run its state file holds. `workflow cancel` cancels the run its
 * state file holds and reports it. `workflow status` reports the run its
 * state file holds without changing it, `workflow describe` answers a workflow as data, and
 * `workflow match` matches its steps to those a step manifest file resolves, and `workflow sync`
 * posts what a run has done to its subject's work package through a WBS server's MCP endpoint,
 * its API key the call's secret `wbs`. Each
 * answer, a failed or blocked task or a refused reply included, is output; the failures
 * {@link answering} names are thrown.
 */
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
  /** The WBS API key the call's env declares as the secret `wbs`, refused naming how to declare it. */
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
        answering(async () =>
          (await findWorkflow(workflowCatalog, env, input.name)).start({
            inputs: input.inputs,
            env,
            state: input.state,
            subject: input.subject,
            profileChoice: input.profileChoice,
            sandbox: input.sandbox,
            observe: progressOf(jsonFiles, env, input.state),
          }),
        ),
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

/**
 * The workflows the governed repository of a call's workspace declares, as
 * {@link PuniRepositoryWorkflowFilesResource} reads them; none outside a governed repository.
 */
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
