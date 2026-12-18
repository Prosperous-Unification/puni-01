import type {
  PuniClock,
  PuniFileSystem,
  PuniIds,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import {
  credentialOf,
  generateCredentials,
  leaseHoldingOf,
  leaseServerOf,
  leaseVerdictOf,
  listLeases,
  maskedCredentials,
  publishedPortOf,
  readPinnedService,
  readTargetState,
  serviceContainersOf,
  serviceListArgs,
  testServices,
  type PuniLeaseServer,
  type PuniServiceContainer,
  type PuniServicesNamespace,
  type PuniServiceTarget,
  type PuniTargetState,
  type PuniTestService,
} from '@puni-monorepo/shared-test-services';
import type { PuniHostMemoryResource } from './contract';
import type {
  PuniOpsMemoryConsumer,
  PuniOpsServiceLeaseStatus,
  PuniOpsServicesStatusOutcome,
  PuniOpsServiceStatus,
} from './test-services';

/** What status of the services resource reaches the host through. */
export interface PuniServiceStatusPorts {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly clock: PuniClock;
  readonly hostMemory: PuniHostMemoryResource;
  readonly namespace: PuniServicesNamespace;
}

/** What status reads of one target: its observed services, and docker on its host. */
export interface PuniObservedTarget {
  readonly target: PuniServiceTarget;
  readonly containers: ReadonlyMap<PuniTestService, PuniServiceContainer>;
  readonly state: PuniTargetState;
  /** The output of docker `args` on the target, or a failure naming `step`. */
  readonly docker: PuniTargetDocker;
}

/** The output of docker `args` on a target, or a failure naming `step` and docker's error. */
export type PuniTargetDocker = (step: string, args: readonly string[]) => Promise<string>;

/**
 * The containers of `target` in the namespace and its state rebuilt from them, writing nothing:
 * the credential of a service with a container is the one it started with, any other the state's
 * or a new one; a running container's port is docker port's; a stopped one keeps its recorded
 * entry, which only down of that service removes. isUnchanged says the state file already holds it.
 */
export async function observedTargetOf(
  {
    fileSystem,
    ids,
    namespace,
  }: Pick<PuniServiceStatusPorts, 'fileSystem' | 'namespace'> & {
    readonly ids: PuniIds;
  },
  target: PuniServiceTarget,
  docker: PuniTargetDocker,
): Promise<{
  readonly containers: ReadonlyMap<PuniTestService, PuniServiceContainer>;
  readonly state: PuniTargetState;
  readonly isUnchanged: boolean;
}> {
  const listed = await docker('list the shared services', serviceListArgs(namespace, target.name));
  const names = listed.split('\n').filter((name) => name !== '');
  const containers =
    names.length === 0
      ? []
      : serviceContainersOf(
          await docker('inspect the shared services', ['inspect', ...names]),
          namespace,
          target.name,
        );
  const found = new Map(containers.map((container) => [container.service, container]));
  const recorded = readTargetState(fileSystem, namespace, target.name);
  const generated = generateCredentials(ids);
  const postgres = found.get('postgres');
  const keycloak = found.get('keycloak');
  const credentials = {
    keycloakAdminPassword:
      keycloak === undefined
        ? (recorded?.credentials.keycloakAdminPassword ?? generated.keycloakAdminPassword)
        : credentialOf(keycloak),
    postgresPassword:
      postgres === undefined
        ? (recorded?.credentials.postgresPassword ?? generated.postgresPassword)
        : credentialOf(postgres),
  };
  const services: Partial<Record<PuniTestService, { pin: string; port: number }>> = {};
  for (const container of containers) {
    if (!container.isRunning) {
      // A stopped container keeps its recorded entry: only down of that service removes it.
      const kept = recorded?.services[container.service];
      if (kept !== undefined) services[container.service] = kept;
      continue;
    }
    const printed = await docker(`read the port of ${container.name}`, ['port', container.name]);
    services[container.service] = {
      pin: container.image,
      port: publishedPortOf(printed, container.name),
    };
  }
  const state: PuniTargetState = { target: target.name, credentials, services };
  const isUnchanged =
    recorded === undefined
      ? containers.length === 0
      : JSON.stringify(recorded) === JSON.stringify(state);
  return { containers: found, state, isUnchanged };
}

/** The containers whose memory status shows beside the services', by the prefix of their names. */
const memoryConsumerKinds: readonly (readonly [string, PuniOpsMemoryConsumer['kind']])[] = [
  ['puni-test-', 'test container'],
  ['puni-vm-', 'test VM'],
  ['puni-converge-', 'converge controller'],
];

/** Each running container's memory use, by its name, as docker stats prints it. */
async function memoryOf({ docker }: PuniObservedTarget): Promise<ReadonlyMap<string, string>> {
  const printed = await docker('read the memory of the running containers', [
    'stats',
    '--no-stream',
    '--format',
    '{{.Name}}\t{{.MemUsage}}',
  ]);
  return new Map(
    printed
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [name = '', usage = ''] = line.split('\t');
        return [name, usage.split(' / ')[0] ?? usage] as const;
      }),
  );
}

