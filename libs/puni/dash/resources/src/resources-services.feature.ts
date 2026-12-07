import {
  defectCall,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type {
  PuniResourceWorktreeManager,
  PuniResourcesCommandSignatures,
  PuniResourcesOutcome,
} from './contract';

/**
 * The result of `outcome`. A refused command line is thrown as `PuniServiceCallRefused`; a failed
 * repository or git as `PuniServiceCallDefective`.
 */
function answer<Done>(outcome: PuniResourcesOutcome<Done>): Done {
  switch (outcome.kind) {
    case 'done':
      return outcome.done;
    case 'refused':
      return refuseCall(outcome.reason);
    case 'failed':
      return defectCall(outcome.reason);
  }
}

/**
 * The services of the resources group, each named by its command path and finding the
 * system-state repository from the call's workspace root. `dash resources exec` runs attached
 * to this terminal and answers the command's exit code; a command that could not start is
 * thrown as `PuniServiceCallDefective`.
 */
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
