import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import { authCallCommandBinding, authCallParser } from './call.command';
import type { PuniDashAuthCommandBindings } from './contract';
import { authLoginCommandBinding, authLoginParser } from './login.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['auth'] };

/** The CLI side of R19's device flow: PUNI_ACTOR_KIND keeps its meaning beside it. */
export const authParser = map(
  optional(
    or(
      describedCommand('login', authLoginParser, {
        brief: message`Ask auth, by the device flow, for an agent token bound to this machine's key, and store it.`,
        description: message`Asks auth for a device code naming the agent, prints the address and code to confirm in the browser, and polls until the owner approves or refuses. On approval it stores only the agent token and the reference to this machine's key; a refusal or an expired code stores nothing and exits 1, naming it.`,
        examples: [
          {
            line: 'puni dash auth login --auth https://auth.example.test --client cli --resource https://mcp.example.test --scope "mcp:tools" --new-agent build-bot --targets org:example/mcp:tools',
            says: 'Asks for a token for a new agent named build-bot and stores it once approved.',
          },
        ],
      }),
      describedCommand('call', authCallParser, {
        brief: message`Call a tool of the resource the stored agent token is for, with a DPoP proof.`,
        description: message`Reads the agent token and key that puni dash auth login stored, calls the tool at the token's resource with a proof bound to that token, and prints the tool's answer. A refusal and a resource that does not answer exit 1, each named.`,
        examples: [
          {
            line: 'puni dash auth call whoami',
            says: 'Calls the whoami tool and prints who the token acts for.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const dashAuthCommandBindings: PuniDashAuthCommandBindings = {
  'dash auth login': authLoginCommandBinding,
  'dash auth call': authCallCommandBinding,
};
