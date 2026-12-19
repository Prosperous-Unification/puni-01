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

/** A services command asked for a remote target, which no services command reaches yet. */
export const PuniServiceTargetRemote = defineException({
  tag: 'puni/dash-ops/ServiceTargetRemote',
  message: ({ target }: { target: string }) =>
    `the service target ${target} is remote, and puni dash ops services runs only on the target local until a remote can be probed; use --target local`,
});

/** A target's lock, still held by a live owner when the wait for it ended. */
export const PuniServiceTargetLockHeld = defineException({
  tag: 'puni/dash-ops/ServiceTargetLockHeld',
  message: ({
    path,
    owner,
    waitedSeconds,
  }: {
    path: string;
    owner: string;
    waitedSeconds: number;
  }) =>
    `${path} is still held by ${owner} after ${String(waitedSeconds)} s; wait for that services command to end, or end that process`,
});

/** A running shared service whose image is not the pin: replacing it would cut its consumers. */
export const PuniServiceDrifted = defineException({
  tag: 'puni/dash-ops/ServiceDrifted',
  message: ({
    service,
    target,
    container,
    running,
    pinned,
  }: {
    service: string;
    target: string;
    container: string;
    running: string;
    pinned: string;
  }) =>
    `${service} of the service target ${target} has ${running} in ${container}, running or stopped, but the pin is ${pinned}; when its consumers are done, run puni dash ops services down ${service} --target ${target}, then puni dash ops services up ${service} --target ${target}`,
});

/** A running service with no Docker health check, which every container up starts has from its pin. */
export const PuniServiceHealthMissing = defineException({
  tag: 'puni/dash-ops/ServiceHealthMissing',
  message: ({
    service,
    container,
    target,
  }: {
    service: string;
    container: string;
    target: string;
  }) =>
    `${container} reports no Docker health check, which the pin's options give every container up starts, so its readiness cannot be judged; when its consumers are done, run puni dash ops services down ${service} --target ${target}, then puni dash ops services up ${service} --target ${target}`,
});

/** Shared services that need more memory than this host has free, refused before any starts. */
export const PuniServicesMemoryShort = defineException({
  tag: 'puni/dash-ops/ServicesMemoryShort',
  message: ({
    services,
    neededGiB,
    freeGiB,
  }: {
    services: readonly string[];
    neededGiB: number;
    freeGiB: number;
  }) =>
    `starting ${services.join(' and ')} needs ${neededGiB.toFixed(2)} GiB of memory and this host has ${freeGiB.toFixed(2)} GiB free; free some, or start fewer`,
});

/** A docker command of the shared services that failed: its subcommand and container, never its arguments. */
export const PuniServiceDockerFailed = defineException({
  tag: 'puni/dash-ops/ServiceDockerFailed',
  message: ({ step, reason }: { step: string; reason: string }) =>
    `docker could not ${step}: ${reason}`,
});

/** A started shared service that did not answer within its wait. */
export const PuniServiceUnanswered = defineException({
  tag: 'puni/dash-ops/ServiceUnanswered',
  message: ({
    service,
    container,
    waitedSeconds,
    reason,
  }: {
    service: string;
    container: string;
    waitedSeconds: number;
    reason: string;
  }) =>
    `${service} in ${container} did not answer within ${String(waitedSeconds)} s: ${reason}; see docker logs ${container}`,
});

/** A service the target's state calls up that did not answer: never replaced by another. */
export const PuniServiceNotAnswering = defineException({
  tag: 'puni/dash-ops/ServiceNotAnswering',
  message: ({
    service,
    target,
    port,
    reason,
  }: {
    service: string;
    target: string;
    port: number;
    reason: string;
  }) =>
    `${service} of the service target ${target} is up by its state but does not answer at 127.0.0.1:${String(port)}: ${reason}; start it with puni dash ops services up ${service} --target ${target}`,
});

/**
 * A nested services run under the marker of its own target whose inherited fingerprint is not the
 * one its fresh probe gives: Nx keyed the run on services that have since changed.
 */
export const PuniServicesChangedAfterKeying = defineException({
  tag: 'puni/dash-ops/ServicesChangedAfterKeying',
  message: ({ target, inherited, fresh }: { target: string; inherited: string; fresh: string }) =>
    `PUNI_TEST_SERVICES_FINGERPRINT is ${inherited}, but the services of the service target ${target} now give ${fresh}: they changed after Nx keyed this run on them. Retry the outer gate with PUNI_TEST_SERVICES_TARGET kept and PUNI_TEST_SERVICES_FINGERPRINT unset, as env -u PUNI_TEST_SERVICES_FINGERPRINT bun run gate, so the gate probes them again before Nx keys its targets; a plain retry in the same marked session hands Nx the stale fingerprint again`,
});

/**
 * A services run of a target with no service up under the marker of another target: its command
 * would reach Nx with the marker of one target and the fingerprint of the other.
 */
export const PuniServicesRunTargetMismatch = defineException({
  tag: 'puni/dash-ops/ServicesRunTargetMismatch',
  message: ({ requested, inherited }: { requested: string; inherited: string }) =>
    `PUNI_TEST_SERVICES_TARGET names the service target ${inherited}, but services run was asked for ${requested}, which has no service up, so its command would carry the marker of ${inherited} and the fingerprint of ${requested}; run it with --target ${inherited}, or start the services of ${requested} with puni dash ops services up --target ${requested}`,
});

/** services run given no command to run. */
export const PuniServicesRunCommandMissing = defineException({
  tag: 'puni/dash-ops/ServicesRunCommandMissing',
  message:
    'puni dash ops services run needs a command after --, such as puni dash ops services run -- bun run gate:integration',
});

/** down of Postgres while leases are live: their databases would go with it. */
export const PuniServiceLeasesLive = defineException({
  tag: 'puni/dash-ops/ServiceLeasesLive',
  message: ({ count, target }: { count: number; target: string }) =>
    `${String(count)} ${count === 1 ? 'lease' : 'leases'} of Postgres on the service target ${target} ${count === 1 ? 'is' : 'are'} live (unexpired), and removing Postgres removes their databases; wait for their holders to release them or for them to expire, or add --force to drop them: puni dash ops services down postgres --target ${target} --force`,
});

/** Postgres is there but not running, so its leases cannot be read before it is removed. */
export const PuniServicePostgresStopped = defineException({
  tag: 'puni/dash-ops/ServicePostgresStopped',
  message: ({ container, target }: { container: string; target: string }) =>
    `${container} is not running, so the leases it holds cannot be read, and removing it removes their databases; restart that same container, keeping its databases, with puni dash ops services up postgres --target ${target} and run down again, or add --force to remove it with its leases: puni dash ops services down postgres --target ${target} --force`,
});

/** The session that holds lease takes off while Postgres is removed did not take the lease lock. */
export const PuniLeaseLockUntaken = defineException({
  tag: 'puni/dash-ops/LeaseLockUntaken',
  message: ({ container, reason }: { container: string; reason: string }) =>
    `psql in ${container} did not take the lease lock, so Postgres was not removed: ${reason}`,
});

/** The stub docker of the services tests ended as docker would, with `message` and `code`. */
export const PuniFixtureDockerExit = defineException({
  tag: 'puni/dash-ops/FixtureDockerExit',
  message: ({ message, code }: { message: string; code: number }) =>
    `the stub docker exited with ${String(code)}: ${message}`,
});
