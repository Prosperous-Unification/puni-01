import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniSkillsCommandBindings } from './contract';
import { skillsInstallCommandBinding, skillsInstallParser } from './install-skills.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['skills'] };

export const skillsParser = map(
  optional(
    command('install', skillsInstallParser, {
      brief: message`Install the PUNI skills in this checkout.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const skillsCommandBindings: PuniSkillsCommandBindings = {
  'burokrat skills install': skillsInstallCommandBinding,
};
