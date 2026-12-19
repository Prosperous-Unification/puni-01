import { map, message, optional } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniDashRunCommandBindings } from './contract';
import { dashRunLogCommandBinding, dashRunLogParser } from './run-log.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['run'] };

export const dashRunParser = map(
  optional(
    describedCommand('log', dashRunLogParser, {
      brief: message`Record a run's outcome as an assessment in the records repository.`,
      description: message`Files an assessment record of the run in the records repository, its file name made from --title, under the directory of its status, 040-completed by default. Without --body-file its body is a heading of the title and empty Command, Outcome and Evidence sections to fill in.`,
      examples: [
        {
          line: 'puni dash run log --title "Converge of m1plat1" --topics ops,converge --summary "Nothing changed."',
          says: 'Record a run with an empty body to fill in.',
        },
        {
          line: 'puni dash run log --title "Converge of m1plat1" --topics ops --summary "The apply passed." --body-file run.md',
          says: 'Record a run whose body is already written.',
        },
      ],
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const dashRunCommandBindings: PuniDashRunCommandBindings = {
  'dash run log': dashRunLogCommandBinding,
};
