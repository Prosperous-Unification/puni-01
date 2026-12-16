import { remedyDefect } from '@puni-monorepo/shared-failures';
import { defineException } from 'application-exception';
import { nodeInventoryPath } from './nodes';

interface InventoryDefect {
  readonly rule: 'ops.inventory';
  readonly path: string;
}

export const PuniNodeInventoryMissing = defineException({
  tag: 'puni/dash-ops/NodeInventoryMissing',
  message: ({ file }: InventoryDefect & { file: string }) => `${file} is missing`,
});

export const PuniTestInventoryMissing = defineException({
  tag: 'puni/dash-ops/TestInventoryMissing',
  message: ({ file }: InventoryDefect & { file: string }) =>
    `${file} is missing, so no test VM is up`,
});

export const PuniNodeInventoryInvalid = defineException({
  tag: 'puni/dash-ops/NodeInventoryInvalid',
  message: ({ file, problem }: InventoryDefect & { file: string; problem: string }) =>
    `${file} ${problem}`,
});

export const PuniNodeRoleNotSingle = defineException({
  tag: 'puni/dash-ops/NodeRoleNotSingle',
  message: ({
    file,
    role,
    holders,
  }: InventoryDefect & { file: string; role: string; holders: readonly string[] }) =>
    `${file} gives the role ${role} to ${holders.length === 0 ? 'no node' : `${String(holders.length)} nodes (${holders.join(', ')})`}; exactly one node must hold it`,
});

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

export const PuniNodeUnknown = defineException({
  tag: 'puni/dash-ops/NodeUnknown',
  message: ({ name, known }: { name: string; known: readonly string[] }) =>
    known.length === 0
      ? `no node named ${name}; the inventory holds no nodes`
      : `no node named ${name}; the nodes are ${known.join(', ')}`,
});

export const PuniNodeTypeMissing = defineException({
  tag: 'puni/dash-ops/NodeTypeMissing',
  message: ({ name }: { name: string }) =>
    `the node ${name} has no type in its inventory, and the type chooses its playbook; add "type" to it`,
});

/** Converge never runs untraced. */
export const PuniTelemetryCollectorMissing = defineException({
  tag: 'puni/dash-ops/CollectorMissing',
  message: ({ problem }: { problem: string }) => problem,
});

export const PuniAnsibleMissing = defineException({
  tag: 'puni/dash-ops/AnsibleMissing',
  message: ({ path }: { path: string }) =>
    `${path} is not a directory; converge and the test VMs run from the puni repository, which holds infra/ansible`,
});

