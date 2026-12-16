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

export const PuniAuthorizationCodeUnreadable = defineException({
  tag: 'puni/user-platform-auth/AuthorizationCodeUnreadable',
  message: ({ problem }: { problem: string }) =>
    `a stored authorization code is not in the shape oauth-provider 1.7.30 writes, so the installed oauth-provider is another: ${problem}`,
});

export const PuniDeviceCodeUnreadable = defineException({
  tag: 'puni/user-platform-auth/DeviceCodeUnreadable',
  message: ({ problem }: { problem: string }) =>
    `a stored device code is not in the shape the device plugin of better-auth 1.7.30 writes, so the installed plugin is another: ${problem}`,
});

export const PuniDeviceExtensionUnwritten = defineException({
  tag: 'puni/user-platform-auth/DeviceExtensionUnwritten',
  message: () =>
    'the device plugin answered a device request without a device_code, so auth has no code to store its request beside',
});

export const PuniOAuthProviderUnmounted = defineException({
  tag: 'puni/user-platform-auth/OAuthProviderUnmounted',
  message: () =>
    "the store's options mount no oauth-provider, whose authorize, consent and client check auth's token endpoint rests on",
});

export const PuniResourcesUnregistered = defineException({
  tag: 'puni/user-platform-auth/ResourcesUnregistered',
  message: ({ missing }: { missing: string }) =>
    `PUNI_AUTH_RESOURCES names ${missing}, of which oauth-provider made no resource row at start-up: each must be an absolute URI with no fragment, and the store must be migrated and reachable`,
});

export const PuniConnectionChangeUnguarded = defineException({
  tag: 'puni/user-platform-auth/ConnectionChangeUnguarded',
  message: ({ connection, action }: { connection: string; action: string }) =>
    `the SSO plugin was to ${action} the connection ${connection} outside auth's own route, whose guard alone may let it: call it through connectionChangerOf`,
});

export const PuniStoredOidcSettingsUnreadable = defineException({
  tag: 'puni/user-platform-auth/StoredOidcSettingsUnreadable',
  message: ({ connection, problem }: { connection: string; problem: string }) =>
    `the stored OIDC settings of the connection ${connection} are not in the shape the SSO plugin 1.7.30 writes, so the installed plugin is another: ${problem}`,
});

export const PuniScimConnectionUnnamed = defineException({
  tag: 'puni/user-platform-auth/ScimConnectionUnnamed',
  message: ({ path }: { path: string }) =>
    `the SCIM plugin wrote a person at ${path} without the connection of the request, which @better-auth/scim 1.7.30 sets before its endpoints run`,
});

export const PuniScimDecommissionDeadlocked = defineException({
  tag: 'puni/user-platform-auth/ScimDecommissionDeadlocked',
  message: ({ connection, attempts }: { connection: string; attempts: number }) =>
    `PostgreSQL ended the decommissioning of the SCIM connection ${connection} as a deadlock at each of ${String(attempts)} attempts`,
});

export const PuniScimUserUnreadable = defineException({
  tag: 'puni/user-platform-auth/ScimUserUnreadable',
  message: ({ problem }: { problem: string }) =>
    `a stored SCIM user is not in the shape the SCIM plugin 1.7.30 writes, so the installed plugin is another: ${problem}`,
});
