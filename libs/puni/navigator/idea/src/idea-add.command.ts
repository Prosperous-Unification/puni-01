import { merge, message, multiple, object, option, string } from '@optique/core';
import { createRecordAddParser, recordAddCommandBinding } from '@puni-monorepo/shared-records';
import type { PuniIdeaCommandBindings } from './contract';
import { ideaAdd } from './idea-add';

export const ideaAddParser = merge(
  createRecordAddParser(ideaAdd),
  object({
    due: option('--due', string({ metavar: 'DATE' }), {
      description: message`The day, YYYY-MM-DD, the idea is relevant again, or is checked and maybe dropped.`,
    }),
    conditions: multiple(
      option('--condition', string({ metavar: 'TEXT' }), {
        description: message`A condition under which the idea is a go, one a reader can check; repeat for each.`,
      }),
      { min: 1 },
    ),
  }),
);

/** The due day and conditions become the idea's data block, after the body: the one place they live. */
export const ideaAddCommandBinding: PuniIdeaCommandBindings['navigator idea add'] = {
  input: (request) => ({
    ...recordAddCommandBinding.input(request),
    due: request.due,
    conditions: request.conditions,
  }),
  print: (output, io, request) => recordAddCommandBinding.print(output, io, request),
};
