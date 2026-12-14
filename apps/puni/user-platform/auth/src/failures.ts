import { defineException } from 'application-exception';

export const PuniSsoSessionUnstamped = defineException({
  tag: 'puni/user-platform-auth/SsoSessionUnstamped',
  message: ({ path }: { path: string }) =>
    `a session was to be made at ${path} without the SSO connection it came through: answer the request through answerBrowser, which keeps it`,
});
