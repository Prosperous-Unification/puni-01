import type { PuniReauthenticationWay } from '@puni-monorepo/user-platform-contracts';
import { enforcementRefusal } from '@puni-monorepo/user-platform-identity';
import {
  approveDeviceRequest,
  denyDeviceRequest,
  deviceRequestOf,
  type PuniDeviceApprovalPorts,
} from '@puni-monorepo/user-platform-issuance';
import type {
  PuniDeviceExtensionRepository,
  PuniDeviceRequestCodeRepository,
  PuniLinkedMethodRepository,
  PuniPersonRepository,
} from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import { createDeviceRoutes } from './transport/device-routes';

type PuniWayPorts = Parameters<typeof enforcementRefusal>[0] & {
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly linkedMethods: Pick<PuniLinkedMethodRepository, 'ofPerson'>;
};

// The rule of the re-authentication route, which takes no password at an enforcing domain.
async function reauthenticationWaysOf(
  ports: PuniWayPorts,
  person: string,
): Promise<readonly PuniReauthenticationWay[]> {
  const email = (await ports.people.byId(person))?.email;
  const isEnforced = email !== undefined && (await enforcementRefusal(ports, email)) !== undefined;
  const methods = await ports.linkedMethods.ofPerson(person);
  const hasPassword = methods.some(({ provider }) => provider === 'credential');
  return hasPassword && !isEnforced ? ['password', 'sign-in'] : ['sign-in'];
}

/** The device plugin's rows, by their names in auth's container. */
interface PuniDeviceServices {
  resolve(name: 'deviceRequestCodes'): PuniDeviceRequestCodeRepository;
  resolve(name: 'deviceExtensions'): PuniDeviceExtensionRepository;
}

type PuniDelegatingPorts = Omit<
  PuniDeviceApprovalPorts,
  'reauthenticationWaysOf' | 'deviceRequestCodes' | 'deviceExtensions'
> &
  PuniWayPorts;

export function deviceRoutesOf(
  auth: PuniAuth,
  delegatingPorts: PuniDelegatingPorts,
  services: PuniDeviceServices,
) {
  const ports = {
    ...delegatingPorts,
    deviceRequestCodes: services.resolve('deviceRequestCodes'),
    deviceExtensions: services.resolve('deviceExtensions'),
  };
  const approvalPorts: PuniDeviceApprovalPorts = {
    ...ports,
    reauthenticationWaysOf: (person) => reauthenticationWaysOf(ports, person),
  };
  return createDeviceRoutes({
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    deviceRequestOf: ({ person }, userCode) => deviceRequestOf(ports, { person, userCode }),
    approveDeviceRequest: ({ person, session }, userCode) =>
      approveDeviceRequest(approvalPorts, { person, session, userCode }),
    denyDeviceRequest: ({ person, session }, userCode) =>
      denyDeviceRequest(ports, { person, session, userCode }),
  });
}
