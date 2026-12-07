import { DiBag } from 'di-bag';
import { createGraphWorkflowEngine } from './graph-engine.feature';
import { createWorkflowRunLocator } from './run-locator.feature';

export const workflowModule = DiBag.createBuilder()
  .withServices({ graphWorkflowEngine: createGraphWorkflowEngine })
  .withServices({ workflowRunLocator: createWorkflowRunLocator })
  .buildModule({
    exportedServiceKeys: ['graphWorkflowEngine', 'workflowRunLocator'],
    moduleLabel: 'puni-shared-workflow',
  });
