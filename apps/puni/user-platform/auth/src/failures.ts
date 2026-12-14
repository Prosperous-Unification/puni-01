import { defineException } from 'application-exception';

export const PuniSsoSessionUnstamped = defineException({
  tag: 'puni/user-platform-auth/SsoSessionUnstamped',
  message: ({ path }: { path: string }) =>
    `a session was to be made at ${path} without the SSO connection it came through: answer the request through answerBrowser, which keeps it`,
});

export const PuniTrustedOriginUnworded = defineException({
  tag: 'puni/user-platform-auth/TrustedOriginUnworded',
  message: ({ origin }: { origin: string }) =>
    `the trusted origin ${origin} cannot be named in a content security policy short of letting every host in: name each host, or a domain of two labels or more, as https://*.example.com`,
});

export const PuniLinkingUnguarded = defineException({
  tag: 'puni/user-platform-auth/LinkingUnguarded',
  message: () =>
    "auth would link a sign-in to an account nobody has proven the address of, with its earlier holder's ways in: give better-auth the account hook of linkingHooksOf",
});
