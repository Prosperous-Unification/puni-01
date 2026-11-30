import { DiBag } from 'di-bag';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createWorkflowEngine } from './workflow-engine.feature';
import { createWorkflowStates } from './workflow-states.resource';

/**
 * The workflow engine over state files on the host's file system, and the engine of workflows on
 * LangGraph over the host's run stores, their instants from the host's clock.
 */
export const workflowModule = DiBag.createBuilder()
  .withServices({ workflowStates: createWorkflowStates })
  .withServices({
    workflowEngine: createWorkflowEngine,
    graphWorkflowEngine: createGraphWorkflowEngine,
  })
  .buildModule({
    exportedServiceKeys: ['graphWorkflowEngine', 'workflowEngine'],
    moduleLabel: 'puni-shared-workflow',
  });
