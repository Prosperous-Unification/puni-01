import { DiBag } from 'di-bag';
import type { PuniDnsResolver } from '@puni-monorepo/user-platform-ports';
import {
  createAuthServer,
  createIntrospectionClient,
  type PuniAuthServer,
  type PuniAuthServerOptions,
  type PuniResourceClientOptions,
} from './introspection-client.repository';
import { createJwksSource } from './jwks-source.repository';
import { createSafeFetch } from './safe-fetch.repository';

const shared = 'singleton:one-per-container-tree';

/** What a resource server is to auth: its issuer, and the client and key it introspects as. */
export type PuniAuthClientSettings = Pick<PuniAuthServerOptions, 'issuer'> &
  Pick<PuniResourceClientOptions, 'clientId' | 'clientKey'>;

interface PuniAuthClientRequirements {
  readonly authClientSettings: PuniAuthClientSettings;
}

export const userPlatformOutboundModule = DiBag.createBuilder()
  .withServices({
    outboundFetch: ({ dnsResolver }: { readonly dnsResolver: PuniDnsResolver }) =>
      createSafeFetch({ dnsResolver }),
    authServer: DiBag.providerWithLifetime({
      provider: ({ authClientSettings }: PuniAuthClientRequirements) =>
        createAuthServer({ issuer: authClientSettings.issuer }),
      lifetime: shared,
    }),
    introspectionClient: ({
      authServer,
      authClientSettings: { clientId, clientKey },
    }: PuniAuthClientRequirements & { readonly authServer: PuniAuthServer }) =>
      createIntrospectionClient({ authServer, clientId, clientKey }),
    jwksSource: DiBag.providerWithLifetime({
      provider: ({ authServer }: { readonly authServer: PuniAuthServer }) =>
        createJwksSource({ authServer }),
      lifetime: shared,
    }),
  })
  .buildModule({
    exportedServiceKeys: ['outboundFetch', 'introspectionClient', 'jwksSource'],
    moduleLabel: 'puni-user-platform-outbound',
  });
