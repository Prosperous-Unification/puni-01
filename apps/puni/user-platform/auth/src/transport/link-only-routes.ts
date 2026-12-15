import { Elysia } from 'elysia';
import {
  type PuniHomeRealmBody,
  type PuniLinkOnlyPasswordRequest,
  type PuniLinkOnlyProviderRequest,
  type PuniNamedErrorBody,
  readHomeRealmRequest,
  readLinkOnlyPasswordRequest,
  readLinkOnlyProviderRequest,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { connectionOf, limitedResponseOf } from './http-app';
import { readJson, refuse } from './signed-in';

export type PuniStartedSignIn = { readonly url: string; readonly cookies: readonly string[] };

type PuniRefusal = { readonly refusal: PuniNamedErrorBody };

export interface PuniLinkOnlyRequests {
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly lookUpHomeRealm: (email: string) => Promise<PuniHomeRealmBody>;
  readonly signInByPassword: (
    request: PuniLinkOnlyPasswordRequest,
    caller: { readonly headers: Headers; readonly ip: string },
  ) => Promise<PuniStartedSignIn | { readonly retryAfterSeconds: number } | PuniRefusal>;
  readonly startByProvider: (
    request: PuniLinkOnlyProviderRequest,
  ) => Promise<PuniStartedSignIn | PuniRefusal>;
  /** Where the provider's callback sends the browser on, or a refusal where it named no start. */
  readonly finishByProvider: (
    returned: { readonly provider: string; readonly code: string; readonly state: string },
    headers: Headers,
  ) => Promise<{ readonly location: string; readonly cookies: readonly string[] } | PuniRefusal>;
}

/** The headers as auth judges them and the client's IP, of a request and the address it came from. */
type PuniCallerJudge = (
  headers: Headers,
  connection: string | undefined,
) => { readonly headers: Headers; readonly ip: string };

const statuses: Readonly<Record<string, number>> = {
  'invalid-email-or-password': 401,
  'provider-account-not-linked': 403,
  'provider-not-found': 404,
  'link-only-sign-in-unneeded': 409,
  'sso-identity-linked-already': 409,
};

const answerRefusal = ({ refusal }: PuniRefusal) => refuse(refusal, statuses[refusal.error]);

function answerStarted({ url, cookies }: PuniStartedSignIn): Response {
  const response = Response.json({ url });
  for (const cookie of cookies) response.headers.append('set-cookie', cookie);
  return response;
}

/** Read from a request of one of auth's own origins, whose return addresses are auth's own too. */
async function readStart<Body extends { readonly callbackUrl: string; readonly errorUrl: string }>(
  request: Request,
  isTrusted: (address: string) => Promise<boolean>,
  readRequest: (received: unknown) => PuniValueOrProblem<Body>,
): Promise<{ readonly value: Body } | { readonly refused: Response }> {
  const origin = request.headers.get('origin');
  if (origin === null || !(await isTrusted(origin))) {
    const reason = "the request's origin is none of auth's own";
    return { refused: refuse({ error: 'untrusted-origin', error_description: reason }) };
  }
  const read = readRequest(await readJson(request));
  const invalid = (problem: string) =>
    refuse({ error: 'invalid-request', error_description: problem });
  if (read.problem !== undefined) return { refused: invalid(read.problem) };
  for (const name of ['callbackUrl', 'errorUrl'] as const) {
    if (!(await isTrusted(read.value[name]))) {
      return { refused: invalid(`${name} leads to none of auth's own origins`) };
    }
  }
  return { value: read.value };
}

/**
 * The email-first lookup, and the link-only sign-in by a password or by a social provider, which
 * links an account at an enforcing domain to its organization's identity provider without a session.
 */
export function createLinkOnlyRoutes(requests: PuniLinkOnlyRequests, judgeCaller: PuniCallerJudge) {
  const { isTrusted } = requests;
  return new Elysia()
    .post(
      '/home-realm',
      async ({ request }) => {
        const read = readHomeRealmRequest(await readJson(request));
        if (read.problem !== undefined) {
          return refuse({ error: 'invalid-request', error_description: read.problem });
        }
        return Response.json(await requests.lookUpHomeRealm(read.value.email));
      },
      { parse: 'none' },
    )
    .post(
      '/link-only-sign-ins/password',
      async ({ request, server }) => {
        const read = await readStart(request, isTrusted, readLinkOnlyPasswordRequest);
        if ('refused' in read) return read.refused;
        const caller = judgeCaller(request.headers, connectionOf(request, server));
        const answer = await requests.signInByPassword(read.value, caller);
        if ('retryAfterSeconds' in answer) return limitedResponseOf(answer.retryAfterSeconds);
        return 'refusal' in answer ? answerRefusal(answer) : answerStarted(answer);
      },
      { parse: 'none' },
    )
    .post(
      '/link-only-sign-ins/providers',
      async ({ request }) => {
        const read = await readStart(request, isTrusted, readLinkOnlyProviderRequest);
        if ('refused' in read) return read.refused;
        const answer = await requests.startByProvider(read.value);
        return 'refusal' in answer ? answerRefusal(answer) : answerStarted(answer);
      },
      { parse: 'none' },
    )
    .get('/link-only-sign-ins/providers/:provider/callback', async ({ request, params }) => {
      const query = new URL(request.url).searchParams;
      const returned = {
        provider: params.provider,
        code: query.get('code') ?? '',
        state: query.get('state') ?? '',
      };
      const answer = await requests.finishByProvider(returned, request.headers);
      if ('refusal' in answer) return answerRefusal(answer);
      const response = new Response(null, { status: 302, headers: { location: answer.location } });
      for (const cookie of answer.cookies) response.headers.append('set-cookie', cookie);
      return response;
    });
}
