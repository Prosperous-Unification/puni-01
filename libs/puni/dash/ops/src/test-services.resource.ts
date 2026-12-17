import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type {
  PuniClock,
  PuniFileSystem,
  PuniHostConfiguration,
  PuniIds,
  PuniProcessRunner,
  PuniTestServiceHost,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import {
  credentialOf,
  generateCredentials,
  leaseServerOf,
  lockPathOf,
  makeStateDirectory,
  publishedPortOf,
  readPinnedService,
  readProcessOwner,
  readServiceTargets,
  readTargetState,
  releaseLock,
  removeLeftoverGuards,
  runDocker,
  serviceContainerOf,
  serviceContainersOf,
  serviceListArgs,
  serviceRunArgs,
  serviceTargetOf,
  serviceUrlOf,
  statePathOf,
  testServices,
  tryTakeLock,
  writeTargetState,
  type PuniLeaseServer,
  type PuniPinnedService,
  type PuniServiceContainer,
  type PuniServicesNamespace,
  type PuniServiceTarget,
  type PuniTargetState,
  type PuniTestService,
} from '@puni-monorepo/shared-test-services';
import type { PuniHostMemoryResource } from './contract';
import {
  PuniServiceDockerFailed,
  PuniServiceDrifted,
  PuniServiceHealthMissing,
  PuniServicePostgresStopped,
  PuniServicesMemoryShort,
  PuniServiceTargetLockHeld,
  PuniServiceTargetRemote,
  PuniServiceUnanswered,
} from './failures';
import type {
  PuniOpsServicesDownOutcome,
  PuniOpsServicesUpOutcome,
  PuniTestServicesResource,
} from './test-services';
import { removePostgresUnderLeaseLock, testServiceWaits } from './postgres-removal.resource';

export interface PuniTestServicesRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly clock: PuniClock;
  readonly timers: PuniTimers;
  readonly ids: PuniIds;
  readonly hostConfiguration: PuniHostConfiguration;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly testServiceHost: PuniTestServiceHost;
  /** Where the services live: the CLI fixes it, a test gives one of its own. */
  readonly testServicesNamespace: PuniServicesNamespace;
  readonly hostMemory: PuniHostMemoryResource;
}

const kiBPerGiB = 1024 * 1024;

/** The memory each shared service needs once it runs, in KiB: up refuses below their sum. */
const serviceMemoryNeedKiB: Readonly<Record<PuniTestService, number>> = {
  postgres: 0.25 * kiBPerGiB,
  keycloak: 1.1 * kiBPerGiB,
};

/** A service up was asked for, and how CI's job runs it. */
interface PuniSelectedService {
  readonly service: PuniTestService;
  readonly pinned: PuniPinnedService;
}

/** What a mutation found of a target once its state agrees with its containers. */
interface PuniReconciled {
  readonly containers: ReadonlyMap<PuniTestService, PuniServiceContainer>;
  readonly state: PuniTargetState;
}

/**
 * The shared services of this host's targets, in `testServicesNamespace`. up and down hold the
 * target's lock for their whole run and first reconcile: the target's labelled containers are
 * listed, and its state rebuilt from them (each credential from its container's environment, each
 * port from docker port), so an up cut off between docker run and its state write is completed by
 * the next, never duplicated. Every target but local is refused until a remote can be probed.
 */
