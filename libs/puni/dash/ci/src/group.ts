import { map, message, optional } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniDashCiCommandBindings } from './contract';
import { ciVersionCommandBinding, ciVersionParser } from './version.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ci'] };

/** Every command the cluster's CI and GitHub's run is here, so CI runs no script of its own. */
export const dashCiParser = map(
  optional(
    describedCommand('version', ciVersionParser, {
      brief: message`Print the version of the commit checked out, marked when its tree has changes.`,
      description: message`Prints the version of HEAD: its committer's day in UTC and the first eight characters of its id, such as 2026.12.14-a05afce5. A tree with changes, untracked files too, gets -dirty at the end, which marks it unreleasable. Every machine gives a commit the same version.`,
      examples: [
        { line: 'puni dash ci version', says: 'Print the version of the commit checked out.' },
      ],
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const dashCiCommandBindings: PuniDashCiCommandBindings = {
  'dash ci version': ciVersionCommandBinding,
};
