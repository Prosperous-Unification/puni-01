import { command, map, message, optional } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { PlanCommands } from './contract';
import { planAddCommand, planAddParser } from './plan-add.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['plan'] };

/**
 * The `plan` sub-group, parsed after its name. A bare `plan` yields a request to print the
 * sub-group's help.
 */
export const planParser = map(
  optional(
    command('add', planAddParser, {
      brief: message`File a plan in the records repository.`,
    }),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the plan group, by command path. */
export const planCommands: PlanCommands = {
  'navigator plan add': planAddCommand,
};
