import { DiBag } from 'di-bag';
import type { PuniDnsResolver } from '@puni-monorepo/user-platform-ports';
import { createSafeFetch } from './safe-fetch.repository';

export const userPlatformOutboundModule = DiBag.createBuilder()
  .withServices({
    outboundFetch: ({ dnsResolver }: { readonly dnsResolver: PuniDnsResolver }) =>
      createSafeFetch({ dnsResolver }),
  })
  .buildModule({
    exportedServiceKeys: ['outboundFetch'],
    moduleLabel: 'puni-user-platform-outbound',
  });
