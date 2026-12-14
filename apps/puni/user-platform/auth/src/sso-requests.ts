import { randomUUID } from 'node:crypto';
import { isAPIError } from 'better-auth/api';
import { type PuniLinkStartPorts, startLink } from '@puni-monorepo/user-platform-identity';
import {
  type PuniSsoRegistrationPorts,
  registerOidcConnection,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniOidcRegistrar } from '@puni-monorepo/user-platform-ports';
import { authPath, type PuniAuth } from './better-auth';
import { logFailure } from './log-failure';
import { withLinkIntent } from './sso-sign-in';
import type { PuniSsoRequests } from './transport/sso-routes';

/** How long an identity provider may take to answer all that its registration asks. */
const discoveryTimeoutMs = 15_000;

/** The session the request with `headers` carries, as the database has it now. */
export async function readSessionOf(auth: PuniAuth, headers: Headers) {
  const query = { disableRefresh: true, disableCookieCache: true };
  const found = await auth.api.getSession({ headers, query });
  return found === null ? undefined : { id: found.session.id, person: found.user.id };
}

/** The plugin checks the role of the session in `headers`, and never discovers by itself. */
function oidcRegistrarOf(auth: PuniAuth, headers: Headers): PuniOidcRegistrar {
  return {
    async register({ id, organization, domain, issuer, discoveryUrl, ...client }) {
      const oidcConfig = {
        ...client,
        discoveryEndpoint: discoveryUrl,
        skipDiscovery: true,
        pkce: true,
        scopes: ['openid', 'email', 'profile'],
      };
      const body = { providerId: id, organizationId: organization, domain, issuer, oidcConfig };
      await auth.api.registerSSOProvider({ headers, body });
    },
  };
}

/** What auth's SSO routes ask, answered by better-auth and the services of the platform. */
export function ssoRequestsOf(
  auth: PuniAuth,
  url: string,
  ports: PuniLinkStartPorts & Omit<PuniSsoRegistrationPorts, 'oidcRegistrar' | 'logFailure'>,
): PuniSsoRequests {
  return {
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async registerConnection({ person, headers }, request) {
      const signal = AbortSignal.timeout(discoveryTimeoutMs);
      try {
        const answer = await registerOidcConnection(
          { ...ports, logFailure, oidcRegistrar: oidcRegistrarOf(auth, headers) },
          { ...request, id: randomUUID(), person, signal },
        );
        if ('refusal' in answer) return answer;
        const { id, domainVerified } = answer.connection;
        const redirectUri = `${url}${authPath}/sso/callback/${id}`;
        return { connection: { id, domain: request.domain, domainVerified, redirectUri } };
      } catch (cause) {
        if (!isAPIError(cause)) throw cause;
        const reason = `better-auth refused the connection: ${cause.message}`;
        return { refusal: { error: 'sso-provider-refused', error_description: reason } };
      }
    },
    async startLink({ person, session, headers }, { connection, callbackUrl, errorUrl }) {
      const body = { providerId: connection, callbackURL: callbackUrl, errorCallbackURL: errorUrl };
      try {
        const answer = await startLink(
          ports,
          { id: randomUUID(), person, session, connection },
          (intent) =>
            withLinkIntent(intent, () =>
              auth.api.signInSSO({ headers, body, returnHeaders: true }),
            ),
        );
        if ('refusal' in answer) return answer;
        const { response, headers: answered } = answer.started;
        return { url: response.url, cookies: answered.getSetCookie() };
      } catch (cause) {
        if (!isAPIError(cause)) throw cause;
        const reason = `the connection signs nobody in: ${cause.message}`;
        return { refusal: { error: 'sso-connection-unusable', error_description: reason } };
      }
    },
  };
}
