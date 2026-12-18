import { defineException } from 'application-exception';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';

export const PuniGrantTypeTaken = defineException({
  tag: 'puni/user-platform-issuance/GrantTypeTaken',
  message: ({ grantType }: { grantType: string }) =>
    `the grant type ${grantType} has a handler already: register each grant type once`,
});

/** Thrown inside the token endpoint's transaction, so that a refusal rolls back what it wrote. */
export const PuniTokenRefused = defineException({
  tag: 'puni/user-platform-issuance/TokenRefused',
  message: ({ error, error_description: description }: PuniNamedErrorBody) =>
    `the token request is refused: ${error}: ${description}`,
});

export const PuniDelegationsNotEnded = defineException({
  tag: 'puni/user-platform-issuance/DelegationsNotEnded',
  message: ({ grants }: { grants: readonly string[] }) =>
    `the daily job could not revoke the delegations ${grants.join(', ')} past their end; the others were revoked`,
});

export const PuniGrantChangedUnderLock = defineException({
  tag: 'puni/user-platform-issuance/GrantChangedUnderLock',
  message: ({ grant }: { grant: string }) =>
    `the grant ${grant} changed between its read and its revocation, though its organization and tree were locked`,
});

/** A stored grant or chain that no effective grant can be computed from, which no write makes. */
export const PuniGrantUnjudgeable = defineException({
  tag: 'puni/user-platform-issuance/GrantUnjudgeable',
  message: ({ grant, problem }: { grant: string; problem: string }) =>
    `the grant ${grant} cannot be judged: ${problem}`,
});

/** A redemption of an 'as themself' choice given agents it cannot find an implicit one among. */
export const PuniImplicitAgentsUnread = defineException({
  tag: 'puni/user-platform-issuance/ImplicitAgentsUnread',
  message: ({ client }: { client: string }) =>
    `an 'as themself' choice for ${client} was redeemed with no implicitOf on its agents: give the redemption the agent repository`,
});

/** A stored delegation without what each delegation is made with, which no write leaves. */
export const PuniDelegationIncomplete = defineException({
  tag: 'puni/user-platform-issuance/DelegationIncomplete',
  message: ({ grant, missing }: { grant: string; missing: string }) =>
    `the delegation ${grant} has no ${missing}, which every delegation is made with`,
});

/** An id the event feed's topics cannot carry, so its grant-revoked event is not written. */
export const PuniTopicUnnamed = defineException({
  tag: 'puni/user-platform-issuance/TopicUnnamed',
  message: ({ problem }: { problem: string }) =>
    `the grant-revoked event has no topic, so the revocation is rolled back: ${problem}`,
});
