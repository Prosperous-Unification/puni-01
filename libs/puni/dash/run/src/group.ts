import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniDashRunCommandBindings } from './contract';
import { dashRunLogCommandBinding, dashRunLogParser } from './run-log.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['run'] };

/**
 * The `run` group, parsed after its name. A bare `run` yields a request to print the group's
 * help.
 */
export const dashRunParser = map(
  optional(
    command('log', dashRunLogParser, {
      brief: message`Record a run's outcome as an assessment in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the run group, by command path. */
export const dashRunCommandBindings: PuniDashRunCommandBindings = {
  'dash run log': dashRunLogCommandBinding,
};
