import { argument, map, message, multiple, object, string } from '@optique/core';
import type { PuniUiCommandBindings, PuniUiDesignCheckRequest } from './contract';

export const uiDesignCheckParser = map(
  object({
    paths: multiple(
      argument(string({ metavar: 'PATH' }), {
        description: message`A canvas file, .dc.html, .html or .css, or a directory holding them, read from the working directory.`,
      }),
      { min: 1 },
    ),
  }),
  ({ paths }): PuniUiDesignCheckRequest => ({ kind: 'dash ui design-check', paths }),
);

export const uiDesignCheckCommandBinding: PuniUiCommandBindings['dash ui design-check'] = {
  input: ({ paths }) => ({ paths }),
  print: ({ exitCode }) => exitCode,
};
