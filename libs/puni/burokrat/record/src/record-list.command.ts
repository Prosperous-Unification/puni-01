import { puniExitCodes } from '@puni-monorepo/shared-command';
import { choice, constant, message, object, option } from '@optique/core';
import { recordKinds } from '@puni-monorepo/shared-records';
import type { PuniRecordCommandBindings } from './contract';

export const recordListParser = object({
  kind: constant('burokrat record list'),
  recordKind: option('--kind', choice(recordKinds, { metavar: 'KIND' }), {
    description: message`The kind of the records to list.`,
  }),
  current: option('--current', {
    description: message`Leave out superseded records, and those whose outcome is rejected, abandoned or conflict.`,
  }),
  json: option('--json', { description: message`Print the records as JSON.` }),
});

export const recordListCommandBinding: PuniRecordCommandBindings['burokrat record list'] = {
  input: ({ recordKind, current }) => ({ kind: recordKind, current }),
  print(records, io, request) {
    const text = request.json
      ? JSON.stringify(records)
      : records.length === 0
        ? 'no records'
        : records
            .map(({ title, date, ref, path }) => `${date} ${ref.digest} ${path} ${title}`)
            .join('\n');
    io.stdout(`${text}\n`);
    return puniExitCodes.done.code;
  },
};
