import { getOAuthProviderState, verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { APIError, isAPIError } from 'better-auth/api';
import {
  type PuniConsentAnswerBody,
  readNamedErrorBody,
} from '@puni-monorepo/user-platform-contracts';
import {
  consentOptionsOf,
  consentReferenceOf,
  endExpiredDelegations,
  type PuniConsentChoicePorts,
  type PuniConsentOptionPorts,
  type PuniDcrSettingPorts,
  type PuniDelegationEndPorts,
  setDcrSetting,
  writeConsentChoice,
} from '@puni-monorepo/user-platform-issuance';
import type {
  PuniAgentRepository,
  PuniClientOriginRepository,
  PuniConsentChoiceRepository,
  PuniDcrSettingRepository,
  PuniMembershipRepository,
  PuniRolloutRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import type { PuniAuthSettings } from './settings';
import { logFailure } from './log-failure';
import { readSessionOf } from './sso-requests';
import type { PuniConsentChoiceRequests } from './transport/consent-routes';

/** oauth-provider's own parameters of a signed request, and the prompt it drops on its way back. */
const unsignedParameters = ['sig', 'exp', 'ba_iat', 'ba_pl', 'ba_param', 'prompt'];

/**
 * One authorize request's digest, the same for the query oauth-provider signed for the consent
 * page and for the one it authorizes again once the choice is made.
 */
async function signedRequestDigestOf(query: string): Promise<string> {
  const parameters = new URLSearchParams(query);
  for (const name of unsignedParameters) parameters.delete(name);
  const canonical = [...parameters.entries()]
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .sort()
    .join('&');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return new Uint8Array(digest).toBase64({ alphabet: 'base64url', omitPadding: true });
}

interface PuniConsentReferencePorts {
  readonly clock: PuniConsentChoicePorts['clock'];
  readonly consentChoices: Pick<PuniConsentChoiceRepository, 'pendingOf'>;
}

const consentPage = '/consent';

/**
 * oauth-provider's `postLogin`: every authorize goes to auth's consent page until the session has a
 * choice for that very request, and the code is given that choice's id as its consent reference.
 * The request is the one oauth-provider keeps for the running call, read again for each.
 */
export function consentPostLoginOf(ports: () => PuniConsentReferencePorts) {
  const referenceOf = async (session: { readonly id: string } | undefined) => {
    const query = (await getOAuthProviderState())?.query;
    if (query === undefined || session === undefined) return undefined;
    const requestDigest = await signedRequestDigestOf(query);
    return consentReferenceOf(ports(), { session: session.id, requestDigest });
  };
  return {
    page: consentPage,
    shouldRedirect: async ({ session }: { readonly session: { readonly id: string } }) =>
      (await referenceOf(session)) === undefined,
    // oauth-provider's consent route asks for none first, so one sent by itself is refused here.
    consentReferenceId: async ({ session }: { readonly session?: { readonly id: string } }) =>
      (await referenceOf(session)) ??
      Promise.reject(
        new APIError('BAD_REQUEST', {
          error: 'invalid_request',
          error_description: "the request has no choice of auth's consent page",
        }),
      ),
  };
}

/** The services a consent is written, judged and redeemed by, by their names in auth's container. */
interface PuniConsentServices {
  resolve(name: 'agents'): PuniAgentRepository;
  resolve(name: 'consentChoices'): PuniConsentChoiceRepository;
  resolve(name: 'memberships'): PuniMembershipRepository;
  resolve(name: 'rollouts'): PuniRolloutRepository;
  resolve(name: 'ssoConnections'): PuniSsoConnectionRepository;
  resolve(name: 'clientOrigins'): PuniClientOriginRepository;
  resolve(name: 'dcrSettings'): PuniDcrSettingRepository;
}

/**
 * The agents and choices a consent writes, and what it is judged by, besides the session and its
 * clock, when it is written and when its code is redeemed. The clients that `resources` names
 * introspect for their servers; no organization's DCR setting refuses them.
 */
export function consentPortsOf(
  services: PuniConsentServices,
  resources: PuniAuthSettings['resources'],
) {
  return {
    agents: services.resolve('agents'),
    consentChoices: services.resolve('consentChoices'),
    memberships: services.resolve('memberships'),
    rollouts: services.resolve('rollouts'),
    ssoConnections: services.resolve('ssoConnections'),
    clientOrigins: services.resolve('clientOrigins'),
    dcrSettings: services.resolve('dcrSettings'),
    namedClients: new Set(
      Object.values(resources).flatMap(({ introspectionClient }) =>
        introspectionClient === undefined ? [] : [introspectionClient],
      ),
    ),
  };
}

type Ends = PuniDelegationEndPorts;

/** The services the daily end of delegations reads, by their names in auth's container. */
interface PuniDelegationEndServices {
  resolve(name: 'transactionRunner'): Ends['transactionRunner'];
  resolve(name: 'storeLocks'): Ends['locks'];
  resolve(name: 'clock'): Ends['clock'];
  resolve(name: 'grants'): Ends['grants'];
  resolve(name: 'refreshTokens'): Ends['refreshTokens'];
}

/** The daily job that revokes delegations past their end, so their consent rows go with them. */
export function delegationEndsOf(services: PuniDelegationEndServices) {
  return () =>
    endExpiredDelegations({
      transactionRunner: services.resolve('transactionRunner'),
      locks: services.resolve('storeLocks'),
      clock: services.resolve('clock'),
      grants: services.resolve('grants'),
      refreshTokens: services.resolve('refreshTokens'),
      logFailure,
    });
}

/** The refusal of oauth-provider's consent, which a page shows, or the cause where it failed. */
function consentRefusalOf(cause: unknown) {
  if (!isAPIError(cause) || cause.statusCode >= 500) throw cause;
  const named = readNamedErrorBody(cause.body).value;
  return { refusal: named ?? { error: 'consent-refused', error_description: cause.message } };
}

/**
 * Auth's consent routes: the signed request is proved, the choice written in a transaction of auth,
 * and oauth-provider's consent called after it, since it reads and writes through the outer adapter;
 * and the picker's options and the organization's DCR setting.
 */
export function consentChoiceRequestsOf(
  auth: PuniAuth,
  ports: PuniConsentChoicePorts & PuniConsentOptionPorts & PuniDcrSettingPorts,
): PuniConsentChoiceRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    consentOptionsOf: ({ person }) => consentOptionsOf(ports, { person }),
    setDcrSetting: ({ person, session }, asked) =>
      setDcrSetting(ports, { ...asked, person, session }),
    async chooseConsent({ person, session, headers }, organization, asked) {
      const { oauthQuery } = asked;
      const query = new URLSearchParams(oauthQuery);
      const client = query.get('client_id');
      if (
        client === null ||
        !(await verifyOAuthQueryParams(oauthQuery, (await auth.$context).secret))
      ) {
        const reason = 'oauth_query is not a request oauth-provider signed, or it has expired';
        return { refusal: { error: 'invalid-request', error_description: reason } };
      }
      const written = await writeConsentChoice(ports, {
        ...asked,
        person,
        session,
        organization,
        client,
        requestDigest: await signedRequestDigestOf(oauthQuery),
        requestedScopes: query.get('scope')?.split(' ') ?? [],
      });
      if ('refusal' in written) return written;
      try {
        const body = { accept: true, oauth_query: oauthQuery };
        const answer: PuniConsentAnswerBody = await auth.api.oauth2Consent({ headers, body });
        return { answer };
      } catch (cause) {
        return consentRefusalOf(cause);
      }
    },
  };
}
