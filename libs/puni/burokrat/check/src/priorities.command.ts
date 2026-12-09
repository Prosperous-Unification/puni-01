import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, object } from '@optique/core';
import type { PuniCheckCommandBindings } from './contract';
import { formatPriorityFilter } from './test-priorities';

export const prioritiesParser = object({ kind: constant('burokrat priorities') });

export const prioritiesCommandBinding: PuniCheckCommandBindings['burokrat priorities'] = {
  input: () => ({}),
  print({ marking, levels, smoke }, io) {
    const head = `tag: ${marking.tag}\norder: ${marking.order}\nunsure: ${marking.unsure}\n`;
    const blocks = levels.map(
      ({ id, title, covers, examples }) =>
        `${id}: ${title}\n  ${covers}\n${examples.map((example) => `  - ${example}\n`).join('')}  run: ${formatPriorityFilter(id)}\n`,
    );
    const tail = `smoke: ${smoke.run}\n  runs ${smoke.runs}\n  ${smoke.when}\n  a file joins when ${smoke.choose}\n`;
    io.stdout([head, ...blocks, tail].join(''));
    return puniExitCodes.done.code;
  },
};
