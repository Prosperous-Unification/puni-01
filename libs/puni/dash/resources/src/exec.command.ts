import { argument, map, message, object, passThrough, string } from '@optique/core';
import type { PuniResourcesExecRequest, PuniResourcesCommandBindings } from './contract';

export const resourcesExecParser = map(
  object({
    name: argument(string({ metavar: 'NAME' }), { description: message`The resource to run in.` }),
    command: passThrough({
      format: 'greedy',
      description: message`The command to run, with its arguments.`,
    }),
  }),
  ({ name, command }): PuniResourcesExecRequest => ({
    kind: 'dash resources exec',
    name,
    command: command[0] === '--' ? command.slice(1) : command,
  }),
);

export const resourcesExecCommandBinding: PuniResourcesCommandBindings['dash resources exec'] = {
  input: ({ name, command }) => ({ name, command }),
  print: ({ exitCode }) => exitCode,
};
