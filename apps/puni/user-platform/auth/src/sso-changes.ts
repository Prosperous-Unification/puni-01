import { AsyncLocalStorage } from 'node:async_hooks';
import type { SSOOptions } from '@better-auth/sso';
import { type } from 'arktype';
import type {
  PuniSsoConnectionChange,
  PuniSsoConnectionChanger,
} from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import { PuniConnectionChangeUnguarded, PuniStoredOidcSettingsUnreadable } from './failures';

type GuardOfMutation = NonNullable<SSOOptions['guardProviderMutation']>;
type GuardDatabase = Parameters<GuardOfMutation>[1]['database'];

interface AskedChange {
  readonly connection: string;
  readonly action: 'update' | 'delete';
  readonly guard: (database: GuardDatabase) => Promise<void>;
}

const askedChange = new AsyncLocalStorage<AskedChange>();

/** Lets only the change auth's route asked, and runs that route's guard. */
export const guardConnectionChange: GuardOfMutation = async (
  { action, provider: { providerId: connection } },
  { database },
) => {
  const asked = askedChange.getStore();
  if (asked?.connection !== connection || asked.action !== action) {
    throw new PuniConnectionChangeUnguarded({ details: { connection, action } });
  }
  await asked.guard(database);
};

const redirectBinding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

function configOf(change: PuniSsoConnectionChange) {
  if (change.protocol === 'saml') {
    if (change.provider === undefined) return {};
    const { entityId, signInUrl, signingCertificates } = change.provider;
    const singleSignOnService = [{ Binding: redirectBinding, Location: signInUrl }];
    const idpMetadata = { entityID: entityId, cert: [...signingCertificates], singleSignOnService };
    return { samlConfig: { entryPoint: signInUrl, idpMetadata } };
  }
  // A new provider's settings are written whole under the plugin's lock: see replaceOidcSettings.
  if (change.provider !== undefined) return { issuer: change.provider.issuer };
  const { clientId, clientSecret } = change;
  const oidcConfig = {
    ...(clientId !== undefined && { clientId }),
    ...(clientSecret !== undefined && { clientSecret }),
  };
  return Object.keys(oidcConfig).length > 0 ? { oidcConfig } : {};
}

type OidcChange = Extract<PuniSsoConnectionChange, { protocol: 'oidc' }>;
type OidcProvider = NonNullable<OidcChange['provider']>;

// What of the stored settings is auth's own, and so outlives a change of provider.
const keptOidcSettings = type('string.json.parse').to({
  '+': 'delete',
  clientId: 'string',
  clientSecret: 'string',
  'pkce?': 'boolean',
  'scopes?': 'string[]',
});

/**
 * The plugin merges an update into the stored settings and keeps each endpoint the update leaves
 * out, such as a UserInfo endpoint the new issuer has none of; so nothing of the old provider but
 * auth's own client values is kept.
 */
async function replaceOidcSettings(
  database: GuardDatabase,
  { id, provider, clientId, clientSecret }: OidcChange & { readonly provider: OidcProvider },
): Promise<void> {
  const where = [{ field: 'providerId', value: id }];
  const row = await database.findOne<{ oidcConfig?: string | null }>({
    model: 'ssoProvider',
    where,
  });
  const kept = keptOidcSettings(row?.oidcConfig ?? undefined);
  if (kept instanceof type.errors) {
    throw new PuniStoredOidcSettingsUnreadable({
      details: { connection: id, problem: kept.summary },
    });
  }
  const { discoveryUrl, userInfoEndpoint, ...endpoints } = provider;
  const oidcConfig = {
    ...kept,
    ...endpoints,
    discoveryEndpoint: discoveryUrl,
    ...(userInfoEndpoint !== undefined && { userInfoEndpoint }),
    ...(clientId !== undefined && { clientId }),
    ...(clientSecret !== undefined && { clientSecret }),
  };
  await database.update({
    model: 'ssoProvider',
    where,
    update: { oidcConfig: JSON.stringify(oidcConfig) },
  });
}

/** Each endpoint reads through the outer adapter before its transaction, so it is called outside one. */
export function connectionChangerOf(auth: PuniAuth, headers: Headers): PuniSsoConnectionChanger {
  return {
    async update(change, guard) {
      const body = {
        providerId: change.id,
        ...(change.domain !== undefined && { domain: change.domain }),
        ...configOf(change),
      };
      let failure: unknown;
      const guardThenReplace = async (database: GuardDatabase) => {
        await guard();
        if (change.protocol !== 'oidc' || change.provider === undefined) return;
        try {
          await replaceOidcSettings(database, { ...change, provider: change.provider });
        } catch (cause) {
          // The plugin answers every failure of its guard as one conflict, which names no cause.
          failure = cause;
          throw cause;
        }
      };
      const asked = { connection: change.id, action: 'update', guard: guardThenReplace } as const;
      try {
        await askedChange.run(asked, () => auth.api.updateSSOProvider({ headers, body }));
      } catch (cause) {
        throw failure ?? cause;
      }
    },
    async remove(connection, guard) {
      const body = { providerId: connection };
      const asked = { connection, action: 'delete', guard: () => guard() } as const;
      await askedChange.run(asked, () => auth.api.deleteSSOProvider({ headers, body }));
    },
  };
}
