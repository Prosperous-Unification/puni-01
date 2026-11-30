import { DiBag } from 'di-bag';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createWorkflowRunLocator } from './run-locator.feature';
import { createWorkflowEngine } from './workflow-engine.feature';
import { createWorkflowStates } from './workflow-states.resource';

/**
 * The workflow engine over state files on the host's file system, the engine of workflows on
 * LangGraph over the host's run stores, their instants from the host's clock, and what finds a
 * run's workflow in either.
 */
export const workflowModule = DiBag.createBuilder()
  .withServices({ workflowStates: createWorkflowStates })
  .withServices({
    workflowEngine: createWorkflowEngine,
    graphWorkflowEngine: createGraphWorkflowEngine,
  })
  .withServices({ workflowRunLocator: createWorkflowRunLocator })
  .buildModule({
    exportedServiceKeys: ['graphWorkflowEngine', 'workflowEngine', 'workflowRunLocator'],
    moduleLabel: 'puni-shared-workflow',
  });
