import { RegistryMissing, type RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { resolve } from 'node:path';
import { defectCall, type Env, refuseCall, type Services } from '@puni-monorepo/shared-service';
import {
  type CatalogedWorkflow,
  type WorkflowCatalog,
  type WorkflowEngine,
  WorkflowRefused,
  WorkflowStateFailed,
} from '@puni-monorepo/shared-workflow';
import type {
  ReplyFiles,
  RepositoryWorkflowFiles,
  RepositoryWorkflows,
  WorkflowRunLeaves,
} from './contract';
import { ReplyFileUnreadable } from './failures';

/** The workflow of `catalog` named `name`, refused naming every one it has when there is none. */
async function findWorkflow(
  catalog: WorkflowCatalog,
  env: Env,
  name: string,
): Promise<CatalogedWorkflow> {
  const workflows = await catalog.list(env);
  const named = workflows.filter((workflow) => workflow.name === name);
  if (named.length > 1) {
    throw new WorkflowRefused({
      details: {
        reason: `the host lists the workflow ${name} ${String(named.length)} times; each name is one workflow`,
      },
    });
  }
  const [found] = named;
  if (found === undefined) {
    const known = workflows.map((workflow) => workflow.name).join(', ') || 'none';
    throw new WorkflowRefused({
      details: { reason: `there is no workflow ${name}; the workflows: ${known}` },
    });
  }
  return found;
}

/** The workflow whose run the state at `state` holds. */
function workflowOfRun(
  catalog: WorkflowCatalog,
  engine: WorkflowEngine,
  env: Env,
  state: string,
): Promise<CatalogedWorkflow> {
  return findWorkflow(catalog, env, engine.workflowOf(env, state));
}

/**
 * What `work` answers; a refused workflow, input, state path or step is thrown as `CallRefused`,
 * a state or reply file that cannot be read as `CallDefective`. Anything else propagates.
 */
async function answering<Output>(
  work: () => Promise<Output>,
): Promise<{ readonly output: Output }> {
  try {
    return { output: await work() };
  } catch (caught) {
    if (caught instanceof WorkflowRefused) return refuseCall(caught.message, caught);
    if (caught instanceof WorkflowStateFailed || caught instanceof ReplyFileUnreadable) {
      return defectCall(caught.message, caught);
    }
    throw caught;
  }
}

/**
 * The services of the workflow group. `workflow list` answers every workflow of the host, its
 * description and inputs. `workflow run` starts a run of the workflow its input names, its state
 * file relative to the call's workspace root, and answers where the run stands; an unknown
 * workflow is refused naming every one there is. `workflow next` continues the run its state file
 * holds. `workflow submit` reads the reply file, relative to the call's workspace root, and
 * submits it for the task of the run its state file holds. Each answer, a failed task or a refused
 * reply included, is output; the failures {@link answering} names are thrown.
 */
export function createWorkflowRunServices({
  workflowCatalog,
  workflowEngine,
  replyFiles,
}: {
  readonly workflowCatalog: WorkflowCatalog;
  readonly workflowEngine: WorkflowEngine;
  readonly replyFiles: ReplyFiles;
}): Services<WorkflowRunLeaves> {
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
          }),
        ),
    },
    'workflow next': {
      name: 'workflow next',
      run: async ({ input, env }) =>
        answering(async () =>
          (await workflowOfRun(workflowCatalog, workflowEngine, env, input.state)).next(
            env,
            input.state,
          ),
        ),
    },
    'workflow submit': {
      name: 'workflow submit',
      run: async ({ input, env }) =>
        answering(async () => {
          const workflow = await workflowOfRun(workflowCatalog, workflowEngine, env, input.state);
          const reply = replyFiles.read(resolve(env.workspace.root, input.replyFile));
          return workflow.submit(env, { state: input.state, task: input.task, reply });
        }),
    },
  };
}

/**
 * The workflows the governed repository of a call's workspace declares, as
 * {@link RepositoryWorkflowFiles} reads them; none outside a governed repository.
 */
export function createRepositoryWorkflows({
  checkoutRegistry,
  repositoryWorkflowFiles,
}: {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly repositoryWorkflowFiles: RepositoryWorkflowFiles;
}): RepositoryWorkflows {
  return {
    load(env) {
      let found;
      try {
        found = checkoutRegistry.locate(env.workspace.root);
      } catch (caught) {
        if (caught instanceof RegistryMissing) return [];
        throw caught;
      }
      return repositoryWorkflowFiles.load(checkoutRegistry.resolve(found, 'system-state').root);
    },
  };
}
