import { choice, constant, message, object, option } from '@optique/core';
import { recordKinds } from '@puni-monorepo/shared-records';
import type { PuniRecordCommandBindings } from './contract';

/** `list --kind KIND [--current] [--json]`: the records of one kind. */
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

/**
 * Prints each record as `<date> <digest> <path> <title>`, sorted by path, or `no records`; with
 * `--json` the output as JSON.
 */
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
    return 0;
  },
};
