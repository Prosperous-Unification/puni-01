import type { PuniDelegationBody } from '@puni-monorepo/user-platform-contracts';
import {
  delegationsOfOrganization,
  delegationsOfPerson,
  type PuniDelegationReadingPorts,
  type PuniDelegationRevocationPorts,
  type PuniDelegationView,
  revokeDelegation,
} from '@puni-monorepo/user-platform-issuance';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import { createDelegationRoutes } from './transport/delegation-routes';

const bodyOf = ({ createdAt, expiresAt, ...view }: PuniDelegationView): PuniDelegationBody => ({
  ...view,
  scopes: [...view.scopes],
  targets: [...view.targets],
  chain: [...view.chain],
  createdAt: createdAt.toISOString(),
  expiresAt: expiresAt.toISOString(),
});

type Ports = PuniDelegationReadingPorts & PuniDelegationRevocationPorts;

/** The services seeing and revoking delegations read, by their names in auth's container. */
interface PuniDelegationServices {
  resolve(name: 'transactionRunner'): Ports['transactionRunner'];
  resolve(name: 'storeLocks'): Ports['locks'];
  resolve(name: 'clock'): Ports['clock'];
  resolve(name: 'grants'): Ports['grants'];
  resolve(name: 'agents'): Ports['agents'];
  resolve(name: 'memberships'): Ports['memberships'];
  resolve(name: 'organizations'): Ports['organizations'];
  resolve(name: 'refreshTokens'): Ports['refreshTokens'];
  resolve(name: 'eventFeed'): Ports['eventFeed'];
}

export function delegationRoutesOf(auth: PuniAuth, services: PuniDelegationServices) {
  const ports: Ports = {
    transactionRunner: services.resolve('transactionRunner'),
    locks: services.resolve('storeLocks'),
    clock: services.resolve('clock'),
    grants: services.resolve('grants'),
    agents: services.resolve('agents'),
    memberships: services.resolve('memberships'),
    organizations: services.resolve('organizations'),
    refreshTokens: services.resolve('refreshTokens'),
    eventFeed: services.resolve('eventFeed'),
  };
  return createDelegationRoutes({
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    delegationsOf: async ({ person }) => (await delegationsOfPerson(ports, { person })).map(bodyOf),
    async organizationDelegationsOf({ person }, organization) {
      const answer = await delegationsOfOrganization(ports, { organization, person });
      if ('refusal' in answer) return answer;
      return { delegations: answer.delegations.map(bodyOf) };
    },
    async revokeDelegation({ person, session }, { organization, delegation }) {
      const asked = { organization, grant: delegation, person, session };
      const answer = await revokeDelegation(ports, asked);
      if ('refusal' in answer) return answer;
      return { answer: { revoked: [...answer.revoked] } };
    },
  });
}
