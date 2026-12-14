import { defineException } from 'application-exception';

export const PuniSsoConnectionMissing = defineException({
  tag: 'puni/user-platform-identity/SsoConnectionMissing',
  message: ({ connection }: { connection: string }) =>
    `a sign-in came through the SSO connection ${connection}, which has no row of an organization`,
});
