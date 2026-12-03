import { command, map, message, optional } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import { advanceCommand, advanceParser } from './advance.command';
import type { IntentCommands } from './contract';

const helpRequest: HelpRequest = { kind: 'help', path: ['intent'] };

/**
 * The `intent` sub-group, parsed after its name. A bare `intent` yields a request to print the
 * sub-group's help.
 */
export const intentParser = map(
  optional(
    command('advance', advanceParser, {
      brief: message`Take one reply of an intent and say where it leads.`,
    }),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the intent group, by command path. */
export const intentCommands: IntentCommands = { 'navigator intent advance': advanceCommand };
