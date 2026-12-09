import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, choice, constant, message, object, string } from '@optique/core';
import { recordStatuses } from '@puni-monorepo/shared-records';
import type { PuniRecordCommandBindings } from './contract';

export const recordStatusParser = object({
  kind: constant('burokrat record status'),
  record: argument(string({ metavar: 'PATH' }), {
    description: message`The record's path in the records repository; its status's directory may be left out.`,
  }),
  status: argument(choice(recordStatuses, { metavar: 'STATUS' }), {
    description: message`The status the record is to have: one the status it has may move to.`,
  }),
});

export const recordStatusCommandBinding: PuniRecordCommandBindings['burokrat record status'] = {
  input: ({ record, status }) => ({ record, status }),
  print({ from, path }, io) {
    io.stdout(`${from} -> ${path}\n`);
    return puniExitCodes.done.code;
  },
};
