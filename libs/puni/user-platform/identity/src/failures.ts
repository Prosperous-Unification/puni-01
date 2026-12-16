import { defineException } from 'application-exception';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';

export const PuniSsoConnectionMissing = defineException({
  tag: 'puni/user-platform-identity/SsoConnectionMissing',
  message: ({ connection }: { connection: string }) =>
    `a sign-in came through the SSO connection ${connection}, which has no row of an organization`,
});

export const PuniCleanupUndone = defineException({
  tag: 'puni/user-platform-identity/CleanupUndone',
  message: ({ because }: { because: 'already-verified' | 'more-to-lock' }) =>
    `the cleanup of a never-verified account was rolled back: ${because}`,
});

export const PuniPasskeyRegistrationUndone = defineException({
  tag: 'puni/user-platform-identity/PasskeyRegistrationUndone',
  message: () => 'the passkey plugin refused the registration, so all it wrote is rolled back',
});

export const PuniGrantNotRevoked = defineException({
  tag: 'puni/user-platform-identity/GrantNotRevoked',
  message: ({ grant }: { grant: string }) =>
    `the grant ${grant} was changed under its lock, so it is not revoked and nothing is cleaned`,
});

export const PuniPersonMissing = defineException({
  tag: 'puni/user-platform-identity/PersonMissing',
  message: ({ person }: { person: string }) =>
    `the password of ${person} was not reset: there is no such person, so all of it is rolled back`,
});

export const PuniUnlinkUndone = defineException({
  tag: 'puni/user-platform-identity/UnlinkUndone',
  message: (
    details:
      | { readonly because: 'more-to-lock' | 'person-missing' }
      | { readonly because: 'refused'; readonly refusal: PuniNamedErrorBody },
  ) => {
    switch (details.because) {
      case 'refused':
        return `the unlink was refused as ${details.refusal.error}, so all it wrote is rolled back`;
      case 'person-missing':
        return 'the unlink found no row of the person to write the end of their sign-ins on, so all it wrote is rolled back';
      case 'more-to-lock':
        return 'the unlink was rolled back to lock an organization the person came to meanwhile';
    }
  },
});

export const PuniDeprovisionUndone = defineException({
  tag: 'puni/user-platform-identity/DeprovisionUndone',
  message: ({ because }: { readonly because: 'more-to-lock' | 'person-missing' }) =>
    because === 'more-to-lock'
      ? 'the deprovisioning was rolled back to lock a grant the person made meanwhile'
      : 'the deprovisioning found no row of the person to write the end of their sign-ins on, so all it wrote is rolled back',
});

export const PuniOwnedOrganizationsUnsettled = defineException({
  tag: 'puni/user-platform-identity/OwnedOrganizationsUnsettled',
  message: ({ person, attempts }: { person: string; attempts: number }) =>
    `${person} came to own another organization in each of ${String(attempts)} attempts to delete a passkey, so it is not deleted`,
});

export const PuniFeedTopicUnnamed = defineException({
  tag: 'puni/user-platform-identity/FeedTopicUnnamed',
  message: ({ organization, problem }: { organization: string; problem: string }) =>
    `the change of a linked state tells the organization ${organization}, which names no topic of the feed: ${problem}`,
});
