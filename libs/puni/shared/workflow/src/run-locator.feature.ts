import { isAbsolute, resolve } from 'node:path';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniFileSystem, PuniGraphWorkflowEngine } from './contract';
import { refuseWorkflow } from './failures';

const sqliteHeader = 'SQLite format 3';

/** A file that is not SQLite is refused as a run of puni's earlier workflow engine, which this puni does not continue. */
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
