import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import { advanceCommand, advanceParser } from './advance.command';
import { answerCommand, answerParser } from './answer.command';
import type { InspectionCommands } from './contract';

const helpRequest: HelpRequest = { kind: 'help', path: ['inspection'] };

/**
 * The `inspection` sub-group, parsed after its name. A bare `inspection` yields a request to print
 * the sub-group's help.
 */
export const inspectionParser = map(
  optional(
    or(
      command('advance', advanceParser, {
        brief: message`Take one reply of an inspection and say where it leads.`,
      }),
      command('answer', answerParser, {
        brief: message`Keep one answer of an inspection's owner.`,
      }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the inspection group, by command path. */
export const inspectionCommands: InspectionCommands = {
  'navigator inspection advance': advanceCommand,
  'navigator inspection answer': answerCommand,
};
