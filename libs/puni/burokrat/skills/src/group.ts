import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniSkillsCommands } from './contract';
import { skillsInstallCommand, skillsInstallParser } from './install-skills.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['skills'] };

/** The `skills` subgroup. A bare `skills` yields its help request. */
export const skillsParser = map(
  optional(
    command('install', skillsInstallParser, {
      brief: message`Install the PUNI skills in this checkout.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the skills group, by command path. */
export const skillsCommands: PuniSkillsCommands = {
  'burokrat skills install': skillsInstallCommand,
};
