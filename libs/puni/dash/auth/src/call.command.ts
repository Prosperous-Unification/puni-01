import { argument, map, message, object, option, optional, string } from '@optique/core';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniAuthCallRequest, PuniDashAuthCommandBindings } from './contract';

export const authCallParser = map(
  object({
    tool: argument(string({ metavar: 'TOOL' }), {
      description: message`The MCP tool to call at the resource the agent token is for.`,
    }),
    arguments: optional(
      option('--arguments', string({ metavar: 'JSON' }), {
        description: message`The tool's arguments, as a JSON object.`,
      }),
    ),
    directory: optional(
      option('--directory', string({ metavar: 'DIRECTORY' }), {
        description: message`Where puni dash auth login kept the key and the credential, from the working directory where relative.`,
      }),
    ),
  }),
  (parsed): PuniAuthCallRequest => ({ kind: 'dash auth call', ...parsed }),
);

export const authCallCommandBinding: PuniDashAuthCommandBindings['dash auth call'] = {
  input: ({ tool, arguments: given, directory }) => ({ tool, arguments: given, directory }),
  print({ texts }, io) {
    for (const text of texts) io.stdout(`${text}\n`);
    return puniExitCodes.done.code;
  },
};
