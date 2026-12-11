import { constant, message, object, option, optional, string } from '@optique/core';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniIdeaCommandBindings } from './contract';

export const ideaDueParser = object({
  kind: constant('navigator idea due'),
  on: optional(
    option('--on', string({ metavar: 'DATE' }), {
      description: message`The day to judge by, YYYY-MM-DD (default: today in UTC).`,
    }),
  ),
  json: option('--json', { description: message`Print the ideas as JSON.` }),
});

export const ideaDueCommandBinding: PuniIdeaCommandBindings['navigator idea due'] = {
  input: ({ on }) => ({ on }),
  print(ideas, io, request) {
    if (request.json) io.stdout(`${JSON.stringify(ideas)}\n`);
    else if (ideas.length === 0) io.stdout('no ideas due\n');
    else {
      const lines = ideas.flatMap(({ due, path, title, asked, conditions }) => [
        `${due ?? 'no-due-day'} ${path} ${title}`,
        ...(asked === null ? [] : [`  asked: ${asked}`]),
        ...conditions.map(({ id, text }) => `  ${id}: ${text}`),
      ]);
      io.stdout(`${lines.join('\n')}\n`);
    }
    return puniExitCodes.done.code;
  },
};
