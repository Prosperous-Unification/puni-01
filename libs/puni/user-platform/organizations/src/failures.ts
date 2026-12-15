import { defineException } from 'application-exception';

export const PuniGrantChanged = defineException({
  tag: 'puni/user-platform-organizations/GrantChanged',
  message: ({ grant }: { grant: string }) =>
    `the grant ${grant} was changed under its organization's lock, so the change asked under it is rolled back`,
});

export const PuniOrganizationNotCreated = defineException({
  tag: 'puni/user-platform-organizations/OrganizationNotCreated',
  message: () => 'the organization plugin refused the creation, so all it wrote is rolled back',
});

export const PuniConnectionsUnsettled = defineException({
  tag: 'puni/user-platform-organizations/ConnectionsUnsettled',
  message: ({ organization, attempts }: { organization: string; attempts: number }) =>
    `the SSO connections of the organization ${organization} changed at each of ${String(attempts)} attempts to lock them before deleting it`,
});
