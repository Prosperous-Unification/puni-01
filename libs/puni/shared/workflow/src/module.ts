import { DiBag } from 'di-bag';
import { createWorkflowEngine } from './workflow-engine.feature';
import { createWorkflowStates } from './workflow-states.resource';

/** The workflow engine over state files on the host's file system, its instants from the host's clock. */
export const workflowModule = DiBag.createBuilder()
  .withServices({ workflowStates: createWorkflowStates })
  .withServices({ workflowEngine: createWorkflowEngine })
  .buildModule({ exportedServiceKeys: ['workflowEngine'], moduleLabel: 'puni-shared-workflow' });
