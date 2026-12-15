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
