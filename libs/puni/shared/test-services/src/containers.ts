import { type } from 'arktype';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniServiceCredentials } from './credentials';
import { sharedServerSettings } from './credentials';
import { PuniServiceContainerUnreadable } from './failures';
import type { readPinnedService } from './pins';
import {
  type PuniServicesNamespace,
  type PuniTestService,
  serviceContainerOf,
  serviceLabels,
  testServices,
} from './services';

/** How CI's integration job runs a service, as readPinnedService reads it. */
export type PuniPinnedService = ReturnType<typeof readPinnedService>;

/** A shared service's container as docker inspect described it. */
export interface PuniServiceContainer {
  readonly name: string;
  readonly service: PuniTestService;
  /** The image reference it was run from: a pinned one names its digest. */
  readonly image: string;
  readonly isRunning: boolean;
  /** Its health check's status; `none` when it has no health check. */
  readonly health: 'starting' | 'healthy' | 'unhealthy' | 'none';
  /** When it last started, as docker inspect says; none when docker gave no time. */
  readonly startedAt: Date | undefined;
  /** Its `NAME=value` environment, which holds the generated credential it started with. */
  readonly settings: readonly string[];
}

/** The `key=value` labels of the container of `service` of `target`. */
export function serviceLabelsOf(
  namespace: PuniServicesNamespace,
  target: string,
  service?: PuniTestService,
): readonly string[] {
  return [
    namespace.label,
    `${serviceLabels.target}=${target}`,
    ...(service === undefined ? [] : [`${serviceLabels.service}=${service}`]),
  ];
}

/**
 * docker ps arguments that list, by name, every container of the namespace on `target`, or only
 * that of `service`, stopped ones too.
 */
export function serviceListArgs(
  namespace: PuniServicesNamespace,
  target: string,
  service?: PuniTestService,
): readonly string[] {
  const filters = serviceLabelsOf(namespace, target, service).flatMap((label) => [
    '--filter',
    `label=${label}`,
  ]);
  return ['ps', '--all', ...filters, '--format', '{{.Names}}'];
}

/**
 * docker run arguments that start `service` of `target` from its pin, detached and labelled,
 * published on 127.0.0.1 at a port Docker chooses, with the target's generated credentials.
 */
export function serviceRunArgs(
  namespace: PuniServicesNamespace,
  target: string,
  service: PuniTestService,
  pinned: PuniPinnedService,
  credentials: PuniServiceCredentials,
): readonly string[] {
  return [
    'run',
    '--detach',
    '--name',
    serviceContainerOf(namespace, target, service),
    ...serviceLabelsOf(namespace, target, service).flatMap((label) => ['--label', label]),
    '--publish',
    `127.0.0.1::${pinned.containerPort}`,
    ...sharedServerSettings(service, pinned.settings, credentials).flatMap((setting) => [
      '--env',
      setting,
    ]),
    ...pinned.options,
    pinned.image,
    ...pinned.command,
  ];
}

const inspected = type({
  Name: 'string',
  Config: {
    Image: 'string',
    'Env?': 'string[] | null',
    'Labels?': 'Record<string, string> | null',
  },
  State: {
    Running: 'boolean',
    'StartedAt?': 'string',
    'Health?': type({ Status: "'starting' | 'healthy' | 'unhealthy'" }).or('null'),
  },
}).array();

function refuseInspected(problems: readonly string[], cause?: unknown): never {
  throw new PuniServiceContainerUnreadable({ details: { problems }, cause });
}

function serviceNamed(labels: Readonly<Record<string, string>>, name: string): PuniTestService {
  const service = testServices.find((known) => known === labels[serviceLabels.service]);
  if (service === undefined) {
    refuseInspected([`${name} has no ${serviceLabels.service} label naming a shared service`]);
  }
  return service;
}

/** Docker's zero time, which inspect gives a container that never started. */
const neverStarted = '0001-01-01T00:00:00Z';

function startedAtOf(text: string | undefined): Date | undefined {
  if (text === undefined || text === neverStarted) return undefined;
  const started = new Date(text);
  if (Number.isNaN(started.getTime())) {
    refuseInspected([`docker inspect gave ${text} as a start time, which is not a time`]);
  }
  return started;
}

/**
 * The containers docker inspect printed as `text`, each a shared service of `target` in
 * `namespace` by its name and labels; any other is refused by name.
 */
export function serviceContainersOf(
  text: string,
  namespace: PuniServicesNamespace,
  target: string,
): readonly PuniServiceContainer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    refuseInspected([`docker inspect printed no JSON: ${describeCause(cause)}`], cause);
  }
  const containers = inspected(parsed);
  if (containers instanceof type.errors) refuseInspected([containers.summary]);
  return containers.map(({ Name, Config, State }) => {
    const name = Name.replace(/^\//u, '');
    const service = serviceNamed(Config.Labels ?? {}, name);
    const expected = serviceContainerOf(namespace, target, service);
    if (name !== expected) {
      refuseInspected([
        `${name} is labelled as ${service} of ${target}, whose name is ${expected}`,
      ]);
    }
    return {
      name,
      service,
      image: Config.Image,
      isRunning: State.Running,
      health: State.Health?.Status ?? 'none',
      startedAt: startedAtOf(State.StartedAt),
      settings: Config.Env ?? [],
    };
  });
}

/** The host port docker port printed as `text`, as `5432/tcp -> 127.0.0.1:PORT` or bare, for 127.0.0.1. */
export function publishedPortOf(text: string, container: string): number {
  const port = /(?:^|-> )127\.0\.0\.1:(\d+)$/mu.exec(text)?.[1];
  if (port === undefined) {
    refuseInspected([`docker port names no 127.0.0.1 port of ${container}: ${text}`]);
  }
  return Number(port);
}

/** The setting of a service's generated credential: the one sharedServerSettings sets. */
const credentialSettings = {
  postgres: 'POSTGRES_PASSWORD',
  keycloak: 'KC_BOOTSTRAP_ADMIN_PASSWORD',
} as const satisfies Record<PuniTestService, string>;

/** The credential `container` was started with, read from its environment. */
export function credentialOf(container: PuniServiceContainer): string {
  const prefix = `${credentialSettings[container.service]}=`;
  const credential = container.settings.find((setting) => setting.startsWith(prefix));
  if (credential === undefined || credential === prefix) {
    refuseInspected([
      `${container.name} was started with no ${credentialSettings[container.service]}`,
    ]);
  }
  return credential.slice(prefix.length);
}
