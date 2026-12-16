import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResourceUriSchema } from '@better-auth/oauth-provider';
import { type } from 'arktype';
import { readUserPlatformConfig } from '@puni-monorepo/user-platform-config';
import { isReservedClaim } from '@puni-monorepo/user-platform-contracts';
import type { PuniEmailSettings } from '@puni-monorepo/user-platform-email';
import { readStoreConfig } from '@puni-monorepo/user-platform-store';
import { isAddressOrRange } from './caller-address';

/** The id and then the secret of the client registered by hand with each social provider. */
const socialClientSettings = {
  google: ['PUNI_AUTH_GOOGLE_CLIENT_ID', 'PUNI_AUTH_GOOGLE_CLIENT_SECRET'],
  github: ['PUNI_AUTH_GITHUB_CLIENT_ID', 'PUNI_AUTH_GITHUB_CLIENT_SECRET'],
  microsoft: ['PUNI_AUTH_MICROSOFT_CLIENT_ID', 'PUNI_AUTH_MICROSOFT_CLIENT_SECRET'],
} as const;

/**
 * By each resource's URI, as JSON: the claims its tokens carry besides auth's own, and the client
 * of its server, the one that alone introspects them. These are the resources a client may ask
 * for (RFC 8707): `betterAuthOptionsOf` makes each a row at start-up, disables any other, and links
 * each new client to them all.
 */
const resourceConfiguration = type('string.json.parse')
  .to({
    '[string]': {
      claims: { '[string]': 'string | number | boolean' },
      'introspectionClient?': 'string > 0',
    },
  })
  .narrow((resources, context) => {
    // As oauth-provider requires of a resource row, which it skips for any other identifier.
    const unnamed = Object.keys(resources).filter(
      (resource) => !ResourceUriSchema.safeParse(resource).success,
    );
    if (unnamed.length > 0) {
      return context.reject({
        expected: `keyed by absolute URIs with no fragment, not ${unnamed.join(', ')}`,
      });
    }
    const reserved = Object.entries(resources).flatMap(([resource, { claims }]) =>
      Object.keys(claims)
        .filter(isReservedClaim)
        .map((claim) => `${claim} of ${resource}`),
    );
    if (reserved.length === 0) return true;
    return context.reject({ expected: `claims auth does not reserve, not ${reserved.join(', ')}` });
  });

