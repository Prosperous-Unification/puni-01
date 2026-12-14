import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, map, message, object, string } from '@optique/core';
import type { PuniUiAddRequest, PuniUiCommandBindings } from './contract';

export const uiAddParser = map(
  object({
    component: argument(string({ metavar: 'COMPONENT' }), {
      description: message`The component's name in the shadcn registry, such as button.`,
    }),
  }),
  ({ component }): PuniUiAddRequest => ({ kind: 'dash ui add', component }),
);

export const uiAddCommandBinding: PuniUiCommandBindings['dash ui add'] = {
  input: ({ component }) => ({ component }),
  print({ files }, io) {
    for (const file of files) io.stdout(`${file}\n`);
    return puniExitCodes.done.code;
  },
};
