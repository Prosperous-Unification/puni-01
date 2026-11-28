import { DiBag } from 'di-bag';
import { createCreateCommand } from './create.command';
import { createExecCommand } from './exec.command';
import { createListCommand } from './list.command';
import { createRemoveCommand } from './remove.command';
import {
  createCreateService,
  createExecService,
  createListService,
  createRemoveService,
  createResources,
} from './resources.feature';
import { createResourceWorktrees } from './worktrees.resource';

/** `puni dash resources`; the host supplies `checkoutRegistry`, `git`, `processRunner` and the env. */
export const dashResourcesModule = DiBag.createBuilder()
  .withServices({ resourceWorktrees: createResourceWorktrees })
  .withServices({ resources: createResources })
  .withServices({
    dashResourcesCreateService: createCreateService,
    dashResourcesListService: createListService,
    dashResourcesExecService: createExecService,
    dashResourcesRemoveService: createRemoveService,
  })
  .withServices({
    dashResourcesCreateCommand: createCreateCommand,
    dashResourcesListCommand: createListCommand,
    dashResourcesExecCommand: createExecCommand,
    dashResourcesRemoveCommand: createRemoveCommand,
  })
  .buildModule({
    exportedServiceKeys: [
      'dashResourcesCreateCommand',
      'dashResourcesListCommand',
      'dashResourcesExecCommand',
      'dashResourcesRemoveCommand',
      'dashResourcesCreateService',
      'dashResourcesListService',
      'dashResourcesExecService',
      'dashResourcesRemoveService',
    ],
    moduleLabel: 'puni-dash-resources',
  });
