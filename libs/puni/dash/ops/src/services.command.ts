import { puniExitCodes } from '@puni-monorepo/shared-command';
import {
  argument,
  choice,
  constant,
  map,
  message,
  multiple,
  object,
  option,
  optional,
  passThrough,
  string,
} from '@optique/core';
import { serviceVariables, testServices } from '@puni-monorepo/shared-test-services';
import type { PuniOpsCommandBindings } from './contract';
import { quoteForPosixShell } from './nodes';
import type { PuniOpsServiceStatus } from './test-services';

const servicesArgument = multiple(
  argument(choice(testServices, { metavar: 'SERVICE' }), {
    description: message`A shared service to act on: postgres or keycloak. Every one when none is named.`,
  }),
);

const targetOption = optional(
  option('--target', string({ metavar: 'NAME' }), {
    description: message`The service target, as test-services.json in the puni config directory names it; local by default. Only local is served yet.`,
  }),
);

export const opsServicesUpParser = object({
  kind: constant('dash ops services up'),
  services: servicesArgument,
  target: targetOption,
});

export const opsServicesDownParser = object({
  kind: constant('dash ops services down'),
  services: servicesArgument,
  target: targetOption,
  force: option('--force', {
    description: message`Drop live Postgres leases, or remove a stopped Postgres with its leases, instead of refusing.`,
  }),
});

export const opsServicesStatusParser = object({
  kind: constant('dash ops services status'),
  target: targetOption,
});

export const opsServicesEnvParser = object({
  kind: constant('dash ops services env'),
  target: targetOption,
});

/** A `--` before the command is dropped; after it, every word belongs to the command. */
export const opsServicesRunParser = map(
  object({
    target: targetOption,
    command: passThrough({
      format: 'greedy',
      description: message`The command to run, after --, with the shared services that are up.`,
    }),
  }),
  ({ target, command }) => ({
    kind: 'dash ops services run' as const,
    target,
    command: command[0] === '--' ? command.slice(1) : command,
  }),
);

/** `seconds` as days, hours, minutes and seconds, the two largest that are not zero. */
function durationOf(seconds: number): string {
  const parts = [
    [Math.floor(seconds / 86_400), 'd'],
    [Math.floor(seconds / 3600) % 24, 'h'],
    [Math.floor(seconds / 60) % 60, 'm'],
    [seconds % 60, 's'],
  ] as const;
  const first = parts.findIndex(([count]) => count > 0);
  if (first === -1) return '0s';
  return parts
    .slice(first, first + 2)
    .map(([count, unit]) => `${String(count)}${unit}`)
    .join(' ');
}

/** The lines status prints for one service: every field labelled, the password masked. */
function serviceLines(status: PuniOpsServiceStatus): readonly string[] {
  if (status.kind === 'absent') return [`${status.service}: not up`];
  const leases =
    status.leases === undefined
      ? []
      : status.leases.length === 0
        ? ['  leases: none']
        : [
            '  leases:',
            ...status.leases.map(({ database, verdict, owner, expires }) =>
              owner === undefined || expires === undefined
                ? `    ${database}: ${verdict}, with no holder recorded yet`
                : `    ${database}: ${verdict}, owner ${owner}, expires ${expires.toISOString()}`,
            ),
          ];
  return [
    `${status.service}: ${status.container}`,
    `  health: ${status.isRunning ? `running, ${status.health}` : 'stopped'}`,
    `  port: ${status.port === undefined ? 'none while stopped' : `127.0.0.1:${String(status.port)}`}`,
    `  image: ${status.image}`,
    `  pin: ${status.pinned}`,
    status.isDrifted
      ? `  drift: DRIFTED, the image is not ci.yml's pin; when its consumers are done, down then up ${status.service}`
      : '  drift: none',
    `  memory: ${status.memory ?? 'none while stopped'}`,
    `  uptime: ${status.uptimeSeconds === undefined ? 'none while stopped' : durationOf(status.uptimeSeconds)}`,
    `  password: ${status.password}`,
    ...leases,
  ];
}

const kiBPerGiB = 1024 * 1024;

export const opsServicesStatusCommandBinding: PuniOpsCommandBindings['dash ops services status'] = {
  input: ({ target }) => ({ target }),
  print({ target, services, consumers, availableKiB }, io) {
    const lines = [
      `service target ${target}`,
      ...services.flatMap(serviceLines),
      consumers.length === 0
        ? 'test containers, test VMs and converge controllers: none running'
        : 'test containers, test VMs and converge controllers:',
      ...consumers.map(
        ({ container, kind, memory }) => `  ${container}: ${kind}, memory ${memory}`,
      ),
      `MemAvailable: ${(availableKiB / kiBPerGiB).toFixed(2)} GiB`,
    ];
    io.stdout(`${lines.join('\n')}\n`);
    return puniExitCodes.done.code;
  },
};

export const opsServicesEnvCommandBinding: PuniOpsCommandBindings['dash ops services env'] = {
  input: ({ target }) => ({ target }),
  print({ target, keycloakUrl, isPostgresUp }, io) {
    if (keycloakUrl === undefined && !isPostgresUp) {
      io.stdout(
        `# no shared test service of the service target ${target} is up; start them with puni dash ops services up --target ${target}\n`,
      );
    }
    if (keycloakUrl !== undefined) {
      io.stdout(`export ${serviceVariables.keycloak}=${quoteForPosixShell(keycloakUrl)}\n`);
    }
    if (isPostgresUp) {
      io.stdout(
        `# Postgres is up: give a command a database of its own with puni dash ops services run -- <command>\n`,
      );
    }
    return puniExitCodes.done.code;
  },
};

export const opsServicesRunCommandBinding: PuniOpsCommandBindings['dash ops services run'] = {
  input: ({ target, command }) => ({ target, command }),
  print({ command, releaseFailure }, io) {
    if (command.kind === 'unstarted') {
      io.stderr(`puni: ${command.program} could not start: ${command.reason}\n`);
    }
    if (releaseFailure !== undefined) {
      io.stderr(
        `puni: the lease database ${releaseFailure.database} could not be dropped after the command: ${releaseFailure.reason}; puni dash ops services sweep drops it once its expiry passes\n`,
      );
    }
    if (command.kind === 'unstarted') return puniExitCodes.toolUnusable.code;
    if (command.exitCode !== 0) return command.exitCode;
    return releaseFailure === undefined ? puniExitCodes.done.code : puniExitCodes.failed.code;
  },
};

export const opsServicesUpCommandBinding: PuniOpsCommandBindings['dash ops services up'] = {
  input: ({ services, target }) => ({ services, target }),
  print({ services }, io) {
    for (const { service, container, port, action } of services) {
      io.stdout(`${action} ${service} in ${container} at 127.0.0.1:${String(port)}\n`);
    }
    return puniExitCodes.done.code;
  },
};

export const opsServicesDownCommandBinding: PuniOpsCommandBindings['dash ops services down'] = {
  input: ({ services, target, force }) => ({ services, target, force }),
  print({ target, removed, droppedLeases, isStateRemoved }, io) {
    for (const container of removed) io.stdout(`removed ${container}\n`);
    if (droppedLeases > 0) io.stdout(`dropped ${String(droppedLeases)} Postgres leases\n`);
    if (removed.length === 0) io.stdout(`no shared service of ${target} was there to remove\n`);
    if (isStateRemoved) io.stdout(`no shared service of ${target} is left\n`);
    return puniExitCodes.done.code;
  },
};