export const PuniConvergeRefused = defineException({
  tag: 'puni/dash-ops/ConvergeRefused',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniCertificateRefused = defineException({
  tag: 'puni/dash-ops/CertificateRefused',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniContainerImageFailed = defineException({
  tag: 'puni/dash-ops/ContainerImageFailed',
  message: ({ reason }: { reason: string }) => reason,
});

/** The temporary remote Docker host of remote-fixture.test-host.ts is Docker-in-Docker. */
export const PuniRemoteFixtureUnprivileged = defineException({
  tag: 'puni/dash-ops/RemoteFixtureUnprivileged',
  message: ({ reason }: { reason: string }) =>
    `the remote fixture needs a Docker that runs privileged containers, for Docker-in-Docker, and ${reason}`,
});

export const PuniRemoteFixtureNotStarted = defineException({
  tag: 'puni/dash-ops/RemoteFixtureNotStarted',
  message: ({ reason }: { reason: string }) => `the remote fixture did not start: ${reason}`,
});

export const PuniRemoteFixtureLeft = defineException({
  tag: 'puni/dash-ops/RemoteFixtureLeft',
  message: ({ left }: { left: string }) => `removing the remote fixture left ${left}`,
});

export const PuniTestVmFailed = defineException({
  tag: 'puni/dash-ops/TestVmFailed',
  message: ({ reason }: { reason: string }) => reason,
});

/** A meminfo with no MemAvailable: how much memory is free cannot be told, so nothing starts. */
export const PuniHostMemoryUnreadable = defineException({
  tag: 'puni/dash-ops/HostMemoryUnreadable',
  message: ({ path }: { path: string }) =>
    `${path} says no MemAvailable, so how much memory this host has free is unknown`,
});

/** The host-wide memory lock, still held by a live owner when the wait for it ended. */
export const PuniHostMemoryLockHeld = defineException({
  tag: 'puni/dash-ops/HostMemoryLockHeld',
  message: ({
    path,
    owner,
    waitedSeconds,
  }: {
    path: string;
    owner: string;
    waitedSeconds: number;
  }) =>
    `${path} is still held by ${owner} after ${String(waitedSeconds)} s; wait for that start to end, or end that process`,
});

/** A test VM larger than the memory this host has free, refused before it starts. */
export const PuniTestVmHostShort = defineException({
  tag: 'puni/dash-ops/TestVmHostShort',
  message: ({ name, neededGiB, freeGiB }: { name: string; neededGiB: number; freeGiB: number }) =>
    `the test VM ${name} needs ${String(neededGiB)} GiB of memory and this host has ${freeGiB.toFixed(1)} GiB free; free some, or test on a larger host`,
});

/** `puni dash ops k9s` with no NODE, and no single node to choose by role, then by type. */
export const PuniK9sNodeUnchosen = defineException({
  tag: 'puni/dash-ops/K9sNodeUnchosen',
  message: ({
    role,
    holders,
    type,
    typed,
  }: {
    readonly role: string;
    readonly holders: readonly string[];
    readonly type: string;
    readonly typed: readonly string[];
  }) =>
    `no NODE was named, and neither one node holds ${role} (${holders.join(', ') || 'none does'}) nor one node is of type ${type} (${typed.join(', ') || 'none is'}); name the node: puni dash ops k9s NODE`,
});

/**
 * The SSH master of a k9s session, still open or not known to be closed after `ssh -O exit`, so
 * the private directory of its control socket is kept; the kubeconfig in it is already removed.
 */
export const PuniK9sMasterKept = defineException({
  tag: 'puni/dash-ops/K9sMasterKept',
  message: ({
    node,
    state,
    directory,
    close,
  }: {
    readonly node: string;
    readonly state: 'alive' | 'unknown';
    readonly directory: string;
    readonly close: string;
  }) =>
    `the SSH connection to ${node} is ${state === 'alive' ? 'still open' : 'not known to be closed'} after ssh -O exit, so ${directory} is kept, holding only its control socket; close it with: ${close}`,
});

export const PuniOpsCommandUnstarted = defineException({
  tag: 'puni/dash-ops/OpsCommandUnstarted',
  message: ({ command, reason }: { command: string; reason: string }) =>
    `${command} could not start: ${reason}`,
});

export const PuniOpsCommandFailed = defineException({
  tag: 'puni/dash-ops/OpsCommandFailed',
  message: ({
    command,
    exitCode,
    said,
  }: {
    command: string;
    exitCode: number | null;
    said: string;
  }) => `${command} exited ${String(exitCode)}: ${said}`,
});

export const PuniRoleConstantsNotMapping = defineException({
  tag: 'puni/dash-ops/RoleConstantsNotMapping',
  message: ({ path }: { readonly path: string }) =>
    `${path} does not define its constants as a mapping`,
});

/** A case file under `infra/ansible/tests` that verify cannot read, naming the field. */
export const PuniCaseFileInvalid = defineException({
  tag: 'puni/dash-ops/CaseFileInvalid',
  message: ({ file, problem }: { readonly file: string; readonly problem: string }) =>
    `${file}: ${problem}`,
});

/** A file of infra/ansible that `puni dash ops vm test` reads and does not find. */
export const PuniInfraTestFileMissing = defineException({
  tag: 'puni/dash-ops/InfraTestFileMissing',
  message: ({ path }: { readonly path: string }) =>
    `${path} is missing, and puni dash ops vm test reads it to test a node type`,
});
