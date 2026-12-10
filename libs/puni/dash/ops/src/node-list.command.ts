import { puniExitCodes } from '@puni-monorepo/shared-command';
import { choice, constant, message, object, option, withDefault } from '@optique/core';
import type { PuniOpsCommandBindings, PuniOpsListedNode } from './contract';

export const opsNodeListParser = object({
  kind: constant('dash ops node list'),
  inventory: withDefault(
    option('--inventory', choice(['records', 'test-vms'] as const, { metavar: 'INVENTORY' }), {
      description: message`List the records repository's inventory (the default), or the test VMs' one, which puni dash ops vm up writes.`,
    }),
    'records' as const,
  ),
  json: option('--json', { description: message`Print the nodes as JSON.` }),
});

/** What a node's release says: a test VM needs none, and a real node is applied only once released. */
function releaseOf(node: PuniOpsListedNode): string {
  if (node.test) return 'test VM';
  return node.released ? 'released' : 'not released';
}

export const opsNodeListCommandBinding: PuniOpsCommandBindings['dash ops node list'] = {
  input: ({ inventory }) => ({ inventory }),
  print(outcome, io, request) {
    if (request.json) {
      io.stdout(`${JSON.stringify(outcome, null, 2)}\n`);
      return puniExitCodes.done.code;
    }
    if (outcome.nodes.length === 0) {
      io.stdout(
        outcome.inventory === 'test-vms'
          ? 'no test VM is up: puni dash ops vm up starts one\n'
          : 'the inventory lists no node\n',
      );
      return puniExitCodes.done.code;
    }
    const width = Math.max(...outcome.nodes.map((node) => node.name.length));
    const typeWidth = Math.max(...outcome.nodes.map((node) => (node.type ?? '-').length));
    for (const node of outcome.nodes) {
      io.stdout(
        `${node.name.padEnd(width)}  ${(node.type ?? '-').padEnd(typeWidth)}  ${releaseOf(node)}\n`,
      );
    }
    return puniExitCodes.done.code;
  },
};
