import { isAbsolute, resolve } from 'node:path';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniFileSystem, PuniGraphWorkflowEngine } from './contract';
import { refuseWorkflow } from './failures';

/** The first bytes of every SQLite database file. */
const sqliteHeader = 'SQLite format 3';

/**
 * Finds the workflow of the run a state file keeps. A run in a SQLite file is read by
 * `graphWorkflowEngine`. A missing file is refused, naming how to start a run there; any other
 * file is refused as a run of puni's earlier workflow engine, which this puni does not continue.
 */
export function createWorkflowRunLocator({
  graphWorkflowEngine,
  fileSystem,
}: {
  readonly graphWorkflowEngine: Pick<PuniGraphWorkflowEngine, 'workflowOf'>;
  readonly fileSystem: PuniFileSystem;
}) {
  return {
    workflowOf(env: PuniServiceCallEnv, state: string): Promise<string> {
      const path = isAbsolute(state) ? state : resolve(env.workspace.root, state);
      if (!fileSystem.exists(path)) {
        refuseWorkflow(`there is no run at ${path}; start one with workflow run`);
      }
      if (!fileSystem.readText(path).startsWith(sqliteHeader)) {
        refuseWorkflow(
          `${path} is not a run store: it holds a run of puni's earlier workflow engine, which this puni does not continue; start a new run with workflow run`,
        );
      }
      return graphWorkflowEngine.workflowOf(env, state);
    },
  };
}
