import { argument, map, message, object, passThrough, string } from '@optique/core';
import type { PuniResourcesExecRequest, PuniResourcesCommandBindings } from './contract';

/**
 * `exec NAME COMMAND...`: the resource, then every later token, flags included, as the command;
 * a `--` directly after the name is dropped, so `exec NAME -- COMMAND...` passes a command
 * starting with `-`.
 */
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

/**
 * The `resources exec` command: the service runs the command in the resource's worktree attached
 * to this terminal, never through a shell; this returns its exit code unchanged.
 */
export const resourcesExecCommandBinding: PuniResourcesCommandBindings['dash resources exec'] = {
  input: ({ name, command }) => ({ name, command }),
  print: ({ exitCode }) => exitCode,
};
