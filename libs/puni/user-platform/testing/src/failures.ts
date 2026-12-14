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
