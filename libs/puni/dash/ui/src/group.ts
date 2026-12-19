import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import { uiAddCommandBinding, uiAddParser } from './add.command';
import type { PuniUiCommandBindings } from './contract';
import { uiDesignCheckCommandBinding, uiDesignCheckParser } from './design-check.command';
import { uiDesignSystemCommandBinding, uiDesignSystemParser } from './design-system.command';
import { uiTestBrowserCommandBinding, uiTestBrowserParser } from './test-browser.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ui'] };

export const uiParser = map(
  optional(
    or(
      command('add', uiAddParser, {
        brief: message`Add a shadcn component to the UI kit.`,
      }),
      command('test-browser', uiTestBrowserParser, {
        brief: message`Run the browser tests of a project.`,
      }),
      command('design-system', uiDesignSystemParser, {
        brief: message`Write the Design System tree Claude Design reads.`,
      }),
      command('design-check', uiDesignCheckParser, {
        brief: message`Check a canvas's artboards against the kit's design rules.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const uiCommandBindings: PuniUiCommandBindings = {
  'dash ui add': uiAddCommandBinding,
  'dash ui test-browser': uiTestBrowserCommandBinding,
  'dash ui design-system': uiDesignSystemCommandBinding,
  'dash ui design-check': uiDesignCheckCommandBinding,
};
