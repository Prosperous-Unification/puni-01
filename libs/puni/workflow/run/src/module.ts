import { DiBag } from 'di-bag';
import { createJsonFiles } from './json-files.resource';
import { createRepositoryWorkflowFiles } from './repository-workflows.resource';
import { createRepositoryWorkflows, createWorkflowRunServices } from './workflow-run.feature';

/**
 * The services of `puni workflow list`, `describe`, `match`, `run`, `next`, `submit`, `sync`
 * and `status`; the host supplies its
 * workflow catalog, the workflow engine, the checkout registry, the file system and the workflow
 * modules. It also offers the workflows of a call's repository, for the host's catalog.
 */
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
