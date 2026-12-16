import { DiBag } from 'di-bag';
import type {
  PuniDnsResolver,
  PuniIntrospectionClient,
  PuniJwksSource,
  PuniOutboundFetch,
} from '@puni-monorepo/user-platform-ports';
import { type PuniAuthClientSettings, userPlatformOutboundModule } from './module';

declare const requirements: {
  readonly dnsResolver: PuniDnsResolver;
  readonly authClientSettings: PuniAuthClientSettings;
};

interface Exported {
  readonly outboundFetch: PuniOutboundFetch;
  readonly introspectionClient: PuniIntrospectionClient;
  readonly jwksSource: PuniJwksSource;
}

DiBag.createBuilder()
  .withInstalledModules([userPlatformOutboundModule])
  .withServices({
    dnsResolver: () => requirements.dnsResolver,
    authClientSettings: DiBag.providerWithLifetime({
      provider: () => requirements.authClientSettings,
      lifetime: 'singleton:one-per-container-tree',
    }),
    exported: (exported: Exported) => exported,
  })
  .verifyGraphAtCompileTime() satisfies void;
