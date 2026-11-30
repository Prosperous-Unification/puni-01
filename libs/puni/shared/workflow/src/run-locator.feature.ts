import { isAbsolute, resolve } from 'node:path';
import type { Env } from '@puni-monorepo/shared-service';
import type { FileSystem, GraphWorkflowEngine, WorkflowEngine } from './contract';

/** The first bytes of every SQLite database file. */
const sqliteHeader = 'SQLite format 3';

/**
 * Finds the workflow of a run kept by either engine until the cutover: a run in a SQLite file
 * is a run of a workflow on LangGraph and `graphWorkflowEngine` reads it; any other state,
 * missing included, goes to `workflowEngine`, which reads or refuses it.
 */
export function createWorkflowRunLocator({
  workflowEngine,
  graphWorkflowEngine,
  fileSystem,
}: {
  readonly workflowEngine: WorkflowEngine;
  readonly graphWorkflowEngine: GraphWorkflowEngine;
  readonly fileSystem: FileSystem;
}) {
  return {
    workflowOf(env: Env, state: string): string | Promise<string> {
      const path = isAbsolute(state) ? state : resolve(env.workspace.root, state);
      const isGraphRun =
        fileSystem.exists(path) && fileSystem.readText(path).startsWith(sqliteHeader);
      return isGraphRun
        ? graphWorkflowEngine.workflowOf(env, state)
        : workflowEngine.workflowOf(env, state);
    },
  };
}
