import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniSkillsCommandBindings } from './contract';
import {
  skillsInstallCommandBinding,
  skillsInstallParser,
  skillsRouteCommandBinding,
  skillsRouteParser,
} from './install-skills.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['skills'] };

export const skillsParser = map(
  optional(
    or(
      command('install', skillsInstallParser, {
        brief: message`Install the PUNI skills and route hooks: Claude Code's in this checkout, with its bundled skills off, and Codex's in your Codex home.`,
      }),
      command('route', skillsRouteParser, {
        brief: message`Print what the route hook tells a Claude Code or Codex session: load the puni skill first.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const skillsCommandBindings: PuniSkillsCommandBindings = {
  'burokrat skills install': skillsInstallCommandBinding,
  'burokrat skills route': skillsRouteCommandBinding,
};
