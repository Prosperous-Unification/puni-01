import { defineException } from 'application-exception';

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
