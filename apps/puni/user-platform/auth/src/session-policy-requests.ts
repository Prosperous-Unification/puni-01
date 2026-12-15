import {
  type PuniSessionPolicyChangePorts,
  selfGrantBoundsOf,
  sessionPolicyShownTo,
  setSessionPolicy,
} from '@puni-monorepo/user-platform-identity';
import type { PuniSelfGrantBoundsOf } from '@puni-monorepo/user-platform-organizations';
import type { PuniSessionPolicyRepository } from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import type { PuniSessionPolicyRequests } from './transport/session-policy-routes';

export function sessionPolicyRequestsOf(
  auth: PuniAuth,
  ports: PuniSessionPolicyChangePorts,
): PuniSessionPolicyRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    sessionPolicyShownTo: ({ person }, organization) =>
      sessionPolicyShownTo(ports, { organization, person }),
    setSessionPolicy: ({ person, session }, { organization, policy }) =>
      setSessionPolicy(ports, { organization, person, session, asked: policy }),
  };
}

export function selfGrantBoundsOver(
  sessionPolicies: () => PuniSessionPolicyRepository,
): PuniSelfGrantBoundsOf {
  return (asked) => selfGrantBoundsOf({ sessionPolicies: sessionPolicies() }, asked);
}
