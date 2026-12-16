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
import type { PuniIntrospectionEndpoint } from './introspection-endpoint';
import { readSessionOf } from './sso-requests';
import { createDelegationRoutes } from './transport/delegation-routes';
import type { PuniFeedRequests } from './transport/events';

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
export interface PuniDelegationServices {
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

const portsOf = (services: PuniDelegationServices): Ports => ({
  transactionRunner: services.resolve('transactionRunner'),
  locks: services.resolve('storeLocks'),
  clock: services.resolve('clock'),
  grants: services.resolve('grants'),
  agents: services.resolve('agents'),
  memberships: services.resolve('memberships'),
  organizations: services.resolve('organizations'),
  refreshTokens: services.resolve('refreshTokens'),
  eventFeed: services.resolve('eventFeed'),
});

export function delegationRoutesOf(auth: PuniAuth, services: PuniDelegationServices) {
  const ports = portsOf(services);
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

const lapsed = {
  error: 'self-grant-lapsed',
  error_description: "the socket's token is no longer active: authenticate the socket again",
};
const selfGrantRequired = {
  error: 'self-grant-required',
  error_description: "a command is a person's own, and the socket's token is no self token",
};

/**
 * A command the gateway forwards, decided as the revocation route decides one, by the person and
 * session of the self grant the socket's token names instead of the browser's session: the token
 * must be one introspection answers active to the gateway's client, so its grant, session and
 * membership live, and only a self token, which names a person and no agent, may command.
 */
export function gatewayCommandsOf(
  services: () => PuniDelegationServices,
  { answer: introspect }: PuniIntrospectionEndpoint,
): PuniFeedRequests['answerCommand'] {
  return async ({ token, client, grant: delegation }) => {
    const introspected = await introspect({ token, client });
    if ('refusal' in introspected) return introspected;
    if (!introspected.introspection.active) return { refusal: lapsed };
    const ports = portsOf(services());
    const self = await ports.grants.byId(introspected.introspection.grant.id);
    if (self?.kind !== 'self' || self.session === undefined) return { refusal: selfGrantRequired };
    const { organization, person, session } = self;
    const answer = await revokeDelegation(ports, {
      organization,
      grant: delegation,
      person,
      session,
    });
    if ('refusal' in answer) return answer;
    return { answer: { revoked: [...answer.revoked] } };
  };
}