export function createTestServices({
  processRunner,
  fileSystem,
  clock,
  timers,
  ids,
  hostConfiguration,
  checkoutRegistry,
  testServiceHost,
  testServicesNamespace: namespace,
  hostMemory,
}: PuniTestServicesRequirements): PuniTestServicesResource {
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      timers.after(ms, resolve);
    });
  const waitedSince = (started: number) => clock.now().getTime() - started;
  const removePostgresHoldingLeases = (
    target: PuniServiceTarget,
    server: PuniLeaseServer,
    options: { readonly force: boolean },
  ) =>
    removePostgresUnderLeaseLock(
      { processRunner, fileSystem, clock, ids, testServiceHost, pause },
      { target, server, ...options, removeContainers: () => removeContainers(target, 'postgres') },
    );

  /** The output of docker `args` on `target`, or a failure naming `step` and docker's error. */
  const docker = async (
    target: PuniServiceTarget,
    step: string,
    args: readonly string[],
  ): Promise<string> => {
    const answer = await runDocker(processRunner, target, args);
    if (answer.exitCode !== 0) {
      const reason =
        answer.stderr === '' ? `it exited with ${String(answer.exitCode)}` : answer.stderr;
      throw new PuniServiceDockerFailed({ details: { step, reason } });
    }
    return answer.stdout;
  };

  const localTargetOf = async (requested: string | undefined): Promise<PuniServiceTarget> => {
    const target = serviceTargetOf(await readServiceTargets(hostConfiguration), requested);
    if (target.kind === 'remote') {
      throw new PuniServiceTargetRemote({ details: { target: target.name } });
    }
    return target;
  };

  /** Takes the target's lock, waiting while a live owner holds it, up to the limit. */
  const takeTargetLock = async (path: string, owner: string): Promise<void> => {
    const started = clock.now().getTime();
    for (;;) {
      const attempt = tryTakeLock(fileSystem, path, owner);
      if (attempt.kind === 'taken') return;
      if (waitedSince(started) >= testServiceWaits.targetLock.limitMs) {
        throw new PuniServiceTargetLockHeld({
          details: {
            path,
            owner: attempt.owner ?? 'an owner that released it as it was read',
            waitedSeconds: Math.round(waitedSince(started) / 1000),
          },
        });
      }
      await pause(testServiceWaits.targetLock.everyMs);
    }
  };

  const runHoldingTargetLock = async <Output>(
    target: PuniServiceTarget,
    work: () => Promise<Output>,
  ): Promise<Output> => {
    makeStateDirectory(fileSystem, namespace);
    const path = lockPathOf(namespace, target.name);
    const owner = readProcessOwner(fileSystem);
    await takeTargetLock(path, owner);
    removeLeftoverGuards(fileSystem, path, owner);
    try {
      return await work();
    } finally {
      releaseLock(fileSystem, path, owner);
    }
  };

  /** The names of the containers of `service`, or every service, of `target`, stopped ones too. */
  const listContainers = async (
    target: PuniServiceTarget,
    service?: PuniTestService,
  ): Promise<readonly string[]> => {
    const listed = await docker(
      target,
      'list the shared services',
      serviceListArgs(namespace, target.name, service),
    );
    return listed.split('\n').filter((name) => name !== '');
  };

  const portOf = async (target: PuniServiceTarget, container: string): Promise<number> =>
    publishedPortOf(
      await docker(target, `read the port of ${container}`, ['port', container]),
      container,
    );

  /**
   * The target's containers, and its state rebuilt from them and written when it differs: the
   * credential of a service with a container is the one it started with, any other the state's
   * or a new one; a running container's port is docker port's.
   */
  const reconcile = async (target: PuniServiceTarget): Promise<PuniReconciled> => {
    const names = await listContainers(target);
    const containers =
      names.length === 0
        ? []
        : serviceContainersOf(
            await docker(target, 'inspect the shared services', ['inspect', ...names]),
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
      services[container.service] = {
        pin: container.image,
        port: await portOf(target, container.name),
      };
    }
    const state: PuniTargetState = { target: target.name, credentials, services };
    const isUnchanged =
      recorded === undefined
        ? containers.length === 0
        : JSON.stringify(recorded) === JSON.stringify(state);
    if (!isUnchanged) writeTargetState(fileSystem, namespace, state);
    return { containers: found, state };
  };

  const removeContainers = async (
    target: PuniServiceTarget,
    service: PuniTestService,
  ): Promise<readonly string[]> => {
    const names = await listContainers(target, service);
    if (names.length > 0) {
      await docker(target, `remove ${names.join(', ')}`, ['rm', '--force', '--volumes', ...names]);
    }
    return names;
  };

  /**
   * Starts `starting` under the host memory lock, refused naming need and free memory when
   * MemAvailable is below their need; the lock is held until their containers run.
   */
  const start = async (
    target: PuniServiceTarget,
    starting: readonly PuniSelectedService[],
    reconciled: PuniReconciled,
  ): Promise<void> => {
    await hostMemory.runHoldingLock(async () => {
      const neededKiB = starting.reduce(
        (sum, { service }) => sum + serviceMemoryNeedKiB[service],
        0,
      );
      const freeKiB = hostMemory.availableKiB();
      if (freeKiB < neededKiB) {
        throw new PuniServicesMemoryShort({
          details: {
            services: starting.map(({ service }) => service),
            neededGiB: neededKiB / kiBPerGiB,
            freeGiB: freeKiB / kiBPerGiB,
          },
        });
      }
      for (const { service, pinned } of starting) {
        const container = serviceContainerOf(namespace, target.name, service);
        if (reconciled.containers.has(service)) {
          // A stopped container of the pin is restarted as it is, so its data (Postgres's lease
          // databases) is kept; only down --force removes it.
          await docker(target, `restart the stopped ${container}`, ['start', container]);
          continue;
        }
        await docker(
          target,
          `start ${container}`,
          serviceRunArgs(namespace, target.name, service, pinned, reconciled.state.credentials),
        );
      }
    });
  };

  /** Running and healthy by docker inspect, then answering a real request, within the wait. */
  const awaitAnswer = async (
    target: PuniServiceTarget,
    service: PuniTestService,
    url: URL,
  ): Promise<void> => {
    const container = serviceContainerOf(namespace, target.name, service);
    const started = clock.now().getTime();
    for (;;) {
      const status = await docker(target, `inspect ${container}`, [
        'inspect',
        '--format',
        '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
        container,
      ]);
      const [running, health] = status.split(' ');
      let reason: string;
      if (running !== 'true') {
        reason = 'its container stopped';
      } else if (health === 'none') {
        // The pin's options give every container up starts a health check; none never changes.
        throw new PuniServiceHealthMissing({
          details: { service, container, target: target.name },
        });
      } else if (health === 'healthy') {
        const answer = await testServiceHost.ask(service, url);
        if (answer.kind === 'answered') return;
        reason = answer.reason;
      } else {
        reason = `its health check says ${health ?? 'nothing'}`;
      }
      const waited = waitedSince(started);
      if (running !== 'true' || waited >= testServiceWaits.answer.limitMs) {
        throw new PuniServiceUnanswered({
          details: { service, container, waitedSeconds: Math.round(waited / 1000), reason },
        });
      }
      await pause(testServiceWaits.answer.everyMs);
    }
  };

  const selectedOf = (requested: readonly PuniTestService[]): readonly PuniTestService[] =>
    requested.length === 0
      ? testServices
      : testServices.filter((service) => requested.includes(service));

  return {
    async up(cwd, { services: requested, target: requestedTarget }) {
      const target = await localTargetOf(requestedTarget);
      const root = checkoutRegistry.locate(cwd).root;
      return runHoldingTargetLock(target, async (): Promise<PuniOpsServicesUpOutcome> => {
        const reconciled = await reconcile(target);
        const { credentials } = reconciled.state;
        const selected = selectedOf(requested).map((service) => ({
          service,
          pinned: readPinnedService(fileSystem, root, service, credentials.keycloakAdminPassword),
        }));
        for (const { service, pinned } of selected) {
          const found = reconciled.containers.get(service);
          // A stopped container is checked too: up never replaces one, it only restarts it.
          if (found !== undefined && found.image !== pinned.image) {
            const details = { service, target: target.name, container: found.name };
            throw new PuniServiceDrifted({
              details: { ...details, running: found.image, pinned: pinned.image },
            });
          }
        }
        const starting = selected.filter(
          ({ service }) => reconciled.containers.get(service)?.isRunning !== true,
        );
        let state = reconciled.state;
        if (starting.length > 0) {
          await start(target, starting, reconciled);
          const services = { ...state.services };
          for (const { service, pinned } of starting) {
            const container = serviceContainerOf(namespace, target.name, service);
            services[service] = { pin: pinned.image, port: await portOf(target, container) };
          }
          state = { ...state, services };
          writeTargetState(fileSystem, namespace, state);
        }
        const answered = selected.map(async ({ service, pinned }) => {
          const container = serviceContainerOf(namespace, target.name, service);
          const port = state.services[service]?.port ?? (await portOf(target, container));
          await awaitAnswer(target, service, serviceUrlOf(pinned.url, port, service, credentials));
          const isStarted = starting.some((one) => one.service === service);
          return { service, container, port, action: isStarted ? 'started' : 'reused' } as const;
        });
        return { target: target.name, services: await Promise.all(answered) };
      });
    },

    async down({ services: requested, target: requestedTarget, force }) {
      const target = await localTargetOf(requestedTarget);
      const selected = selectedOf(requested);
      return runHoldingTargetLock(target, async (): Promise<PuniOpsServicesDownOutcome> => {
        const reconciled = await reconcile(target);
        const removed: string[] = [];
        let droppedLeases = 0;
        const postgres = reconciled.containers.get('postgres');
        // Leases are read only from a running Postgres; a stopped one is refused below.
        const server =
          postgres?.isRunning === true
            ? leaseServerOf(namespace, target, reconciled.state)
            : undefined;
        if (selected.includes('postgres') && server !== undefined) {
          const guarded = await removePostgresHoldingLeases(target, server, { force });
          removed.push(...guarded.removed);
          droppedLeases = guarded.droppedLeases;
        } else if (selected.includes('postgres') && postgres !== undefined && !force) {
          // Present but not running: no lease can be read, so only --force removes it.
          throw new PuniServicePostgresStopped({
            details: { container: postgres.name, target: target.name },
          });
        }
        for (const service of selected) removed.push(...(await removeContainers(target, service)));
        const services = Object.fromEntries(
          Object.entries(reconciled.state.services).filter(
            ([service]) => !selected.some((chosen) => chosen === service),
          ),
        );
        const isAnyLeft =
          Object.keys(services).length > 0 ||
          [...reconciled.containers.keys()].some((service) => !selected.includes(service));
        const path = statePathOf(namespace, target.name);
        if (isAnyLeft) {
          writeTargetState(fileSystem, namespace, { ...reconciled.state, services });
        } else if (fileSystem.exists(path)) {
          fileSystem.remove(path);
        }
        return {
          target: target.name,
          removed,
          droppedLeases,
          isStateRemoved: !isAnyLeft,
        };
      });
    },
  };
}
