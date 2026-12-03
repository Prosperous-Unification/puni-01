import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import { advanceCommand, advanceParser } from './advance.command';
import type { PlanCommands } from './contract';
import { planAddCommand, planAddParser } from './plan-add.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['plan'] };

/**
 * The `plan` sub-group, parsed after its name. A bare `plan` yields a request to print the
 * sub-group's help.
 */
export const planParser = map(
  optional(
    or(
      command('add', planAddParser, {
        brief: message`File a plan in the records repository.`,
      }),
      command('advance', advanceParser, {
        brief: message`Take one reply of a plan and say where it leads.`,
      }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the plan group, by command path. */
export const planCommands: PlanCommands = {
  'navigator plan add': planAddCommand,
  'navigator plan advance': advanceCommand,
};
