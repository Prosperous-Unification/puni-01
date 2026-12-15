import { map, message, object, option, optional, string } from '@optique/core';
import type { PuniUiCommandBindings, PuniUiDesignSystemRequest } from './contract';

export const uiDesignSystemParser = map(
  object({
    title: optional(
      option('--title', string({ metavar: 'TITLE' }), {
        description: message`The title of the Design System; the design app has a default.`,
      }),
    ),
    out: optional(
      option('--out', string({ metavar: 'DIRECTORY' }), {
        description: message`Where to write the tree, read from the working directory; the design app has a default.`,
      }),
    ),
  }),
  ({ title, out }): PuniUiDesignSystemRequest => ({ kind: 'dash ui design-system', title, out }),
);

export const uiDesignSystemCommandBinding: PuniUiCommandBindings['dash ui design-system'] = {
  input: ({ title, out }) => ({ title, out }),
  print: ({ exitCode }) => exitCode,
};
