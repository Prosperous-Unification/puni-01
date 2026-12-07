import {
  defectCall,
  type PuniServiceTable,
  serviceOf,
  unlessStopped,
} from '@puni-monorepo/shared-service';
import type {
  PuniResourceWorktreeManager,
  PuniResourcesCommandSignatures,
  PuniResourcesOutcome,
} from './contract';

function answer<Done>(outcome: PuniResourcesOutcome<Done>): Done {
  return unlessStopped(outcome).done;
}

export function createResourcesServices({
  resources,
}: {
  readonly resources: PuniResourceWorktreeManager;
}): PuniServiceTable<PuniResourcesCommandSignatures> {
  return {
    'dash resources create': serviceOf('dash resources create', (root, input) =>
      answer(resources.create(root, input.name, input.from)),
    ),
    'dash resources list': serviceOf('dash resources list', (root) => answer(resources.list(root))),
    'dash resources exec': serviceOf('dash resources exec', (root, input) => {
      const ran = answer(resources.exec(root, input.name, input.command));
      if (ran.kind === 'exited') return ran;
      return defectCall(`${input.command[0] ?? ''} could not start: ${ran.reason}`);
    }),
    'dash resources remove': serviceOf('dash resources remove', (root, input) =>
      answer(resources.remove(root, input.name, input.force)),
    ),
  };
}
