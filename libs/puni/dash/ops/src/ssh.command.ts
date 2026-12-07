import { argument, map, message, object, passThrough, string } from '@optique/core';
import type { PuniOpsCommandBindings, PuniOpsSshRequest } from './contract';

/**
 * `ssh NODE [COMMAND...]`: the node, then every later token, flags included, as the command; a
 * `--` directly after the node is dropped, so `ssh NODE -- COMMAND...` passes a command starting
 * with `-`. `ssh --help` prints its help; after the node, `--help` belongs to the command.
 */
export const opsSshParser = map(
  object({
    node: argument(string({ metavar: 'NODE' }), {
      description: message`The node, by its name in the records repository's dash/ops/nodes.json.`,
    }),
    command: passThrough({
      format: 'greedy',
      description: message`The command to run on the node; with none, an interactive shell.`,
    }),
  }),
  ({ node, command }): PuniOpsSshRequest => ({
    kind: 'dash ops ssh',
    node,
    command: command[0] === '--' ? command.slice(1) : command,
  }),
);

/**
 * The `ops ssh` command: the service runs the command on the node, or opens a shell there,
 * attached to this terminal; this returns the remote exit code unchanged.
 */
export const opsSshCommandBinding: PuniOpsCommandBindings['dash ops ssh'] = {
  input: ({ node, command }) => ({ node, command }),
  print: ({ exitCode }) => exitCode,
};
