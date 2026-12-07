import { DiBag } from 'di-bag';
import { createJsonFiles } from './json-files.resource';
import { createRepositoryWorkflowFiles } from './repository-workflows.resource';
import { createRepositoryWorkflows, createWorkflowRunServices } from './workflow-run.feature';

export const workflowRunModule = DiBag.createBuilder()
  .withServices({
    jsonFiles: createJsonFiles,
    repositoryWorkflowFiles: createRepositoryWorkflowFiles,
  })
  .withServices({ workflowRepositoryWorkflows: createRepositoryWorkflows })
  .withServices({ workflowRunServices: createWorkflowRunServices })
  .buildModule({
    exportedServiceKeys: ['workflowRepositoryWorkflows', 'workflowRunServices'],
    moduleLabel: 'puni-workflow-run',
  });
