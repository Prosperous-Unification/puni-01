import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import { mint, type PuniMintedToken, type PuniMintPorts } from './mint';

/**
 * The browser's token for the gateway: minted from the self grant that organization selection has
 * just judged live, for the audience the grant stands for, so it names the person with sub_profile
 * user, carries no act and no key, and lasts five minutes. Selection mints a new one each time it
 * is asked while the session and grant live; introspection refuses it once either has ended. Any
 * other kind of grant mints nothing, with a problem that names it.
 */
export function mintSelfToken(
  ports: PuniMintPorts,
  grant: PuniGrant,
): Promise<PuniValueOrProblem<PuniMintedToken>> {
  if (grant.kind !== 'self') {
    return Promise.resolve({
      problem: `the grant ${grant.id} is a ${grant.kind}, not a self grant`,
    });
  }
  return mint(ports, grant, { resource: grant.audience });
}
