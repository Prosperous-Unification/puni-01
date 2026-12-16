import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import { authCallCommandBinding, authCallParser } from './call.command';
import type { PuniDashAuthCommandBindings } from './contract';
import { authLoginCommandBinding, authLoginParser } from './login.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['auth'] };

/** The CLI side of R19's device flow: PUNI_ACTOR_KIND keeps its meaning beside it. */
export const authParser = map(
  optional(
    or(
      command('login', authLoginParser, {
        brief: message`Ask auth, by the device flow, for an agent token bound to this machine's key, and store it.`,
      }),
      command('call', authCallParser, {
        brief: message`Call a tool of the resource the stored agent token is for, with a DPoP proof.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const dashAuthCommandBindings: PuniDashAuthCommandBindings = {
  'dash auth login': authLoginCommandBinding,
  'dash auth call': authCallCommandBinding,
};
