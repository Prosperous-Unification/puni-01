import { argument, map, message, object, passThrough, string } from '@optique/core';
import type { PuniOpsK3sRequest, PuniOpsCommandBindings } from './contract';

/**
 * `k3s KUBECTL_ARGS...`: at least one argument, then every later token, flags included, passed
 * to `k3s kubectl` as given. `k3s --help` prints its help; Optique drops a `--` directly after
 * the first argument, and a first argument starting with `-` needs a leading `--`
 * (`k3s -- -n kube-system get pods`).
 */
export const opsK3sParser = map(
  object({
    first: argument(string({ metavar: 'KUBECTL_ARG' }), {
      description: message`The first argument of kubectl, such as get.`,
    }),
    rest: passThrough({ format: 'greedy', description: message`The rest of kubectl's arguments.` }),
  }),
  ({ first, rest }): PuniOpsK3sRequest => ({ kind: 'dash ops k3s', args: [first, ...rest] }),
);

/**
 * The `ops k3s` command: the service runs `k3s kubectl` with the arguments on the node holding
 * the role `k3s-server`, attached to this terminal; this returns the remote exit code unchanged.
 */
export const opsK3sCommandBinding: PuniOpsCommandBindings['dash ops k3s'] = {
  input: ({ args }) => ({ args }),
  print: ({ exitCode }) => exitCode,
};
