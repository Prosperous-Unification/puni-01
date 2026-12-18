import { Elysia } from 'elysia';
import {
  type PuniDomainClaimBody,
  readDomainClaimRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniDomainAsked = (
  signedIn: PuniSignedIn,
  key: { readonly organization: string; readonly domain: string },
) => Promise<PuniOrRefusal<{ readonly claim: PuniDomainClaimBody }>>;

export interface PuniDomainRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly claimDomain: PuniDomainAsked;
  readonly verifyDomain: PuniDomainAsked;
}

/** Auth's own routes of an organization's domains, in place of the SSO plugin's. */
export function createDomainRoutes(requests: PuniDomainRequests) {
  const answer = async (
    request: Request,
    organization: string,
    received: () => Promise<unknown>,
    ask: PuniDomainAsked,
  ) => {
    const reading = await readSignedIn(request, requests);
    if ('refusal' in reading) return refuse(reading.refusal);
    const { value, problem } = readDomainClaimRequest(await received());
    if (value === undefined)
      return refuse({ error: 'invalid-request', error_description: problem });
    const answered = await ask(reading.signedIn, { organization, domain: value.domain });
    return 'refusal' in answered ? refuse(answered.refusal) : Response.json(answered.claim);
  };
  return new Elysia()
    .post(
      '/organizations/:organization/domains',
      ({ request, params: { organization } }) =>
        answer(request, organization, () => readJson(request), requests.claimDomain),
      { parse: 'none' },
    )
    .post(
      '/organizations/:organization/domains/:domain/verification',
      ({ request, params: { organization, domain } }) =>
        answer(request, organization, () => Promise.resolve({ domain }), requests.verifyDomain),
      { parse: 'none' },
    );
}
