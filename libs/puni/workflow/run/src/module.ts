import { DiBag } from 'di-bag';
import { createReplyFiles } from './reply-files.resource';
import { createWorkflowRunServices } from './workflow-run.feature';

/**
 * The services of `puni workflow list`, `run`, `next` and `submit`; the host supplies its
 * workflow catalog, the workflow engine and the file system.
 */
export const workflowRunModule = DiBag.createBuilder()
  .withServices({ replyFiles: createReplyFiles })
  .withServices({ workflowRunServices: createWorkflowRunServices })
  .buildModule({
    exportedServiceKeys: ['workflowRunServices'],
    moduleLabel: 'puni-workflow-run',
  });
