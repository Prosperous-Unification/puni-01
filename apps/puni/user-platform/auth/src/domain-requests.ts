import {
  claimDomain,
  type PuniDomainPorts,
  verifyDomain,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import type { PuniDomainRequests } from './transport/domain-routes';

export function domainRequestsOf(auth: PuniAuth, ports: PuniDomainPorts): PuniDomainRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    claimDomain: ({ person, session }, key) => claimDomain(ports, { ...key, person, session }),
    verifyDomain: ({ person, session }, key) => verifyDomain(ports, { ...key, person, session }),
  };
}
