/**
 * What the tests of the user platform's libraries and apps share. A suite that needs a service is
 * named `.integration.test.ts` or `.browser.test.ts` and runs through `describeOnEachDialect`, or
 * `runOnEachDialect` inside a case: once for each dialect, its PostgreSQL started where none is
 * named, and failing where it calls outside this machine. Names, keys and passwords are made anew
 * for each run, and only what stands outside the system is stood in for.
 */
export { createTestDnsResolver } from '@puni-monorepo/user-platform-dns';
export { openTestBrowser, openTestOrigin } from './browser';
export { describeOnEachDialect, runOnEachDialect } from './dialects';
export { addFlow1Fixtures } from './flow-1-fixtures';
export { onboardOwner } from './journeys/onboarding';
export { openTestKeycloak } from './keycloak';
export { stubProviders } from './provider-stubs';
export { readRawRows } from './raw-rows';
export { refusePublicCalls, runWithoutPublicCalls, sendWithinMachine } from './public-calls';
export { createScimClient } from './scim-client';
export { openTestStore } from './stores';
