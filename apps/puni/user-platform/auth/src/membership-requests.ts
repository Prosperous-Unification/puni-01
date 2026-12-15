import { isAPIError } from 'better-auth/api';
import { readNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  changeMembership,
  createOrganization,
  type PuniMembershipPorts,
  type PuniSelectionPorts,
  selectOrganization,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import type { PuniMembershipRequests } from './transport/membership-routes';

/** What auth's membership and selection routes ask, answered by the organizations library. */
export function membershipRequestsOf(
  auth: PuniAuth,
  ports: PuniMembershipPorts & PuniSelectionPorts,
): PuniMembershipRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    async selectOrganization({ person, session }, organization) {
      const answer = await selectOrganization(ports, { person, session, organization });
      if ('refusal' in answer) return answer;
      const { id, expiresAt } = answer.grant;
      return { selection: { grant: id, organization, expiresAt: expiresAt.toISOString() } };
    },
    createOrganization: ({ person, session, headers }, asked) =>
      createOrganization(ports, { person, session }, async () => {
        try {
          // The self grant of a selection stands for the active organization.
          const body = { ...asked, keepCurrentActiveOrganization: true };
          const created = await auth.api.createOrganization({ headers, body });
          return { organization: created.id };
        } catch (cause) {
          if (!isAPIError(cause) || cause.statusCode >= 500) throw cause;
          const named = readNamedErrorBody(cause.body).value;
          const refusal = named ?? {
            error: 'organization-refused',
            error_description: cause.message,
          };
          return { refusal, status: cause.statusCode };
        }
      }),
    changeMembership: (change) => changeMembership(ports, change),
  };
}
