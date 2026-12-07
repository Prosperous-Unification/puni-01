import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniRecordCommandBindings } from './contract';
import { recordListCommandBinding, recordListParser } from './record-list.command';
import { recordStatusCommandBinding, recordStatusParser } from './record-status.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['record'] };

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
  (parsed) => parsed ?? helpRequest,
);

export const recordCommandBindings: PuniRecordCommandBindings = {
  'burokrat record list': recordListCommandBinding,
  'burokrat record status': recordStatusCommandBinding,
};
