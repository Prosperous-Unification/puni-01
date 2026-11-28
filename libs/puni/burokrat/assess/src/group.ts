import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { AssessCommands } from './contract';
import { outcomesCommand, outcomesParser } from './outcomes.command';
import { templatesCommand, templatesParser } from './templates.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['assess'] };

/**
 * The `assess` group, parsed after its name. A bare `assess` yields a request to print the
 * group's help.
 */
export const assessParser = map(
  optional(
    or(
      command('outcomes', outcomesParser, {
        brief: message`Say what the agent work of a period cost per accepted outcome.`,
      }),
      command('templates', templatesParser, {
        brief: message`List versioned assessment criteria maps.`,
      }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the assess group, by command path. */
export const assessCommands: AssessCommands = {
  'burokrat assess templates': templatesCommand,
  'burokrat assess outcomes': outcomesCommand,
};
