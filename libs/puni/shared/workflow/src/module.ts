import { DiBag } from 'di-bag';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createWorkflowRunLocator } from './run-locator.feature';

/**
 * The engine of workflows on LangGraph over the host's run stores, its instants from the host's
 * clock, and what finds the workflow of a run from its state file on the host's file system.
 */
export const workflowModule = DiBag.createBuilder()
  .withServices({ graphWorkflowEngine: createGraphWorkflowEngine })
  .withServices({ workflowRunLocator: createWorkflowRunLocator })
  .buildModule({
    exportedServiceKeys: ['graphWorkflowEngine', 'workflowRunLocator'],
    moduleLabel: 'puni-shared-workflow',
  });
