import { isAPIError } from 'better-auth/api';
import { type PuniSelectionBody, readNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import { mintSelfToken } from '@puni-monorepo/user-platform-issuance';
import {
  changeMembership,
  createOrganization,
  type PuniMembershipPorts,
  type PuniSelectionPorts,
  selectOrganization,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniAccessTokenClaims, PuniFeedEvents } from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import type { PuniAuthSettings } from './settings';
import { readSessionOf } from './sso-requests';
import type { PuniMembershipRequests } from './transport/membership-routes';
import type { PuniOrRefusal } from './transport/signed-in';

/**
 * What auth's membership and selection routes ask, answered by the organizations library. Where
 * `gatewayUrl` names a gateway, a selection answers a self token for it, minted once its
 * transaction has committed: introspection, not the mint, keeps it from outliving its session.
 */
export function membershipRequestsOf(
  auth: PuniAuth,
  ports: PuniMembershipPorts & PuniSelectionPorts & { readonly feedEvents: PuniFeedEvents },
  { url: issuer, gatewayUrl }: Pick<PuniAuthSettings, 'url' | 'gatewayUrl'>,
): PuniMembershipRequests {
  const tokenSigner = {
    sign: async (claims: PuniAccessTokenClaims) =>
      (await auth.api.puniSignAccessToken({ body: claims })).token,
  };
  const selfTokenOf = async (
    grant: PuniGrant,
  ): Promise<PuniOrRefusal<Pick<PuniSelectionBody, 'selfToken'>>> => {
    if (gatewayUrl === undefined) return {};
    const minted = await mintSelfToken({ tokenSigner, clock: ports.clock, issuer }, grant);
    if (minted.value === undefined) {
      return { refusal: { error: 'self-token-unminted', error_description: minted.problem } };
    }
    return { selfToken: minted.value };
  };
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
      const token = await selfTokenOf(answer.grant);
      if ('refusal' in token) return token;
      return {
        selection: { grant: id, organization, expiresAt: expiresAt.toISOString(), ...token },
      };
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
