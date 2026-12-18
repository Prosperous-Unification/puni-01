import { Elysia } from 'elysia';
import {
  type PuniCertificateStatusBody,
  type PuniNamedErrorBody,
  type PuniOidcConnectionRequest,
  type PuniOidcConnectionUpdate,
  type PuniSamlConnectionRequest,
  type PuniSamlConnectionUpdate,
  type PuniSsoConnectionBody,
  type PuniSsoLinkRequest,
  readDiscoveryConnectionRequest,
  readSsoConnectionRequest,
  readSsoConnectionUpdate,
  readSsoLinkRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

interface PuniConnectionKey {
  readonly organization: string;
  readonly connection: string;
}

type PuniStarted = { readonly url: string; readonly cookies: readonly string[] };

/** Each route's question: a change of a connection, its certificates' status, or the start of a sign-in. */
export interface PuniSsoRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  /** Of an origin or an address of auth's own apps, or a path of auth. */
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly registerConnection: (
    signedIn: PuniSignedIn,
    request: (PuniOidcConnectionRequest | PuniSamlConnectionRequest) & {
      readonly organization: string;
    },
  ) => Promise<PuniOrRefusal<{ readonly connection: PuniSsoConnectionBody }>>;
  readonly updateConnection: (
    signedIn: PuniSignedIn,
    request: (PuniOidcConnectionUpdate | PuniSamlConnectionUpdate) & PuniConnectionKey,
  ) => Promise<PuniOrRefusal<{ readonly connection: PuniSsoConnectionBody }>>;
  readonly connectionCertificates: (
    signedIn: PuniSignedIn,
    request: PuniConnectionKey,
  ) => Promise<PuniOrRefusal<{ readonly certificates: PuniCertificateStatusBody }>>;
  readonly deleteConnection: (
    signedIn: PuniSignedIn,
    request: PuniConnectionKey,
  ) => Promise<PuniOrRefusal<{ readonly deleted: string }>>;
  readonly nameDiscoveryConnection: (
    signedIn: PuniSignedIn,
    request: PuniConnectionKey & { readonly domain: string },
  ) => Promise<
    PuniOrRefusal<{ readonly named: { readonly domain: string; readonly connection: string } }>
  >;
  /** Answers the provider's sign-in page and the cookies that bind the sign-in to the browser. */
  readonly startLink: (
    signedIn: PuniSignedIn,
    request: PuniSsoLinkRequest & { readonly connection: string },
  ) => Promise<PuniOrRefusal<PuniStarted>>;
  /** As `startLink`, for whoever signs in; a refusal keeps the status better-auth gave it. */
  readonly startSignIn: (
    request: PuniSsoLinkRequest & { readonly connection: string },
    headers: Headers,
  ) => Promise<
    PuniStarted | { readonly refusal: PuniNamedErrorBody; readonly status?: number | undefined }
  >;
}

const invalid = (problem: string) =>
  refuse({ error: 'invalid-request', error_description: problem });

/** Answers the sign-in page, with the cookies that bind the round trip to this browser. */
function answerStarted({ url, cookies }: PuniStarted): Response {
  const response = Response.json({ url });
  for (const cookie of cookies) response.headers.append('set-cookie', cookie);
  return response;
}

/** The refusal of the first return address that leads to none of auth's own origins. */
async function untrustedAddressOf(sso: PuniSsoRequests, request: PuniSsoLinkRequest) {
  for (const [name, address] of Object.entries(request)) {
    if (await sso.isTrusted(address)) continue;
    return invalid(`${name} leads to none of auth's own origins`);
  }
  return undefined;
}

const connectionsRoute = '/organizations/:organization/sso-connections';
const connectionRoute = `${connectionsRoute}/:connection`;
const certificatesRoute = `${connectionRoute}/certificates`;
const discoveryConnectionRoute =
  '/organizations/:organization/domains/:domain/discovery-connection';

