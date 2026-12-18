import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type {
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
  serviceUrlOf,
  serviceVariables,
  servicesRunVariables,
  takeLease,
  type PuniLeaseServer,
  type PuniServiceLease,
  type PuniServicesNamespace,
  type PuniServiceTarget,
  type PuniTestService,
} from '@puni-monorepo/shared-test-services';
import { PuniServiceNotAnswering } from './failures';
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
}

/** The services a target's state calls up that answered: Keycloak by its URL, Postgres's server. */
interface PuniAnswering {
  readonly keycloak?: URL | undefined;
  readonly postgres?: PuniLeaseServer | undefined;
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
  return { postgres, keycloak };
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
 * Runs `command` with `variables` set, written to a private file its shell sources and removes,
 * so no credential is on a command line.
 */
async function attendWith(
  ports: PuniServiceHandoutPorts,
  command: readonly string[],
  cwd: string,
  variables: Readonly<Record<string, string>>,
): Promise<PuniOpsServicesRunOutcome['command']> {
  const { attachedSessions } = ports;
  const directory = attachedSessions.makePrivateDirectory(attachedSessions.temporaryBase({}));
  try {
    const file = `${directory}/variables.sh`;
    attachedSessions.writePrivateFile(
      file,
      Object.entries(variables)
        .map(([name, value]) => `export ${name}=${quoteForPosixShell(value)}\n`)
        .join(''),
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

/**
 * Runs `command` in `cwd` with the services of `target` that are up: Keycloak's URL, a Postgres
 * lease of its own (renewed while it runs, dropped by the exit helper should this process die, and
 * released when it ends), the target and the scope `command`. With none up it runs unchanged. A
 * failed release is answered beside the command's exit, never in its place.
 */
export async function runWithServices(
  ports: PuniServiceHandoutPorts,
  { cwd, target, command }: { cwd: string; target: PuniServiceTarget; command: readonly string[] },
): Promise<PuniOpsServicesRunOutcome> {
  const { keycloak, postgres } = await answeringOf(ports, cwd, target);
  if (keycloak === undefined && postgres === undefined) {
    // None is up: the command runs as it would without services run.
    return { command: await attend(ports, command, cwd, command[0] ?? '') };
  }
  const variables: Record<string, string> = {
    [servicesRunVariables.target]: target.name,
    [servicesRunVariables.leaseScope]: 'command',
  };
  if (keycloak !== undefined) variables[serviceVariables.keycloak] = keycloak.href;
  if (postgres === undefined) {
    return { command: await attendWith(ports, command, cwd, variables) };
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
    ended = await attendWith(ports, command, cwd, variables);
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
