import { puniExitCodes } from '@puni-monorepo/shared-command';
import { choice, constant, message, object, option, string } from '@optique/core';
import { recordKinds } from '@puni-monorepo/shared-records';
import type { PuniRecordCommandBindings } from './contract';

/** All or none; no digest covers the schema name, so a rewrite that changes nothing else keeps them. */
export const recordMigrateParser = object({
  kind: constant('burokrat record migrate'),
  recordKind: option('--kind', choice(recordKinds, { metavar: 'KIND' }), {
    description: message`The kind of the records to rewrite.`,
  }),
  from: option('--from', string({ metavar: 'VERSION' }), {
    description: message`The schema name their data blocks hold now, as puni.plan/7.`,
  }),
  to: option('--to', string({ metavar: 'VERSION' }), {
    description: message`The schema name to rewrite them to, as puni.plan/8.`,
  }),
});

export const recordMigrateCommandBinding: PuniRecordCommandBindings['burokrat record migrate'] = {
  input: ({ recordKind, from, to }) => ({ kind: recordKind, from, to }),
  print(paths, io) {
    io.stdout(paths.length === 0 ? 'no records\n' : paths.map((path) => `${path}\n`).join(''));
    return puniExitCodes.done.code;
  },
};
