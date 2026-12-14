import { Elysia } from 'elysia';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import {
  type PuniNamedErrorBody,
  type PuniOidcConnectionRequest,
  type PuniSamlConnectionRequest,
  type PuniSsoConnectionBody,
  type PuniSsoLinkRequest,
  readSsoConnectionRequest,
  readSsoLinkRequest,
} from '@puni-monorepo/user-platform-contracts';

type PuniOrRefusal<Answer> = Answer | { readonly refusal: PuniNamedErrorBody };

export interface PuniSignedIn {
  readonly person: string;
  readonly session: string;
  /** Of the request, which better-auth's own endpoints read the session from again. */
  readonly headers: Headers;
}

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
  /** Answers the provider's sign-in page and the cookies that bind the sign-in to the browser. */
  readonly startLink: (
    signedIn: PuniSignedIn,
    request: PuniSsoLinkRequest & { readonly connection: string },
  ) => Promise<PuniOrRefusal<{ readonly url: string; readonly cookies: readonly string[] }>>;
}

const statuses: Readonly<Record<string, number>> = {
  'session-required': 401,
  'not-permitted': 403,
  'sso-connection-limit': 403,
  'sso-session-confined': 403,
  'untrusted-origin': 403,
  'sso-connection-not-found': 404,
};

function refuse(refusal: PuniNamedErrorBody): Response {
  return Response.json(refusal, { status: statuses[refusal.error] ?? 400 });
}

/** Nothing for a body that is no JSON, which is refused as a missing one. */
async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (cause) {
    if (isSyntaxError(cause)) return undefined;
    throw cause;
  }
}

/**
 * Auth's own routes of an organization's identity provider. better-auth checks the origin of the
 * requests it is sent and not of auth's own calls, so it is checked here.
 */
export function createSsoRoutes(sso: PuniSsoRequests) {
  const readSignedIn = async (
    request: Request,
  ): Promise<PuniOrRefusal<{ readonly signedIn: PuniSignedIn }>> => {
    const origin = request.headers.get('origin');
    if (origin === null || !(await sso.isTrusted(origin))) {
      const reason = "the request's origin is none of auth's own";
      return { refusal: { error: 'untrusted-origin', error_description: reason } };
    }
    const signedIn = await sso.readSession(request.headers);
    if (signedIn !== undefined) return { signedIn };
    return { refusal: { error: 'session-required', error_description: 'sign in first' } };
  };
  return new Elysia()
    .post(
      '/organizations/:organization/sso-connections',
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readSsoConnectionRequest(await readJson(request));
        if (value === undefined) {
          return refuse({ error: 'invalid-request', error_description: problem });
        }
        const answer = await sso.registerConnection(reading.signedIn, { ...value, organization });
        if ('refusal' in answer) return refuse(answer.refusal);
        return Response.json(answer.connection, { status: 201 });
      },
      { parse: 'none' },
    )
    .post(
      '/sso-connections/:connection/links',
      async ({ request, params: { connection } }) => {
        const reading = await readSignedIn(request);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readSsoLinkRequest(await readJson(request));
        if (value === undefined) {
          return refuse({ error: 'invalid-request', error_description: problem });
        }
        for (const [name, address] of Object.entries(value)) {
          if (await sso.isTrusted(address)) continue;
          const reason = `${name} leads to none of auth's own origins`;
          return refuse({ error: 'invalid-request', error_description: reason });
        }
        const answer = await sso.startLink(reading.signedIn, { ...value, connection });
        if ('refusal' in answer) return refuse(answer.refusal);
        const response = Response.json({ url: answer.url });
        for (const cookie of answer.cookies) response.headers.append('set-cookie', cookie);
        return response;
      },
      { parse: 'none' },
    );
}
