import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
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
      describedCommand('install', skillsInstallParser, {
        brief: message`Install the PUNI skills and route hooks: Claude Code's in this checkout, with its bundled skills off, and Codex's in your Codex home.`,
        description: message`Run it from the system-state checkout or the records checkout beside it: the skill goes in the state checkout only, and the records checkout gets just the hook that leads there. It prints each file it installed or updated, or says the skills are current. With --platform it installs for one harness only.`,
        examples: [
          {
            line: 'puni burokrat skills install',
            says: 'Installs the skill, and the route hooks of Claude Code and Codex.',
          },
          {
            line: 'puni burokrat skills install --platform codex',
            says: 'Installs the skill and route hook for Codex only.',
          },
        ],
      }),
      describedCommand('route', skillsRouteParser, {
        brief: message`Print what the route hook tells a Claude Code or Codex session: load the puni skill first.`,
        description: message`The prompt hook of Claude Code and Codex runs it before each prompt and adds what it prints to the session. In a checkout of a registered pair it names the skill files to load, or says what is missing and how to install it; in any other checkout it prints nothing.`,
        examples: [
          {
            line: 'puni burokrat skills route',
            says: 'Prints what a session in this checkout is told.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const skillsCommandBindings: PuniSkillsCommandBindings = {
  'burokrat skills install': skillsInstallCommandBinding,
  'burokrat skills route': skillsRouteCommandBinding,
};
