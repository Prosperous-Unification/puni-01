import { argument, map, message, passThrough, seq, string } from '@optique/core';
import type { ExecRequest, ResourcesCommands } from './contract';

/**
 * `exec NAME COMMAND...`: the resource, then every later token, flags included, as the command;
 * a `--` directly after the name is dropped, so `exec NAME -- COMMAND...` passes a command
 * starting with `-`.
 */
export const execParser = map(
  seq(
    argument(string({ metavar: 'NAME' }), { description: message`The resource to run in.` }),
    passThrough({
      format: 'greedy',
      description: message`The command to run, with its arguments.`,
    }),
  ),
  ([name, command]): ExecRequest => ({ kind: 'dash resources exec', name, command }),
);

/**
 * The `resources exec` command: the service runs the command in the resource's worktree attached
 * to this terminal, never through a shell; this returns its exit code unchanged.
 */
export const execCommand: ResourcesCommands['dash resources exec'] = {
  input: ({ name, command }) => ({ name, command }),
  print: ({ exitCode }) => exitCode,
};
