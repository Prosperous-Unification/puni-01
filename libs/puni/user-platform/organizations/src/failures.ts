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

export const PuniDomainUnsettled = defineException({
  tag: 'puni/user-platform-organizations/DomainUnsettled',
  message: ({
    organization,
    domain,
    attempts,
  }: {
    organization: string;
    domain: string;
    attempts: number;
  }) =>
    `the claim of ${domain} by the organization ${organization}, or its SSO connections, changed at each of ${String(attempts)} attempts to write it`,
});

export const PuniChallengeTooLong = defineException({
  tag: 'puni/user-platform-organizations/ChallengeTooLong',
  message: ({ bytes }: { bytes: number }) =>
    `a domain challenge of ${String(bytes)} bytes fits no single TXT string of 255 bytes`,
});

export const PuniDomainChecksFailed = defineException({
  tag: 'puni/user-platform-organizations/DomainChecksFailed',
  message: ({ domains }: { domains: readonly string[] }) =>
    `the daily check could not check the verified domains ${domains.join(', ')}; the others were checked`,
});

export const PuniSsoChangeRefused = defineException({
  tag: 'puni/user-platform-organizations/SsoChangeRefused',
  message: ({ error }: { error: string }) =>
    `auth refused the change of an SSO connection as ${error}, so the SSO plugin writes nothing of it`,
});

export const PuniCertificateWarningsFailed = defineException({
  tag: 'puni/user-platform-organizations/CertificateWarningsFailed',
  message: ({ organizations }: { organizations: readonly string[] }) =>
    `the daily job could not warn of the ending signing certificates of the organizations ${organizations.join(', ')}; the others were warned`,
});

export const PuniGraceRemindersFailed = defineException({
  tag: 'puni/user-platform-organizations/GraceRemindersFailed',
  message: ({ organizations }: { organizations: readonly string[] }) =>
    `the daily job could not remind the unlinked members of the organizations ${organizations.join(', ')}; the others were reminded`,
});

export const PuniFeedEventUnreadable = defineException({
  tag: 'puni/user-platform-organizations/FeedEventUnreadable',
  message: ({ cursor, problem }: { cursor: number; problem: string }) =>
    `the feed's event at cursor ${String(cursor)} is no feed record the gateway reads: ${problem}`,
});

export const PuniFeedTopicUnnamed = defineException({
  tag: 'puni/user-platform-organizations/FeedTopicUnnamed',
  message: ({ organization, problem }: { organization: string; problem: string }) =>
    `the change of the organization ${organization} tells no topic of the feed: ${problem}`,
});
