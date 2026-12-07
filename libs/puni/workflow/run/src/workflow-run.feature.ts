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
