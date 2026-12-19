import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import { uiAddCommandBinding, uiAddParser } from './add.command';
import type { PuniUiCommandBindings } from './contract';
import { uiDesignCheckCommandBinding, uiDesignCheckParser } from './design-check.command';
import { uiDesignSystemCommandBinding, uiDesignSystemParser } from './design-system.command';
import { uiTestBrowserCommandBinding, uiTestBrowserParser } from './test-browser.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ui'] };

export const uiParser = map(
  optional(
    or(
      describedCommand('add', uiAddParser, {
        brief: message`Add a shadcn component to the UI kit.`,
        description: message`Runs shadcn on a copy of the kit, libs/puni/ui/kit, adds the new files to the kit, relinks their imports to the kit's own, and prints each file it added. It changes no existing file, and refuses a component the kit already has.`,
        examples: [
          { line: 'puni dash ui add button', says: 'Add the button component to the kit.' },
        ],
      }),
      describedCommand('test-browser', uiTestBrowserParser, {
        brief: message`Run the browser tests of a project.`,
        description: message`Runs bun test on the project's *.browser.test.ts and *.browser.test.tsx files under its src, from the project's directory, and exits with bun's exit code. It fails when the project has no browser test.`,
        examples: [
          {
            line: 'puni dash ui test-browser puni-ui-kit',
            says: "Run the UI kit's browser tests.",
          },
        ],
      }),
      describedCommand('design-system', uiDesignSystemParser, {
        brief: message`Write the Design System tree Claude Design reads.`,
        description: message`Runs the design app's program from the repository's root, which builds the kit's bundle, tokens and component cards and writes them under --out, by default dist/apps/puni/ui/design/system. Every check runs before anything is written, so a failing check writes nothing.`,
        examples: [
          { line: 'puni dash ui design-system', says: 'Write the tree to its default directory.' },
          {
            line: 'puni dash ui design-system --title "PUNI UI" --out design-system',
            says: 'Write it under design-system with the title PUNI UI.',
          },
        ],
      }),
      describedCommand('design-check', uiDesignCheckParser, {
        brief: message`Check a canvas's artboards against the kit's design rules.`,
        description: message`Reads each canvas file the paths name, or the .html and .css files under a directory, leaving out a canvas's ds/ folder. It prints each finding and exits 1, or a summary and exits 0 when every checked design rule holds.`,
        examples: [
          {
            line: 'puni dash ui design-check project',
            says: 'Check every artboard of the canvas under project.',
          },
        ],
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
