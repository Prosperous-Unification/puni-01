import {
  argument,
  constant,
  integer,
  message,
  object,
  option,
  optional,
  string,
} from '@optique/core';
import type { PuniOpsCommandBindings } from '../contract';

/**
 * `puni dash ops k9s [NODE]`. NODE with `--test-vm`, and `--read-only` with `--write`, parse, so
 * that the session refuses each pair naming both forms before anything runs.
 */
export const opsK9sParser = object({
  kind: constant('dash ops k9s'),
  node: optional(
    argument(string({ metavar: 'NODE' }), {
      description: message`The node, by its name in the records repository's dash/ops/nodes.json. Without it and --test-vm, the one node holding k3s-server, else the one node of type plat.`,
    }),
  ),
  testVm: optional(
    option('--test-vm', string({ metavar: 'NAME' }), {
      description: message`Open the test VM NAME, from the test VMs' inventory that puni dash ops vm up writes, rather than a node of the records.`,
    }),
  ),
  port: optional(
    option('--port', integer({ metavar: 'PORT', min: 1024, max: 65535 }), {
      description: message`The local port on 127.0.0.1 that forwards to the node's k3s API. The default is a free one.`,
    }),
  ),
  readOnly: option('--read-only', {
    description: message`Run k9s with --readonly, as it runs on a real node by default; on a test machine k9s may change the cluster unless this is given.`,
  }),
  write: option('--write', {
    description: message`Run k9s able to change a real node's cluster, which it reads only by default; a test machine's it may change anyway.`,
  }),
  kubeconfigOnly: option('--kubeconfig-only', {
    description: message`Run no k9s: print the export line of a kubeconfig that reaches the cluster for other tools, such as kubectl, and hold the forward open until stopped with Ctrl-C.`,
  }),
});

export const opsK9sCommandBinding: PuniOpsCommandBindings['dash ops k9s'] = {
  input: ({ node, testVm, port, readOnly, write, kubeconfigOnly }) => ({
    readOnly,
    write,
    kubeconfigOnly,
    ...(node === undefined ? {} : { node }),
    ...(testVm === undefined ? {} : { testVm }),
    ...(port === undefined ? {} : { port }),
  }),
  print: ({ exitCode }) => exitCode,
};
