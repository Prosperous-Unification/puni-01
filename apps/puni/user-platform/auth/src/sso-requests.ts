import { randomUUID } from 'node:crypto';
import { isAPIError } from 'better-auth/api';
import {
  enforcedSettingsRefusal,
  type PuniLinkStartPorts,
  type PuniRecoverySessionPorts,
  type PuniSettingsAdmissionPorts,
  recoverySessionRefusal,
  startLink,
} from '@puni-monorepo/user-platform-identity';
import type {
  PuniNamedErrorBody,
  PuniSsoConnectionBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  connectionCertificatesShownTo,
  deleteSsoConnection,
  nameDiscoveryConnection,
  type PuniCertificateStatusPorts,
  type PuniSsoManagementPorts,
  registerSsoConnection,
  updateSsoConnection,
} from '@puni-monorepo/user-platform-organizations';
import type {
  PuniOidcRegistrar,
  PuniSamlRegistrar,
  PuniSignInCounter,
} from '@puni-monorepo/user-platform-ports';
import { authPath, type PuniAuth } from './better-auth';
import { logFailure } from './log-failure';
import { recoveryAdmissionOf } from './recovery-sessions';
import { connectionChangerOf } from './sso-changes';
import { startWithIntent } from './sso-round-trip';
import type { PuniSsoRequests } from './transport/sso-routes';

/** How long an identity provider may take to answer all that its registration asks. */
const providerTimeoutMs = 15_000;

/** The session the request with `headers` carries, as the database has it now. */
export async function readSessionOf(auth: PuniAuth, headers: Headers) {
  const query = { disableRefresh: true, disableCookieCache: true };
  const found = await auth.api.getSession({ headers, query });
  return found === null ? undefined : { id: found.session.id, person: found.user.id };
}

/**
 * Asked of every request before its route, better-auth's included: why its session may not ask
 * it, where an owner's recovery made that session.
 */
