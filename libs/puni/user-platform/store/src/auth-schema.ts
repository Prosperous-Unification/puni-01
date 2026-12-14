import { oauthProvider } from '@better-auth/oauth-provider';
import { passkey } from '@better-auth/passkey';
import { scim } from '@better-auth/scim';
import { sso } from '@better-auth/sso';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth';
import { deviceAuthorization, jwt, organization } from 'better-auth/plugins';

/** Auth's own tables. The row of `lock_row` with the id `key` is the lock of that key. */
const userPlatformSchema = {
  id: 'puni-user-platform',
  schema: { lock_row: { fields: {} } },
} satisfies BetterAuthPlugin;

/** Its type lets a table be undefined, which the type of a better-auth plugin does not. */
function scimPlugin(credentialHashSecret: string) {
  const { schema, ...plugin } = scim({
    connections: [],
    managedConnections: { credentialHashSecret },
  });
  const tables = Object.entries(schema).flatMap(([name, table]) =>
    table === undefined ? [] : [[name, table] as const],
  );
  return { ...plugin, schema: Object.fromEntries(tables) };
}

/** The options that decide which tables and columns better-auth has. */
export function authSchemaOptions({
  scimCredentialHashSecret,
}: {
  readonly scimCredentialHashSecret: string;
}) {
  return {
    plugins: [
      organization(),
      sso(),
      scimPlugin(scimCredentialHashSecret),
      passkey(),
      oauthProvider({ loginPage: '/sign-in', consentPage: '/consent' }),
      jwt(),
      deviceAuthorization(),
      userPlatformSchema,
    ],
  } satisfies BetterAuthOptions;
}
