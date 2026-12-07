import { argument, map, message, object, passThrough, string } from '@optique/core';
import type { PuniOpsK3sRequest, PuniOpsCommandBindings } from './contract';

/** Optique drops a `--` after the first argument; a first one starting with `-` needs `--`. */
export const opsK3sParser = map(
  object({
    first: argument(string({ metavar: 'KUBECTL_ARG' }), {
      description: message`The first argument of kubectl, such as get.`,
    }),
    rest: passThrough({ format: 'greedy', description: message`The rest of kubectl's arguments.` }),
  }),
  ({ first, rest }): PuniOpsK3sRequest => ({ kind: 'dash ops k3s', args: [first, ...rest] }),
);

export const opsK3sCommandBinding: PuniOpsCommandBindings['dash ops k3s'] = {
  input: ({ args }) => ({ args }),
  print: ({ exitCode }) => exitCode,
};
