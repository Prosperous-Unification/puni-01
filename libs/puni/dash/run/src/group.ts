import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniDashRunCommandBindings } from './contract';
import { dashRunLogCommandBinding, dashRunLogParser } from './run-log.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['run'] };

export const dashRunParser = map(
  optional(
    command('log', dashRunLogParser, {
      brief: message`Record a run's outcome as an assessment in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const dashRunCommandBindings: PuniDashRunCommandBindings = {
  'dash run log': dashRunLogCommandBinding,
};