/** The routes of an organization's SSO connections, which an owner's open recovery may ask. */
export const ssoConnectionRoutes = [
  connectionsRoute,
  connectionRoute,
  certificatesRoute,
  discoveryConnectionRoute,
];

/** Auth's own routes of an organization's identity provider, and the start of an SSO sign-in. */
export function createSsoRoutes(sso: PuniSsoRequests) {
  return new Elysia()
    .post(
      connectionsRoute,
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request, sso);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readSsoConnectionRequest(await readJson(request));
        if (value === undefined) return invalid(problem);
        const answer = await sso.registerConnection(reading.signedIn, { ...value, organization });
        if ('refusal' in answer) return refuse(answer.refusal);
        return Response.json(answer.connection, { status: 201 });
      },
      { parse: 'none' },
    )
    .patch(
      connectionRoute,
      async ({ request, params: { organization, connection } }) => {
        const reading = await readSignedIn(request, sso);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readSsoConnectionUpdate(await readJson(request));
        if (value === undefined) return invalid(problem);
        const key = { organization, connection };
        const answer = await sso.updateConnection(reading.signedIn, { ...value, ...key });
        if ('refusal' in answer) return refuse(answer.refusal);
        return Response.json(answer.connection);
      },
      { parse: 'none' },
    )
    .get(certificatesRoute, async ({ request, params }) => {
      const reading = await readSignedIn(request, sso);
      if ('refusal' in reading) return refuse(reading.refusal);
      const { organization, connection } = params;
      const answer = await sso.connectionCertificates(reading.signedIn, {
        organization,
        connection,
      });
      return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.certificates);
    })
    .delete(
      connectionRoute,
      async ({ request, params: { organization, connection } }) => {
        const reading = await readSignedIn(request, sso);
        if ('refusal' in reading) return refuse(reading.refusal);
        const answer = await sso.deleteConnection(reading.signedIn, { organization, connection });
        if ('refusal' in answer) return refuse(answer.refusal);
        return new Response(null, { status: 204 });
      },
      { parse: 'none' },
    )
    .put(
      discoveryConnectionRoute,
      async ({ request, params: { organization, domain } }) => {
        const reading = await readSignedIn(request, sso);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readDiscoveryConnectionRequest(await readJson(request));
        if (value === undefined) return invalid(problem);
        const named = { organization, domain: domain.toLowerCase(), ...value };
        const answer = await sso.nameDiscoveryConnection(reading.signedIn, named);
        if ('refusal' in answer) return refuse(answer.refusal);
        return Response.json(answer.named);
      },
      { parse: 'none' },
    )
    .post(
      '/sso-connections/:connection/links',
      async ({ request, params: { connection } }) => {
        const reading = await readSignedIn(request, sso);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readSsoLinkRequest(await readJson(request));
        if (value === undefined) return invalid(problem);
        const untrusted = await untrustedAddressOf(sso, value);
        if (untrusted !== undefined) return untrusted;
        const answer = await sso.startLink(reading.signedIn, { ...value, connection });
        return 'refusal' in answer ? refuse(answer.refusal) : answerStarted(answer);
      },
      { parse: 'none' },
    )
    .post(
      '/sso-connections/:connection/sign-ins',
      async ({ request, params: { connection } }) => {
        const origin = request.headers.get('origin');
        if (origin === null || !(await sso.isTrusted(origin))) {
          const reason = "the request's origin is none of auth's own";
          return refuse({ error: 'untrusted-origin', error_description: reason });
        }
        const { value, problem } = readSsoLinkRequest(await readJson(request));
        if (value === undefined) return invalid(problem);
        const untrusted = await untrustedAddressOf(sso, value);
        if (untrusted !== undefined) return untrusted;
        const answer = await sso.startSignIn({ ...value, connection }, request.headers);
        return 'refusal' in answer ? refuse(answer.refusal, answer.status) : answerStarted(answer);
      },
      { parse: 'none' },
    );
}
