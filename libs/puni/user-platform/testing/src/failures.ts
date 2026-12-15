import { defineException } from 'application-exception';

export const PuniTestDatabaseUnnamed = defineException({
  tag: 'puni/user-platform-testing/TestDatabaseUnnamed',
  message: () =>
    'PUNI_TEST_POSTGRES_URL: set PUNI_TEST_POSTGRES_URL to a PostgreSQL database its tests may empty',
});

export const PuniConnectionsNotOpened = defineException({
  tag: 'puni/user-platform-testing/ConnectionsNotOpened',
  message: ({ asked, opened }: { asked: number; opened: number }) =>
    `the test asked for ${String(asked)} open connections, and its reads reached the database through ${String(opened)}: let each read query the database, and the pool hold that many connections`,
});

export const PuniTestDialectRefused = defineException({
  tag: 'puni/user-platform-testing/TestDialectRefused',
  message: ({ given }: { given: string }) =>
    `PUNI_TEST_DIALECT is ${JSON.stringify(given)}: name sqlite or postgres, or unset it to run on both`,
});

export const PuniPinnedServiceRefused = defineException({
  tag: 'puni/user-platform-testing/PinnedServiceRefused',
  message: ({ path, problems }: { path: string; problems: readonly string[] }) =>
    `${path} does not say how to start the services of the integration tests: ${problems.join('; ')}`,
});

export const PuniDockerMissing = defineException({
  tag: 'puni/user-platform-testing/DockerMissing',
  message: ({ service, variable, reason }: { service: string; variable: string; reason: string }) =>
    `Docker is needed to start ${service} and ${reason}: install and start Docker, or name a running ${service} in ${variable}`,
});

export const PuniTestServiceNotStarted = defineException({
  tag: 'puni/user-platform-testing/TestServiceNotStarted',
  message: ({ service, reason }: { service: string; reason: string }) =>
    `Docker did not start ${service}: ${reason}`,
});

export const PuniPublicCallRefused = defineException({
  tag: 'puni/user-platform-testing/PublicCallRefused',
  message: ({ target }: { target: string }) =>
    `${target} is refused: a test calls nothing outside this machine; answer it with stubProviders, a test DNS resolver or a server of the test`,
});

export const PuniPublicCallsMade = defineException({
  tag: 'puni/user-platform-testing/PublicCallsMade',
  message: ({ calls }: { calls: readonly string[] }) =>
    `the test called outside this machine, which was refused: ${calls.join(', ')}`,
});

export const PuniProviderStubRefused = defineException({
  tag: 'puni/user-platform-testing/ProviderStubRefused',
  message: ({ provider, reason }: { provider: string; reason: string }) =>
    `the stub of ${provider} refuses: ${reason}`,
});

export const PuniTestKeycloakRefused = defineException({
  tag: 'puni/user-platform-testing/TestKeycloakRefused',
  message: ({ asked, reason }: { asked: string; reason: string }) =>
    `Keycloak did not ${asked}: ${reason}`,
});

export const PuniRawColumnMissing = defineException({
  tag: 'puni/user-platform-testing/RawColumnMissing',
  message: ({ table, columns }: { table: string; columns: readonly string[] }) =>
    `the table ${table} of the test store has no column ${columns.join(', ')}: name columns the store's schema has`,
});
