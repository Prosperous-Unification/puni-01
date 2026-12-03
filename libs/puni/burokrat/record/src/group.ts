import { command, map, message, optional } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { RecordCommands } from './contract';
import { recordListCommand, recordListParser } from './record-list.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['record'] };

/**
 * The `record` group, parsed after its name. A bare `record` yields a request to print the
 * group's help.
 */
export const recordParser = map(
  optional(
    command('list', recordListParser, {
      brief: message`List the records of a kind, or only its current ones.`,
    }),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the record group, by command path. */
export const recordCommands: RecordCommands = {
  'burokrat record list': recordListCommand,
};
