import {
  decideJoinRequest,
  openJoinRequestsOf,
  type PuniJoinPolicyPorts,
  requestToJoin,
  setJoinPolicy,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import type { PuniJoinPolicyRequests } from './transport/join-policy-routes';

export function joinPolicyRequestsOf(
  auth: PuniAuth,
  ports: PuniJoinPolicyPorts,
): PuniJoinPolicyRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    setJoinPolicy: ({ person, session }, asked) =>
      setJoinPolicy(ports, { ...asked, person, session }),
    requestToJoin: ({ person, session }, organization) =>
      requestToJoin(ports, { organization, person, session }),
    openJoinRequestsOf: ({ person }, organization) =>
      openJoinRequestsOf(ports, { organization, person }),
    decideJoinRequest: ({ person, session }, asked) =>
      decideJoinRequest(ports, { ...asked, person, session }),
  };
}