const origin = /^https?:\/\/[^\s/?#@]+$/u;

const declaredSettings = type({
  PUNI_AUTH_URL: type(origin).describe(
    'the http or https origin people reach auth at, with no path or final slash',
  ),
  // The audience of the browser's self tokens; without it, organization selection mints none.
  'PUNI_AUTH_GATEWAY_URL?': type(origin).describe(
    'the http or https origin of the gateway, with no path or final slash',
  ),
  PUNI_AUTH_PORT: type('string.integer.parse').to('0 <= number <= 65535').default('3000'),
  PUNI_AUTH_SECRET: 'string >= 32',
  PUNI_AUTH_SCIM_HASH_SECRET: 'string >= 32',
  'PUNI_AUTH_TRUSTED_PROXIES?': type('string').narrow(
    (given, context) =>
      given.split(',').every((entry) => isAddressOrRange(entry.trim())) ||
      context.mustBe(
        'a comma-separated list of IP addresses or ranges, as 192.0.2.5,2001:db8::/64',
      ),
  ),
  PUNI_AUTH_CHALLENGE_TOKEN: 'string >= 32',
  PUNI_STORE_DIALECT: "'sqlite' | 'postgres' = 'sqlite'",
  'PUNI_STORE_FILE?': 'string',
  'PUNI_STORE_URL?': 'string',
  'PUNI_AUTH_GOOGLE_CLIENT_ID?': 'string',
  'PUNI_AUTH_GOOGLE_CLIENT_SECRET?': 'string',
  'PUNI_AUTH_GITHUB_CLIENT_ID?': 'string',
  'PUNI_AUTH_GITHUB_CLIENT_SECRET?': 'string',
  'PUNI_AUTH_MICROSOFT_CLIENT_ID?': 'string',
  'PUNI_AUTH_MICROSOFT_CLIENT_SECRET?': 'string',
  PUNI_EMAIL_TRANSPORT: "'outbox' | 'smtp' = 'outbox'",
  'PUNI_EMAIL_OUTBOX?': 'string',
  'PUNI_EMAIL_SMTP_URL?': type(/^smtps?:\/\/\S+$/u).describe('an smtp: or smtps: address'),
  'PUNI_EMAIL_FROM?': 'string.email',
  'PUNI_AUTH_RESOURCES?': resourceConfiguration,
});
type DeclaredSettings = typeof declaredSettings.infer;

/** The settings that what is given asks for, each with what asks for it. */
function settingsAskedFor(given: DeclaredSettings): readonly (readonly [string, string])[] {
  const ofStore =
    given.PUNI_STORE_DIALECT === 'postgres'
      ? (['PUNI_STORE_URL', 'the dialect postgres'] as const)
      : (['PUNI_STORE_FILE', 'the dialect sqlite'] as const);
  const ofClients = Object.values(socialClientSettings).flatMap(([id, secret]) => [
    ...(given[id] === undefined ? [] : [[secret, id] as const]),
    ...(given[secret] === undefined ? [] : [[id, secret] as const]),
  ]);
  const ofEmail =
    given.PUNI_EMAIL_TRANSPORT === 'smtp'
      ? (['PUNI_EMAIL_SMTP_URL', 'PUNI_EMAIL_FROM'] as const).map(
          (name) => [name, 'the email transport smtp'] as const,
        )
      : [];
  return [ofStore, ...ofClients, ...ofEmail];
}

/** Whether the gateway, where one is named, is a resource whose server's client introspects. */
function isGatewayIntrospected(given: DeclaredSettings): boolean {
  const gateway = given.PUNI_AUTH_GATEWAY_URL;
  const resources = given.PUNI_AUTH_RESOURCES ?? {};
  return (
    gateway === undefined ||
    (Object.hasOwn(resources, gateway) && resources[gateway]?.introspectionClient !== undefined)
  );
}

const settings = declaredSettings.narrow((given, context) => {
  const missing = settingsAskedFor(given).filter(([name]) => !(name in given));
  for (const [name, asking] of missing) {
    context.reject({ path: [name], expected: `given, since ${asking} needs it` });
  }
  const isIntrospected = isGatewayIntrospected(given);
  if (!isIntrospected) {
    context.reject({
      path: ['PUNI_AUTH_RESOURCES'],
      expected: `one that names ${String(given.PUNI_AUTH_GATEWAY_URL)} with an introspectionClient, since PUNI_AUTH_GATEWAY_URL is that gateway`,
    });
  }
  return missing.length === 0 && isIntrospected;
});

function readSocialClient(given: DeclaredSettings, name: keyof typeof socialClientSettings) {
  const [id, secret] = socialClientSettings[name];
  const clientId = given[id];
  const clientSecret = given[secret];
  return clientId === undefined || clientSecret === undefined
    ? undefined
    : { clientId, clientSecret };
}

/** Mail is written to an outbox, a directory nothing delivers from, unless SMTP is named. */
function readEmailSettings(given: DeclaredSettings): PuniEmailSettings {
  const url = given.PUNI_EMAIL_SMTP_URL;
  const from = given.PUNI_EMAIL_FROM;
  if (given.PUNI_EMAIL_TRANSPORT === 'smtp' && url !== undefined && from !== undefined) {
    return { transport: 'smtp', url, from };
  }
  const directory = given.PUNI_EMAIL_OUTBOX ?? join(tmpdir(), 'puni-auth-outbox');
  return { transport: 'outbox', directory };
}

export function readAuthSettings(variables: Readonly<Record<string, string | undefined>>) {
  const given = readUserPlatformConfig(settings, variables);
  return {
    url: given.PUNI_AUTH_URL,
    gatewayUrl: given.PUNI_AUTH_GATEWAY_URL,
    port: given.PUNI_AUTH_PORT,
    secret: given.PUNI_AUTH_SECRET,
    scimHashSecret: given.PUNI_AUTH_SCIM_HASH_SECRET,
    // The fe's server and any host in front of it, whose X-Forwarded-For entries auth believes.
    trustedProxies: given.PUNI_AUTH_TRUSTED_PROXIES?.split(',').map((entry) => entry.trim()) ?? [],
    // The token the test challenge passes, while the owner has chosen no provider. It is required,
    // so that no auth starts whose email sign-up asks no challenge.
    challengeToken: given.PUNI_AUTH_CHALLENGE_TOKEN,
    storeConfig: readStoreConfig(
      given.PUNI_STORE_DIALECT === 'postgres'
        ? { dialect: 'postgres', url: given.PUNI_STORE_URL }
        : { dialect: 'sqlite', file: given.PUNI_STORE_FILE },
    ),
    socialClients: {
      google: readSocialClient(given, 'google'),
      github: readSocialClient(given, 'github'),
      microsoft: readSocialClient(given, 'microsoft'),
    },
    email: readEmailSettings(given),
    resources: given.PUNI_AUTH_RESOURCES ?? {},
  };
}

export type PuniAuthSettings = ReturnType<typeof readAuthSettings>;
