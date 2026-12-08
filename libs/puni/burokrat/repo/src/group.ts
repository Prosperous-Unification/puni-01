import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniRepoCommandBindings } from './contract';
import { repoInitParser, repoInitCommandBinding } from './repo-init.command';
import { repoUpgradeCommandBinding, repoUpgradeParser } from './repo-upgrade.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['repo'] };

export const repoParser = map(
  optional(
    or(
      command('init', repoInitParser, {
        brief: message`Create a governed repository here and its records repository beside it.`,
      }),
      command('upgrade', repoUpgradeParser, {
        brief: message`Raise this repository's rules pin to the latest rules version, if it passes them.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const repoCommandBindings: PuniRepoCommandBindings = {
  'burokrat repo init': repoInitCommandBinding,
  'burokrat repo upgrade': repoUpgradeCommandBinding,
};
