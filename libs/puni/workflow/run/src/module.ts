import { DiBag } from 'di-bag';
import { createListCommand } from './list.command';
import { createNextCommand } from './next.command';
import { createReplyFiles } from './reply-files.resource';
import { createRunCommand } from './run.command';
import { createSubmitCommand } from './submit.command';
import {
  createListService,
  createNextService,
  createRunService,
  createSubmitService,
} from './workflow-run.feature';

/**
 * `puni workflow list`, `run`, `next` and `submit`; the host supplies its workflow catalog, the
 * workflow engine, the file system and the call's env.
 */
export const workflowRunModule = DiBag.createBuilder()
  .withServices({ replyFiles: createReplyFiles })
  .withServices({
    workflowListService: createListService,
    workflowRunService: createRunService,
    workflowNextService: createNextService,
    workflowSubmitService: createSubmitService,
  })
  .withServices({
    workflowListCommand: createListCommand,
    workflowRunCommand: createRunCommand,
    workflowNextCommand: createNextCommand,
    workflowSubmitCommand: createSubmitCommand,
  })
  .buildModule({
    exportedServiceKeys: [
      'workflowListCommand',
      'workflowRunCommand',
      'workflowNextCommand',
      'workflowSubmitCommand',
      'workflowListService',
      'workflowRunService',
      'workflowNextService',
      'workflowSubmitService',
    ],
    moduleLabel: 'puni-workflow-run',
  });
