import { DiBag } from 'di-bag';
import type { PuniDnsResolver } from '@puni-monorepo/user-platform-ports';
import { userPlatformOutboundModule } from './module';

declare const requirements: { readonly dnsResolver: PuniDnsResolver };

DiBag.createBuilder()
  .withInstalledModules([userPlatformOutboundModule])
  .withServices({ dnsResolver: () => requirements.dnsResolver })
  .verifyGraphAtCompileTime() satisfies void;
