import { command, map, message, optional } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { SkillsCommands } from './contract';
import { skillsInstallCommand, skillsInstallParser } from './install-skills.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['skills'] };

/** The `skills` subgroup. A bare `skills` yields its help request. */
export const skillsParser = map(
  optional(
    command('install', skillsInstallParser, {
      brief: message`Install the PUNI skills in this checkout.`,
    }),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the skills group, by command path. */
export const skillsCommands: SkillsCommands = {
  'burokrat skills install': skillsInstallCommand,
};
