import { resolve } from 'node:path';
import type { Env } from '@puni-monorepo/shared-service';
import {
  type CatalogedWorkflow,
  type WorkflowCatalog,
  type WorkflowEngine,
  WorkflowRefused,
} from '@puni-monorepo/shared-workflow';
import type { ReplyFiles, WorkflowServices } from './contract';

/** The workflow of `catalog` named `name`, refused naming every one it has when there is none. */
function findWorkflow(catalog: WorkflowCatalog, name: string): CatalogedWorkflow {
  const workflows = catalog.list();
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
): CatalogedWorkflow {
  return findWorkflow(catalog, engine.workflowOf(env, state));
}

/** What a workflow service needs. */
interface WorkflowServiceRequirements {
  readonly workflowCatalog: WorkflowCatalog;
}

/** The service `workflow list` runs: every workflow of the host, its description and inputs. */
export function createListService({
  workflowCatalog,
}: WorkflowServiceRequirements): WorkflowServices['workflowListService'] {
  return {
    name: 'workflow list',
    run: () =>
      Promise.resolve({
        output: workflowCatalog
          .list()
          .map(({ name, description, inputs }) => ({ name, description, inputs })),
      }),
  };
}

/**
 * The service `workflow run` runs: it starts a run of the workflow its input names, its state
 * file relative to the call's workspace root, and answers where the run stands. An unknown
 * workflow is refused naming every one there is.
 */
export function createRunService({
  workflowCatalog,
}: WorkflowServiceRequirements): WorkflowServices['workflowRunService'] {
  return {
    name: 'workflow run',
    run: async ({ input, env }) => ({
      output: await findWorkflow(workflowCatalog, input.name).start({
        inputs: input.inputs,
        env,
        state: input.state,
      }),
    }),
  };
}

/** The service `workflow next` runs: it continues the run its state file holds. */
export function createNextService({
  workflowCatalog,
  workflowEngine,
}: WorkflowServiceRequirements & {
  readonly workflowEngine: WorkflowEngine;
}): WorkflowServices['workflowNextService'] {
  return {
    name: 'workflow next',
    run: async ({ input, env }) => ({
      output: await workflowOfRun(workflowCatalog, workflowEngine, env, input.state).next(
        env,
        input.state,
      ),
    }),
  };
}

/**
 * The service `workflow submit` runs: it reads the reply file, relative to the call's workspace
 * root, and submits it for the task of the run its state file holds.
 */
export function createSubmitService({
  workflowCatalog,
  workflowEngine,
  replyFiles,
}: WorkflowServiceRequirements & {
  readonly workflowEngine: WorkflowEngine;
  readonly replyFiles: ReplyFiles;
}): WorkflowServices['workflowSubmitService'] {
  return {
    name: 'workflow submit',
    run: async ({ input, env }) => {
      const workflow = workflowOfRun(workflowCatalog, workflowEngine, env, input.state);
      const reply = replyFiles.read(resolve(env.workspace.root, input.replyFile));
      return {
        output: await workflow.submit(env, { state: input.state, task: input.task, reply }),
      };
    },
  };
}
