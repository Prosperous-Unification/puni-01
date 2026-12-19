import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type {
  PuniAmbientEnvironment,
  PuniAttachedSessions,
  PuniClock,
  PuniFileSystem,
  PuniIds,
  PuniProcessRunner,
  PuniTestServiceHost,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import {
  leaseServerOf,
  leaseTiming,
  readPinnedService,
  readProcessOwner,
  readTargetState,
  releaseLease,
  releaseLeaseWithThisProcess,
  renewLease,
  serviceSetFingerprint,
  serviceUrlOf,
  serviceVariables,
  servicesRunVariables,
  takeLease,
  testServices,
  type PuniLeaseServer,
  type PuniServiceLease,
  type PuniServicesNamespace,
  type PuniServiceTarget,
  type PuniTestService,
} from '@puni-monorepo/shared-test-services';
import {
  PuniServiceNotAnswering,
  PuniServicesChangedAfterKeying,
  PuniServicesRunTargetMismatch,
} from './failures';
import { quoteForPosixShell } from './nodes';
import type { PuniOpsServicesEnvOutcome, PuniOpsServicesRunOutcome } from './test-services';

/** What env and run of the services resource reach the host through. */
export interface PuniServiceHandoutPorts {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly clock: PuniClock;
  readonly timers: PuniTimers;
  readonly ids: PuniIds;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly testServiceHost: PuniTestServiceHost;
  readonly attachedSessions: PuniAttachedSessions;
  readonly namespace: PuniServicesNamespace;
  /** The variables the command of services run would inherit. */
  readonly ambientEnvironment: PuniAmbientEnvironment;
}

/**
 * The services a target's state calls up that answered: Keycloak by its URL, Postgres's server,
 * and the image pin each answering one was started from.
 */
interface PuniAnswering {
  readonly keycloak?: URL | undefined;
  readonly postgres?: PuniLeaseServer | undefined;
  readonly pins: Readonly<Partial<Record<PuniTestService, string>>>;
}

/** How long services run gives its command to end, once a signal stopped run, before killing it. */
const runStopGraceMs = 10_000;

/** What the shell of services run sources: the variables, so no credential is on a command line. */
const sourceThenRun = '. "$1" && rm -f -- "$1" && shift && exec "$@"';

/**
 * The services the state of `target` calls up, each asked one real request; one that does not
 * answer is refused by name and the up command, never left out or replaced.
 */
async function answeringOf(
  ports: PuniServiceHandoutPorts,
  cwd: string,
  target: PuniServiceTarget,
): Promise<PuniAnswering> {
  const { fileSystem, namespace, testServiceHost } = ports;
  const state = readTargetState(fileSystem, namespace, target.name);
  const ask = async (service: PuniTestService, url: URL, port: number): Promise<void> => {
    const answer = await testServiceHost.ask(service, url);
    if (answer.kind === 'unanswered') {
      throw new PuniServiceNotAnswering({
        details: { service, target: target.name, port, reason: answer.reason },
      });
    }
  };
  const askPostgres = async (): Promise<PuniLeaseServer | undefined> => {
    const server = state === undefined ? undefined : leaseServerOf(namespace, target, state);
    if (server === undefined) return undefined;
    await ask('postgres', server.url, Number(server.url.port));
    return server;
  };
  const askKeycloak = async (): Promise<URL | undefined> => {
    const started = state?.services.keycloak;
    if (state === undefined || started === undefined) return undefined;
    const port = started.forward?.port ?? started.port;
    const { credentials } = state;
    const root = ports.checkoutRegistry.locate(cwd).root;
    const pinned = readPinnedService(
      fileSystem,
      root,
      'keycloak',
      credentials.keycloakAdminPassword,
    );
    const url = serviceUrlOf(pinned.url, port, 'keycloak', credentials);
    await ask('keycloak', url, port);
    return url;
  };
  const [postgres, keycloak] = await Promise.all([askPostgres(), askKeycloak()]);
  const pins: Partial<Record<PuniTestService, string>> = {};
  if (postgres !== undefined && state?.services.postgres !== undefined) {
    pins.postgres = state.services.postgres.pin;
  }
  if (keycloak !== undefined && state?.services.keycloak !== undefined) {
    pins.keycloak = state.services.keycloak.pin;
  }
  return { postgres, keycloak, pins };
}

/**
 * Runs `argv` in this terminal until it ends; a signal to this process stops it, so what run
 * holds is released after.
 */
async function attend(
  { attachedSessions }: PuniServiceHandoutPorts,
  argv: readonly string[],
  cwd: string,
  program: string,
): Promise<PuniOpsServicesRunOutcome['command']> {
  const guard = attachedSessions.guardSignals();
  try {
    const child = attachedSessions.startAttached(argv, { cwd });
    if (child.kind === 'unstarted') return { kind: 'unstarted', program, reason: child.reason };
    const exitCode = await Promise.race([
      child.exited,
      guard.whenNoted.then(() => child.stop(runStopGraceMs)),
    ]);
    return { kind: 'exited', exitCode };
  } finally {
    guard.release();
  }
}

/**
 * Runs `command` with `variables` set and the variables named in `removed` unset, written to a
 * private file its shell sources and removes, so no credential is on a command line.
 */
async function attendWith(
  ports: PuniServiceHandoutPorts,
  command: readonly string[],
  cwd: string,
  {
    variables,
    removed,
  }: { variables: Readonly<Record<string, string>>; removed: readonly string[] },
): Promise<PuniOpsServicesRunOutcome['command']> {
  const { attachedSessions } = ports;
  const directory = attachedSessions.makePrivateDirectory(attachedSessions.temporaryBase({}));
  try {
    const file = `${directory}/variables.sh`;
    attachedSessions.writePrivateFile(
      file,
      [
        ...removed.map((name) => `unset ${name}\n`),
        ...Object.entries(variables).map(
          ([name, value]) => `export ${name}=${quoteForPosixShell(value)}\n`,
        ),
      ].join(''),
    );
    const argv = ['sh', '-c', sourceThenRun, 'puni-services-run', file, ...command];
    return await attend(ports, argv, cwd, command[0] ?? '');
  } finally {
    attachedSessions.removeDirectory(directory);
  }
}

/**
 * Renews `taken` every leaseTiming.renewEveryMs on the timers until stopped; a renewal that fails
 * is said on stderr, and the next one tries again. stop waits for a renewal in progress.
 */
function keepRenewing(
  { processRunner, clock, timers, attachedSessions }: PuniServiceHandoutPorts,
  server: PuniLeaseServer,
  taken: PuniServiceLease,
): { stop(): Promise<void> } {
  let lease = taken;
  let renewing: Promise<void> | undefined;
  const beat = () => {
    if (renewing !== undefined) return;
    renewing = renewLease({ processRunner, clock }, server, lease)
      .then(
        (renewed) => {
          lease = renewed;
        },
        (caught: unknown) => {
          attachedSessions.writeStderr(
            `puni: the lease database ${lease.database} was not renewed: ${describeCause(caught)}; it expires at ${lease.expires.toISOString()} unless a later renewal succeeds\n`,
          );
        },
      )
      .finally(() => {
        renewing = undefined;
      });
  };
  const scheduled = timers.every(leaseTiming.renewEveryMs, beat);
  return {
    async stop(): Promise<void> {
      scheduled.stop();
      await renewing;
    },
  };
}

/** What env prints of `target`: Keycloak's URL when it is up, and whether Postgres is; no lease. */
export async function servicesEnvOf(
  ports: PuniServiceHandoutPorts,
  cwd: string,
  target: PuniServiceTarget,
): Promise<PuniOpsServicesEnvOutcome> {
  const { keycloak, postgres } = await answeringOf(ports, cwd, target);
  return { target: target.name, keycloakUrl: keycloak?.href, isPostgresUp: postgres !== undefined };
}

/** The value of `name` the command of services run would inherit, an empty one counting as unset. */
function inheritedOf({ ambientEnvironment }: PuniServiceHandoutPorts, name: string) {
  const value = ambientEnvironment.variables()[name];
  return value === undefined || value === '' ? undefined : value;
}

/**
 * Refuses, before any lease is taken or the command starts, a run whose command would reach Nx
 * under a cache key its services do not match: under the marker of `target` with an inherited
 * fingerprint other than `fingerprint`, the one its fresh probe gives, the services changed after
 * an outer gate keyed its targets; with no service of `target` up under the marker of another
 * target, the command would carry that target's marker beside the fingerprint of this one.
 */
function refuseMismatchedKey(
  ports: PuniServiceHandoutPorts,
  { target, fingerprint, isAnyUp }: { target: string; fingerprint: string; isAnyUp: boolean },
): void {
  const marker = inheritedOf(ports, servicesRunVariables.target);
  const inherited = inheritedOf(ports, servicesRunVariables.fingerprint);
  if (marker === target && inherited !== undefined && inherited !== fingerprint) {
    throw new PuniServicesChangedAfterKeying({
      details: { target, inherited, fresh: fingerprint },
    });
  }
  if (!isAnyUp && marker !== undefined && marker !== target) {
    throw new PuniServicesRunTargetMismatch({ details: { requested: target, inherited: marker } });
  }
}

/**
 * Runs `command` in `cwd` with the services of `target` that are up: Keycloak's URL, a Postgres
 * lease of its own (renewed while it runs, dropped by the exit helper should this process die, and
 * released when it ends), the target and the scope `command`; and, whatever is up, none included,
 * PUNI_TEST_SERVICES_FINGERPRINT, the fingerprint of the services that answered, replacing any the
 * command would inherit, so a gate or test target under PUNI_TEST_SERVICES_TARGET finds it set and
 * Nx keys each cached test target on the services it uses. The command never inherits the URL of
 * a service `target` does not have up, so it uses no database or Keycloak outside the set its
 * fingerprint names; with none up it gets only that fingerprint. Before it takes a lease, it
 * refuses an inherited fingerprint of its own target's marker that its fresh probe does not give,
 * and a target with none up under another target's marker (see refuseMismatchedKey). A failed
 * release is answered beside the command's exit, never in its place.
 */
export async function runWithServices(
  ports: PuniServiceHandoutPorts,
  { cwd, target, command }: { cwd: string; target: PuniServiceTarget; command: readonly string[] },
): Promise<PuniOpsServicesRunOutcome> {
  const { keycloak, postgres, pins } = await answeringOf(ports, cwd, target);
  const fingerprint = serviceSetFingerprint(ports.testServiceHost, { target: target.name, pins });
  const isAnyUp = keycloak !== undefined || postgres !== undefined;
  refuseMismatchedKey(ports, { target: target.name, fingerprint, isAnyUp });
  const up = { postgres: postgres !== undefined, keycloak: keycloak !== undefined };
  const removed = testServices
    .filter((service) => !up[service])
    .map((service) => serviceVariables[service]);
  const variables: Record<string, string> = { [servicesRunVariables.fingerprint]: fingerprint };
  if (!isAnyUp) {
    // None is up: the command runs keyed on no services, with no service's URL.
    return { command: await attendWith(ports, command, cwd, { variables, removed }) };
  }
  variables[servicesRunVariables.target] = target.name;
  variables[servicesRunVariables.leaseScope] = 'command';
  if (keycloak !== undefined) variables[serviceVariables.keycloak] = keycloak.href;
  if (postgres === undefined) {
    return { command: await attendWith(ports, command, cwd, { variables, removed }) };
  }
  const { processRunner, clock, ids, fileSystem } = ports;
  const lease = await takeLease(
    { processRunner, clock, ids },
    postgres,
    readProcessOwner(fileSystem),
  );
  releaseLeaseWithThisProcess(ports.testServiceHost, postgres, lease);
  variables[serviceVariables.postgres] = lease.url.href;
  const renewal = keepRenewing(ports, postgres, lease);
  let ended: PuniOpsServicesRunOutcome['command'];
  try {
    ended = await attendWith(ports, command, cwd, { variables, removed });
  } finally {
    await renewal.stop();
  }
  try {
    await releaseLease(processRunner, postgres, lease);
  } catch (caught) {
    return {
      command: ended,
      releaseFailure: { database: lease.database, reason: describeCause(caught) },
    };
  }
  return { command: ended };
}
