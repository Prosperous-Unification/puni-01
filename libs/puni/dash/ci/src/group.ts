import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniDashCiCommandBindings } from './contract';
import { ciVersionCommandBinding, ciVersionParser } from './version.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ci'] };

/** Every command the cluster's CI and GitHub's run is here, so CI runs no script of its own. */
export const dashCiParser = map(
  optional(
    command('version', ciVersionParser, {
      brief: message`Print the version of the commit checked out, marked when its tree has changes.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const dashCiCommandBindings: PuniDashCiCommandBindings = {
  'dash ci version': ciVersionCommandBinding,
};
