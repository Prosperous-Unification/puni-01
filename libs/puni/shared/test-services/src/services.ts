/** What names the services of the integration tests; a service none names is started here. */
export const serviceVariables = {
  postgres: 'PUNI_TEST_POSTGRES_URL',
  keycloak: 'PUNI_TEST_KEYCLOAK_URL',
} as const;

export type PuniTestService = keyof typeof serviceVariables;

/** On each container started here: the process it was started for. */
export const ownerLabel = 'puni.test-process';
