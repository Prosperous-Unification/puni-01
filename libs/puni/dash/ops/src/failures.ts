import { remedyDefect } from '@puni-monorepo/shared-failures';
import { defineException } from 'application-exception';
import { nodeInventoryPath } from './nodes';

/**
 * The details every node inventory defect carries: the `check`-style rule, and the inventory's
 * path: `dash/ops/nodes.json` of the records repository, or the test VMs' `nodes.json`.
 */
interface InventoryDefect {
  readonly rule: 'ops.inventory';
  readonly path: string;
}

/** No node inventory in the records checkout; `file` is its absolute path. */
export const PuniNodeInventoryMissing = defineException({
  tag: 'puni/dash-ops/NodeInventoryMissing',
  message: ({ file }: InventoryDefect & { file: string }) => `${file} is missing`,
});

/** No test VMs' inventory, as no VM was ever started; `file` is where it would be. */
export const PuniTestInventoryMissing = defineException({
  tag: 'puni/dash-ops/TestInventoryMissing',
  message: ({ file }: InventoryDefect & { file: string }) =>
    `${file} is missing, so no test VM is up`,
});

/** A node inventory that is not valid; `file` is its absolute path. */
export const PuniNodeInventoryInvalid = defineException({
  tag: 'puni/dash-ops/NodeInventoryInvalid',
  message: ({ file, problem }: InventoryDefect & { file: string; problem: string }) =>
    `${file} ${problem}`,
});

/** A role a command needs on exactly one node that no node, or more than one, holds. */
export const PuniNodeRoleNotSingle = defineException({
  tag: 'puni/dash-ops/NodeRoleNotSingle',
  message: ({
    file,
    role,
    holders,
  }: InventoryDefect & { file: string; role: string; holders: readonly string[] }) =>
    `${file} gives the role ${role} to ${holders.length === 0 ? 'no node' : `${String(holders.length)} nodes (${holders.join(', ')})`}; exactly one node must hold it`,
});

/** The inventory defects and their remedies; a feature reports each as one `error:` line. */
export const opsDefects = [
  remedyDefect(
    PuniNodeInventoryMissing,
    () =>
      `add ${nodeInventoryPath} to the records repository: {"nodes": [{"name": "<node>", "ssh": "<alias from your SSH configuration>", "roles": ["k3s-server"]}]}`,
  ),
  remedyDefect(PuniTestInventoryMissing, () => 'start one with puni dash ops vm up NAME PORT'),
  remedyDefect(PuniNodeInventoryInvalid, ({ path }) => `correct ${path} as the message says`),
  remedyDefect(
    PuniNodeRoleNotSingle,
    ({ role }) => `give the role ${role} to exactly one node in ${nodeInventoryPath}`,
  ),
] as const;

/** A node name the inventory does not hold: a refused command line. */
export const PuniNodeUnknown = defineException({
  tag: 'puni/dash-ops/NodeUnknown',
  message: ({ name, known }: { name: string; known: readonly string[] }) =>
    known.length === 0
      ? `no node named ${name}; the inventory holds no nodes`
      : `no node named ${name}; the nodes are ${known.join(', ')}`,
});

/** A node converge was asked for whose inventory entry has no `type`, which chooses its playbook. */
export const PuniNodeTypeMissing = defineException({
  tag: 'puni/dash-ops/NodeTypeMissing',
  message: ({ name }: { name: string }) =>
    `the node ${name} has no type in its inventory, and the type chooses its playbook; add "type" to it`,
});

/**
 * A host that names no collector for converge's spans, or names one in a `telemetry.json` that
 * cannot be used: converge never runs untraced.
 */
export const PuniTelemetryCollectorMissing = defineException({
  tag: 'puni/dash-ops/CollectorMissing',
  message: ({ problem }: { problem: string }) => problem,
});

/** No `infra/ansible` in the repository a converge or a test VM was asked from; `path` is where. */
export const PuniAnsibleMissing = defineException({
  tag: 'puni/dash-ops/AnsibleMissing',
  message: ({ path }: { path: string }) =>
    `${path} is not a directory; converge and the test VMs run from the puni repository, which holds infra/ansible`,
});

/**
 * A converge step puni refuses before anything runs on the node: the playbooks or the vars file
 * could run something outside it, `infra/ansible` is not committed, or the node may not be changed.
 */
export const PuniConvergeRefused = defineException({
  tag: 'puni/dash-ops/ConvergeRefused',
  message: ({ reason }: { reason: string }) => reason,
});
