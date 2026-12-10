import { argument, map, message, object, passThrough, string } from '@optique/core';
import type { PuniOpsCommandBindings, PuniOpsSshRequest } from './contract';

/** A `--` directly after the node is dropped; after the node, `--help` belongs to the command. */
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
    kind: 'dash ops node ssh',
    node,
    command: command[0] === '--' ? command.slice(1) : command,
  }),
);

export const opsSshCommandBinding: PuniOpsCommandBindings['dash ops node ssh'] = {
  input: ({ node, command }) => ({ node, command }),
  print: ({ exitCode }) => exitCode,
};
