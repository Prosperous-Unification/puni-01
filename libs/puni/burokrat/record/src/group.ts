import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { RecordCommands } from './contract';
import { recordListCommand, recordListParser } from './record-list.command';
import { recordStatusCommand, recordStatusParser } from './record-status.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['record'] };

/**
 * The `record` group, parsed after its name. A bare `record` yields a request to print the
 * group's help.
 */
export const recordParser = map(
  optional(
    or(
      command('list', recordListParser, {
        brief: message`List the records of a kind, or only its current ones.`,
      }),
      command('status', recordStatusParser, {
        brief: message`Give a record another status and move it to that status's directory.`,
      }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the record group, by command path. */
export const recordCommands: RecordCommands = {
  'burokrat record list': recordListCommand,
  'burokrat record status': recordStatusCommand,
};
