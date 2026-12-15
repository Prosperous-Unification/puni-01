import { argument, map, message, object, string } from '@optique/core';
import type { PuniUiCommandBindings, PuniUiTestBrowserRequest } from './contract';

export const uiTestBrowserParser = map(
  object({
    project: argument(string({ metavar: 'PROJECT' }), {
      description: message`The project's name, as its project.json gives it.`,
    }),
  }),
  ({ project }): PuniUiTestBrowserRequest => ({ kind: 'dash ui test-browser', project }),
);

export const uiTestBrowserCommandBinding: PuniUiCommandBindings['dash ui test-browser'] = {
  input: ({ project }) => ({ project }),
  print: ({ exitCode }) => exitCode,
};
