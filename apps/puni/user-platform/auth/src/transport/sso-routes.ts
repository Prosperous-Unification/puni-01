import { Elysia } from 'elysia';
import {
  type PuniOidcConnectionRequest,
  type PuniSamlConnectionRequest,
  type PuniSsoConnectionBody,
  type PuniSsoLinkRequest,
  readSsoConnectionRequest,
  readSsoLinkRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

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

/** Auth's own routes of an organization's identity provider. */
export function createSsoRoutes(sso: PuniSsoRequests) {
  return new Elysia()
    .post(
      '/organizations/:organization/sso-connections',
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request, sso);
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
        const reading = await readSignedIn(request, sso);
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
