import { DiBag } from 'di-bag';
import { createSystemDnsResolver } from './system-resolver.repository';

export const userPlatformDnsModule = DiBag.createBuilder()
  .withServices({ dnsResolver: () => createSystemDnsResolver() })
  .buildModule({
    exportedServiceKeys: ['dnsResolver'],
    moduleLabel: 'puni-user-platform-dns',
  });
