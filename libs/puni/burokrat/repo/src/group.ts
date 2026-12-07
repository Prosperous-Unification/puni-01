import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniRepoCommands } from './contract';
import { initParser, repoInitCommand } from './repo-init.command';
import { repoUpgradeCommand, upgradeParser } from './repo-upgrade.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['repo'] };

/**
 * The `repo` group, parsed after its name. A bare `repo` yields a request to print the group's
 * help.
 */
export const repoParser = map(
  optional(
    or(
      command('init', initParser, {
        brief: message`Create a governed repository here and its records repository beside it.`,
      }),
      command('upgrade', upgradeParser, {
        brief: message`Raise this repository's rules pin to the latest epoch, if it passes them.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the repo group, by command path. */
export const repoCommands: PuniRepoCommands = {
  'burokrat repo init': repoInitCommand,
  'burokrat repo upgrade': repoUpgradeCommand,
};
