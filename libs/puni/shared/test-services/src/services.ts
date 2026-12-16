import { requireTargetName } from './target';

/** What names the services of the integration tests; a service none names is started here. */
export const serviceVariables = {
  postgres: 'PUNI_TEST_POSTGRES_URL',
  keycloak: 'PUNI_TEST_KEYCLOAK_URL',
} as const;

export type PuniTestService = keyof typeof serviceVariables;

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

export const serviceContainerOf = (
  { prefix }: PuniServicesNamespace,
  target: string,
  service: PuniTestService,
): string => `${prefix}-${requireTargetName(target)}-${service}`;