/** The running test containers, test VMs and converge controllers of the target's host. */
async function memoryConsumersOf(
  { docker }: PuniObservedTarget,
  memory: ReadonlyMap<string, string>,
): Promise<readonly PuniOpsMemoryConsumer[]> {
  const printed = await docker('list the running containers', ['ps', '--format', '{{.Names}}']);
  return printed
    .split('\n')
    .filter((name) => name !== '')
    .toSorted()
    .flatMap((container) => {
      const kind = memoryConsumerKinds.find(([prefix]) => container.startsWith(prefix))?.[1];
      if (kind === undefined) return [];
      return [{ container, kind, memory: memory.get(container) ?? 'unknown' }];
    });
}

/** The lease databases of `server`, each with what its comment records and its verdict. */
async function leasesOf(
  { processRunner, fileSystem, clock }: PuniServiceStatusPorts,
  server: PuniLeaseServer,
): Promise<readonly PuniOpsServiceLeaseStatus[]> {
  const now = clock.now();
  return (await listLeases(processRunner, server)).map((lease) => {
    const holding = leaseHoldingOf(lease);
    return {
      database: lease.database,
      verdict: leaseVerdictOf(lease, now, fileSystem),
      ...(holding === undefined ? {} : { owner: holding.owner, expires: holding.expires }),
    };
  });
}

/**
 * The status of the observed target: each service with the pin ci.yml in the checkout at `root`
 * names, its memory, uptime and leases, its credential masked; beside them the host's other test
 * containers and its free memory. It writes nothing and takes no lock.
 */
export async function servicesStatusOf(
  ports: PuniServiceStatusPorts,
  root: string,
  observed: PuniObservedTarget,
): Promise<PuniOpsServicesStatusOutcome> {
  const { target, containers, state } = observed;
  const memory = await memoryOf(observed);
  const masked = maskedCredentials(state.credentials);
  const now = ports.clock.now().getTime();
  const services: PuniOpsServiceStatus[] = [];
  for (const service of testServices) {
    const found = containers.get(service);
    if (found === undefined) {
      services.push({ service, kind: 'absent' });
      continue;
    }
    // Only the image is read here, so the run id ci.yml's URLs name is never used.
    const pinned = readPinnedService(ports.fileSystem, root, service, 'status').image;
    const server = found.isRunning ? leaseServerOf(ports.namespace, target, state) : undefined;
    services.push({
      service,
      kind: 'present',
      container: found.name,
      isRunning: found.isRunning,
      health: found.health,
      port: found.isRunning ? state.services[service]?.port : undefined,
      pinned,
      image: found.image,
      isDrifted: found.image !== pinned,
      memory: memory.get(found.name),
      uptimeSeconds:
        found.isRunning && found.startedAt !== undefined
          ? Math.max(0, Math.round((now - found.startedAt.getTime()) / 1000))
          : undefined,
      password: service === 'postgres' ? masked.postgresPassword : masked.keycloakAdminPassword,
      leases:
        service === 'postgres' && server !== undefined ? await leasesOf(ports, server) : undefined,
    });
  }
  return {
    target: target.name,
    services,
    consumers: await memoryConsumersOf(observed, memory),
    availableKiB: ports.hostMemory.availableKiB(),
  };
}
