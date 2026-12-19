import type { PuniServiceCredentials } from './credentials';
import { requireTargetName } from './target';

/** What names the services of the integration tests; a service none names is started here. */
export const serviceVariables = {
  postgres: 'PUNI_TEST_POSTGRES_URL',
  keycloak: 'PUNI_TEST_KEYCLOAK_URL',
} as const;

export type PuniTestService = keyof typeof serviceVariables;

/**
 * What services run sets beside the services' variables. When any service is up: the target in
 * use, so the Nx test targets of its command lease their own databases, and the scope `command`,
 * which tells a bun shim under it that the command already holds its lease. Always, none up
 * included: the fingerprint of the services that answered, an input of every cached Nx test
 * target, replacing any its command would inherit, while it removes the URL of each service the
 * target does not have up. A nested run under its own target's marker whose inherited fingerprint
 * its fresh probe does not give refuses, as the services changed after Nx keyed the run; one of a
 * target with none up under another target's marker refuses too. A gate under the marker sets the
 * scope `session` for its parts, so a direct `bun test` among them takes a nested lease of its own.
 */
export const servicesRunVariables = {
  target: 'PUNI_TEST_SERVICES_TARGET',
  leaseScope: 'PUNI_TEST_LEASE_SCOPE',
  fingerprint: 'PUNI_TEST_SERVICES_FINGERPRINT',
} as const;

/** Every shared service, in the order up starts them: Postgres, then Keycloak. */
export const testServices: readonly PuniTestService[] = ['postgres', 'keycloak'];

/** On each shared service's container: the target it serves, and which service it is. */
export const serviceLabels = {
  target: 'puni.services.target',
  service: 'puni.services.service',
} as const;

/** On each container started here: the process it was started for. */
export const ownerLabel = 'puni.test-process';

/**
 * Where the shared services of one host live: the prefix of their container names, the label
 * (`key=value`) each of their containers carries, and the directory of their state and lock files.
 * Every function that names a container or a state file takes one, so no name is fixed twice.
 */
export interface PuniServicesNamespace {
  readonly prefix: string;
  readonly label: string;
  readonly stateDirectory: string;
}

const servicesPrefix = 'puni-services';

/** The namespace of the shared services under the host's puni state directory. */
export function servicesNamespaceIn(stateDirectory: string): PuniServicesNamespace {
  return {
    prefix: servicesPrefix,
    label: `puni.services=${servicesPrefix}`,
    stateDirectory: `${stateDirectory.replace(/\/+$/u, '')}/${servicesPrefix}`,
  };
}

/** The namespace under the host's PUNI state directory: the one every command of a host uses. */
export const servicesNamespaceOfHost = ({
  hostState,
}: {
  readonly hostState: { directory(): string };
}): PuniServicesNamespace => servicesNamespaceIn(hostState.directory());

/** The container a shared service of `target` runs in. */
export const serviceContainerOf = (
  { prefix }: PuniServicesNamespace,
  target: string,
  service: PuniTestService,
): string => `${prefix}-${requireTargetName(target)}-${service}`;

/**
 * How a client reaches `service` of a target whose server publishes `port`: the URL CI's job
 * names, at that port and with the target's generated password.
 */
export function serviceUrlOf(
  pinned: URL,
  port: number,
  service: PuniTestService,
  credentials: PuniServiceCredentials,
): URL {
  const url = new URL(pinned);
  url.port = String(port);
  url.password =
    service === 'postgres' ? credentials.postgresPassword : credentials.keycloakAdminPassword;
  return url;
}
