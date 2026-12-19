import { integer, map, message, object, option, optional, or, string, url } from '@optique/core';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniAuthLoginRequest, PuniDashAuthCommandBindings } from './contract';

/** Space-separated, as OAuth's `scope` is. */
const wordsOf = (text: string | undefined) =>
  text?.split(/\s+/u).filter((word) => word !== '') ?? [];

const originOf = (address: URL) => address.origin;

export const authLoginParser = map(
  object({
    authUrl: option('--auth', url({ metavar: 'URL' }), {
      description: message`The origin of auth, which issues the token.`,
    }),
    client: option('--client', string({ metavar: 'CLIENT_ID' }), {
      description: message`The id of the client auth registered for this CLI's device requests.`,
    }),
    resource: option('--resource', url({ metavar: 'URL' }), {
      description: message`The resource the agent token is for, such as an MCP server's address.`,
    }),
    scope: option('--scope', string({ metavar: 'SCOPES' }), {
      description: message`The scopes asked for, separated by spaces.`,
    }),
    agent: or(
      map(
        option('--agent', string({ metavar: 'AGENT_ID' }), {
          description: message`An agent of yours the delegation is for.`,
        }),
        (existing) => ({ existing }),
      ),
      map(
        option('--new-agent', string({ metavar: 'NAME' }), {
          description: message`The name of a new agent the delegation makes.`,
        }),
        (newName) => ({ newName }),
      ),
    ),
    targets: optional(
      option('--targets', string({ metavar: 'TARGETS' }), {
        description: message`What the delegation reaches, such as org:ORG/mcp:SERVER, separated by spaces.`,
      }),
    ),
    lifetimeSeconds: optional(
      option('--lifetime', integer({ metavar: 'SECONDS', min: 1 }), {
        description: message`How long the delegation lasts; auth's default is 24 hours, its most 30 days.`,
      }),
    ),
    hostName: optional(
      option('--host-name', string({ metavar: 'NAME' }), {
        description: message`The name auth shows, as claimed, for this machine; its host name by default.`,
      }),
    ),
    directory: optional(
      option('--directory', string({ metavar: 'DIRECTORY' }), {
        description: message`Where the key and the credential are kept, from the working directory where relative; puni/auth under an absolute XDG_CONFIG_HOME, or ~/.config/puni/auth, by default.`,
      }),
    ),
  }),
  ({ authUrl, resource, targets, ...rest }): PuniAuthLoginRequest => ({
    kind: 'dash auth login',
    ...rest,
    authUrl: originOf(authUrl),
    resource: resource.href,
    targets: wordsOf(targets),
  }),
);

export const authLoginCommandBinding: PuniDashAuthCommandBindings['dash auth login'] = {
  input: (request) => ({
    authUrl: request.authUrl,
    client: request.client,
    resource: request.resource,
    scope: request.scope,
    agent: request.agent,
    targets: request.targets,
    lifetimeSeconds: request.lifetimeSeconds,
    hostName: request.hostName,
    directory: request.directory,
  }),
  print({ resource, credentialPath, expiresInSeconds }, io) {
    const lifetime =
      expiresInSeconds === undefined
        ? 'auth named no lifetime for it'
        : `it expires in ${String(expiresInSeconds)} seconds`;
    io.stdout(`Stored the agent token for ${resource} in ${credentialPath}; ${lifetime}.\n`);
    return puniExitCodes.done.code;
  },
};
