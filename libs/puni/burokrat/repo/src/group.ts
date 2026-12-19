import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniRepoCommandBindings } from './contract';
import { repoInitParser, repoInitCommandBinding } from './repo-init.command';
import { repoUpgradeCommandBinding, repoUpgradeParser } from './repo-upgrade.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['repo'] };

export const repoParser = map(
  optional(
    or(
      describedCommand('init', repoInitParser, {
        brief: message`Create a governed repository here and its records repository beside it.`,
        description: message`Writes puni.json, AGENTS.md, CLAUDE.md, README.md and .gitignore into this directory, and AGENTS.md, CLAUDE.md and .gitignore into NAME-records beside it, pinned to the latest rules version. It runs no git and reaches no network; it prints the git commands that commit and push both once their GitHub repositories exist.`,
        examples: [
          {
            line: 'puni burokrat repo init --name example',
            says: 'Sets up example here and example-records beside it.',
          },
          {
            line: 'puni burokrat repo init --name example --owner example-org',
            says: 'Does the same for repositories of another GitHub owner.',
          },
        ],
      }),
      describedCommand('upgrade', repoUpgradeParser, {
        brief: message`Raise this repository's rules pin to the latest rules version, if it passes them.`,
        description: message`Replaces the rules section of AGENTS.md with the latest rules and judges both repositories as the upgrade would leave them. With no findings it raises the pin in puni.json; with findings it prints them, writes nothing and exits 1. Run it when burokrat check says a newer rules version is out.`,
        examples: [
          {
            line: 'puni burokrat repo upgrade',
            says: 'Raises the rules pin, or names what stops it.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const repoCommandBindings: PuniRepoCommandBindings = {
  'burokrat repo init': repoInitCommandBinding,
  'burokrat repo upgrade': repoUpgradeCommandBinding,
};
