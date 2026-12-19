import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniRecordCommandBindings } from './contract';
import { recordListCommandBinding, recordListParser } from './record-list.command';
import { recordStatusCommandBinding, recordStatusParser } from './record-status.command';
import { recordVersionsCommandBinding, recordVersionsParser } from './record-versions.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['record'] };

export const recordParser = map(
  optional(
    or(
      describedCommand('list', recordListParser, {
        brief: message`List the records of a kind, or only its current ones.`,
        description: message`Reads the records repository and prints each record of the kind with its date, digest, path and title. With --current it leaves out superseded records and those whose outcome is rejected, abandoned or conflict.`,
        examples: [
          {
            line: 'puni burokrat record list --kind plan --current',
            says: 'Lists the plans still in force.',
          },
          {
            line: 'puni burokrat record list --kind idea --json',
            says: 'Lists every idea as JSON.',
          },
        ],
      }),
      describedCommand('status', recordStatusParser, {
        brief: message`Give a record another status and move it to that status's directory.`,
        description: message`Moves the record in the records checkout to the directory of the new status, stamps who changed it and when, and prints its old and new path. A status it may not move to is refused, and so is confirming a structured plan draft that is not yet accepted.`,
        examples: [
          {
            line: 'puni burokrat record status nav/plans/010-draft/2026-01-01-example.md 020-confirmed',
            says: 'Confirms a draft plan.',
          },
          {
            line: 'puni burokrat record status nav/plans/2026-01-01-example.md 030-in-progress',
            says: 'Marks a confirmed plan in progress, its status directory left out.',
          },
        ],
      }),
      describedCommand('versions', recordVersionsParser, {
        brief: message`Print, by kind, the data schema names that filed records of every status hold.`,
        description: message`Reads every record of the records repository and prints, as JSON, the data schema names each kind holds, by version. A record it cannot read fails the command, so no list silently lacks a version. Use it to see which schema versions are still in use.`,
        examples: [
          {
            line: 'puni burokrat record versions',
            says: 'Prints the schema names in use, by kind.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const recordCommandBindings: PuniRecordCommandBindings = {
  'burokrat record list': recordListCommandBinding,
  'burokrat record status': recordStatusCommandBinding,
  'burokrat record versions': recordVersionsCommandBinding,
};