export function recoverySessionGuardOf(auth: PuniAuth, ports: () => PuniRecoverySessionPorts) {
  return async (
    request: Request,
    { route, organization }: { readonly route: string; readonly organization: string | undefined },
  ): Promise<PuniNamedErrorBody | undefined> => {
    const found = await readSessionOf(auth, request.headers);
    if (found === undefined) return undefined;
    const path = new URL(request.url).pathname;
    const admission = recoveryAdmissionOf({ method: request.method, route, path, organization });
    return recoverySessionRefusal(ports(), { session: found.id, admission });
  };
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

/** What an identity provider is told of auth, for the connection `id`. */
function samlAddressesOf(url: string, id: string) {
  const base = `${url}${authPath}/sso/saml2/sp`;
  return { entityId: `${base}/metadata?providerId=${id}`, acsUrl: `${base}/acs/${id}` };
}

function samlRegistrarOf(auth: PuniAuth, headers: Headers, url: string): PuniSamlRegistrar {
  return {
    async register({ id, organization, domain, entityId, signInUrl, signingCertificates }) {
      const Binding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
      const samlConfig = {
        entryPoint: signInUrl,
        idpMetadata: {
          entityID: entityId,
          cert: [...signingCertificates],
          singleSignOnService: [{ Binding, Location: signInUrl }],
        },
        wantAssertionsSigned: true,
      };
      // Of SAML, the plugin's issuer is the service provider, so auth itself.
      const { entityId: issuer } = samlAddressesOf(url, id);
      const body = { providerId: id, organizationId: organization, domain, issuer, samlConfig };
      await auth.api.registerSSOProvider({ headers, body });
    },
  };
}

/** What the provider of a connection is told of auth: where it sends people back to. */
function addressesOf(url: string, id: string, protocol: 'oidc' | 'saml') {
  return protocol === 'oidc'
    ? { redirectUri: `${url}${authPath}/sso/callback/${id}` }
    : samlAddressesOf(url, id);
}

/** A refusal of better-auth's, whose text names no secret of the request; its own failure is thrown. */
function refusalOf(cause: unknown, what: string) {
  if (!isAPIError(cause) || cause.statusCode >= 500) throw cause;
  const error = cause.status === 'NOT_FOUND' ? 'sso-connection-not-found' : 'sso-provider-refused';
  return { refusal: { error, error_description: `${what}: ${cause.message}` } };
}

/** What auth's SSO routes ask, answered by better-auth and the services of the platform; a certificate status by the store alone. */
export function ssoRequestsOf(
  auth: PuniAuth,
  url: string,
  ports: PuniLinkStartPorts &
    Omit<PuniSsoManagementPorts, 'logFailure' | 'enforcedSettingsRefusal'> &
    PuniSettingsAdmissionPorts &
    PuniCertificateStatusPorts & {
      readonly signInCounter: Pick<PuniSignInCounter, 'read' | 'endedOf'>;
    },
): PuniSsoRequests {
  const managing = {
    ...ports,
    logFailure,
    enforcedSettingsRefusal: (asked: Parameters<typeof enforcedSettingsRefusal>[1]) =>
      enforcedSettingsRefusal(ports, asked),
  };
  return {
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async registerConnection({ person, session, headers }, request) {
      const id = randomUUID();
      const signal = AbortSignal.timeout(providerTimeoutMs);
      const registrars = {
        oidcRegistrar: oidcRegistrarOf(auth, headers),
        samlRegistrar: samlRegistrarOf(auth, headers, url),
      };
      try {
        const answer = await registerSsoConnection(
          { ...managing, ...registrars },
          { ...request, id, person, session, signal },
        );
        if ('refusal' in answer) return answer;
        const protocol = 'discoveryUrl' in request ? 'oidc' : 'saml';
        const connection: PuniSsoConnectionBody = {
          ...answer.connection,
          domain: request.domain,
          ...addressesOf(url, id, protocol),
        };
        return { connection };
      } catch (cause) {
        return refusalOf(cause, 'better-auth refused the connection');
      }
    },
    async connectionCertificates({ person }, { organization, connection }) {
      const asked = { organization, person, connection };
      const answer = await connectionCertificatesShownTo(managing, asked);
      if ('refusal' in answer) return answer;
      const { certificates, ...status } = answer.certificates;
      const shown = certificates.map(({ notAfter, ...certificate }) => ({
        ...certificate,
        notAfter: notAfter.toISOString(),
      }));
      return { certificates: { ...status, certificates: shown } };
    },
    async updateConnection({ person, session, headers }, request) {
      const signal = AbortSignal.timeout(providerTimeoutMs);
      const ssoConnectionChanger = connectionChangerOf(auth, headers);
      try {
        const answer = await updateSsoConnection(
          { ...managing, ssoConnectionChanger },
          { ...request, person, session, signal },
        );
        if ('refusal' in answer) return answer;
        const { protocol, ...connection } = answer.connection;
        return { connection: { ...connection, ...addressesOf(url, connection.id, protocol) } };
      } catch (cause) {
        return refusalOf(cause, 'better-auth refused the change');
      }
    },
    async deleteConnection({ person, session, headers }, request) {
      const ssoConnectionChanger = connectionChangerOf(auth, headers);
      try {
        return await deleteSsoConnection(
          { ...managing, ssoConnectionChanger },
          { ...request, person, session },
        );
      } catch (cause) {
        return refusalOf(cause, 'better-auth refused the deletion');
      }
    },
    nameDiscoveryConnection: ({ person, session }, request) =>
      nameDiscoveryConnection(managing, { ...request, person, session }),
    async startSignIn({ connection, callbackUrl, errorUrl }, headers) {
      const body = { providerId: connection, callbackURL: callbackUrl, errorCallbackURL: errorUrl };
      try {
        const started = await auth.api.signInSSO({ headers, body, returnHeaders: true });
        return { url: started.response.url, cookies: started.headers.getSetCookie() };
      } catch (cause) {
        if (!isAPIError(cause)) throw cause;
        const reason = `the connection signs nobody in: ${cause.message}`;
        const refusal = { error: 'sso-connection-unusable', error_description: reason };
        return { refusal, status: cause.statusCode };
      }
    },
    async startLink({ person, session, headers }, { connection, callbackUrl, errorUrl }) {
      // Read as the request begins, so that a reset after it is found by the number.
      const signInNumber = await ports.signInCounter.read();
      const body = { providerId: connection, callbackURL: callbackUrl, errorCallbackURL: errorUrl };
      try {
        const answer = await startLink(
          ports,
          { id: randomUUID(), person, session, connection, signInNumber },
          (intent) =>
            startWithIntent(intent, () =>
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
