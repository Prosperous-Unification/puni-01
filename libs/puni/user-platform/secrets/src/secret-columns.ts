/**
 * How each column that holds a secret is stored. SCIM keeps its tokens as digests and has no other
 * secret; a session's token stays as it is, because better-auth uses the one it reads again.
 */
export type PuniSecretTreatment =
  | 'encrypted'
  /** A lookup by the stored hash finds nothing, so that one read from the database opens nothing. */
  | 'hashed'
  /** As `hashed`, but a lookup by the hash that names the other row finds this one. */
  | 'hashed-reference';

export const secretColumns: Readonly<
  Record<string, Readonly<Record<string, PuniSecretTreatment>>>
> = {
  account: { accessToken: 'encrypted', refreshToken: 'encrypted', idToken: 'encrypted' },
  ssoProvider: { oidcConfig: 'encrypted', samlConfig: 'encrypted' },
  jwks: { privateKey: 'encrypted' },
  deviceCode: { deviceCode: 'hashed' },
  device_extension: { deviceCode: 'hashed-reference' },
};
