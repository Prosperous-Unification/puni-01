import { type PuniUnlinkPorts, unlinkMethod } from '@puni-monorepo/user-platform-identity';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import type { PuniLinkedMethodRequests } from './transport/linked-method-routes';

export function linkedMethodRequestsOf(
  auth: PuniAuth,
  ports: PuniUnlinkPorts,
): PuniLinkedMethodRequests {
  return {
    isTrusted: async (address) => (await auth.$context).isTrustedOrigin(address),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    async unlinkMethod({ person, session }, method) {
      const answer = await unlinkMethod(ports, { person, session, method });
      if ('refusal' in answer) return answer;
      return { unlinked: method, endedSessions: answer.endedSessions.length };
    },
  };
}
