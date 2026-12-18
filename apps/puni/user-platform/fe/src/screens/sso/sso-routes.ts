import type {
  PuniCertificateStatusBody,
  PuniScimConnectionBody,
  PuniScimTokenBody,
  PuniSsoConnectionBody,
} from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { describeRefusal, type PuniAuthAnswer } from '../sign-in/ask-auth';

export interface PuniSsoProviderListed {
  readonly providerId: string;
  readonly type: 'oidc' | 'saml';
  readonly issuer: string;
  readonly domain: string;
  readonly domainVerified: boolean;
}

/** A refusal as `name: what is wrong`, so that an admin can tell one problem from another. */
function nameRefusal(failure: Parameters<typeof describeRefusal>[0]): string {
  const name = 'error' in failure ? failure.error : 'code' in failure ? failure.code : undefined;
  const described = describeRefusal(failure);
  return typeof name === 'string' && name !== '' ? `${name}: ${described}` : described;
}

async function askAuthRoute<Body>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  {
    answeredBy,
    body,
    query,
  }: {
    readonly answeredBy: 'plugin' | 'own route';
    readonly body?: object;
    readonly query?: Readonly<Record<string, string>>;
  },
): Promise<PuniAuthAnswer<Body>> {
  const { data: answered, error } = await authClient.$fetch<Body>(path, {
    method,
    ...(answeredBy === 'own route' && { baseURL: window.location.origin }),
    ...(body !== undefined && { body }),
    ...(query !== undefined && { query }),
  });
  return error === null ? { body: answered } : { refusal: nameRefusal(error) };
}

const ownRoute = { answeredBy: 'own route' } as const;
const ofOrganization = (organization: string, rest: string) =>
  `/organizations/${encodeURIComponent(organization)}${rest}`;
const ofConnection = (organization: string, connection: string, rest = '') =>
  ofOrganization(organization, `/sso-connections/${encodeURIComponent(connection)}${rest}`);
const ofScimConnection = (organization: string, connection: string, rest = '') =>
  ofOrganization(organization, `/scim-connections/${encodeURIComponent(connection)}${rest}`);

export const ssoProvidersOf = (organization: string) =>
  askAuthRoute<{ readonly providers: readonly PuniSsoProviderListed[] }>('GET', '/sso/providers', {
    answeredBy: 'plugin',
    query: { organizationId: organization },
  });

export const registerSsoConnection = (organization: string, request: object) =>
  askAuthRoute<PuniSsoConnectionBody>('POST', ofOrganization(organization, '/sso-connections'), {
    ...ownRoute,
    body: request,
  });

export const updateSsoConnection = (organization: string, connection: string, update: object) =>
  askAuthRoute<PuniSsoConnectionBody>('PATCH', ofConnection(organization, connection), {
    ...ownRoute,
    body: update,
  });

export const deleteSsoConnection = (organization: string, connection: string) =>
  askAuthRoute<unknown>('DELETE', ofConnection(organization, connection), ownRoute);

export const certificateStatusOf = (organization: string, connection: string) =>
  askAuthRoute<PuniCertificateStatusBody>(
    'GET',
    ofConnection(organization, connection, '/certificates'),
    ownRoute,
  );

export const startTestSignIn = (connection: string, returnAddress: string) =>
  askAuthRoute<{ readonly url: string }>(
    'POST',
    `/sso-connections/${encodeURIComponent(connection)}/links`,
    { ...ownRoute, body: { callbackUrl: returnAddress, errorUrl: returnAddress } },
  );

export const pairScimConnection = (
  organization: string,
  connection: string,
  pairing: { readonly scimConnection: string; readonly externalIdClaim: string },
) =>
  // It answers the SSO connection it paired.
  askAuthRoute<{ readonly connection: string }>(
    'PUT',
    ofConnection(organization, connection, '/scim-pairing'),
    { ...ownRoute, body: pairing },
  );

export const scimConnectionsOf = (organization: string) =>
  askAuthRoute<readonly PuniScimConnectionBody[]>(
    'GET',
    ofOrganization(organization, '/scim-connections'),
    ownRoute,
  );

export const createScimConnection = (organization: string) =>
  askAuthRoute<PuniScimTokenBody>(
    'POST',
    ofOrganization(organization, '/scim-connections'),
    ownRoute,
  );

export const rotateScimCredential = (organization: string, connection: string) =>
  askAuthRoute<PuniScimTokenBody>(
    'POST',
    ofScimConnection(organization, connection, '/rotation'),
    ownRoute,
  );

export const decommissionScimConnection = (organization: string, connection: string) =>
  askAuthRoute<{ readonly id: string; readonly state: PuniScimConnectionBody['state'] }>(
    'DELETE',
    ofScimConnection(organization, connection),
    ownRoute,
  );
